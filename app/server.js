const express = require('express');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const ExcelJS = require('exceljs');
const compression = require('compression');
const { TenantStore } = require('./lib/tenant-store');
const kaypalAuth = require('./lib/kaypal-auth');
const crmSessionLib = require('./lib/crm-session');
const roles = require('./lib/roles');

const app = express();
const PORT = process.env.PORT || 3000;
const APP_VERSION = '1.8.0';
/* DEPLOY_MODE=cloud（万象市集云应用，Kaypal 登录 + 多租户）| standalone（默认，原单店密码模式不变） */
const DEPLOY_MODE = String(process.env.DEPLOY_MODE || 'standalone').trim().toLowerCase() === 'cloud' ? 'cloud' : 'standalone';
const KAYPAL_CONFIG = kaypalAuth.parseConfig(process.env);
const LEGACY_TENANT_ID = process.env.CRM_LEGACY_TENANT_ID || 'legacy';
const DATA_DIR = process.env.CRM_DATA_DIR ? path.resolve(process.env.CRM_DATA_DIR) : path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json'); // 仅 standalone legacy 数据文件；多租户路径由 tenantStore 管理
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });

app.use(compression()); // gzip 压缩响应，显著降低传输体积（app.js/JSON）
app.use(express.json({ limit: '5mb' }));
app.use((req, res, next) => { res.set('Referrer-Policy', 'no-referrer'); next(); });
app.use('/api', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); }); // 接口数据不缓存，避免拿到旧数据
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '5m', etag: true }));

/* ---------------- 数据层 ---------------- */
function pad(n) { return String(n).padStart(2, '0'); }
/* 统一按北京时间（UTC+8）取“今天”，不依赖容器时区（Docker 默认 UTC 会导致 0–8 点算成昨天） */
const CN_OFFSET = 8 * 3600 * 1000;
function cnNow() { return new Date(Date.now() + CN_OFFSET); }
function todayISO() {
  const d = cnNow();
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}
function uid(prefix) {
  return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}
function normalizePhone(v) {
  return String(v || '').replace(/[^\d]/g, '');
}

const DEFAULT_SETTINGS = {
  shopName: '明视眼镜',
  sources: ['门店自然客', '老客户转介绍', '抖音', '美团/大众点评', '小红书', '学校筛查', '医院转诊', '其他'],
  categories: ['框架眼镜', '隐形眼镜', '太阳镜', '功能镜片', '其他'],
  staffRoles: ['医生', '销售', '制作'],
};

const DEFAULT_MEMBER_LEVELS = [
  { name: '普通会员', threshold: 0, discount: 1, benefit: '无折扣' },
  { name: '银卡会员', threshold: 1000, discount: 0.95, benefit: '95 折' },
  { name: '金卡会员', threshold: 3000, discount: 0.9, benefit: '9 折 + 免费清洗保养' },
  { name: '钻石会员', threshold: 10000, discount: 0.85, benefit: '85 折 + 免费验光 + 优先加工' },
];

function seedDB() {
  const sources = DEFAULT_SETTINGS.sources;
  const categories = DEFAULT_SETTINGS.categories;
  const surnames = ['张', '李', '王', '刘', '陈', '杨', '赵', '黄', '周', '吴', '徐', '孙', '马', '朱', '胡', '郭', '何', '高', '林', '罗'];
  const given = ['晓雨', '浩然', '倩', '子涵', '宇航', '雨桐', '思远', '欣怡', '俊杰', '梦琪', '明轩', '诗涵', '嘉豪', '雅静', '博文', '静怡', '天佑', '可欣', '泽宇', '若曦'];
  const schools = ['市第一中学', '实验中学', '第二小学', '师范大学', '职业技术学院', '', '', ''];
  const frames = ['暴龙', '陌森', '雷朋', '蔡司', '依视路', '明月', '万新', '康视达', '博士伦', '海昌'];
  const models = ['BJ7132', 'MJ3021', 'RB2140', 'ZS1234', 'MY8801', 'WX5602', 'KS9901', 'QL2024'];
  const lenses = ['1.56 单光', '1.60 非球面防蓝光', '1.67 非球面', '1.74 超薄', '渐进多焦点', '隐形眼镜'];
  const doctors = ['李医生', '王医生', '陈医生', '刘医生'];
  const sales = ['陈销售', '刘销售', '王销售', '赵销售'];
  const makers = ['周师傅', '吴师傅', '郑师傅'];
  const companies = ['明亮光学', '康视达', '博士伦', '依视路', '蔡司'];

  const customers = [];
  const prescriptions = [];
  const now = new Date();
  const rnd = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const rndInt = (a, b) => a + Math.floor(Math.random() * (b - a + 1));

  for (let i = 0; i < 36; i++) {
    const name = rnd(surnames) + rnd(given);
    const gender = Math.random() > 0.48 ? '女' : '男';
    const age = rndInt(8, 55);
    const phone = '138' + String(rndInt(10000000, 99999999));
    const school = age < 22 ? rnd(schools) : '';
    const source = rnd(sources);
    const c = {
      id: uid('c_'),
      name, gender, age, phone, school,
      source,
      sourceDetail: source === '老客户转介绍' ? '老客户推荐' : (source === '抖音' ? '直播间团购' : ''),
      remark: '',
      createdAt: new Date(now.getTime() - rndInt(1, 180) * 86400000).toISOString(),
    };
    customers.push(c);

    const orderCount = rndInt(1, 3);
    for (let j = 0; j < orderCount; j++) {
      const daysAgo = rndInt(0, 215);
      const d = new Date(now.getTime() - daysAgo * 86400000);
      const category = rnd(categories);
      const amount = category === '隐形眼镜' ? rndInt(199, 699) : rndInt(399, 2599);
      const sph = (-1 * (rndInt(100, 600) / 100)).toFixed(2);
      const cyl = Math.random() > 0.5 ? `-${(rndInt(25, 200) / 100).toFixed(2)}×${rndInt(5, 180)}` : '';
      prescriptions.push({
        id: uid('p_'),
        customerId: c.id,
        date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
        amount,
        doctor: category === '隐形眼镜' ? '' : rnd(doctors),
        sales: rnd(sales),
        maker: category === '隐形眼镜' ? '' : rnd(makers),
        company: rnd(companies),
        category,
        frame: category === '隐形眼镜' ? rnd(['博士伦', '海昌']) : rnd(frames),
        model: rnd(models),
        lens: category === '隐形眼镜' ? '隐形眼镜' : rnd(lenses),
        sphR: cyl ? `${sph}/${cyl}` : sph,
        sphL: cyl ? `${sph}/${cyl}` : sph,
        pd: (rndInt(580, 680) / 10).toFixed(1),
        rpd: (rndInt(285, 340) / 10).toFixed(1),
        lpd: (rndInt(285, 340) / 10).toFixed(1),
        phR: category === '隐形眼镜' ? '' : (rndInt(170, 230) / 10).toFixed(1),
        phL: category === '隐形眼镜' ? '' : (rndInt(170, 230) / 10).toFixed(1),
        remark: j === 0 ? '' : '老客户复购',
        createdAt: d.toISOString(),
      });
    }
  }

  const staff = [];
  [...doctors, ...sales, ...makers].forEach((name) => {
    const role = doctors.includes(name) ? '医生' : sales.includes(name) ? '销售' : '制作';
    staff.push({ id: uid('s_'), name, role, phone: '', active: true });
  });

  // ---- 会员体系演示数据 ----
  const members = [], memberCards = [], memberTxns = [];
  const cardTypes = ['框架卡', '隐形眼镜卡', '储值卡'];
  const payMethods = ['现金', '微信', '支付宝', '储值'];
  let mi = 0;
  for (const c of customers) {
    mi++;
    if (mi % 5 === 0) continue; // 约 80% 的客户是会员
    const ps = prescriptions.filter((p) => p.customerId === c.id);
    const totalSpend = ps.reduce((s, p) => s + p.amount, 0);
    const lv = DEFAULT_MEMBER_LEVELS.slice().sort((a, b) => b.threshold - a.threshold).find((l) => totalSpend >= l.threshold) || DEFAULT_MEMBER_LEVELS[0];
    const m = {
      id: uid('m_'), cardNo: 'M' + String(Date.now()).slice(-6) + String(mi).padStart(3, '0'),
      customerId: c.id, name: c.name, phone: c.phone, gender: c.gender, age: c.age,
      birthday: '', source: c.source, balance: 0, giftBalance: 0, points: 0,
      totalSpend: round2(totalSpend), totalRecharge: 0, orderCount: ps.length,
      levelManual: false, status: '正常', remark: '', createdAt: c.createdAt,
    };
    if (mi % 3 === 0) {
      const recharge = 500 + Math.floor(Math.random() * 8) * 500;
      const gift = Math.round(recharge * (mi % 2 ? 0.2 : 0.1));
      m.totalRecharge = recharge; m.balance = recharge + gift; m.giftBalance = gift;
      const rdate = addDays(todayISO(), -rndInt(5, 150));
      memberTxns.push({ id: uid('t_'), memberId: m.id, type: '充值', amount: recharge, points: recharge, cardId: '', refId: '', remark: '会员充值', balanceAfter: recharge + gift, date: rdate, createdAt: new Date().toISOString() });
      memberTxns.push({ id: uid('t_'), memberId: m.id, type: '赠送', amount: gift, points: 0, cardId: '', refId: '', remark: '充值赠送', balanceAfter: recharge + gift, date: rdate, createdAt: new Date().toISOString() });
    }
    m.points = Math.floor(totalSpend);
    if (mi % 4 === 0) {
      const type = cardTypes[mi % cardTypes.length];
      const totalTimes = 3 + (mi % 3);
      const usedTimes = mi % totalTimes;
      const price = 800 + totalTimes * 300;
      memberCards.push({
        id: uid('c_'), memberId: m.id, type, name: type + ' ' + totalTimes + ' 次',
        totalTimes, usedTimes, price, expireDate: addDays(todayISO(), rndInt(-20, 60)),
        status: usedTimes >= totalTimes ? '已用完' : (usedTimes > 0 ? '使用中' : '未用'), createdAt: new Date().toISOString(),
      });
    }
    members.push(m);
    ps.forEach((p) => { p.memberId = m.id; p.payMethod = payMethods[mi % payMethods.length]; });
    if (mi % 7 === 0) ps.forEach((p) => { p.date = addDays(p.date, -200); }); // 制造一批沉睡会员用于演示
  }

  // ---- 营销活动 / 优惠券演示数据 ----
  const coupons = [
    { name: '新客立减 50 元', type: '满减', faceValue: 50, threshold: 300, scopeCategory: '', validDays: 90, totalQty: 0 },
    { name: '框架镜 9 折券', type: '折扣', faceValue: 0.9, threshold: 0, scopeCategory: '框架眼镜', validDays: 60, totalQty: 0 },
    { name: '学生配镜满 800 减 120', type: '满减', faceValue: 120, threshold: 800, scopeCategory: '', validDays: 90, totalQty: 0 },
  ].map((c) => ({ id: uid('cp_'), ...c, startDate: '', endDate: '', status: '启用', remark: '', createdAt: new Date().toISOString() }));
  const activities = [
    { name: '开学季充 1000 送 200', type: '充值赠送', threshold: 1000, giftAmount: 200, memberLevel: '', scopeCategory: '' },
    { name: '框架配镜满 1500 减 200', type: '配镜满减', threshold: 1500, reward: 200, memberLevel: '', scopeCategory: '框架眼镜' },
    { name: '会员日双倍积分', type: '双倍积分', threshold: 0, multiplier: 2, memberLevel: '', scopeCategory: '' },
  ].map((a) => ({ id: uid('a_'), ...a, startDate: '', endDate: '', status: '进行中', remark: '', createdAt: new Date().toISOString() }));
  const couponGrants = [];
  members.slice(0, 20).forEach((m, i) => {
    const c = coupons[i % coupons.length];
    couponGrants.push({
      id: uid('g_'), couponId: c.id, memberId: m.id,
      status: i % 4 === 0 ? '已使用' : '未使用',
      expireDate: addDays(todayISO(), 15 + i * 6), grantedAt: addDays(todayISO(), -10 - i),
      usedAt: i % 4 === 0 ? addDays(todayISO(), -3) : '',
    });
  });

  return { settings: DEFAULT_SETTINGS, customers, prescriptions, staff, members, memberCards, memberTxns, coupons, couponGrants, activities, createdAt: new Date().toISOString() };
}

/* 全新部署默认空库；只有显式 SEED_DEMO=1 才灌演示数据，避免生产环境凭空出现假客户 */
function emptyDB() {
  return {
    settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
    customers: [], prescriptions: [], staff: [], members: [], memberCards: [],
    memberTxns: [], coupons: [], couponGrants: [], activities: [], followUps: [],
    createdAt: new Date().toISOString(),
  };
}
function freshDB() {
  if (process.env.SEED_DEMO === '1') { console.log('  SEED_DEMO=1 → 生成演示数据'); return seedDB(); }
  console.log('  全新空库（如需演示数据请设 SEED_DEMO=1）');
  return emptyDB();
}

/* 数据形状归一：每个租户首次加载时执行（不依赖模块顶层的全局初始化） */
function ensureDbShape(d) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) d = emptyDB();
  if (!d.settings || typeof d.settings !== 'object' || Array.isArray(d.settings)) d.settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  for (const key of ['customers', 'prescriptions', 'staff', 'members', 'memberCards', 'memberTxns', 'coupons', 'couponGrants', 'activities', 'followUps', 'refractiveRecords', 'families', 'referralRewards', 'mergeLogs', 'tenantUsers']) {
    if (!Array.isArray(d[key])) d[key] = [];
  }
  if (!Array.isArray(d.settings.memberLevels)) d.settings.memberLevels = JSON.parse(JSON.stringify(DEFAULT_MEMBER_LEVELS));
  if (d.settings.pointsPerYuan == null) d.settings.pointsPerYuan = 1;
  if (d.settings.pointsPerRecharge == null) d.settings.pointsPerRecharge = 1;
  return d;
}

const tenantStore = new TenantStore({
  dataDir: DATA_DIR,
  mode: DEPLOY_MODE,
  legacyTenantId: LEGACY_TENANT_ID,
  createEmptyDb: () => freshDB(),
  normalizeDb: (d) => ensureDbShape(d),
});

/* 所有既有 `db.xxx` 访问都经代理落到当前请求的租户数据（standalone 默认 legacy = data/db.json） */
const db = tenantStore.createDbProxy();
let _cacheEpoch = 0; // 任何写操作递增，使派生计算缓存（随访建议/生命周期）失效；缓存键含 tenantId 防串租户
function cacheKeySuffix(suffix) { return String(tenantStore.currentTenantId() || '') + '|' + _cacheEpoch + '|' + suffix; }
function saveDB() {
  const tenantId = tenantStore.currentTenantId();
  if (!tenantId) throw new Error('TENANT_CONTEXT_REQUIRED');
  _cacheEpoch++;
  tenantStore.saveTenant(tenantId);
}

function customerById(id) { return db.customers.find((c) => c.id === id); }
/* 性能：批量场景用 Map/分组索引，避免逐条线性查找（O(n×m) → O(n+m)） */
function buildCustMap() { return new Map(db.customers.map((c) => [c.id, c])); }
function groupPrescriptionsByCustomer() {
  const m = new Map();
  for (const p of db.prescriptions) {
    if (!m.has(p.customerId)) m.set(p.customerId, []);
    m.get(p.customerId).push(p);
  }
  return m;
}
function enrichPrescription(p, cmap) {
  const c = (cmap && typeof cmap.get === 'function' ? cmap.get(p.customerId) : customerById(p.customerId)) || {};
  return { ...p, customerName: c.name || '未知客户', phone: c.phone || '', gender: c.gender || '', age: c.age || '', school: c.school || '', source: c.source || '', sourceDetail: c.sourceDetail || '' };
}
/* 分页：传 pageSize 时返回 {items,total,page,pageSize}，否则返回数组（向后兼容） */
function paginate(list, req, res) {
  const pageSize = Math.min(Math.max(parseInt(req.query.pageSize, 10) || 0, 0), 500);
  if (!pageSize) return res.json(list);
  const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const total = list.length;
  res.json({ items: list.slice((page - 1) * pageSize, page * pageSize), total, page, pageSize });
}

/* ---------------- 统计 ---------------- */
function stats() {
  const today = todayISO();
  const now = cnNow();
  const monthPrefix = `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}`;
  const monthOrders = db.prescriptions.filter((p) => String(p.date).startsWith(monthPrefix));
  const todayOrders = db.prescriptions.filter((p) => p.date === today);
  const sum = (arr) => arr.reduce((s, p) => s + Number(p.amount || 0), 0);

  const days = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(now.getTime() - i * 86400000);
    const key = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
    const list = db.prescriptions.filter((p) => p.date === key);
    days.push({ date: key.slice(5), amount: sum(list), count: list.length });
  }

  const sourceMap = {};
  db.customers.forEach((c) => { sourceMap[c.source || '未填写'] = (sourceMap[c.source || '未填写'] || 0) + 1; });
  const sourceDist = Object.entries(sourceMap).map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value);

  const salesMap = {};
  monthOrders.forEach((p) => { if (p.sales) salesMap[p.sales] = (salesMap[p.sales] || 0) + Number(p.amount || 0); });
  const salesRank = Object.entries(salesMap).map(([name, amount]) => ({ name, amount })).sort((a, b) => b.amount - a.amount).slice(0, 5);

  const categoryMap = {};
  monthOrders.forEach((p) => { categoryMap[p.category || '未分类'] = (categoryMap[p.category || '未分类'] || 0) + 1; });
  const categoryDist = Object.entries(categoryMap).map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value);

  return {
    todayAmount: sum(todayOrders),
    todayCount: todayOrders.length,
    monthAmount: sum(monthOrders),
    monthCount: monthOrders.length,
    totalCustomers: db.customers.length,
    memberCount: db.members.length,
    memberBalance: round2(db.members.reduce((s, m) => s + (m.balance || 0), 0)),
    avgOrder: monthOrders.length ? Math.round(sum(monthOrders) / monthOrders.length) : 0,
    followupsDue: followupSuggestions().filter((s) => s.dueDate <= today).length,
    days,
    sourceDist,
    salesRank,
    categoryDist,
  };
}

/* ---------------- 鉴权 ---------------- */
function sha256(s) { return crypto.createHash('sha256').update(String(s)).digest('hex'); }
if (DEPLOY_MODE === 'standalone') {
  // legacy 单店模式：首次启动仍初始化默认密码哈希（与旧版行为一致）；cloud 模式不创建 legacy 库
  const legacyDb = tenantStore.currentDb();
  if (!legacyDb.settings.auth) { legacyDb.settings.auth = { passwordHash: sha256('admin123'), mustChange: true }; saveDB(); }
}

const sessions = new Map(); // standalone Bearer 令牌（兼容既有 API 客户端；浏览器已改用 Cookie 会话）
const SESSION_TTL = 7 * 24 * 3600 * 1000;
const crmSessions = new crmSessionLib.CrmSessionStore();
function newToken() { const t = crypto.randomBytes(24).toString('hex'); sessions.set(t, { exp: Date.now() + SESSION_TTL }); return t; }
function getToken(req) { const h = req.headers.authorization || ''; if (h.startsWith('Bearer ')) return h.slice(7); return ''; }
function authed(req) { const t = getToken(req); const s = sessions.get(t); if (s && s.exp > Date.now()) return true; if (t) sessions.delete(t); return false; }
function publicSettings() { const { auth, ...rest } = db.settings; return { ...rest, mustChangePassword: !!(auth && auth.mustChange) }; }
function isHttpsRequest(req) {
  if (req.secure) return true;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  if (proto === 'https') return true;
  return /^https:\/\//i.test(KAYPAL_CONFIG.publicBaseUrl || '');
}
function setSessionCookie(res, value, req, maxAge) {
  res.setHeader('Set-Cookie', crmSessionLib.cookieHeader(value, { secure: isHttpsRequest(req), maxAge }));
}
function clearSessionCookie(res, req) {
  res.setHeader('Set-Cookie', crmSessionLib.clearCookieHeader({ secure: isHttpsRequest(req) }));
}
function requireCrmPermission(action) {
  return (req, res, next) => {
    const ctx = req.crmContext;
    if (!ctx || !ctx.crmRole || !roles.can(ctx.crmRole, action)) {
      return res.status(403).json({ error: '当前账号没有执行此操作的权限', code: 'FORBIDDEN_ROLE' });
    }
    next();
  };
}
function standaloneContext() {
  return { tenantId: LEGACY_TENANT_ID, userId: 'local-admin', principal: null, crmRole: 'owner', user: null, mode: 'standalone' };
}
function standaloneAuth(req, res, next) {
  if (authed(req)) {
    req.crmContext = standaloneContext();
    return tenantStore.runWithTenant(LEGACY_TENANT_ID, () => next());
  }
  const cookies = crmSessionLib.parseCookies(req.headers.cookie);
  const session = crmSessions.get(cookies[crmSessionLib.COOKIE_NAME]);
  if (session && session.tenantId === LEGACY_TENANT_ID) {
    req.crmContext = standaloneContext();
    return tenantStore.runWithTenant(LEGACY_TENANT_ID, () => next());
  }
  return res.status(401).json({ error: '未登录', mode: 'standalone' });
}
function denyCloudSession(res, req, code, status) {
  clearSessionCookie(res, req);
  return res.status(status || 401).json({ error: '请使用万象账号登录，或从万象市集重新打开眼镜店 CRM', code: code || 'AUTH_REQUIRED', mode: 'cloud' });
}
async function cloudAuth(req, res, next) {
  // Cookie 会话的非只读请求必须同源（Origin 优先，其次 Referer；都缺省则拒绝）。
  if (crmSessionLib.isStateChangingMethod(req.method) && !crmSessionLib.sameOriginOk(req, KAYPAL_CONFIG.publicBaseUrl)) {
    return res.status(403).json({ error: '跨站请求被拒绝', code: 'CSRF_ORIGIN_MISMATCH', mode: 'cloud' });
  }
  const cookies = crmSessionLib.parseCookies(req.headers.cookie);
  const sid = cookies[crmSessionLib.COOKIE_NAME];
  const session = crmSessions.get(sid);
  if (!session) return denyCloudSession(res, req, 'AUTH_REQUIRED', 401);
  try {
    let principalRes = await kaypalAuth.fetchPrincipal(KAYPAL_CONFIG, session.appSession.accessToken);
    const needRefresh = kaypalAuth.shouldRefresh(session.appSession);
    const tryRefresh = (principalRes.ok ? false : principalRes.code === 'AUTH_REQUIRED') || needRefresh;
    if (tryRefresh && !(principalRes.code === 'MEMBERSHIP_REVOKED' || principalRes.code === 'ENTITLEMENT_DENIED')) {
      const refreshed = await kaypalAuth.refreshAppSession(KAYPAL_CONFIG, session.appSession);
      if (refreshed.ok) {
        session.appSession = refreshed.session;
        principalRes = await kaypalAuth.fetchPrincipal(KAYPAL_CONFIG, session.appSession.accessToken);
      } else if (['AUTH_REQUIRED', 'MEMBERSHIP_REVOKED', 'ENTITLEMENT_DENIED', 'KAYPAL_SESSION_BINDING_MISMATCH'].includes(refreshed.code)) {
        principalRes = { ok: false, code: refreshed.code, status: refreshed.status };
      }
      // 其他上游错误（如瞬时 503）：若原 principal 仍有效则继续本次请求，不销毁会话
    }
    if (!principalRes.ok) {
      crmSessions.destroy(session.id);
      const status = [0, 429, 502, 503].includes(principalRes.status) ? 503 : 401;
      return denyCloudSession(res, req, principalRes.code, status);
    }
    const p = principalRes.principal;
    if (p.userId !== session.userId || p.tenantId !== session.tenantId || p.appId !== KAYPAL_CONFIG.appId) {
      crmSessions.destroy(session.id);
      return denyCloudSession(res, req, 'SESSION_SUBJECT_MISMATCH', 401);
    }
    tenantStore.registerTenant(p.tenantId, null);
    tenantStore.runWithTenant(p.tenantId, () => {
      const dbc = tenantStore.currentDb();
      const resolved = roles.resolveCrmRole(dbc, p);
      if (!resolved.role) {
        crmSessions.destroy(session.id);
        return denyCloudSession(res, req, 'CRM_ACCOUNT_DISABLED', 403);
      }
      if (resolved.changed) saveDB();
      session.principal = p;
      session.crmRole = resolved.role;
      session.lastSeenAt = Date.now();
      req.crmContext = { tenantId: p.tenantId, userId: p.userId, principal: p, crmRole: resolved.role, user: resolved.user, mode: 'cloud' };
      if (crmSessionLib.isStateChangingMethod(req.method)) {
        res.on('finish', () => {
          tenantStore.appendAudit(p.tenantId, { userId: p.userId, method: req.method, path: req.path, status: res.statusCode });
        });
      }
      next();
    });
  } catch (error) {
    console.error('[cloud-auth] 会话复核失败', error && error.code ? error.code : 'internal');
    crmSessions.destroy(session.id);
    return denyCloudSession(res, req, 'AUTH_UNAVAILABLE', 503);
  }
}

