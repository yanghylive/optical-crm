'use strict';
/**
 * CRM 业务角色与权限（阶段 0）。
 *
 * 成员资格/进入权限以 Kaypal 为准（有效 TenantMembership + 组织权益）；
 * CRM 只在本租户 db.tenantUsers 里维护业务角色：
 *   - Kaypal owner/admin  → 首次进入初始化为 CRM owner（且只有 Kaypal owner/admin 能持有 owner）
 *   - Kaypal finance/member 等 → 首次进入初始化为 CRM staff，由 CRM owner 调整为 store_manager/staff
 *
 * 权限分组（后端中间件强制，前端只隐藏入口）：
 *   - business.read/write：客户、配镜单、回访、会员/卡/储值、优惠券/活动、家庭/转介、导入导出
 *   - manage.*：staff / settings / 批量删除与合并 / 数据清理 / 会员等级配置（owner + store_manager）
 *   - kb.manage：知识库订阅授权，生成/轮换令牌、启停、查看完整令牌（仅 owner）
 *   - data.backup：完整备份下载（含知识库令牌，仅 owner）
 */

const CRM_ROLES = Object.freeze(['owner', 'store_manager', 'staff']);
const KAYPAL_ADMIN_ROLES = new Set(['owner', 'admin']);

const ROLE_ACTIONS = Object.freeze({
  staff: new Set(['business.read', 'business.write']),
  store_manager: new Set([
    'business.read', 'business.write',
    'manage.staff', 'manage.settings', 'manage.bulk', 'manage.clear', 'manage.member_levels',
  ]),
  owner: new Set(['*']),
});

function isKaypalAdminRole(kaypalRole) {
  return KAYPAL_ADMIN_ROLES.has(String(kaypalRole || '').trim().toLowerCase());
}

function initialCrmRole(kaypalRole) {
  return isKaypalAdminRole(kaypalRole) ? 'owner' : 'staff';
}

function can(role, action) {
  const set = ROLE_ACTIONS[role];
  if (!set) return false;
  return set.has('*') || set.has(action);
}

function findTenantUser(db, kaypalUserId) {
  if (!Array.isArray(db.tenantUsers)) return null;
  return db.tenantUsers.find((u) => u && u.kaypalUserId === kaypalUserId) || null;
}

/**
 * 首次进入初始化 / 同步显示名与 Kaypal 角色；保证 owner 只能由 Kaypal owner/admin 担任。
 * 返回 { user, created, changed }。
 */
function ensureTenantUser(db, principal) {
  if (!Array.isArray(db.tenantUsers)) db.tenantUsers = [];
  const now = new Date().toISOString();
  let user = findTenantUser(db, principal.userId);
  const kaypalRole = String(principal.role || 'member').trim().toLowerCase() || 'member';
  if (!user) {
    user = {
      kaypalUserId: principal.userId,
      tenantId: principal.tenantId,
      crmRole: initialCrmRole(kaypalRole),
      kaypalRole,
      jobRole: '',
      displayName: principal.displayName || '用户',
      active: true,
      createdAt: now,
      updatedAt: now,
      lastSeenAt: now,
    };
    db.tenantUsers.push(user);
    return { user, created: true, changed: true };
  }
  let changed = false;
  if (typeof user.tenantId !== 'string' || !user.tenantId) { user.tenantId = principal.tenantId; changed = true; }
  if (principal.displayName && user.displayName !== principal.displayName) { user.displayName = principal.displayName; changed = true; }
  if (user.kaypalRole !== kaypalRole) { user.kaypalRole = kaypalRole; changed = true; }
  if (!CRM_ROLES.includes(user.crmRole)) { user.crmRole = initialCrmRole(kaypalRole); changed = true; }
  // 非 Kaypal owner/admin 不得保留 CRM owner（降级为 store_manager）
  if (user.crmRole === 'owner' && !isKaypalAdminRole(kaypalRole)) { user.crmRole = 'store_manager'; changed = true; }
  if (typeof user.active !== 'boolean') { user.active = true; changed = true; }
  user.lastSeenAt = now;
  if (changed) user.updatedAt = now;
  return { user, created: false, changed };
}

/**
 * 解析当前请求的 CRM 角色。active=false 的用户视为无权限（返回 null）。
 */
function resolveCrmRole(db, principal) {
  const { user, created, changed } = ensureTenantUser(db, principal);
  const kaypalRole = String(principal.role || 'member').trim().toLowerCase();
  let role = user.crmRole;
  if (role === 'owner' && !isKaypalAdminRole(kaypalRole)) role = 'store_manager';
  if (!user.active) role = null;
  return { user, role, isKaypalAdmin: isKaypalAdminRole(kaypalRole), changed: created || changed };
}

/** owner 修改本租户成员业务角色；只能由 owner 调用。 */
function updateTenantUserRole(db, actor, targetUserId, patch) {
  if (!actor || actor.role !== 'owner') return { ok: false, error: 'FORBIDDEN' };
  const target = findTenantUser(db, targetUserId);
  if (!target) return { ok: false, error: 'NOT_FOUND' };
  const body = patch || {};
  if (body.crmRole !== undefined) {
    if (!CRM_ROLES.includes(body.crmRole)) return { ok: false, error: 'INVALID_ROLE' };
    if (body.crmRole === 'owner' && !isKaypalAdminRole(target.kaypalRole)) {
      return { ok: false, error: 'OWNER_REQUIRES_KAYPAL_ADMIN' };
    }
    if (target.kaypalUserId === actor.user.kaypalUserId && body.crmRole !== 'owner') {
      return { ok: false, error: 'CANNOT_DEMOTE_SELF' };
    }
    target.crmRole = body.crmRole;
  }
  if (body.jobRole !== undefined) target.jobRole = String(body.jobRole || '').trim().slice(0, 40);
  if (body.active !== undefined) {
    if (typeof body.active !== 'boolean') return { ok: false, error: 'INVALID_ACTIVE' };
    if (target.kaypalUserId === actor.user.kaypalUserId && body.active === false) {
      return { ok: false, error: 'CANNOT_DISABLE_SELF' };
    }
    target.active = body.active;
  }
  target.updatedAt = new Date().toISOString();
  return { ok: true, user: target };
}

module.exports = {
  CRM_ROLES,
  isKaypalAdminRole,
  initialCrmRole,
  can,
  findTenantUser,
  ensureTenantUser,
  resolveCrmRole,
  updateTenantUserRole,
};
