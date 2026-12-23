/* 配镜 CRM 前端 */
const state = {
  settings: { shopName: '明视眼镜', sources: [], categories: [], staffRoles: [] },
  lanUrls: [],
  stats: null,
  recent: [],
  customers: [],
  prescriptions: [],
  staff: [],
  members: [],
  memberReport: null,
  memberLevels: [],
  memberFilter: { search: '', level: '' },
};

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
let _bootCache = null; // 首次启动已取过 bootstrap，工作台复用一次，避免重复请求
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
const money = (n) => '¥' + Number(n || 0).toLocaleString('zh-CN', { maximumFractionDigits: 0 });
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const monthStart = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`; };

/* 会话走服务端 HttpOnly Cookie（oc_session），前端不再保存/拼接任何 token */
state.mode = 'standalone';
const authUrl = (u) => u;
function handleUnauthorized(data, message) {
  const mode = (data && data.mode) || state.mode || 'standalone';
  if (mode === 'cloud') {
    state.mode = 'cloud';
    showCloudReentry(message || '请使用万象账号登录，或从万象市集重新打开「眼镜店 CRM · 行业版」。');
    return;
  }
  showLogin(message || '登录已失效（服务重启或超时），请重新登录');
}

async function api(url, opts = {}) {
  opts.credentials = 'same-origin';
  const res = await fetch(url, opts);
  if (res.status === 401) {
    let data = null;
    try { data = await res.clone().json(); } catch (e) { /* 非 JSON 401 */ }
    handleUnauthorized(data, '');
    const err = new Error(''); err.silent = true; // 静默：只弹登录/重新打开提示，不报错
    throw err;
  }
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? await res.json() : await res.text();
  if (!res.ok) throw new Error((data && data.error) || '请求失败');
  return data;
}

/* 云模式：不提供门店密码登录框；浏览器可直接走万象账号 OIDC 登录，也可从万象市集打开 */
function showCloudReentry(message) {
  const root = $('#modalRoot');
  if (!root) return;
  root.innerHTML = `
    <div class="modal-mask" data-cloud-reentry>
      <div class="modal narrow">
        <div class="modal-head"><div><div class="modal-title">眼镜店 CRM · 行业版</div><div class="modal-sub">登录眼镜店 CRM</div></div></div>
        <div class="modal-body">
          <div class="hint" style="margin-top:8px;line-height:1.7">${esc(message || '请使用万象账号登录，或从万象市集选择组织后打开「眼镜店 CRM · 行业版」。')}</div>
        </div>
        <div class="modal-foot" style="flex-direction:column;gap:8px">
          <button class="btn primary" id="cloudLoginBtn" style="width:100%">使用万象账号登录</button>
          <button class="btn" id="cloudReopenBtn" style="width:100%">重新加载</button>
        </div>
      </div>
    </div>`;
  const loginBtn = $('#cloudLoginBtn', root);
  if (loginBtn) loginBtn.onclick = () => {
    const next = location.pathname + location.search + location.hash;
    location.href = '/api/kaypal/login?returnTo=' + encodeURIComponent(next || '/');
  };
  const btn = $('#cloudReopenBtn', root);
  if (btn) btn.onclick = () => location.reload();
}

/* ---------------- 登录 / 改密码 ---------------- */
/* 云模式：显示当前组织/用户/CRM 角色；隐藏密码相关入口（standalone 保持原样） */
function applyContext(ctx) {
  const c = ctx || {};
  const cp = $('#btnChangePwd'), st = $('#btnSettings');
  if (c.mode === 'cloud') {
    state.mode = 'cloud';
    if (cp) cp.style.display = 'none';
    if (st && c.permissions && c.permissions.manage === false) st.style.display = 'none';
    if (c.shopName) { state.settings.shopName = c.shopName; $('#shopName').textContent = c.shopName; }
    const roleNames = { owner: '店主', store_manager: '店长', staff: '员工' };
    const u = c.user || {};
    let badge = $('#ctxUserBadge');
    if (!badge) {
      badge = document.createElement('span');
      badge.id = 'ctxUserBadge';
      badge.className = 'tag gray';
      const top = document.querySelector('.top-actions');
      if (top) top.insertBefore(badge, top.querySelector('#topActions') || top.firstChild);
    }
    badge.textContent = `${u.displayName || ''}${u.crmRole ? ' · ' + (roleNames[u.crmRole] || u.crmRole) : ''}`;
  } else {
    state.mode = 'standalone';
    if (cp) cp.style.display = '';
    if (st) st.style.display = '';
  }
}
/* 拉取门店设置 + 首屏数据（初始化与重新登录后都要调用，避免登录后来源/分类等下拉为空） */
async function loadBoot() {
  const boot = await api('/api/bootstrap');
  _bootCache = boot;
  state.settings = boot.settings;
  state.lanUrls = boot.lanUrls || [];
  state.context = boot.context || null;
  applyContext(state.context);
  $('#shopName').textContent = boot.settings.shopName || '明视眼镜';
  document.title = `${boot.settings.shopName || '明视眼镜'} · 配镜客户管理`;
  return boot;
}
function showLogin(msg) {
  if (state.mode === 'cloud') { showCloudReentry(msg || '请使用万象账号登录，或从万象市集重新打开「眼镜店 CRM · 行业版」。'); return; }
  const root = $('#modalRoot');
  root.innerHTML = `
    <div class="modal-mask">
      <div class="modal narrow">
        <div class="modal-head"><div><div class="modal-title">登录 · 配镜客户管理</div><div class="modal-sub">请输入门店管理密码</div></div></div>
        <div class="modal-body">
          <div class="field"><label>密码</label><input class="input" id="loginPwd" type="password" placeholder="默认 admin123" style="width:100%"></div>
          <div class="hint" id="loginMsg" style="color:${msg ? 'var(--danger)' : '#94a3b8'};margin-top:8px">${msg || '首次登录默认密码 admin123，登录后请及时修改。'}</div>
        </div>
        <div class="modal-foot"><button class="btn primary" id="loginBtn" style="width:100%">登 录</button></div>
      </div>
    </div>`;
  const doLogin = async () => {
    const pwd = $('#loginPwd', root).value;
    try {
      const r = await fetch('/api/login', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pwd }) });
      const j = await r.json();
      if (!r.ok) { $('#loginMsg', root).textContent = j.error || '登录失败'; $('#loginMsg', root).style.color = 'var(--danger)'; return; }
      root.innerHTML = ''; // 会话由服务端 HttpOnly Cookie 承载，前端不保存 token
      if (j.mustChange) { toast('请先修改默认密码'); openChangePassword(true); }
      try { await loadBoot(); } catch (e) { if (!e || !e.silent) toast((e && e.message) || '加载门店设置失败', 'error'); return; }
      route();
    } catch (e) { $('#loginMsg', root).textContent = '网络错误'; }
  };
  $('#loginBtn', root).addEventListener('click', doLogin);
  $('#loginPwd', root).addEventListener('keydown', (e) => { if (e.key === 'Enter') doLogin(); });
  setTimeout(() => $('#loginPwd', root).focus(), 30);
}

function openChangePassword(force) {
  const { root, close } = openModal({
    title: '修改密码', subtitle: force ? '首次登录需修改默认密码' : '修改门店管理密码',
    body: `<div class="form-grid" style="grid-template-columns:1fr">
      <div class="field"><label>原密码</label><input class="input" id="cpOld" type="password" ${force ? 'value="admin123"' : ''}></div>
      <div class="field"><label>新密码（至少 6 位）</label><input class="input" id="cpNew" type="password"></div>
      <div class="field"><label>确认新密码</label><input class="input" id="cpNew2" type="password"></div>
    </div>`,
    footer: `${force ? '' : '<button class="btn" data-cancel>取消</button>'}<button class="btn primary" id="cpSave">保存</button>`,
    size: 'narrow',
  });
  if (!force) $('[data-cancel]', root).addEventListener('click', close);
  $('#cpSave', root).addEventListener('click', async () => {
    const o = $('#cpOld', root).value, n = $('#cpNew', root).value, n2 = $('#cpNew2', root).value;
    if (n !== n2) return toast('两次新密码不一致', 'error');
    try { await api('/api/changePassword', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ oldPassword: o, newPassword: n }) }); close(); toast('密码已修改'); }
    catch (e) { toast(e.message, 'error'); }
  });
}

function toast(msg, type = '') {
  if (!msg) return; // 空消息（如 401 静默降级）不弹提示
  const el = $('#toast');
  el.textContent = msg;
  el.className = 'toast show ' + type;
  clearTimeout(el._t);
  el._t = setTimeout(() => { el.className = 'toast ' + type; }, 2600);
}

function setHeader(title, subtitle) {
  $('#pageTitle').textContent = title;
  $('#pageSubtitle').textContent = subtitle;
}

function setNav(name) {
  $$('.nav a').forEach((a) => a.classList.toggle('active', a.dataset.nav === name));
}

/* ---------------- 模态框 ---------------- */
function openModal({ title, subtitle = '', body, footer = '', size = '' }) {
  const root = $('#modalRoot');
  root.innerHTML = `
    <div class="modal-mask">
      <div class="modal ${size}">
        <div class="modal-head">
          <div>
            <div class="modal-title">${esc(title)}</div>
            ${subtitle ? `<div class="modal-sub">${esc(subtitle)}</div>` : ''}
          </div>
          <button class="modal-close" data-close>×</button>
        </div>
        <div class="modal-body">${body}</div>
        ${footer ? `<div class="modal-foot">${footer}</div>` : ''}
      </div>
    </div>`;
  const mask = $('.modal-mask', root);
  const close = () => { root.innerHTML = ''; document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  mask.addEventListener('click', (e) => { if (e.target === mask) close(); });
  $('[data-close]', root).addEventListener('click', close);
  document.addEventListener('keydown', onKey);
  return { root, close };
}

/* ---------------- 路由 ---------------- */
const routes = {
  dashboard: { title: '工作台', sub: '今天的生意，一眼看清', render: renderDashboard },
  prescriptions: { title: '配镜记录', sub: '每一单配镜，都有完整处方', render: renderPrescriptions },
  customers: { title: '客户管理', sub: '客户档案与历史配镜记录', render: renderCustomers },
  ops: { title: '客户运营', sub: 'RFM 分层 · 沉睡唤醒 · 家庭账户', render: renderOps },
  members: { title: '会员管理', sub: '储值、次卡、积分与等级', render: renderMembers },
  marketing: { title: '营销活动', sub: '优惠券、充值赠送、满减活动', render: renderMarketing },
  followups: { title: '回访提醒', sub: '该回访的客户，一个不漏', render: renderFollowups },
  staff: { title: '员工管理', sub: '医生、销售、制作人员', render: renderStaff },
  knowledge: { title: '知识库同步', sub: '授权方圆知识库拉取 CRM 数据，自动同步并用 AI 分析', render: renderKnowledge },
  import: { title: '导入 / 导出', sub: '把原来的 Excel 平滑搬进来', render: renderImport },
};

async function route() {
  const name = (location.hash.replace('#/', '') || 'dashboard').split('?')[0];
  const r = routes[name] || routes.dashboard;
  if (name !== 'dashboard') _bootCache = null; // 只有首屏工作台复用启动缓存
  setNav(name);
  setHeader(r.title, r.sub);
  $('#topActions').innerHTML = '';
  $('#view').innerHTML = '<div class="empty">加载中…</div>';
  try {
    await r.render();
  } catch (e) {
    if (e && e.silent) return; // 401 已弹登录框，不再报错
    console.error(e);
    $('#view').innerHTML = `<div class="empty"><div class="big">⚠</div>${esc(e.message)}</div>`;
  }
}

/* ---------------- 工作台 ---------------- */
async function renderDashboard() {
  const bootReq = _bootCache ? Promise.resolve(_bootCache) : api('/api/bootstrap');
  const [boot, lc] = await Promise.all([bootReq, api('/api/lifecycle-stats')]);
  _bootCache = null;
  state.settings = boot.settings;
  state.lanUrls = boot.lanUrls || [];
  state.stats = boot.stats;
  state.recent = boot.recent;
  state.context = boot.context || state.context || null;
  applyContext(state.context);
  $('#shopName').textContent = state.settings.shopName || '明视眼镜';
  document.title = `${state.settings.shopName || '明视眼镜'} · 配镜客户管理`;

  const s = boot.stats;
  const maxDay = Math.max(1, ...s.days.map((d) => d.amount));
  const maxSource = Math.max(1, ...s.sourceDist.map((d) => d.value));
  const maxSales = Math.max(1, ...s.salesRank.map((d) => d.amount));

  $('#view').innerHTML = `
    <div class="grid stats">
      ${statCard('今日营业额', money(s.todayAmount), `${s.todayCount} 单`, 'accent')}
      ${statCard('本月营业额', money(s.monthAmount), `${s.monthCount} 单`, '')}
      ${statCard('会员 / 客户', (s.memberCount || 0) + ' / ' + s.totalCustomers, '会员 / 客户总数', 'teal')}
      ${statCard('本月客单价', money(s.avgOrder), '元 / 单', '')}
      <a href="#/followups" class="stat" style="display:block;${s.followupsDue ? 'border-color:#fcd34d' : ''}">
        <div class="stat-label">待回访客户</div>
        <div class="stat-value" style="color:${s.followupsDue ? '#d97706' : 'inherit'}">${s.followupsDue}<small></small></div>
        <div class="stat-foot">位 · 点击查看回访清单</div>
      </a>
    </div>

    <div class="panel" style="margin-bottom:18px">
      <div class="panel-head"><div><div class="panel-title">客户经营 · 全生命周期</div><div class="panel-sub">对齐院方家庭眼健康指标</div></div><a class="link" href="#/customers">客户分层 →</a></div>
      <div class="panel-body">
        <div class="grid stats" style="grid-template-columns:repeat(4,minmax(0,1fr))">
          ${statCard('节点复查完成率', (lc.reviewRate * 100).toFixed(0) + '%', `防控/OK镜 ${lc.reviewOnTime}/${lc.reviewDue} 按期`, 'accent')}
          ${statCard('复购率', (lc.repurchaseRate * 100).toFixed(0) + '%', '≥2 单客户占比', '')}
          ${statCard('沉睡+流失占比', (lc.sleepingRatio * 100).toFixed(0) + '%', '需唤醒', 'teal')}
          ${statCard('客户总数', lc.total, '人', '')}
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:12px">
          ${STAGES.map((st) => `<span class="tag ${STAGE_COLOR[st] || ''}">${st} ${lc.stageDist[st] || 0}</span>`).join('')}
        </div>
      </div>
    </div>

    <div class="grid two-col">
      <div class="panel">
        <div class="panel-head">
          <div><div class="panel-title">近 7 天营业额</div><div class="panel-sub">按开单日期统计</div></div>
          <span class="tag green">实时</span>
        </div>
        <div class="panel-body">
          <div class="bars">
            ${s.days.map((d) => `
              <div class="bar-wrap" title="${d.date}：${money(d.amount)} / ${d.count} 单">
                <div class="bar-val">${d.amount ? money(d.amount) : ''}</div>
                <div class="bar" style="height:${Math.max(4, (d.amount / maxDay) * 100)}%"></div>
                <div class="bar-label">${d.date}</div>
              </div>`).join('')}
          </div>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <div><div class="panel-title">客户来源</div><div class="panel-sub">客户档案渠道分布</div></div>
        </div>
        <div class="panel-body">
          ${s.sourceDist.length ? s.sourceDist.map((d) => `
            <div class="source-row">
              <div class="source-name" title="${esc(d.name)}">${esc(d.name)}</div>
              <div class="source-track"><div class="source-fill" style="width:${Math.max(3, (d.value / maxSource) * 100)}%"></div></div>
              <div class="source-val">${d.value} 人</div>
            </div>`).join('') : '<div class="empty">暂无客户数据</div>'}
        </div>
      </div>
    </div>

    <div class="grid two-col-2">
      <div class="panel">
        <div class="panel-head">
          <div><div class="panel-title">本月销售排行</div><div class="panel-sub">按销售额</div></div>
        </div>
        <div class="panel-body">
          ${s.salesRank.length ? `<div class="rank-list">${s.salesRank.map((d, i) => `
            <div class="rank-row">
              <div class="rank-no">${i + 1}</div>
              <div>
                <div class="rank-name">${esc(d.name)}</div>
                <div class="rank-bar"><span style="width:${Math.max(4, (d.amount / maxSales) * 100)}%"></span></div>
              </div>
              <div class="rank-val">${money(d.amount)}</div>
            </div>`).join('')}</div>` : '<div class="empty">本月还没有销售数据</div>'}
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <div><div class="panel-title">最近配镜</div><div class="panel-sub">最新 8 条记录</div></div>
          <a class="link" href="#/prescriptions">查看全部 →</a>
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>日期</th><th>客户</th><th>分类</th><th class="num">金额</th></tr></thead>
            <tbody>
              ${state.recent.length ? state.recent.map((p) => `
                <tr>
                  <td class="muted">${esc(p.date)}</td>
                  <td><span class="link" data-customer="${esc(p.customerId)}">${esc(p.customerName)}</span></td>
                  <td><span class="tag">${esc(p.category || '—')}</span></td>
                  <td class="num money">${money(p.amount)}</td>
                </tr>`).join('') : '<tr><td colspan="4"><div class="empty">还没有配镜记录</div></td></tr>'}
            </tbody>
          </table>
        </div>
      </div>
    </div>`;

  $$('[data-customer]').forEach((el) => el.addEventListener('click', () => showCustomer(el.dataset.customer)));
}

function statCard(label, value, foot, cls) {
  return `<div class="stat ${cls}">
    <div class="stat-label">${label}</div>
    <div class="stat-value">${value}<small>${foot ? '' : ''}</small></div>
    <div class="stat-foot">${foot || ''}</div>
  </div>`;
}

/* ---------------- 配镜记录 ---------------- */
const filter = {
  from: '', to: '', source: '', category: '', sales: '', search: '',
  name: '', gender: '', phone: '', school: '', sourceDetail: '', doctor: '', company: '', frame: '', model: '', lens: '', sphR: '', sphL: '', remark: '',
  amountMin: '', amountMax: '', ageMin: '', ageMax: '', pdMin: '', pdMax: '', rpdMin: '', rpdMax: '', lpdMin: '', lpdMax: '', phMin: '', phMax: '',
};
/* 高级筛选字段（文本=包含匹配，range=数值区间） */
const ADV_FILTERS = [
  { key: 'name', label: '姓名', type: 'text' }, { key: 'gender', label: '性别', type: 'text' },
  { key: 'phone', label: '电话', type: 'text' }, { key: 'school', label: '学校', type: 'text' },
  { key: 'sourceDetail', label: '来源明细', type: 'text' }, { key: 'doctor', label: '医生', type: 'text' },
  { key: 'company', label: '公司', type: 'text' }, { key: 'frame', label: '框/产品', type: 'text' },
  { key: 'model', label: '型号', type: 'text' }, { key: 'lens', label: '片', type: 'text' },
  { key: 'sphR', label: '度数R', type: 'text' }, { key: 'sphL', label: '度数L', type: 'text' },
  { key: 'remark', label: '备注', type: 'text' },
  { key: 'amount', label: '金额', type: 'range' }, { key: 'age', label: '年龄', type: 'range' },
  { key: 'pd', label: '瞳距', type: 'range' }, { key: 'rpd', label: 'RPD', type: 'range' },
  { key: 'lpd', label: 'LPD', type: 'range' }, { key: 'ph', label: '瞳高', type: 'range' },
];
function prescriptionExportUrl() {
  const p = new URLSearchParams(Object.fromEntries(Object.entries(filter).filter(([, v]) => v)));
  return '/api/export' + (p.toString() ? '?' + p.toString() : '');
}
const pPage = { page: 1, pageSize: 100, total: 0 };
const cPage = { page: 1, pageSize: 100, total: 0 };
/* 分页控件（服务端分页，避免一次渲染上万行） */
function pagerHtml(id, pg) {
  const pages = Math.max(1, Math.ceil(pg.total / pg.pageSize));
  return `<div style="display:flex;gap:8px;align-items:center;padding:10px 4px;flex-wrap:wrap">
    <button class="btn sm" id="${id}Prev" ${pg.page <= 1 ? 'disabled' : ''}>上一页</button>
    <span class="muted" style="font-size:12px">第 ${pg.page} / ${pages} 页 · 共 ${pg.total} 条</span>
    <button class="btn sm" id="${id}Next" ${pg.page >= pages ? 'disabled' : ''}>下一页</button>
  </div>`;
}
function bindPager(id, pg, onChange) {
  const pages = Math.max(1, Math.ceil(pg.total / pg.pageSize));
  const prev = $('#' + id + 'Prev'), next = $('#' + id + 'Next');
  if (prev) prev.onclick = () => { if (pg.page > 1) { pg.page--; onChange(); } };
  if (next) next.onclick = () => { if (pg.page < pages) { pg.page++; onChange(); } };
}

async function renderPrescriptions() {
  const params = new URLSearchParams(Object.fromEntries(Object.entries(filter).filter(([, v]) => v)));
  params.set('page', pPage.page); params.set('pageSize', pPage.pageSize);
  const [resp, custResp, staff, members] = await Promise.all([
    api('/api/prescriptions?' + params),
    api('/api/customers?pageSize=50'), // 性能：只取最近 50 位，表单内按需服务端搜索
    api('/api/staff'),
    api('/api/members'),
  ]);
  const list = resp.items || resp;
  pPage.total = resp.total != null ? resp.total : list.length;
  state.prescriptions = list;
  state.customers = custResp.items || custResp;
  state.customersTotal = custResp.total != null ? custResp.total : state.customers.length;
  state.staff = staff;
  state.members = members;

  const salesOptions = [...new Set([...staff.filter((s) => s.role === '销售').map((s) => s.name), ...list.map((p) => p.sales).filter(Boolean)])];
  const sources = state.settings.sources || [];
  const categories = state.settings.categories || [];

  $('#topActions').innerHTML = `
    <a class="btn" id="exportLink" href="${authUrl(prescriptionExportUrl())}">导出 Excel</a>
    <button class="btn primary" id="addPrescription">＋ 新增配镜记录</button>`;

  const advPanel = state._advOpen ? `<div class="toolbar" style="border-top:1px dashed var(--border);padding-top:12px;margin-top:4px">
    ${ADV_FILTERS.map((f) => f.type === 'text'
      ? `<div class="field"><label>${f.label}</label><input class="input" id="adv_${f.key}" value="${esc(filter[f.key])}" placeholder="包含"></div>`
      : `<div class="field"><label>${f.label}</label><div style="display:flex;gap:4px"><input class="input" id="adv_${f.key}Min" type="number" step="any" value="${esc(filter[f.key + 'Min'])}" placeholder="最小"><input class="input" id="adv_${f.key}Max" type="number" step="any" value="${esc(filter[f.key + 'Max'])}" placeholder="最大"></div></div>`).join('')}
  </div>` : '';

  $('#view').innerHTML = `
    <div class="panel">
      <div class="toolbar">
        <div class="field"><label>开始日期</label><input type="date" class="input" id="fFrom" value="${filter.from}"></div>
        <div class="field"><label>结束日期</label><input type="date" class="input" id="fTo" value="${filter.to}"></div>
        <div class="field"><label>来源</label><select class="select" id="fSource"><option value="">全部</option>${sources.map((s) => `<option ${filter.source === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select></div>
        <div class="field"><label>分类</label><select class="select" id="fCategory"><option value="">全部</option>${categories.map((s) => `<option ${filter.category === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select></div>
        <div class="field"><label>销售</label><select class="select" id="fSales"><option value="">全部</option>${salesOptions.map((s) => `<option ${filter.sales === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select></div>
        <div class="field"><label>搜索</label><input class="input search" id="fSearch" placeholder="全字段模糊搜索" value="${esc(filter.search)}"></div>
        <div class="spacer"></div>
        <button class="btn ghost" id="advToggle">${state._advOpen ? '收起筛选 ▲' : '高级筛选 ▼'}</button>
        <button class="btn danger" id="batchDelP" disabled>批量删除</button>
        <button class="btn ghost" id="resetFilter">重置</button>
      </div>
      ${advPanel}
      <div class="table-wrap">
        <table>
          <thead><tr>
            <th style="width:30px"><input type="checkbox" id="pCheckAll" title="全选当前列表"></th>
            <th>日期</th><th>客户</th><th>电话</th><th class="num">金额</th><th>分类</th>
            <th>框/产品</th><th>型号</th><th>度数R</th><th>度数L</th><th>瞳高R/L</th><th>销售</th><th>医生</th><th>操作</th>
          </tr></thead>
          <tbody id="pBody">${prescriptionRows(list)}</tbody>
        </table>
      </div>
      <div id="pPager">${pagerHtml('p', pPage)}</div>
    </div>`;

  const refresh = async () => {
    const q = new URLSearchParams(Object.fromEntries(Object.entries(filter).filter(([, v]) => v)));
    q.set('page', pPage.page); q.set('pageSize', pPage.pageSize);
    const r = await api('/api/prescriptions?' + q);
    const rows = r.items || r;
    pPage.total = r.total != null ? r.total : rows.length;
    state.prescriptions = rows;
    $('#pBody').innerHTML = prescriptionRows(rows);
    $('#pPager').innerHTML = pagerHtml('p', pPage);
    const ex = $('#exportLink'); if (ex) ex.href = authUrl(prescriptionExportUrl());
    bindPager('p', pPage, refresh);
    bindRowActions();
    bindPChecks();
  };
  const readFilters = () => {
    filter.from = $('#fFrom').value; filter.to = $('#fTo').value;
    filter.source = $('#fSource').value; filter.category = $('#fCategory').value;
    filter.sales = $('#fSales').value; filter.search = $('#fSearch').value.trim();
    ADV_FILTERS.forEach((f) => {
      if (f.type === 'text') { const el = $('#adv_' + f.key); if (el) filter[f.key] = el.value.trim(); }
      else { const mn = $('#adv_' + f.key + 'Min'), mx = $('#adv_' + f.key + 'Max'); if (mn) filter[f.key + 'Min'] = mn.value; if (mx) filter[f.key + 'Max'] = mx.value; }
    });
    pPage.page = 1;
    refresh();
  };
  ['fFrom', 'fTo', 'fSource', 'fCategory', 'fSales'].forEach((id) => $('#' + id).addEventListener('change', readFilters));
  let t; $('#fSearch').addEventListener('input', () => { clearTimeout(t); t = setTimeout(readFilters, 250); });
  let ta; ADV_FILTERS.forEach((f) => {
    const ids = f.type === 'text' ? ['adv_' + f.key] : ['adv_' + f.key + 'Min', 'adv_' + f.key + 'Max'];
    ids.forEach((id) => { const el = $('#' + id); if (el) el.addEventListener('input', () => { clearTimeout(ta); ta = setTimeout(readFilters, 300); }); });
  });
  $('#advToggle').addEventListener('click', () => { state._advOpen = !state._advOpen; renderPrescriptions(); });
  $('#resetFilter').addEventListener('click', () => {
    Object.keys(filter).forEach((k) => { filter[k] = ''; });
    pPage.page = 1;
    renderPrescriptions();
  });
  $('#addPrescription').addEventListener('click', () => openPrescriptionForm());
  bindPager('p', pPage, refresh);
  bindRowActions();

  // 批量删除：勾选状态跨筛选保留，删除前二次确认
  const pSelected = new Set();
  const batchBtn = $('#batchDelP');
  const checkAll = $('#pCheckAll');
  function syncBatchBtn() {
    batchBtn.disabled = !pSelected.size;
    batchBtn.textContent = pSelected.size ? `批量删除（${pSelected.size}）` : '批量删除';
    const boxes = $$('#pBody input[data-pcheck]');
    checkAll.checked = boxes.length > 0 && boxes.every((b) => b.checked);
  }
  function bindPChecks() {
    $$('#pBody input[data-pcheck]').forEach((b) => {
      b.checked = pSelected.has(b.dataset.pcheck);
      b.addEventListener('change', () => {
        if (b.checked) pSelected.add(b.dataset.pcheck); else pSelected.delete(b.dataset.pcheck);
        syncBatchBtn();
      });
    });
    syncBatchBtn();
  }
  checkAll.addEventListener('change', () => {
    $$('#pBody input[data-pcheck]').forEach((b) => {
      b.checked = checkAll.checked;
      if (checkAll.checked) pSelected.add(b.dataset.pcheck); else pSelected.delete(b.dataset.pcheck);
    });
    syncBatchBtn();
  });
  batchBtn.addEventListener('click', async () => {
    if (!pSelected.size) return;
    if (!confirm(`确定删除勾选的 ${pSelected.size} 条配镜记录？删除后不可恢复（会员积分/余额不会自动回滚）。`)) return;
    try {
      const r = await api('/api/prescriptions/batch-delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: [...pSelected] }) });
      pSelected.clear();
      toast(`已删除 ${r.deleted} 条记录`);
      route();
    } catch (e) { toast(e.message, 'error'); }
  });
  bindPChecks();
}

function prescriptionRows(list) {
  if (!list.length) return '<tr><td colspan="14"><div class="empty"><div class="big">◌</div>没有符合条件的记录</div></td></tr>';
  return list.map((p) => `
    <tr>
      <td><input type="checkbox" data-pcheck="${esc(p.id)}"></td>
      <td class="muted">${esc(p.date)}</td>
      <td><span class="link" data-customer="${esc(p.customerId)}">${esc(p.customerName)}</span></td>
      <td class="muted">${esc(p.phone || '—')}</td>
      <td class="num money">${money(p.amount)}</td>
      <td><span class="tag ${p.category === '隐形眼镜' ? 'green' : p.category === '功能镜片' ? 'orange' : ''}">${esc(p.category || '—')}</span></td>
      <td>${esc(p.frame || '—')}</td>
      <td class="muted">${esc(p.model || '—')}</td>
      <td class="muted">${esc(p.sphR || '—')}</td>
      <td class="muted">${esc(p.sphL || '—')}</td>
      <td class="muted">${p.phR && p.phL ? esc(p.phR + ' / ' + p.phL) : esc(p.phR || p.phL || '—')}</td>
      <td>${esc(p.sales || '—')}</td>
      <td class="muted">${esc(p.doctor || '—')}</td>
      <td><div class="actions">
        <button class="btn sm" data-edit="${esc(p.id)}">编辑</button>
        <button class="btn sm danger" data-del="${esc(p.id)}">删除</button>
      </div></td>
    </tr>`).join('');
}

function bindRowActions() {
  $$('[data-customer]').forEach((el) => el.addEventListener('click', () => showCustomer(el.dataset.customer)));
  $$('[data-edit]').forEach((el) => el.addEventListener('click', () => {
    const p = state.prescriptions.find((x) => x.id === el.dataset.edit);
    if (p) openPrescriptionForm(p);
  }));
  $$('[data-del]').forEach((el) => el.addEventListener('click', async () => {
    if (!confirm('确定删除这条配镜记录？')) return;
    try {
      await api('/api/prescriptions/' + el.dataset.del, { method: 'DELETE' });
      toast('已删除');
      route();
    } catch (e) { toast(e.message, 'error'); }
  }));
}

/* ---------------- 配镜表单 ---------------- */
function openPrescriptionForm(p = null) {
  const isEdit = !!p;
  let customers = (state.customers || []).slice();
  let customersTotal = state.customersTotal != null ? state.customersTotal : customers.length;
  const seenCustomers = new Map(customers.map((c) => [c.id, c]));
  const s = state.settings;
  const sources = s.sources || [];
  const categories = s.categories || [];
  const salesStaff = state.staff.filter((x) => x.role === '销售').map((x) => x.name);
  const doctorStaff = state.staff.filter((x) => x.role === '医生').map((x) => x.name);
  const makerStaff = state.staff.filter((x) => x.role === '制作').map((x) => x.name);
  const salesOptions = [...new Set([...salesStaff, p?.sales].filter(Boolean))];
  const doctorOptions = [...new Set([...doctorStaff, p?.doctor].filter(Boolean))];
  const makerOptions = [...new Set([...makerStaff, p?.maker].filter(Boolean))];

  const body = `
    <div class="form-section">
      <div class="section-title">客户信息</div>
      ${isEdit ? `
        <div class="customer-summary">
          <span>客户：<b>${esc(p.customerName)}</b></span>
          <span>电话：${esc(p.phone || '—')}</span>
          <span>来源：${esc(p.source || '—')}</span>
        </div>` : `
        <div class="customer-picker">
          <input class="input search" id="pCustomerSearch" placeholder="筛选老客户：姓名 / 电话 / 学校 / 来源" style="margin-bottom:8px">
          <select class="select" id="pCustomer">
            <option value="__new__">＋ 新客户（首次到店）</option>
            ${customers.map((c) => `<option value="${esc(c.id)}">${esc(c.name)} · ${esc(c.phone || '无电话')} · ${esc(c.source || '未填来源')}</option>`).join('')}
          </select>
          <div class="hint" id="pCustomerCount" style="margin-top:6px"></div>
        </div>
        <div id="pCustomerSummary" class="customer-summary" style="display:none"></div>
        <div id="pNewCustomerFields" class="form-grid">
          <div class="field"><label>姓名 *</label><input class="input" id="nName" placeholder="客户姓名"></div>
          <div class="field"><label>性别</label><select class="select" id="nGender"><option value="">请选择</option><option>男</option><option>女</option></select></div>
          <div class="field"><label>年龄</label><input class="input" id="nAge" type="number" min="0" max="120" placeholder="如 28"></div>
          <div class="field"><label>电话</label><input class="input" id="nPhone" placeholder="手机号"></div>
          <div class="field"><label>学校</label><input class="input" id="nSchool" placeholder="学生填学校"></div>
          <div class="field"><label>来源</label><select class="select" id="nSource"><option value="">请选择</option>${sources.map((x) => `<option>${esc(x)}</option>`).join('')}</select></div>
          <div class="field span-2"><label>来源明细</label><input class="input" id="nSourceDetail" placeholder="推荐人 / 活动 / 团购单号"></div>
        </div>`}
    </div>

    <div class="form-section">
      <div class="section-title">配镜信息</div>
      <div class="form-grid">
        <div class="field"><label>日期 *</label><input class="input" id="fDate" type="date" value="${esc(p?.date || today())}"></div>
        <div class="field"><label>分类方式</label><select class="select" id="fCat"><option value="">请选择</option>${categories.map((x) => `<option ${p?.category === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></div>
        <div class="field"><label>金额（元）</label><input class="input" id="fAmount" type="number" min="0" step="0.01" value="${esc(p?.amount ?? '')}" placeholder="0.00"></div>
        <div class="field"><label>支付方式</label><select class="select" id="pPayMethod">
          ${['现金', '微信', '支付宝', '储值'].map((x) => `<option ${p?.payMethod === x ? 'selected' : ''}>${x}</option>`).join('')}
        </select></div>
        <div class="field"><label>会员</label><select class="select" id="pMember">
          <option value="">非会员 / 不关联</option>
          ${(state.members || []).map((m) => `<option value="${esc(m.id)}" ${p?.memberId === m.id ? 'selected' : ''}>${esc(m.name)} · ${esc(m.levelName)} · 余额 ¥${Number(m.balance).toLocaleString()}</option>`).join('')}
        </select></div>
        <div class="field"><label>使用储值金额</label><input class="input" id="pUseBalance" type="number" min="0" step="0.01" placeholder="0.00"></div>
        <div class="field"><label>使用卡项</label><select class="select" id="pUseCard"><option value="">不使用卡项</option></select></div>
        <div class="field"><label>使用优惠券</label><select class="select" id="pCoupon"><option value="">不使用优惠券</option></select></div>
        <div class="field"><label>医生 / 验光师</label><input class="input" id="fDoctor" list="doctorList" value="${esc(p?.doctor || '')}" placeholder="姓名"><datalist id="doctorList">${doctorOptions.map((x) => `<option value="${esc(x)}">`).join('')}</datalist></div>
        <div class="field"><label>销售</label><input class="input" id="pSales" list="salesList" value="${esc(p?.sales || '')}" placeholder="姓名"><datalist id="salesList">${salesOptions.map((x) => `<option value="${esc(x)}">`).join('')}</datalist></div>
        <div class="field"><label>制作</label><input class="input" id="fMaker" list="makerList" value="${esc(p?.maker || '')}" placeholder="姓名"><datalist id="makerList">${makerOptions.map((x) => `<option value="${esc(x)}">`).join('')}</datalist></div>
        <div class="field"><label>公司</label><input class="input" id="fCompany" value="${esc(p?.company || '')}" placeholder="供货公司 / 品牌方"></div>
      </div>
      <div class="form-grid cols-product">
        <div class="field"><label>框 / 产品</label><input class="input" id="fFrame" value="${esc(p?.frame || '')}" placeholder="镜架品牌或产品"></div>
        <div class="field"><label>型号</label><input class="input" id="fModel" value="${esc(p?.model || '')}" placeholder="具体型号"></div>
        <div class="field"><label>片</label><input class="input" id="fLens" value="${esc(p?.lens || '')}" placeholder="折射率 / 膜层 / 类型"></div>
        <div class="field"><label>产品类型（驱动临床随访）</label><select class="select" id="fProductType"><option value="">自动推断</option>${['OK镜', '离焦防控镜', '普通框架', '隐形眼镜', '视训', '换框换片', '其他'].map((x) => `<option ${p?.productType === x ? 'selected' : ''}>${x}</option>`).join('')}</select></div>
        <div class="field"><label>隐形抛弃周期</label><select class="select" id="fDiscard"><option value="">不适用</option>${['月抛', '季抛', '半年抛', '年抛'].map((x) => `<option ${p?.discardCycle === x ? 'selected' : ''}>${x}</option>`).join('')}</select></div>
      </div>
    </div>

    <div class="form-section">
      <div class="section-title">验光数据</div>
      <div class="form-grid">
        <div class="field"><label>度数 R（右眼）<span class="req-star">*</span></label><input class="input req" id="fSphR" value="${esc(p?.sphR || '')}" placeholder="-3.50/-0.75×180"></div>
        <div class="field"><label>度数 L（左眼）<span class="req-star">*</span></label><input class="input req" id="fSphL" value="${esc(p?.sphL || '')}" placeholder="-3.25/-0.50×175"></div>
        <div class="field span-2"><label>备注<span class="req-star">*</span></label><input class="input req" id="fRemark" value="${esc(p?.remark || '')}" placeholder="售后 / 特殊要求 / 复购"></div>
      </div>
      <div class="form-grid cols-5">
        <div class="field"><label>瞳距 PD（mm）<span class="req-star">*</span></label><input class="input req" id="fPd" type="number" step="0.1" value="${esc(p?.pd || '')}" placeholder="62.5"></div>
        <div class="field"><label>RPD（mm）</label><input class="input" id="fRpd" type="number" step="0.1" value="${esc(p?.rpd || '')}" placeholder="31.5"></div>
        <div class="field"><label>LPD（mm）</label><input class="input" id="fLpd" type="number" step="0.1" value="${esc(p?.lpd || '')}" placeholder="31.0"></div>
        <div class="field"><label>瞳高 R（mm）<span class="req-star">*</span></label><input class="input req" id="fPhR" type="number" step="0.1" value="${esc(p?.phR || '')}" placeholder="右眼瞳高，如 20.5"></div>
        <div class="field"><label>瞳高 L（mm）<span class="req-star">*</span></label><input class="input req" id="fPhL" type="number" step="0.1" value="${esc(p?.phL || '')}" placeholder="左眼瞳高，如 20.0"></div>
      </div>
      <div class="hint">度数建议统一写成「球镜/柱镜×轴位」，例如 -3.50/-0.75×180；只有球镜时写 -2.00。</div>
      <div class="hint">带 <span class="req-star">*</span> 的是建议补充项（历史数据里这些字段最常空着），填了以后筛选/导出才能用上；空着也能保存。</div>
    </div>`;

  const { root, close } = openModal({
    title: isEdit ? '编辑配镜记录' : '新增配镜记录',
    subtitle: isEdit ? '修改后立即保存到客户档案' : '客户信息 + 配镜信息 + 验光数据',
    body,
    footer: `<button class="btn" data-cancel>取消</button><button class="btn primary" id="saveP">保存记录</button>`,
    size: 'wide',
  });

  const customerSelect = $('#pCustomer', root);
  const newFields = $('#pNewCustomerFields', root);
  const summary = $('#pCustomerSummary', root);

  // 会员联动：加载该会员的卡项、余额
  const memberSelect = $('#pMember', root);
  const useCardSelect = $('#pUseCard', root);
  const couponSelect = $('#pCoupon', root);
  const useBalanceInput = $('#pUseBalance', root);
  const paySelect = $('#pPayMethod', root);
  async function syncMember() {
    const mid = memberSelect ? memberSelect.value : '';
    if (!mid) {
      if (useCardSelect) useCardSelect.innerHTML = '<option value="">不使用卡项</option>';
      if (couponSelect) couponSelect.innerHTML = '<option value="">不使用优惠券</option>';
      if (useBalanceInput) useBalanceInput.value = '';
      return;
    }
    try {
      const m = await api('/api/members/' + mid);
      if (useCardSelect) {
        const usable = (m.cards || []).filter((c) => c.usedTimes < c.totalTimes);
        useCardSelect.innerHTML = '<option value="">不使用卡项</option>' + usable.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}（余 ${c.totalTimes - c.usedTimes} 次）</option>`).join('');
      }
      if (couponSelect) {
        const cs = await api('/api/members/' + mid + '/coupons');
        const usable = cs.filter((g) => g.status === '未使用' && !g.expired);
        couponSelect.innerHTML = '<option value="">不使用优惠券</option>' + usable.map((g) => `<option value="${esc(g.id)}">${esc(g.couponName)}（${g.type === '折扣' ? (Number(g.faceValue) * 10).toFixed(1) + ' 折' : '减 ' + g.faceValue + ' 元'}${g.threshold ? '，满 ' + g.threshold : ''}）</option>`).join('');
      }
      if (useBalanceInput) {
        useBalanceInput.value = '';
        useBalanceInput.placeholder = '余额 ¥' + Number(m.balance).toLocaleString() + '，可填抵扣金额';
      }
      if (paySelect && !paySelect.value) paySelect.value = '储值';
      toast('会员余额 ¥' + Number(m.balance).toLocaleString() + '，积分 ' + (m.points || 0) + '，' + m.levelName);
    } catch (e) { /* 忽略 */ }
  }
  if (memberSelect) { memberSelect.addEventListener('change', syncMember); syncMember(); }

  function updateCustomerMode() {
    if (!customerSelect) return;
    const isNew = customerSelect.value === '__new__';
    newFields.style.display = isNew ? '' : 'none';
    summary.style.display = isNew ? 'none' : 'flex';
    if (!isNew) {
      const c = seenCustomers.get(customerSelect.value);
      summary.innerHTML = c ? `<span>客户：<b>${esc(c.name)}</b></span><span>电话：${esc(c.phone || '—')}</span><span>历史消费：<b>${money(c.totalAmount)}</b>（${c.orderCount} 次）</span><span>来源：${esc(c.source || '—')}</span>` : '';
    }
  }
  // 老客户选择：初始只加载最近 50 位，输入关键字时服务端搜索（避免一次加载全部客户）
  const customerSearch = $('#pCustomerSearch', root);
  const customerCount = $('#pCustomerCount', root);
  function renderCustomerOptions() {
    if (!customerSelect) return;
    const keepId = customerSelect.value;
    const keep = keepId !== '__new__' ? seenCustomers.get(keepId) : null;
    const opts = keep && !customers.some((c) => c.id === keep.id) ? [keep, ...customers] : customers;
    customerSelect.innerHTML = '<option value="__new__">＋ 新客户（首次到店）</option>' + opts.map((c) => `<option value="${esc(c.id)}">${esc(c.name)} · ${esc(c.phone || '无电话')} · ${esc(c.source || '未填来源')}</option>`).join('');
    customerSelect.value = keepId;
    if (customerCount) {
      const q = (customerSearch ? customerSearch.value : '').trim();
      customerCount.textContent = q
        ? `筛选出 ${customersTotal} 位老客户${customersTotal > customers.length ? `，显示前 ${customers.length} 位，可继续输入缩小范围` : ''}`
        : `共 ${customersTotal} 位老客户，输入关键字搜索（当前显示最近 ${customers.length} 位）`;
    }
  }
  let custTimer = null;
  if (customerSearch) customerSearch.addEventListener('input', () => {
    clearTimeout(custTimer);
    const q = customerSearch.value.trim();
    custTimer = setTimeout(async () => {
      try {
        const r = await api('/api/customers?pageSize=50' + (q ? '&search=' + encodeURIComponent(q) : ''));
        customers = r.items || r;
        customersTotal = r.total != null ? r.total : customers.length;
        customers.forEach((c) => seenCustomers.set(c.id, c));
        renderCustomerOptions();
      } catch (e) { /* 忽略搜索失败 */ }
    }, 250);
  });
  if (customerSelect) {
    customerSelect.addEventListener('change', () => { updateCustomerMode(); fillFromLastOrder(); });
    renderCustomerOptions();
    updateCustomerMode();
  }

  /* 选老客户后自动带出「上一单」的验光/产品数据（只填空白项，可自行修改）——提升数据完整率又少打字 */
  const LAST_FIELDS = [['sphR', 'fSphR'], ['sphL', 'fSphL'], ['pd', 'fPd'], ['rpd', 'fRpd'], ['lpd', 'fLpd'], ['phR', 'fPhR'], ['phL', 'fPhL'], ['frame', 'fFrame'], ['model', 'fModel'], ['lens', 'fLens'], ['company', 'fCompany'], ['category', 'fCat']];
  let lastOrderFilled = false;
  async function fillFromLastOrder() {
    lastOrderFilled = false;
    if (isEdit || !customerSelect || customerSelect.value === '__new__') return;
    const cid = customerSelect.value;
    try {
      const detail = await api('/api/customers/' + cid);
      const ps = (detail.prescriptions || []).slice().sort((a, b) => (b.date || '').localeCompare(a.date || ''));
      const last = ps[0];
      if (!last) return;
      const filled = [];
      LAST_FIELDS.forEach(([key, id]) => {
        const el = $('#' + id, root);
        if (!el) return;
        const v = last[key];
        if (v === '' || v == null) return;
        if (String(el.value || '').trim() !== '') return;
        el.value = v; filled.push(el.closest('.field').querySelector('label').textContent.replace('*', '').trim());
      });
      if (filled.length) {
        lastOrderFilled = true;
        const tip = document.createElement('div');
        tip.className = 'tip-filled';
        tip.textContent = '已带出上次配镜（' + last.date + '）的：' + filled.join('、') + '，可修改';
        const sec = root.querySelectorAll('.form-section')[1];
        (sec || root).appendChild(tip);
      }
    } catch (e) { /* 忽略 */ }
  }
  if (customerSelect && customerSelect.value !== '__new__' && !isEdit) fillFromLastOrder();

  $('[data-cancel]', root).addEventListener('click', close);
  $('#saveP', root).addEventListener('click', async () => {
    const payload = {
      date: $('#fDate', root).value || today(),
      amount: Number($('#fAmount', root).value || 0),
      category: $('#fCat', root).value,
      company: $('#fCompany', root).value.trim(),
      frame: $('#fFrame', root).value.trim(),
      model: $('#fModel', root).value.trim(),
      lens: $('#fLens', root).value.trim(),
      doctor: $('#fDoctor', root).value.trim(),
      sales: $('#pSales', root).value.trim(),
      maker: $('#fMaker', root).value.trim(),
      remark: $('#fRemark', root).value.trim(),
      sphR: $('#fSphR', root).value.trim(),
      sphL: $('#fSphL', root).value.trim(),
      pd: $('#fPd', root).value,
      rpd: $('#fRpd', root).value,
      lpd: $('#fLpd', root).value,
      phR: $('#fPhR', root).value,
      phL: $('#fPhL', root).value,
      productType: $('#fProductType', root).value,
      discardCycle: $('#fDiscard', root).value,
      memberId: memberSelect ? memberSelect.value : '',
      payMethod: paySelect ? paySelect.value : '现金',
      useBalance: useBalanceInput ? Number(useBalanceInput.value || 0) : 0,
      useCardId: useCardSelect ? useCardSelect.value : '',
      couponGrantId: couponSelect ? couponSelect.value : '',
    };
    if (!isEdit) {
      if (customerSelect.value === '__new__') {
        const name = $('#nName', root).value.trim();
        if (!name) return toast('请填写新客户姓名', 'error');
        Object.assign(payload, {
          customerName: name,
          gender: $('#nGender', root).value,
          age: $('#nAge', root).value,
          phone: $('#nPhone', root).value.trim(),
          school: $('#nSchool', root).value.trim(),
          source: $('#nSource', root).value,
          sourceDetail: $('#nSourceDetail', root).value.trim(),
        });
      } else {
        payload.customerId = customerSelect.value;
      }
    }
    // 建议补充项未填 → 提醒一次（不阻断保存，避免拖慢录入）
    const missing = [];
    if (!payload.sphR) missing.push('度数R');
    if (!payload.sphL) missing.push('度数L');
    if (!payload.pd) missing.push('瞳距');
    if (!payload.phR && !payload.phL) missing.push('瞳高');
    if (!payload.remark) missing.push('备注');
    if (customerSelect && customerSelect.value === '__new__') {
      if (!$('#nSchool', root).value.trim()) missing.push('学校');
      if (!$('#nSourceDetail', root).value.trim()) missing.push('来源明细');
    }
    if (missing.length && !confirm('还有 ' + missing.length + ' 项没填：' + missing.join('、') + '。\n这些字段填上以后筛选、导出才能用上。\n仍然保存吗？')) return;
    try {
      if (isEdit) await api('/api/prescriptions/' + p.id, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      else await api('/api/prescriptions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      close();
      toast(isEdit ? '记录已更新' : '配镜记录已保存');
      route();
    } catch (e) { toast(e.message, 'error'); }
  });
}

/* ---------------- 客户管理 ---------------- */
const STAGE_COLOR = { '潜在': 'gray', '新客': 'green', '活跃': '', '沉睡': 'orange', '流失': 'orange', '忠诚': 'green' };
const STAGES = ['潜在', '新客', '活跃', '沉睡', '流失', '忠诚'];
/* 客户档案筛选（列表与导出共用同一套参数） */
const custFilter = {
  name: '', gender: '', phone: '', school: '', source: '', sourceDetail: '', remark: '',
  ageMin: '', ageMax: '', createdFrom: '', createdTo: '', lastDateFrom: '', lastDateTo: '',
};
const CUST_TEXT_FILTERS = [
  { key: 'name', label: '姓名' }, { key: 'gender', label: '性别' }, { key: 'phone', label: '电话' },
  { key: 'school', label: '学校' }, { key: 'source', label: '来源' },
  { key: 'sourceDetail', label: '来源明细' }, { key: 'remark', label: '备注' },
];

async function renderCustomers() {
  const q = state._customerSearch || '';
  const stage = state._customerStage || '';
  const rfm = state._customerRfm || '';
  const params = new URLSearchParams();
  if (q) params.set('search', q);
  if (stage) params.set('stage', stage);
  if (rfm) params.set('rfm', rfm);
  Object.entries(custFilter).forEach(([k, v]) => { if (v) params.set(k, v); });
  const exportUrl = '/api/customers/export' + (params.toString() ? '?' + params.toString() : '');
  params.set('page', cPage.page); params.set('pageSize', cPage.pageSize);
  const resp = await api('/api/customers?' + params);
  const list = resp.items || resp;
  cPage.total = resp.total != null ? resp.total : list.length;
  state.customers = list;
  state.customersTotal = cPage.total;
  $('#topActions').innerHTML = `<a class="btn" id="cExportLink" href="${authUrl(exportUrl)}">导出客户档案</a><button class="btn primary" id="addCustomer">＋ 新增客户</button>`;
  const custPanel = state._custAdvOpen ? `<div class="toolbar" style="border-top:1px dashed var(--border);padding-top:12px;margin-top:4px">
    ${CUST_TEXT_FILTERS.map((f) => `<div class="field"><label>${f.label}</label><input class="input" id="cadv_${f.key}" value="${esc(custFilter[f.key])}" placeholder="包含"></div>`).join('')}
    <div class="field"><label>年龄</label><div style="display:flex;gap:4px"><input class="input" id="cadv_ageMin" type="number" step="any" value="${esc(custFilter.ageMin)}" placeholder="最小"><input class="input" id="cadv_ageMax" type="number" step="any" value="${esc(custFilter.ageMax)}" placeholder="最大"></div></div>
    <div class="field"><label>建档日期</label><div style="display:flex;gap:4px"><input class="input" id="cadv_createdFrom" type="date" value="${esc(custFilter.createdFrom)}"><input class="input" id="cadv_createdTo" type="date" value="${esc(custFilter.createdTo)}"></div></div>
    <div class="field"><label>最近配镜</label><div style="display:flex;gap:4px"><input class="input" id="cadv_lastDateFrom" type="date" value="${esc(custFilter.lastDateFrom)}"><input class="input" id="cadv_lastDateTo" type="date" value="${esc(custFilter.lastDateTo)}"></div></div>
  </div>` : '';
  $('#view').innerHTML = `
    <div class="panel">
      <div class="toolbar">
        <div class="field"><label>搜索客户</label><input class="input search" id="cSearch" placeholder="姓名 / 电话 / 学校 / 来源" value="${esc(q)}"></div>
        <div class="field"><label>生命周期</label><select class="select" id="cStage"><option value="">全部</option>${STAGES.map((x) => `<option ${stage === x ? 'selected' : ''}>${x}</option>`).join('')}</select></div>
        <div class="field"><label>RFM 分层</label><select class="select" id="cRfm"><option value="">全部</option>${['重要价值', '重要发展', '重要保持', '重要挽留', '一般价值', '一般', '流失预警', '潜在'].map((x) => `<option ${rfm === x ? 'selected' : ''}>${x}</option>`).join('')}</select></div>
        <div class="spacer"></div>
        <button class="btn ghost" id="dupeBtn">重复客户合并</button>
        <button class="btn ghost" id="cAdvToggle">${state._custAdvOpen ? '收起筛选 ▲' : '高级筛选 ▼'}</button>
        <button class="btn danger" id="batchDelC" disabled>批量删除</button>
        <span class="tag gray">共 ${cPage.total} 位客户</span>
      </div>
      ${custPanel}
      <div class="table-wrap">
        <table>
          <thead><tr><th style="width:30px"><input type="checkbox" id="cCheckAll" title="全选当前列表"></th><th>姓名</th><th>阶段</th><th>RFM</th><th>性别</th><th>年龄</th><th>电话</th><th>学校</th><th>来源</th><th class="num">消费次数</th><th class="num">累计金额</th><th>最近配镜</th><th>操作</th></tr></thead>
          <tbody>
            ${list.length ? list.map((c) => `
              <tr>
                <td><input type="checkbox" data-ccheck="${esc(c.id)}"></td>
                <td><span class="link" data-customer="${esc(c.id)}">${esc(c.name)}</span></td>
                <td><span class="tag ${STAGE_COLOR[c.lifecycleStage] || ''}">${esc(c.lifecycleStage || '—')}</span></td>
                <td><span class="tag ${RFM_COLOR[c.rfm && c.rfm.segment] || ''}">${esc(c.rfm ? c.rfm.segment : '—')}</span></td>
                <td>${esc(c.gender || '—')}</td>
                <td>${esc(c.age || '—')}</td>
                <td class="muted">${esc(c.phone || '—')}</td>
                <td class="muted">${esc(c.school || '—')}</td>
                <td><span class="tag">${esc(c.source || '未填')}</span></td>
                <td class="num">${c.orderCount}</td>
                <td class="num money">${money(c.totalAmount)}</td>
                <td class="muted">${esc(c.lastDate || '—')}</td>
                <td><div class="actions">
                  <button class="btn sm" data-editc="${esc(c.id)}">编辑</button>
                  <button class="btn sm danger" data-delc="${esc(c.id)}">删除</button>
                </div></td>
              </tr>`).join('') : '<tr><td colspan="13"><div class="empty"><div class="big">☺</div>还没有客户，点右上角新增</div></td></tr>'}
          </tbody>
        </table>
      </div>
      <div id="cPager">${pagerHtml('c', cPage)}</div>
    </div>`;

  let t;
  $('#cSearch').addEventListener('input', (e) => {
    clearTimeout(t);
    t = setTimeout(() => { state._customerSearch = e.target.value.trim(); cPage.page = 1; renderCustomers(); }, 250);
  });
  $('#cStage').addEventListener('change', (e) => { state._customerStage = e.target.value; cPage.page = 1; renderCustomers(); });
  $('#cRfm').addEventListener('change', (e) => { state._customerRfm = e.target.value; cPage.page = 1; renderCustomers(); });
  $('#cAdvToggle').addEventListener('click', () => { state._custAdvOpen = !state._custAdvOpen; renderCustomers(); });
  $('#dupeBtn').addEventListener('click', () => openDuplicateMerge());
  let tc;
  const readCustFilters = () => {
    CUST_TEXT_FILTERS.forEach((f) => { const el = $('#cadv_' + f.key); if (el) custFilter[f.key] = el.value.trim(); });
    [['ageMin', 'cadv_ageMin'], ['ageMax', 'cadv_ageMax'], ['createdFrom', 'cadv_createdFrom'], ['createdTo', 'cadv_createdTo'], ['lastDateFrom', 'cadv_lastDateFrom'], ['lastDateTo', 'cadv_lastDateTo']]
      .forEach(([k, id]) => { const el = $('#' + id); if (el) custFilter[k] = el.value; });
    cPage.page = 1; renderCustomers();
  };
  if (state._custAdvOpen) {
    CUST_TEXT_FILTERS.forEach((f) => { const el = $('#cadv_' + f.key); if (el) el.addEventListener('input', () => { clearTimeout(tc); tc = setTimeout(readCustFilters, 250); }); });
    ['cadv_ageMin', 'cadv_ageMax', 'cadv_createdFrom', 'cadv_createdTo', 'cadv_lastDateFrom', 'cadv_lastDateTo'].forEach((id) => { const el = $('#' + id); if (el) el.addEventListener('change', readCustFilters); });
  }
  bindPager('c', cPage, renderCustomers);
  $('#addCustomer').addEventListener('click', () => openCustomerForm());
  $$('[data-customer]').forEach((el) => el.addEventListener('click', () => showCustomer(el.dataset.customer)));
  $$('[data-editc]').forEach((el) => el.addEventListener('click', () => {
    const c = list.find((x) => x.id === el.dataset.editc);
    if (c) openCustomerForm(c);
  }));
  $$('[data-delc]').forEach((el) => el.addEventListener('click', async () => {
    if (!confirm('确定删除该客户？')) return;
    try { await api('/api/customers/' + el.dataset.delc, { method: 'DELETE' }); toast('已删除'); renderCustomers(); }
    catch (e) { toast(e.message, 'error'); }
  }));

  // 批量删除客户：仍有配镜记录的客户会被后端跳过
  const cSelected = new Set();
  const batchBtn = $('#batchDelC');
  const checkAll = $('#cCheckAll');
  const syncBtn = () => {
    batchBtn.disabled = !cSelected.size;
    batchBtn.textContent = cSelected.size ? `批量删除（${cSelected.size}）` : '批量删除';
    const boxes = $$('input[data-ccheck]');
    checkAll.checked = boxes.length > 0 && boxes.every((b) => b.checked);
  };
  $$('input[data-ccheck]').forEach((b) => b.addEventListener('change', () => {
    if (b.checked) cSelected.add(b.dataset.ccheck); else cSelected.delete(b.dataset.ccheck);
    syncBtn();
  }));
  checkAll.addEventListener('change', () => {
    $$('input[data-ccheck]').forEach((b) => {
      b.checked = checkAll.checked;
      if (checkAll.checked) cSelected.add(b.dataset.ccheck); else cSelected.delete(b.dataset.ccheck);
    });
    syncBtn();
  });
  batchBtn.addEventListener('click', async () => {
    if (!cSelected.size) return;
    if (!confirm(`确定删除勾选的 ${cSelected.size} 位客户？还有配镜记录的客户会被自动跳过。`)) return;
    try {
      const r = await api('/api/customers/batch-delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: [...cSelected] }) });
      toast(`已删除 ${r.deleted} 位客户${r.skipped ? `，${r.skipped} 位因有配镜记录被跳过` : ''}`);
      renderCustomers();
    } catch (e) { toast(e.message, 'error'); }
  });
}

/* ---------------- 重复客户合并 ---------------- */
async function openDuplicateMerge() {
  let data;
  try { data = await api('/api/customers/duplicates'); } catch (e) { toast(e.message, 'error'); return; }
  const groups = data.groups || [];
  const body = groups.length ? `
    <div class="hint" style="margin-bottom:10px">共找出 <b>${groups.length}</b> 组疑似重复（同电话 / 同姓名+同性别+年龄相近 / 同姓名+同学校），涉及 <b>${data.total}</b> 位客户。每组选一位「保留」，其余档案的配镜单、会员余额、卡项、优惠券、回访、屈光记录、转介与家庭关系都会并入保留客户，被并档案删除。</div>
    ${groups.map((g) => `
      <div class="dupe-group" data-group="${esc(g.groupId)}">
        <div class="dupe-reasons">依据：${esc((g.reasons || []).join('；'))}</div>
        ${g.items.map((it) => `
          <label class="dupe-row">
            <input type="radio" class="radio" name="keep_${esc(g.groupId)}" value="${esc(it.id)}" ${it.id === g.keepSuggestion ? 'checked' : ''}>
            <div style="flex:1">
              <div><b>${esc(it.name)}</b> <span class="muted">${esc(it.gender || '性别未填')} · ${it.age ? esc(it.age) + '岁' : '年龄未填'} · ${esc(it.phone || '无电话')} · ${esc(it.school || '无学校')}</span></div>
              <div class="hint" style="margin-top:2px">来源：${esc(it.source || '—')}${it.sourceDetail ? ' / ' + esc(it.sourceDetail) : ''} · 配镜 ${it.orderCount} 单 / ${money(it.totalAmount)}${it.lastDate ? ' · 最近 ' + esc(it.lastDate) : ''}${it.remark ? ' · 备注：' + esc(it.remark) : ''}</div>
            </div>
          </label>`).join('')}
        <div style="margin-top:8px;text-align:right"><button class="btn sm primary" data-merge-group="${esc(g.groupId)}">合并本组</button></div>
      </div>`).join('')}` : '<div class="empty"><div class="big">✓</div>没有发现疑似重复客户</div>';
  const { root, close } = openModal({
    title: '重复客户合并',
    subtitle: '人工确认每组保留哪一位，其余并入保留客户后删除',
    body,
    footer: `<button class="btn" data-cancel>关闭</button>`,
    size: 'wide',
  });
  $('[data-cancel]', root).addEventListener('click', close);
  $$('[data-merge-group]', root).forEach((btn) => btn.addEventListener('click', async () => {
    const g = groups.find((x) => x.groupId === btn.dataset.mergeGroup);
    if (!g) return;
    const picked = $(`input[name="keep_${g.groupId}"]:checked`, root);
    const keepId = picked ? picked.value : '';
    const keep = g.items.find((x) => x.id === keepId);
    const others = g.items.filter((x) => x.id !== keepId);
    if (!keep || !others.length) return toast('请选择要保留的客户', 'error');
    if (!confirm(`确定保留「${keep.name}」（${keep.phone || '无电话'}），把 ${others.map((o) => `「${o.name}」`).join('、')} 并入后删除？\n配镜单、会员余额/卡券、回访、屈光、转介与家庭关系都会转到保留客户名下，不可撤销。`)) return;
    btn.disabled = true;
    try {
      const r = await api('/api/customers/merge', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ keepId, mergeIds: others.map((o) => o.id) }) });
      const m = r.moved || {};
      toast(`已合并 ${others.length} 位 → 「${r.keep.name}」（迁移配镜单 ${m.prescriptions || 0} 条${m.members ? '、会员 ' + m.members + ' 个' : ''}${m.cards ? '、卡项 ' + m.cards + ' 张' : ''}${m.followUps ? '、回访 ' + m.followUps + ' 条' : ''}）`);
      close();
      renderCustomers();
      openDuplicateMerge();
    } catch (e) { toast(e.message, 'error'); btn.disabled = false; }
  }));
}

function openCustomerForm(c = null) {
  const s = state.settings;
  const body = `
    <div class="form-grid">
      <div class="field"><label>姓名 *</label><input class="input" id="cName" value="${esc(c?.name || '')}"></div>
      <div class="field"><label>性别</label><select class="select" id="cGender"><option value="">请选择</option><option ${c?.gender === '男' ? 'selected' : ''}>男</option><option ${c?.gender === '女' ? 'selected' : ''}>女</option></select></div>
      <div class="field"><label>年龄</label><input class="input" id="cAge" type="number" min="0" max="120" value="${esc(c?.age || '')}"></div>
      <div class="field"><label>电话</label><input class="input" id="cPhone" value="${esc(c?.phone || '')}"></div>
      <div class="field"><label>学校<span class="req-star">*</span></label><input class="input req" id="cSchool" value="${esc(c?.school || '')}" placeholder="学生填学校"></div>
      <div class="field"><label>来源</label><select class="select" id="cSource"><option value="">请选择</option>${(s.sources || []).map((x) => `<option ${c?.source === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></div>
      <div class="field span-2"><label>来源明细<span class="req-star">*</span></label><input class="input req" id="cSourceDetail" value="${esc(c?.sourceDetail || '')}" placeholder="推荐人 / 活动 / 团购单号"></div>
      <div class="field span-4"><label>备注<span class="req-star">*</span></label><textarea class="input req" id="cRemark">${esc(c?.remark || '')}</textarea></div>
    </div>
    <div class="hint">带 <span class="req-star">*</span> 的是建议补充项（历史数据里最常空着），空着也能保存。</div>`;
  const { root, close } = openModal({
    title: c ? '编辑客户' : '新增客户',
    subtitle: c ? '客户档案会同步到历史配镜记录' : '先建档案，再开配镜单',
    body,
    footer: `<button class="btn" data-cancel>取消</button><button class="btn primary" id="saveC">保存客户</button>`,
    size: 'narrow',
  });
  $('[data-cancel]', root).addEventListener('click', close);
  $('#saveC', root).addEventListener('click', async () => {
    const payload = {
      name: $('#cName', root).value.trim(),
      gender: $('#cGender', root).value,
      age: $('#cAge', root).value,
      phone: $('#cPhone', root).value.trim(),
      school: $('#cSchool', root).value.trim(),
      source: $('#cSource', root).value,
      sourceDetail: $('#cSourceDetail', root).value.trim(),
      remark: $('#cRemark', root).value.trim(),
    };
    if (!payload.name) return toast('姓名必填', 'error');
    const miss = [];
    if (!payload.school) miss.push('学校');
    if (!payload.sourceDetail) miss.push('来源明细');
    if (!payload.remark) miss.push('备注');
    if (miss.length && !confirm('还有 ' + miss.length + ' 项没填：' + miss.join('、') + '。\n填上以后按这些字段筛选、导出才准。\n仍然保存吗？')) return;
    try {
      if (c) await api('/api/customers/' + c.id, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      else await api('/api/customers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      close(); toast(c ? '客户已更新' : '客户已创建'); renderCustomers();
    } catch (e) { toast(e.message, 'error'); }
  });
}

/* ---------------- P1-M5: 屈光发育档案 ---------------- */
function alChart(recs) {
  const pts = recs.filter((r) => Number(r.alR) > 0 || Number(r.alL) > 0);
  if (pts.length < 2) return '';
  const W = 560, H = 120, P = 24;
  const vals = []; pts.forEach((r) => { if (Number(r.alR) > 0) vals.push(Number(r.alR)); if (Number(r.alL) > 0) vals.push(Number(r.alL)); });
  const min = Math.min(...vals) - 0.1, max = Math.max(...vals) + 0.1;
  const x = (i) => P + (W - 2 * P) * (i / (pts.length - 1));
  const y = (v) => H - P - (H - 2 * P) * ((v - min) / (max - min));
  const line = (key) => pts.map((r, i) => Number(r[key]) > 0 ? `${x(i).toFixed(1)},${y(Number(r[key])).toFixed(1)}` : null).filter(Boolean).join(' ');
  return `<div style="margin-bottom:10px"><div class="muted" style="font-size:11px;margin-bottom:4px">眼轴趋势（mm）<span style="color:#6D28D9">— R</span> <span style="color:#d97706">— L</span></div>
    <svg viewBox="0 0 ${W} ${H}" style="width:100%;max-width:${W}px;height:auto;background:#f8fafc;border-radius:8px">
      <polyline points="${line('alR')}" fill="none" stroke="#6D28D9" stroke-width="2"/>
      <polyline points="${line('alL')}" fill="none" stroke="#d97706" stroke-width="2"/>
      ${pts.map((r, i) => `<text x="${x(i).toFixed(1)}" y="${H - 6}" font-size="9" text-anchor="middle" fill="#94a3b8">${esc(r.date.slice(5))}</text>`).join('')}
    </svg></div>`;
}
function refractivePanel(ref, c) {
  const recs = ref.records || [];
  const alerts = (ref.alerts || []).map((a) => `<div class="result-box err" style="margin:0 0 8px">⚠ ${esc(a.text)}</div>`).join('');
  const summary = [];
  if (ref.alGrowth != null) summary.push(`眼轴年增长 <b>${ref.alGrowth}</b> mm/年`);
  if (ref.alcr != null) summary.push(`轴率比 AL/CR <b>${ref.alcr}</b>`);
  const rows = recs.slice().reverse().map((r) => `<tr>
    <td class="muted">${esc(r.date)}</td>
    <td class="num">${esc(r.alR || '—')}</td><td class="num">${esc(r.alL || '—')}</td>
    <td class="num">${esc(r.crR || '—')}</td><td class="num">${esc(r.crL || '—')}</td>
    <td class="muted">${esc(r.sphR || '—')}</td><td class="muted">${esc(r.sphL || '—')}</td>
    <td class="muted">${esc(r.vaR || '—')}/${esc(r.vaL || '—')}</td>
    <td class="muted">${esc(r.reserve || '—')}</td>
    <td><button class="btn sm danger" data-delref="${esc(r.id)}">删</button></td></tr>`).join('');
  return `<div class="panel" style="box-shadow:none;margin-bottom:14px">
    <div class="panel-head"><div><div class="panel-title">屈光发育档案</div><div class="panel-sub">眼轴/曲率/屈光纵向追踪 · ${recs.length} 次检查</div></div><button class="btn sm primary" id="addRefractive">＋ 新增检查</button></div>
    <div class="panel-body">
      ${alerts}
      ${summary.length ? `<div class="customer-summary" style="margin-bottom:10px">${summary.join(' · ')}</div>` : ''}
      ${alChart(recs)}
      ${recs.length ? `<div class="table-wrap"><table>
        <thead><tr><th>日期</th><th class="num">眼轴R</th><th class="num">眼轴L</th><th class="num">曲率R</th><th class="num">曲率L</th><th>屈光R</th><th>屈光L</th><th>裸眼视力</th><th>远视储备</th><th></th></tr></thead>
        <tbody>${rows}</tbody></table></div>` : '<div class="empty">还没有屈光检查记录。建议近视防控儿童每 3 个月测眼轴建档。</div>'}
    </div>
  </div>`;
}
function openRefractiveForm(c, existing, onSaved) {
  const r = existing || {};
  const body = `<div class="form-grid">
    <div class="field"><label>检查日期</label><input class="input" id="rfDate" type="date" value="${esc(r.date || today())}"></div>
    <div class="field"><label>眼轴 R（mm）</label><input class="input" id="rfAlR" type="number" step="0.01" value="${esc(r.alR || '')}" placeholder="如 23.5"></div>
    <div class="field"><label>眼轴 L（mm）</label><input class="input" id="rfAlL" type="number" step="0.01" value="${esc(r.alL || '')}"></div>
    <div class="field"><label>角膜曲率 R</label><input class="input" id="rfCrR" type="number" step="0.01" value="${esc(r.crR || '')}" placeholder="如 43.0"></div>
    <div class="field"><label>角膜曲率 L</label><input class="input" id="rfCrL" type="number" step="0.01" value="${esc(r.crL || '')}"></div>
    <div class="field"><label>屈光度 R</label><input class="input" id="rfSphR" value="${esc(r.sphR || '')}" placeholder="-2.00"></div>
    <div class="field"><label>屈光度 L</label><input class="input" id="rfSphL" value="${esc(r.sphL || '')}"></div>
    <div class="field"><label>裸眼视力 R</label><input class="input" id="rfVaR" value="${esc(r.vaR || '')}" placeholder="如 0.8"></div>
    <div class="field"><label>裸眼视力 L</label><input class="input" id="rfVaL" value="${esc(r.vaL || '')}"></div>
    <div class="field"><label>远视储备</label><input class="input" id="rfReserve" value="${esc(r.reserve || '')}" placeholder="如 +0.50"></div>
    <div class="field span-2"><label>备注</label><input class="input" id="rfRemark" value="${esc(r.remark || '')}"></div>
  </div>
  <div class="hint">6~10 岁眼轴安全年增长 &lt; 0.20mm；AL/CR &gt; 2.90 建议散瞳验光（眼轴应用专家共识 2023）。</div>`;
  const { root, close } = openModal({ title: '新增屈光检查', subtitle: c.name, body, footer: `<button class="btn" data-cancel>取消</button><button class="btn primary" id="rfSave">保存</button>`, size: 'wide' });
  $('[data-cancel]', root).addEventListener('click', close);
  $('#rfSave', root).addEventListener('click', async () => {
    const payload = { customerId: c.id, date: $('#rfDate', root).value || today(), alR: $('#rfAlR', root).value, alL: $('#rfAlL', root).value, crR: $('#rfCrR', root).value, crL: $('#rfCrL', root).value, sphR: $('#rfSphR', root).value.trim(), sphL: $('#rfSphL', root).value.trim(), vaR: $('#rfVaR', root).value.trim(), vaL: $('#rfVaL', root).value.trim(), reserve: $('#rfReserve', root).value.trim(), remark: $('#rfRemark', root).value.trim() };
    try { await api('/api/refractive', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }); close(); toast('屈光检查已保存'); if (onSaved) onSaved(); } catch (e) { toast(e.message, 'error'); }
  });
}

async function showCustomer(id) {
  try {
    const [c, ref] = await Promise.all([api('/api/customers/' + id), api('/api/refractive/' + id)]);
    const total = c.prescriptions.reduce((s, p) => s + Number(p.amount || 0), 0);
    const body = `
      <div class="detail-head">
        <div class="avatar">${esc((c.name || '?').slice(0, 1))}</div>
        <div>
          <div class="detail-name">${esc(c.name)} <span class="tag ${STAGE_COLOR[c.lifecycleStage] || ''}" style="margin-left:6px">${esc(c.lifecycleStage || '')}</span> ${c.rfm ? `<span class="tag" style="margin-left:4px">RFM ${c.rfm.R}${c.rfm.F}${c.rfm.M} · ${esc(c.rfm.segment)}</span>` : ''}</div>
          <div class="detail-meta">${esc(c.gender || '—')} · ${esc(c.age || '—')} 岁 · ${esc(c.phone || '无电话')} · ${esc(c.school || '')}</div>
          <div class="detail-meta">来源：${esc(c.source || '—')} ${c.sourceDetail ? ' / ' + esc(c.sourceDetail) : ''} ${c.referredByName ? ' · 推荐人：' + esc(c.referredByName) : ''}</div>
        </div>
      </div>
      <div class="detail-stats">
        <div class="detail-stat"><b>${c.prescriptions.length}</b><span>配镜次数</span></div>
        <div class="detail-stat"><b>${money(total)}</b><span>累计消费</span></div>
        <div class="detail-stat"><b>${esc(c.prescriptions[0]?.date || '—')}</b><span>最近配镜</span></div>
      </div>
      ${c.remark ? `<div class="customer-summary">备注：${esc(c.remark)}</div>` : ''}
      ${refractivePanel(ref, c)}
      <div class="panel" style="box-shadow:none">
        <div class="panel-head"><div class="panel-title">历史配镜记录</div><button class="btn sm primary" id="addForCustomer">＋ 给该客户开单</button></div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>日期</th><th class="num">金额</th><th>分类</th><th>框/产品</th><th>度数R</th><th>度数L</th><th>瞳高R/L</th><th>销售</th></tr></thead>
            <tbody>
              ${c.prescriptions.length ? c.prescriptions.map((p) => `
                <tr><td class="muted">${esc(p.date)}</td><td class="num money">${money(p.amount)}</td><td><span class="tag">${esc(p.category || '—')}</span></td><td>${esc(p.frame || '—')}</td><td class="muted">${esc(p.sphR || '—')}</td><td class="muted">${esc(p.sphL || '—')}</td><td class="muted">${p.phR && p.phL ? esc(p.phR + ' / ' + p.phL) : esc(p.phR || p.phL || '—')}</td><td>${esc(p.sales || '—')}</td></tr>`).join('') : '<tr><td colspan="8"><div class="empty">还没有配镜记录</div></td></tr>'}
            </tbody>
          </table>
        </div>
      </div>`;
    const { root, close } = openModal({
      title: '客户详情', subtitle: '客户档案 + 屈光档案 + 历史处方', body,
      footer: `<button class="btn" data-cancel>关闭</button><button class="btn" id="editC">编辑客户</button>`,
      size: 'wide',
    });
    $('[data-cancel]', root).addEventListener('click', close);
    $('#editC', root).addEventListener('click', () => { close(); openCustomerForm(c); });
    const addRef = $('#addRefractive', root);
    if (addRef) addRef.addEventListener('click', () => openRefractiveForm(c, null, () => { close(); showCustomer(id); }));
    $$('[data-delref]', root).forEach((el) => el.addEventListener('click', async () => {
      if (!confirm('删除这条屈光检查记录？')) return;
      try { await api('/api/refractive/' + el.dataset.delref, { method: 'DELETE' }); close(); showCustomer(id); } catch (e) { toast(e.message, 'error'); }
    }));
    $('#addForCustomer', root).addEventListener('click', () => {
      close();
      const fake = { customerId: c.id, customerName: c.name, phone: c.phone, source: c.source };
      state.customers = state.customers || [];
      state.customers = state.customers.some((x) => x.id === c.id) ? state.customers : [...state.customers, c];
      openPrescriptionForm();
      setTimeout(() => {
        const sel = $('#pCustomer');
        if (sel) { sel.value = c.id; sel.dispatchEvent(new Event('change')); }
      }, 30);
    });
  } catch (e) { toast(e.message, 'error'); }
}

/* ---------------- P1-M6/M4: 客户运营（RFM 唤醒 + 家庭账户） ---------------- */
const RFM_COLOR = { '重要价值': 'green', '重要发展': 'green', '重要保持': 'orange', '重要挽留': 'orange', '一般价值': '', '一般': 'gray', '流失预警': 'orange', '潜在': 'gray' };
function opsWinback(rfm) {
  const segTags = Object.entries(rfm.segDist).sort((a, b) => b[1] - a[1]).map(([k, v]) => `<span class="tag ${RFM_COLOR[k] || ''}">${esc(k)} ${v}</span>`).join('');
  const winRows = rfm.winback.map((w) => `<tr>
    <td><span class="link" data-customer="${esc(w.customerId)}">${esc(w.name)}</span></td>
    <td class="muted">${esc(w.phone || '—')}</td>
    <td><span class="tag ${RFM_COLOR[w.segment] || ''}">${esc(w.segment)}</span></td>
    <td class="num money">${money(w.total)}</td>
    <td class="num">${w.orderCount}</td>
    <td class="muted">${esc(w.lastDate || '—')}</td>
    <td class="num">${w.since != null ? w.since + ' 天' : '—'}</td>
    <td><button class="btn sm" data-customer="${esc(w.customerId)}">查看</button></td></tr>`).join('');
  return `<div class="panel">
    <div class="panel-head"><div><div class="panel-title">RFM 分层 · 沉睡唤醒</div><div class="panel-sub">高价值流失客户优先唤醒（重要挽留/重要保持）</div></div><span class="tag orange">待唤醒 ${rfm.winbackTotal}</span></div>
    <div class="panel-body">
      <div style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:14px">${segTags}</div>
      <div class="table-wrap"><table>
        <thead><tr><th>姓名</th><th>电话</th><th>分层</th><th class="num">累计消费</th><th class="num">次数</th><th>最近配镜</th><th class="num">距今</th><th>操作</th></tr></thead>
        <tbody>${winRows || '<tr><td colspan="8"><div class="empty">暂无高价值流失客户</div></td></tr>'}</tbody>
      </table></div>
      <div class="hint">召回券请在「营销活动」给对应会员发放；非会员可先建档升级。RFM：R 最近消费 / F 频率 / M 金额。</div>
    </div>
  </div>`;
}
function opsFamily(families) {
  const famRows = families.map((f) => `<tr>
    <td><span class="link" data-family="${esc(f.id)}">${esc(f.name)}</span></td>
    <td class="num">${f.memberCount}</td>
    <td class="muted">${esc((f.createdAt || '').slice(0, 10))}</td>
    <td class="muted">${esc(f.remark || '—')}</td>
    <td><div class="actions"><button class="btn sm" data-family="${esc(f.id)}">查看</button><button class="btn sm danger" data-delfam="${esc(f.id)}">删除</button></div></td></tr>`).join('');
  return `<div class="panel">
    <div class="panel-head"><div><div class="panel-title">家庭账户</div><div class="panel-sub">以家庭为单位绑定成员 · 概览仅提示"该查没查"，不展示具体病情（分层授权）</div></div><span class="tag gray">${families.length} 个家庭</span></div>
    <div class="table-wrap"><table>
      <thead><tr><th>家庭</th><th class="num">成员数</th><th>创建</th><th>备注</th><th>操作</th></tr></thead>
      <tbody>${famRows || '<tr><td colspan="5"><div class="empty">还没有家庭账户，点右上角新建（如"张晓雨家庭"）</div></td></tr>'}</tbody>
    </table></div>
  </div>`;
}
function opsReferral(ref) {
  const relRows = ref.relations.map((r) => `<tr>
    <td><span class="link" data-customer="${esc(r.customerId)}">${esc(r.name)}</span></td>
    <td><span class="link" data-customer="${esc(r.referredBy)}">${esc(r.referrerName)}</span></td>
    <td><span class="tag">${esc(r.source || '—')}</span></td>
    <td class="muted">${esc((r.createdAt || '').slice(0, 10))}</td></tr>`).join('');
  const refRows = ref.referrers.map((r) => `<tr><td><span class="link" data-customer="${esc(r.id)}">${esc(r.name)}</span></td><td class="num">${r.count}</td>
    <td><button class="btn sm" data-reward="${esc(r.id)}">发权益</button></td></tr>`).join('');
  const rwRows = ref.rewards.map((w) => `<tr><td class="muted">${esc((w.createdAt || '').slice(0, 10))}</td><td>${esc(w.referrerName || '—')}</td><td><span class="tag green">${esc(w.benefit)}</span></td><td class="muted">${esc(w.note || '—')}</td>
    <td><button class="btn sm danger" data-delrw="${esc(w.id)}">删</button></td></tr>`).join('');
  return `<div class="panel" style="margin-bottom:16px">
    <div class="panel-head"><div><div class="panel-title">家庭内转介闭环</div><div class="panel-sub">系统自动绑定推荐关系 · 权益非现金化（免费复查/优先预约/健康服务，不返现提成）</div></div>
      <div class="actions"><button class="btn sm" id="refBind">＋ 新增转介</button><button class="btn sm primary" id="refReward">发放服务权益</button></div></div>
    <div class="panel-body">
      <div class="grid stats" style="grid-template-columns:repeat(4,minmax(0,1fr));margin-bottom:14px">
        ${statCard('转介率', (ref.referralRate * 100).toFixed(1) + '%', '被推荐客户占比', 'accent')}
        ${statCard('被推荐客户', ref.referredTotal, '人', '')}
        ${statCard('推荐人', ref.referrers.length, '人', 'teal')}
        ${statCard('可邀请转介', ref.eligibleTotal, '活跃/忠诚且首单≥90天', '')}
      </div>
      <div class="hint" style="margin-bottom:12px">院方纪律：0-1月内不主动求转介；正式触发最早复查良好后3月，最稳半年-一年；每次触达绑定诊疗事件；话术"您家里那个也戴眼镜的人，可以做一次同样的评估"。</div>
      <div class="grid two-col">
        <div><div class="section-title">转介关系（被推荐人 → 推荐人）</div>
          <div class="table-wrap"><table><thead><tr><th>被推荐人</th><th>推荐人</th><th>来源</th><th>建档</th></tr></thead>
          <tbody>${relRows || '<tr><td colspan="4"><div class="empty">暂无转介关系</div></td></tr>'}</tbody></table></div></div>
        <div><div class="section-title">推荐人排行</div>
          <div class="table-wrap"><table><thead><tr><th>推荐人</th><th class="num">推荐数</th><th></th></tr></thead>
          <tbody>${refRows || '<tr><td colspan="3"><div class="empty">暂无</div></td></tr>'}</tbody></table></div></div>
      </div>
      <div class="section-title" style="margin-top:14px">服务权益记录（非现金）</div>
      <div class="table-wrap"><table><thead><tr><th>日期</th><th>推荐人</th><th>权益</th><th>备注</th><th></th></tr></thead>
      <tbody>${rwRows || '<tr><td colspan="5"><div class="empty">暂无权益记录</div></td></tr>'}</tbody></table></div>
    </div>
  </div>`;
}
function opsLtv(ltv) {
  const f = ltv.funnel;
  const maxF = Math.max(1, f['建档']);
  const funnel = ['建档', '激活', '转介'].map((k) => `<div class="source-row"><div class="source-name">${k}</div><div class="source-track"><div class="source-fill" style="width:${Math.max(3, (f[k] / maxF) * 100)}%"></div></div><div class="source-val">${f[k]}</div></div>`).join('');
  const srcRows = ltv.sources.map((s) => `<tr><td><span class="tag">${esc(s.source)}</span></td><td class="num">${s.count}</td><td class="num">${s.activated}</td><td class="num money">${money(s.totalSpend)}</td><td class="num">${s.referred}</td><td class="num">${s.count ? Math.round(s.totalSpend / s.count) : 0}</td></tr>`).join('');
  const famRows = ltv.familyLtv.map((fam) => `<tr><td><span class="link" data-family="${esc(fam.id)}">${esc(fam.name)}</span></td><td class="num">${fam.memberCount}</td><td class="num money">${money(fam.ltv)}</td></tr>`).join('');
  return `<div class="panel" style="margin-bottom:16px">
    <div class="panel-head"><div><div class="panel-title">LTV · 渠道经营看板</div><div class="panel-sub">客户生命周期价值 + 来源归因 + 转化漏斗</div></div></div>
    <div class="panel-body">
      <div class="grid stats" style="grid-template-columns:repeat(4,minmax(0,1fr));margin-bottom:14px">
        ${statCard('客户总数', ltv.totalCustomers, '建档', 'accent')}
        ${statCard('平均 LTV', money(ltv.avgLtv), '元 / 客户', '')}
        ${statCard('累计 LTV', money(ltv.totalLtv), '元', 'teal')}
        ${statCard('激活率', ltv.totalCustomers ? (ltv.activated / ltv.totalCustomers * 100).toFixed(0) + '%' : '0%', '有配镜客户占比', '')}
      </div>
      <div class="grid two-col">
        <div><div class="section-title">转化漏斗</div>${funnel}</div>
        <div><div class="section-title">家庭 LTV 排行</div>
          <div class="table-wrap"><table><thead><tr><th>家庭</th><th class="num">成员</th><th class="num">LTV</th></tr></thead>
          <tbody>${famRows || '<tr><td colspan="3"><div class="empty">暂无家庭</div></td></tr>'}</tbody></table></div></div>
      </div>
      <div class="section-title" style="margin-top:14px">来源渠道归因</div>
      <div class="table-wrap"><table><thead><tr><th>来源</th><th class="num">建档数</th><th class="num">激活</th><th class="num">累计消费</th><th class="num">转介数</th><th class="num">人均消费</th></tr></thead>
      <tbody>${srcRows || '<tr><td colspan="6"><div class="empty">暂无</div></td></tr>'}</tbody></table></div>
      <div class="hint">建档成本需录入营销投入后核算（当前未追踪投入）；来源标记可审计（人民医院眼科/社区筛查/学校筛查/老客推荐/自然到院）。</div>
    </div>
  </div>`;
}
async function renderOps() {
  const [rfm, families, ref, ltv] = await Promise.all([api('/api/rfm-stats'), api('/api/families'), api('/api/referrals'), api('/api/ltv-stats')]);
  state.customers = state.customers || [];
  const tab = state._opsTab || 'winback';
  const tabs = [['winback', '沉睡唤醒'], ['family', '家庭账户'], ['referral', '转介闭环'], ['ltv', '经营看板']];
  $('#topActions').innerHTML = tab === 'family' ? `<button class="btn primary" id="addFamily">＋ 新建家庭账户</button>` : '';
  const tabBar = `<div class="panel" style="margin-bottom:16px"><div class="toolbar">${tabs.map(([k, l]) => `<button class="btn ${tab === k ? 'primary' : ''}" data-opstab="${k}">${l}</button>`).join('')}<div class="spacer"></div></div></div>`;
  const content = tab === 'winback' ? opsWinback(rfm) : tab === 'family' ? opsFamily(families) : tab === 'referral' ? opsReferral(ref) : opsLtv(ltv);
  $('#view').innerHTML = tabBar + content;
  $$('[data-opstab]').forEach((el) => el.addEventListener('click', () => { state._opsTab = el.dataset.opstab; renderOps(); }));
  $$('[data-customer]').forEach((el) => el.addEventListener('click', () => showCustomer(el.dataset.customer)));
  $$('[data-family]').forEach((el) => el.addEventListener('click', () => showFamily(el.dataset.family)));
  if (tab === 'family') {
    $('#addFamily').addEventListener('click', () => openFamilyForm());
    $$('[data-delfam]').forEach((el) => el.addEventListener('click', async () => {
      if (!confirm('删除该家庭账户？成员客户关系会解除（不删客户）。')) return;
      try { await api('/api/families/' + el.dataset.delfam, { method: 'DELETE' }); toast('已删除'); renderOps(); } catch (e) { toast(e.message, 'error'); }
    }));
  }
  if (tab === 'referral') {
    $('#refBind').addEventListener('click', () => openReferralBind());
    $('#refReward').addEventListener('click', () => openReferralReward());
    $$('[data-reward]').forEach((el) => el.addEventListener('click', () => openReferralReward(el.dataset.reward)));
    $$('[data-delrw]').forEach((el) => el.addEventListener('click', async () => {
      if (!confirm('删除该权益记录？')) return;
      try { await api('/api/referrals/reward/' + el.dataset.delrw, { method: 'DELETE' }); toast('已删除'); renderOps(); } catch (e) { toast(e.message, 'error'); }
    }));
  }
}
function openReferralBind() {
  const { root, close } = openModal({
    title: '新增转介绑定', subtitle: '被推荐人 → 推荐人（系统自动绑定，来源可审计）',
    body: `<div class="form-grid" style="grid-template-columns:1fr">
      <div class="field"><label>被推荐人（新客户）</label><input class="input" id="rbSearch" placeholder="搜索姓名/电话"><select class="select" id="rbCustomer" size="5" style="margin-top:6px"></select></div>
      <div class="field"><label>推荐人</label><input class="input" id="rbRefSearch" placeholder="搜索姓名/电话"><select class="select" id="rbReferrer" size="5" style="margin-top:6px"></select></div>
    </div>`,
    footer: `<button class="btn" data-cancel>取消</button><button class="btn primary" id="rbSave">绑定</button>`, size: 'narrow',
  });
  const load = async (sel, q) => { const r = await api('/api/customers?pageSize=20' + (q ? '&search=' + encodeURIComponent(q) : '')); $(sel, root).innerHTML = (r.items || r).map((c) => `<option value="${esc(c.id)}">${esc(c.name)} · ${esc(c.phone || '无电话')}</option>`).join(''); };
  load('#rbCustomer', ''); load('#rbReferrer', '');
  let t1, t2;
  $('#rbSearch', root).addEventListener('input', (e) => { clearTimeout(t1); t1 = setTimeout(() => load('#rbCustomer', e.target.value.trim()), 250); });
  $('#rbRefSearch', root).addEventListener('input', (e) => { clearTimeout(t2); t2 = setTimeout(() => load('#rbReferrer', e.target.value.trim()), 250); });
  $('[data-cancel]', root).addEventListener('click', close);
  $('#rbSave', root).addEventListener('click', async () => {
    const customerId = $('#rbCustomer', root).value, referredBy = $('#rbReferrer', root).value;
    if (!customerId || !referredBy) return toast('请选择被推荐人和推荐人', 'error');
    try { await api('/api/referrals/bind', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ customerId, referredBy }) }); close(); toast('转介已绑定'); renderOps(); } catch (e) { toast(e.message, 'error'); }
  });
}
function openReferralReward(prefillReferrer) {
  const { root, close } = openModal({
    title: '发放服务权益', subtitle: '非现金权益（不返现/不按消费提成）',
    body: `<div class="form-grid" style="grid-template-columns:1fr">
      <div class="field"><label>推荐人</label><input class="input" id="rwSearch" placeholder="搜索姓名/电话"><select class="select" id="rwReferrer" size="5" style="margin-top:6px"></select></div>
      <div class="field"><label>权益类型</label><select class="select" id="rwBenefit"><option>免费复查</option><option>优先预约权</option><option>健康管理服务</option><option>家庭眼健康日志</option></select></div>
      <div class="field"><label>备注</label><input class="input" id="rwNote" placeholder="如：推荐张晓雨家庭建档"></div>
    </div>`,
    footer: `<button class="btn" data-cancel>取消</button><button class="btn primary" id="rwSave">发放</button>`, size: 'narrow',
  });
  const load = async (q) => { const r = await api('/api/customers?pageSize=20' + (q ? '&search=' + encodeURIComponent(q) : '')); $('#rwReferrer', root).innerHTML = (r.items || r).map((c) => `<option value="${esc(c.id)}" ${c.id === prefillReferrer ? 'selected' : ''}>${esc(c.name)} · ${esc(c.phone || '无电话')}</option>`).join(''); };
  load('');
  let t; $('#rwSearch', root).addEventListener('input', (e) => { clearTimeout(t); t = setTimeout(() => load(e.target.value.trim()), 250); });
  $('[data-cancel]', root).addEventListener('click', close);
  $('#rwSave', root).addEventListener('click', async () => {
    const referrerId = $('#rwReferrer', root).value;
    if (!referrerId) return toast('请选择推荐人', 'error');
    try { await api('/api/referrals/reward', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ referrerId, benefit: $('#rwBenefit', root).value, note: $('#rwNote', root).value.trim() }) }); close(); toast('权益已发放'); renderOps(); } catch (e) { toast(e.message, 'error'); }
  });
}
function openFamilyForm() {
  const { root, close } = openModal({
    title: '新建家庭账户', subtitle: '以家庭为单位承接长期眼健康管理',
    body: `<div class="form-grid" style="grid-template-columns:1fr">
      <div class="field"><label>家庭名称 *</label><input class="input" id="famName" placeholder="如：张晓雨家庭 / 张氏家庭"></div>
      <div class="field"><label>备注</label><input class="input" id="famRemark" placeholder="如：孩子近视防控，父母干眼"></div>
    </div>`,
    footer: `<button class="btn" data-cancel>取消</button><button class="btn primary" id="famSave">创建</button>`, size: 'narrow',
  });
  $('[data-cancel]', root).addEventListener('click', close);
  $('#famSave', root).addEventListener('click', async () => {
    const name = $('#famName', root).value.trim();
    if (!name) return toast('家庭名称必填', 'error');
    try { await api('/api/families', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, remark: $('#famRemark', root).value.trim() }) }); close(); toast('家庭已创建'); renderOps(); } catch (e) { toast(e.message, 'error'); }
  });
}
async function showFamily(id) {
  try {
    const f = await api('/api/families/' + id);
    const rows = f.members.map((m) => `<tr>
      <td><span class="link" data-customer="${esc(m.id)}">${esc(m.name)}</span></td>
      <td>${esc(m.familyRole || '—')}</td>
      <td class="muted">${esc(m.relationNote || '—')}</td>
      <td><span class="tag ${STAGE_COLOR[m.lifecycleStage] || ''}">${esc(m.lifecycleStage)}</span></td>
      <td>${m.hasPending ? `<span class="tag orange">有 ${m.dueReview} 项该查</span>` : '<span class="tag green">无待查</span>'}</td>
      <td><button class="btn sm danger" data-unbind="${esc(m.id)}">移除</button></td></tr>`).join('');
    const { root, close } = openModal({
      title: esc(f.name), subtitle: `家庭账户 · ${f.members.length} 位成员`,
      body: `<div class="panel" style="box-shadow:none">
        <div class="panel-head"><div class="panel-title">家庭成员</div><button class="btn sm primary" id="bindMember">＋ 绑定成员</button></div>
        <div class="table-wrap"><table>
          <thead><tr><th>姓名</th><th>关系</th><th>备注</th><th>阶段</th><th>复查提示</th><th></th></tr></thead>
          <tbody>${rows || '<tr><td colspan="6"><div class="empty">还没有成员，点右上角绑定</div></td></tr>'}</tbody>
        </table></div>
        <div class="hint">概览只显示"该查没查"，不展示具体诊断与数值；查看明细需进入对应客户档案（分层授权）。</div>
      </div>`,
      footer: `<button class="btn" data-cancel>关闭</button>`, size: 'wide',
    });
    $('[data-cancel]', root).addEventListener('click', close);
    $('#bindMember', root).addEventListener('click', () => { close(); openBindMember(id); });
    $$('[data-customer]', root).forEach((el) => el.addEventListener('click', () => { close(); showCustomer(el.dataset.customer); }));
    $$('[data-unbind]', root).forEach((el) => el.addEventListener('click', async () => {
      try { await api(`/api/families/${id}/members/${el.dataset.unbind}`, { method: 'DELETE' }); close(); showFamily(id); } catch (e) { toast(e.message, 'error'); }
    }));
  } catch (e) { toast(e.message, 'error'); }
}
function openBindMember(familyId) {
  const { root, close } = openModal({
    title: '绑定家庭成员', subtitle: '选择已有客户加入家庭',
    body: `<div class="form-grid" style="grid-template-columns:1fr">
      <div class="field"><label>搜索客户</label><input class="input" id="bmSearch" placeholder="姓名 / 电话"></div>
      <div class="field"><label>选择客户</label><select class="select" id="bmCustomer" size="6"></select></div>
      <div class="field"><label>家庭关系</label><select class="select" id="bmRole"><option value="">请选择</option><option>户主</option><option>配偶</option><option>子女</option><option>父母</option><option>其他</option></select></div>
      <div class="field"><label>关系备注</label><input class="input" id="bmNote" placeholder="如：孩子近视防控"></div>
    </div>`,
    footer: `<button class="btn" data-cancel>取消</button><button class="btn primary" id="bmSave">绑定</button>`, size: 'narrow',
  });
  const loadCustomers = async (q) => {
    const r = await api('/api/customers?pageSize=30' + (q ? '&search=' + encodeURIComponent(q) : ''));
    const list = r.items || r;
    $('#bmCustomer', root).innerHTML = list.map((c) => `<option value="${esc(c.id)}">${esc(c.name)} · ${esc(c.phone || '无电话')}</option>`).join('');
  };
  loadCustomers('');
  let t; $('#bmSearch', root).addEventListener('input', (e) => { clearTimeout(t); t = setTimeout(() => loadCustomers(e.target.value.trim()), 250); });
  $('[data-cancel]', root).addEventListener('click', close);
  $('#bmSave', root).addEventListener('click', async () => {
    const customerId = $('#bmCustomer', root).value;
    if (!customerId) return toast('请选择客户', 'error');
    try { await api(`/api/families/${familyId}/members`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ customerId, familyRole: $('#bmRole', root).value, relationNote: $('#bmNote', root).value.trim() }) }); close(); toast('已绑定'); showFamily(familyId); } catch (e) { toast(e.message, 'error'); }
  });
}

/* ---------------- 会员管理 ---------------- */
async function renderMembers() {
  const [list, report, levels] = await Promise.all([
    api('/api/members?' + new URLSearchParams(Object.fromEntries(Object.entries(state.memberFilter).filter(([, v]) => v)))),
    api('/api/members-report'),
    api('/api/member-levels'),
  ]);
  state.members = list; state.memberReport = report; state.memberLevels = levels;

  $('#topActions').innerHTML = `<span class="tag orange">储值余额 ¥${Number(report.cashBalance).toLocaleString()}</span><button class="btn primary" id="addMember">＋ 新增会员</button>`;

  const maxLv = Math.max(1, ...report.levelDist.map((d) => d.value));
  $('#view').innerHTML = `
    <div class="grid stats" style="grid-template-columns:repeat(4,minmax(0,1fr))">
      ${statCard('会员总数', report.totalMembers, '人', 'accent')}
      ${statCard('储值余额（负债）', '¥' + Number(report.cashBalance).toLocaleString(), '元', '')}
      ${statCard('赠送金额', '¥' + Number(report.giftTotal).toLocaleString(), '元 营销成本', 'teal')}
      ${statCard('会员消费占比', (report.memberRatio * 100).toFixed(1) + '%', '会员单 / 全部', '')}
    </div>

    <div class="grid two-col">
      <div class="panel">
        <div class="panel-head"><div class="panel-title">会员档案</div><span class="tag gray">${list.length} 位</span></div>
        <div class="toolbar">
          <div class="field"><label>搜索</label><input class="input search" id="mSearch" placeholder="卡号 / 姓名 / 电话" value="${esc(state.memberFilter.search)}"></div>
          <div class="field"><label>等级</label><select class="select" id="mLevel"><option value="">全部</option>${levels.map((l) => `<option ${state.memberFilter.level === l.name ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select></div>
          <div class="spacer"></div><button class="btn ghost" id="mReset">重置</button>
        </div>
        <div class="table-wrap"><table>
          <thead><tr><th>卡号</th><th>姓名</th><th>电话</th><th>等级</th><th class="num">余额</th><th class="num">积分</th><th class="num">累计消费</th><th class="num">次数</th><th>卡项</th><th>操作</th></tr></thead>
          <tbody>${list.length ? list.map((m) => `
            <tr>
              <td class="muted">${esc(m.cardNo)}</td>
              <td><span class="link" data-member="${esc(m.id)}">${esc(m.name)}</span></td>
              <td class="muted">${esc(m.phone || '—')}</td>
              <td><span class="tag ${m.levelName === '钻石会员' ? 'orange' : m.levelName === '金卡会员' ? '' : 'gray'}">${esc(m.levelName)}</span></td>
              <td class="num money">¥${Number(m.balance).toLocaleString()}</td>
              <td class="num">${m.points || 0}</td>
              <td class="num">${money(m.totalSpend)}</td>
              <td class="num">${m.orderCount || 0}</td>
              <td>${m.activeCards ? `<span class="tag green">${m.activeCards} 张可用</span>` : '<span class="muted">—</span>'}</td>
              <td><div class="actions">
                <button class="btn sm" data-mrecharge="${esc(m.id)}">充值</button>
                <button class="btn sm" data-mcard="${esc(m.id)}">售卡</button>
                <button class="btn sm danger" data-mdel="${esc(m.id)}">删除</button>
              </div></td>
            </tr>`).join('') : '<tr><td colspan="10"><div class="empty"><div class="big">☺</div>还没有会员，点右上角新增</div></td></tr>'}
          </tbody>
        </table></div>
      </div>

      <div class="panel">
        <div class="panel-head"><div class="panel-title">会员分析</div></div>
        <div class="panel-body">
          <div class="section-title">等级分布</div>
          ${report.levelDist.length ? report.levelDist.map((d) => `
            <div class="source-row">
              <div class="source-name">${esc(d.name)}</div>
              <div class="source-track"><div class="source-fill" style="width:${Math.max(3, (d.value / maxLv) * 100)}%"></div></div>
              <div class="source-val">${d.value} 人</div>
            </div>`).join('') : '<div class="muted">暂无数据</div>'}

          <div class="section-title" style="margin-top:18px">卡项到期提醒（30 天内）</div>
          ${report.expiring.length ? report.expiring.slice(0, 8).map((c) => `
            <div style="font-size:12px;padding:7px 0;border-bottom:1px dashed #eef2f7">
              <b>${esc(c.memberName)}</b> · ${esc(c.name)}
              <span class="${c.daysLeft < 0 ? 'tag orange' : 'tag gray'}">${c.daysLeft < 0 ? '已过期' : c.daysLeft + ' 天后到期'}</span>
              <span class="muted"> ${c.expireDate} · 余 ${c.totalTimes - c.usedTimes}/${c.totalTimes} 次</span>
            </div>`).join('') : '<div class="muted">近期没有到期卡项</div>'}

          <div class="section-title" style="margin-top:18px">沉睡会员（超 180 天未消费）</div>
          ${report.sleeping.length ? report.sleeping.slice(0, 8).map((m) => `
            <div style="font-size:12px;padding:7px 0;border-bottom:1px dashed #eef2f7">
              <span class="link" data-member="${esc(m.id)}">${esc(m.name)}</span>
              <span class="muted"> 最近消费 ${esc(m.lastDate)} · 累计 ${money(m.totalSpend)}</span>
            </div>`).join('') : '<div class="muted">没有沉睡会员 👍</div>'}

          <div class="section-title" style="margin-top:18px">积分排行</div>
          ${report.pointsTop.length ? report.pointsTop.slice(0, 6).map((p, i) => `
            <div class="rank-row" style="margin-bottom:9px">
              <div class="rank-no">${i + 1}</div><div class="rank-name">${esc(p.name)} <span class="muted">${esc(p.level)}</span></div>
              <div class="rank-val">${p.points} 分</div>
            </div>`).join('') : '<div class="muted">暂无数据</div>'}
        </div>
      </div>
    </div>`;

  let t;
  $('#mSearch').addEventListener('input', (e) => { clearTimeout(t); t = setTimeout(() => { state.memberFilter.search = e.target.value.trim(); renderMembers(); }, 250); });
  $('#mLevel').addEventListener('change', (e) => { state.memberFilter.level = e.target.value; renderMembers(); });
  $('#mReset').addEventListener('click', () => { state.memberFilter = { search: '', level: '' }; renderMembers(); });
  $('#addMember').addEventListener('click', () => openMemberForm());
  $$('[data-member]').forEach((el) => el.addEventListener('click', () => showMember(el.dataset.member)));
  $$('[data-mrecharge]').forEach((el) => el.addEventListener('click', () => openRecharge(el.dataset.mrecharge)));
  $$('[data-mcard]').forEach((el) => el.addEventListener('click', () => openSellCard(el.dataset.mcard)));
  $$('[data-mdel]').forEach((el) => el.addEventListener('click', async () => {
    if (!confirm('确定删除该会员？其卡项与流水记录会一并删除。')) return;
    try { await api('/api/members/' + el.dataset.mdel, { method: 'DELETE' }); toast('已删除'); renderMembers(); } catch (e) { toast(e.message, 'error'); }
  }));
}

function openMemberForm() {
  const body = `
    <div class="form-grid">
      <div class="field"><label>姓名 *</label><input class="input" id="mfName"></div>
      <div class="field"><label>电话</label><input class="input" id="mfPhone"></div>
      <div class="field"><label>性别</label><select class="select" id="mfGender"><option value="">请选择</option><option>男</option><option>女</option></select></div>
      <div class="field"><label>年龄</label><input class="input" id="mfAge" type="number" min="0" max="120"></div>
      <div class="field"><label>生日（MM-DD）</label><input class="input" id="mfBirthday" placeholder="如 03-15"></div>
      <div class="field"><label>来源</label><select class="select" id="mfSource"><option value="">请选择</option>${(state.settings.sources || []).map((s) => `<option>${esc(s)}</option>`).join('')}</select></div>
      <div class="field span-2"><label>卡号</label><input class="input" id="mfCardNo" placeholder="留空自动生成"></div>
      <div class="field span-2"><label>备注</label><input class="input" id="mfRemark"></div>
    </div>
    <div class="hint">建档后会自动关联同名/同电话的客户档案；已有客户也可在「客户管理」里直接升级为会员。</div>`;
  const { root, close } = openModal({ title: '新增会员', body, footer: `<button class="btn" data-cancel>取消</button><button class="btn primary" id="mfSave">保存</button>`, size: 'narrow' });
  $('[data-cancel]', root).addEventListener('click', close);
  $('#mfSave', root).addEventListener('click', async () => {
    const payload = { name: $('#mfName', root).value.trim(), phone: $('#mfPhone', root).value.trim(), gender: $('#mfGender', root).value, age: $('#mfAge', root).value, birthday: $('#mfBirthday', root).value.trim(), source: $('#mfSource', root).value, cardNo: $('#mfCardNo', root).value.trim(), remark: $('#mfRemark', root).value.trim() };
    if (!payload.name) return toast('姓名必填', 'error');
    try { await api('/api/members', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }); close(); toast('会员已创建'); renderMembers(); } catch (e) { toast(e.message, 'error'); }
  });
}

async function showMember(id) {
  try {
    const m = await api('/api/members/' + id);
    const body = `
      <div class="detail-head">
        <div class="avatar">${esc((m.name || '?').slice(0, 1))}</div>
        <div>
          <div class="detail-name">${esc(m.name)} <span class="tag ${m.levelName === '钻石会员' ? 'orange' : ''}" style="margin-left:6px">${esc(m.levelName)}</span></div>
          <div class="detail-meta">${esc(m.cardNo)} · ${esc(m.phone || '无电话')} · ${esc(m.benefit || '')}</div>
        </div>
      </div>
      <div class="detail-stats">
        <div class="detail-stat"><b>¥${Number(m.balance).toLocaleString()}</b><span>储值余额</span></div>
        <div class="detail-stat"><b>${m.points || 0}</b><span>积分</span></div>
        <div class="detail-stat"><b>${money(m.totalSpend)}</b><span>累计消费</span></div>
        <div class="detail-stat"><b>${m.orderCount || 0}</b><span>消费次数</span></div>
        <div class="detail-stat"><b>¥${Number(m.totalRecharge).toLocaleString()}</b><span>累计充值</span></div>
      </div>
      <div style="display:flex;gap:8px;margin-bottom:16px;flex-wrap:wrap">
        <button class="btn primary" id="mdRecharge">充值</button>
        <button class="btn" id="mdSellCard">售卡</button>
      </div>
      <div class="panel" style="box-shadow:none">
        <div class="panel-head"><div class="panel-title">持有卡项</div></div>
        <div class="table-wrap"><table>
          <thead><tr><th>卡项</th><th>类型</th><th class="num">进度</th><th class="num">价格</th><th>有效期</th><th>操作</th></tr></thead>
          <tbody>${m.cards.length ? m.cards.map((c) => `
            <tr>
              <td>${esc(c.name)}</td>
              <td><span class="tag gray">${esc(c.type)}</span></td>
              <td class="num">${c.usedTimes}/${c.totalTimes}</td>
              <td class="num">${money(c.price)}</td>
              <td class="muted">${esc(c.expireDate || '不限')}</td>
              <td>${c.usedTimes < c.totalTimes ? `<button class="btn sm" data-use="${esc(c.id)}">核销一次</button>` : '<span class="tag gray">已用完</span>'}</td>
            </tr>`).join('') : '<tr><td colspan="6"><div class="empty">还没有卡项</div></td></tr>'}</tbody>
        </table></div>
      </div>
      <div class="panel" style="box-shadow:none;margin-top:14px">
        <div class="panel-head"><div class="panel-title">资金 / 积分流水</div></div>
        <div class="table-wrap"><table>
          <thead><tr><th>日期</th><th>类型</th><th class="num">金额</th><th class="num">积分</th><th class="num">余额</th><th>备注</th></tr></thead>
          <tbody>${m.txns.length ? m.txns.slice(0, 30).map((t) => `
            <tr><td class="muted">${esc(t.date)}</td><td><span class="tag ${t.amount < 0 ? 'orange' : t.amount > 0 ? 'green' : 'gray'}">${esc(t.type)}</span></td>
            <td class="num money">${t.amount ? (t.amount > 0 ? '+' : '') + t.amount : '—'}</td>
            <td class="num">${t.points ? (t.points > 0 ? '+' : '') + t.points : '—'}</td>
            <td class="num">¥${Number(t.balanceAfter).toLocaleString()}</td>
            <td class="muted">${esc(t.remark || '—')}</td></tr>`).join('') : '<tr><td colspan="6"><div class="empty">还没有流水</div></td></tr>'}</tbody>
        </table></div>
      </div>
      ${m.prescriptions.length ? `<div class="panel" style="box-shadow:none;margin-top:14px">
        <div class="panel-head"><div class="panel-title">配镜消费记录</div></div>
        <div class="table-wrap"><table>
          <thead><tr><th>日期</th><th class="num">金额</th><th>分类</th><th>框/产品</th><th>支付方式</th></tr></thead>
          <tbody>${m.prescriptions.map((p) => `<tr><td class="muted">${esc(p.date)}</td><td class="num money">${money(p.amount)}</td><td>${esc(p.category || '—')}</td><td>${esc(p.frame || '—')}</td><td><span class="tag gray">${esc(p.payMethod || '—')}</span></td></tr>`).join('')}</tbody>
        </table></div>
      </div>` : ''}`;
    const { root, close } = openModal({ title: '会员详情', subtitle: '储值 · 卡项 · 积分 · 消费', body, footer: `<button class="btn" data-cancel>关闭</button>`, size: 'wide' });
    $('[data-cancel]', root).addEventListener('click', close);
    $('#mdRecharge', root).addEventListener('click', () => { close(); openRecharge(id); });
    $('#mdSellCard', root).addEventListener('click', () => { close(); openSellCard(id); });
    $$('[data-use]', root).forEach((el) => el.addEventListener('click', async () => {
      try { await api(`/api/members/${id}/cards/${el.dataset.use}/use`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) }); toast('已核销 1 次'); close(); showMember(id); renderMembers(); } catch (e) { toast(e.message, 'error'); }
    }));
  } catch (e) { toast(e.message, 'error'); }
}

function openRecharge(id) {
  const body = `
    <div class="form-grid" style="grid-template-columns:1fr 1fr">
      <div class="field"><label>充值金额（元）*</label><input class="input" id="rcAmt" type="number" min="0" step="1" placeholder="如 1000"></div>
      <div class="field"><label>赠送金额（元）</label><input class="input" id="rcGift" type="number" min="0" step="1" placeholder="如 100"></div>
      <div class="field span-2"><label>备注</label><input class="input" id="rcRemark" placeholder="如：充 1000 送 100"></div>
    </div>
    <div class="hint">充值会同时增加积分（当前 ${state.settings.pointsPerRecharge || 1} 分/元），赠送金额计入营销成本。</div>`;
  const { root, close } = openModal({ title: '会员充值', body, footer: `<button class="btn" data-cancel>取消</button><button class="btn primary" id="rcSave">确认充值</button>`, size: 'narrow' });
  $('[data-cancel]', root).addEventListener('click', close);
  $('#rcSave', root).addEventListener('click', async () => {
    const payload = { amount: Number($('#rcAmt', root).value || 0), gift: Number($('#rcGift', root).value || 0), remark: $('#rcRemark', root).value.trim() };
    if (!payload.amount && !payload.gift) return toast('请填写金额', 'error');
    try { await api(`/api/members/${id}/recharge`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }); close(); toast('充值成功'); showMember(id); renderMembers(); } catch (e) { toast(e.message, 'error'); }
  });
}

function openSellCard(id) {
  const body = `
    <div class="form-grid">
      <div class="field"><label>卡项类型</label><select class="select" id="scType">
        <option>框架卡</option><option>隐形眼镜卡</option><option>储值卡</option><option>折扣卡</option><option>其他</option></select></div>
      <div class="field"><label>卡项名称</label><input class="input" id="scName" placeholder="如：框架卡 3 次"></div>
      <div class="field"><label>总次数</label><input class="input" id="scTimes" type="number" min="1" value="3"></div>
      <div class="field"><label>售价（元）</label><input class="input" id="scPrice" type="number" min="0" step="1" placeholder="如 999"></div>
      <div class="field span-2"><label>有效期至</label><input class="input" id="scExpire" type="date"></div>
    </div>
    <div class="hint">售卡金额会计入会员累计消费并折算积分。储值请用「充值」，不要用售卡。</div>`;
  const { root, close } = openModal({ title: '售卡', body, footer: `<button class="btn" data-cancel>取消</button><button class="btn primary" id="scSave">确认售卡</button>`, size: 'narrow' });
  $('[data-cancel]', root).addEventListener('click', close);
  $('#scSave', root).addEventListener('click', async () => {
    const payload = { type: $('#scType', root).value, name: $('#scName', root).value.trim() || $('#scType', root).value, totalTimes: Number($('#scTimes', root).value || 1), price: Number($('#scPrice', root).value || 0), expireDate: $('#scExpire', root).value };
    try { await api(`/api/members/${id}/cards`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }); close(); toast('售卡成功'); showMember(id); renderMembers(); } catch (e) { toast(e.message, 'error'); }
  });
}