function lanUrls() {
  const urls = [];
  const nets = os.networkInterfaces();
  for (const [name, list] of Object.entries(nets)) {
    if (/vEthernet|loopback|virtual|vmware|virtualbox|hyper-v|docker|wsl/i.test(name)) continue;
    for (const n of list || []) {
      if (n.family === 'IPv4' && !n.internal) urls.push(`http://${n.address}:${PORT}`);
    }
  }
  return urls;
}

/* 健康检查：不返回任何业务数据，供 Docker / 负载均衡探活 */
app.get('/api/health', (req, res) => res.json({ ok: true, service: 'optical-crm', version: APP_VERSION, mode: DEPLOY_MODE, time: new Date().toISOString() }));

/* 云应用入口：一次性 launch_code 换 app_session → 复核 principal → 建立 HttpOnly 会话 Cookie → 302 去参数 */
function launchErrorPage(message, options) {
  const opts = options || {};
  const text = String(message || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const action = opts.login
    ? '<p style="margin-top:16px"><a href="/api/kaypal/login" style="color:#6d28d9;font-weight:600">使用万象账号登录</a></p>'
    : '';
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>眼镜店 CRM · 无法打开</title><style>body{margin:0;background:#f6f6f9;color:#171a2b;font:16px/1.7 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif}main{max-width:560px;margin:12vh auto;padding:32px;background:#fff;border:1px solid #dedfe7;border-radius:12px}h1{font-size:24px;margin:0 0 12px}p{color:#50556b;margin:0}</style><main><h1>无法打开眼镜店 CRM</h1><p>${text}</p>${action}</main></html>`;
}
function clearExistingCrmSession(req) {
  const oldCookies = crmSessionLib.parseCookies(req.headers.cookie);
  if (oldCookies[crmSessionLib.COOKIE_NAME]) crmSessions.destroy(oldCookies[crmSessionLib.COOKIE_NAME]);
}
function resolveCloudCrmRole(p) {
  tenantStore.registerTenant(p.tenantId, null);
  return tenantStore.runWithTenant(p.tenantId, () => {
    const dbc = tenantStore.currentDb();
    const resolved = roles.resolveCrmRole(dbc, p);
    if (!resolved.role) return null;
    if (resolved.changed) saveDB();
    return resolved.role;
  });
}
function establishCloudSession(req, res, p, appSession, crmRole) {
  const session = crmSessions.create({
    tenantId: p.tenantId, userId: p.userId, appSession, principal: p, crmRole,
  });
  setSessionCookie(res, session.id, req);
  res.setHeader('Cache-Control', 'no-store');
  return session;
}
async function verifyCloudLoginSession(exchanged) {
  const principalRes = await kaypalAuth.fetchPrincipal(KAYPAL_CONFIG, exchanged.session.accessToken);
  if (!principalRes.ok) {
    return { ok: false, reason: 'principal', code: principalRes.code, status: principalRes.status };
  }
  const p = principalRes.principal;
  if (p.userId !== exchanged.session.userId || p.tenantId !== exchanged.session.tenantId ||
      p.instanceId !== exchanged.session.instanceId) {
    return { ok: false, reason: 'mismatch', status: 403 };
  }
  const crmRole = resolveCloudCrmRole(p);
  if (!crmRole) return { ok: false, reason: 'role', status: 403 };
  return { ok: true, p, crmRole };
}
app.get('/api/kaypal/launch', async (req, res) => {
  if (DEPLOY_MODE !== 'cloud') return res.status(404).type('text/plain').send('Not Found');
  res.set('Cache-Control', 'no-store');
  const fail = (status, message) => res.status(status).type('html').send(launchErrorPage(message, { login: true }));
  const code = typeof req.query.launch_code === 'string' ? req.query.launch_code.trim() : '';
  const clientId = typeof req.query.client_id === 'string' ? req.query.client_id.trim() : '';
  if (!code || code.length > 512 || !clientId || clientId !== KAYPAL_CONFIG.appId) {
    return fail(400, '启动参数无效或已过期，请在万象市集中选择组织后重新打开眼镜店 CRM。');
  }
  // 同一浏览器已有旧会话先作废；无论成功失败都不把 launch_code 留在最终地址栏
  clearExistingCrmSession(req);
  try {
    const exchanged = await kaypalAuth.exchangeLaunchCode(KAYPAL_CONFIG, code);
    if (!exchanged.ok) return fail(401, '请在万象市集中选择组织后重新打开眼镜店 CRM。');
    const login = await verifyCloudLoginSession(exchanged);
    if (!login.ok) {
      if (login.reason === 'principal') return fail(403, '当前组织暂无法访问眼镜店 CRM，请联系门店管理员确认成员资格与订阅权益。');
      if (login.reason === 'mismatch') return fail(403, '会话主体校验失败，请重新打开眼镜店 CRM。');
      return fail(403, '该账号在 CRM 中已停用，请联系门店管理员。');
    }
    establishCloudSession(req, res, login.p, exchanged.session, login.crmRole);
    return res.redirect(302, '/');
  } catch (error) {
    console.error('[kaypal-launch] 打开失败', error && error.code ? error.code : 'internal');
    return fail(500, '暂时无法打开眼镜店 CRM，请稍后重试。');
  }
});

/* 浏览器直接访问：Kaypal OIDC 授权码 + PKCE → 本应用 access_token → 平台 browser-exchange 换 app_session */
const OIDC_PENDING_TTL_MS = 10 * 60 * 1000;
const OIDC_PENDING_MAX = 500;
const oidcPending = new Map();
function pruneOidcPending() {
  const now = Date.now();
  for (const [key, value] of oidcPending) {
    if (now - value.createdAt > OIDC_PENDING_TTL_MS) oidcPending.delete(key);
  }
}
function oidcCallbackUrl() {
  if (!KAYPAL_CONFIG.publicBaseUrl) return '';
  return `${KAYPAL_CONFIG.publicBaseUrl}/api/kaypal/oidc/callback`;
}
function safeCrmReturnTo(value) {
  if (typeof value !== 'string') return '/';
  const target = value.trim();
  if (!target || target.length > 512 || !target.startsWith('/') || target.startsWith('//') ||
      /[\\\r\n]/.test(target)) return '/';
  return target;
}
app.get('/api/kaypal/login', (req, res) => {
  if (DEPLOY_MODE !== 'cloud') return res.status(404).type('text/plain').send('Not Found');
  res.set('Cache-Control', 'no-store');
  const callback = oidcCallbackUrl();
  if (!/^https:\/\//i.test(callback)) {
    return res.status(503).type('html').send(launchErrorPage('登录入口配置不完整，请联系门店管理员。'));
  }
  pruneOidcPending();
  const state = crypto.randomBytes(32).toString('base64url');
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  oidcPending.set(state, {
    codeVerifier, redirectUri: callback, createdAt: Date.now(),
    returnTo: safeCrmReturnTo(req.query.returnTo),
  });
  while (oidcPending.size > OIDC_PENDING_MAX) {
    const oldest = oidcPending.keys().next().value;
    if (!oldest) break;
    oidcPending.delete(oldest);
  }
  const authorize = new URL('/api/oidc/authorize', KAYPAL_CONFIG.apiOrigin);
  authorize.searchParams.set('response_type', 'code');
  authorize.searchParams.set('client_id', KAYPAL_CONFIG.appId);
  authorize.searchParams.set('redirect_uri', callback);
  authorize.searchParams.set('scope', 'openid profile email');
  authorize.searchParams.set('state', state);
  authorize.searchParams.set('code_challenge', codeChallenge);
  authorize.searchParams.set('code_challenge_method', 'S256');
  return res.redirect(302, authorize.toString());
});
app.get('/api/kaypal/oidc/callback', async (req, res) => {
  if (DEPLOY_MODE !== 'cloud') return res.status(404).type('text/plain').send('Not Found');
  res.set('Cache-Control', 'no-store');
  const fail = (status, message) => res.status(status).type('html').send(launchErrorPage(message, { login: true }));
  if (typeof req.query.error === 'string' && req.query.error) {
    return fail(400, '万象账号登录未完成，请重新登录。');
  }
  const state = typeof req.query.state === 'string' ? req.query.state.trim() : '';
  const code = typeof req.query.code === 'string' ? req.query.code.trim() : '';
  if (!state || state.length > 256 || !code || code.length > 2048) {
    return fail(400, '登录参数无效或已过期，请重新登录。');
  }
  pruneOidcPending();
  const pending = oidcPending.get(state);
  oidcPending.delete(state); // 一次性
  if (!pending) return fail(400, '登录已过期，请返回重新登录。');
  clearExistingCrmSession(req);
  try {
    const token = await kaypalAuth.exchangeOidcCode(KAYPAL_CONFIG, {
      code, redirectUri: pending.redirectUri, codeVerifier: pending.codeVerifier,
    });
    if (!token.ok) return fail(401, '万象账号登录失败，请重新登录。');
    const exchanged = await kaypalAuth.exchangeOidcAccessToken(KAYPAL_CONFIG, token.accessToken);
    if (!exchanged.ok) {
      if (exchanged.code === 'TENANT_REQUIRED') return fail(403, '当前账号尚未加入企业组织，请先在万象市集加入或创建组织后再登录眼镜店 CRM。');
      if (exchanged.code === 'ENTITLEMENT_DENIED') return fail(403, '当前账号没有眼镜店 CRM 的访问权益，请确认万象市集会员或企业组织状态。');
      if (exchanged.code === 'MEMBERSHIP_REVOKED') return fail(403, '当前账号的组织成员资格已失效，请联系组织管理员。');
      return fail(401, '无法建立眼镜店 CRM 会话，请重新登录。');
    }
    const login = await verifyCloudLoginSession(exchanged);
    if (!login.ok) {
      if (login.reason === 'principal') return fail(403, '当前组织暂无法访问眼镜店 CRM，请联系门店管理员确认成员资格与会员权益。');
      if (login.reason === 'mismatch') return fail(403, '会话主体校验失败，请重新登录。');
      return fail(403, '该账号在 CRM 中已停用，请联系门店管理员。');
    }
    establishCloudSession(req, res, login.p, exchanged.session, login.crmRole);
    return res.redirect(302, pending.returnTo || '/');
  } catch (error) {
    console.error('[kaypal-oidc] 登录失败', error && error.code ? error.code : 'internal');
    return fail(500, '暂时无法登录眼镜店 CRM，请稍后重试。');
  }
});

app.post('/api/login', (req, res) => {
  if (DEPLOY_MODE === 'cloud') {
    return res.status(410).json({ error: '请使用万象账号登录，或从万象市集打开眼镜店 CRM', code: 'LOCAL_PASSWORD_DISABLED', mode: 'cloud' });
  }
  const { password } = req.body || {};
  if (!password) return res.status(400).json({ error: '请输入密码' });
  if (sha256(password) !== db.settings.auth.passwordHash) return res.status(401).json({ error: '密码错误' });
  const session = crmSessions.create({
    tenantId: LEGACY_TENANT_ID, userId: 'local-admin', appSession: null,
    principal: { userId: 'local-admin', tenantId: LEGACY_TENANT_ID, role: 'owner', displayName: '门店管理员' }, crmRole: 'owner',
  });
  setSessionCookie(res, session.id, req);
  res.json({ token: newToken(), mustChange: !!db.settings.auth.mustChange, mode: 'standalone' });
});

/* 退出登录：销毁本地会话并清 Cookie（无需有效会话，幂等） */
app.post('/api/logout', (req, res) => {
  if (DEPLOY_MODE === 'cloud' && !crmSessionLib.sameOriginOk(req, KAYPAL_CONFIG.publicBaseUrl)) {
    return res.status(403).json({ error: '跨站请求被拒绝', code: 'CSRF_ORIGIN_MISMATCH', mode: 'cloud' });
  }
  sessions.delete(getToken(req));
  const cookies = crmSessionLib.parseCookies(req.headers.cookie);
  const sid = cookies[crmSessionLib.COOKIE_NAME];
  if (sid) crmSessions.destroy(sid);
  clearSessionCookie(res, req);
  res.json({ ok: true });
});

app.use('/api', (req, res, next) => {
  if (req.path === '/login') return next(); // login 路由自身按 DEPLOY_MODE 拒绝/处理
  if (req.path === '/kb/feed' || req.path.startsWith('/kb/dataset/')) return next(); // 知识库同步：只读订阅源与结构化数据表用独立 Authorization: Bearer 令牌鉴权（按令牌解析租户）
  if (DEPLOY_MODE === 'cloud') return cloudAuth(req, res, next);
  return standaloneAuth(req, res, next);
});

app.post('/api/changePassword', (req, res) => {
  if (DEPLOY_MODE === 'cloud') {
    return res.status(410).json({ error: '云模式由 Kaypal 管理登录，不支持门店密码', code: 'LOCAL_PASSWORD_DISABLED', mode: 'cloud' });
  }
  const { oldPassword, newPassword } = req.body || {};
  if (sha256(oldPassword || '') !== db.settings.auth.passwordHash) return res.status(400).json({ error: '原密码错误' });
  if (!newPassword || String(newPassword).length < 6) return res.status(400).json({ error: '新密码至少 6 位' });
  db.settings.auth.passwordHash = sha256(newPassword); db.settings.auth.mustChange = false; saveDB();
  res.json({ ok: true });
});

/* ---------------- 知识库同步：授权方圆知识库（RSS / Atom 数据源） ---------------- */
/* 设计说明：方圆知识库完整版是每用户本机 WeKnora 运行时（仅监听 127.0.0.1），
 * 云端 CRM 无法直接访问；且桌面壳禁止 remote-web 页面访问本机回环网络。
 * 因此采用知识库原生支持的「RSS / Atom 订阅」数据源：CRM 提供只读、可撤销的
 * 订阅源，知识库本地运行时按计划主动拉取并向量化。
 * 订阅地址固定为 /api/kb/feed，令牌只放在 Authorization: Bearer 请求头（WeKnora
 * 对 feed 请求附加自定义头，但对文章页不附加）；文档正文直接内嵌在 feed 的
 * content:encoded 中（不带文章链接，避免抓取文章页时丢失鉴权头），因此轮换令牌
 * 只需在知识库数据源里更新请求头，订阅地址与 guid 不变，文档可原地更新。
 * 注意：WeKnora 的 RSS 连接器只做新增/更新（按 external_id + 覆盖更新），不会
 * 产生源端删除事件；从 feed 中移除的分组或文档不会自动从知识库删除。 */
const KB_DOC_BUCKETS = 64;
const KB_DEFAULT_OPTIONS = Object.freeze({
  overview: true, trends: true, products: true, customers: true,
  staff: true, followups: true, details: true, datasets: true, includePhone: false,
});
/* 结构化数据表（CSV）：供知识库「数据分析师」用 SQL 做 RFM/复购/渠道等精确统计。
 * CSV 不走 Markdown 分片，而是由知识库 RSS 数据源按同源文件下载入知识库。 */
const KB_DATASET_FILES = Object.freeze({
  'crm-customers.csv': 'crm-dataset-customers',
  'crm-prescriptions.csv': 'crm-dataset-prescriptions',
});
const KB_QUESTIONS = [
  '根据 CRM 数据，总结门店整体经营情况：客户总数、配镜单数、累计消费金额、客单价和复购率，并指出最需要关注的问题。',
  '分析客户来源渠道：各来源的客户数、累计消费金额和平均消费分别是多少？哪个渠道的客户质量最高？',
  '分析近 12 个月的配镜单量和金额趋势，哪个月最高、哪个月最低？结合数据说明可能的原因。',
  '列出累计消费较高但超过半年没有到店的客户，按回访优先级排序，并给出回访建议。',
  '分析品类、产品类型、镜架品牌、镜片和价格带的销售结构，哪些产品贡献最大？',
  '总结回访和复查待办情况：哪些复查类型逾期最多？对门店下一步跟进有什么建议？',
  '请查询客户「张三」的客户档案和历史配镜记录（如该客户存在）。',
  '请按 RFM 对客户做分层分析：每个分层的客户数、累计消费金额和占比分别是多少？再列出累计消费较高但超过半年未到店的客户，给出唤醒建议。',
];
function kbState() {
  if (!db.knowledgeSync || typeof db.knowledgeSync !== 'object') {
    db.knowledgeSync = {
      token: '', enabled: false, options: { ...KB_DEFAULT_OPTIONS }, docVersions: {},
      createdAt: '', updatedAt: '', rotatedAt: '', lastFeedAt: '', feedCount: 0,
    };
  }
  const s = db.knowledgeSync;
  if (!s.options || typeof s.options !== 'object') s.options = { ...KB_DEFAULT_OPTIONS };
  for (const k of Object.keys(KB_DEFAULT_OPTIONS)) {
    if (typeof s.options[k] !== 'boolean') s.options[k] = KB_DEFAULT_OPTIONS[k];
  }
  if (!s.docVersions || typeof s.docVersions !== 'object' || Array.isArray(s.docVersions)) s.docVersions = {};
  if (typeof s.token !== 'string') s.token = '';
  if (typeof s.enabled !== 'boolean') s.enabled = false;
  if (typeof s.feedCount !== 'number') s.feedCount = 0;
  return s;
}
function kbTokenMatch(presented, real) {
  if (typeof presented !== 'string' || typeof real !== 'string' || !presented || !real) return false;
  const a = crypto.createHash('sha256').update(presented).digest();
  const b = crypto.createHash('sha256').update(real).digest();
  return crypto.timingSafeEqual(a, b);
}
function kbBaseUrl(req) {
  const configured = String(process.env.PUBLIC_BASE_URL || (db.settings && db.settings.publicBaseUrl) || '').trim();
  if (configured) return configured.replace(/\/+$/, '');
  const host = String((req.headers['x-forwarded-host'] || req.headers.host || 'localhost')).split(',')[0].trim();
  const xfProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  const isLocal = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host);
  const proto = xfProto === 'https' || xfProto === 'http' ? xfProto : (isLocal ? 'http' : 'https');
  return `${proto}://${host}`;
}
function kbEsc(v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}
function kbMoney(n) {
  const v = Number(n || 0);
  return '¥' + v.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
}
function kbPct(part, total) {
  return total ? ((part / total) * 100).toFixed(1) + '%' : '0.0%';
}
function kbTrunc(v, max) {
  const s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max) + '…' : s;
}
function kbUL(items) {
  const list = (items || []).map((x) => String(x == null ? '' : x).trim().replace(/^-\s+/, '')).filter((x) => x !== '');
  if (!list.length) return '';
  return `<ul>${list.map((x) => `<li>${kbEsc(x)}</li>`).join('')}</ul>`;
}
function kbHash(s) {
  return crypto.createHash('sha256').update(String(s)).digest('hex');
}
function kbGroupPrescriptions(list, keyFn, opts = {}) {
  const map = new Map();
  for (const p of list) {
    let k = keyFn(p);
    k = String(k == null ? '' : k).trim() || '未填写';
    if (opts.skipEmpty && /^(未填写|无|—|-)$/.test(k)) continue;
    if (!map.has(k)) map.set(k, { name: k, count: 0, amount: 0, customers: new Set() });
    const g = map.get(k);
    g.count += 1;
    g.amount += Number(p.amount || 0);
    if (p.customerId) g.customers.add(p.customerId);
  }
  return [...map.values()].map((g) => ({
    name: g.name, count: g.count, amount: g.amount, avg: g.count ? g.amount / g.count : 0,
    customerCount: g.customers.size,
  }));
}
function kbGroupLines(groups, limit = 15, sortBy = 'count') {
  const list = [...groups].sort((a, b) => sortBy === 'amount' ? (b.amount - a.amount || b.count - a.count) : (b.count - a.count || b.amount - a.amount)).slice(0, limit);
  if (!list.length) return ['- 暂无数据'];
  return list.map((g) => `- ${g.name}：${g.count} 单（${g.customerCount} 位客户），金额 ${kbMoney(g.amount)}，单均 ${kbMoney(g.avg)}`);
}
function kbAgeBucket(age) {
  const s = String(age == null ? '' : age).trim();
  if (!s) return '未知';
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0) return '未知';
  if (n < 12) return '儿童（<12岁）';
  if (n < 18) return '青少年（12-17岁）';
  if (n < 36) return '青年（18-35岁）';
  if (n < 60) return '中年（36-59岁）';
  return '老年（60岁及以上）';
}
function kbBuildDocs(optInput) {
  const o = { ...KB_DEFAULT_OPTIONS, ...(optInput || {}) };
  const today = todayISO();
  const shop = (db.settings && db.settings.shopName) || '门店';
  const customers = Array.isArray(db.customers) ? db.customers : [];
  const prescriptions = Array.isArray(db.prescriptions) ? db.prescriptions : [];
  const followUps = Array.isArray(db.followUps) ? db.followUps : [];
  const byCust = groupPrescriptionsByCustomer();
  const cmap = buildCustMap();
  const th = lifecycleThresholds();
  const rows = customers.map((c) => {
    const ps = (byCust.get(c.id) || []).slice().sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
    const st = custStats(c.id, byCust);
    const score = rfmScores(ps, today);
    return {
      c, ps, orderCount: st.orderCount, totalAmount: st.totalAmount, lastDate: st.lastDate,
      stage: computeStage(ps, today, th), rfmScore: score, segment: rfmSegment(score),
      source: String(c.source || '').trim() || '未填写',
      name: String(c.name || '').trim() || '未命名客户',
    };
  });
  const totalAmount = prescriptions.reduce((s, p) => s + Number(p.amount || 0), 0);
  const totalOrders = prescriptions.length;
  const activeCustomers = rows.filter((r) => r.orderCount > 0).length;
  const repeatCustomers = rows.filter((r) => r.orderCount >= 2).length;
  const avgOrder = totalOrders ? totalAmount / totalOrders : 0;
  const docs = [];
  const add = (key, group, title, body) => {
    const hash = kbHash(`${title}\n${body}`);
    docs.push({ key, group, title, body, hash, chars: body.length + title.length });
  };

  /* 1. 经营总览与数据口径 */
  if (o.overview) {
    const stageNames = ['忠诚', '活跃', '新客', '沉睡', '流失', '潜在'];
    const stageCounts = {};
    for (const r of rows) stageCounts[r.stage] = (stageCounts[r.stage] || 0) + 1;
    const segNames = ['重要价值', '重要保持', '重要挽留', '重要发展', '一般价值', '一般', '流失预警', '潜在'];
    const segCounts = {};
    for (const r of rows) segCounts[r.segment] = (segCounts[r.segment] || 0) + 1;
    const dates = prescriptions.map((p) => String(p.date || '').slice(0, 10)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
    const minDate = dates[0] || '—', maxDate = dates[dates.length - 1] || '—';
    const negOrders = prescriptions.filter((p) => Number(p.amount || 0) < 0).length;
    const zeroOrders = prescriptions.filter((p) => Number(p.amount || 0) === 0).length;
    const missingAge = rows.filter((r) => String(r.c.age == null ? '' : r.c.age).trim() === '').length;
    const missingSource = rows.filter((r) => r.source === '未填写').length;
    const missingPhone = rows.filter((r) => !String(r.c.phone || '').trim()).length;
    const staff = Array.isArray(db.staff) ? db.staff : [];
    const members = Array.isArray(db.members) ? db.members : [];
    const families = Array.isArray(db.families) ? db.families : [];
    const parts = [];
    parts.push(`<p>门店：${kbEsc(shop)}；数据截至：${today}（北京时间）。本文件由配镜 CRM 自动生成，用于在方圆知识库中分析门店经营数据。</p>`);
    parts.push('<h2>核心指标</h2>');
    parts.push(kbUL([
      `客户档案总数：${rows.length} 位；其中有配镜记录的客户 ${activeCustomers} 位，复购客户（配镜 ≥2 次）${repeatCustomers} 位，占有消费客户 ${kbPct(repeatCustomers, activeCustomers)}。`,
      `配镜单总数：${totalOrders} 单；累计消费金额 ${kbMoney(totalAmount)}；单均金额 ${kbMoney(avgOrder)}。`,
      `配镜日期范围：${minDate} 至 ${maxDate}。`,
      `会员档案：${members.length} 位；家庭账户：${families.length} 个；员工：${staff.length} 人。`,
      `疑似重复客户：CRM 重复检测工具会识别同手机号/同姓名同性别/同姓名同学校等疑似重复档案；本同步不会自动合并。`,
    ]));
    parts.push('<h2>客户生命周期分布</h2>');
    const stageParts = stageNames.filter((n) => stageCounts[n]).map((n) => `${n} ${stageCounts[n]} 位（${kbPct(stageCounts[n], rows.length)}）`);
    parts.push(kbUL(stageParts.length ? [stageParts.join('；')] : ['暂无数据']));
    parts.push('<h2>RFM 客户分层</h2>');
    const segParts = segNames.filter((n) => segCounts[n]).map((n) => `${n} ${segCounts[n]} 位（${kbPct(segCounts[n], rows.length)}）`);
    parts.push(kbUL(segParts.length ? [segParts.join('；')] : ['暂无数据']));
    parts.push('<h2>数据口径</h2>');
    parts.push(kbUL([
      '金额口径：使用 CRM 配镜单的 amount 字段汇总；按原始记录统计，未剔除负金额（退单/冲减/调整）或历史导入异常单，解读时请结合数据质量提示。',
      '时间口径：按配镜日期 date（YYYY-MM-DD）归属，日期为空或格式异常的单据不计入月度趋势；页面中的“数据截至”按北京时间。',
      '客户口径：一个客户档案对应一位客户；同名客户可能不是同一人，需结合档案信息核对。',
      '生命周期与 RFM：按 CRM 内置规则（最近消费时间、配镜次数、累计金额）动态计算，会随日期变化。',
      '产品类型：配镜单未填写 productType 时，CRM 按品类、镜片、镜架等关键词推断（OK镜、离焦防控镜、隐形眼镜、视训、普通框架等）。',
      '回访与复查：按各产品类型的随访模板和最近一次配镜推算应复查/回访时点；回访记录来自 CRM 的回访提醒。',
    ]));
    parts.push('<h2>数据质量提示</h2>');
    parts.push(kbUL([
      `负金额配镜单 ${negOrders} 单（占 ${kbPct(negOrders, totalOrders)}），零金额配镜单 ${zeroOrders} 单；合计统计中已保留原值。`,
      `客户档案：年龄未填 ${missingAge} 位，来源未填 ${missingSource} 位，手机号未填 ${missingPhone} 位。`,
      '部分历史导入单据的备注或日期可能包含原始日期/占位日期信息，涉及时间趋势时请留意异常值。',
      '本数据集默认不包含客户手机号；如门店在 CRM 中开启了“包含手机号”，明细文档和客户名单中才会出现手机号。',
    ]));
    add('crm-overview', '概览', 'CRM经营总览与数据口径', parts.join('\n'));
  }

  /* 2. 月度经营趋势 */
  if (o.trends) {
    const months = new Map();
    const years = new Map();
    for (const p of prescriptions) {
      const d = String(p.date || '');
      const m = d.slice(0, 7);
      if (!/^\d{4}-\d{2}$/.test(m)) continue;
      const amt = Number(p.amount || 0);
      if (!months.has(m)) months.set(m, { count: 0, amount: 0, customers: new Set() });
      const g = months.get(m); g.count += 1; g.amount += amt; if (p.customerId) g.customers.add(p.customerId);
      const y = m.slice(0, 4);
      if (!years.has(y)) years.set(y, { count: 0, amount: 0, customers: new Set() });
      const yg = years.get(y); yg.count += 1; yg.amount += amt; if (p.customerId) yg.customers.add(p.customerId);
    }
    const parts = [];
    parts.push(`<p>门店：${kbEsc(shop)}；数据截至：${today}（北京时间）。按配镜日期 date 的月份汇总；金额为 CRM 的 amount 原值（可能含负金额/退单/历史导入数据）。</p>`);
    parts.push('<h2>月度趋势（按时间升序）</h2>');
    const mLines = [...months.keys()].sort().map((m) => {
      const g = months.get(m);
      return `- ${m}：配镜 ${g.count} 单，金额 ${kbMoney(g.amount)}，单均 ${kbMoney(g.count ? g.amount / g.count : 0)}，消费客户 ${g.customers.size} 位`;
    });
    parts.push(kbUL(mLines.length ? mLines : ['暂无有效日期可汇总']));
    parts.push('<h2>年度汇总</h2>');
    const yLines = [...years.keys()].sort().map((y) => {
      const g = years.get(y);
      return `- ${y} 年：配镜 ${g.count} 单，金额 ${kbMoney(g.amount)}，单均 ${kbMoney(g.count ? g.amount / g.count : 0)}，消费客户 ${g.customers.size} 位`;
    });
    parts.push(kbUL(yLines.length ? yLines : ['暂无数据']));
    add('crm-trends', '经营', 'CRM月度经营趋势', parts.join('\n'));
  }

  /* 3. 品类、品牌、镜片与价格带 */
  if (o.products) {
    const amounts = prescriptions.map((p) => Number(p.amount || 0)).sort((a, b) => a - b);
    const median = amounts.length ? (amounts.length % 2 ? amounts[(amounts.length - 1) / 2] : (amounts[amounts.length / 2 - 1] + amounts[amounts.length / 2]) / 2) : 0;
    const cats = kbGroupPrescriptions(prescriptions, (p) => p.category || '未分类');
    const ptypes = kbGroupPrescriptions(prescriptions, (p) => inferProductType(p));
    const frames = kbGroupPrescriptions(prescriptions, (p) => p.frame, { skipEmpty: true });
    const lenses = kbGroupPrescriptions(prescriptions, (p) => p.lens, { skipEmpty: true });
    const companies = kbGroupPrescriptions(prescriptions, (p) => p.company, { skipEmpty: true });
    const bandDefs = [
      ['负金额（冲减/退单/调整）', (v) => v < 0],
      ['0 元', (v) => v === 0],
      ['1–499 元', (v) => v > 0 && v < 500],
      ['500–999 元', (v) => v >= 500 && v < 1000],
      ['1000–1999 元', (v) => v >= 1000 && v < 2000],
      ['2000–3999 元', (v) => v >= 2000 && v < 4000],
      ['4000 元及以上', (v) => v >= 4000],
    ];
    const bands = bandDefs.map(([name, test]) => {
      let count = 0, amount = 0;
      for (const p of prescriptions) { const v = Number(p.amount || 0); if (test(v)) { count += 1; amount += v; } }
      return { name, count, amount, avg: count ? amount / count : 0, customerCount: 0 };
    }).filter((g) => g.count > 0);
    const parts = [];
    parts.push(`<p>门店：${kbEsc(shop)}；数据截至：${today}（北京时间）。统计对象为全部配镜单（${totalOrders} 单）。金额为 amount 原值。</p>`);
    parts.push('<h2>订单金额概况</h2>');
    parts.push(kbUL([
      `累计金额 ${kbMoney(totalAmount)}，单均 ${kbMoney(avgOrder)}，中位数 ${kbMoney(median)}，最低 ${amounts.length ? kbMoney(amounts[0]) : '—'}，最高 ${amounts.length ? kbMoney(amounts[amounts.length - 1]) : '—'}。`,
    ]));
    parts.push('<h2>品类分布</h2>');
    parts.push(kbUL(kbGroupLines(cats, 20, 'count')));
    parts.push('<h2>产品类型分布（含关键词推断）</h2>');
    parts.push(kbUL(kbGroupLines(ptypes, 20, 'count')));
    parts.push('<h2>价格带分布</h2>');
    parts.push(kbUL(bands.length ? bands.map((g) => `- ${g.name}：${g.count} 单，金额 ${kbMoney(g.amount)}，单均 ${kbMoney(g.avg)}`) : ['暂无数据']));
    parts.push('<h2>镜架 / 品牌 Top 15（按单量）</h2>');
    parts.push(kbUL(kbGroupLines(frames, 15, 'count')));
    parts.push('<h2>镜片 Top 15（按单量）</h2>');
    parts.push(kbUL(kbGroupLines(lenses, 15, 'count')));
    parts.push('<h2>镜片/供应商公司 Top 15（按单量）</h2>');
    parts.push(kbUL(kbGroupLines(companies, 15, 'count')));
    add('crm-products', '经营', 'CRM品类·品牌·镜片与价格分析', parts.join('\n'));
  }

  /* 4. 客户画像、来源、复购与重点名单 */
  if (o.customers) {
    const srcMap = new Map();
    for (const r of rows) {
      if (!srcMap.has(r.source)) srcMap.set(r.source, { name: r.source, count: 0, amount: 0, active: 0 });
      const g = srcMap.get(r.source); g.count += 1; g.amount += r.totalAmount; if (r.orderCount > 0) g.active += 1;
    }
    const srcList = [...srcMap.values()].sort((a, b) => b.count - a.count || b.amount - a.amount);
    const genderCount = { 男: 0, 女: 0, 未填: 0 };
    for (const r of rows) { const gg = String(r.c.gender || '').trim(); if (gg === '男' || gg === '女') genderCount[gg] += 1; else genderCount['未填'] += 1; }
    const ageOrder = ['儿童（<12岁）', '青少年（12-17岁）', '青年（18-35岁）', '中年（36-59岁）', '老年（60岁及以上）', '未知'];
    const ageMap = {};
    for (const r of rows) { const b = kbAgeBucket(r.c.age); ageMap[b] = (ageMap[b] || 0) + 1; }
    const schoolMap = new Map();
    for (const r of rows) { const s = String(r.c.school || '').trim(); if (s) schoolMap.set(s, (schoolMap.get(s) || 0) + 1); }
    const schoolList = [...schoolMap.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);
    const dist = { 0: 0, 1: 0, 2: 0, '3-4': 0, '5+': 0 };
    for (const r of rows) { if (!r.orderCount) dist[0] += 1; else if (r.orderCount === 1) dist[1] += 1; else if (r.orderCount === 2) dist[2] += 1; else if (r.orderCount <= 4) dist['3-4'] += 1; else dist['5+'] += 1; }
    const phoneTag = (r) => (o.includePhone && String(r.c.phone || '').trim()) ? `（手机 ${String(r.c.phone).trim()}）` : '';
    const topCustomers = rows.filter((r) => r.orderCount > 0).sort((a, b) => b.totalAmount - a.totalAmount || b.orderCount - a.orderCount).slice(0, 20);
    const sleepers = rows.filter((r) => (r.stage === '沉睡' || r.stage === '流失') && r.orderCount > 0).sort((a, b) => b.totalAmount - a.totalAmount).slice(0, 20);
    const parts = [];
    parts.push(`<p>门店：${kbEsc(shop)}；数据截至：${today}（北京时间）。基于 ${rows.length} 位客户档案和 ${totalOrders} 条配镜记录汇总。</p>`);
    parts.push('<h2>客户来源渠道</h2>');
    parts.push(kbUL(srcList.map((g) => `- ${g.name}：${g.count} 位客户（有消费 ${g.active} 位），累计金额 ${kbMoney(g.amount)}，人均 ${kbMoney(g.count ? g.amount / g.count : 0)}`)));
    parts.push('<h2>性别分布</h2>');
    parts.push(kbUL([`男 ${genderCount['男']} 位；女 ${genderCount['女']} 位；未填 ${genderCount['未填']} 位`]));
    parts.push('<h2>年龄分布</h2>');
    parts.push(kbUL(ageOrder.filter((b) => ageMap[b]).map((b) => `- ${b}：${ageMap[b]} 位（${kbPct(ageMap[b], rows.length)}）`)));
    parts.push('<h2>学校 / 单位 Top 12</h2>');
    parts.push(kbUL(schoolList.length ? schoolList.map(([s, n]) => `- ${s}：${n} 位`) : ['暂无数据']));
    parts.push('<h2>配镜次数分布与复购</h2>');
    parts.push(kbUL([
      `0 次（未配镜）${dist[0]} 位；1 次 ${dist[1]} 位；2 次 ${dist[2]} 位；3–4 次 ${dist['3-4']} 位；5 次及以上 ${dist['5+']} 位。`,
      `复购客户（≥2 次）${repeatCustomers} 位，占有消费客户 ${kbPct(repeatCustomers, activeCustomers)}。`,
    ]));
    parts.push('<h2>客户生命周期分布</h2>');
    const stageNames = ['忠诚', '活跃', '新客', '沉睡', '流失', '潜在'];
    const stageCounts = {};
    for (const r of rows) stageCounts[r.stage] = (stageCounts[r.stage] || 0) + 1;
    parts.push(kbUL(stageNames.filter((n) => stageCounts[n]).map((n) => `- ${n}：${stageCounts[n]} 位（${kbPct(stageCounts[n], rows.length)}）`)));
    parts.push('<h2>RFM 客户分层</h2>');
    const segNames = ['重要价值', '重要保持', '重要挽留', '重要发展', '一般价值', '一般', '流失预警', '潜在'];
    const segCounts = {};
    for (const r of rows) segCounts[r.segment] = (segCounts[r.segment] || 0) + 1;
    parts.push(kbUL(segNames.filter((n) => segCounts[n]).map((n) => `- ${n}：${segCounts[n]} 位（${kbPct(segCounts[n], rows.length)}）`)));
    parts.push('<h2>累计消费 Top 20 客户</h2>');
    parts.push(kbUL(topCustomers.length ? topCustomers.map((r, i) => {
      const ga = [r.c.gender || '', String(r.c.age == null ? '' : r.c.age).trim() ? String(r.c.age).trim() + '岁' : ''].filter(Boolean).join('，');
      return `${i + 1}. ${r.name}${phoneTag(r)}：${ga || '性别年龄未填'}；来源 ${r.source}；配镜 ${r.orderCount} 次，累计 ${kbMoney(r.totalAmount)}，最近 ${r.lastDate || '—'}；状态 ${r.stage}；RFM ${r.segment}`;
    }) : ['暂无数据']));
    parts.push('<h2>高价值沉睡 / 流失客户 Top 20（按累计消费）</h2>');
    parts.push(kbUL(sleepers.length ? sleepers.map((r, i) => `${i + 1}. ${r.name}${phoneTag(r)}：累计 ${kbMoney(r.totalAmount)}，配镜 ${r.orderCount} 次，最近 ${r.lastDate || '—'}，来源 ${r.source}，状态 ${r.stage}，RFM ${r.segment}`) : ['暂无数据']));
    add('crm-customers', '客户', 'CRM客户画像·来源·复购与重点名单', parts.join('\n'));
  }

  /* 5. 医生、销售、制作绩效 */
  if (o.staff) {
    const doctors = kbGroupPrescriptions(prescriptions, (p) => p.doctor);
    const sales = kbGroupPrescriptions(prescriptions, (p) => p.sales);
    const makers = kbGroupPrescriptions(prescriptions, (p) => p.maker);
    const parts = [];
    parts.push(`<p>门店：${kbEsc(shop)}；数据截至：${today}（北京时间）。按配镜单上的 doctor / sales / maker 字段汇总；金额为 amount 原值，可能含负金额或未填写人员。</p>`);
    parts.push('<h2>医生 / 验光师（按金额降序 Top 30）</h2>');
    parts.push(kbUL(kbGroupLines(doctors, 30, 'amount')));
    parts.push('<h2>销售 / 导购（按金额降序 Top 40）</h2>');
    parts.push(kbUL(kbGroupLines(sales, 40, 'amount')));
    parts.push('<h2>制作 / 加工（按金额降序 Top 20）</h2>');
    parts.push(kbUL(kbGroupLines(makers, 20, 'amount')));
    add('crm-staff', '员工', 'CRM医生·销售·制作绩效', parts.join('\n'));
  }

  /* 6. 回访与复查待办 */
  if (o.followups) {
    let sugg = [];
    let compliance = { due: 0, onTime: 0, rate: 0 };
    try { sugg = followupSuggestions(); } catch (e) { console.error('[kb-sync] followupSuggestions failed', e); }
    try { compliance = reviewCompliance(); } catch (e) { console.error('[kb-sync] reviewCompliance failed', e); }
    const fStatus = {};
    const fType = {};
    for (const f of followUps) {
      const st = String(f.status || '未知');
      fStatus[st] = (fStatus[st] || 0) + 1;
      const tp = String(f.type || '未填写');
      fType[tp] = (fType[tp] || 0) + 1;
    }
    const dueList = sugg.filter((s) => s.dueDate <= today);
    const overdue = sugg.filter((s) => s.overdue || s.daysDiff < 0);
    const soon = sugg.filter((s) => !s.overdue && s.daysDiff >= 0 && s.daysDiff <= 7);
    const byPT = new Map();
    for (const s of sugg) {
      const k = s.productType || '其他';
      if (!byPT.has(k)) byPT.set(k, { count: 0, overdue: 0 });
      const g = byPT.get(k); g.count += 1; if (s.overdue || s.daysDiff < 0) g.overdue += 1;
    }
    const byStage = new Map();
    for (const s of sugg) {
      const k = `${s.productType || '其他'}·${s.stageLabel || s.type || '待回访'}`;
      byStage.set(k, (byStage.get(k) || 0) + 1);
    }
    const overdueTop = [...overdue].sort((a, b) => a.daysDiff - b.daysDiff).slice(0, 20);
    const soonTop = [...soon].sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate))).slice(0, 15);
    const parts = [];
    parts.push(`<p>门店：${kbEsc(shop)}；数据截至：${today}（北京时间）。回访/复查待办按 CRM 各产品类型随访模板与最近一次配镜推算。</p>`);
    parts.push('<h2>总体情况</h2>');
    parts.push(kbUL([
      `应回访/复查待办总数：${sugg.length} 项；其中已到期（应做日期 ≤ 今天）${dueList.length} 项，已逾期 ${overdue.length} 项，未来 7 天内到期 ${soon.length} 项。`,
      `防控/OK镜复查完成率：到期 ${compliance.due} 项，按时完成 ${compliance.onTime} 项，完成率 ${(Number(compliance.rate || 0) * 100).toFixed(1)}%。`,
      `CRM 回访记录总数：${followUps.length} 条；状态分布：${Object.keys(fStatus).length ? Object.entries(fStatus).map(([k, v]) => `${k} ${v} 条`).join('；') : '暂无'}。`,
    ]));
    parts.push('<h2>按产品类型</h2>');
    parts.push(kbUL([...byPT.entries()].sort((a, b) => b[1].count - a[1].count).map(([k, v]) => `- ${k}：待办 ${v.count} 项，其中逾期 ${v.overdue} 项`)));
    parts.push('<h2>按复查/回访节点 Top 15</h2>');
    parts.push(kbUL([...byStage.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([k, v]) => `- ${k}：${v} 项`)));
    parts.push('<h2>逾期最久 Top 20</h2>');
    parts.push(kbUL(overdueTop.length ? overdueTop.map((s) => `- ${s.customerName || '未知客户'}｜${s.productType || '其他'}·${s.stageLabel || s.type || '待回访'}｜应做日期 ${s.dueDate}｜已逾期 ${Math.abs(Number(s.daysDiff || 0))} 天｜上次配镜 ${s.lastDate || '—'}`) : ['暂无逾期待办']));
    parts.push('<h2>未来 7 天到期 Top 15</h2>');
    parts.push(kbUL(soonTop.length ? soonTop.map((s) => `- ${s.customerName || '未知客户'}｜${s.productType || '其他'}·${s.stageLabel || s.type || '待回访'}｜应做日期 ${s.dueDate}（还有 ${s.daysDiff} 天）｜上次配镜 ${s.lastDate || '—'}`) : ['暂无即将到期待办']));
    parts.push('<h2>回访记录类型 Top 15</h2>');
    parts.push(kbUL(Object.entries(fType).sort((a, b) => b[1] - a[1]).slice(0, 15).map(([k, v]) => `- ${k}：${v} 条`)));
    add('crm-followups', '回访', 'CRM回访与复查待办', parts.join('\n'));
  }

  /* 7. 客户档案与配镜明细（稳定分片，便于按客户姓名检索） */
  if (o.details) {
    const buckets = Array.from({ length: KB_DOC_BUCKETS }, () => []);
    for (const r of rows) {
      const h = crypto.createHash('md5').update(String(r.c.id || r.name || '')).digest('hex');
      const idx = parseInt(h.slice(0, 8), 16) % KB_DOC_BUCKETS;
      buckets[idx].push(r);
    }
    for (let i = 0; i < KB_DOC_BUCKETS; i++) {
      const list = buckets[i];
      if (!list.length) continue;
      list.sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh-CN') || String(a.c.id || '').localeCompare(String(b.c.id || '')));
      let orderCount = 0;
      for (const r of list) orderCount += r.ps.length;
      const parts = [];
      parts.push(`<p>本分片收录 ${list.length} 位客户、${orderCount} 条配镜记录（按客户编号稳定分片，共 ${KB_DOC_BUCKETS} 片）。用于按姓名、来源、状态等检索客户档案及历史配镜记录。</p>`);
      for (const r of list) {
        const c = r.c;
        const tag = `【${r.name}】`;
        parts.push(`<h3>${kbEsc(r.name)}</h3>`);
        const info = [
          `性别：${String(c.gender || '').trim() || '未填'}`,
          `年龄：${String(c.age == null ? '' : c.age).trim() || '未填'}`,
          `来源：${r.source}${String(c.sourceDetail || '').trim() ? '（' + String(c.sourceDetail).trim() + '）' : ''}`,
        ];
        if (String(c.school || '').trim()) info.push(`学校/单位：${String(c.school).trim()}`);
        if (String(c.createdAt || '').trim()) info.push(`建档日期：${String(c.createdAt).slice(0, 10)}`);
        if (o.includePhone && String(c.phone || '').trim()) info.push(`手机：${String(c.phone).trim()}`);
        // 每行都带客户姓名：文档较长被切成多个分块时，任一命中块都能明确对应到客户
        const lines = [
          `${tag}基本信息：${info.join('；')}`,
          `${tag}消费概览：配镜 ${r.orderCount} 次；累计金额 ${kbMoney(r.totalAmount)}；最近配镜 ${r.lastDate || '—'}；单均 ${kbMoney(r.orderCount ? r.totalAmount / r.orderCount : 0)}；客户状态 ${r.stage}；RFM ${r.segment}（R${r.rfmScore.R} F${r.rfmScore.F} M${r.rfmScore.M}）`,
        ];
        if (String(c.remark || '').trim()) lines.push(`${tag}备注：${kbTrunc(c.remark, 120)}`);
        if (String(c.referredBy || '').trim()) {
          const ref = cmap.get(c.referredBy);
          if (ref && String(ref.name || '').trim()) lines.push(`${tag}推荐人：${String(ref.name).trim()}`);
        }
        if (r.ps.length) {
          lines.push(`${tag}配镜记录（按日期升序）：`);
          for (const p of r.ps) {
            const bits = [String(p.date || '—')];
            if (String(p.category || '').trim()) bits.push(String(p.category).trim());
            if (String(p.productType || '').trim()) bits.push(String(p.productType).trim());
            bits.push('金额 ' + kbMoney(p.amount));
            if (String(p.frame || '').trim()) bits.push('镜架/品牌 ' + String(p.frame).trim());
            if (String(p.model || '').trim()) bits.push('型号 ' + String(p.model).trim());
            if (String(p.lens || '').trim()) bits.push('镜片 ' + String(p.lens).trim());
            if (String(p.company || '').trim()) bits.push('公司 ' + String(p.company).trim());
            if (String(p.doctor || '').trim()) bits.push('医生 ' + String(p.doctor).trim());
            if (String(p.sales || '').trim()) bits.push('销售 ' + String(p.sales).trim());
            if (String(p.maker || '').trim()) bits.push('制作 ' + String(p.maker).trim());
            if (String(p.sphR || '').trim() || String(p.sphL || '').trim()) bits.push(`屈光 R:${String(p.sphR || '—').trim()} L:${String(p.sphL || '—').trim()}`);
            if (String(p.remark || '').trim()) bits.push('备注 ' + kbTrunc(p.remark, 80));
            lines.push(`${tag}${bits.join('｜')}`);
          }
        } else {
          lines.push(`${tag}配镜记录：暂无`);
        }
        parts.push(kbUL(lines));
      }
      const no = String(i + 1).padStart(2, '0');
      add(`crm-details-${no}`, '明细', `CRM客户档案与配镜明细 · 分片 ${no}/${KB_DOC_BUCKETS}`, parts.join('\n'));
    }
  }
  return docs;
}
/* ---------------- 结构化数据表（CSV）生成 ---------------- */
function kbCsvCell(v) {
  const s = String(v == null ? '' : v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function kbCsvText(columns, rows) {
  const lines = [columns.join(',')];
  for (const row of rows) lines.push(columns.map((col) => kbCsvCell(row[col])).join(','));
  return lines.join('\r\n') + '\r\n';
}
function kbBuildDatasets(optInput) {
  const o = { ...KB_DEFAULT_OPTIONS, ...(optInput || {}) };
  if (!o.datasets) return [];
  const today = todayISO();
  const shop = (db.settings && db.settings.shopName) || '门店';
  const customers = Array.isArray(db.customers) ? db.customers : [];
  const prescriptions = Array.isArray(db.prescriptions) ? db.prescriptions : [];
  const byCust = groupPrescriptionsByCustomer();
  const cmap = buildCustMap();
  const th = lifecycleThresholds();
  const phoneOf = (c) => (o.includePhone ? String((c && c.phone) || '').trim() : '');
  const customerRows = customers.map((c) => {
    const ps = (byCust.get(c.id) || []).slice();
    const st = custStats(c.id, byCust);
    const score = rfmScores(ps, today);
    return {
      customer_id: c.id || '',
      name: String(c.name || '').trim(),
      gender: String(c.gender || '').trim(),
      age: String(c.age == null ? '' : c.age).trim(),
      phone: phoneOf(c),
      school: String(c.school || '').trim(),
      source: String(c.source || '').trim() || '未填写',
      source_detail: String(c.sourceDetail || '').trim(),
      remark: String(c.remark || '').trim(),
      created_at: String(c.createdAt || '').slice(0, 10),
      order_count: st.orderCount,
      total_amount: Number(Number(st.totalAmount || 0).toFixed(2)),
      last_visit_date: st.lastDate || '',
      avg_order_amount: st.orderCount ? Number((Number(st.totalAmount || 0) / st.orderCount).toFixed(2)) : 0,
      lifecycle_stage: computeStage(ps, today, th),
      rfm_segment: rfmSegment(score),
      rfm_r: score.R,
      rfm_f: score.F,
      rfm_m: score.M,
      referred_by: c.referredBy ? (cmap.get(c.referredBy) || {}).name || '' : '',
    };
  }).sort((a, b) => String(a.customer_id).localeCompare(String(b.customer_id)) || String(a.name).localeCompare(String(b.name), 'zh-CN'));
  const prescriptionRows = prescriptions.map((p) => {
    const c = cmap.get(p.customerId) || {};
    return {
      record_id: p.id || '',
      customer_id: p.customerId || '',
      customer_name: String(c.name || '').trim(),
      date: String(p.date || '').slice(0, 10),
      amount: Number(p.amount || 0),
      category: String(p.category || '').trim(),
      product_type: inferProductType(p),
      frame_brand: String(p.frame || '').trim(),
      model: String(p.model || '').trim(),
      lens: String(p.lens || '').trim(),
      supplier: String(p.company || '').trim(),
      doctor: String(p.doctor || '').trim(),
      sales: String(p.sales || '').trim(),
      maker: String(p.maker || '').trim(),
      sph_r: String(p.sphR == null ? '' : p.sphR).trim(),
      sph_l: String(p.sphL == null ? '' : p.sphL).trim(),
      pd: String(p.pd == null ? '' : p.pd).trim(),
      rpd: String(p.rpd == null ? '' : p.rpd).trim(),
      lpd: String(p.lpd == null ? '' : p.lpd).trim(),
      ph_r: String(p.phR == null ? '' : p.phR).trim(),
      ph_l: String(p.phL == null ? '' : p.phL).trim(),
      discard_cycle: String(p.discardCycle || '').trim(),
      remark: String(p.remark || '').trim(),
      customer_gender: String(c.gender || '').trim(),
      customer_age: String(c.age == null ? '' : c.age).trim(),
      customer_source: String(c.source || '').trim(),
      customer_school: String(c.school || '').trim(),
      customer_phone: phoneOf(c),
    };
  }).sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.record_id).localeCompare(String(b.record_id)));
  const customerColumns = ['customer_id', 'name', 'gender', 'age', 'phone', 'school', 'source', 'source_detail', 'remark', 'created_at', 'order_count', 'total_amount', 'last_visit_date', 'avg_order_amount', 'lifecycle_stage', 'rfm_segment', 'rfm_r', 'rfm_f', 'rfm_m', 'referred_by'];
  const prescriptionColumns = ['record_id', 'customer_id', 'customer_name', 'date', 'amount', 'category', 'product_type', 'frame_brand', 'model', 'lens', 'supplier', 'doctor', 'sales', 'maker', 'sph_r', 'sph_l', 'pd', 'rpd', 'lpd', 'ph_r', 'ph_l', 'discard_cycle', 'remark', 'customer_gender', 'customer_age', 'customer_source', 'customer_school', 'customer_phone'];
  const customerCsv = kbCsvText(customerColumns, customerRows);
  const prescriptionCsv = kbCsvText(prescriptionColumns, prescriptionRows);
  return [
    {
      key: 'crm-dataset-customers', group: '数据表', title: 'CRM客户主数据表（CSV）',
      file: 'crm-customers.csv', body: customerCsv, rows: customerRows.length,
      columns: customerColumns, hash: kbHash(customerCsv), chars: customerCsv.length,
    },
    {
      key: 'crm-dataset-prescriptions', group: '数据表', title: 'CRM配镜明细表（CSV）',
      file: 'crm-prescriptions.csv', body: prescriptionCsv, rows: prescriptionRows.length,
      columns: prescriptionColumns, hash: kbHash(prescriptionCsv), chars: prescriptionCsv.length,
    },
  ];
}
function kbStampDocVersions(docs, s) {
  const nowMs = Date.now();
  const next = {};
  let changed = false;
  for (const d of docs) {
    const prev = s.docVersions[d.key];
    let updatedAt;
    if (prev && prev.hash === d.hash && typeof prev.updatedAt === 'string' && prev.updatedAt) {
      updatedAt = prev.updatedAt;
    } else {
      let ts = nowMs;
      if (prev && prev.updatedAt) {
        const prevSec = Math.floor(Date.parse(prev.updatedAt) / 1000);
        if (Number.isFinite(prevSec) && prevSec >= Math.floor(ts / 1000)) ts = (prevSec + 1) * 1000;
      }
      updatedAt = new Date(ts).toISOString();
      changed = true;
    }
    next[d.key] = { hash: d.hash, updatedAt };
  }
  if (Object.keys(s.docVersions).length !== Object.keys(next).length) changed = true;
  s.docVersions = next;
  return changed;
}
function kbRenderFeedContentHtml(doc) {
  return `<h1>${kbEsc(doc.title)}</h1>${doc.body}`;
}
function kbHeaderToken(req) {
  const h = String(req.headers.authorization || '').trim();
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return m ? m[1].trim() : '';
}
function kbFeedError(res, status, message) {
  res.status(status);
  res.set('Content-Type', 'text/plain; charset=utf-8');
  res.set('Cache-Control', 'no-store');
  res.set('X-Robots-Tag', 'noindex, nofollow');
  res.send(message);
}
function kbConfigPayload(req) {
  const s = kbState();
  const docs = kbBuildDocs(s.options);
  const datasets = kbBuildDatasets(s.options);
  const allDocs = docs.concat(datasets);
  const base = kbBaseUrl(req);
  const canSeeFullToken = !!(req.crmContext && req.crmContext.crmRole === 'owner');
  const groups = {};
  for (const d of allDocs) {
    const g = groups[d.group] || (groups[d.group] = { docCount: 0, chars: 0 });
    g.docCount += 1;
    g.chars += d.chars;
  }
  return {
    enabled: !!(s.token && s.enabled),
    hasToken: !!s.token,
    tokenMasked: s.token ? `${s.token.slice(0, 4)}…${s.token.slice(-4)}` : '',
    feedUrl: s.token && s.enabled ? `${base}/api/kb/feed` : '',
    authHeaderName: s.token ? 'Authorization' : '',
    authHeaderValue: canSeeFullToken && s.token ? `Bearer ${s.token}` : '',
    baseUrl: base,
    options: { ...s.options },
    groups,
    docCount: allDocs.length,
    totalChars: allDocs.reduce((n, d) => n + d.chars, 0),
    docs: allDocs.map((d) => ({ key: d.key, group: d.group, title: d.title, chars: d.chars, rows: d.rows || null })),
    lastFeedAt: s.lastFeedAt || '',
    feedCount: s.feedCount || 0,
    createdAt: s.createdAt || '',
    updatedAt: s.updatedAt || '',
    rotatedAt: s.rotatedAt || '',
    versionCount: Object.keys(s.docVersions || {}).length,
    recommended: {
      knowledgeBaseName: '配镜CRM经营数据',
      schedule: '0 0 */6 * * *',
      scheduleLabel: '每 6 小时',
      scheduleOptions: ['每 30 分钟', '每 1 小时', '每 6 小时', '每 12 小时', '每天 02:00'],
      syncMode: 'incremental',
      syncModeLabel: '增量同步',
      conflictStrategy: 'overwrite',
      conflictLabel: '覆盖更新',
      syncDeletions: false,
      versionRequirement: '方圆知识库 0.9.4 及以上（结构化 CSV 数据表需支持同源文件订阅的最新运行时）',
    },
    questions: KB_QUESTIONS,
  };
}

