'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { TenantStore, assertTenantId } = require('../lib/tenant-store');
const kaypal = require('../lib/kaypal-auth');
const sessionLib = require('../lib/crm-session');
const roles = require('../lib/roles');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'optical-crm-p0-'));
}

function makeStore(mode, dataDir) {
  return new TenantStore({
    dataDir,
    mode,
    legacyTenantId: 'legacy',
    createEmptyDb: () => ({ settings: { shopName: '空库' }, customers: [], prescriptions: [] }),
    normalizeDb: (db) => {
      if (!Array.isArray(db.customers)) db.customers = [];
      if (!Array.isArray(db.prescriptions)) db.prescriptions = [];
      if (!db.settings) db.settings = { shopName: '空库' };
      return db;
    },
    saveDelayMs: 0,
    logger: () => {},
  });
}

function fakeResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() { return body; },
  };
}

const cloudConfig = () => ({
  mode: 'cloud',
  apiOrigin: 'https://vip.kaypal.cn',
  appId: 'cn.kaypal.original.optical',
  credential: 'test-only-credential-value',
  publicBaseUrl: 'https://optical.opensource.kaypal.cn',
});

/* ---------------- 租户存储 ---------------- */
test('standalone 模式仍使用 data/db.json，行为与旧版一致', () => {
  const dir = tempDir();
  const store = makeStore('standalone', dir);
  assert.equal(store.dbFileForTenant('legacy'), path.join(dir, 'db.json'));
  const db = store.currentDb();
  db.customers.push({ id: 'c1' });
  store.saveTenant('legacy');
  store.flushTenant('legacy');
  const raw = JSON.parse(fs.readFileSync(path.join(dir, 'db.json'), 'utf8'));
  assert.equal(raw.customers[0].id, 'c1');
});

test('cloud 模式没有租户上下文时 currentDb 直接抛错（不回落到 legacy/其他租户）', () => {
  const dir = tempDir();
  const store = makeStore('cloud', dir);
  assert.equal(store.currentTenantId(), null);
  assert.throws(() => store.currentDb(), /TENANT_CONTEXT_REQUIRED/);
  assert.equal(fs.existsSync(path.join(dir, 'db.json')), false);
  // 现有 legacy db.json 不会被云模式自动读取
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'db.json'), JSON.stringify({ settings: { shopName: '博爱' }, customers: [{ id: 'legacy-c' }], prescriptions: [] }));
  assert.throws(() => store.currentDb(), /TENANT_CONTEXT_REQUIRED/);
});

test('cloud 模式两个租户数据按目录隔离、落盘并在重启后各自恢复', () => {
  const dir = tempDir();
  const store = makeStore('cloud', dir);
  store.ensureTenant('tenant-a');
  store.ensureTenant('tenant-b');
  store.runWithTenant('tenant-a', () => {
    store.currentDb().customers.push({ id: 'a1', name: 'A客户' });
    store.saveTenant('tenant-a');
  });
  store.runWithTenant('tenant-b', () => {
    store.currentDb().customers.push({ id: 'b1', name: 'B客户' });
    store.saveTenant('tenant-b');
  });
  store.flushAll();
  assert.equal(fs.existsSync(path.join(dir, 'tenants', 'tenant-a', 'db.json')), true);
  assert.equal(fs.existsSync(path.join(dir, 'tenants', 'tenant-b', 'db.json')), true);
  assert.equal(fs.existsSync(path.join(dir, 'db.json')), false);

  const store2 = makeStore('cloud', dir);
  assert.deepEqual(store2.runWithTenant('tenant-a', () => store2.currentDb().customers.map((c) => c.id)), ['a1']);
  assert.deepEqual(store2.runWithTenant('tenant-b', () => store2.currentDb().customers.map((c) => c.id)), ['b1']);
  const registry = JSON.parse(fs.readFileSync(path.join(dir, 'platform.json'), 'utf8'));
  assert.deepEqual(Object.keys(registry.tenants).sort(), ['tenant-a', 'tenant-b']);
});