/* ---------------- 营销活动 ---------------- */
async function renderMarketing() {
  const [activities, coupons, stats] = await Promise.all([
    api('/api/activities'), api('/api/coupons'), api('/api/marketing/stats'),
  ]);
  state.activities = activities; state.coupons = coupons; state.marketingStats = stats;
  const T = today();

  $('#topActions').innerHTML = `<button class="btn" id="addCoupon">＋ 新建优惠券</button><button class="btn primary" id="addActivity">＋ 新建活动</button>`;

  $('#view').innerHTML = `
    <div class="grid stats" style="grid-template-columns:repeat(4,minmax(0,1fr))">
      ${statCard('进行中活动', stats.activeCount, '个', 'accent')}
      ${statCard('累计发放券', stats.totalGranted, '张', '')}
      ${statCard('已核销券', stats.totalUsed, '张', 'teal')}
      ${statCard('15 天内到期券', stats.expiringCoupons, '张（提醒召回）', '')}
    </div>

    <div class="grid two-col">
      <div class="panel">
        <div class="panel-head"><div class="panel-title">活动</div><span class="tag gray">${activities.length} 个</span></div>
        <div class="table-wrap"><table>
          <thead><tr><th>活动</th><th>类型</th><th>规则</th><th>期间</th><th>状态</th><th class="num">参与</th><th>操作</th></tr></thead>
          <tbody>${activities.length ? activities.map((a) => `
            <tr>
              <td><b>${esc(a.name)}</b></td>
              <td><span class="tag ${a.type === '充值赠送' ? 'green' : a.type === '配镜满减' ? 'orange' : ''}">${esc(a.type)}</span></td>
              <td class="muted">${activityRule(a)}</td>
              <td class="muted">${esc(a.startDate || '不限')}${a.endDate ? ' ~ ' + esc(a.endDate) : ''}</td>
              <td>${a.status === '进行中' ? '<span class="tag green">进行中</span>' : '<span class="tag gray">' + esc(a.status) + '</span>'}</td>
              <td class="num">${a.usedCount || 0}</td>
              <td><div class="actions">
                <button class="btn sm" data-atoggle="${esc(a.id)}" data-status="${esc(a.status)}">${a.status === '进行中' ? '停用' : '启用'}</button>
                <button class="btn sm danger" data-adel="${esc(a.id)}">删除</button>
              </div></td>
            </tr>`).join('') : '<tr><td colspan="7"><div class="empty"><div class="big">%</div>还没有活动，点右上角新建</div></td></tr>'}
          </tbody>
        </table></div>
      </div>

      <div class="panel">
        <div class="panel-head"><div class="panel-title">优惠券</div><span class="tag gray">${coupons.length} 种</span></div>
        <div class="table-wrap"><table>
          <thead><tr><th>券名</th><th>面额</th><th>门槛</th><th class="num">已发/已用</th><th>状态</th><th>操作</th></tr></thead>
          <tbody>${coupons.length ? coupons.map((c) => `
            <tr>
              <td><b>${esc(c.name)}</b>${c.scopeCategory ? `<span class="muted" style="font-size:11px"> · 限${esc(c.scopeCategory)}</span>` : ''}</td>
              <td>${c.type === '折扣' ? (Number(c.faceValue) * 10).toFixed(1) + ' 折' : '¥' + c.faceValue}</td>
              <td class="muted">${c.threshold ? '满 ' + c.threshold : '无门槛'}</td>
              <td class="num">${c.grantedCount} / ${c.usedCount}</td>
              <td>${c.status === '启用' ? '<span class="tag green">启用</span>' : '<span class="tag gray">停用</span>'}</td>
              <td><div class="actions">
                <button class="btn sm primary" data-cgrant="${esc(c.id)}">发放</button>
                <button class="btn sm danger" data-cdel="${esc(c.id)}">删除</button>
              </div></td>
            </tr>`).join('') : '<tr><td colspan="6"><div class="empty"><div class="big">%</div>还没有优惠券</div></td></tr>'}
          </tbody>
        </table></div>
      </div>
    </div>

    <div class="grid two-col-2">
      <div class="panel">
        <div class="panel-head"><div class="panel-title">券使用效果</div></div>
        <div class="panel-body">
          ${stats.couponStats.length ? stats.couponStats.map((c) => `
            <div style="margin-bottom:12px">
              <div style="display:flex;justify-content:space-between;font-size:12px">
                <b>${esc(c.name)}</b><span class="muted">${c.used}/${c.granted} · ${c.useRate}%</span>
              </div>
              <div class="rank-bar" style="margin-top:5px"><span style="width:${c.useRate}%"></span></div>
            </div>`).join('') : '<div class="muted">暂无数据</div>'}
        </div>
      </div>
      <div class="panel">
        <div class="panel-head"><div class="panel-title">活动效果</div></div>
        <div class="panel-body">
          ${stats.activityStats.length ? stats.activityStats.map((a) => `
            <div style="display:flex;justify-content:space-between;padding:9px 0;border-bottom:1px dashed #eef2f7;font-size:12px">
              <span><b>${esc(a.name)}</b> <span class="muted">${esc(a.type)}</span></span>
              <span class="muted">参与 ${a.usedCount} 次 · 带来 ${money(a.amount)}${a.giftCost ? ' · 赠送成本 ¥' + a.giftCost : ''}</span>
            </div>`).join('') : '<div class="muted">暂无数据</div>'}
        </div>
      </div>
    </div>`;

  $('#addActivity').addEventListener('click', openActivityForm);
  $('#addCoupon').addEventListener('click', openCouponForm);
  $$('[data-atoggle]').forEach((el) => el.addEventListener('click', async () => {
    try { await api('/api/activities/' + el.dataset.atoggle, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: el.dataset.status === '进行中' ? '已停用' : '进行中' }) }); renderMarketing(); } catch (e) { toast(e.message, 'error'); }
  }));
  $$('[data-adel]').forEach((el) => el.addEventListener('click', async () => {
    if (!confirm('删除该活动？')) return;
    try { await api('/api/activities/' + el.dataset.adel, { method: 'DELETE' }); toast('已删除'); renderMarketing(); } catch (e) { toast(e.message, 'error'); }
  }));
  $$('[data-cgrant]').forEach((el) => el.addEventListener('click', () => openGrantCoupon(el.dataset.cgrant)));
  $$('[data-cdel]').forEach((el) => el.addEventListener('click', async () => {
    if (!confirm('删除该优惠券及其发放记录？')) return;
    try { await api('/api/coupons/' + el.dataset.cdel, { method: 'DELETE' }); toast('已删除'); renderMarketing(); } catch (e) { toast(e.message, 'error'); }
  }));
}

