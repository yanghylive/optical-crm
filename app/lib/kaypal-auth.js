'use strict';
/**
 * Kaypal 云应用会话客户端（眼镜店 CRM 后端专用）。
 *
 * 链路：launch_code → POST /api/v1/apps/token/exchange → app_session →
 *       POST /api/v1/apps/session/principal 复核 → 临近过期 POST /api/v1/apps/token/refresh。
 *
 * 安全纪律：
 *   - KAYPAL_APP_CREDENTIAL（x-kaypal-api-key）只从服务端环境变量读取；
 *     绝不写日志、不回显到响应/错误信息、不下发浏览器。
 *   - app_session（access_token）只保存在 CRM 服务端会话存储，浏览器只见 HttpOnly oc_session。
 *   - 所有上游错误只转成稳定的错误码，不透传上游报文。
 */
const APP_ID_DEFAULT = 'cn.kaypal.original.optical';
const APP_ORIGIN_DEFAULT = 'https://vip.kaypal.cn';
const REQUEST_TIMEOUT_MS = 10_000;
const MIN_TTL_SECONDS = 30;
const MAX_TTL_SECONDS = 900;

function isPersonalTenant(tenantId) {
  return typeof tenantId !== 'string' || /^personal-/i.test(tenantId);
}

function parseConfig(env) {
  const source = env || process.env;
  const mode = String(source.DEPLOY_MODE || 'standalone').trim().toLowerCase() === 'cloud' ? 'cloud' : 'standalone';
  const config = {
    mode,
    apiOrigin: '',
    appId: String(source.KAYPAL_APP_ID || APP_ID_DEFAULT).trim(),
    credential: '',
    publicBaseUrl: String(source.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, ''),
  };
  if (!/^[a-z0-9][a-z0-9.-]{1,127}$/.test(config.appId)) throw new Error('KAYPAL_APP_ID 非法');
  if (mode !== 'cloud') {
    config.apiOrigin = APP_ORIGIN_DEFAULT;
    return config;
  }
  let origin;
  try {
    origin = new URL(String(source.KAYPAL_API_ORIGIN || APP_ORIGIN_DEFAULT).trim());
  } catch (_) {
    throw new Error('KAYPAL_API_ORIGIN 非法');
  }
  // 仅测试期允许回环 http mock（显式开关，避免生产误配明文上游）。
  const loopbackHttp = origin.protocol === 'http:' && /^(127\.0\.0\.1|localhost|\[::1\])$/.test(origin.hostname) &&
    String(source.CRM_TEST_MOCK_KAYPAL || '') === '1';
  if ((origin.protocol !== 'https:' && !loopbackHttp) || origin.username || origin.password || origin.search || origin.hash ||
      (origin.pathname !== '/' && origin.pathname !== '') || origin.origin !== origin.toString().replace(/\/$/, '')) {
    throw new Error('KAYPAL_API_ORIGIN 必须是裸 HTTPS origin（无凭据/路径/查询/锚点）');
  }
  config.apiOrigin = origin.origin;
  const credential = String(source.KAYPAL_APP_CREDENTIAL || '').trim();
  if (!credential) throw new Error('cloud 模式必须配置 KAYPAL_APP_CREDENTIAL（仅服务端环境变量）');
  config.credential = credential;
  return config;
}

function errorCodeOf(body, fallback) {
  const code = body && body.error && typeof body.error.code === 'string' ? body.error.code : '';
  return /^[A-Za-z0-9_]{1,64}$/.test(code) ? code : fallback;
}

async function kaypalPost(config, pathname, options) {
  const opts = options || {};
  const fetchImpl = opts.fetchImpl || fetch;
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json',
    'x-kaypal-api-key': config.credential,
  };
  if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`;
  let response;
  try {
    response = await fetchImpl(`${config.apiOrigin}${pathname}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(opts.body || {}),
      signal: AbortSignal.timeout(opts.timeoutMs || REQUEST_TIMEOUT_MS),
    });
  } catch (_) {
    return { ok: false, status: 0, code: 'KAYPAL_UNAVAILABLE', body: null };
  }
  let body = null;
  try { body = await response.json(); } catch (_) { body = null; }
  if (!response.ok) {
    return { ok: false, status: response.status, code: errorCodeOf(body, `KAYPAL_HTTP_${response.status}`), body };
  }
  if (!body || typeof body !== 'object') {
    return { ok: false, status: response.status, code: 'KAYPAL_INVALID_RESPONSE', body: null };
  }
  return { ok: true, status: response.status, code: '', body };
}