test('db 代理始终取当前异步上下文所属租户（并发请求不串数据）', async () => {
  const dir = tempDir();
  const store = makeStore('cloud', dir);
  store.ensureTenant('tenant-a');
  store.ensureTenant('tenant-b');
  const proxy = store.createDbProxy();
  const out = await Promise.all([
    store.runWithTenant('tenant-a', async () => {
      await new Promise((r) => setTimeout(r, 15));
      proxy.customers.push({ id: 'a' });
      return proxy.customers.map((c) => c.id);
    }),
    store.runWithTenant('tenant-b', async () => {
      await new Promise((r) => setTimeout(r, 5));
      proxy.customers.push({ id: 'b' });
      return proxy.customers.map((c) => c.id);
    }),
  ]);
  assert.deepEqual(out, [['a'], ['b']]);
});

test('非法 tenantId（路径穿越）被拒绝', () => {
  for (const bad of ['', '../x', 'a/b', 'a..b', 'a\\b', '.', '..', 'a b', 'x'.repeat(65), null, 123]) {
    assert.throws(() => assertTenantId(bad), /INVALID_TENANT_ID/);
  }
  assert.equal(assertTenantId('tenant-A_1.x'), 'tenant-A_1.x');
});

test('知识库令牌按租户映射：只匹配启用且令牌一致的租户；停用租户不命中', () => {
  const dir = tempDir();
  const store = makeStore('cloud', dir);
  store.ensureTenant('tenant-a');
  store.ensureTenant('tenant-b');
  store.ensureTenant('tenant-c');
  store.runWithTenant('tenant-a', () => {
    store.currentDb().knowledgeSync = { token: 'tok-a', enabled: true };
    store.saveTenant('tenant-a');
  });
  store.runWithTenant('tenant-b', () => {
    store.currentDb().knowledgeSync = { token: 'tok-b', enabled: false };
    store.saveTenant('tenant-b');
  });
  store.runWithTenant('tenant-c', () => {
    store.currentDb().knowledgeSync = { token: 'tok-c', enabled: true };
    store.saveTenant('tenant-c');
  });
  store.flushAll();
  const matcher = (a, b) => a === b;
  assert.equal(store.findTenantByKbToken('tok-a', matcher), 'tenant-a');
  assert.equal(store.findTenantByKbToken('tok-b', matcher), null);
  assert.equal(store.findTenantByKbToken('tok-c', matcher), 'tenant-c');
  assert.equal(store.findTenantByKbToken('tok-unknown', matcher), null);
  assert.equal(store.findTenantByKbToken('', matcher), null);
});

/* ---------------- Kaypal 鉴权客户端 ---------------- */
test('parseConfig：standalone 不要求凭据；cloud 校验 https origin 与凭据且不回显凭据', () => {
  const standalone = kaypal.parseConfig({ DEPLOY_MODE: 'standalone' });
  assert.equal(standalone.mode, 'standalone');
  assert.equal(standalone.credential, '');

  const cloud = kaypal.parseConfig({ DEPLOY_MODE: 'cloud', KAYPAL_API_ORIGIN: 'https://vip.kaypal.cn', KAYPAL_APP_CREDENTIAL: 'secret-xyz' });
  assert.equal(cloud.mode, 'cloud');
  assert.equal(cloud.apiOrigin, 'https://vip.kaypal.cn');
  assert.equal(cloud.appId, 'cn.kaypal.original.optical');

  assert.throws(() => kaypal.parseConfig({ DEPLOY_MODE: 'cloud' }), /KAYPAL_APP_CREDENTIAL/);
  assert.throws(() => kaypal.parseConfig({ DEPLOY_MODE: 'cloud', KAYPAL_API_ORIGIN: 'http://vip.kaypal.cn', KAYPAL_APP_CREDENTIAL: 'x' }), /HTTPS/);
  assert.throws(() => kaypal.parseConfig({ DEPLOY_MODE: 'cloud', KAYPAL_API_ORIGIN: 'https://vip.kaypal.cn/path', KAYPAL_APP_CREDENTIAL: 'x' }), /HTTPS/);
  assert.throws(() => kaypal.parseConfig({ DEPLOY_MODE: 'cloud', KAYPAL_API_ORIGIN: 'https://user:pw@vip.kaypal.cn', KAYPAL_APP_CREDENTIAL: 'x' }), /HTTPS/);
  try {
    kaypal.parseConfig({ DEPLOY_MODE: 'cloud', KAYPAL_APP_CREDENTIAL: 'x'.repeat(3), KAYPAL_API_ORIGIN: 'ftp://x' });
  } catch (error) {
    assert.equal(String(error.message).includes('x'.repeat(3)), false);
  }
});