function activityRule(a) {
  if (a.type === '充值赠送') return `充 ${a.threshold} 送 ${a.giftAmount}`;
  if (a.type === '配镜满减') return `满 ${a.threshold} 减 ${a.reward}${a.scopeCategory ? '（限' + a.scopeCategory + '）' : ''}`;
  if (a.type === '双倍积分') return `满 ${a.threshold} 积分 x${a.multiplier}`;
  if (a.type === '老带新') return a.remark || '介绍有礼';
  return a.remark || '';
}

function openActivityForm() {
  const body = `
    <div class="form-grid">
      <div class="field"><label>活动名称 *</label><input class="input" id="afName" placeholder="如：开学季充值充1000送200"></div>
      <div class="field"><label>活动类型</label><select class="select" id="afType">
        <option>充值赠送</option><option>配镜满减</option><option>双倍积分</option><option>老带新</option></select></div>
      <div class="field"><label>门槛金额（元）</label><input class="input" id="afThreshold" type="number" min="0" value="1000"></div>
      <div class="field"><label>优惠 / 赠送（元）</label><input class="input" id="afReward" type="number" min="0" value="0"></div>
      <div class="field"><label>积分倍数（双倍积分用）</label><input class="input" id="afMul" type="number" min="1" value="2"></div>
      <div class="field"><label>限会员等级</label><select class="select" id="afLevel"><option value="">全部会员</option>${(state.memberLevels || []).map((l) => `<option>${esc(l.name)}</option>`).join('')}</select></div>
      <div class="field"><label>限配镜分类</label><select class="select" id="afCat"><option value="">全部</option>${(state.settings.categories || []).map((c) => `<option>${esc(c)}</option>`).join('')}</select></div>
      <div class="field"><label>开始日期</label><input class="input" id="afStart" type="date"></div>
      <div class="field"><label>结束日期</label><input class="input" id="afEnd" type="date"></div>
      <div class="field span-2"><label>说明</label><input class="input" id="afRemark" placeholder="如：仅限到店客户"></div>
    </div>
    <div class="hint">充值赠送：充值满门槛自动加送；配镜满减：开单时自动抵扣；双倍积分：消费达标积分翻倍。</div>`;
  const { root, close } = openModal({ title: '新建活动', body, footer: `<button class="btn" data-cancel>取消</button><button class="btn primary" id="afSave">保存并启用</button>`, size: 'wide' });
  $('[data-cancel]', root).addEventListener('click', close);
  const sync = () => {
    const t = $('#afType', root).value;
    $('#afReward', root).closest('.field').style.opacity = (t === '充值赠送' || t === '配镜满减') ? 1 : .4;
    $('#afMul', root).closest('.field').style.opacity = t === '双倍积分' ? 1 : .4;
  };
  $('#afType', root).addEventListener('change', sync); sync();
  $('#afSave', root).addEventListener('click', async () => {
    const payload = {
      name: $('#afName', root).value.trim(), type: $('#afType', root).value,
      threshold: Number($('#afThreshold', root).value || 0),
      reward: Number($('#afReward', root).value || 0),
      giftAmount: Number($('#afReward', root).value || 0),
      multiplier: Number($('#afMul', root).value || 2),
      memberLevel: $('#afLevel', root).value, scopeCategory: $('#afCat', root).value,
      startDate: $('#afStart', root).value, endDate: $('#afEnd', root).value, remark: $('#afRemark', root).value.trim(),
    };
    if (!payload.name) return toast('活动名称必填', 'error');
    try { await api('/api/activities', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }); close(); toast('活动已创建'); renderMarketing(); } catch (e) { toast(e.message, 'error'); }
  });
}

