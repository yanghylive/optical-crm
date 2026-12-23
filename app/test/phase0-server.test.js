'use strict';
/**
 * 阶段 0 集成测试：
 *   1) standalone 回归：原密码登录 + Bearer 兼容 + Cookie 会话 + 知识库订阅
 *   2) cloud 模式：/api/kaypal/launch 换票 → Cookie 会话 → 每请求 principal 复核 →
 *      租户隔离（A/B）→ 角色越权矩阵 → 撤销/过期/刷新 → 知识库按租户令牌隔离。
 * 用本地 mock Kaypal 服务替代线上（显式 CRM_TEST_MOCK_KAYPAL=1 + 回环 http）。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const SERVER = path.join(__dirname, '..', 'server.js');
const APP_ID = 'cn.kaypal.original.optical';
const PUBLIC_BASE = 'https://optical.opensource.kaypal.cn';
const CREDENTIAL = 'test-cloud-credential-value';

function request(port, options) {
  const opts = options || {};
  return new Promise((resolve, reject) => {
    const body = opts.body === undefined ? null : (typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body));
    const headers = { ...(opts.headers || {}) };
    if (body !== null && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) headers['content-type'] = 'application/json';
    if (body !== null) headers['content-length'] = Buffer.byteLength(body);
    const req = http.request({ host: '127.0.0.1', port, method: opts.method || 'GET', path: opts.path, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (_) { /* 非 JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

function cookieFromResponse(res) {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : (raw ? [raw] : []);
  const joined = list.join('\n');
  const match = /oc_session=([^;]*)/.exec(joined);
  return { header: list[0] || '', value: match ? match[1] : '', all: joined };
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const srv = http.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

async function waitHealth(port, child) {
  const started = Date.now();
  while (Date.now() - started < 45000) {
    if (child.exitCode !== null) throw new Error(`server exited early: ${child.exitCode}`);
    try {
      const res = await request(port, { path: '/api/health' });
      if (res.status === 200 && res.json && res.json.ok) return res.json;
    } catch (_) { /* 尚未监听 */ }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error('server health timeout');
}

async function startCrm(env, extra) {
  const port = await freePort();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'optical-crm-it-'));
  if (extra && typeof extra.prepareDataDir === 'function') extra.prepareDataDir(dir);
  const child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, PORT: String(port), CRM_DATA_DIR: dir, SEED_DEMO: '0', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  let stdout = '';
  child.stdout.on('data', (d) => { stdout += String(d); });
  child.stderr.on('data', (d) => { stderr += String(d); });
  try {
    const health = await waitHealth(port, child);
    return { port, dir, child, health, getStderr: () => stderr, getStdout: () => stdout };
  } catch (error) {
    await stopCrm({ child });
    throw new Error(`${error.message}; stderr=${stderr}; stdout=${stdout}`);
  }
}

async function stopCrm(app) {
  if (!app || !app.child || app.child.exitCode !== null) return;
  await new Promise((resolve) => {
    const timer = setTimeout(() => { try { app.child.kill('SIGKILL'); } catch (_) {} resolve(); }, 2000);
    app.child.once('exit', () => { clearTimeout(timer); resolve(); });
    try { app.child.kill(); } catch (_) { clearTimeout(timer); resolve(); }
  });
}