test('exchangeLaunchCode：带 x-kaypal-api-key 调 token/exchange 并校验主体字段', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return fakeResponse(200, {
      access_token: 'app-session-token-value', token_type: 'Bearer', expires_in: 300, token_use: 'app_session',
      user_id: 'u1', tenant_id: 'tenant-baotai', app_id: 'cn.kaypal.original.optical', instance_id: 'inst-1', client_id: 'cn.kaypal.original.optical', request_id: 'req-1',
    });
  };
  const result = await kaypal.exchangeLaunchCode(cloudConfig(), 'launch-code-1', { fetchImpl });
  assert.equal(result.ok, true);
  assert.equal(result.session.tenantId, 'tenant-baotai');
  assert.equal(result.session.userId, 'u1');
  assert.equal(calls[0].url, 'https://vip.kaypal.cn/api/v1/apps/token/exchange');
  assert.equal(calls[0].init.headers['x-kaypal-api-key'], 'test-only-credential-value');
  assert.deepEqual(JSON.parse(calls[0].init.body), { code: 'launch-code-1' });
});

test('exchangeLaunchCode：个人租户 / appId 不符 / 过期 TTL / 上游错误都被拒绝且不泄漏密钥', async () => {
  const payload = {
    access_token: 'tok', token_type: 'Bearer', expires_in: 300, token_use: 'app_session',
    user_id: 'u1', tenant_id: 'tenant-x', app_id: 'cn.kaypal.original.optical', instance_id: 'inst-1', client_id: 'cn.kaypal.original.optical',
  };
  const run = async (body, status = 200) => kaypal.exchangeLaunchCode(cloudConfig(), 'code', { fetchImpl: async () => fakeResponse(status, body) });

  const personal = await run({ ...payload, tenant_id: 'personal-u1' });
  assert.equal(personal.ok, false);
  assert.equal(personal.code, 'KAYPAL_PERSONAL_TENANT_FORBIDDEN');

  const wrongApp = await run({ ...payload, app_id: 'cc.jiuzhangai.crm' });
  assert.equal(wrongApp.ok, false);
  assert.equal(wrongApp.code, 'KAYPAL_APP_MISMATCH');

  const badTtl = await run({ ...payload, expires_in: 5 });
  assert.equal(badTtl.ok, false);
  assert.equal(badTtl.code, 'KAYPAL_INVALID_SESSION');

  const denied = await run({ error: { code: 'invalid_launch_code', message: 'secret detail test-only-credential-value' } }, 400);
  assert.equal(denied.ok, false);
  assert.equal(denied.code, 'invalid_launch_code');
  assert.equal(JSON.stringify(denied).includes('test-only-credential-value'), false);
  assert.equal('body' in denied, false);
});