function validateTokenResponse(config, data, expected) {
  if (!data || data.token_use !== 'app_session' || typeof data.access_token !== 'string' || !data.access_token) {
    return { ok: false, code: 'KAYPAL_INVALID_SESSION' };
  }
  const expiresIn = Number(data.expires_in);
  if (!Number.isInteger(expiresIn) || expiresIn < MIN_TTL_SECONDS || expiresIn > MAX_TTL_SECONDS) {
    return { ok: false, code: 'KAYPAL_INVALID_SESSION' };
  }
  const fields = ['user_id', 'tenant_id', 'app_id', 'instance_id', 'client_id'];
  for (const field of fields) {
    if (typeof data[field] !== 'string' || !data[field]) return { ok: false, code: 'KAYPAL_INVALID_SESSION' };
  }
  if (data.app_id !== config.appId) return { ok: false, code: 'KAYPAL_APP_MISMATCH' };
  if (isPersonalTenant(data.tenant_id)) return { ok: false, code: 'KAYPAL_PERSONAL_TENANT_FORBIDDEN' };
  if (expected) {
    for (const [respField, sessionField] of [
      ['user_id', 'userId'], ['tenant_id', 'tenantId'], ['app_id', 'appId'],
      ['instance_id', 'instanceId'], ['client_id', 'clientId'],
    ]) {
      if (expected[sessionField] && data[respField] !== expected[sessionField]) {
        return { ok: false, code: 'KAYPAL_SESSION_BINDING_MISMATCH' };
      }
    }
  }
  const now = Date.now();
  return {
    ok: true,
    session: {
      accessToken: data.access_token,
      tokenType: 'Bearer',
      expiresIn,
      expiresAt: now + expiresIn * 1000,
      userId: data.user_id,
      tenantId: data.tenant_id,
      appId: data.app_id,
      instanceId: data.instance_id,
      clientId: data.client_id,
      requestId: typeof data.request_id === 'string' ? data.request_id : '',
      returnTo: typeof data.return_to === 'string' ? data.return_to : '',
    },
  };
}

/** launch_code 一次性换 app_session。 */
async function exchangeLaunchCode(config, code, opts) {
  if (typeof code !== 'string' || !code || code.length > 512) return { ok: false, code: 'INVALID_LAUNCH_CODE', status: 400 };
  const result = await kaypalPost(config, '/api/v1/apps/token/exchange', { ...(opts || {}), body: { code } });
  if (!result.ok) return { ok: false, code: result.code, status: result.status };
  const validated = validateTokenResponse(config, result.body, null);
  if (!validated.ok) return { ok: false, code: validated.code, status: 502 };
  return validated;
}

