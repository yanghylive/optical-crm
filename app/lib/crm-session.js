'use strict';
/**
 * CRM 自己的服务端会话（oc_session）与 Cookie/CSRF 工具。
 *
 * - 浏览器只持有随机 256bit 的 `oc_session`（HttpOnly; Secure; SameSite=Lax; Path=/）。
 * - `app_session`（Kaypal 颁发的 access_token）只放在服务端会话里，浏览器不可见。
 * - 内存 Map 为首版存储（单实例）；会话可随时销毁（成员撤销/权益过期在下一次请求复核时生效）。
 */
const crypto = require('node:crypto');

const COOKIE_NAME = 'oc_session';
const DEFAULT_COOKIE_MAX_AGE_SECONDS = 7 * 24 * 3600;

function parseCookies(header) {
  const out = {};
  const raw = String(header || '');
  if (!raw) return out;
  for (const part of raw.split(';')) {
    const index = part.indexOf('=');
    if (index <= 0) continue;
    const name = part.slice(0, index).trim();
    if (!name) continue;
    let value = part.slice(index + 1).trim();
    if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    try { out[name] = decodeURIComponent(value); } catch (_) { out[name] = value; }
  }
  return out;
}

function cookieHeader(value, options) {
  const opts = options || {};
  const parts = [`${COOKIE_NAME}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax'];
  if (opts.secure !== false) parts.push('Secure');
  parts.push(`Max-Age=${Number.isInteger(opts.maxAge) ? opts.maxAge : DEFAULT_COOKIE_MAX_AGE_SECONDS}`);
  return parts.join('; ');
}

function clearCookieHeader(options) {
  const opts = options || {};
  const parts = [`${COOKIE_NAME}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax'];
  if (opts.secure !== false) parts.push('Secure');
  parts.push('Max-Age=0');
  return parts.join('; ');
}

class CrmSessionStore {
  constructor(options) {
    const opts = options || {};
    this.ttlMs = Number.isInteger(opts.ttlMs) && opts.ttlMs > 0 ? opts.ttlMs : 7 * 24 * 3600 * 1000;
    this.now = typeof opts.now === 'function' ? opts.now : () => Date.now();
    this.sessions = new Map();
  }

  create(input) {
    const id = crypto.randomBytes(32).toString('base64url');
    const now = this.now();
    const session = {
      id,
      tenantId: input.tenantId,
      userId: input.userId,
      appSession: input.appSession,
      principal: input.principal || null,
      crmRole: input.crmRole || 'staff',
      createdAt: now,
      lastSeenAt: now,
      expiresAt: now + this.ttlMs,
    };
    this.sessions.set(id, session);
    return session;
  }

  get(id) {
    if (typeof id !== 'string' || !id) return null;
    const session = this.sessions.get(id);
    if (!session) return null;
    if (session.expiresAt <= this.now()) {
      this.sessions.delete(id);
      return null;
    }
    return session;
  }

  touch(id) {
    const session = this.get(id);
    if (session) session.lastSeenAt = this.now();
    return session;
  }

  destroy(id) {
    if (typeof id === 'string' && id) this.sessions.delete(id);
  }

  /** 销毁某租户的全部会话（如租户解绑/运维强制下线）。 */
  destroyForTenant(tenantId) {
    for (const [id, session] of this.sessions) {
      if (session.tenantId === tenantId) this.sessions.delete(id);
    }
  }

  size() { return this.sessions.size; }
}

/** 状态变更方法需要同源校验（Cookie 会话的 CSRF 兜底之外的第二道闸）。 */
function isStateChangingMethod(method) {
  const m = String(method || 'GET').toUpperCase();
  return !(m === 'GET' || m === 'HEAD' || m === 'OPTIONS');
}

function requestOrigin(req) {
  const forwardedHost = String(req.headers['x-forwarded-host'] || '').split(',')[0].trim();
  const host = forwardedHost || String(req.headers.host || '').trim();
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  let proto = forwardedProto === 'https' || forwardedProto === 'http' ? forwardedProto : '';
  if (!proto) proto = req.socket && req.socket.encrypted ? 'https' : 'http';
  if (!host) return '';
  return `${proto}://${host}`;
}

function expectedOrigin(req, publicBaseUrl) {
  if (publicBaseUrl) {
    try { return new URL(publicBaseUrl).origin; } catch (_) { /* fall through */ }
  }
  return requestOrigin(req);
}

/**
 * 同源校验：Origin 优先，其次 Referer；都没有则拒绝（fail-closed）。
 * 仅比较 origin 部分（scheme+host+port），不信任请求体里的任何字段。
 */
function sameOriginOk(req, publicBaseUrl) {
  const expected = expectedOrigin(req, publicBaseUrl);
  if (!expected) return false;
  const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
  if (originHeader) {
    if (originHeader === 'null') return false;
    try { return new URL(originHeader).origin === expected; } catch (_) { return false; }
  }
  const referer = typeof req.headers.referer === 'string' ? req.headers.referer.trim() : '';
  if (referer) {
    try { return new URL(referer).origin === expected; } catch (_) { return false; }
  }
  return false;
}

module.exports = {
  COOKIE_NAME,
  DEFAULT_COOKIE_MAX_AGE_SECONDS,
  CrmSessionStore,
  parseCookies,
  cookieHeader,
  clearCookieHeader,
  isStateChangingMethod,
  requestOrigin,
  expectedOrigin,
  sameOriginOk,
};