function openCouponForm() {
  const body = `
    <div class="form-grid">
      <div class="field"><label>券名称 *</label><input class="input" id="cpName" placeholder="如：开学季满500减50"></div>
      <div class="field"><label>券类型</label><select class="select" id="cpType"><option>满减</option><option>折扣</option><option>现金</option></select></div>
      <div class="field"><label>面额（元）/ 折扣率</label><input class="input" id="cpValue" type="number" min="0" step="0.01" value="50"><div class="hint">折扣请填 0.9 表示 9 折</div></div>
      <div class="field"><label>使用门槛（元）</label><input class="input" id="cpThreshold" type="number" min="0" value="0"></div>
      <div class="field"><label>限配镜分类</label><select class="select" id="cpCat"><option value="">全部通用</option>${(state.settings.categories || []).map((c) => `<option>${esc(c)}</option>`).join('')}</select></div>
      <div class="field"><label>领取后有效天数</label><input class="input" id="cpDays" type="number" min="1" value="90"></div>
      <div class="field"><label>发放总量（0=不限）</label><input class="input" id="cpQty" type="number" min="0" value="0"></div>
      <div class="field"><label>有效期起</label><input class="input" id="cpStart" type="date"></div>
      <div class="field"><label>有效期止</label><input class="input" id="cpEnd" type="date"></div>
    </div>`;
  const { root, close } = openModal({ title: '新建优惠券', body, footer: `<button class="btn" data-cancel>取消</button><button class="btn primary" id="cpSave">保存</button>`, size: 'wide' });
  $('[data-cancel]', root).addEventListener('click', close);
  $('#cpSave', root).addEventListener('click', async () => {
    const payload = {
      name: $('#cpName', root).value.trim(), type: $('#cpType', root).value,
      faceValue: Number($('#cpValue', root).value || 0), threshold: Number($('#cpThreshold', root).value || 0),
      scopeCategory: $('#cpCat', root).value, validDays: Number($('#cpDays', root).value || 90),
      totalQty: Number($('#cpQty', root).value || 0), startDate: $('#cpStart', root).value, endDate: $('#cpEnd', root).value,
    };
    if (!payload.name) return toast('券名称必填', 'error');
    try { await api('/api/coupons', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }); close(); toast('优惠券已创建'); renderMarketing(); } catch (e) { toast(e.message, 'error'); }
  });
}