/* 知识库同步管理接口（需 CRM 登录） */
app.get('/api/kb/sync/config', (req, res) => res.json(kbConfigPayload(req)));
app.post('/api/kb/sync/config', requireCrmPermission('kb.manage'), (req, res) => {
  try {
    const b = req.body || {};
    const src = (b.options && typeof b.options === 'object') ? b.options : b;
    const s = kbState();
    const next = { ...s.options };
    for (const k of Object.keys(KB_DEFAULT_OPTIONS)) {
      if (src[k] !== undefined) {
        if (typeof src[k] !== 'boolean') return res.status(400).json({ error: `同步选项 ${k} 必须是布尔值` });
        next[k] = src[k];
      }
    }
    if (!next.overview && !next.trends && !next.products && !next.customers && !next.staff && !next.followups && !next.details && !next.datasets) {
      return res.status(400).json({ error: '至少保留一项同步内容' });
    }
    if (JSON.stringify(next) !== JSON.stringify(s.options)) {
      s.options = next;
      s.updatedAt = new Date().toISOString();
      saveDB();
    }
    res.json(kbConfigPayload(req));
  } catch (e) {
    console.error('[kb-sync] save config failed', e);
    res.status(500).json({ error: '保存知识库同步设置失败：' + e.message });
  }
});
app.post('/api/kb/sync/authorize', requireCrmPermission('kb.manage'), (req, res) => {
  try {
    const b = req.body || {};
    const s = kbState();
    const rotate = b.rotate === true;
    const now = new Date().toISOString();
    if (!s.token) {
      s.token = crypto.randomBytes(24).toString('base64url');
      s.docVersions = {};
      s.rotatedAt = now;
    } else if (rotate) {
      s.token = crypto.randomBytes(24).toString('base64url');
      s.rotatedAt = now;
    }
    s.enabled = true;
    if (!s.createdAt) s.createdAt = now;
    s.updatedAt = now;
    saveDB();
    res.json(kbConfigPayload(req));
  } catch (e) {
    console.error('[kb-sync] authorize failed', e);
    res.status(500).json({ error: '生成知识库授权地址失败：' + e.message });
  }
});
app.post('/api/kb/sync/disable', requireCrmPermission('kb.manage'), (req, res) => {
  try {
    const s = kbState();
    s.enabled = false;
    s.updatedAt = new Date().toISOString();
    saveDB();
    res.json(kbConfigPayload(req));
  } catch (e) {
    res.status(500).json({ error: '暂停知识库授权失败：' + e.message });
  }
});
/* 只读订阅源（无需 CRM 会话，由 Authorization: Bearer 令牌鉴权；仅返回知识库同步文档）
   订阅地址固定为 /api/kb/feed，令牌放在请求头中：轮换令牌时知识库只需更新请求头，
   订阅地址不变，WeKnora 的 external_id 保持稳定，文档可原地更新。 */