/** 浏览器 OIDC 授权码 → access_token（公共客户端 PKCE，无 client_secret）。 */
async function exchangeOidcCode(config, input, opts) {
  const payload = input || {};
  if (typeof payload.code !== 'string' || !payload.code || payload.code.length > 2048 ||
      typeof payload.redirectUri !== 'string' || !payload.redirectUri ||
      typeof payload.codeVerifier !== 'string' || !payload.codeVerifier) {
    return { ok: false, code: 'INVALID_OIDC_CODE', status: 400 };
  }
  const fetchImpl = (opts && opts.fetchImpl) || fetch;
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code: payload.code,
    redirect_uri: payload.redirectUri,
    client_id: config.appId,
    code_verifier: payload.codeVerifier,
  });
  let response;
  try {
    response = await fetchImpl(`${config.apiOrigin}/api/oidc/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: form.toString(),
      signal: AbortSignal.timeout((opts && opts.timeoutMs) || REQUEST_TIMEOUT_MS),
    });
  } catch (_) {
    return { ok: false, status: 0, code: 'KAYPAL_UNAVAILABLE' };
  }
  let data = null;
  try { data = await response.json(); } catch (_) { data = null; }
  if (!response.ok) {
    const rawCode = data && typeof data.error === 'string' ? data.error : '';
    const code = /^[A-Za-z0-9_]{1,64}$/.test(rawCode) ? rawCode : `KAYPAL_HTTP_${response.status}`;
    return { ok: false, status: response.status, code };
  }
  if (!data || data.token_type !== 'Bearer' || typeof data.access_token !== 'string' || !data.access_token ||
      data.access_token.length > 8192) {
    return { ok: false, status: 502, code: 'KAYPAL_INVALID_OIDC_TOKEN' };
  }
  const expiresIn = Number(data.expires_in);
  return { ok: true, accessToken: data.access_token, expiresIn: Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : 0 };
}

/** 浏览器 OIDC access_token → app_session（服务端 App Credential 调用平台 bridge）。 */
async function exchangeOidcAccessToken(config, oidcAccessToken, opts) {
  if (typeof oidcAccessToken !== 'string' || !oidcAccessToken || oidcAccessToken.length > 8192) {
    return { ok: false, code: 'INVALID_OIDC_TOKEN', status: 400 };
  }
  const result = await kaypalPost(config, '/api/v1/apps/session/browser-exchange', {
    ...(opts || {}), bearer: oidcAccessToken, body: {},
  });
  if (!result.ok) return { ok: false, code: result.code, status: result.status };
  const validated = validateTokenResponse(config, result.body, null);
  if (!validated.ok) return { ok: false, code: validated.code, status: 502 };
  return validated;
}

/** 每次业务请求复核 principal / entitlement。 */
async function fetchPrincipal(config, accessToken, opts) {
  if (typeof accessToken !== 'string' || !accessToken) return { ok: false, code: 'AUTH_REQUIRED', status: 401 };
  const result = await kaypalPost(config, '/api/v1/apps/session/principal', { ...(opts || {}), bearer: accessToken, body: {} });
  if (!result.ok) return { ok: false, code: result.code, status: result.status };
  const data = result.body;
  if (data.ok !== true || data.protocolVersion !== 1) return { ok: false, code: 'KAYPAL_INVALID_PRINCIPAL', status: 502 };
  const entitlement = data.entitlement || {};
  if (entitlement.allowed !== true) return { ok: false, code: 'ENTITLEMENT_DENIED', status: 403 };
  const p = data.principal;
  if (!p || typeof p !== 'object') return { ok: false, code: 'KAYPAL_INVALID_PRINCIPAL', status: 502 };
  if (typeof p.userId !== 'string' || !p.userId || typeof p.tenantId !== 'string' || !p.tenantId ||
      typeof p.appId !== 'string' || !p.appId || typeof p.instanceId !== 'string' || !p.instanceId) {
    return { ok: false, code: 'KAYPAL_INVALID_PRINCIPAL', status: 502 };
  }
  if (p.appId !== config.appId) return { ok: false, code: 'KAYPAL_APP_MISMATCH', status: 403 };
  if (isPersonalTenant(p.tenantId)) return { ok: false, code: 'KAYPAL_PERSONAL_TENANT_FORBIDDEN', status: 403 };
  const expiresAt = Number(p.expiresAt);
  if (!Number.isFinite(expiresAt) || expiresAt <= 0) return { ok: false, code: 'KAYPAL_INVALID_PRINCIPAL', status: 502 };
  if (expiresAt * 1000 <= Date.now()) return { ok: false, code: 'AUTH_REQUIRED', status: 401 };
  return {
    ok: true,
    principal: {
      userId: p.userId,
      tenantId: p.tenantId,
      appId: p.appId,
      instanceId: p.instanceId,
      displayName: typeof p.displayName === 'string' && p.displayName ? p.displayName.slice(0, 120) : '用户',
      role: typeof p.role === 'string' && p.role ? p.role.slice(0, 32) : 'member',
      expiresAt,
    },
  };
}

/** 临近过期时续期；主体绑定必须与旧会话完全一致，否则拒绝。 */
async function refreshAppSession(config, session, opts) {
  if (!session || typeof session.accessToken !== 'string' || !session.accessToken) return { ok: false, code: 'AUTH_REQUIRED', status: 401 };
  const result = await kaypalPost(config, '/api/v1/apps/token/refresh', { ...(opts || {}), bearer: session.accessToken, body: {} });
  if (!result.ok) return { ok: false, code: result.code, status: result.status };
  const validated = validateTokenResponse(config, result.body, session);
  if (!validated.ok) return { ok: false, code: validated.code, status: 502 };
  return {
    ok: true,
    session: {
      ...validated.session,
      // 主体字段以旧会话为准（校验已保证一致），并保留原请求关联字段
      requestId: session.requestId || validated.session.requestId,
      returnTo: session.returnTo || validated.session.returnTo,
    },
  };
}

function shouldRefresh(session, now, skewMs) {
  const t = typeof now === 'number' ? now : Date.now();
  const skew = typeof skewMs === 'number' ? skewMs : 60_000;
  return !session || typeof session.expiresAt !== 'number' || session.expiresAt - t <= skew;
}

module.exports = {
  APP_ID_DEFAULT,
  APP_ORIGIN_DEFAULT,
  parseConfig,
  isPersonalTenant,
  exchangeLaunchCode,
  exchangeOidcCode,
  exchangeOidcAccessToken,
  fetchPrincipal,
  refreshAppSession,
  shouldRefresh,
};