test('exchangeOidcCode：PKCE 换票只收录 Bearer access_token，错误不透传上游报文', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return fakeResponse(200, { access_token: 'oidc-access-token-value', token_type: 'Bearer', expires_in: 3600, id_token: 'ignored' });
  };
  const result = await kaypal.exchangeOidcCode(cloudConfig(), {
    code: 'oidc-code-1', redirectUri: 'https://optical.opensource.kaypal.cn/api/kaypal/oidc/callback', codeVerifier: 'verifier-1',
  }, { fetchImpl });
  assert.equal(result.ok, true);
  assert.equal(result.accessToken, 'oidc-access-token-value');
  assert.equal(calls[0].url, 'https://vip.kaypal.cn/api/oidc/token');
  assert.equal(calls[0].init.headers['x-kaypal-api-key'], undefined);
  assert.equal(calls[0].init.headers['content-type'], 'application/x-www-form-urlencoded');
  const form = new URLSearchParams(calls[0].init.body);
  assert.equal(form.get('grant_type'), 'authorization_code');
  assert.equal(form.get('client_id'), 'cn.kaypal.original.optical');
  assert.equal(form.get('code'), 'oidc-code-1');
  assert.equal(form.get('code_verifier'), 'verifier-1');
  assert.equal(form.get('redirect_uri'), 'https://optical.opensource.kaypal.cn/api/kaypal/oidc/callback');

  const invalidShape = await kaypal.exchangeOidcCode(cloudConfig(), { code: 'c', redirectUri: 'https://x/cb', codeVerifier: 'v' }, {
    fetchImpl: async () => fakeResponse(200, { access_token: 'tok', token_type: 'mac' }),
  });
  assert.equal(invalidShape.ok, false);
  assert.equal(invalidShape.code, 'KAYPAL_INVALID_OIDC_TOKEN');
  const denied = await kaypal.exchangeOidcCode(cloudConfig(), { code: 'c', redirectUri: 'https://x/cb', codeVerifier: 'v' }, {
    fetchImpl: async () => fakeResponse(400, { error: 'invalid_grant', error_description: 'secret detail test-only-credential-value' }),
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, 'invalid_grant');
  assert.equal(JSON.stringify(denied).includes('secret'), false);
});

test('exchangeOidcAccessToken：服务端凭据 + OIDC access_token 换 app_session 并校验主体', async () => {
  const calls = [];
  const okBody = {
    access_token: 'app-session-from-browser', token_type: 'Bearer', expires_in: 300, token_use: 'app_session',
    user_id: 'u1', tenant_id: 'tenant-baotai', app_id: 'cn.kaypal.original.optical', instance_id: 'web-1', client_id: 'cn.kaypal.original.optical',
  };
  const fetchImpl = async (url, init) => { calls.push({ url, init }); return fakeResponse(200, okBody); };
  const result = await kaypal.exchangeOidcAccessToken(cloudConfig(), 'oidc-access-token-value', { fetchImpl });
  assert.equal(result.ok, true);
  assert.equal(result.session.tenantId, 'tenant-baotai');
  assert.equal(calls[0].url, 'https://vip.kaypal.cn/api/v1/apps/session/browser-exchange');
  assert.equal(calls[0].init.headers['x-kaypal-api-key'], 'test-only-credential-value');
  assert.equal(calls[0].init.headers.authorization, 'Bearer oidc-access-token-value');

  const missingTenant = await kaypal.exchangeOidcAccessToken(cloudConfig(), 'tok', {
    fetchImpl: async () => fakeResponse(403, { error: { code: 'TENANT_REQUIRED' } }),
  });
  assert.equal(missingTenant.ok, false);
  assert.equal(missingTenant.code, 'TENANT_REQUIRED');
  const personal = await kaypal.exchangeOidcAccessToken(cloudConfig(), 'tok', {
    fetchImpl: async () => fakeResponse(200, { ...okBody, tenant_id: 'personal-u1' }),
  });
  assert.equal(personal.ok, false);
  assert.equal(personal.code, 'KAYPAL_PERSONAL_TENANT_FORBIDDEN');
});