app.get('/api/kb/feed', (req, res) => {
  // 令牌 → 唯一租户（遍历全部已登记租户做常量时间比较；停用/未知一律不命中，不泄露令牌是否存在）
  const presented = kbHeaderToken(req);
  const tenantId = tenantStore.findTenantByKbToken(presented, kbTokenMatch);
  if (!tenantId) {
    if (DEPLOY_MODE === 'standalone') {
      const s = kbState();
      if (!s.enabled || !s.token) return kbFeedError(res, 403, 'knowledge sync is disabled');
    }
    res.set('WWW-Authenticate', 'Bearer realm="crm-knowledge"');
    return kbFeedError(res, 401, 'unauthorized');
  }
  tenantStore.runWithTenant(tenantId, () => {
    try {
      const s = kbState();
      if (!s.enabled || !s.token || !kbTokenMatch(presented, s.token)) {
        res.set('WWW-Authenticate', 'Bearer realm="crm-knowledge"');
        return kbFeedError(res, 401, 'unauthorized');
      }
      const docs = kbBuildDocs(s.options);
      const datasets = kbBuildDatasets(s.options);
      const allDocs = docs.concat(datasets);
      kbStampDocVersions(allDocs, s);
      s.lastFeedAt = new Date().toISOString();
      s.feedCount = (s.feedCount || 0) + 1;
      saveDB();
      const base = kbBaseUrl(req);
      const shop = (db.settings && db.settings.shopName) || '门店';
      const mdItems = docs.map((d) => {
        const v = s.docVersions[d.key] || { updatedAt: new Date().toISOString() };
        const html = kbRenderFeedContentHtml(d).replace(/]]>/g, ']]]]><![CDATA[>');
        return [
          '<item>',
          `<title>${kbEsc(d.title)}</title>`,
          `<guid isPermaLink="false">${kbEsc('crm:' + d.key.replace(/^crm-/, ''))}</guid>`,
          `<pubDate>${new Date(v.updatedAt).toUTCString()}</pubDate>`,
          `<description>${kbEsc('配镜 CRM 同步文档：' + d.title)}</description>`,
          `<content:encoded><![CDATA[${html}]]></content:encoded>`,
          '</item>',
        ].join('');
      });
      const datasetItems = datasets.map((d) => {
        const v = s.docVersions[d.key] || { updatedAt: new Date().toISOString() };
        const link = `${base}/api/kb/dataset/${encodeURIComponent(d.file)}`;
        return [
          '<item>',
          `<title>${kbEsc(d.title)}</title>`,
          `<guid isPermaLink="false">${kbEsc('crm:' + d.key.replace(/^crm-/, ''))}</guid>`,
          `<link>${kbEsc(link)}</link>`,
          `<pubDate>${new Date(v.updatedAt).toUTCString()}</pubDate>`,
          `<description>${kbEsc('配镜 CRM 结构化数据表（CSV，' + d.rows + ' 行）：' + d.title)}</description>`,
          '</item>',
        ].join('');
      });
      const items = mdItems.concat(datasetItems).join('\n');
      const lastMs = allDocs.reduce((max, d) => {
        const t = Date.parse((s.docVersions[d.key] || {}).updatedAt || '');
        return Number.isFinite(t) && t > max ? t : max;
      }, 0);
      const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel>
<title>${kbEsc(shop + ' · CRM数据同步')}</title>
<link>${kbEsc(base)}</link>
<description>${kbEsc('配镜 CRM 只读数据源：用于方圆知识库分析门店经营与客户数据')}</description>
<language>zh-CN</language>
<lastBuildDate>${new Date(lastMs || Date.now()).toUTCString()}</lastBuildDate>
${items}
</channel></rss>`;
      res.set('Content-Type', 'application/rss+xml; charset=utf-8');
      res.set('Cache-Control', 'no-store');
      res.set('X-Robots-Tag', 'noindex, nofollow');
      res.set('Referrer-Policy', 'no-referrer');
      res.send(xml);
    } catch (e) {
      console.error('[kb-sync] feed failed', e);
      kbFeedError(res, 500, 'feed generation failed');
    }
  });
});

/* 结构化数据表下载（知识库 RSS 连接器按订阅源里 <link> 指向的 .csv 同源抓取）。
   鉴权与 /api/kb/feed 完全一致：Authorization: Bearer <只读令牌>，按令牌解析租户。 */
app.get('/api/kb/dataset/:file', (req, res) => {
  const presented = kbHeaderToken(req);
  const tenantId = tenantStore.findTenantByKbToken(presented, kbTokenMatch);
  if (!tenantId) {
    if (DEPLOY_MODE === 'standalone') {
      const s = kbState();
      if (!s.enabled || !s.token) return kbFeedError(res, 403, 'knowledge sync is disabled');
    }
    res.set('WWW-Authenticate', 'Bearer realm="crm-knowledge"');
    return kbFeedError(res, 401, 'unauthorized');
  }
  tenantStore.runWithTenant(tenantId, () => {
    try {
      const s = kbState();
      if (!s.enabled || !s.token || !kbTokenMatch(presented, s.token)) {
        res.set('WWW-Authenticate', 'Bearer realm="crm-knowledge"');
        return kbFeedError(res, 401, 'unauthorized');
      }
      const file = String(req.params.file || '').trim().toLowerCase();
      const datasetKey = KB_DATASET_FILES[file];
      if (!datasetKey) return kbFeedError(res, 404, 'dataset not found');
      if (!s.options.datasets) return kbFeedError(res, 403, 'dataset sync is disabled');
      const ds = kbBuildDatasets(s.options).find((d) => d.key === datasetKey);
      if (!ds) return kbFeedError(res, 404, 'dataset not found');
      res.set('Content-Type', 'text/csv; charset=utf-8');
      res.set('Content-Disposition', `inline; filename="${ds.file}"`);
      res.set('Cache-Control', 'no-store');
      res.set('X-Robots-Tag', 'noindex, nofollow');
      res.set('Referrer-Policy', 'no-referrer');
      res.send(ds.body);
    } catch (e) {
      console.error('[kb-sync] dataset failed', e);
      kbFeedError(res, 500, 'dataset generation failed');
    }
  });
});

/* ---------------- 回访提醒 ---------------- */
function addDays(iso, n) { const d = new Date(iso + 'T00:00:00'); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function diffDays(a, b) { return Math.round((new Date(b + 'T00:00:00') - new Date(a + 'T00:00:00')) / 86400000); }
/* ---- 产品类型推断（驱动差异化临床随访） ---- */
const PRODUCT_TYPES = ['OK镜', '离焦防控镜', '普通框架', '隐形眼镜', '视训', '换框换片', '其他'];
const DEFAULT_PRODUCT_KEYWORDS = {
  'OK镜': ['OK', 'ok', '角膜塑形', '塑型', '塑形镜', '角塑'],
  '离焦防控镜': ['离焦', '防控', '星趣控', '新乐学', '柯学优', '乐学', '环焦', '控优点', '学轻松', '不等像'],
  '隐形眼镜': ['隐形', '月抛', '季抛', '年抛', '半年抛', '角膜接触'],
  '视训': ['视训', '训练', '反转拍', '弱视', '视功能'],
};
function productTypeKeywords() { return db.settings.productTypeKeywords || DEFAULT_PRODUCT_KEYWORDS; }
function inferProductType(p) {
  if (p.productType) return p.productType;
  if (p.category === '换框' || p.category === '换片') return '换框换片';
  const text = [p.category, p.lens, p.frame, p.model].join(' ');
  const kw = productTypeKeywords();
  for (const t of ['OK镜', '离焦防控镜', '隐形眼镜', '视训']) {
    if ((kw[t] || []).some((k) => text.includes(k))) return t;
  }
  if (p.category === '隐形眼镜') return '隐形眼镜';
  return '普通框架';
}

/* ---- 分品类临床随访模板（对齐专家共识 + 院方病种节点时间轴） ---- */
const DEFAULT_FOLLOWUP_TEMPLATES = [
  { productType: 'OK镜', repeatDays: 90, repeatLabel: '定期复查', stages: [
    { label: '第1天复查', days: 1, script: '您好，我是{shopName}。孩子昨晚首次戴OK镜，今天务必到店复查——检查角膜健康、镜片配适和裸眼视力。首夜需睡足8小时，晨起2小时内戴镜状态下复诊；如强烈异物感或疼痛，先摘镜及时就诊。' },
    { label: '第1周复查', days: 7, script: '您好，我是{shopName}。OK镜配戴满一周，请到店复查角膜与配适情况，确认塑形效果与眼部健康。' },
    { label: '第2周复查', days: 14, script: '您好，我是{shopName}。OK镜配戴两周，建议复查视力与角膜，评估塑形稳定情况。' },
    { label: '第1月复查', days: 30, script: '您好，我是{shopName}。OK镜配戴满月，请到店复查裸眼视力、角膜地形图与眼轴，评估防控效果。' },
    { label: '第3月复查', days: 90, script: '您好，我是{shopName}。OK镜配戴满3个月，请复查视力、角膜与眼轴。之后建议每2~3个月定期复查，守护角膜安全与防控效果。' },
  ]},
  { productType: '离焦防控镜', repeatDays: 90, repeatLabel: '眼轴复查', stages: [
    { label: '第1月复查', days: 30, script: '您好，我是{shopName}。孩子戴离焦防控镜满1个月，建议到店复查视力与配戴适应情况，确认防控镜片佩戴正确。' },
    { label: '第3月眼轴复查', days: 90, script: '您好，我是{shopName}。防控满3个月，建议复查眼轴与屈光度，评估近视控制效果（6~10岁眼轴安全增长每年应小于0.20mm）。' },
    { label: '第6月眼轴复查', days: 180, script: '您好，我是{shopName}。防控满半年，请复查眼轴、屈光度与视力，对比既往数据评估控制效果，必要时调整防控方案。' },
  ]},
  { productType: '普通框架', repeatDays: 0, repeatLabel: '', stages: [
    { label: '佩戴适应回访', days: 7, script: '您好，我是{shopName}。您上周配的眼镜戴着还舒服吗？有没有压鼻、下滑或看东西疲劳？有空可以来店里免费调整、清洗。' },
    { label: '年度复查', days: 365, script: '您好，我是{shopName}。您的眼镜已配戴一年，建议复查视力，看看度数有无变化，镜片是否还合适。' },
  ]},
  { productType: '隐形眼镜', repeatDays: 90, repeatLabel: '角膜健康检查', stages: [
    { label: '复购提醒', days: 90, script: '您好，我是{shopName}。您的隐形眼镜差不多用完了吧？需要帮您留一盒吗？也可顺便检查角膜健康。' },
  ]},
  { productType: '视训', repeatDays: 0, repeatLabel: '', stages: [
    { label: '疗程第1周', days: 7, script: '您好，我是{shopName}。视功能训练第一周，孩子坚持得怎么样？有无不适？欢迎反馈，我们调整训练方案。' },
    { label: '疗程第2周', days: 14, script: '您好，我是{shopName}。训练两周，建议到店评估训练效果，调整方案。' },
    { label: '疗程第1月', days: 30, script: '您好，我是{shopName}。训练满月，请到店复查视功能进展。' },
  ]},
  { productType: '换框换片', repeatDays: 0, repeatLabel: '', stages: [
    { label: '佩戴适应回访', days: 7, script: '您好，我是{shopName}。换框/换片后戴着还合适吗？有无松动、压鼻或视物不适？欢迎到店免费调整。' },
  ]},
  { productType: '其他', repeatDays: 0, repeatLabel: '', stages: [
    { label: '使用回访', days: 7, script: '您好，我是{shopName}。感谢惠顾，使用上有任何问题欢迎随时联系我们。' },
  ]},
];
let _tplCache = null, _tplKey = '';
function followupTemplates() {
  const key = String(tenantStore.currentTenantId() || '') + '|' + JSON.stringify(db.settings.followupTemplates || null);
  if (_tplCache && _tplKey === key) return _tplCache;
  const cfg = db.settings.followupTemplates || [];
  const result = DEFAULT_FOLLOWUP_TEMPLATES.map((def) => {
    const c = cfg.find((x) => x && x.productType === def.productType);
    if (!c) return def;
    const stages = def.stages.map((s, i) => {
      const cs = (c.stages || [])[i];
      return { label: cs && cs.label ? cs.label : s.label, days: cs && Number(cs.days) > 0 ? Math.floor(Number(cs.days)) : s.days, script: cs && cs.script ? cs.script : s.script };
    });
    return { productType: def.productType, stages, repeatDays: c.repeatDays != null ? Number(c.repeatDays) : def.repeatDays, repeatLabel: c.repeatLabel != null ? c.repeatLabel : def.repeatLabel };
  });
  _tplCache = result; _tplKey = key;
  return result;
}
function templateFor(pt) { const ts = followupTemplates(); return ts.find((t) => t.productType === pt) || ts.find((t) => t.productType === '其他'); }
const DISCARD_DAYS = { '月抛': 30, '季抛': 90, '半年抛': 180, '年抛': 365 };
function shopScript(s) { return String(s || '').replace(/\{shopName\}/g, db.settings.shopName || '明视眼镜'); }
/* 展开某单的到期随访时点（固定时点全部到期项 + 最近一次周期复查） */
function expandDueStages(p, today, horizon) {
  const pt = inferProductType(p);
  const tpl = templateFor(pt);
  const stages = tpl.stages.map((s, i) => ({ ...s, index: i }));
  if (pt === '隐形眼镜' && stages.length) stages[0] = { ...stages[0], days: DISCARD_DAYS[p.discardCycle] || 90 };
  const out = [];
  for (const s of stages) {
    const due = addDays(p.date, s.days);
    if (due <= horizon) out.push({ index: s.index, label: s.label, due, script: s.script, productType: pt });
  }
  const R = Number(tpl.repeatDays) || 0;
  if (R > 0 && stages.length) {
    const lastDays = Math.max(...stages.map((s) => s.days));
    const k = Math.floor((diffDays(p.date, horizon) - lastDays) / R);
    if (k >= 1) {
      const due = addDays(p.date, lastDays + k * R);
      out.push({ index: stages.length + k, label: (tpl.repeatLabel || '定期复查') + '·第' + k + '次', due, script: '您好，我是{shopName}。按复查周期，建议您到店复查，评估眼部健康与防控效果。', productType: pt });
    }
  }
  return out;
}
let _suggCache = null, _suggKey = '';
function followupSuggestions() {
  const today = todayISO();
  const ck = cacheKeySuffix(today);
  if (_suggCache && _suggKey === ck) return _suggCache;
  const horizon = addDays(today, 7);
  const handled = new Set(db.followUps.filter((f) => f.status !== 'pending' && f.stageIndex != null).map((f) => f.customerId + '|' + (f.productType || '') + '|' + f.basedOn + '|' + f.stageIndex));
  const byCust = groupPrescriptionsByCustomer();
  for (const arr of byCust.values()) arr.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  const out = [];
  for (const c of db.customers) {
    const ps = byCust.get(c.id) || [];
    if (!ps.length) continue;
    const latestByType = new Map();
    for (const p of ps) { const pt = inferProductType(p); if (!latestByType.has(pt)) latestByType.set(pt, p); }
    for (const [pt, p] of latestByType) {
      // 每客户每产品类型只保留「最近一个到期时点」= 当前该做的复查，避免历史单全部时点淹没清单
      let pick = null;
      for (const s of expandDueStages(p, today, horizon)) {
        const key = c.id + '|' + pt + '|' + p.id + '|' + s.index;
        if (handled.has(key)) continue;
        if (!pick || s.due > pick.s.due) pick = { key, s };
      }
      if (!pick) continue;
      const s = pick.s;
      out.push({
        key: pick.key, customerId: c.id, customerName: c.name, phone: c.phone, age: c.age, school: c.school,
        productType: pt, type: pt + '·' + s.label, stageIndex: s.index, stageLabel: s.label,
        basedOn: p.id, lastDate: p.date, lastCategory: p.category, lastAmount: p.amount,
        dueDate: s.due, overdue: s.due < today, daysDiff: diffDays(today, s.due), script: shopScript(s.script),
      });
    }
  }
  out.sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  _suggCache = out; _suggKey = ck;
  return out;
}

/* ---- 客户生命周期阶段（派生） ---- */
function lifecycleThresholds() { return db.settings.lifecycleThresholds || { newDays: 90, lostDays: 365, loyalOrders: 4, loyalDays: 180, graceDays: 7 }; }
function expectedCycle(pt) { const tpl = templateFor(pt); if (Number(tpl.repeatDays) > 0) return Number(tpl.repeatDays); return Math.max(...tpl.stages.map((s) => s.days), 365); }
function computeStage(ps, today, th) {
  if (!ps.length) return '潜在';
  let latest = '', latestP = null;
  for (const p of ps) { if ((p.date || '') > latest) { latest = p.date || ''; latestP = p; } }
  const since = diffDays(latest, today);
  if (since > th.lostDays) return '流失';
  if (ps.length >= th.loyalOrders && since <= th.loyalDays) return '忠诚';
  if (since > expectedCycle(inferProductType(latestP))) return '沉睡';
  if (ps.length === 1 && since <= th.newDays) return '新客';
  return '活跃';
}
function lifecycleMap() {
  const byCust = groupPrescriptionsByCustomer();
  const today = todayISO(); const th = lifecycleThresholds();
  const m = new Map();
  for (const c of db.customers) m.set(c.id, computeStage(byCust.get(c.id) || [], today, th));
  return m;
}
/* 节点复查完成率（防控/OK镜，院方核心指标） */
function reviewCompliance() {
  const today = todayISO(); const grace = lifecycleThresholds().graceDays || 7;
  const byCust = groupPrescriptionsByCustomer();
  for (const arr of byCust.values()) arr.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  const doneByKey = new Map();
  for (const f of db.followUps) {
    if (f.status === 'done' && f.stageIndex != null) {
      const k = f.customerId + '|' + (f.productType || '') + '|' + f.basedOn + '|' + f.stageIndex;
      const d = (f.doneAt || f.createdAt || '').slice(0, 10);
      if (!doneByKey.has(k) || d < doneByKey.get(k)) doneByKey.set(k, d);
    }
  }
  let due = 0, onTime = 0;
  for (const c of db.customers) {
    const ps = byCust.get(c.id) || [];
    const latestByType = new Map();
    for (const p of ps) { const pt = inferProductType(p); if (!latestByType.has(pt)) latestByType.set(pt, p); }
    for (const [pt, p] of latestByType) {
      if (pt !== 'OK镜' && pt !== '离焦防控镜') continue;
      for (const s of expandDueStages(p, today, today)) {
        due++;
        const doneDate = doneByKey.get(c.id + '|' + pt + '|' + p.id + '|' + s.index);
        if (doneDate && doneDate <= addDays(s.due, grace)) onTime++;
      }
    }
  }
  return { due, onTime, rate: due ? onTime / due : 0 };
}
app.get('/api/followups/suggestions', (req, res) => {
  const all = followupSuggestions();
  // 无分页/筛选参数 → 返回数组（向后兼容）；否则服务端分页，只回传当页，避免大响应
  if (!req.query.page && !req.query.pageSize && !req.query.productType) return res.json(all);
  const pt = req.query.productType || '';
  const filtered = pt ? all.filter((s) => s.productType === pt) : all;
  const dueCount = filtered.filter((s) => s.overdue || s.daysDiff <= 0).length;
  const products = [...new Set(all.map((s) => s.productType))];
  const pageSize = Math.min(Math.max(parseInt(req.query.pageSize, 10) || 30, 1), 100);
  const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  res.json({ items: filtered.slice((page - 1) * pageSize, page * pageSize), total: filtered.length, dueCount, soonCount: filtered.length - dueCount, products, page, pageSize });
});
app.get('/api/followups', (req, res) => res.json(db.followUps.slice().sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '')).map((f) => ({ ...f, customerName: (customerById(f.customerId) || {}).name || f.customerId }))));
app.post('/api/followups', (req, res) => {
  const b = req.body || {};
  if (!b.customerId || !b.type) return res.status(400).json({ error: '缺少客户或类型' });
  const f = { id: uid('f_'), customerId: b.customerId, type: b.type, basedOn: b.basedOn || '', status: b.status || 'done', note: b.note || '', channel: b.channel || '', productType: b.productType || '', stageIndex: b.stageIndex != null ? Number(b.stageIndex) : null, stageLabel: b.stageLabel || '', createdAt: new Date().toISOString(), doneAt: new Date().toISOString() };
  db.followUps.push(f); saveDB(); res.json(f);
});
let _lcCache = null, _lcKey = '';
app.get('/api/lifecycle-stats', (req, res) => {
  const ck = cacheKeySuffix(todayISO());
  if (_lcCache && _lcKey === ck) return res.json(_lcCache);
  const stages = lifecycleMap();
  const dist = {};
  for (const s of stages.values()) dist[s] = (dist[s] || 0) + 1;
  const total = db.customers.length;
  const withOrders = [...stages.values()].filter((s) => s !== '潜在').length;
  const sleeping = (dist['沉睡'] || 0) + (dist['流失'] || 0);
  const byCust = groupPrescriptionsByCustomer();
  let repeat = 0;
  for (const arr of byCust.values()) if (arr.length >= 2) repeat++;
  const rc = reviewCompliance();
  const result = { total, stageDist: dist, sleepingRatio: total ? sleeping / total : 0, repurchaseRate: withOrders ? repeat / withOrders : 0, reviewDue: rc.due, reviewOnTime: rc.onTime, reviewRate: rc.rate };
  _lcCache = result; _lcKey = ck;
  res.json(result);
});

/* ---------------- P1-M5: 屈光发育档案 ---------------- */
function refractiveOf(customerId) {
  return db.refractiveRecords.filter((r) => r.customerId === customerId).sort((a, b) => (a.date || '').localeCompare(b.date || ''));
}
function refractiveAnalysis(customerId) {
  const c = customerById(customerId);
  const recs = refractiveOf(customerId);
  const alerts = [];
  const age = Number(c && c.age) || 0;
  const withAL = recs.filter((r) => Number(r.alR) > 0 || Number(r.alL) > 0);
  let alGrowth = null;
  if (withAL.length >= 2) {
    const first = withAL[0], last = withAL[withAL.length - 1];
    const days = diffDays(first.date, last.date);
    if (days > 0) {
      const alFirst = Number(first.alR) || Number(first.alL) || 0;
      const alLast = Number(last.alR) || Number(last.alL) || 0;
      alGrowth = Math.round(((alLast - alFirst) / (days / 365)) * 1000) / 1000;
      if (age >= 6 && age <= 10 && alGrowth > 0.20) alerts.push({ level: 'warn', text: `眼轴年增长 ${alGrowth}mm，超过 6~10 岁安全值 0.20mm/年，建议加强防控并缩短复查间隔` });
    }
  }
  const latest = recs[recs.length - 1] || null;
  let alcr = null;
  if (latest && Number(latest.alR) > 0 && Number(latest.crR) > 0) {
    alcr = Math.round((Number(latest.alR) / Number(latest.crR)) * 100) / 100;
    if (alcr > 2.90) alerts.push({ level: 'warn', text: `轴率比 AL/CR=${alcr} > 2.90，建议睫状肌麻痹（散瞳）验光明确屈光度` });
  }
  return { records: recs, latest, alGrowth, alcr, alerts, count: recs.length };
}
app.get('/api/refractive/:customerId', (req, res) => res.json(refractiveAnalysis(req.params.customerId)));
app.post('/api/refractive', (req, res) => {
  const b = req.body || {};
  if (!b.customerId) return res.status(400).json({ error: '缺少客户' });
  if (!customerById(b.customerId)) return res.status(404).json({ error: '客户不存在' });
  const r = { id: uid('r_'), customerId: b.customerId, date: b.date || todayISO(), alR: b.alR || '', alL: b.alL || '', crR: b.crR || '', crL: b.crL || '', sphR: b.sphR || '', sphL: b.sphL || '', vaR: b.vaR || '', vaL: b.vaL || '', reserve: b.reserve || '', remark: b.remark || '', createdAt: new Date().toISOString() };
  db.refractiveRecords.push(r); saveDB(); res.json(r);
});
app.put('/api/refractive/:id', (req, res) => {
  const r = db.refractiveRecords.find((x) => x.id === req.params.id);
  if (!r) return res.status(404).json({ error: '记录不存在' });
  const b = req.body || {};
  ['date', 'alR', 'alL', 'crR', 'crL', 'sphR', 'sphL', 'vaR', 'vaL', 'reserve', 'remark'].forEach((k) => { if (b[k] !== undefined) r[k] = b[k]; });
  saveDB(); res.json(r);
});
app.delete('/api/refractive/:id', (req, res) => {
  const i = db.refractiveRecords.findIndex((x) => x.id === req.params.id);
  if (i < 0) return res.status(404).json({ error: '记录不存在' });
  db.refractiveRecords.splice(i, 1); saveDB(); res.json({ ok: true });
});

/* ---------------- P1-M6: RFM 分层 + 沉睡唤醒 ---------------- */
function rfmScores(ps, today) {
  let lastDate = '', total = 0;
  for (const p of ps) { total += Number(p.amount || 0); if ((p.date || '') > lastDate) lastDate = p.date || ''; }
  const F = ps.length;
  const since = lastDate ? diffDays(lastDate, today) : null;
  const R = since == null ? 1 : since <= 90 ? 5 : since <= 180 ? 4 : since <= 365 ? 3 : since <= 730 ? 2 : 1;
  const Fs = F >= 4 ? 5 : F === 3 ? 4 : F === 2 ? 3 : F === 1 ? 2 : 1;
  const M = total >= 5000 ? 5 : total >= 3000 ? 4 : total >= 1500 ? 3 : total >= 500 ? 2 : 1;
  return { R, F: Fs, M, since, total, orderCount: F, lastDate };
}
function rfmSegment(s) {
  if (!s.orderCount) return '潜在';
  const highR = s.R >= 4, highF = s.F >= 3, highM = s.M >= 3;
  if (highR && highF && highM) return '重要价值';
  if (highR && !highF && highM) return '重要发展';
  if (!highR && highF && highM) return '重要保持';
  if (!highR && !highF && highM) return '重要挽留';
  if (highR && highF && !highM) return '一般价值';
  if (s.R <= 2 && s.F <= 2 && !highM) return '流失预警';
  return '一般';
}
app.get('/api/rfm-stats', (req, res) => {
  const ck = cacheKeySuffix(todayISO());
  if (_rfmCache && _rfmKey === ck) return res.json(_rfmCache);
  const byCust = groupPrescriptionsByCustomer();
  const today = todayISO();
  const segDist = {}; const winback = [];
  for (const c of db.customers) {
    const s = rfmScores(byCust.get(c.id) || [], today);
    const seg = rfmSegment(s);
    segDist[seg] = (segDist[seg] || 0) + 1;
    if (seg === '重要挽留' || seg === '重要保持') winback.push({ customerId: c.id, name: c.name, phone: c.phone, segment: seg, total: s.total, orderCount: s.orderCount, since: s.since, lastDate: s.lastDate });
  }
  winback.sort((a, b) => b.total - a.total);
  const result = { segDist, winback: winback.slice(0, 200), winbackTotal: winback.length };
  _rfmCache = result; _rfmKey = ck;
  res.json(result);
});
let _rfmCache = null, _rfmKey = '';

/* ---------------- P1-M4: 家庭账户（基础层：分组/绑定/隐私化概览；共享积分池待财务口径确认） ---------------- */
app.get('/api/families', (req, res) => {
  const list = db.families.map((f) => ({ ...f, memberCount: db.customers.filter((c) => c.familyId === f.id).length }));
  res.json(list.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '')));
});
app.post('/api/families', (req, res) => {
  const b = req.body || {};
  if (!b.name || !String(b.name).trim()) return res.status(400).json({ error: '家庭名称必填' });
  const f = { id: uid('fam_'), name: String(b.name).trim(), remark: b.remark || '', createdAt: new Date().toISOString() };
  db.families.push(f); saveDB(); res.json(f);
});
app.get('/api/families/:id', (req, res) => {
  const f = db.families.find((x) => x.id === req.params.id);
  if (!f) return res.status(404).json({ error: '家庭不存在' });
  const today = todayISO(); const th = lifecycleThresholds();
  const byCust = groupPrescriptionsByCustomer();
  const allSug = followupSuggestions();
  // 隐私化概览：只提示"该查没查"，不展示具体诊断/数值（院方分层授权底线）
  const members = db.customers.filter((c) => c.familyId === f.id).map((c) => {
    const stage = computeStage(byCust.get(c.id) || [], today, th);
    const dueReview = allSug.filter((s) => s.customerId === c.id && (s.overdue || s.daysDiff <= 0)).length;
    return { id: c.id, name: c.name, familyRole: c.familyRole || '', relationNote: c.relationNote || '', age: c.age, lifecycleStage: stage, dueReview, hasPending: dueReview > 0 };
  });
  res.json({ ...f, members });
});
app.post('/api/families/:id/members', (req, res) => {
  const f = db.families.find((x) => x.id === req.params.id);
  if (!f) return res.status(404).json({ error: '家庭不存在' });
  const b = req.body || {};
  const c = customerById(b.customerId);
  if (!c) return res.status(404).json({ error: '客户不存在' });
  c.familyId = f.id; c.familyRole = b.familyRole || ''; c.relationNote = b.relationNote || '';
  saveDB(); res.json({ ok: true });
});
app.delete('/api/families/:id/members/:customerId', (req, res) => {
  const c = customerById(req.params.customerId);
  if (!c || c.familyId !== req.params.id) return res.status(404).json({ error: '该客户不在此家庭中' });
  c.familyId = ''; c.familyRole = ''; c.relationNote = ''; saveDB();
  res.json({ ok: true });
});
app.delete('/api/families/:id', (req, res) => {
  const i = db.families.findIndex((x) => x.id === req.params.id);
  if (i < 0) return res.status(404).json({ error: '家庭不存在' });
  db.customers.forEach((c) => { if (c.familyId === req.params.id) { c.familyId = ''; c.familyRole = ''; c.relationNote = ''; } });
  db.families.splice(i, 1); saveDB(); res.json({ ok: true });
});

/* ---------------- P2-M7: 家庭内转介闭环（非现金权益，严格合规） ---------------- */
// 转介时机资格：首单≥90天 且 活跃/忠诚（院方纪律：复查良好后3月起，最稳半年-一年）
function referralEligible(ps, today, th) {
  if (!ps.length) return false;
  let first = ps[0].date;
  for (const p of ps) if ((p.date || '') < first) first = p.date || '';
  const tenure = diffDays(first, today);
  const stage = computeStage(ps, today, th);
  return tenure >= 90 && (stage === '活跃' || stage === '忠诚');
}
app.get('/api/referrals', (req, res) => {
  const byCust = groupPrescriptionsByCustomer();
  const today = todayISO(); const th = lifecycleThresholds();
  const custById = new Map(db.customers.map((c) => [c.id, c]));
  const relations = db.customers.filter((c) => c.referredBy).map((c) => ({ customerId: c.id, name: c.name, referredBy: c.referredBy, referrerName: (custById.get(c.referredBy) || {}).name || '—', source: c.source, createdAt: c.createdAt }));
  const refCount = {};
  db.customers.forEach((c) => { if (c.referredBy) refCount[c.referredBy] = (refCount[c.referredBy] || 0) + 1; });
  const referrers = Object.entries(refCount).map(([id, n]) => ({ id, name: (custById.get(id) || {}).name || '—', count: n })).sort((a, b) => b.count - a.count);
  const eligible = [];
  for (const c of db.customers) {
    const ps = byCust.get(c.id) || [];
    if (referralEligible(ps, today, th)) eligible.push({ id: c.id, name: c.name, phone: c.phone, stage: computeStage(ps, today, th), orderCount: ps.length });
  }
  const referredTotal = relations.length;
  const rewards = db.referralRewards.slice().sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '')).slice(0, 100).map((w) => ({ ...w, referrerName: (custById.get(w.referrerId) || {}).name || '—' }));
  res.json({ relations, referrers: referrers.slice(0, 50), eligible: eligible.slice(0, 200), eligibleTotal: eligible.length, referredTotal, referralRate: db.customers.length ? referredTotal / db.customers.length : 0, rewards });
});
app.post('/api/referrals/bind', (req, res) => {
  const b = req.body || {};
  const c = customerById(b.customerId);
  if (!c) return res.status(404).json({ error: '客户不存在' });
  if (b.referredBy && !customerById(b.referredBy)) return res.status(404).json({ error: '推荐人不存在' });
  if (b.referredBy === b.customerId) return res.status(400).json({ error: '不能推荐自己' });
  c.referredBy = b.referredBy || '';
  saveDB(); res.json({ ok: true });
});
// 非现金服务权益（免费复查/优先预约/健康管理服务），不按消费返现/提成（院方合规底线③）
const REFERRAL_BENEFITS = ['免费复查', '优先预约权', '健康管理服务', '家庭眼健康日志'];
app.post('/api/referrals/reward', (req, res) => {
  const b = req.body || {};
  if (!b.referrerId || !customerById(b.referrerId)) return res.status(400).json({ error: '推荐人无效' });
  const benefit = REFERRAL_BENEFITS.includes(b.benefit) ? b.benefit : REFERRAL_BENEFITS[0];
  const r = { id: uid('rw_'), referrerId: b.referrerId, referredCustomerId: b.referredCustomerId || '', benefit, note: b.note || '', createdAt: new Date().toISOString() };
  db.referralRewards.push(r); saveDB(); res.json(r);
});
app.delete('/api/referrals/reward/:id', (req, res) => {
  const i = db.referralRewards.findIndex((x) => x.id === req.params.id);
  if (i < 0) return res.status(404).json({ error: '记录不存在' });
  db.referralRewards.splice(i, 1); saveDB(); res.json({ ok: true });
});

/* ---------------- P2-M8: LTV / 渠道看板 ---------------- */
let _ltvCache = null, _ltvKey = '';
app.get('/api/ltv-stats', (req, res) => {
  const ck = cacheKeySuffix(todayISO());
  if (_ltvCache && _ltvKey === ck) return res.json(_ltvCache);
  const byCust = groupPrescriptionsByCustomer();
  const ltvOf = (cid) => (byCust.get(cid) || []).reduce((s, p) => s + Number(p.amount || 0), 0);
  const srcMap = {};
  let activated = 0, referred = 0, totalLtv = 0;
  for (const c of db.customers) {
    const ps = byCust.get(c.id) || [];
    const ltv = ltvOf(c.id);
    totalLtv += ltv;
    if (ps.length) activated++;
    if (c.referredBy) referred++;
    const src = c.source || '未填写';
    if (!srcMap[src]) srcMap[src] = { source: src, count: 0, activated: 0, totalSpend: 0, referred: 0 };
    srcMap[src].count++;
    if (ps.length) srcMap[src].activated++;
    srcMap[src].totalSpend += ltv;
    if (c.referredBy) srcMap[src].referred++;
  }
  const sources = Object.values(srcMap).sort((a, b) => b.count - a.count);
  const famLtv = db.families.map((f) => {
    const members = db.customers.filter((c) => c.familyId === f.id);
    return { id: f.id, name: f.name, memberCount: members.length, ltv: members.reduce((s, c) => s + ltvOf(c.id), 0) };
  }).sort((a, b) => b.ltv - a.ltv);
  const total = db.customers.length;
  const result = {
    totalCustomers: total, activated, referred,
    referrers: new Set(db.customers.filter((c) => c.referredBy).map((c) => c.referredBy)).size,
    avgLtv: total ? Math.round(totalLtv / total) : 0, totalLtv: Math.round(totalLtv),
    funnel: { '建档': total, '激活': activated, '转介': referred },
    sources, familyLtv: famLtv.slice(0, 50),
  };
  _ltvCache = result; _ltvKey = ck;
  res.json(result);
});

/* ---------------- 会员管理 ---------------- */
function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }
function memberLevelsCfg() { return db.settings.memberLevels || DEFAULT_MEMBER_LEVELS; }
function calcLevelBySpend(totalSpend) {
  const lv = memberLevelsCfg().slice().sort((a, b) => (b.threshold || 0) - (a.threshold || 0));
  for (const l of lv) if ((totalSpend || 0) >= (l.threshold || 0)) return l;
  return memberLevelsCfg()[0] || { name: '普通会员', discount: 1, benefit: '' };
}
function memberById(id) { return db.members.find((m) => m.id === id); }
function cardsOf(id) { return db.memberCards.filter((c) => c.memberId === id); }
function txnsOf(id) { return db.memberTxns.filter((t) => t.memberId === id); }
function applyLevel(m) {
  if (m.levelManual) return;
  const lv = calcLevelBySpend(m.totalSpend || 0);
  m.level = lv.name; m.discount = Number(lv.discount || 1); m.benefit = lv.benefit || '';
}
function enrichMember(m) {
  const lv = calcLevelBySpend(m.totalSpend || 0);
  const cards = cardsOf(m.id);
  return {
    ...m,
    levelName: m.level || lv.name,
    discount: m.levelManual && m.discount != null ? Number(m.discount) : Number(lv.discount || 1),
    benefit: m.levelManual ? (m.benefit || '') : (lv.benefit || ''),
    cardCount: cards.length,
    activeCards: cards.filter((c) => c.usedTimes < c.totalTimes).length,
    cashBalance: round2((m.balance || 0) - (m.giftBalance || 0)),
  };
}
function memberTxn(memberId, o) {
  const m = memberById(memberId); if (!m) return null;
  const amt = round2(o.amount || 0);
  if (amt) m.balance = Math.max(0, round2((m.balance || 0) + amt));
  m.points = Math.round((m.points || 0) + (o.points || 0));
  const t = { id: uid('t_'), memberId, type: o.type, amount: amt, points: o.points || 0, cardId: o.cardId || '', refId: o.refId || '', remark: o.remark || '', activityId: o.activityId || '', balanceAfter: m.balance, date: todayISO(), createdAt: new Date().toISOString() };
  db.memberTxns.push(t); return t;
}
function nextCardNo() { return 'M' + String(Date.now()).slice(-9) + String(Math.floor(Math.random() * 90 + 10)); }

app.get('/api/members', (req, res) => {
  const q = String(req.query.search || '').trim().toLowerCase();
  const lv = req.query.level || '';
  let list = db.members.map(enrichMember);
  if (q) list = list.filter((m) => [m.cardNo, m.name, m.phone, m.source].join(' ').toLowerCase().includes(q));
  if (lv) list = list.filter((m) => m.levelName === lv);
  list.sort((a, b) => (b.totalSpend || 0) - (a.totalSpend || 0));
  res.json(list);
});
app.get('/api/members/:id', (req, res) => {
  const m = memberById(req.params.id); if (!m) return res.status(404).json({ error: '会员不存在' });
  const ps = db.prescriptions.filter((p) => p.memberId === m.id).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  res.json({ ...enrichMember(m), cards: cardsOf(m.id).sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '')), txns: txnsOf(m.id).sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '')), prescriptions: ps.map(enrichPrescription) });
});
app.post('/api/members', (req, res) => {
  const b = req.body || {};
  if (!b.name) return res.status(400).json({ error: '姓名必填' });
  if (b.customerId && !customerById(b.customerId)) return res.status(404).json({ error: '客户不存在' });
  let customerId = b.customerId || '';
  if (!customerId && b.phone) { const c = db.customers.find((x) => normalizePhone(x.phone) === normalizePhone(b.phone)); if (c) customerId = c.id; }
  if (!customerId) {
    const c = { id: uid('c_'), name: b.name, gender: b.gender || '', age: b.age || '', phone: b.phone || '', school: '', source: b.source || '', sourceDetail: '', remark: '', createdAt: new Date().toISOString() };
    db.customers.push(c); customerId = c.id;
  }
  const m = {
    id: uid('m_'), cardNo: b.cardNo || nextCardNo(), customerId, name: b.name, phone: b.phone || '',
    gender: b.gender || '', age: b.age || '', birthday: b.birthday || '', source: b.source || '',
    balance: 0, giftBalance: 0, points: 0, totalSpend: 0, totalRecharge: 0, orderCount: 0,
    levelManual: false, status: '正常', remark: b.remark || '', createdAt: new Date().toISOString(),
  };
  db.members.push(m); saveDB(); res.json(enrichMember(m));
});
app.put('/api/members/:id', (req, res) => {
  const m = memberById(req.params.id); if (!m) return res.status(404).json({ error: '会员不存在' });
  const b = req.body || {};
  ['name', 'phone', 'gender', 'age', 'birthday', 'source', 'status', 'remark', 'cardNo'].forEach((k) => { if (b[k] !== undefined) m[k] = b[k]; });
  if (b.levelManual !== undefined) { m.levelManual = !!b.levelManual; if (m.levelManual) { m.level = b.level || m.level; m.discount = b.discount != null ? Number(b.discount) : m.discount; m.benefit = b.benefit || m.benefit; } else applyLevel(m); }
  saveDB(); res.json(enrichMember(m));
});
app.delete('/api/members/:id', (req, res) => {
  const i = db.members.findIndex((m) => m.id === req.params.id);
  if (i < 0) return res.status(404).json({ error: '会员不存在' });
  const mid = req.params.id;
  db.members.splice(i, 1);
  db.memberCards = db.memberCards.filter((c) => c.memberId !== mid);
  db.memberTxns = db.memberTxns.filter((t) => t.memberId !== mid);
  db.couponGrants = db.couponGrants.filter((g) => g.memberId !== mid);
  // 配镜记录保留（财务凭证），仅解除会员关联，避免报表把已删会员的消费算进会员占比
  db.prescriptions.forEach((p) => { if (p.memberId === mid) p.memberId = ''; });
  saveDB(); res.json({ ok: true });
});
app.post('/api/members/:id/recharge', (req, res) => {
  const m = memberById(req.params.id); if (!m) return res.status(404).json({ error: '会员不存在' });
  const b = req.body || {};
  const pay = round2(b.amount || 0); const gift = round2(b.gift || 0);
  if (pay <= 0 && gift <= 0) return res.status(400).json({ error: '请填写充值金额' });
  if (pay > 0) { memberTxn(m.id, { type: '充值', amount: pay, points: Math.floor(pay * (db.settings.pointsPerRecharge || 1)), remark: b.remark || '会员充值' }); m.totalRecharge = round2((m.totalRecharge || 0) + pay); }
  if (gift > 0) { memberTxn(m.id, { type: '赠送', amount: gift, points: 0, remark: b.remark || '充值赠送' }); m.giftBalance = round2((m.giftBalance || 0) + gift); }
  // 活动：充值赠送
  const act = activeActivities('充值赠送').find((a) => pay >= (a.threshold || 0) && (!a.memberLevel || a.memberLevel === m.level));
  if (act && (act.giftAmount || 0) > 0) {
    memberTxn(m.id, { type: '赠送', amount: act.giftAmount, points: 0, activityId: act.id, remark: '活动赠送 · ' + act.name });
    m.giftBalance = round2((m.giftBalance || 0) + act.giftAmount);
  }
  applyLevel(m); saveDB(); res.json(enrichMember(m));
});
app.post('/api/members/:id/cards', (req, res) => {
  const m = memberById(req.params.id); if (!m) return res.status(404).json({ error: '会员不存在' });
  const b = req.body || {};
  const price = round2(b.price || 0);
  const card = { id: uid('c_'), memberId: m.id, type: b.type || '框架卡', name: b.name || b.type || '框架卡', totalTimes: Number(b.totalTimes || 1), usedTimes: 0, price, expireDate: b.expireDate || '', status: '未用', createdAt: new Date().toISOString() };
  db.memberCards.push(card);
  if (price > 0) {
    // 售卡金额单独收取，不从储值余额扣；余额仅用于消费抵扣
    memberTxn(m.id, { type: '购卡', amount: 0, points: Math.floor(price * (db.settings.pointsPerYuan || 1)), cardId: card.id, remark: '购买 ' + card.name + ' ¥' + price });
    m.totalSpend = round2((m.totalSpend || 0) + price); m.orderCount = (m.orderCount || 0) + 1;
  }
  applyLevel(m); saveDB(); res.json(card);
});
app.post('/api/members/:id/cards/:cardId/use', (req, res) => {
  const m = memberById(req.params.id); if (!m) return res.status(404).json({ error: '会员不存在' });
  const card = db.memberCards.find((c) => c.id === req.params.cardId && c.memberId === m.id);
  if (!card) return res.status(404).json({ error: '卡项不存在' });
  if (card.usedTimes >= card.totalTimes) return res.status(400).json({ error: '该卡项已用完' });
  card.usedTimes += 1;
  card.status = card.usedTimes >= card.totalTimes ? '已用完' : '使用中';
  memberTxn(m.id, { type: '核销', amount: 0, points: 0, cardId: card.id, refId: (req.body || {}).refId || '', remark: '核销 ' + card.name });
  saveDB(); res.json(card);
});
app.get('/api/members-report', (req, res) => {
  const members = db.members.map(enrichMember);
  const today = todayISO(); const horizon = addDays(today, 30);
  const lvMap = {}; members.forEach((m) => { lvMap[m.levelName] = (lvMap[m.levelName] || 0) + 1; });
  const levelDist = Object.entries(lvMap).map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value);
  const expiring = db.memberCards.filter((c) => c.expireDate && c.expireDate <= horizon && c.usedTimes < c.totalTimes)
    .map((c) => ({ ...c, memberName: (memberById(c.memberId) || {}).name || '', daysLeft: diffDays(today, c.expireDate) })).sort((a, b) => a.daysLeft - b.daysLeft);
  const sleeping = members.filter((m) => {
    const ps = db.prescriptions.filter((p) => p.memberId === m.id);
    const last = ps.map((p) => p.date).sort().pop() || '';
    return (m.orderCount || 0) > 0 && last && diffDays(last, today) > 180;
  }).map((m) => ({ ...m, lastDate: db.prescriptions.filter((p) => p.memberId === m.id).map((p) => p.date).sort().pop() || '' }));
  const totalAmount = db.prescriptions.reduce((s, p) => s + Number(p.amount || 0), 0);
  const memberAmount = db.prescriptions.filter((p) => p.memberId).reduce((s, p) => s + Number(p.amount || 0), 0);
  const pointsTop = members.slice().sort((a, b) => (b.points || 0) - (a.points || 0)).slice(0, 10).map((m) => ({ name: m.name, points: m.points || 0, level: m.levelName }));
  res.json({
    totalMembers: members.length,
    totalBalance: round2(members.reduce((s, m) => s + (m.balance || 0), 0)),
    cashBalance: round2(members.reduce((s, m) => s + (m.cashBalance || 0), 0)),
    giftTotal: round2(members.reduce((s, m) => s + (m.giftBalance || 0), 0)),
    levelDist, expiring, sleeping, pointsTop,
    totalAmount: round2(totalAmount), memberAmount: round2(memberAmount),
    memberRatio: totalAmount ? memberAmount / totalAmount : 0,
  });
});
app.get('/api/member-levels', (req, res) => res.json(memberLevelsCfg()));
app.put('/api/member-levels', requireCrmPermission('manage.member_levels'), (req, res) => {
  const b = req.body || {};
  if (Array.isArray(b.levels) && b.levels.length) db.settings.memberLevels = b.levels;
  if (b.pointsPerYuan != null) db.settings.pointsPerYuan = Number(b.pointsPerYuan);
  if (b.pointsPerRecharge != null) db.settings.pointsPerRecharge = Number(b.pointsPerRecharge);
  db.members.forEach(applyLevel); saveDB(); res.json({ levels: memberLevelsCfg(), pointsPerYuan: db.settings.pointsPerYuan, pointsPerRecharge: db.settings.pointsPerRecharge });
});

/* ---------------- 营销活动 / 优惠券 ---------------- */
const COUPON_TYPES = ['满减', '折扣', '现金'];
const ACTIVITY_TYPES = ['充值赠送', '配镜满减', '双倍积分', '老带新'];
function couponById(id) { return db.coupons.find((c) => c.id === id); }
function activeActivities(type) {
  const t = todayISO();
  return db.activities.filter((a) => a.type === type && a.status === '进行中' && (!a.startDate || a.startDate <= t) && (!a.endDate || a.endDate >= t));
}
/** 计算某会员在指定消费场景下可用的券（按优惠力度从大到小） */
function applicableCoupons(memberId, amount, category) {
  const t = todayISO();
  const out = [];
  for (const g of db.couponGrants) {
    if (g.memberId !== memberId || g.status !== '未使用') continue;
    if (g.expireDate && g.expireDate < t) continue;
    const c = couponById(g.couponId);
    if (!c || c.status !== '启用') continue;
    if (c.startDate && c.startDate > t) continue;
    if (c.endDate && c.endDate < t) continue;
    if (c.scopeCategory && c.scopeCategory !== category) continue;
    if (amount < (c.threshold || 0)) continue;
    const discount = c.type === '折扣' ? round2(amount * (1 - Number(c.faceValue || 1))) : Math.min(round2(c.faceValue || 0), amount);
    if (discount <= 0) continue;
    out.push({ ...g, coupon: c, discount });
  }
  return out.sort((a, b) => b.discount - a.discount);
}
app.get('/api/coupons', (req, res) => {
  const list = db.coupons.map((c) => {
    const granted = db.couponGrants.filter((g) => g.couponId === c.id);
    return { ...c, grantedCount: granted.length, usedCount: granted.filter((g) => g.status === '已使用').length };
  }).sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  res.json(list);
});
app.post('/api/coupons', (req, res) => {
  const b = req.body || {};
  if (!b.name) return res.status(400).json({ error: '券名称必填' });
  const c = {
    id: uid('cp_'), name: b.name, type: b.type || '满减',
    faceValue: Number(b.faceValue || 0), threshold: Number(b.threshold || 0),
    scopeCategory: b.scopeCategory || '', validDays: Number(b.validDays || 90),
    totalQty: Number(b.totalQty || 0), startDate: b.startDate || '', endDate: b.endDate || '',
    status: b.status || '启用', remark: b.remark || '', createdAt: new Date().toISOString(),
  };
  db.coupons.push(c); saveDB(); res.json(c);
});
app.put('/api/coupons/:id', (req, res) => {
  const c = couponById(req.params.id); if (!c) return res.status(404).json({ error: '券不存在' });
  const b = req.body || {};
  Object.assign(c, { name: b.name ?? c.name, type: b.type ?? c.type, faceValue: b.faceValue != null ? Number(b.faceValue) : c.faceValue, threshold: b.threshold != null ? Number(b.threshold) : c.threshold, scopeCategory: b.scopeCategory ?? c.scopeCategory, validDays: b.validDays != null ? Number(b.validDays) : c.validDays, totalQty: b.totalQty != null ? Number(b.totalQty) : c.totalQty, startDate: b.startDate ?? c.startDate, endDate: b.endDate ?? c.endDate, status: b.status ?? c.status, remark: b.remark ?? c.remark });
  saveDB(); res.json(c);
});
app.delete('/api/coupons/:id', (req, res) => {
  const i = db.coupons.findIndex((c) => c.id === req.params.id);
  if (i < 0) return res.status(404).json({ error: '券不存在' });
  db.coupons.splice(i, 1);
  db.couponGrants = db.couponGrants.filter((g) => g.couponId !== req.params.id);
  saveDB(); res.json({ ok: true });
});
app.post('/api/coupons/:id/grant', (req, res) => {
  const c = couponById(req.params.id); if (!c) return res.status(404).json({ error: '券不存在' });
  const b = req.body || {};
  const ids = Array.isArray(b.memberIds) ? b.memberIds : (b.memberId ? [b.memberId] : []);
  if (!ids.length) return res.status(400).json({ error: '请选择会员' });
  const granted = [];
  for (const mid of ids) {
    const m = memberById(mid); if (!m) continue;
    if (c.totalQty && db.couponGrants.filter((g) => g.couponId === c.id).length >= c.totalQty) break;
    const g = { id: uid('g_'), couponId: c.id, memberId: mid, status: '未使用', expireDate: addDays(todayISO(), c.validDays || 90), grantedAt: todayISO(), usedAt: '' };
    db.couponGrants.push(g); granted.push(g);
  }
  saveDB(); res.json({ ok: true, count: granted.length, grants: granted });
});
app.get('/api/members/:id/coupons', (req, res) => {
  const t = todayISO();
  const list = db.couponGrants.filter((g) => g.memberId === req.params.id).map((g) => {
    const c = couponById(g.couponId) || {};
    return { ...g, couponName: c.name, type: c.type, faceValue: c.faceValue, threshold: c.threshold, scopeCategory: c.scopeCategory, expired: !!(g.expireDate && g.expireDate < t && g.status === '未使用') };
  });
  res.json(list);
});
app.post('/api/coupon-grants/:id/use', (req, res) => {
  const g = db.couponGrants.find((x) => x.id === req.params.id);
  if (!g) return res.status(404).json({ error: '券不存在' });
  if (g.status !== '未使用') return res.status(400).json({ error: '该券已使用或已过期' });
  g.status = '已使用'; g.usedAt = todayISO();
  saveDB(); res.json(g);
});

app.get('/api/activities', (req, res) => {
  const list = db.activities.map((a) => {
    const used = db.memberTxns.filter((t) => t.activityId === a.id).length;
    return { ...a, usedCount: used };
  }).sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  res.json(list);
});
app.post('/api/activities', (req, res) => {
  const b = req.body || {};
  if (!b.name) return res.status(400).json({ error: '活动名称必填' });
  const a = {
    id: uid('a_'), name: b.name, type: b.type || '充值赠送',
    threshold: Number(b.threshold || 0), reward: Number(b.reward || 0), giftAmount: Number(b.giftAmount || 0),
    multiplier: Number(b.multiplier || 2), memberLevel: b.memberLevel || '', scopeCategory: b.scopeCategory || '',
    startDate: b.startDate || '', endDate: b.endDate || '', status: b.status || '进行中', remark: b.remark || '',
    createdAt: new Date().toISOString(),
  };
  db.activities.push(a); saveDB(); res.json(a);
});
app.put('/api/activities/:id', (req, res) => {
  const a = db.activities.find((x) => x.id === req.params.id); if (!a) return res.status(404).json({ error: '活动不存在' });
  const b = req.body || {};
  ['name', 'type', 'status', 'memberLevel', 'scopeCategory', 'startDate', 'endDate', 'remark'].forEach((k) => { if (b[k] !== undefined) a[k] = b[k]; });
  ['threshold', 'reward', 'giftAmount', 'multiplier'].forEach((k) => { if (b[k] !== undefined) a[k] = Number(b[k]); });
  saveDB(); res.json(a);
});
app.delete('/api/activities/:id', (req, res) => {
  const i = db.activities.findIndex((a) => a.id === req.params.id);
  if (i < 0) return res.status(404).json({ error: '活动不存在' });
  db.activities.splice(i, 1); saveDB(); res.json({ ok: true });
});
app.get('/api/marketing/stats', (req, res) => {
  const t = todayISO();
  const couponStats = db.coupons.map((c) => {
    const granted = db.couponGrants.filter((g) => g.couponId === c.id);
    const used = granted.filter((g) => g.status === '已使用');
    return { name: c.name, type: c.type, faceValue: c.faceValue, granted: granted.length, used: used.length, useRate: granted.length ? Math.round(used.length / granted.length * 100) : 0 };
  }).sort((a, b) => b.used - a.used);
  const activityStats = db.activities.map((a) => {
    const txns = db.memberTxns.filter((t) => t.activityId === a.id);
    const amount = txns.filter((t) => t.type === '消费').reduce((s, t) => s + Math.abs(t.amount || 0), 0);
    const gift = txns.filter((t) => t.type === '赠送').reduce((s, t) => s + (t.amount || 0), 0);
    return { id: a.id, name: a.name, type: a.type, status: a.status, usedCount: txns.length, amount: round2(amount), giftCost: round2(gift) };
  });
  const active = db.activities.filter((a) => a.status === '进行中' && (!a.startDate || a.startDate <= t) && (!a.endDate || a.endDate >= t));
  res.json({
    couponStats, activityStats, activeCount: active.length,
    totalGranted: db.couponGrants.length, totalUsed: db.couponGrants.filter((g) => g.status === '已使用').length,
    expiringCoupons: db.couponGrants.filter((g) => g.status === '未使用' && g.expireDate && g.expireDate <= addDays(t, 15)).length,
  });
});

/* ---------------- API ---------------- */
app.get('/api/bootstrap', (req, res) => {
  const ctx = req.crmContext || {};
  const role = ctx.crmRole || (DEPLOY_MODE === 'cloud' ? null : 'owner');
  const tenantRecord = ctx.tenantId ? tenantStore.getTenantRecord(ctx.tenantId) : null;
  res.json({
    settings: publicSettings(),
    lanUrls: DEPLOY_MODE === 'cloud' ? [] : lanUrls(),
    stats: stats(),
    recent: db.prescriptions.slice().sort((a, b) => (b.date || '').localeCompare(a.date || '')).slice(0, 8).map(enrichPrescription),
    context: {
      mode: DEPLOY_MODE,
      tenantId: ctx.tenantId || null,
      shopName: (tenantRecord && tenantRecord.shopName) || '',
      legacyBound: !!(tenantRecord && tenantRecord.legacyBound === true),
      user: {
        id: ctx.userId || null,
        displayName: (ctx.user && ctx.user.displayName) || (DEPLOY_MODE === 'cloud' ? '' : '门店管理员'),
        crmRole: role || '',
        kaypalRole: (ctx.principal && ctx.principal.role) || (DEPLOY_MODE === 'cloud' ? '' : 'owner'),
      },
      permissions: {
        manage: roles.can(role, 'manage.settings'),
        staff: roles.can(role, 'manage.staff'),
        bulk: roles.can(role, 'manage.bulk'),
        clear: roles.can(role, 'manage.clear'),
        kb: roles.can(role, 'kb.manage'),
        backup: roles.can(role, 'data.backup'),
      },
    },
  });
});

/* ---------------- 本租户员工与 CRM 角色（owner 调整业务角色） ---------------- */
app.get('/api/tenant-users', requireCrmPermission('manage.staff'), (req, res) => {
  if (!Array.isArray(db.tenantUsers)) db.tenantUsers = [];
  res.json(db.tenantUsers.map((u) => ({
    kaypalUserId: u.kaypalUserId, displayName: u.displayName || '', crmRole: u.crmRole || 'staff',
    kaypalRole: u.kaypalRole || '', jobRole: u.jobRole || '', active: u.active !== false,
    createdAt: u.createdAt || '', updatedAt: u.updatedAt || '', lastSeenAt: u.lastSeenAt || '',
  })));
});
app.put('/api/tenant-users/:userId', requireCrmPermission('manage.staff'), (req, res) => {
  const ctx = req.crmContext || {};
  const actor = { user: ctx.user, role: ctx.crmRole };
  const result = roles.updateTenantUserRole(db, actor, String(req.params.userId || ''), req.body || {});
  if (!result.ok) {
    const status = result.error === 'FORBIDDEN' ? 403 : result.error === 'NOT_FOUND' ? 404 : 400;
    return res.status(status).json({ error: '无法修改该员工的角色', code: result.error });
  }
  saveDB();
  res.json({ ok: true, user: { kaypalUserId: result.user.kaypalUserId, displayName: result.user.displayName || '', crmRole: result.user.crmRole, kaypalRole: result.user.kaypalRole || '', jobRole: result.user.jobRole || '', active: result.user.active !== false } });
});

/* ---------------- 阶段 2：博爱既有门店数据绑定（仅云模式 + 本租户 CRM owner） ---------------- */
app.post('/api/tenant/bind', requireCrmPermission('manage.settings'), (req, res) => {
  if (DEPLOY_MODE !== 'cloud') return res.status(404).json({ error: '仅云模式可用', code: 'NOT_CLOUD', mode: DEPLOY_MODE });
  const ctx = req.crmContext || {};
  if (ctx.crmRole !== 'owner') return res.status(403).json({ error: '仅店主可将门店既有数据绑定到当前组织', code: 'FORBIDDEN_ROLE' });
  const code = typeof (req.body && req.body.code) === 'string' ? req.body.code.trim() : '';
  if (!code) return res.status(400).json({ error: '请输入绑定码', code: 'INVALID_BIND_CODE' });
  const result = tenantStore.bindLegacyData(ctx.tenantId, code);
  if (!result.ok) {
    const status = ['NO_PENDING_BINDING', 'LEGACY_DATA_NOT_FOUND'].includes(result.error) ? 404
      : ['BIND_CODE_EXPIRED', 'ALREADY_BOUND', 'TENANT_ALREADY_HAS_DATA'].includes(result.error) ? 409 : 400;
    return res.status(status).json({ error: '绑定失败，请核对绑定码与有效期', code: result.error });
  }
  res.json({ ok: true, tenantId: result.tenantId, shopName: result.shopName, counts: result.counts });
});

app.get('/api/stats', (req, res) => res.json(stats()));

/* ISO 时间戳按北京时间折算成日期（建档日期筛选/导出用） */
function cnDateOf(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return String(iso).slice(0, 10);
  return new Date(d.getTime() + CN_OFFSET).toISOString().slice(0, 10);
}
/* 客户档案筛选（列表与导出共用）：文本包含 + 年龄区间 + 建档日期区间 + 最近配镜日期区间 */
function filterCustomers(rows, q) {
  const txt = (v) => String(v == null ? '' : v).trim().toLowerCase();
  const g = (k) => String(q[k] == null ? '' : q[k]).trim();
  let out = rows;
  const textFields = { name: 'name', gender: 'gender', phone: 'phone', school: 'school', source: 'source', sourceDetail: 'sourceDetail', remark: 'remark' };
  for (const [param, field] of Object.entries(textFields)) {
    const v = g(param); if (v) out = out.filter((c) => txt(c[field]).includes(txt(v)));
  }
  const aMin = g('ageMin'), aMax = g('ageMax');
  if (aMin !== '' || aMax !== '') out = out.filter((c) => {
    const n = Number(c.age); if (!Number.isFinite(n)) return false;
    if (aMin !== '' && n < Number(aMin)) return false;
    if (aMax !== '' && n > Number(aMax)) return false;
    return true;
  });
  const cFrom = g('createdFrom'), cTo = g('createdTo');
  if (cFrom) out = out.filter((c) => cnDateOf(c.createdAt) >= cFrom);
  if (cTo) out = out.filter((c) => cnDateOf(c.createdAt) <= cTo);
  const lFrom = g('lastDateFrom'), lTo = g('lastDateTo');
  if (lFrom) out = out.filter((c) => (c.lastDate || '') >= lFrom);
  if (lTo) out = out.filter((c) => (c.lastDate || '') <= lTo);
  const s = txt(q.search);
  if (s) out = out.filter((c) => [c.name, c.phone, c.school, c.source, c.gender, c.sourceDetail, c.remark].join(' ').toLowerCase().includes(s));
  return out;
}
/* 客户档案列表（列表与导出共用同一套筛选与统计口径） */
function customerRows(query) {
  const stageFilter = query.stage || '';
  const rfmFilter = query.rfm || '';
  const byCust = groupPrescriptionsByCustomer();
  const today = todayISO(); const th = lifecycleThresholds();
  let list = db.customers.map((c) => {
    const ps = byCust.get(c.id) || [];
    let totalAmount = 0, lastDate = '';
    for (const p of ps) { totalAmount += Number(p.amount || 0); if ((p.date || '') > lastDate) lastDate = p.date || ''; }
    return { ...c, orderCount: ps.length, totalAmount, lastDate, _ps: ps };
  });
  list = filterCustomers(list, query);
  if (stageFilter) list = list.map((c) => ({ ...c, lifecycleStage: computeStage(c._ps, today, th) })).filter((c) => c.lifecycleStage === stageFilter);
  if (rfmFilter) list = list.map((c) => ({ ...c, _rfmSeg: rfmSegment(rfmScores(c._ps, today)) })).filter((c) => c._rfmSeg === rfmFilter);
  list.sort((a, b) => (b.lastDate || '').localeCompare(a.lastDate || ''));
  return list;
}

app.get('/api/customers', (req, res) => {
  let list = customerRows(req.query);
  const today = todayISO(); const th = lifecycleThresholds();
  const pageSize = Math.min(Math.max(parseInt(req.query.pageSize, 10) || 0, 0), 500);
  const withStage = ({ _ps, _rfmSeg, ...c }) => { const s = rfmScores(_ps, today); return { ...c, lifecycleStage: c.lifecycleStage || computeStage(_ps, today, th), rfm: { R: s.R, F: s.F, M: s.M, segment: _rfmSeg || rfmSegment(s) } }; };
  if (!pageSize) return res.json(list.map(withStage));
  const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  res.json({ items: list.slice((page - 1) * pageSize, page * pageSize).map(withStage), total: list.length, page, pageSize });
});

app.get('/api/customers/export', async (req, res) => {
  const list = customerRows(req.query);
  const today = todayISO(); const th = lifecycleThresholds();
  const nameMap = new Map(db.customers.map((c) => [c.id, c.name]));
  const data = list.map((c) => ({
    '姓名': c.name || '', '性别': c.gender || '', '年龄': c.age || '', '电话': c.phone || '',
    '学校': c.school || '', '来源': c.source || '', '来源明细': c.sourceDetail || '', '备注': c.remark || '',
    '建档日期': cnDateOf(c.createdAt), '消费次数': c.orderCount, '累计金额': c.totalAmount,
    '最近配镜': c.lastDate || '', '生命周期': c.lifecycleStage || computeStage(c._ps, today, th),
    'RFM分层': c._rfmSeg || rfmSegment(rfmScores(c._ps, today)),
    '推荐人': c.referredBy ? (nameMap.get(c.referredBy) || '') : '',
  }));
  const cols = ['姓名', '性别', '年龄', '电话', '学校', '来源', '来源明细', '备注', '建档日期', '消费次数', '累计金额', '最近配镜', '生命周期', 'RFM分层', '推荐人'];
  try {
    const ws = await buildWorkbook(data, '客户档案', cols);
    const buf = await ws.xlsx.writeBuffer();
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent('客户档案导出_' + todayISO() + '.xlsx')}`);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.send(Buffer.from(buf));
  } catch (e) { console.error('客户导出失败', e); res.status(500).json({ error: '导出失败：' + e.message }); }
});