/* ==================== standalone 回归 ==================== */
test('standalone：原密码登录、Cookie 会话、Bearer 兼容、知识库订阅均与旧版兼容', async () => {
  const app = await startCrm({ DEPLOY_MODE: 'standalone' });
  try {
    assert.equal(app.health.mode, 'standalone');
    const noAuth = await request(app.port, { path: '/api/bootstrap' });
    assert.equal(noAuth.status, 401);
    assert.equal(noAuth.json.mode, 'standalone');

    const login = await request(app.port, { method: 'POST', path: '/api/login', body: { password: 'admin123' } });
    assert.equal(login.status, 200);
    const cookie = cookieFromResponse(login);
    assert.match(cookie.header, /oc_session=/);
    assert.match(cookie.header, /HttpOnly/);
    assert.match(cookie.header, /SameSite=Lax/);
    assert.ok(login.json.token, 'standalone 仍返回 Bearer token 供既有 API 客户端使用');
    assert.equal(login.json.mustChange, true);

    const boot = await request(app.port, { path: '/api/bootstrap', headers: { cookie: `oc_session=${cookie.value}` } });
    assert.equal(boot.status, 200);
    assert.equal(boot.json.context.mode, 'standalone');
    assert.equal(boot.json.context.user.crmRole, 'owner');
    assert.equal(boot.json.context.permissions.kb, true);

    // Bearer 兼容（无 Cookie）
    const bearer = await request(app.port, { path: '/api/customers', headers: { authorization: `Bearer ${login.json.token}` } });
    assert.equal(bearer.status, 200);

    // 创建客户（通过 Cookie）
    const created = await request(app.port, { method: 'POST', path: '/api/customers', headers: { cookie: `oc_session=${cookie.value}` }, body: { name: '独立版客户', phone: '13800000000' } });
    assert.equal(created.status, 200);
    assert.equal(created.json.name, '独立版客户');

    // 知识库授权 + feed（standalone 行为不变）
    const auth = await request(app.port, { method: 'POST', path: '/api/kb/sync/authorize', headers: { cookie: `oc_session=${cookie.value}` }, body: {} });
    assert.equal(auth.status, 200);
    assert.match(auth.json.authHeaderValue, /^Bearer /);
    const feed = await request(app.port, { path: '/api/kb/feed', headers: { authorization: auth.json.authHeaderValue } });
    assert.equal(feed.status, 200);
    assert.match(feed.text, /<rss/);
    assert.match(feed.text, /\/api\/kb\/dataset\/crm-customers\.csv/);
    assert.match(feed.text, /crm:dataset-customers/);

    // 结构化数据表：必须同样带 Bearer 令牌；默认不含手机号；CSV 表头固定
    const csvNoAuth = await request(app.port, { path: '/api/kb/dataset/crm-customers.csv' });
    assert.equal(csvNoAuth.status, 401);
    const csv = await request(app.port, { path: '/api/kb/dataset/crm-customers.csv', headers: { authorization: auth.json.authHeaderValue } });
    assert.equal(csv.status, 200);
    assert.match(csv.headers['content-type'], /text\/csv/);
    assert.match(csv.text.split('\r\n')[0], /^customer_id,name,gender,age,phone,/);
    const csvLine = csv.text.split('\r\n').find((line) => line.includes('独立版客户')) || '';
    assert.ok(csvLine, '客户 CSV 应包含刚创建的客户');
    assert.equal(csv.text.includes('13800000000'), false, '默认不导出手机号');
    const csvPres = await request(app.port, { path: '/api/kb/dataset/crm-prescriptions.csv', headers: { authorization: auth.json.authHeaderValue } });
    assert.equal(csvPres.status, 200);
    assert.match(csvPres.text.split('\r\n')[0], /^record_id,customer_id,customer_name,date,amount,/);
    const csvMissing = await request(app.port, { path: '/api/kb/dataset/not-exist.csv', headers: { authorization: auth.json.authHeaderValue } });
    assert.equal(csvMissing.status, 404);

    const logout = await request(app.port, { method: 'POST', path: '/api/logout', headers: { cookie: `oc_session=${cookie.value}` } });
    assert.equal(logout.status, 200);
    const afterLogout = await request(app.port, { path: '/api/bootstrap', headers: { cookie: `oc_session=${cookie.value}` } });
    assert.equal(afterLogout.status, 401);
  } finally {
    await stopCrm(app);
  }
});