test('fetchPrincipal：校验 ok/protocolVersion/entitlement/appId/tenantId/expiresAt', async () => {
  const okBody = {
    ok: true, protocolVersion: 1, entitlement: { allowed: true },
    principal: { userId: 'u1', tenantId: 'tenant-baotai', appId: 'cn.kaypal.original.optical', instanceId: 'inst-1', displayName: '店主', role: 'owner', expiresAt: Math.floor(Date.now() / 1000) + 300 },
  };
  let lastInit = null;
  const fetchImpl = async (url, init) => { lastInit = init; return fakeResponse(200, okBody); };
  const result = await kaypal.fetchPrincipal(cloudConfig(), 'app-session-token-value', { fetchImpl });
  assert.equal(result.ok, true);
  assert.equal(result.principal.role, 'owner');
  assert.equal(lastInit.headers.authorization, 'Bearer app-session-token-value');

  const denied = await kaypal.fetchPrincipal(cloudConfig(), 'tok', { fetchImpl: async () => fakeResponse(200, { ...okBody, entitlement: { allowed: false } }) });
  assert.equal(denied.code, 'ENTITLEMENT_DENIED');
  const revoked = await kaypal.fetchPrincipal(cloudConfig(), 'tok', { fetchImpl: async () => fakeResponse(401, { error: { code: 'MEMBERSHIP_REVOKED' } }) });
  assert.equal(revoked.code, 'MEMBERSHIP_REVOKED');
  const wrongTenant = await kaypal.fetchPrincipal(cloudConfig(), 'tok', { fetchImpl: async () => fakeResponse(200, { ...okBody, principal: { ...okBody.principal, tenantId: 'personal-u1' } }) });
  assert.equal(wrongTenant.code, 'KAYPAL_PERSONAL_TENANT_FORBIDDEN');
  const wrongApp = await kaypal.fetchPrincipal(cloudConfig(), 'tok', { fetchImpl: async () => fakeResponse(200, { ...okBody, principal: { ...okBody.principal, appId: 'other' } }) });
  assert.equal(wrongApp.code, 'KAYPAL_APP_MISMATCH');
});

test('refreshAppSession：刷新前后主体绑定必须完全一致；不一致拒绝', async () => {
  const session = { accessToken: 'old-token', userId: 'u1', tenantId: 'tenant-baotai', appId: 'cn.kaypal.original.optical', instanceId: 'inst-1', clientId: 'cn.kaypal.original.optical', expiresAt: 1, requestId: 'req-old' };
  const base = { access_token: 'new-token', token_type: 'Bearer', expires_in: 300, token_use: 'app_session', user_id: 'u1', tenant_id: 'tenant-baotai', app_id: 'cn.kaypal.original.optical', instance_id: 'inst-1', client_id: 'cn.kaypal.original.optical', request_id: 'req-new' };
  const ok = await kaypal.refreshAppSession(cloudConfig(), session, { fetchImpl: async () => fakeResponse(200, base) });
  assert.equal(ok.ok, true);
  assert.equal(ok.session.accessToken, 'new-token');
  assert.equal(ok.session.tenantId, 'tenant-baotai');
  assert.equal(ok.session.requestId, 'req-old');

  const mismatched = await kaypal.refreshAppSession(cloudConfig(), session, { fetchImpl: async () => fakeResponse(200, { ...base, tenant_id: 'tenant-other' }) });
  assert.equal(mismatched.ok, false);
  assert.equal(mismatched.code, 'KAYPAL_SESSION_BINDING_MISMATCH');

  const revoked = await kaypal.refreshAppSession(cloudConfig(), session, { fetchImpl: async () => fakeResponse(403, { error: { code: 'ENTITLEMENT_DENIED' } }) });
  assert.equal(revoked.ok, false);
  assert.equal(revoked.code, 'ENTITLEMENT_DENIED');
});