/* ---------------- 重复客户检测与合并 ---------------- */
/* 客户档案统计（配镜单数 / 消费合计 / 最近配镜） */
function custStats(id, byCust) {
  const ps = (byCust || groupPrescriptionsByCustomer()).get(id) || [];
  let total = 0, last = '';
  for (const p of ps) { total += Number(p.amount || 0); if ((p.date || '') > last) last = p.date || ''; }
  return { orderCount: ps.length, totalAmount: total, lastDate: last };
}
/* 找出疑似重复客户：同电话 / 同姓名+同性别 / 同姓名+同学校 */
function findDuplicateGroups() {
  const byPhone = new Map(), byName = new Map();
  for (const c of db.customers) {
    const p = (c.phone || '').trim();
    if (p) { if (!byPhone.has(p)) byPhone.set(p, []); byPhone.get(p).push(c); }
    const n = (c.name || '').trim();
    if (n) { if (!byName.has(n)) byName.set(n, []); byName.get(n).push(c); }
  }
  const pairs = new Map();
  const addPair = (a, b, score, reason) => {
    const key = [a.id, b.id].sort().join('|');
    const cur = pairs.get(key) || { ids: [a.id, b.id], score: 0, reasons: [] };
    cur.score += score;
    if (!cur.reasons.includes(reason)) cur.reasons.push(reason);
    pairs.set(key, cur);
  };
  for (const list of byPhone.values()) {
    if (list.length < 2) continue;
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const a = list[i], b = list[j];
      addPair(a, b, 100, '同一手机号');
      if ((a.name || '') !== (b.name || '')) addPair(a, b, 10, '姓名不同（多为同音/形近字录入）');
    }
  }
  for (const list of byName.values()) {
    if (list.length < 2) continue;
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const a = list[i], b = list[j];
      const ag = (a.gender || '').trim(), bg = (b.gender || '').trim();
      // 年龄缺失时不能按 0 岁参与比较（否则两个都没填年龄也会被判成「年龄相近」）
      const parseAge = (v) => { const s = String(v == null ? '' : v).trim(); if (!s) return NaN; const n = Number(s); return Number.isFinite(n) ? n : NaN; };
      const aa = parseAge(a.age), ba = parseAge(b.age);
      const sa = (a.school || '').trim(), sb = (b.school || '').trim();
      let s = 0; const rs = [];
      if (ag && bg && ag === bg) { s += 25; rs.push('同姓名同性别'); }
      if (Number.isFinite(aa) && Number.isFinite(ba) && Math.abs(aa - ba) <= 3) { s += 25; rs.push('年龄相近（' + (a.age || '?') + '/' + (b.age || '?') + '）'); }
      if (sa && sa === sb) { s += 30; rs.push('同学校'); }
      if (s >= 50) addPair(a, b, s, rs.join('、'));
    }
  }
  // 并查集：把相关的对连成一组
  const parent = new Map();
  const find = (x) => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
  const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
  db.customers.forEach((c) => parent.set(c.id, c.id));
  for (const p of pairs.values()) union(p.ids[0], p.ids[1]);
  const groups = new Map();
  for (const p of pairs.values()) {
    const root = find(p.ids[0]);
    if (!groups.has(root)) groups.set(root, { members: new Set(), reasons: new Set(), score: 0 });
    const g = groups.get(root);
    p.ids.forEach((id) => g.members.add(id));
    p.reasons.forEach((r) => g.reasons.add(r));
    g.score = Math.max(g.score, p.score);
  }
  const byCust = groupPrescriptionsByCustomer();
  const out = [];
  let gi = 0;
  for (const g of groups.values()) {
    const list = [...g.members].map((id) => customerById(id)).filter(Boolean);
    if (list.length < 2) continue;
    const items = list.map((c) => ({ id: c.id, name: c.name, gender: c.gender || '', age: c.age || '', phone: c.phone || '', school: c.school || '', source: c.source || '', sourceDetail: c.sourceDetail || '', remark: c.remark || '', createdAt: c.createdAt || '', ...custStats(c.id, byCust) }));
    // 建议保留：信息最全（有效字段最多），其次消费最多
    const scoreItem = (it) => ['name', 'gender', 'age', 'phone', 'school', 'source', 'sourceDetail', 'remark'].filter((k) => it[k]).length * 10 + it.orderCount;
    const sorted = [...items].sort((a, b) => scoreItem(b) - scoreItem(a));
    out.push({ groupId: 'g' + (++gi), score: g.score, reasons: [...g.reasons], keepSuggestion: sorted[0].id, items: sorted });
  }
  out.sort((a, b) => b.score - a.score || b.items.length - a.items.length);
  return out;
}