/* ==================== cloud 模式 ==================== */
function createMockKaypal() {
  const state = {
    exchangeCalls: 0,
    refreshCalls: 0,
    principalCalls: 0,
    lastApiKey: '',
    tokens: new Map(), // token -> { userId, tenantId, instanceId, role, displayName, status }
    codes: new Map(), // code -> { userId, tenantId, instanceId, role, displayName, ttl, token, refreshToken, refreshTtl }
    oidcTokenCalls: 0,
    browserExchanges: 0,
    lastOidcForm: null,
    oidcCodes: new Map(), // code -> { accessToken }
    browserTokens: new Map(), // OIDC access token -> app_session mapping / error
  };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body = {};
      try { body = raw ? JSON.parse(raw) : {}; } catch (_) { body = {}; }
      const send = (status, payload) => {
        res.statusCode = status;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(payload));
      };
      if (req.url === '/api/oidc/token' && req.method === 'POST') {
        state.oidcTokenCalls++;
        const form = new URLSearchParams(raw);
        state.lastOidcForm = Object.fromEntries(form.entries());
        if (form.get('client_id') !== APP_ID) return send(400, { error: 'invalid_client' });
        const entry = state.oidcCodes.get(form.get('code'));
        if (!entry) return send(400, { error: 'invalid_grant' });
        state.oidcCodes.delete(form.get('code'));
        return send(200, { access_token: entry.accessToken, token_type: 'Bearer', expires_in: 3600, id_token: 'ignored' });
      }
      state.lastApiKey = req.headers['x-kaypal-api-key'] || '';
      if (state.lastApiKey !== CREDENTIAL) return send(401, { error: { code: 'AUTH_REQUIRED' } });
      const bearer = (() => {
        const m = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '');
        return m ? m[1].trim() : '';
      })();
      if (req.url === '/api/v1/apps/session/browser-exchange' && req.method === 'POST') {
        state.browserExchanges++;
        const entry = state.browserTokens.get(bearer);
        if (!entry) return send(401, { error: { code: 'AUTH_REQUIRED' } });
        if (entry.errorCode) return send(entry.errorStatus || 403, { error: { code: entry.errorCode } });
        state.tokens.set(entry.token, {
          userId: entry.userId, tenantId: entry.tenantId, instanceId: entry.instanceId,
          role: entry.role, displayName: entry.displayName, status: 'active',
        });
        return send(200, {
          access_token: entry.token, token_type: 'Bearer', expires_in: entry.ttl || 300, token_use: 'app_session',
          user_id: entry.userId, tenant_id: entry.tenantId, app_id: APP_ID, instance_id: entry.instanceId,
          request_id: 'req-browser', client_id: APP_ID, return_to: '',
        });
      }
      if (req.url === '/api/v1/apps/token/exchange' && req.method === 'POST') {
        state.exchangeCalls++;
        const entry = state.codes.get(body.code);
        if (!entry) return send(400, { error: { code: 'invalid_launch_code' } });
        state.codes.delete(body.code); // 一次性
        const preset = state.tokens.get(entry.token);
        state.tokens.set(entry.token, {
          userId: entry.userId, tenantId: entry.tenantId, instanceId: entry.instanceId,
          role: entry.role, displayName: entry.displayName, status: (preset && preset.status) || 'active',
          replaceWith: entry.replaceWith || null,
        });
        return send(200, {
          access_token: entry.token, token_type: 'Bearer', expires_in: entry.ttl || 300, token_use: 'app_session',
          user_id: entry.userId, tenant_id: entry.tenantId, app_id: APP_ID, instance_id: entry.instanceId,
          request_id: 'req-1', client_id: APP_ID, return_to: '',
        });
      }
      if (req.url === '/api/v1/apps/session/principal' && req.method === 'POST') {
        state.principalCalls++;
        const info = state.tokens.get(bearer);
        if (!info) return send(401, { error: { code: 'AUTH_REQUIRED' } });
        if (info.status === 'AUTH_REQUIRED') return send(401, { error: { code: 'AUTH_REQUIRED' } });
        if (info.status === 'MEMBERSHIP_REVOKED') return send(401, { error: { code: 'MEMBERSHIP_REVOKED' } });
        if (info.status === 'ENTITLEMENT_DENIED') return send(403, { error: { code: 'ENTITLEMENT_DENIED' } });
        if (info.status === 'expire_soon') {
          return send(200, {
            ok: true, protocolVersion: 1, entitlement: { allowed: true },
            principal: { userId: info.userId, tenantId: info.tenantId, appId: APP_ID, instanceId: info.instanceId, displayName: info.displayName, role: info.role, expiresAt: Math.floor(Date.now() / 1000) + 20 },
          });
        }
        return send(200, {
          ok: true, protocolVersion: 1, entitlement: { allowed: true },
          principal: { userId: info.userId, tenantId: info.tenantId, appId: APP_ID, instanceId: info.instanceId, displayName: info.displayName, role: info.role, expiresAt: Math.floor(Date.now() / 1000) + 300 },
        });
      }
      if (req.url === '/api/v1/apps/token/refresh' && req.method === 'POST') {
        state.refreshCalls++;
        const info = state.tokens.get(bearer);
        if (!info) return send(401, { error: { code: 'AUTH_REQUIRED' } });
        if (info.status === 'MEMBERSHIP_REVOKED') return send(401, { error: { code: 'MEMBERSHIP_REVOKED' } });
        if (info.status === 'ENTITLEMENT_DENIED') return send(403, { error: { code: 'ENTITLEMENT_DENIED' } });
        const nextToken = info.replaceWith || (bearer + '-refreshed');
        state.tokens.set(nextToken, { ...info, status: 'active', replaceWith: null });
        return send(200, {
          access_token: nextToken, token_type: 'Bearer', expires_in: 300, token_use: 'app_session',
          user_id: info.userId, tenant_id: info.tenantId, app_id: APP_ID, instance_id: info.instanceId,
          request_id: 'req-refresh', client_id: APP_ID,
        });
      }
      return send(404, { error: { code: 'NOT_FOUND' } });
    });
  });
  return { server, state };
}