test('shouldRefresh 在剩余 <= 60s 时触发续期', () => {
  const now = 1_000_000;
  assert.equal(kaypal.shouldRefresh({ expiresAt: now + 30_000 }, now), true);
  assert.equal(kaypal.shouldRefresh({ expiresAt: now + 61_000 }, now), false);
  assert.equal(kaypal.shouldRefresh(null, now), true);
});

/* ---------------- CRM 会话 / Cookie / CSRF ---------------- */
test('CrmSessionStore：创建/读取/销毁/过期', () => {
  let clock = 1000;
  const store = new sessionLib.CrmSessionStore({ ttlMs: 5000, now: () => clock });
  const s = store.create({ tenantId: 'tenant-a', userId: 'u1', appSession: { accessToken: 't' }, principal: { role: 'owner' }, crmRole: 'owner' });
  assert.equal(store.get(s.id).tenantId, 'tenant-a');
  assert.equal(store.get(s.id).crmRole, 'owner');
  clock += 6000;
  assert.equal(store.get(s.id), null);
  const s2 = store.create({ tenantId: 'tenant-b', userId: 'u2', appSession: {} });
  store.destroyForTenant('tenant-b');
  assert.equal(store.get(s2.id), null);
});

test('Cookie 与会话头：HttpOnly/Secure/SameSite=Lax/Path=/，清除置 Max-Age=0', () => {
  const header = sessionLib.cookieHeader('random-session-id', { maxAge: 60 });
  assert.match(header, /^oc_session=random-session-id;/);
  assert.match(header, /HttpOnly/);
  assert.match(header, /Secure/);
  assert.match(header, /SameSite=Lax/);
  assert.match(header, /Path=\//);
  assert.match(header, /Max-Age=60/);
  const cleared = sessionLib.clearCookieHeader({ secure: false });
  assert.match(cleared, /Max-Age=0/);
  assert.equal(/Secure/.test(cleared), false);
  assert.deepEqual(sessionLib.parseCookies('a=1; oc_session=abc%2Bdef; theme=dark'), { a: '1', oc_session: 'abc+def', theme: 'dark' });
});

test('同源校验：Origin 匹配通过、跨源/缺失拒绝、Referer 可兜底', () => {
  const base = 'https://optical.opensource.kaypal.cn';
  const req = (headers) => ({ headers: headers || {}, socket: {} });
  assert.equal(sessionLib.sameOriginOk(req({ origin: base, host: 'optical.opensource.kaypal.cn' }), base), true);
  assert.equal(sessionLib.sameOriginOk(req({ origin: 'https://evil.example', host: 'optical.opensource.kaypal.cn' }), base), false);
  assert.equal(sessionLib.sameOriginOk(req({ origin: 'null' }), base), false);
  assert.equal(sessionLib.sameOriginOk(req({ referer: base + '/settings', host: 'optical.opensource.kaypal.cn' }), base), true);
  assert.equal(sessionLib.sameOriginOk(req({ referer: 'https://evil.example/x' }), base), false);
  assert.equal(sessionLib.sameOriginOk(req({ host: 'optical.opensource.kaypal.cn' }), base), false);
  assert.equal(sessionLib.isStateChangingMethod('GET'), false);
  assert.equal(sessionLib.isStateChangingMethod('POST'), true);
  assert.equal(sessionLib.isStateChangingMethod('DELETE'), true);
});

/* ---------------- CRM 角色与权限 ---------------- */
test('初始 CRM 角色：Kaypal owner/admin → owner；其他 → staff，owner 只属于 Kaypal 管理员', () => {
  assert.equal(roles.initialCrmRole('owner'), 'owner');
  assert.equal(roles.initialCrmRole('admin'), 'owner');
  assert.equal(roles.initialCrmRole('member'), 'staff');
  assert.equal(roles.initialCrmRole('finance'), 'staff');

  const db = { tenantUsers: [] };
  const owner = roles.ensureTenantUser(db, { userId: 'u1', tenantId: 't1', role: 'owner', displayName: '店主' });
  assert.equal(owner.user.crmRole, 'owner');
  const member = roles.ensureTenantUser(db, { userId: 'u2', tenantId: 't1', role: 'member', displayName: '员工' });
  assert.equal(member.user.crmRole, 'staff');

  // Kaypal 角色降为 member 后，有效角色不能仍是 owner
  const resolved = roles.resolveCrmRole(db, { userId: 'u1', tenantId: 't1', role: 'member', displayName: '店主' });
  assert.equal(resolved.role, 'store_manager');
  assert.equal(resolved.isKaypalAdmin, false);
  // 禁用员工 → 无角色
  const disabled = roles.ensureTenantUser(db, { userId: 'u2', tenantId: 't1', role: 'member', displayName: '员工' });
  assert.equal(disabled.user.crmRole, 'staff');
  db.tenantUsers.find((u) => u.kaypalUserId === 'u2').active = false;
  assert.equal(roles.resolveCrmRole(db, { userId: 'u2', tenantId: 't1', role: 'member' }).role, null);
});

test('权限矩阵：staff 只有日常业务；store_manager 可管理门店；仅 owner 可管理知识库/完整备份', () => {
  assert.equal(roles.can('staff', 'business.write'), true);
  assert.equal(roles.can('staff', 'manage.settings'), false);
  assert.equal(roles.can('staff', 'kb.manage'), false);
  assert.equal(roles.can('store_manager', 'manage.settings'), true);
  assert.equal(roles.can('store_manager', 'manage.bulk'), true);
  assert.equal(roles.can('store_manager', 'kb.manage'), false);
  assert.equal(roles.can('store_manager', 'data.backup'), false);
  assert.equal(roles.can('owner', 'kb.manage'), true);
  assert.equal(roles.can('owner', 'data.backup'), true);
  assert.equal(roles.can('none', 'business.read'), false);
});

/* ---------------- 阶段 2：博爱既有数据绑定 ---------------- */
test('阶段2绑定码：只存哈希、错误码拒绝、绑定后字节原样复制且租户数据/知识库令牌保留、一次性', () => {
  const dir = tempDir();
  const legacy = {
    settings: { shopName: '博爱眼科配镜中心' },
    customers: [{ id: 'c1' }, { id: 'c2' }],
    prescriptions: [{ id: 'p1' }],
    knowledgeSync: { token: 'legacy-kb-token-value', enabled: true, docVersions: { 'crm-a': { updatedAt: '2026-01-01T00:00:00.000Z' } } },
  };
  const legacyRaw = Buffer.from(JSON.stringify(legacy), 'utf8');
  fs.writeFileSync(path.join(dir, 'db.json'), legacyRaw);

  const store = makeStore('cloud', dir);
  store.ensureTenant('tenant-baotai');
  const created = store.createPendingBinding({ ttlMinutes: 60 });
  assert.equal(created.ok, true);
  const platformRaw = fs.readFileSync(path.join(dir, 'platform.json'), 'utf8');
  assert.equal(platformRaw.includes(created.code), false, 'platform.json 不能保存明文绑定码');
  assert.equal(platformRaw.includes('legacy-kb-token-value'), false);

  assert.equal(store.bindLegacyData('tenant-baotai', 'wrong-code-value-1234').error, 'INVALID_BIND_CODE');
  const bound = store.bindLegacyData('tenant-baotai', created.code);
  assert.equal(bound.ok, true);
  assert.deepEqual(bound.counts, {
    customers: 2, prescriptions: 1, members: 0, memberCards: 0, memberTxns: 0,
    coupons: 0, couponGrants: 0, activities: 0, followUps: 0, staff: 0,
  });
  // 目标文件与旧库源文件字节完全一致（业务数据零改写）；旧库保留作回滚源
  const targetFile = path.join(dir, 'tenants', 'tenant-baotai', 'db.json');
  assert.equal(fs.readFileSync(targetFile).equals(legacyRaw), true);
  assert.equal(fs.readFileSync(path.join(dir, 'db.json')).equals(legacyRaw), true);

  const loaded = store.runWithTenant('tenant-baotai', () => store.currentDb());
  assert.equal(loaded.customers.length, 2);
  assert.equal(loaded.knowledgeSync.token, 'legacy-kb-token-value');
  assert.equal(loaded.settings.shopName, '博爱眼科配镜中心');
  assert.equal(store.getTenantRecord('tenant-baotai').shopName, '博爱眼科配镜中心');
  assert.equal(store.getTenantRecord('tenant-baotai').legacyBound, true);
  // 一次性：换租户或再次提交都拒绝
  assert.equal(store.bindLegacyData('tenant-baotai', created.code).error, 'ALREADY_BOUND');
  assert.equal(store.bindLegacyData('tenant-other', created.code).error, 'ALREADY_BOUND');
  assert.equal(store.getBindingStatus().bound.tenantId, 'tenant-baotai');
  assert.equal(store.getBindingStatus().pending, null);
});

test('阶段2绑定码：过期失效；目标租户已有业务数据拒绝覆盖；撤销后不可用', async () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'db.json'), JSON.stringify({ settings: { shopName: '旧店' }, customers: [{ id: 'c1' }], prescriptions: [] }));
  const store = makeStore('cloud', dir);
  store.ensureTenant('tenant-a');
  const created = store.createPendingBinding({ ttlMinutes: 0.0001 });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(store.bindLegacyData('tenant-a', created.code).error, 'BIND_CODE_EXPIRED');

  const created2 = store.createPendingBinding({ ttlMinutes: 60 });
  store.runWithTenant('tenant-a', () => { store.currentDb().customers.push({ id: 'existing' }); });
  assert.equal(store.bindLegacyData('tenant-a', created2.code).error, 'TENANT_ALREADY_HAS_DATA');

  const platform = store.reloadPlatform();
  delete platform.pendingBinding;
  store._persistPlatform();
  assert.equal(store.bindLegacyData('tenant-b', created2.code).error, 'NO_PENDING_BINDING');
});