app.get('/api/customers/duplicates', (req, res) => {
  const groups = findDuplicateGroups();
  res.json({ groups, total: groups.reduce((s, g) => s + g.items.length, 0) });
});

app.post('/api/customers/merge', requireCrmPermission('manage.bulk'), (req, res) => {
  const b = req.body || {};
  const keep = customerById(b.keepId);
  if (!keep) return res.status(404).json({ error: '保留的客户不存在' });
  const mergeIds = Array.isArray(b.mergeIds) ? [...new Set(b.mergeIds.filter((id) => id && id !== keep.id))] : [];
  if (!mergeIds.length) return res.status(400).json({ error: '请选择要合并的客户' });
  const targets = mergeIds.map((id) => customerById(id)).filter(Boolean);
  if (!targets.length) return res.status(404).json({ error: '待合并的客户不存在' });

  const moved = { prescriptions: 0, members: 0, followUps: 0, refractive: 0, rewards: 0, referrers: 0, cards: 0, txns: 0, grants: 0, customers: 0 };
  let keepMember = (db.members || []).find((m) => m.customerId === keep.id);

  for (const t of targets) {
    // 配镜单 → 保留客户；会员关联改指保留客户
    const tMember = (db.members || []).find((m) => m.customerId === t.id);
    const finalMemberId = keepMember ? keepMember.id : (tMember ? tMember.id : '');
    for (const p of db.prescriptions) {
      if (p.customerId === t.id) { p.customerId = keep.id; moved.prescriptions++; }
      if (tMember && p.memberId === tMember.id && finalMemberId) { p.memberId = finalMemberId; }
    }
    // 会员合并
    if (tMember) {
      if (keepMember) {
        keepMember.balance = round2((keepMember.balance || 0) + (tMember.balance || 0));
        keepMember.giftBalance = round2((keepMember.giftBalance || 0) + (tMember.giftBalance || 0));
        keepMember.totalRecharge = round2((keepMember.totalRecharge || 0) + (tMember.totalRecharge || 0));
        keepMember.totalSpend = round2((keepMember.totalSpend || 0) + (tMember.totalSpend || 0));
        keepMember.points = (keepMember.points || 0) + (tMember.points || 0);
        keepMember.orderCount = (keepMember.orderCount || 0) + (tMember.orderCount || 0);
        for (const c of (db.memberCards || [])) if (c.memberId === tMember.id) { c.memberId = keepMember.id; moved.cards++; }
        for (const x of (db.memberTxns || [])) if (x.memberId === tMember.id) { x.memberId = keepMember.id; x.mergedFrom = t.name; moved.txns++; }
        for (const g of (db.couponGrants || [])) if (g.memberId === tMember.id) { g.memberId = keepMember.id; moved.grants++; }
        db.members = db.members.filter((m) => m.id !== tMember.id);
      } else {
        // 保留客户原本没有会员：被并方会员转为保留客户的会员，资料对齐保留客户
        tMember.customerId = keep.id; keepMember = tMember; moved.members++;
        if (keep.name) tMember.name = keep.name;
        if (keep.phone && !tMember.phone) tMember.phone = keep.phone;
        if (keep.gender && !tMember.gender) tMember.gender = keep.gender;
        if (keep.age && !tMember.age) tMember.age = keep.age;
      }
    }
    // 同一客户名下若还有其它会员记录，一并改绑保留客户
    for (const m of (db.members || [])) if (m.customerId === t.id) { m.customerId = keep.id; keepMember = keepMember || m; moved.members++; }
    // 回访 / 屈光
    for (const f of (db.followUps || [])) if (f.customerId === t.id) { f.customerId = keep.id; moved.followUps++; }
    for (const r of (db.refractiveRecords || [])) if (r.customerId === t.id) { r.customerId = keep.id; moved.refractive++; }
    // 转介关系与权益
    for (const w of (db.referralRewards || [])) {
      if (w.referrerId === t.id) { w.referrerId = keep.id; moved.rewards++; }
      if (w.referredCustomerId === t.id) { w.referredCustomerId = keep.id; moved.rewards++; }
    }
    // 别人的推荐人指向被合并客户（若保留客户的推荐人恰是对方，避免变成自己推荐自己）
    for (const c of db.customers) if (c.referredBy === t.id) { c.referredBy = c.id === keep.id ? '' : keep.id; moved.referrers++; }
    if (keep.referredBy === keep.id) keep.referredBy = '';
    if (!keep.referredBy && t.referredBy && t.referredBy !== t.id && t.referredBy !== keep.id) keep.referredBy = t.referredBy;
    // 家庭关系：保留客户若不在家庭中，继承被合并客户的家庭位
    if (t.familyId && !keep.familyId) { keep.familyId = t.familyId; keep.familyRole = t.familyRole || ''; keep.relationNote = t.relationNote || ''; }
    // 补全保留客户缺失的字段
    for (const k of ['gender', 'age', 'phone', 'school', 'source', 'sourceDetail', 'remark']) {
      if (!keep[k] && t[k]) keep[k] = t[k];
    }
    db.customers = db.customers.filter((c) => c.id !== t.id);
    moved.customers++;
  }
  if (keepMember) applyLevel(keepMember);
  if (!Array.isArray(db.mergeLogs)) db.mergeLogs = [];
  db.mergeLogs.push({ id: uid('mg_'), at: new Date().toISOString(), keepId: keep.id, keepName: keep.name, merged: targets.map((t) => ({ id: t.id, name: t.name, phone: t.phone })), moved });
  saveDB();
  res.json({ ok: true, keep: { id: keep.id, name: keep.name }, merged: targets.map((t) => ({ id: t.id, name: t.name })), moved });
});

