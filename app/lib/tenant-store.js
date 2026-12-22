'use strict';
/**
 * 多租户数据存储与请求级租户上下文（阶段 0，默认 standalone 行为不变）。
 *
 * 布局：
 *   standalone：原样使用 data/db.json（legacy 租户），不迁移不改路径。
 *   cloud：
 *     data/platform.json                 租户注册表（不含业务明细）
 *     data/tenants/<tenantId>/db.json    该企业自己的全部业务数据（含 knowledgeSync）
 *     data/tenants/<tenantId>/audit.log  操作审计（JSON lines，不含令牌/请求体）
 *     data/tenants/<tenantId>/backups/   该租户备份/清空前的快照
 *
 * 纪律：
 *   - tenantId 只接受 `[A-Za-z0-9][A-Za-z0-9._-]{0,63}`（禁止 `..` 与路径分隔符），
 *     由服务端从 Kaypal principal 取得，绝不从请求的 query/body/header 取租户号。
 *   - cloud 模式下没有异步上下文时 currentDb() 直接抛错（fail-closed），绝不回落到
 *     其他租户或 legacy 数据。
 *   - 每个租户独立加载/保存/防抖定时器；不把全部租户数据放进全局可变对象。
 *   - 仅元数据（tenantId / 目录路径 / 时间）写日志；不写业务内容或凭据。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { AsyncLocalStorage } = require('node:async_hooks');

const TENANT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const COUNTED_ARRAYS = ['customers', 'prescriptions', 'members', 'memberCards', 'memberTxns', 'coupons', 'couponGrants', 'activities', 'followUps', 'staff'];

function countRecordArrays(db) {
  const out = {};
  for (const key of COUNTED_ARRAYS) out[key] = db && Array.isArray(db[key]) ? db[key].length : 0;
  return out;
}

function assertTenantId(tenantId) {
  if (typeof tenantId !== 'string' || !TENANT_ID_RE.test(tenantId) || tenantId.includes('..')) {
    const error = new Error('INVALID_TENANT_ID');
    error.code = 'INVALID_TENANT_ID';
    throw error;
  }
  return tenantId;
}

function atomicWriteFileSync(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

class TenantStore {
  constructor(options) {
    const opts = options || {};
    if (typeof opts.createEmptyDb !== 'function') throw new Error('TenantStore: createEmptyDb is required');
    this.dataDir = path.resolve(opts.dataDir);
    this.mode = opts.mode === 'cloud' ? 'cloud' : 'standalone';
    this.legacyTenantId = assertTenantId(opts.legacyTenantId || 'legacy');
    this.normalizeDb = typeof opts.normalizeDb === 'function' ? opts.normalizeDb : (d) => d;
    this.createEmptyDb = opts.createEmptyDb;
    this.saveDelayMs = Number.isInteger(opts.saveDelayMs) && opts.saveDelayMs >= 0 ? opts.saveDelayMs : 50;
    this.logger = typeof opts.logger === 'function' ? opts.logger : (message) => console.error(message);
    this.tenantsDir = path.join(this.dataDir, 'tenants');
    this.platformFile = path.join(this.dataDir, 'platform.json');
    this.legacySourceFile = path.join(this.dataDir, 'db.json');
    this.cache = new Map();
    this.saveTimers = new Map();
    this.dirty = new Set();
    this.als = new AsyncLocalStorage();
    this._platform = null;
  }

  /* ---------------- 路径 ---------------- */
  dbFileForTenant(tenantId) {
    assertTenantId(tenantId);
    if (this.mode === 'standalone' && tenantId === this.legacyTenantId) return path.join(this.dataDir, 'db.json');
    return path.join(this.tenantsDir, tenantId, 'db.json');
  }

  backupDirForTenant(tenantId) {
    assertTenantId(tenantId);
    if (this.mode === 'standalone' && tenantId === this.legacyTenantId) return path.join(this.dataDir, 'backups');
    return path.join(this.tenantsDir, tenantId, 'backups');
  }

  auditFileForTenant(tenantId) {
    assertTenantId(tenantId);
    if (this.mode === 'standalone' && tenantId === this.legacyTenantId) return path.join(this.dataDir, 'audit.log');
    return path.join(this.tenantsDir, tenantId, 'audit.log');
  }

  /* ---------------- 平台注册表（仅租户元数据） ---------------- */
  _readPlatform() {
    if (this._platform) return this._platform;
    let parsed = null;
    try {
      parsed = JSON.parse(fs.readFileSync(this.platformFile, 'utf8'));
    } catch (error) {
      if (error && error.code !== 'ENOENT') this.logger('[tenant-store] platform.json 读取失败，视为空注册表');
    }
    const tenants = parsed && typeof parsed.tenants === 'object' && parsed.tenants !== null && !Array.isArray(parsed.tenants)
      ? parsed.tenants : {};
    const pendingBinding = parsed && parsed.pendingBinding && typeof parsed.pendingBinding === 'object' && !Array.isArray(parsed.pendingBinding)
      ? parsed.pendingBinding : undefined;
    const legacyBinding = parsed && parsed.legacyBinding && typeof parsed.legacyBinding === 'object' && !Array.isArray(parsed.legacyBinding)
      ? parsed.legacyBinding : undefined;
    this._platform = {
      schemaVersion: 1,
      tenants,
      ...(pendingBinding ? { pendingBinding } : {}),
      ...(legacyBinding ? { legacyBinding } : {}),
    };
    return this._platform;
  }

  _persistPlatform() {
    const platform = this._readPlatform();
    atomicWriteFileSync(this.platformFile, JSON.stringify(platform, null, 2) + '\n');
  }

  /** 运维脚本可能与运行中的服务并发写 platform.json：绑定相关操作前重读磁盘。 */
  reloadPlatform() {
    this._platform = null;
    return this._readPlatform();
  }

  /* ---------------- 阶段 2：一次性绑定码把既有门店数据绑定到 Kaypal 租户 ----------------
   * 纪律：
   *   - 绑定码只在生成时输出一次；platform.json 只存 sha256 哈希与过期时间；
   *   - 只有该租户的 CRM owner（且必须经 Kaypal owner/admin 校验通过）可在云模式提交；
   *   - 绑定只做「legacy data/db.json 字节原样复制到 tenants/<tenantId>/db.json + 注册表登记」，
   *     不修改业务数据；原 data/db.json 保留作回滚源（云模式不会自动读取它）；
   *   - 目标租户已有业务数据时拒绝覆盖；绑定成功后绑定码立即失效（一次性）。
   */
  createPendingBinding(options) {
    if (this.mode !== 'cloud') return { ok: false, error: 'NOT_CLOUD' };
    const opts = options || {};
    const ttlMinutes = Number.isFinite(opts.ttlMinutes) && opts.ttlMinutes > 0 ? opts.ttlMinutes : 60;
    const code = crypto.randomBytes(24).toString('base64url');
    const codeHash = crypto.createHash('sha256').update(code, 'utf8').digest('hex');
    const now = Date.now();
    const platform = this.reloadPlatform();
    platform.pendingBinding = {
      codeHash,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + Math.round(ttlMinutes * 60 * 1000)).toISOString(),
    };
    this._persistPlatform();
    return { ok: true, code, expiresAt: platform.pendingBinding.expiresAt };
  }

  getBindingStatus() {
    const platform = this.reloadPlatform();
    const pending = platform.pendingBinding || null;
    const bound = platform.legacyBinding || null;
    let legacyCounts = null;
    let legacyExists = false;
    try {
      if (fs.existsSync(this.legacySourceFile)) {
        legacyExists = true;
        const parsed = JSON.parse(fs.readFileSync(this.legacySourceFile, 'utf8'));
        legacyCounts = countRecordArrays(parsed);
      }
    } catch (_) { legacyCounts = null; }
    return {
      pending: pending ? { createdAt: pending.createdAt || '', expiresAt: pending.expiresAt || '', expired: Date.parse(pending.expiresAt || '') <= Date.now() } : null,
      bound: bound ? { tenantId: bound.tenantId || '', boundAt: bound.boundAt || '', counts: bound.counts || null, sourceSha256: bound.sourceSha256 || '' } : null,
      legacyExists,
      legacyCounts,
    };
  }

  bindLegacyData(tenantId, presentedCode) {
    assertTenantId(tenantId);
    if (this.mode !== 'cloud') return { ok: false, error: 'NOT_CLOUD' };
    if (typeof presentedCode !== 'string' || presentedCode.length < 16 || presentedCode.length > 256) {
      return { ok: false, error: 'INVALID_BIND_CODE' };
    }
    const platform = this.reloadPlatform();
    if (platform.legacyBinding && platform.legacyBinding.tenantId) return { ok: false, error: 'ALREADY_BOUND' };
    const pending = platform.pendingBinding;
    if (!pending || typeof pending.codeHash !== 'string' || typeof pending.expiresAt !== 'string') {
      return { ok: false, error: 'NO_PENDING_BINDING' };
    }
    if (!(Date.parse(pending.expiresAt) > Date.now())) return { ok: false, error: 'BIND_CODE_EXPIRED' };
    const actual = crypto.createHash('sha256').update(presentedCode, 'utf8').digest();
    let expected = Buffer.alloc(0);
    try { expected = Buffer.from(pending.codeHash, 'hex'); } catch (_) { expected = Buffer.alloc(0); }
    if (expected.length !== actual.length || !crypto.timingSafeEqual(actual, expected)) {
      return { ok: false, error: 'INVALID_BIND_CODE' };
    }
    if (!fs.existsSync(this.legacySourceFile)) return { ok: false, error: 'LEGACY_DATA_NOT_FOUND' };
    const raw = fs.readFileSync(this.legacySourceFile);
    let legacy;
    try { legacy = JSON.parse(raw.toString('utf8')); } catch (_) { return { ok: false, error: 'LEGACY_DATA_INVALID' }; }
    if (!legacy || typeof legacy !== 'object' || Array.isArray(legacy)) return { ok: false, error: 'LEGACY_DATA_INVALID' };

    const target = this.dbFileForTenant(tenantId);
    const srcCounts = countRecordArrays(legacy);
    const targetCounts = fs.existsSync(target) ? countRecordArrays(this.getDb(tenantId)) : null;
    if (targetCounts && Object.values(targetCounts).some((n) => n > 0)) {
      return { ok: false, error: 'TENANT_ALREADY_HAS_DATA' };
    }
    const normalized = this.normalizeDb(JSON.parse(raw.toString('utf8')));
    const dstCounts = countRecordArrays(normalized);
    if (JSON.stringify(srcCounts) !== JSON.stringify(dstCounts)) {
      return { ok: false, error: 'MIGRATION_COUNT_MISMATCH' };
    }
    const sourceSha256 = crypto.createHash('sha256').update(raw).digest('hex');
    // 字节原样复制（先临时文件再 rename），业务数据零改写
    atomicWriteFileSync(target, raw);
    this.cache.set(tenantId, normalized);

    const now = new Date().toISOString();
    const prev = platform.tenants[tenantId] || {};
    const shopName = legacy.settings && typeof legacy.settings.shopName === 'string' ? legacy.settings.shopName.trim().slice(0, 120) : '';
    platform.tenants[tenantId] = {
      ...prev, tenantId, createdAt: prev.createdAt || now, updatedAt: now,
      ...(shopName ? { shopName } : {}),
      legacyBound: true,
    };
    delete platform.pendingBinding;
    platform.legacyBinding = {
      tenantId, boundAt: now, sourceSha256, sourceSize: raw.length, counts: srcCounts,
    };
    this._persistPlatform();
    return { ok: true, tenantId, shopName, counts: srcCounts, sourceSha256 };
  }

  getTenantRecord(tenantId) {
    assertTenantId(tenantId);
    const platform = this._readPlatform();
    return platform.tenants[tenantId] || null;
  }

  listTenantIds() {
    if (this.mode === 'standalone') return [this.legacyTenantId];
    const platform = this._readPlatform();
    return Object.keys(platform.tenants).filter((id) => TENANT_ID_RE.test(id));
  }

  /** 企业首次通过 Kaypal 验证进入时登记租户元数据（只写 shopName 等展示信息，不写凭据）。 */
  registerTenant(tenantId, meta) {
    assertTenantId(tenantId);
    if (this.mode !== 'cloud') return this.getTenantRecord(tenantId);
    // 先重读磁盘：运维脚本可能刚写入 pendingBinding，不能用旧缓存覆盖
    const platform = this.reloadPlatform();
    const prev = platform.tenants[tenantId] || {};
    const now = new Date().toISOString();
    const next = { ...prev, tenantId, createdAt: prev.createdAt || now, updatedAt: now };
    const m = meta || {};
    if (typeof m.shopName === 'string' && m.shopName.trim()) next.shopName = m.shopName.trim().slice(0, 120);
    if (typeof m.kaypalRole === 'string' && m.kaypalRole.trim()) next.kaypalRoleHint = m.kaypalRole.trim().slice(0, 32);
    platform.tenants[tenantId] = next;
    this._persistPlatform();
    return next;
  }

  /** 确保租户数据文件存在并完成默认字段归一；不读取 legacy 文件。 */
  ensureTenant(tenantId) {
    assertTenantId(tenantId);
    if (this.mode === 'cloud') this.registerTenant(tenantId, null);
    return this.getDb(tenantId);
  }

  /* ---------------- 租户数据加载/保存 ---------------- */
  _loadFromDisk(tenantId) {
    const file = this.dbFileForTenant(tenantId);
    if (fs.existsSync(file)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('db root is not an object');
        return this.normalizeDb(parsed);
      } catch (error) {
        this.logger(`[tenant-store] 租户数据解析失败，已备份并重建空库（tenant=${tenantId}）`);
        try { fs.copyFileSync(file, `${file}.broken-${Date.now()}`); } catch (_) { /* 备份失败不掩盖重建 */ }
        const fresh = this.normalizeDb(this.createEmptyDb());
        atomicWriteFileSync(file, JSON.stringify(fresh, null, 2));
        return fresh;
      }
    }
    const fresh = this.normalizeDb(this.createEmptyDb());
    atomicWriteFileSync(file, JSON.stringify(fresh, null, 2));
    return fresh;
  }

  getDb(tenantId) {
    assertTenantId(tenantId);
    let db = this.cache.get(tenantId);
    if (!db) {
      db = this._loadFromDisk(tenantId);
      this.cache.set(tenantId, db);
    }
    return db;
  }

  /** 延迟落盘（与原 saveDB 的 50ms 防抖一致），按租户独立定时。 */
  saveTenant(tenantId) {
    assertTenantId(tenantId);
    this.dirty.add(tenantId);
    const existing = this.saveTimers.get(tenantId);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.saveTimers.delete(tenantId);
      try {
        this.flushTenant(tenantId);
      } catch (error) {
        this.logger(`[tenant-store] 租户数据落盘失败（tenant=${tenantId}）`);
      }
    }, this.saveDelayMs);
    if (typeof timer.unref === 'function') timer.unref();
    this.saveTimers.set(tenantId, timer);
  }

  flushTenant(tenantId) {
    assertTenantId(tenantId);
    const timer = this.saveTimers.get(tenantId);
    if (timer) { clearTimeout(timer); this.saveTimers.delete(tenantId); }
    const db = this.cache.get(tenantId);
    if (!db) { this.dirty.delete(tenantId); return; }
    const file = this.dbFileForTenant(tenantId);
    atomicWriteFileSync(file, JSON.stringify(db, null, 2));
    this.dirty.delete(tenantId);
  }

  flushAll() {
    for (const tenantId of new Set([...this.dirty, ...this.saveTimers.keys(), ...this.cache.keys()])) {
      if (this.saveTimers.has(tenantId) || this.dirty.has(tenantId)) this.flushTenant(tenantId);
    }
  }

  /* ---------------- 请求级上下文 ---------------- */
  runWithTenant(tenantId, fn) {
    assertTenantId(tenantId);
    // 确保数据已加载；上下文里只放 tenantId，db 始终从本 store 按租户取。
    const db = this.getDb(tenantId);
    return this.als.run({ tenantId, db }, fn);
  }

  currentContext() {
    const store = this.als.getStore();
    if (store && store.tenantId) return store;
    if (this.mode === 'standalone') return { tenantId: this.legacyTenantId, db: this.getDb(this.legacyTenantId) };
    return null;
  }

  currentTenantId() {
    const ctx = this.currentContext();
    return ctx ? ctx.tenantId : null;
  }

  currentDb() {
    const ctx = this.currentContext();
    if (!ctx) {
      const error = new Error('TENANT_CONTEXT_REQUIRED');
      error.code = 'TENANT_CONTEXT_REQUIRED';
      throw error;
    }
    return ctx.db;
  }

  /** 给 server.js 用的 db 代理：所有既有 `db.xxx` 访问自动落到当前租户数据。 */
  createDbProxy() {
    const store = this;
    return new Proxy({}, {
      get(_target, prop) { return store.currentDb()[prop]; },
      set(_target, prop, value) { store.currentDb()[prop] = value; return true; },
      has(_target, prop) { return prop in store.currentDb(); },
      deleteProperty(_target, prop) { delete store.currentDb()[prop]; return true; },
      ownKeys() { return Reflect.ownKeys(store.currentDb()); },
      getOwnPropertyDescriptor(_target, prop) {
        const desc = Object.getOwnPropertyDescriptor(store.currentDb(), prop);
        if (desc) return { ...desc, configurable: true };
        return undefined;
      },
    });
  }

  /* ---------------- 知识库令牌 → 租户 ---------------- */
  /**
   * 遍历已登记租户，用常量时间比较找启用中的 knowledgeSync 令牌所属租户。
   * 不提前退出（避免耗时侧信道）；停用/无令牌的租户不参与匹配；不泄露令牌是否存在。
   */
  findTenantByKbToken(presentedToken, matcher) {
    if (typeof presentedToken !== 'string' || !presentedToken) return null;
    const ids = this.listTenantIds();
    let matched = null;
    for (const tenantId of ids) {
      let db = null;
      try { db = this.getDb(tenantId); } catch (_) { continue; }
      const sync = db && db.knowledgeSync;
      if (!sync || sync.enabled !== true || typeof sync.token !== 'string' || !sync.token) continue;
      let ok = false;
      try { ok = matcher(presentedToken, sync.token) === true; } catch (_) { ok = false; }
      if (ok && matched === null) matched = tenantId;
    }
    return matched;
  }

  /* ---------------- 审计日志（只记元数据） ---------------- */
  appendAudit(tenantId, entry) {
    try {
      const line = JSON.stringify({ at: new Date().toISOString(), tenantId, ...entry }) + '\n';
      fs.appendFile(this.auditFileForTenant(tenantId), line, () => {});
    } catch (_) { /* 审计写失败不影响业务请求 */ }
  }
}

module.exports = { TenantStore, assertTenantId, TENANT_ID_RE };