async function openGrantCoupon(couponId) {
  const [members, coupon] = await Promise.all([api('/api/members'), api('/api/coupons')]);
  const c = coupon.find((x) => x.id === couponId);
  const body = `
    <div class="form-grid" style="grid-template-columns:1fr">
      <div class="field"><label>优惠券</label><input class="input" value="${esc(c ? c.name : '')} — ${c && c.type === '折扣' ? (Number(c.faceValue) * 10).toFixed(1) + ' 折' : '¥' + (c ? c.faceValue : 0)}${c && c.threshold ? '，满 ' + c.threshold + ' 可用' : ''}" disabled></div>
      <div class="field"><label>发给谁（可多选，留空 = 发给全部会员）</label>
        <select class="select" id="grMembers" multiple size="8">
          ${members.map((m) => `<option value="${esc(m.id)}">${esc(m.name)} · ${esc(m.levelName)} · ${esc(m.phone || '无电话')}</option>`).join('')}
        </select>
      </div>
    </div>
    <div class="hint">不选则发给全部 ${members.length} 位会员。券的有效期为领取后 ${c ? c.validDays : 90} 天。</div>`;
  const { root, close } = openModal({ title: '发放优惠券', body, footer: `<button class="btn" data-cancel>取消</button><button class="btn primary" id="grSave">确认发放</button>`, size: 'narrow' });
  $('[data-cancel]', root).addEventListener('click', close);
  $('#grSave', root).addEventListener('click', async () => {
    const sel = $('#grMembers', root);
    const ids = [...sel.selectedOptions].map((o) => o.value);
    try {
      const r = await api(`/api/coupons/${couponId}/grant`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ memberIds: ids }) });
      close(); toast('已发放 ' + r.count + ' 张'); renderMarketing();
    } catch (e) { toast(e.message, 'error'); }
  });
}