app.get('/api/customers/:id', (req, res) => {
  const c = customerById(req.params.id);
  if (!c) return res.status(404).json({ error: '客户不存在' });
  const ps = db.prescriptions.filter((p) => p.customerId === c.id).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  const s = rfmScores(ps, todayISO());
  res.json({ ...c, referredByName: c.referredBy ? ((customerById(c.referredBy) || {}).name || '') : '', lifecycleStage: computeStage(ps, todayISO(), lifecycleThresholds()), rfm: { R: s.R, F: s.F, M: s.M, segment: rfmSegment(s) }, prescriptions: ps });
});

app.post('/api/customers', (req, res) => {
  const b = req.body || {};
  if (!b.name) return res.status(400).json({ error: '姓名必填' });
  const c = {
    id: uid('c_'), name: b.name, gender: b.gender || '', age: b.age || '', phone: b.phone || '',
    school: b.school || '', source: b.source || '', sourceDetail: b.sourceDetail || '', remark: b.remark || '',
    referredBy: b.referredBy || '',
    createdAt: new Date().toISOString(),
  };
  db.customers.push(c); saveDB(); res.json(c);
});

app.put('/api/customers/:id', (req, res) => {
  const c = customerById(req.params.id);
  if (!c) return res.status(404).json({ error: '客户不存在' });
  const b = req.body || {};
  Object.assign(c, {
    name: b.name ?? c.name, gender: b.gender ?? c.gender, age: b.age ?? c.age, phone: b.phone ?? c.phone,
    school: b.school ?? c.school, source: b.source ?? c.source, sourceDetail: b.sourceDetail ?? c.sourceDetail, remark: b.remark ?? c.remark,
    referredBy: b.referredBy ?? c.referredBy,
  });
  saveDB(); res.json(c);
});

app.delete('/api/customers/:id', (req, res) => {
  const idx = db.customers.findIndex((c) => c.id === req.params.id);
  if (idx < 0) return res.status(404).json({ error: '客户不存在' });
  const has = db.prescriptions.some((p) => p.customerId === req.params.id);
  if (has) return res.status(400).json({ error: '该客户还有配镜记录，请先删除配镜记录' });
  const id = req.params.id;
  db.customers.splice(idx, 1);
  db.customers.forEach((c) => { if (c.referredBy === id) c.referredBy = ''; }); // 清理推荐人悬空引用
  db.refractiveRecords = db.refractiveRecords.filter((r) => r.customerId !== id); // 屈光档案
  db.followUps = db.followUps.filter((f) => f.customerId !== id); // 回访记录
  db.referralRewards = db.referralRewards.filter((w) => w.referrerId !== id && w.referredCustomerId !== id); // 转介奖励
  db.members.forEach((m) => { if (m.customerId === id) m.customerId = ''; }); // 会员保留（涉及余额），仅解除关联
  saveDB(); res.json({ ok: true });
});