test('cloud：launch 换票、租户 A/B 隔离、角色矩阵、撤销/权益/刷新、知识库按租户令牌隔离', async () => {
  const mock = createMockKaypal();
  let app = null;
  await new Promise((resolve) => mock.server.listen(0, '127.0.0.1', resolve));
  try {
    const mockPort = mock.server.address().port;
    mock.state.codes.set('code-owner-a', { userId: 'u-owner-a', tenantId: 'tenant-a', instanceId: 'inst-a', role: 'owner', displayName: 'A店主', token: 'tok-owner-a' });
    mock.state.codes.set('code-staff-a', { userId: 'u-staff-a', tenantId: 'tenant-a', instanceId: 'inst-a', role: 'member', displayName: 'A员工', token: 'tok-staff-a' });
    mock.state.codes.set('code-owner-b', { userId: 'u-owner-b', tenantId: 'tenant-b', instanceId: 'inst-b', role: 'owner', displayName: 'B店主', token: 'tok-owner-b' });
    mock.state.codes.set('code-refresh', { userId: 'u-refresh', tenantId: 'tenant-c', instanceId: 'inst-c', role: 'owner', displayName: 'C店主', token: 'tok-refresh-old', ttl: 30, replaceWith: 'tok-refresh-new' });
    mock.state.codes.set('code-revoked', { userId: 'u-revoked', tenantId: 'tenant-d', instanceId: 'inst-d', role: 'owner', displayName: 'D店主', token: 'tok-revoked' });
    mock.state.codes.set('code-denied', { userId: 'u-denied', tenantId: 'tenant-e', instanceId: 'inst-e', role: 'owner', displayName: 'E店主', token: 'tok-denied' });
    mock.state.codes.set('code-expire-soon', { userId: 'u-expire', tenantId: 'tenant-f', instanceId: 'inst-f', role: 'owner', displayName: 'F店主', token: 'tok-expire-soon' });
    mock.state.codes.set('code-owner-g', { userId: 'u-owner-g', tenantId: 'tenant-g', instanceId: 'inst-g', role: 'owner', displayName: 'G店主', token: 'tok-owner-g' });
    mock.state.codes.set('code-staff-g', { userId: 'u-staff-g', tenantId: 'tenant-g', instanceId: 'inst-g', role: 'member', displayName: 'G员工', token: 'tok-staff-g' });

    app = await startCrm({
      DEPLOY_MODE: 'cloud',
      KAYPAL_API_ORIGIN: `http://127.0.0.1:${mockPort}`,
      KAYPAL_APP_CREDENTIAL: CREDENTIAL,
      KAYPAL_APP_ID: APP_ID,
      PUBLIC_BASE_URL: PUBLIC_BASE,
      CRM_TEST_MOCK_KAYPAL: '1',
    }, {
      prepareDataDir(dir) {
        // cloud 模式绝不能自动读取/泄露旧版 db.json
        fs.writeFileSync(path.join(dir, 'db.json'), JSON.stringify({ settings: { shopName: '旧版博爱' }, customers: [{ id: 'legacy-c', name: '旧版客户' }], prescriptions: [] }));
      },
    });

    const launch = async (code) => {
      const res = await request(app.port, { path: `/api/kaypal/launch?launch_code=${encodeURIComponent(code)}&client_id=${APP_ID}` });
      assert.equal(res.status, 302, `launch ${code} should redirect`);
      assert.equal(res.headers.location, '/');
      const cookie = cookieFromResponse(res);
      assert.match(cookie.header, /HttpOnly/);
      assert.match(cookie.header, /Secure/);
      assert.match(cookie.header, /SameSite=Lax/);
      assert.ok(cookie.value.length > 20);
      return cookie.value;
    };

    assert.equal(app.health.mode, 'cloud');
    assert.equal(mock.state.lastApiKey, '');
    assert.equal(fs.existsSync(path.join(app.dir, 'db.json')), true, '旧文件保持原样，不被读取或改写');

    // 无 Cookie → 401 cloud
    const unauth = await request(app.port, { path: '/api/bootstrap' });
    assert.equal(unauth.status, 401);
    assert.equal(unauth.json.mode, 'cloud');

    // 云模式禁用本地密码
    const localLogin = await request(app.port, { method: 'POST', path: '/api/login', body: { password: 'admin123' } });
    assert.equal(localLogin.status, 410);
    assert.equal(localLogin.json.code, 'LOCAL_PASSWORD_DISABLED');

    // 参数非法 → 400 页面（不回显 launch_code）
    const badLaunch = await request(app.port, { path: '/api/kaypal/launch?launch_code=secret-code-value' });
    assert.equal(badLaunch.status, 400);
    assert.equal(badLaunch.text.includes('secret-code-value'), false);

    // 一次性 code：重复使用失败
    const cookieA = await launch('code-owner-a');
    const replay = await request(app.port, { path: `/api/kaypal/launch?launch_code=code-owner-a&client_id=${APP_ID}` });
    assert.equal(replay.status, 401);
    assert.equal(mock.state.lastApiKey, CREDENTIAL);
    assert.equal(mock.state.exchangeCalls, 2, '重放也会请求上游，但一次性 code 已被消费');

    // 云模式 launch 对 client_id 不匹配 / 未带参数在调用上游前就拒绝
    const wrongClient = await request(app.port, { path: '/api/kaypal/launch?launch_code=x&client_id=other' });
    assert.equal(wrongClient.status, 400);

    // A 店主 bootstrap & 创建客户
    const bootA = await request(app.port, { path: '/api/bootstrap', headers: { cookie: `oc_session=${cookieA}` } });
    assert.equal(bootA.status, 200);
    assert.equal(bootA.json.context.mode, 'cloud');
    assert.equal(bootA.json.context.tenantId, 'tenant-a');
    assert.equal(bootA.json.context.user.crmRole, 'owner');
    assert.equal(bootA.json.stats.totalCustomers, 0, '不会读到旧版 db.json 的客户');
    assert.equal(bootA.json.lanUrls.length, 0);

    // CSRF：缺 Origin/Referer 或跨源都被拒绝
    const createdA = await request(app.port, { method: 'POST', path: '/api/customers', headers: { cookie: `oc_session=${cookieA}`, origin: PUBLIC_BASE }, body: { name: 'A客户', phone: '13800000001' } });
    assert.equal(createdA.status, 200);
    const csrfMissing = await request(app.port, { method: 'POST', path: '/api/customers', headers: { cookie: `oc_session=${cookieA}` }, body: { name: 'CSRF' } });
    assert.equal(csrfMissing.status, 403);
    assert.equal(csrfMissing.json.code, 'CSRF_ORIGIN_MISMATCH');
    const csrfEvil = await request(app.port, { method: 'POST', path: '/api/customers', headers: { cookie: `oc_session=${cookieA}`, origin: 'https://evil.example' }, body: { name: 'CSRF2' } });
    assert.equal(csrfEvil.status, 403);

    // B 租户隔离
    const cookieB = await launch('code-owner-b');
    const bootB = await request(app.port, { path: '/api/bootstrap', headers: { cookie: `oc_session=${cookieB}` } });
    assert.equal(bootB.json.context.tenantId, 'tenant-b');
    assert.equal(bootB.json.stats.totalCustomers, 0);
    const createdB = await request(app.port, { method: 'POST', path: '/api/customers', headers: { cookie: `oc_session=${cookieB}`, origin: PUBLIC_BASE }, body: { name: 'B客户', phone: '13800000002' } });
    assert.equal(createdB.status, 200);
    const listA = await request(app.port, { path: '/api/customers', headers: { cookie: `oc_session=${cookieA}` } });
    assert.deepEqual(listA.json.map((c) => c.name), ['A客户']);
    const listB = await request(app.port, { path: '/api/customers', headers: { cookie: `oc_session=${cookieB}` } });
    assert.deepEqual(listB.json.map((c) => c.name), ['B客户']);
    // 跨租户按 ID 直查 → 404（不跨租户泄露）
    const cross = await request(app.port, { path: `/api/customers/${createdB.json.id}`, headers: { cookie: `oc_session=${cookieA}` } });
    assert.equal(cross.status, 404);

    // 员工（Kaypal member → CRM staff）权限矩阵
    const cookieStaff = await launch('code-staff-a');
    const bootStaff = await request(app.port, { path: '/api/bootstrap', headers: { cookie: `oc_session=${cookieStaff}` } });
    assert.equal(bootStaff.json.context.user.crmRole, 'staff');
    assert.equal(bootStaff.json.context.permissions.manage, false);
    assert.equal(bootStaff.json.context.permissions.kb, false);
    const staffCreate = await request(app.port, { method: 'POST', path: '/api/customers', headers: { cookie: `oc_session=${cookieStaff}`, origin: PUBLIC_BASE }, body: { name: '员工建的客户' } });
    assert.equal(staffCreate.status, 200);
    const staffSettings = await request(app.port, { method: 'PUT', path: '/api/settings', headers: { cookie: `oc_session=${cookieStaff}`, origin: PUBLIC_BASE }, body: { shopName: '越权改名' } });
    assert.equal(staffSettings.status, 403);
    assert.equal(staffSettings.json.code, 'FORBIDDEN_ROLE');
    const staffKbWrite = await request(app.port, { method: 'POST', path: '/api/kb/sync/authorize', headers: { cookie: `oc_session=${cookieStaff}`, origin: PUBLIC_BASE }, body: {} });
    assert.equal(staffKbWrite.status, 403);
    const staffBackup = await request(app.port, { path: '/api/backup', headers: { cookie: `oc_session=${cookieStaff}` } });
    assert.equal(staffBackup.status, 403);

    // 店长（owner 在 CRM 内提权）能管设置但不能看完整知识库令牌
    const promote = await request(app.port, { method: 'PUT', path: `/api/tenant-users/${encodeURIComponent('u-staff-a')}`, headers: { cookie: `oc_session=${cookieA}`, origin: PUBLIC_BASE }, body: { crmRole: 'store_manager', jobRole: '验光师' } });
    assert.equal(promote.status, 200);
    assert.equal(promote.json.user.crmRole, 'store_manager');
    const bootManager = await request(app.port, { path: '/api/bootstrap', headers: { cookie: `oc_session=${cookieStaff}` } });
    assert.equal(bootManager.json.context.user.crmRole, 'store_manager');
    assert.equal(bootManager.json.context.permissions.manage, true);
    const managerSettings = await request(app.port, { method: 'PUT', path: '/api/settings', headers: { cookie: `oc_session=${cookieStaff}`, origin: PUBLIC_BASE }, body: { shopName: 'A门店' } });
    assert.equal(managerSettings.status, 200);
    // 非 Kaypal 管理员不能被提为 owner
    const badPromote = await request(app.port, { method: 'PUT', path: `/api/tenant-users/${encodeURIComponent('u-staff-a')}`, headers: { cookie: `oc_session=${cookieA}`, origin: PUBLIC_BASE }, body: { crmRole: 'owner' } });
    assert.equal(badPromote.status, 400);
    assert.equal(badPromote.json.code, 'OWNER_REQUIRES_KAYPAL_ADMIN');

    // 知识库：owner 授权（完整令牌只给 owner），feed 按租户令牌隔离
    const staffKbConfig = await request(app.port, { path: '/api/kb/sync/config', headers: { cookie: `oc_session=${cookieStaff}` } });
    assert.equal(staffKbConfig.status, 200);
    assert.equal(staffKbConfig.json.authHeaderValue, '');
    const authA = await request(app.port, { method: 'POST', path: '/api/kb/sync/authorize', headers: { cookie: `oc_session=${cookieA}`, origin: PUBLIC_BASE }, body: {} });
    assert.equal(authA.status, 200);
    assert.match(authA.json.authHeaderValue, /^Bearer /);
    const authB = await request(app.port, { method: 'POST', path: '/api/kb/sync/authorize', headers: { cookie: `oc_session=${cookieB}`, origin: PUBLIC_BASE }, body: {} });
    assert.equal(authB.status, 200);
    assert.notEqual(authA.json.authHeaderValue, authB.json.authHeaderValue);

    const feedA = await request(app.port, { path: '/api/kb/feed', headers: { authorization: authA.json.authHeaderValue } });
    assert.equal(feedA.status, 200);
    assert.match(feedA.text, /A门店 · CRM数据同步/);
    assert.equal(feedA.text.includes('B客户'), false);
    const feedB = await request(app.port, { path: '/api/kb/feed', headers: { authorization: authB.json.authHeaderValue } });
    assert.equal(feedB.status, 200);
    assert.match(feedB.text, /B客户/);
    assert.equal(feedB.text.includes('A门店'), false);
    const badFeed = await request(app.port, { path: '/api/kb/feed', headers: { authorization: 'Bearer not-a-real-token' } });
    assert.equal(badFeed.status, 401);
    const csvA = await request(app.port, { path: '/api/kb/dataset/crm-customers.csv', headers: { authorization: authA.json.authHeaderValue } });
    assert.equal(csvA.status, 200);
    assert.match(csvA.text, /A客户/);
    assert.equal(csvA.text.includes('B客户'), false, 'A 租户 CSV 不得含 B 租户客户');
    const csvB = await request(app.port, { path: '/api/kb/dataset/crm-customers.csv', headers: { authorization: authB.json.authHeaderValue } });
    assert.equal(csvB.status, 200);
    assert.match(csvB.text, /B客户/);
    assert.equal(csvB.text.includes('A客户'), false);
    const badCsv = await request(app.port, { path: '/api/kb/dataset/crm-customers.csv', headers: { authorization: 'Bearer not-a-real-token' } });
    assert.equal(badCsv.status, 401);

    // 撤销成员资格：下一次请求立刻 401 并销毁会话/清 Cookie
    mock.state.tokens.get('tok-staff-a').status = 'MEMBERSHIP_REVOKED';
    const revoked = await request(app.port, { path: '/api/bootstrap', headers: { cookie: `oc_session=${cookieStaff}` } });
    assert.equal(revoked.status, 401);
    assert.equal(revoked.json.code, 'MEMBERSHIP_REVOKED');
    assert.match(cookieFromResponse(revoked).header, /Max-Age=0/);
    const afterRevoked = await request(app.port, { path: '/api/bootstrap', headers: { cookie: `oc_session=${cookieStaff}` } });
    assert.equal(afterRevoked.status, 401);

    // 权益过期：B 租户下一次请求被拒
    mock.state.tokens.get('tok-owner-b').status = 'ENTITLEMENT_DENIED';
    const deniedB = await request(app.port, { path: '/api/bootstrap', headers: { cookie: `oc_session=${cookieB}` } });
    assert.equal(deniedB.status, 401);
    assert.equal(deniedB.json.code, 'ENTITLEMENT_DENIED');
    // 复原 B，证明 A 不受 B 影响
    mock.state.tokens.get('tok-owner-b').status = 'active';
    const stillA = await request(app.port, { path: '/api/bootstrap', headers: { cookie: `oc_session=${cookieA}` } });
    assert.equal(stillA.status, 200);

    // 临近过期自动 refresh（expires_in=30s 立刻触发），刷新后主体一致
    const refreshBefore = mock.state.refreshCalls;
    const cookieRefresh = await launch('code-refresh');
    const bootRefresh = await request(app.port, { path: '/api/bootstrap', headers: { cookie: `oc_session=${cookieRefresh}` } });
    assert.equal(bootRefresh.status, 200);
    assert.equal(bootRefresh.json.context.tenantId, 'tenant-c');
    assert.equal(mock.state.refreshCalls, refreshBefore + 1, '首次业务请求应触发一次 refresh');
    assert.ok(mock.state.tokens.has('tok-refresh-new'));

    // launch 阶段就被上游拒绝的 code（revoked）
    mock.state.tokens.set('tok-revoked-fixed', { userId: 'u-revoked', tenantId: 'tenant-d', instanceId: 'inst-d', role: 'owner', displayName: 'D店主', status: 'MEMBERSHIP_REVOKED' });
    mock.state.codes.set('code-revoked-2', { userId: 'u-revoked', tenantId: 'tenant-d', instanceId: 'inst-d', role: 'owner', displayName: 'D店主', token: 'tok-revoked-fixed' });
    const launchRevoked = await request(app.port, { path: `/api/kaypal/launch?launch_code=code-revoked-2&client_id=${APP_ID}` });
    assert.equal(launchRevoked.status, 403);

    // 权益不足组织：principal 拒绝 → launch 403
    mock.state.tokens.set('tok-denied', { userId: 'u-denied', tenantId: 'tenant-e', instanceId: 'inst-e', role: 'owner', displayName: 'E店主', status: 'ENTITLEMENT_DENIED' });
    mock.state.codes.set('code-denied-2', { userId: 'u-denied', tenantId: 'tenant-e', instanceId: 'inst-e', role: 'owner', displayName: 'E店主', token: 'tok-denied' });
    const launchDenied = await request(app.port, { path: `/api/kaypal/launch?launch_code=code-denied-2&client_id=${APP_ID}` });
    assert.equal(launchDenied.status, 403);

    // 阶段 2 绑定：运维脚本（独立 TenantStore 读同一 CRM_DATA_DIR）生成绑定码 → 新租户 owner 提交后获得旧库
    const { TenantStore } = require('../lib/tenant-store');
    const opsStore = new TenantStore({ dataDir: app.dir, mode: 'cloud', createEmptyDb: () => ({ settings: {} }) });
    const issued = opsStore.createPendingBinding({ ttlMinutes: 60 });
    const cookieStaffG = await launch('code-staff-g');
    const bindForbidden = await request(app.port, { method: 'POST', path: '/api/tenant/bind', headers: { cookie: `oc_session=${cookieStaffG}`, origin: PUBLIC_BASE }, body: { code: issued.code } });
    assert.equal(bindForbidden.status, 403, '非 owner 不能提交绑定码');
    const cookieG = await launch('code-owner-g');
    const bindWrong = await request(app.port, { method: 'POST', path: '/api/tenant/bind', headers: { cookie: `oc_session=${cookieG}`, origin: PUBLIC_BASE }, body: { code: 'wrong-code-value-1234' } });
    assert.equal(bindWrong.status, 400);
    const bindOk = await request(app.port, { method: 'POST', path: '/api/tenant/bind', headers: { cookie: `oc_session=${cookieG}`, origin: PUBLIC_BASE }, body: { code: issued.code } });
    assert.equal(bindOk.status, 200);
    assert.equal(bindOk.json.counts.customers, 1);
    const bootG = await request(app.port, { path: '/api/bootstrap', headers: { cookie: `oc_session=${cookieG}` } });
    assert.equal(bootG.status, 200);
    assert.equal(bootG.json.stats.totalCustomers, 1, '绑定后新租户看到旧库数据');
    assert.equal(bootG.json.context.shopName, '旧版博爱');
    const bindAgain = await request(app.port, { method: 'POST', path: '/api/tenant/bind', headers: { cookie: `oc_session=${cookieG}`, origin: PUBLIC_BASE }, body: { code: issued.code } });
    assert.equal(bindAgain.status, 409, '一次性绑定码不可重复使用');
    // 已绑定租户的旧版客户不会泄露给未绑定的 A 租户
    const listAAfterBind = await request(app.port, { path: '/api/customers', headers: { cookie: `oc_session=${cookieA}` } });
    assert.equal(listAAfterBind.json.some((c) => c.name === '旧版客户'), false);

    // 退出登录：销毁会话 + 清 Cookie
    const logout = await request(app.port, { method: 'POST', path: '/api/logout', headers: { cookie: `oc_session=${cookieA}`, origin: PUBLIC_BASE } });
    assert.equal(logout.status, 200);
    assert.match(cookieFromResponse(logout).header, /Max-Age=0/);
    const afterLogout = await request(app.port, { path: '/api/bootstrap', headers: { cookie: `oc_session=${cookieA}` } });
    assert.equal(afterLogout.status, 401);

    // 审计日志存在且不含凭据明文（appendFile 异步，稍等落盘）
    const auditFile = path.join(app.dir, 'tenants', 'tenant-a', 'audit.log');
    for (let i = 0; i < 30 && !fs.existsSync(auditFile); i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(fs.existsSync(auditFile), true);
    const auditText = fs.readFileSync(auditFile, 'utf8');
    assert.equal(auditText.includes(CREDENTIAL), false);
    assert.equal(auditText.includes('tok-owner-a'), false);
    assert.match(auditText, /"method":"POST"/);
  } finally {
    await stopCrm(app);
    if (typeof mock.server.closeAllConnections === 'function') mock.server.closeAllConnections();
    await new Promise((resolve) => mock.server.close(resolve));
  }
});

test('cloud：浏览器直接访问走 OIDC 登录（PKCE + browser-exchange）建立同一 oc_session', async () => {
  const mock = createMockKaypal();
  let app = null;
  await new Promise((resolve) => mock.server.listen(0, '127.0.0.1', resolve));
  try {
    const mockPort = mock.server.address().port;
    mock.state.oidcCodes.set('oidc-code-owner', { accessToken: 'oidc-token-owner' });
    mock.state.browserTokens.set('oidc-token-owner', {
      token: 'tok-oidc-owner', userId: 'u-oidc-owner', tenantId: 'tenant-oidc',
      instanceId: 'web-1', role: 'owner', displayName: 'OIDC店主',
    });
    mock.state.oidcCodes.set('oidc-code-no-tenant', { accessToken: 'oidc-token-no-tenant' });
    mock.state.browserTokens.set('oidc-token-no-tenant', { errorCode: 'TENANT_REQUIRED', errorStatus: 403 });

    app = await startCrm({
      DEPLOY_MODE: 'cloud',
      KAYPAL_API_ORIGIN: `http://127.0.0.1:${mockPort}`,
      KAYPAL_APP_CREDENTIAL: CREDENTIAL,
      KAYPAL_APP_ID: APP_ID,
      PUBLIC_BASE_URL: PUBLIC_BASE,
      CRM_TEST_MOCK_KAYPAL: '1',
    });

    const login = await request(app.port, { path: '/api/kaypal/login?returnTo=%2F%23%2Fdashboard' });
    assert.equal(login.status, 302);
    const authorize = new URL(login.headers.location);
    assert.equal(authorize.origin, `http://127.0.0.1:${mockPort}`);
    assert.equal(authorize.pathname, '/api/oidc/authorize');
    assert.equal(authorize.searchParams.get('response_type'), 'code');
    assert.equal(authorize.searchParams.get('client_id'), APP_ID);
    assert.equal(authorize.searchParams.get('redirect_uri'), `${PUBLIC_BASE}/api/kaypal/oidc/callback`);
    assert.equal(authorize.searchParams.get('scope'), 'openid profile email');
    assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256');
    const state = authorize.searchParams.get('state');
    const challenge = authorize.searchParams.get('code_challenge');
    assert.match(state, /^[A-Za-z0-9_-]{40,}$/);
    assert.match(challenge, /^[A-Za-z0-9_-]{43}$/);

    const callback = await request(app.port, {
      path: `/api/kaypal/oidc/callback?code=oidc-code-owner&state=${encodeURIComponent(state)}`,
    });
    assert.equal(callback.status, 302);
    assert.equal(callback.headers.location, '/#/dashboard');
    assert.equal(mock.state.oidcTokenCalls, 1);
    assert.equal(mock.state.browserExchanges, 1);
    assert.equal(mock.state.lastApiKey, CREDENTIAL);
    assert.equal(mock.state.lastOidcForm.client_id, APP_ID);
    assert.equal(mock.state.lastOidcForm.redirect_uri, `${PUBLIC_BASE}/api/kaypal/oidc/callback`);
    assert.equal(mock.state.lastOidcForm.code_verifier.length >= 43, true);
    assert.equal(
      crypto.createHash('sha256').update(mock.state.lastOidcForm.code_verifier).digest('base64url'),
      challenge,
      '回调提交的 code_verifier 必须匹配登录时下发的 PKCE challenge',
    );
    const cookie = cookieFromResponse(callback);
    assert.match(cookie.header, /HttpOnly/);
    assert.match(cookie.header, /Secure/);
    assert.match(cookie.header, /SameSite=Lax/);

    const boot = await request(app.port, { path: '/api/bootstrap', headers: { cookie: `oc_session=${cookie.value}` } });
    assert.equal(boot.status, 200);
    assert.equal(boot.json.context.mode, 'cloud');
    assert.equal(boot.json.context.tenantId, 'tenant-oidc');
    assert.equal(boot.json.context.user.crmRole, 'owner');

    // state 一次性：重放回调被拒绝，且不再次换票
    const replay = await request(app.port, {
      path: `/api/kaypal/oidc/callback?code=oidc-code-owner&state=${encodeURIComponent(state)}`,
    });
    assert.equal(replay.status, 400);
    assert.equal(mock.state.oidcTokenCalls, 1);

    // 无组织/无权益账号返回脱敏提示页，不泄露 OIDC token
    const loginNoTenant = await request(app.port, { path: '/api/kaypal/login' });
    const stateNoTenant = new URL(loginNoTenant.headers.location).searchParams.get('state');
    const noTenant = await request(app.port, {
      path: `/api/kaypal/oidc/callback?code=oidc-code-no-tenant&state=${encodeURIComponent(stateNoTenant)}`,
    });
    assert.equal(noTenant.status, 403);
    assert.match(noTenant.text, /尚未加入企业组织/);
    assert.equal(noTenant.text.includes('oidc-token-no-tenant'), false);
    assert.equal(noTenant.text.includes(CREDENTIAL), false);

    // 前端未登录提示提供浏览器直接登录入口
    const appJs = await request(app.port, { path: '/app.js' });
    assert.equal(appJs.status, 200);
    assert.match(appJs.text, /使用万象账号登录/);
    assert.match(appJs.text, /\/api\/kaypal\/login\?returnTo=/);
    // 跨站 returnTo 被拒绝，回落到 /
    const loginUnsafe = await request(app.port, { path: `/api/kaypal/login?returnTo=${encodeURIComponent('//evil.example/x')}` });
    const stateUnsafe = new URL(loginUnsafe.headers.location).searchParams.get('state');
    mock.state.oidcCodes.set('oidc-code-unsafe-next', { accessToken: 'oidc-token-unsafe-next' });
    mock.state.browserTokens.set('oidc-token-unsafe-next', {
      token: 'tok-oidc-unsafe-next', userId: 'u-oidc-unsafe-next', tenantId: 'tenant-oidc-2',
      instanceId: 'web-2', role: 'owner', displayName: 'OIDC店主2',
    });
    const callbackUnsafe = await request(app.port, {
      path: `/api/kaypal/oidc/callback?code=oidc-code-unsafe-next&state=${encodeURIComponent(stateUnsafe)}`,
    });
    assert.equal(callbackUnsafe.status, 302);
    assert.equal(callbackUnsafe.headers.location, '/');
  } finally {
    await stopCrm(app);
    if (typeof mock.server.closeAllConnections === 'function') mock.server.closeAllConnections();
    await new Promise((resolve) => mock.server.close(resolve));
  }
});