/* ---------------- 回访提醒 ---------------- */
const FU_PRODUCT_COLOR = { 'OK镜': 'orange', '离焦防控镜': 'orange', '隐形眼镜': 'green', '视训': 'green' };
async function renderFollowups() {
  const fp = state._fuProduct || '';
  const fuPageSize = 30;
  const fuPage = state._fuPage || 1;
  const params = new URLSearchParams({ page: fuPage, pageSize: fuPageSize });
  if (fp) params.set('productType', fp);
  const [resp, history] = await Promise.all([api('/api/followups/suggestions?' + params), api('/api/followups')]);
  const pageItems = resp.items || [];
  const total = resp.total || 0;
  const dueCount = resp.dueCount || 0;
  const soonCount = resp.soonCount || 0;
  const products = resp.products || [];
  const fuPages = Math.max(1, Math.ceil(total / fuPageSize));
  $('#topActions').innerHTML = `<span class="tag orange">待回访 ${dueCount}</span><span class="tag gray">未来 7 天 ${soonCount}</span>`;

  const card = (s) => `
    <div class="panel" style="margin-bottom:12px">
      <div class="panel-body" style="display:flex;gap:16px;align-items:flex-start;flex-wrap:wrap">
        <div style="flex:0 0 auto">
          <span class="tag ${FU_PRODUCT_COLOR[s.productType] || ''}">${esc(s.productType)}</span>
          <div style="font-size:12px;font-weight:600;margin-top:6px">${esc(s.stageLabel || s.type)}</div>
          <div style="margin-top:6px;font-size:12px" class="${s.overdue ? '' : 'muted'}">
            ${s.overdue ? `<b style="color:var(--danger)">已逾期 ${-s.daysDiff} 天</b>` : `${s.daysDiff} 天后到期`}
          </div>
        </div>
        <div style="flex:1;min-width:220px">
          <div style="font-weight:650;font-size:15px"><span class="link" data-customer="${esc(s.customerId)}">${esc(s.customerName)}</span>
            <span class="muted" style="font-weight:400;font-size:12px"> ${esc(s.phone || '无电话')} · ${esc(s.age || '—')} 岁 ${s.school ? '· ' + esc(s.school) : ''}</span></div>
          <div class="muted" style="font-size:12px;margin-top:4px">上次配镜 ${esc(s.lastDate)} · ${esc(s.lastCategory || '—')} · ${money(s.lastAmount)} · 应复查日期 ${esc(s.dueDate)}</div>
          <div style="font-size:12px;color:#475569;background:#f8fbff;border-radius:8px;padding:8px 10px;margin-top:8px;line-height:1.6">💬 ${esc(s.script)}</div>
        </div>
        <div style="display:flex;flex-direction:column;gap:6px">
          <button class="btn sm primary" data-done="${esc(s.key)}">✓ 已回访</button>
          <button class="btn sm" data-skip="${esc(s.key)}">跳过</button>
        </div>
      </div>
    </div>`;

  $('#view').innerHTML = `
    <div class="panel" style="margin-bottom:14px"><div class="toolbar">
      <div class="field"><label>产品类型</label><select class="select" id="fuProduct"><option value="">全部</option>${products.map((x) => `<option ${fp === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></div>
      <div class="spacer"></div>
      <span class="muted" style="font-size:12px">随访按临床规范自动生成（OK镜 1天/1周/2周/1月/3月/每2-3月；防控每3月眼轴）</span>
    </div></div>
    ${pageItems.length ? pageItems.map(card).join('') : '<div class="panel"><div class="empty"><div class="big">✓</div>太棒了，当前没有到期未回访的客户</div></div>'}
    ${total > fuPageSize ? `<div class="panel" style="margin-top:12px"><div style="display:flex;gap:8px;align-items:center;padding:10px 4px;flex-wrap:wrap">
      <button class="btn sm" id="fuPrev" ${fuPage <= 1 ? 'disabled' : ''}>上一页</button>
      <span class="muted" style="font-size:12px">第 ${fuPage} / ${fuPages} 页 · 共 ${total} 条待回访</span>
      <button class="btn sm" id="fuNext" ${fuPage >= fuPages ? 'disabled' : ''}>下一页</button>
    </div></div>` : ''}
    <div class="panel" style="margin-top:18px">
      <div class="panel-head"><div class="panel-title">回访记录</div><span class="tag gray">${history.length} 条</span></div>
      <div class="table-wrap"><table>
        <thead><tr><th>时间</th><th>客户</th><th>类型</th><th>结果</th><th>备注</th></tr></thead>
        <tbody>${history.length ? history.slice(0, 50).map((f) => {
          return `<tr><td class="muted">${esc((f.doneAt || f.createdAt || '').slice(0, 10))}</td><td>${esc(f.customerName || f.customerId)}</td><td><span class="tag">${esc(f.type)}</span></td><td>${f.status === 'done' ? '<span class="tag green">已回访</span>' : '<span class="tag gray">跳过</span>'}</td><td class="muted">${esc(f.note || '—')}</td></tr>`;
        }).join('') : '<tr><td colspan="5"><div class="empty">还没有回访记录</div></td></tr>'}</tbody>
      </table></div>
    </div>`;

  $('#fuProduct').addEventListener('change', (e) => { state._fuProduct = e.target.value; state._fuPage = 1; renderFollowups(); });
  const fuPrev = $('#fuPrev'), fuNext = $('#fuNext');
  if (fuPrev) fuPrev.onclick = () => { state._fuPage = fuPage - 1; renderFollowups(); };
  if (fuNext) fuNext.onclick = () => { state._fuPage = fuPage + 1; renderFollowups(); };
  const findSugg = (key) => pageItems.find((s) => s.key === key);
  const mark = (key, status) => {
    const s = findSugg(key); if (!s) return;
    const { root, close } = openModal({
      title: status === 'done' ? '标记已回访' : '跳过本次回访', subtitle: `${s.customerName} · ${s.type}`,
      body: `<div class="field"><label>备注（回访结果 / 跳过原因）</label><textarea class="input" id="fuNote" placeholder="${status === 'done' ? '如：已电话回访，客户下周到店复查' : '如：客户表示暂时不需要'}"></textarea></div>`,
      footer: `<button class="btn" data-cancel>取消</button><button class="btn primary" id="fuSave">保存</button>`, size: 'narrow',
    });
    $('[data-cancel]', root).addEventListener('click', close);
    $('#fuSave', root).addEventListener('click', async () => {
      try { await api('/api/followups', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ customerId: s.customerId, type: s.type, basedOn: s.basedOn, productType: s.productType, stageIndex: s.stageIndex, stageLabel: s.stageLabel, status, note: $('#fuNote', root).value.trim() }) }); close(); toast(status === 'done' ? '已记录回访' : '已跳过'); renderFollowups(); }
      catch (e) { toast(e.message, 'error'); }
    });
  };
  $$('[data-done]').forEach((el) => el.addEventListener('click', () => mark(el.dataset.done, 'done')));
  $$('[data-skip]').forEach((el) => el.addEventListener('click', () => mark(el.dataset.skip, 'skipped')));
  $$('[data-customer]').forEach((el) => el.addEventListener('click', () => showCustomer(el.dataset.customer)));
}

/* ---------------- 员工管理 ---------------- */
async function renderStaff() {
  const list = await api('/api/staff');
  state.staff = list;
  $('#topActions').innerHTML = `<button class="btn primary" id="addStaff">＋ 新增员工</button>`;
  const roles = state.settings.staffRoles || ['医生', '销售', '制作'];
  $('#view').innerHTML = `
    <div class="panel">
      <div class="toolbar">
        <span class="tag gray">共 ${list.length} 人</span>
        <div class="spacer"></div>
        <span class="muted" style="font-size:12px">医生、销售、制作人员会出现在配镜表单的候选列表中</span>
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>姓名</th><th>岗位</th><th>电话</th><th>状态</th><th>操作</th></tr></thead>
          <tbody>
            ${list.length ? list.map((s) => `
              <tr>
                <td>${esc(s.name)}</td>
                <td><span class="tag ${s.role === '医生' ? 'green' : s.role === '销售' ? '' : 'orange'}">${esc(s.role)}</span></td>
                <td class="muted">${esc(s.phone || '—')}</td>
                <td>${s.active === false ? '<span class="tag gray">停用</span>' : '<span class="tag green">在职</span>'}</td>
                <td><div class="actions">
                  <button class="btn sm" data-edits="${esc(s.id)}">编辑</button>
                  <button class="btn sm danger" data-dels="${esc(s.id)}">删除</button>
                </div></td>
              </tr>`).join('') : '<tr><td colspan="5"><div class="empty">还没有员工</div></td></tr>'}
          </tbody>
        </table>
      </div>
    </div>`;
  $('#addStaff').addEventListener('click', () => openStaffForm());
  $$('[data-edits]').forEach((el) => el.addEventListener('click', () => {
    const s = list.find((x) => x.id === el.dataset.edits);
    if (s) openStaffForm(s);
  }));
  $$('[data-dels]').forEach((el) => el.addEventListener('click', async () => {
    if (!confirm('确定删除该员工？')) return;
    try { await api('/api/staff/' + el.dataset.dels, { method: 'DELETE' }); toast('已删除'); renderStaff(); }
    catch (e) { toast(e.message, 'error'); }
  }));
}

function openStaffForm(s = null) {
  const roles = state.settings.staffRoles || ['医生', '销售', '制作'];
  const body = `
    <div class="form-grid">
      <div class="field"><label>姓名 *</label><input class="input" id="sName" value="${esc(s?.name || '')}"></div>
      <div class="field"><label>岗位</label><select class="select" id="sRole">${roles.map((r) => `<option ${s?.role === r ? 'selected' : ''}>${esc(r)}</option>`).join('')}</select></div>
      <div class="field"><label>电话</label><input class="input" id="sPhone" value="${esc(s?.phone || '')}"></div>
      <div class="field"><label>状态</label><select class="select" id="sActive"><option value="true" ${s?.active !== false ? 'selected' : ''}>在职</option><option value="false" ${s?.active === false ? 'selected' : ''}>停用</option></select></div>
    </div>`;
  const { root, close } = openModal({
    title: s ? '编辑员工' : '新增员工', body,
    footer: `<button class="btn" data-cancel>取消</button><button class="btn primary" id="saveS">保存</button>`,
    size: 'narrow',
  });
  $('[data-cancel]', root).addEventListener('click', close);
  $('#saveS', root).addEventListener('click', async () => {
    const payload = { name: $('#sName', root).value.trim(), role: $('#sRole', root).value, phone: $('#sPhone', root).value.trim(), active: $('#sActive', root).value === 'true' };
    if (!payload.name) return toast('姓名必填', 'error');
    try {
      if (s) await api('/api/staff/' + s.id, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      else await api('/api/staff', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      close(); toast(s ? '员工已更新' : '员工已添加'); renderStaff();
    } catch (e) { toast(e.message, 'error'); }
  });
}

/* ---------------- 知识库同步 ---------------- */
async function copyText(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(text); return true; }
  } catch (e) { /* 某些内嵌浏览器/权限场景降级 */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed'; ta.style.left = '-9999px'; ta.style.top = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch (e) { return false; }
}
function kbFmtTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString('zh-CN', { hour12: false });
}
function kbFmtInt(n) { return Number(n || 0).toLocaleString('zh-CN'); }

async function renderKnowledge() {
  let cfg = await api('/api/kb/sync/config');
  const optDefs = [
    { key: 'overview', title: '经营总览与数据口径', desc: '核心指标、生命周期/RFM 分布、数据质量提示' },
    { key: 'trends', title: '月度经营趋势', desc: '按月汇总配镜单量、金额、单均与消费客户数' },
    { key: 'products', title: '品类 · 品牌 · 镜片 · 价格带', desc: '品类/产品类型、镜架品牌、镜片、公司、价格带结构' },
    { key: 'customers', title: '客户画像与来源分析', desc: '来源渠道、性别年龄、复购率、Top 客户与高价值沉睡客户' },
    { key: 'staff', title: '医生 · 销售 · 制作绩效', desc: '按人员汇总配镜单量、客户数和金额' },
    { key: 'followups', title: '回访与复查待办', desc: '逾期待办、未来 7 天到期、复查完成率与重点名单' },
    { key: 'details', title: '客户档案与配镜明细（64 个分片）', desc: '按客户编号稳定分片，可按客户姓名/来源/状态检索档案与历史配镜记录；首次同步较慢、占用向量额度最多' },
    { key: 'datasets', title: '结构化数据表（CSV，供数据分析师）', desc: '客户主数据表与配镜明细表 CSV，供知识库「数据分析师」用 SQL 做 RFM 分层、复购、渠道与产品精确统计（默认不含手机号）' },
  ];
  const docKeyByOpt = { overview: 'crm-overview', trends: 'crm-trends', products: 'crm-products', customers: 'crm-customers', staff: 'crm-staff', followups: 'crm-followups' };
  const docsForOpt = (key) => {
    const docs = cfg.docs || [];
    if (key === 'details') return docs.filter((d) => String(d.key).startsWith('crm-details-'));
    if (key === 'datasets') return docs.filter((d) => String(d.key).startsWith('crm-dataset-'));
    return docs.filter((d) => d.key === docKeyByOpt[key]);
  };
  function paint() {
    $('#topActions').innerHTML = '';
    const r = cfg.recommended || {};
    const optCards = optDefs.map((o) => {
      const ds = docsForOpt(o.key);
      const chars = ds.reduce((s, d) => s + Number(d.chars || 0), 0);
      return `<label class="kb-opt ${(o.key === 'details' || o.key === 'datasets') ? 'kb-opt-wide' : ''}" for="kbOpt_${o.key}">
        <input type="checkbox" id="kbOpt_${o.key}" data-kb-opt="${o.key}" ${cfg.options[o.key] ? 'checked' : ''}>
        <span style="min-width:0">
          <span class="kb-opt-title">${esc(o.title)} <span class="tag gray">${ds.length} ${o.key === 'datasets' ? '张' : '篇'} · 约 ${kbFmtInt(chars)} 字</span></span>
          <span class="kb-opt-desc" style="display:block">${esc(o.desc)}</span>
        </span>
      </label>`;
    }).join('');
    const authPanel = cfg.enabled ? `
      <div class="panel">
        <div class="panel-head">
          <div><div class="panel-title">① 授权订阅源</div><div class="panel-sub">把只读订阅地址和授权请求头交给你的方圆知识库</div></div>
          <span class="tag green"><span class="kb-status-dot"></span>授权已开启</span>
        </div>
        <div class="panel-body">
          <div class="field">
            <label>只读订阅源地址（固定不变，粘贴到「订阅源地址」）</label>
            <div class="kb-url-row">
              <input class="input kb-url" id="kbUrl" readonly value="${esc(cfg.feedUrl)}" onclick="this.select()">
              <button class="btn primary" id="kbCopyUrl">复制地址</button>
            </div>
          </div>
          <div class="field" style="margin-top:10px">
            <label>授权请求头值（等同于只读密钥，请勿泄露）</label>
            <div class="kb-url-row">
              <input class="input kb-url" id="kbAuthHeader" readonly value="${esc(cfg.authHeaderValue)}" onclick="this.select()">
              <button class="btn primary" id="kbCopyHeader">复制请求头值</button>
            </div>
          </div>
          <div class="hint">在知识库数据源的「自定义请求头（可选）」点「添加请求头」：Header 名称填 <b>Authorization</b>，Header 值粘贴上面复制的 <code>Bearer …</code>。</div>
          <div class="kb-badge-row">
            <span class="tag gray">令牌尾号 ${esc(cfg.tokenMasked)}</span>
            <span class="tag gray">订阅源已被拉取 ${kbFmtInt(cfg.feedCount)} 次</span>
            ${cfg.lastFeedAt ? `<span class="tag gray">最近拉取 ${esc(kbFmtTime(cfg.lastFeedAt))}</span>` : '<span class="tag orange">知识库尚未拉取过</span>'}
          </div>
          <div style="margin-top:12px;display:flex;gap:8px;flex-wrap:wrap">
            <button class="btn sm" id="kbRotateBtn">轮换授权令牌</button>
            <button class="btn sm danger" id="kbPauseBtn">暂停授权</button>
          </div>
          <div class="hint" style="margin-top:8px;line-height:1.65">轮换后旧令牌会立即失效：请到知识库数据源点「编辑」，在「凭据」处点「更换」并重新添加请求头（Header 名称 Authorization，Header 值填新的 Bearer 令牌），保存后点一次「立即同步」。订阅源地址不变，已有文档会原地更新，无需删除或重建知识库。</div>
        </div>
      </div>` : cfg.hasToken ? `
      <div class="panel">
        <div class="panel-head">
          <div><div class="panel-title">① 授权订阅源</div><div class="panel-sub">授权已暂停</div></div>
          <span class="tag orange">授权已暂停</span>
        </div>
        <div class="panel-body">
          <div class="result-box err" style="margin-top:0">授权已暂停：方圆知识库现在无法拉取任何 CRM 数据。</div>
          <div class="hint" style="margin-top:8px;line-height:1.65">恢复后沿用原订阅源地址与请求头（令牌尾号 ${esc(cfg.tokenMasked)}）；如果旧令牌可能已泄露，请改用「轮换授权令牌」。</div>
          <div style="margin-top:12px;display:flex;gap:8px;flex-wrap:wrap">
            <button class="btn primary" id="kbResumeBtn">恢复授权</button>
            <button class="btn" id="kbRotateBtn">轮换授权令牌</button>
          </div>
        </div>
      </div>` : `
      <div class="panel">
        <div class="panel-head">
          <div><div class="panel-title">① 生成授权订阅源</div><div class="panel-sub">先授权，再把地址和请求头填进方圆知识库</div></div>
          <span class="tag orange">尚未授权</span>
        </div>
        <div class="panel-body">
          <div class="kb-note">点击生成后，CRM 会创建一条只读订阅源并生成授权请求头（令牌）。只有拿到该令牌的方圆知识库才能拉取本门店的同步文档；CRM 不会把登录密码或写权限交给知识库。</div>
          <button class="btn primary" id="kbAuthBtn" style="margin-top:14px">生成知识库授权令牌</button>
        </div>
      </div>`;
    const stepsPanel = `
      <div class="panel">
        <div class="panel-head">
          <div><div class="panel-title">② 在方圆知识库中添加 RSS 数据源</div><div class="panel-sub">只需配置一次；之后由知识库按计划自动拉取</div></div>
        </div>
        <div class="panel-body">
          <div class="kb-steps">
            <div class="kb-step"><div class="kb-step-no">1</div><div class="kb-step-body"><div class="kb-step-title">打开方圆知识库，准备一个文档型知识库</div><div class="kb-step-text">在万象市集打开「方圆知识库（完整版）」，新建或进入一个文档型知识库，建议命名：${esc(r.knowledgeBaseName || '配镜CRM经营数据')}。</div></div></div>
            <div class="kb-step"><div class="kb-step-no">2</div><div class="kb-step-body"><div class="kb-step-title">进入该知识库的「知识库设置 → 数据源」</div><div class="kb-step-text">打开知识库的「知识库设置」，在左侧「存储与数据」分组下点「数据源」，再点「添加数据源」；类型选择「RSS / Atom 订阅」，名称可填「配镜 CRM 经营数据」。</div></div></div>
            <div class="kb-step"><div class="kb-step-no">3</div><div class="kb-step-body"><div class="kb-step-title">填写订阅源地址和授权请求头</div><div class="kb-step-text">把「只读订阅源地址」完整粘贴到「订阅源地址」；在「自定义请求头（可选）」点「添加请求头」：Header 名称填 <b>Authorization</b>，Header 值粘贴上面复制的 <code>Bearer …</code>（不要多填空格或其他字符）。</div></div></div>
            <div class="kb-step"><div class="kb-step-no">4</div><div class="kb-step-body"><div class="kb-step-title">按推荐策略设置同步</div>
              <div class="kb-settings-list">
                <span class="k">同步频率</span><span>建议「每 6 小时」（可选：每 30 分钟 / 每小时 / 每 6 小时 / 每 12 小时 / 每天）</span>
                <span class="k">同步模式</span><span>增量同步（只更新有变化的文档）</span>
                <span class="k">冲突策略</span><span>覆盖更新</span>
                <span class="k">同步删除</span><span>无需开启（RSS 订阅不会感知源端删除，开启也不会自动删除知识库里的旧文档）</span>
              </div>
              <div class="kb-step-text" style="margin-top:6px">保存后点「立即同步」（或创建时点「创建并立即同步」）。首次同步（尤其勾选客户档案与配镜明细时）需要几分钟；之后增量同步会很快。之后若修改了数据源设置，不会自动同步，需要再点一次「立即同步」。</div>
            </div></div>
            <div class="kb-step"><div class="kb-step-no">5</div><div class="kb-step-body"><div class="kb-step-title">回到知识库对话，开始用 AI 分析</div><div class="kb-step-text">在知识库新建对话并选中包含 CRM 数据的知识库，粘贴下方示例问题即可。经营汇总类问题用普通知识库问答；RFM 分层、复购明细、渠道对比等需要精确计算的问题，请在对话里选择「数据分析师」智能体（需已勾选「结构化数据表（CSV）」并完成同步）。自动定时同步需要方圆知识库处于运行状态；如果长时间没打开知识库，打开后点一次「立即同步」。</div></div></div>
          </div>
          <div class="kb-note" style="margin-top:12px">同步只新增和更新文档，不会自动删除：在 CRM 取消勾选某个板块或删除 CRM 数据后，知识库中已同步的旧文档会保留，需要在知识库的文档列表里手动删除（或删除该数据源后重新添加并同步）。</div>
          <div class="hint" style="margin-top:10px;line-height:1.65">如果知识库提示同步失败：先确认 CRM 授权没有暂停、订阅源地址完整、请求头值是最新的 Bearer 令牌，然后重试「立即同步」。同步失败不会删除知识库已有文档。知识库会自动重试失败的同步；如果在自动重试前后又手动点「立即同步」，两次同步可能短暂重叠，日志里偶发 <code>ingest_failed</code> 或部分文档未更新，稍等约 1 分钟或再点一次「立即同步」即可恢复，不会产生重复文档。</div>
        </div>
      </div>`;
    const optionsPanel = `
      <div class="panel">
        <div class="panel-head">
          <div><div class="panel-title">同步内容范围</div><div class="panel-sub">选择要写入知识库的 CRM 文档；默认全部勾选</div></div>
          <span class="tag gray" id="kbSelInfo"></span>
        </div>
        <div class="panel-body">
          <div class="kb-opt-grid">${optCards}</div>
          <label class="kb-opt kb-opt-wide kb-check-sensitive" for="kbOptPhone" style="margin-top:10px">
            <input type="checkbox" id="kbOptPhone" ${cfg.options.includePhone ? 'checked' : ''}>
            <span style="min-width:0">
              <span class="kb-opt-title">客户明细与名单中包含完整手机号（敏感，默认关闭）</span>
              <span class="kb-opt-desc" style="display:block">关闭时不会把任何手机号写入知识库；开启后，客户档案明细和消费 Top 20 等文档会包含手机号。请确认本机知识库与账号安全后再开启。</span>
            </span>
          </label>
          <div class="hint" style="margin-top:10px;line-height:1.65">修改同步范围或手机号选项后，CRM 会标记文档变化，知识库下次同步（或点一次「立即同步」）时新增/更新对应文档。取消勾选某个板块不会删除知识库中已同步的旧文档，如需移除请到知识库手动删除；若要让知识库重新导入全部文档，可把数据源的同步模式临时改为「全量同步」并点「立即同步」（耗时较长）。</div>
          <div style="margin-top:12px;display:flex;gap:8px;flex-wrap:wrap;align-items:center">
            <button class="btn primary" id="kbSaveOpts">保存同步范围</button>
            <span class="muted" style="font-size:11px">当前共 ${cfg.docCount} 篇候选文档，约 ${kbFmtInt(cfg.totalChars)} 字</span>
          </div>
        </div>
      </div>`;
    const questions = Array.isArray(cfg.questions) ? cfg.questions : [];
    const qPanel = `
      <div class="panel" style="margin-top:16px">
        <div class="panel-head">
          <div><div class="panel-title">③ 通过知识库分析 CRM 数据</div><div class="panel-sub">同步完成后，在方圆知识库中新建对话、选中该知识库，然后复制下面的问题提问</div></div>
          <button class="btn sm" id="kbCopyAllQ">复制全部问题</button>
        </div>
        <div class="panel-body">
          ${questions.map((q, i) => `<div class="kb-q"><div class="kb-q-text">${i + 1}. ${esc(q)}</div><button class="btn sm" data-copy-q="${i}">复制</button></div>`).join('')}
          <div class="hint" style="margin-top:12px;line-height:1.65">提问时尽量写清时间范围或指标名（例如“2026 年”“会员来源”“客单价”），回答会更准确。知识库中的客户数据保存在本机，AI 问答时命中的片段会发送给平台模型服务生成回答。</div>
        </div>
      </div>`;
    $('#view').innerHTML = `
      <div class="panel">
        <div class="panel-body" style="display:flex;gap:14px;align-items:flex-start;flex-wrap:wrap">
          <div style="width:42px;height:42px;border-radius:10px;background:var(--kaypal-accent-tint,#ebe7f4);color:var(--accent);display:grid;place-items:center;font-size:22px;flex:0 0 42px">▤</div>
          <div style="flex:1;min-width:260px">
            <div style="font-weight:700;font-size:15px;margin-bottom:5px">把 CRM 数据同步到「方圆知识库」，用 AI 分析门店经营</div>
            <div class="kb-note">CRM 提供一条只读订阅源和授权请求头，方圆知识库通过原生「RSS / Atom 订阅」数据源自动拉取并向量化。CRM 登录密码和写权限不会交给知识库；知识库不会反向修改 CRM 数据。</div>
            <div class="kb-badge-row">
              <span class="tag ${cfg.enabled ? 'green' : (cfg.hasToken ? 'orange' : 'gray')}">${cfg.enabled ? '授权已开启' : (cfg.hasToken ? '授权已暂停' : '尚未授权')}</span>
              <span class="tag gray">只读订阅源</span>
              <span class="tag gray">${esc(r.versionRequirement || '方圆知识库')}</span>
              <span class="tag gray">共 ${cfg.docCount} 篇候选文档 · 约 ${kbFmtInt(cfg.totalChars)} 字</span>
            </div>
          </div>
        </div>
      </div>
      <div class="kb-grid">
        <div class="kb-col">${authPanel}${stepsPanel}</div>
        <div class="kb-col">${optionsPanel}</div>
      </div>
      ${qPanel}`;

    const updateSelInfo = () => {
      const chosen = optDefs.filter((o) => { const el = $('#kbOpt_' + o.key); return el && el.checked; });
      const selDocs = chosen.flatMap((o) => docsForOpt(o.key));
      const chars = selDocs.reduce((s, d) => s + Number(d.chars || 0), 0);
      const info = $('#kbSelInfo');
      if (info) info.textContent = chosen.length ? `已选 ${chosen.length} 项 · ${selDocs.length} 项内容 · 约 ${kbFmtInt(chars)} 字` : '至少选择一项';
    };
    updateSelInfo();
    $$('[data-kb-opt]').forEach((el) => el.addEventListener('change', updateSelInfo));

    const post = async (url, body, okMsg) => {
      try {
        cfg = await api(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
        paint();
        if (okMsg) toast(okMsg);
      } catch (e) { toast(e.message, 'error'); }
    };
    const copyUrl = async () => {
      if (!cfg.feedUrl) return toast('请先生成授权地址', 'error');
      const ok = await copyText(cfg.feedUrl);
      toast(ok ? '订阅地址已复制' : '复制失败，请手动选中地址复制', ok ? '' : 'error');
    };
    const copyHeader = async () => {
      if (!cfg.authHeaderValue) return toast('请先生成授权令牌', 'error');
      const ok = await copyText(cfg.authHeaderValue);
      toast(ok ? '授权请求头值已复制，请粘贴到 Header 值' : '复制失败，请手动选中复制', ok ? '' : 'error');
    };
    const copyQ = async (q) => {
      const ok = await copyText(q);
      toast(ok ? '问题已复制，去知识库粘贴提问吧' : '复制失败，请手动复制', ok ? '' : 'error');
    };
    $('#kbAuthBtn')?.addEventListener('click', () => post('/api/kb/sync/authorize', {}, '授权令牌已生成，请按步骤配置到方圆知识库'));
    $('#kbResumeBtn')?.addEventListener('click', () => post('/api/kb/sync/authorize', {}, '授权已恢复'));
    $('#kbCopyUrl')?.addEventListener('click', copyUrl);
    $('#kbCopyHeader')?.addEventListener('click', copyHeader);
    $('#kbPauseBtn')?.addEventListener('click', () => {
      if (confirm('暂停后方圆知识库将无法继续拉取 CRM 数据，确定暂停？')) post('/api/kb/sync/disable', {}, '授权已暂停');
    });
    $('#kbRotateBtn')?.addEventListener('click', () => {
      if (confirm('轮换后旧令牌会立即失效，需要到知识库数据源里更新请求头（Header 名称 Authorization，Header 值填新令牌）并点「立即同步」。订阅地址不变，已有文档会原地更新。确定轮换？')) post('/api/kb/sync/authorize', { rotate: true }, '授权令牌已轮换，请更新知识库数据源的请求头');
    });
    $('#kbSaveOpts')?.addEventListener('click', async () => {
      const options = {};
      optDefs.forEach((o) => { const el = $('#kbOpt_' + o.key); options[o.key] = !!(el && el.checked); });
      options.includePhone = !!$('#kbOptPhone')?.checked;
      if (!optDefs.some((o) => options[o.key])) return toast('至少保留一项同步内容', 'error');
      const btn = $('#kbSaveOpts');
      if (btn) btn.disabled = true;
      try {
        cfg = await api('/api/kb/sync/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ options }) });
        paint();
        toast('同步范围已保存，知识库下次同步时生效');
      } catch (e) {
        if (btn) btn.disabled = false;
        toast(e.message, 'error');
      }
    });
    $$('[data-copy-q]').forEach((btn) => btn.addEventListener('click', () => copyQ(questions[Number(btn.dataset.copyQ)] || '')));
    $('#kbCopyAllQ')?.addEventListener('click', () => copyQ(questions.map((q, i) => `${i + 1}. ${q}`).join('\n')));
  }
  paint();
}

/* ---------------- 导入 / 导出 ---------------- */
function renderImport() {
  $('#topActions').innerHTML = '';
  $('#view').innerHTML = `
    <div class="import-grid">
      <div class="panel">
        <div class="panel-head">
          <div><div class="panel-title">导入配镜记录</div><div class="panel-sub">支持 .xlsx / .xls，列名与原表一致</div></div>
        </div>
        <div class="panel-body">
          <div class="dropzone" id="dropzone">
            <div class="big">⇪</div>
            <div class="t1">点击选择 Excel，或把文件拖到这里</div>
            <div class="t2">表头需包含：备注、日期、姓名、性别、年龄、电话、学校、来源、来源明细、金额、医生、销售、制作、公司、分类方式、框/产品、型号、片、度数R、度数L、瞳距、RPD、LPD、瞳高R、瞳高L、产品类型、抛弃周期</div>
            <input type="file" id="fileInput" accept=".xlsx,.xls" style="display:none">
          </div>
          <div id="fileName" class="muted" style="margin-top:10px;font-size:12px"></div>
          <div style="margin-top:14px;display:flex;gap:10px;flex-wrap:wrap">
            <button class="btn primary" id="doImport" disabled>开始导入</button>
            <a class="btn" href="${authUrl('/api/template')}">下载空白模板</a>
            <a class="btn" href="${authUrl('/api/export')}">导出全部记录</a>
          </div>
          <div id="importResult"></div>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head"><div class="panel-title">导入说明</div></div>
        <div class="panel-body">
          <div class="steps">
            <div class="step"><div class="step-no">1</div><div><div class="step-title">沿用原表头</div><div class="step-text">列名、列顺序不用改；多出来的列会被忽略。</div></div></div>
            <div class="step"><div class="step-no">2</div><div><div class="step-title">客户自动去重</div><div class="step-text">按「电话」匹配已有客户；没有电话时按「姓名 + 电话」新建。同一客户多次配镜会归到同一档案。</div></div></div>
            <div class="step"><div class="step-no">3</div><div><div class="step-title">金额与日期</div><div class="step-text">金额只填数字；日期支持 2026-11-02、2026/11/2、Excel 日期格式。</div></div></div>
            <div class="step"><div class="step-no">4</div><div><div class="step-title">先备份再导入</div><div class="step-text">导入前建议先导出一次当前数据；数据保存在 app/data/db.json，可直接复制备份。</div></div></div>
          </div>
        </div>
      </div>
    </div>

    <div class="panel" style="margin-top:16px">
      <div class="panel-head">
        <div><div class="panel-title">数据维护</div><div class="panel-sub">备份、批量清理测试数据</div></div>
      </div>
      <div class="panel-body">
        <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center">
          <a class="btn" href="${authUrl('/api/backup')}">下载完整备份（JSON）</a>
          <button class="btn danger" id="btnClearDemo">🗑 一键清空测试 / 演示数据</button>
          <span class="muted" style="font-size:12px">清空全部客户、配镜记录、会员等业务数据；清空前会自动在 app/data/backups/ 留一份备份。只想删部分测试数据，请到「配镜记录 / 客户管理」列表勾选后批量删除。</span>
        </div>
      </div>
    </div>`;

  const fileInput = $('#fileInput');
  const dropzone = $('#dropzone');
  let selected = null;
  const pick = () => fileInput.click();
  dropzone.addEventListener('click', pick);
  dropzone.addEventListener('dragover', (e) => { e.preventDefault(); dropzone.classList.add('drag'); });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('drag'));
  dropzone.addEventListener('drop', (e) => {
    e.preventDefault(); dropzone.classList.remove('drag');
    if (e.dataTransfer.files[0]) { selected = e.dataTransfer.files[0]; showFile(); }
  });
  fileInput.addEventListener('change', () => { selected = fileInput.files[0]; showFile(); });
  function showFile() {
    if (!selected) return;
    $('#fileName').textContent = `已选择：${selected.name}（${(selected.size / 1024).toFixed(1)} KB）`;
    $('#doImport').disabled = false;
  }
  $('#doImport').addEventListener('click', async () => {
    if (!selected) return;
    const fd = new FormData();
    fd.append('file', selected);
    const btn = $('#doImport');
    btn.disabled = true; btn.textContent = '导入中…';
    try {
      const r = await api('/api/import', { method: 'POST', body: fd });
      $('#importResult').innerHTML = `<div class="result-box ok">
        <b>导入完成</b><br>
        读取 ${r.rows} 行，新增客户 ${r.createdCustomers} 位，新增配镜记录 ${r.createdOrders} 条。
        ${r.errors && r.errors.length ? `<br><span style="color:#b45309">${r.errors.length} 行被跳过：${r.errors.slice(0, 5).map(esc).join('；')}${r.errors.length > 5 ? '…' : ''}</span>` : ''}
      </div>`;
      toast('导入完成');
    } catch (e) {
      $('#importResult').innerHTML = `<div class="result-box err">导入失败：${esc(e.message)}</div>`;
    } finally {
      btn.disabled = false; btn.textContent = '开始导入';
    }
  });

  $('#btnClearDemo').addEventListener('click', () => {
    const { root, close } = openModal({
      title: '一键清空测试 / 演示数据',
      subtitle: '不可撤销，但会自动备份',
      size: 'narrow',
      body: `
        <div class="result-box err" style="margin-top:0">
          将清空：客户、配镜记录、会员、次卡、储值/积分流水、已发优惠券、回访记录。<br>
          保留：门店设置、员工、优惠券模板、活动模板、会员等级。
        </div>
        <label style="display:flex;gap:8px;align-items:center;margin-top:12px;font-size:13px">
          <input type="checkbox" id="clearAll"> 同时清空员工、优惠券模板和活动模板（彻底恢复出厂）
        </label>`,
      footer: '<button class="btn" data-cancel>取消</button><button class="btn danger" id="confirmClear">确认清空</button>',
    });
    root.querySelector('[data-cancel]').onclick = close;
    root.querySelector('#confirmClear').onclick = async () => {
      const scope = root.querySelector('#clearAll').checked ? 'all' : 'business';
      try {
        const r = await api('/api/admin/clear-demo', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ scope }),
        });
        close();
        toast('已清空，备份：' + r.backup);
        location.hash = '#/dashboard';
        route();
      } catch (e) { toast(e.message, 'error'); }
    };
  });
}

/* ---------------- 门店设置 ---------------- */
function openSettings() {
  const s = state.settings || {};
  const list = (arr) => (arr || []).join('\n');
  const cloudOwner = state.context && state.context.mode === 'cloud' && state.context.user && state.context.user.crmRole === 'owner';
  const showBind = cloudOwner && !state.context.legacyBound;
  const bindSection = showBind ? `
    <div class="form-section" id="bindSection">
      <div class="section-title">绑定门店既有数据</div>
      <div class="hint" style="line-height:1.7">如果本店已有旧版 CRM 数据，由运维生成一次性绑定码后在此提交，即可把既有客户/配镜/会员数据绑定到当前组织（绑定码一次性、有过期时间，仅店主可提交）。</div>
      <div class="field" style="margin-top:8px"><label>一次性绑定码</label><input class="input" id="bindCode" autocomplete="off" placeholder="请输入运维提供的一次性绑定码"></div>
      <button class="btn" id="bindBtn">提交绑定</button>
    </div>` : '';
  const body = `
    ${bindSection}
    <div class="form-section">
      <div class="section-title">基本信息</div>
      <div class="form-grid">
        <div class="field span-2">
          <label>门店名称</label>
          <input class="input" id="setShopName" value="${esc(s.shopName || '')}" placeholder="例如：明视眼镜">
        </div>
      </div>
    </div>
    <div class="form-section">
      <div class="section-title">临床随访规则（按产品类型，配镜后多少天提醒）</div>
      ${(() => {
        const templates = Array.isArray(s.followupTemplates) ? s.followupTemplates : [];
        return templates.map((t) => `
          <div style="border:1px solid var(--border);border-radius:8px;padding:10px 12px;margin-bottom:10px">
            <div style="font-weight:600;font-size:13px;margin-bottom:8px">${esc(t.productType)}
              <span class="muted" style="font-weight:400;font-size:12px"> · 周期复查间隔</span>
              <input class="input" style="width:64px;display:inline-block;padding:4px 6px" data-ftr="${esc(t.productType)}" type="number" min="0" max="3650" value="${Number(t.repeatDays) || 0}">
              <span class="muted" style="font-size:12px">天（0=不循环）</span>
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:8px">
              ${(t.stages || []).map((st, i) => `<div class="field" style="min-width:118px"><label style="font-size:11px">${esc(st.label)}</label><input class="input" data-ft="${esc(t.productType)}" data-stage="${i}" type="number" min="1" max="3650" value="${st.days}"></div>`).join('')}
            </div>
          </div>`).join('');
      })()}
      <div class="hint">默认对齐临床共识：OK镜 1/7/14/30/90 天 + 每 90 天；离焦防控 30/90/180 天 + 每 90 天眼轴。改完立即生效，已处理的回访不受影响。</div>
    </div>
    <div class="form-section">
      <div class="section-title">下拉选项（每行一个）</div>
      <div class="form-grid">
        <div class="field span-2">
          <label>客户来源</label>
          <textarea class="input" id="setSources" rows="5">${esc(list(s.sources))}</textarea>
        </div>
        <div class="field span-2">
          <label>产品分类</label>
          <textarea class="input" id="setCategories" rows="5">${esc(list(s.categories))}</textarea>
        </div>
        <div class="field span-2">
          <label>员工角色</label>
          <textarea class="input" id="setStaffRoles" rows="4">${esc(list(s.staffRoles))}</textarea>
        </div>
        <div class="field span-2">
          <label>局域网访问（同一 WiFi 下的手机/收银机）</label>
          <div class="hint" style="line-height:1.9">${(state.lanUrls || []).map((u) => `<div><code>${esc(u)}</code></div>`).join('') || '未检测到局域网地址'}</div>
        </div>
      </div>
    </div>`;
  const { root, close } = openModal({
    title: '门店设置',
    subtitle: '改完立即生效，无需重启',
    body,
    footer: '<button class="btn" data-cancel>取消</button><button class="btn primary" id="saveSettings">保存</button>',
  });
  root.querySelector('[data-cancel]').onclick = close;
  const bindBtn = $('#bindBtn', root);
  if (bindBtn) bindBtn.onclick = async () => {
    const code = $('#bindCode', root).value.trim();
    if (!code) return toast('请输入绑定码', 'error');
    try {
      const r = await api('/api/tenant/bind', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) });
      toast(`已绑定门店数据（客户 ${r.counts.customers} / 配镜单 ${r.counts.prescriptions} / 会员 ${r.counts.members}）`);
      close();
      _bootCache = null;
      await loadBoot();
      route();
    } catch (e) { toast(e.message || '绑定失败', 'error'); }
  };
  root.querySelector('#saveSettings').onclick = async () => {
    const lines = (v) => v.split('\n').map((x) => x.trim()).filter(Boolean);
    const payload = {
      shopName: $('#setShopName', root).value.trim() || '明视眼镜',
      sources: lines($('#setSources', root).value),
      categories: lines($('#setCategories', root).value),
      staffRoles: lines($('#setStaffRoles', root).value),
      followupTemplates: [...new Set($$('[data-ft]', root).map((el) => el.dataset.ft))].map((pt) => ({
        productType: pt,
        stages: $$('[data-ft="' + pt + '"]', root).map((el) => ({ days: Math.max(1, Math.floor(Number(el.value) || 1)) })),
        repeatDays: Math.max(0, Math.floor(Number(($('[data-ftr="' + pt + '"]', root) || {}).value) || 0)),
      })),
    };
    try {
      const r = await api('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      state.settings = r;
      $('#shopName').textContent = r.shopName || '明视眼镜';
      document.title = `${r.shopName || '明视眼镜'} · 配镜客户管理`;
      close();
      toast('门店设置已保存');
      route();
    } catch (e) { toast(e.message, 'error'); }
  };
}

/* ---------------- 启动 ---------------- */
function bindAccount() {
  const cp = $('#btnChangePwd'), lo = $('#btnLogout'), st = $('#btnSettings');
  if (cp) cp.onclick = () => openChangePassword(false);
  if (st) st.onclick = () => openSettings();
  if (lo) lo.onclick = async () => {
    try { await api('/api/logout', { method: 'POST' }); } catch (e) {}
    if (state.mode === 'cloud') showCloudReentry('已退出，请使用万象账号重新登录，或从万象市集打开「眼镜店 CRM · 行业版」。');
    else showLogin('已退出，请重新登录');
  };
}
(async function init() {
  bindAccount();
  window.addEventListener('hashchange', route);
  try {
    const health = await fetch('/api/health', { credentials: 'same-origin' }).then((r) => r.json());
    if (health && health.mode) state.mode = health.mode;
  } catch (e) { /* health 不可达时按 standalone 处理，后续 API 会给出登录框 */ }
  try {
    await loadBoot();
    route();
  } catch (e) { /* 401 已由 api() 处理：standalone 弹密码框 / cloud 提示从万象市集重新打开 */ }
})();