/* 批量删除客户：仍有配镜记录的客户跳过（与单条删除规则一致） */
app.post('/api/customers/batch-delete', requireCrmPermission('manage.bulk'), (req, res) => {
  const ids = Array.isArray(req.body && req.body.ids) ? req.body.ids : [];
  if (!ids.length) return res.status(400).json({ error: '请先勾选要删除的客户' });
  const set = new Set(ids);
  const hasOrder = new Set(db.prescriptions.map((p) => p.customerId));
  const before = db.customers.length;
  const removed = new Set(db.customers.filter((c) => set.has(c.id) && !hasOrder.has(c.id)).map((c) => c.id));
  db.customers = db.customers.filter((c) => !set.has(c.id) || hasOrder.has(c.id));
  db.customers.forEach((c) => { if (removed.has(c.referredBy)) c.referredBy = ''; }); // 清理推荐人悬空引用
  db.refractiveRecords = db.refractiveRecords.filter((r) => !removed.has(r.customerId));
  db.followUps = db.followUps.filter((f) => !removed.has(f.customerId));
  db.referralRewards = db.referralRewards.filter((w) => !removed.has(w.referrerId) && !removed.has(w.referredCustomerId));
  db.members.forEach((m) => { if (removed.has(m.customerId)) m.customerId = ''; }); // 会员保留（涉及余额），仅解除关联
  const deleted = before - db.customers.length;
  saveDB(); res.json({ ok: true, deleted, skipped: ids.length - deleted });
});

/* 全字段筛选（列表与导出共用）：文本包含匹配 + 数值区间 + 日期区间 + 全局搜索 */
function filterPrescriptions(list, q) {
  const txt = (v) => String(v == null ? '' : v).trim().toLowerCase();
  const g = (k) => String(q[k] == null ? '' : q[k]).trim();
  const num = (v) => { const n = parseFloat(v); return isNaN(n) ? null : n; };
  const inRange = (v, min, max) => {
    const n = num(v); if (n == null) return false;
    if (min !== '' && n < parseFloat(min)) return false;
    if (max !== '' && n > parseFloat(max)) return false;
    return true;
  };
  let out = list;
  if (g('from')) out = out.filter((p) => p.date >= g('from'));
  if (g('to')) out = out.filter((p) => p.date <= g('to'));
  const textFields = { name: 'customerName', gender: 'gender', phone: 'phone', school: 'school', source: 'source', sourceDetail: 'sourceDetail', doctor: 'doctor', sales: 'sales', company: 'company', category: 'category', frame: 'frame', model: 'model', lens: 'lens', sphR: 'sphR', sphL: 'sphL', remark: 'remark' };
  for (const [param, field] of Object.entries(textFields)) {
    const v = g(param); if (v) out = out.filter((p) => txt(p[field]).includes(txt(v)));
  }
  const numFields = { amount: 'amount', age: 'age', pd: 'pd', rpd: 'rpd', lpd: 'lpd' };
  for (const [param, field] of Object.entries(numFields)) {
    const min = g(param + 'Min'), max = g(param + 'Max');
    if (min !== '' || max !== '') out = out.filter((p) => inRange(p[field], min, max));
  }
  const phMin = g('phMin'), phMax = g('phMax');
  if (phMin !== '' || phMax !== '') out = out.filter((p) => inRange(p.phR, phMin, phMax) || inRange(p.phL, phMin, phMax));
  const s = txt(q.search);
  if (s) out = out.filter((p) => [p.customerName, p.phone, p.gender, p.school, p.source, p.sourceDetail, p.frame, p.model, p.lens, p.sales, p.doctor, p.company, p.category, p.sphR, p.sphL, p.remark].join(' ').toLowerCase().includes(s));
  return out;
}

app.get('/api/prescriptions', (req, res) => {
  const cmap = buildCustMap();
  let list = db.prescriptions.map((p) => enrichPrescription(p, cmap));
  list = filterPrescriptions(list, req.query);
  list.sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || '').localeCompare(a.createdAt || ''));
  paginate(list, req, res);
});

app.post('/api/prescriptions', (req, res) => {
  const b = req.body || {};
  if (!b.customerId && !b.customerName) return res.status(400).json({ error: '请选择客户或填写客户姓名' });
  let customerId = b.customerId;
  if (!customerId) {
    const c = {
      id: uid('c_'), name: b.customerName, gender: b.gender || '', age: b.age || '', phone: b.phone || '',
      school: b.school || '', source: b.source || '', sourceDetail: b.sourceDetail || '', remark: '',
      createdAt: new Date().toISOString(),
    };
    db.customers.push(c); customerId = c.id;
  }
  const amount = Number(b.amount || 0);
  const p = {
    id: uid('p_'), customerId, date: b.date || todayISO(), amount,
    doctor: b.doctor || '', sales: b.sales || '', maker: b.maker || '', company: b.company || '',
    category: b.category || '', frame: b.frame || '', model: b.model || '', lens: b.lens || '',
    sphR: b.sphR || '', sphL: b.sphL || '', pd: b.pd || '', rpd: b.rpd || '', lpd: b.lpd || '',
    phR: b.phR || '', phL: b.phL || '',
    productType: b.productType || '', discardCycle: b.discardCycle || '',
    remark: b.remark || '', payMethod: b.payMethod || '现金', memberId: b.memberId || '',
    createdAt: new Date().toISOString(),
  };
  db.prescriptions.push(p);

  // ---- 会员联动：优惠券 / 活动 / 累计消费 / 积分 / 储值扣款 / 次卡核销 ----
  const memberId = b.memberId || (db.members.find((m) => m.customerId === customerId) || {}).id;
  let discountTotal = 0; const applied = [];
  if (memberId) {
    const m = memberById(memberId);
    if (m) {
      p.memberId = m.id;
      // 1) 优惠券
      if (b.couponGrantId) {
        const hit = applicableCoupons(memberId, amount, b.category || '').find((x) => x.id === b.couponGrantId);
        const g = db.couponGrants.find((x) => x.id === b.couponGrantId && x.memberId === memberId);
        if (hit && g) {
          discountTotal = round2(discountTotal + hit.discount);
          applied.push('券 ' + hit.coupon.name + ' -¥' + hit.discount);
          g.status = '已使用'; g.usedAt = todayISO();
        }
      }
      // 2) 配镜满减活动
      const act = activeActivities('配镜满减').find((a) => amount >= (a.threshold || 0) && (!a.scopeCategory || a.scopeCategory === (b.category || '')) && (!a.memberLevel || a.memberLevel === m.level));
      if (act && (act.reward || 0) > 0) {
        discountTotal = round2(discountTotal + act.reward);
        applied.push('活动 ' + act.name + ' -¥' + act.reward);
        p.activityId = act.id;
      }
      discountTotal = Math.min(discountTotal, amount);
      const payAmount = round2(amount - discountTotal);
      p.discount = discountTotal; p.payAmount = payAmount; p.discountNote = applied.join('；');

      // 3) 积分（含双倍积分活动）
      const dbl = activeActivities('双倍积分').find((a) => payAmount >= (a.threshold || 0));
      const mul = dbl ? (dbl.multiplier || 2) : 1;
      const earned = Math.floor(payAmount * (db.settings.pointsPerYuan || 1) * mul);
      if (dbl) applied.push('双倍积分 x' + mul);

      // 4) 储值扣款（不超过实收与余额）
      const useBalance = Math.max(0, Math.min(round2(b.useBalance || 0), m.balance || 0, payAmount));
      memberTxn(m.id, { type: '消费', amount: -useBalance, points: earned, refId: p.id, activityId: p.activityId, remark: '配镜消费 ¥' + payAmount + (discountTotal ? '（优惠 ¥' + discountTotal + '）' : '') });
      m.totalSpend = round2((m.totalSpend || 0) + payAmount);
      m.orderCount = (m.orderCount || 0) + 1;
      // 5) 次卡核销
      if (b.useCardId) {
        const card = db.memberCards.find((c) => c.id === b.useCardId && c.memberId === m.id);
        if (card && card.usedTimes < card.totalTimes) {
          card.usedTimes += 1;
          card.status = card.usedTimes >= card.totalTimes ? '已用完' : '使用中';
          memberTxn(m.id, { type: '核销', amount: 0, points: 0, cardId: card.id, refId: p.id, remark: '核销 ' + card.name });
        }
      }
      applyLevel(m);
    }
  }
  if (p.payAmount == null) { p.discount = 0; p.payAmount = amount; }
  saveDB(); res.json(enrichPrescription(p));
});

app.put('/api/prescriptions/:id', (req, res) => {
  const p = db.prescriptions.find((x) => x.id === req.params.id);
  if (!p) return res.status(404).json({ error: '记录不存在' });
  const b = req.body || {};
  ['date', 'amount', 'doctor', 'sales', 'maker', 'company', 'category', 'frame', 'model', 'lens', 'sphR', 'sphL', 'pd', 'rpd', 'lpd', 'phR', 'phL', 'productType', 'discardCycle', 'remark'].forEach((k) => {
    if (b[k] !== undefined) p[k] = k === 'amount' ? Number(b[k] || 0) : b[k];
  });
  saveDB(); res.json(enrichPrescription(p));
});

app.delete('/api/prescriptions/:id', (req, res) => {
  const idx = db.prescriptions.findIndex((p) => p.id === req.params.id);
  if (idx < 0) return res.status(404).json({ error: '记录不存在' });
  db.prescriptions.splice(idx, 1); saveDB(); res.json({ ok: true });
});

/* 批量删除配镜记录（与单条删除一致：不回滚会员联动，删前请确认） */
app.post('/api/prescriptions/batch-delete', requireCrmPermission('manage.bulk'), (req, res) => {
  const ids = Array.isArray(req.body && req.body.ids) ? req.body.ids : [];
  if (!ids.length) return res.status(400).json({ error: '请先勾选要删除的记录' });
  const set = new Set(ids);
  const before = db.prescriptions.length;
  db.prescriptions = db.prescriptions.filter((p) => !set.has(p.id));
  saveDB(); res.json({ ok: true, deleted: before - db.prescriptions.length });
});

app.get('/api/staff', (req, res) => res.json(db.staff));
app.post('/api/staff', requireCrmPermission('manage.staff'), (req, res) => {
  const b = req.body || {};
  if (!b.name) return res.status(400).json({ error: '姓名必填' });
  const s = { id: uid('s_'), name: b.name, role: b.role || '销售', phone: b.phone || '', active: b.active !== false };
  db.staff.push(s); saveDB(); res.json(s);
});
app.put('/api/staff/:id', requireCrmPermission('manage.staff'), (req, res) => {
  const s = db.staff.find((x) => x.id === req.params.id);
  if (!s) return res.status(404).json({ error: '员工不存在' });
  Object.assign(s, req.body || {}); saveDB(); res.json(s);
});
app.delete('/api/staff/:id', requireCrmPermission('manage.staff'), (req, res) => {
  const idx = db.staff.findIndex((x) => x.id === req.params.id);
  if (idx < 0) return res.status(404).json({ error: '员工不存在' });
  db.staff.splice(idx, 1); saveDB(); res.json({ ok: true });
});

app.put('/api/settings', requireCrmPermission('manage.settings'), (req, res) => {
  const b = req.body || {};
  const { auth, ...safe } = b;
  db.settings = { ...db.settings, ...safe }; saveDB(); res.json(publicSettings());
});

/* ---------------- Excel 导入导出 ---------------- */
const COLUMNS = ['备注', '日期', '姓名', '性别', '年龄', '电话', '学校', '来源', '来源明细', '金额', '医生', '销售', '制作', '公司', '分类方式', '框/产品', '型号', '片', '度数R', '度数L', '瞳距', 'RPD', 'LPD', '瞳高R', '瞳高L', '产品类型', '抛弃周期'];

function excelDate(v) {
  if (v instanceof Date) return `${v.getUTCFullYear()}-${pad(v.getUTCMonth() + 1)}-${pad(v.getUTCDate())}`;
  if (typeof v === 'number' && v > 20000) return serialToDate(v);
  const s = String(v || '').trim();
  if (!s) return todayISO();
  const m = s.match(/(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/);
  if (m) return `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  const d = new Date(s);
  if (!isNaN(d.getTime())) return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return todayISO();
}
/** Excel 序列号 -> YYYY-MM-DD（1900 日期系统） */
function serialToDate(n) {
  const ms = Math.round((Number(n) - 25569) * 86400 * 1000);
  const d = new Date(ms);
  if (isNaN(d.getTime())) return todayISO();
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}
/** 单元格值 -> 纯文本（处理日期、富文本、公式、链接） */
function cellText(v) {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return `${v.getUTCFullYear()}-${pad(v.getUTCMonth() + 1)}-${pad(v.getUTCDate())}`;
  if (typeof v === 'object') {
    if (v.error) return '';
    if (v.result !== undefined) return cellText(v.result);
    if (v.richText) return v.richText.map((r) => r.text).join('');
    if (v.hyperlink) return cellText(v.text || v.hyperlink);
    if (v.text !== undefined) return String(v.text);
    return '';
  }
  return String(v);
}
/** 'YYYY-MM-DD' -> UTC Date（避免时区偏移） */
function toUTCDate(s) {
  const m = String(s || '').match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (!m) return null;
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
}
/** 读取 Excel 首表为对象数组（首行表头） */
async function readExcelRows(buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  const ws = wb.worksheets[0];
  if (!ws) return [];
  const headers = [];
  // 表头规范化：去掉换行/空格（原表常见「分类\n方式」「来源\n明细」「金额 」），避免列识别失败
  ws.getRow(1).eachCell({ includeEmpty: true }, (cell, col) => { headers[col] = cellText(cell.value).replace(/\s+/g, ''); });
  const maxCol = headers.length - 1;
  const rows = [];
  for (let r = 2; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const obj = {};
    let any = false;
    for (let c = 1; c <= maxCol; c++) {
      const h = headers[c]; if (!h) continue;
      const raw = row.getCell(c).value;
      let val;
      if (h === '日期' && typeof raw === 'number') val = serialToDate(raw);
      else if (typeof raw === 'number') val = raw;
      else val = cellText(raw);
      obj[h] = val;
      if (val !== '' && val != null) any = true;
    }
    if (any) rows.push(obj);
  }
  return rows;
}
/** 生成 Excel 工作簿（首行表头 + 数据行） */
async function buildWorkbook(rows, sheetName, cols) {
  const COLS = (cols && cols.length) ? cols : COLUMNS;
  const DATE_COLS = new Set(['日期', '建档日期', '最近配镜']);
  const AMOUNT_COLS = new Set(['金额', '累计金额']);
  const wb = new ExcelJS.Workbook();
  wb.creator = '配镜 CRM';
  const ws = wb.addWorksheet(sheetName || '配镜记录');
  ws.columns = COLS.map((c) => ({ header: c, width: Math.max(10, c.length * 2 + 4) }));
  const head = ws.getRow(1);
  head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  head.alignment = { horizontal: 'center', vertical: 'middle' };
  head.height = 24;
  head.eachCell((cell) => { cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F4E78' } }; cell.border = { top: { style: 'thin' }, left: { style: 'thin' }, bottom: { style: 'thin' }, right: { style: 'thin' } }; });
  COLS.forEach((c, i) => {
    if (DATE_COLS.has(c)) ws.getColumn(i + 1).numFmt = 'yyyy-mm-dd';
    if (AMOUNT_COLS.has(c)) ws.getColumn(i + 1).numFmt = '¥#,##0.00';
  });
  (rows || []).forEach((r) => {
    const vals = COLS.map((c) => {
      let v = r[c];
      if (DATE_COLS.has(c)) { const d = toUTCDate(v); return d || (v || ''); }
      if (AMOUNT_COLS.has(c)) return Number(v || 0);
      if (v === null || v === undefined) return '';
      return v;
    });
    const row = ws.addRow(vals);
    row.eachCell((cell) => { cell.border = { top: { style: 'thin' }, left: { style: 'thin' }, bottom: { style: 'thin' }, right: { style: 'thin' } }; });
  });
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  // Excel 自动筛选：表头全列启用，导出后可直接在 Excel 里按列筛选
  const colLetter = (n) => { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };
  ws.autoFilter = { from: 'A1', to: colLetter(COLS.length) + '1' };
  return wb;
}

app.post('/api/import', upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: '请选择 Excel 文件' });
  try {
    const rows = await readExcelRows(req.file.buffer);
    if (!rows.length) return res.status(400).json({ error: 'Excel 中没有数据行' });

    let createdCustomers = 0;
    let createdOrders = 0;
    const errors = [];

    rows.forEach((row, i) => {
      const get = (name) => row[name] !== undefined ? row[name] : '';
      const name = String(get('姓名') || '').trim();
      if (!name) { errors.push(`第 ${i + 2} 行：姓名为空，已跳过`); return; }
      const phone = normalizePhone(get('电话'));
      const date = excelDate(get('日期'));
      const amount = Number(String(get('金额')).replace(/[^\d.-]/g, '')) || 0;

      let c = null;
      if (phone) c = db.customers.find((x) => normalizePhone(x.phone) === phone);
      // 无电话时按「姓名 + 学校」匹配，避免同一客户多行导入被拆成多个档案
      if (!c) {
        const school = String(get('学校') || '').trim();
        c = db.customers.find((x) => x.name === name && !normalizePhone(x.phone) && (!school || !x.school || String(x.school).trim() === school));
      }
      if (!c) {
        c = {
          id: uid('c_'), name, gender: String(get('性别') || ''), age: get('年龄') || '', phone,
          school: String(get('学校') || ''), source: String(get('来源') || ''), sourceDetail: String(get('来源明细') || ''),
          remark: '', createdAt: new Date().toISOString(),
        };
        db.customers.push(c); createdCustomers++;
      } else {
        if (!c.school && get('学校')) c.school = String(get('学校'));
        if (!c.source && get('来源')) c.source = String(get('来源'));
      }

      // 验光数据：兼容单列「瞳高」、组合瞳距「RPD/LPD/瞳高」、RPD/LPD 列混入非数值
      let pd = String(get('瞳距') || ''), rpd = String(get('RPD') || ''), lpd = String(get('LPD') || '');
      let phR = String(get('瞳高R') || get('瞳高') || ''), phL = String(get('瞳高L') || '');
      const num = (s) => /^\d+(\.\d+)?$/.test(String(s).trim());
      if (pd.includes('/')) {
        const parts = pd.split('/').map((s) => s.trim()).filter(Boolean);
        if (parts.length === 3 && parts.every(num)) { if (!rpd) rpd = parts[0]; if (!lpd) lpd = parts[1]; if (!phR) phR = parts[2]; pd = ''; }
        else if (parts.length === 2 && parts.every(num)) { if (!rpd) rpd = parts[0]; if (!lpd) lpd = parts[1]; pd = ''; }
      }
      if (rpd && !num(rpd)) rpd = '';
      if (lpd && !num(lpd)) lpd = '';
      db.prescriptions.push({
        id: uid('p_'), customerId: c.id, date, amount,
        doctor: String(get('医生') || ''), sales: String(get('销售') || ''), maker: String(get('制作') || ''),
        company: String(get('公司') || ''), category: String(get('分类方式') || ''),
        frame: String(get('框/产品') || get('框') || ''), model: String(get('型号') || ''), lens: String(get('片') || ''),
        sphR: String(get('度数R') || ''), sphL: String(get('度数L') || ''),
        pd, rpd, lpd, phR, phL,
        productType: String(get('产品类型') || ''), discardCycle: String(get('抛弃周期') || ''),
        remark: String(get('备注') || ''), createdAt: new Date().toISOString(),
      });
      createdOrders++;
    });

    saveDB();
    res.json({ ok: true, rows: rows.length, createdCustomers, createdOrders, errors });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: '导入失败：' + e.message });
  }
});

/* ---------------- 数据维护：备份 / 清空演示数据 ---------------- */
function localStamp() {
  const d = cnNow();
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`;
}

app.get('/api/backup', requireCrmPermission('data.backup'), (req, res) => {
  const tenantId = tenantStore.currentTenantId();
  try {
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent('配镜CRM备份_' + localStamp() + '.json')}`);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    tenantStore.flushTenant(tenantId);
    res.send(fs.readFileSync(tenantStore.dbFileForTenant(tenantId)));
  } catch (e) {
    res.status(500).json({ error: '备份失败' });
  }
});

app.post('/api/admin/clear-demo', requireCrmPermission('manage.clear'), (req, res) => {
  const tenantId = tenantStore.currentTenantId();
  try {
    const dir = tenantStore.backupDirForTenant(tenantId);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const backup = path.join(dir, `db-${localStamp()}.json`);
    tenantStore.flushTenant(tenantId);
    fs.copyFileSync(tenantStore.dbFileForTenant(tenantId), backup);
    const scope = (req.body && req.body.scope) === 'all' ? 'all' : 'business';
    db.customers = [];
    db.prescriptions = [];
    db.members = [];
    db.memberCards = [];
    db.memberTxns = [];
    db.couponGrants = [];
    db.followUps = [];
    db.refractiveRecords = [];
    db.families = [];
    db.referralRewards = [];
    if (scope === 'all') {
      db.staff = [];
      db.coupons = [];
      db.activities = [];
    }
    _cacheEpoch++; // 清空后使随访建议/生命周期/RFM/LTV 缓存立即失效
    tenantStore.flushTenant(tenantId);
    res.json({ ok: true, scope, backup: path.basename(backup), ...(DEPLOY_MODE === 'standalone' ? { backupPath: backup } : {}) });
  } catch (e) {
    console.error('清空失败', e && e.code ? e.code : 'internal');
    res.status(500).json({ error: '清空失败' });
  }
});

app.get('/api/export', async (req, res) => {
  const cmap = buildCustMap();
  let list = db.prescriptions.map((p) => enrichPrescription(p, cmap));
  list = filterPrescriptions(list, req.query);
  list.sort((a, b) => (a.date || '').localeCompare(b.date || ''));
  const data = list.map((p) => ({
    '备注': p.remark || '', '日期': p.date || '', '姓名': p.customerName, '性别': p.gender, '年龄': p.age,
    '电话': p.phone, '学校': p.school, '来源': p.source, '来源明细': p.sourceDetail, '金额': p.amount,
    '医生': p.doctor, '销售': p.sales, '制作': p.maker, '公司': p.company, '分类方式': p.category,
    '框/产品': p.frame, '型号': p.model, '片': p.lens, '度数R': p.sphR, '度数L': p.sphL,
    '瞳距': p.pd, 'RPD': p.rpd, 'LPD': p.lpd, '瞳高R': p.phR || '', '瞳高L': p.phL || '',
    '产品类型': p.productType || '', '抛弃周期': p.discardCycle || '',
  }));
  try {
    const ws = await buildWorkbook(data, '配镜记录');
    const buf = await ws.xlsx.writeBuffer();
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent('配镜记录导出_' + todayISO() + '.xlsx')}`);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.send(Buffer.from(buf));
  } catch (e) { console.error('导出失败', e); res.status(500).json({ error: '导出失败：' + e.message }); }
});

app.get('/api/template', async (req, res) => {
  try {
    const ws = await buildWorkbook([], '配镜记录');
    const buf = await ws.xlsx.writeBuffer();
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent('配镜记录_导入模板.xlsx')}`);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.send(Buffer.from(buf));
  } catch (e) { console.error('模板生成失败', e); res.status(500).json({ error: '模板生成失败：' + e.message }); }
});

app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    try { tenantStore.flushAll(); } catch (_) { /* 退出前尽力落盘 */ }
    process.exit(0);
  });
}

app.listen(PORT, () => {
  console.log(`\n  配镜 CRM 已启动：http://localhost:${PORT}（模式：${DEPLOY_MODE}，版本：${APP_VERSION}）\n`);
});