test('角色修改：非 owner 不能改；非 Kaypal 管理员不能提为 owner；不能降级/禁用自己', () => {
  const db = { tenantUsers: [] };
  roles.ensureTenantUser(db, { userId: 'owner1', tenantId: 't1', role: 'owner', displayName: '店主' });
  roles.ensureTenantUser(db, { userId: 'staff1', tenantId: 't1', role: 'member', displayName: '员工' });
  const ownerActor = { user: db.tenantUsers.find((u) => u.kaypalUserId === 'owner1'), role: 'owner' };
  const staffActor = { user: db.tenantUsers.find((u) => u.kaypalUserId === 'staff1'), role: 'staff' };

  assert.equal(roles.updateTenantUserRole(db, staffActor, 'staff1', { crmRole: 'store_manager' }).error, 'FORBIDDEN');
  assert.equal(roles.updateTenantUserRole(db, ownerActor, 'staff1', { crmRole: 'owner' }).error, 'OWNER_REQUIRES_KAYPAL_ADMIN');
  assert.equal(roles.updateTenantUserRole(db, ownerActor, 'staff1', { crmRole: 'store_manager' }).ok, true);
  assert.equal(roles.updateTenantUserRole(db, ownerActor, 'owner1', { crmRole: 'staff' }).error, 'CANNOT_DEMOTE_SELF');
  assert.equal(roles.updateTenantUserRole(db, ownerActor, 'owner1', { active: false }).error, 'CANNOT_DISABLE_SELF');
  assert.equal(roles.updateTenantUserRole(db, ownerActor, 'nobody', { crmRole: 'staff' }).error, 'NOT_FOUND');
});
