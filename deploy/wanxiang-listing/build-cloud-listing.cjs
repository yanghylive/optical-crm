/* 生成「眼镜店 CRM · 行业版」云应用条目（remote-web + kaypal-app-session）上架物料。
 *
 * 用法：node build-cloud-listing.cjs
 * 产出（全部在 ./cloud/ 下，确定性、可重复生成）：
 *   cn.kaypal.original.optical-<version>.bin                 壳安装链消费的制品（JSON files）
 *   cn.kaypal.original.optical-<version>.cdx.json            CycloneDX SBOM（/sbom/ 路径）
 *   cn.kaypal.original.optical-<version>.manifest.json       应用清单模板（归档用）
 *   cn.kaypal.original.optical-<version>.binding.json        九字段签名清单（未签名；由 sign-manifest.cjs 签）
 *   catalog-entry.cloud.json                                 目录条目（含 manifestDigest / artifact）
 *   apply-cloud.sql                                          幂等上架 SQL（新版本 + 切换 stable 指针 + 撤回旧版）
 *   rollback-cloud.sql                                       回滚 SQL（恢复 0.1.0 指针与撤回状态）
 *
 * 纪律：
 *   - 不生成任何私钥、不写生产库；正式签名由平台 KMS 完成（见 sign-manifest.cjs / DEPLOY-CLOUD.md）。
 *   - 版本号 / minShellVersion 在这里唯一定义：目录条目、签名清单九字段、SQL 全部取自同一份常量。
 *   - 目录条目不再包含 launchMode；认证合同 = kaypal-app-session，数据范围 tenant=true / device=false。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const OUT = path.join(__dirname, 'cloud');
const APP_ID = 'cn.kaypal.original.optical';
const NAME = '眼镜店 CRM · 行业版';
const ORIGIN = 'https://optical.opensource.kaypal.cn';
const VERSION = '0.2.0';
const PREVIOUS_VERSION = '0.1.0';
const MIN_SHELL = '1.2.10';
const SUBMISSION_ID = 'optical-cloud-session-20261222';
const ASSET_ORIGIN = 'https://vip.kaypal.cn';
const ICON_URI = `${ASSET_ORIGIN}/assets/${APP_ID}/icon.webp`;
const DESCRIPTION = '眼镜/视光行业专用版 CRM：23 列配镜销售台账（含验光处方与瞳距）、会员储值/次卡/积分/等级、优惠券与充值赠送满减活动、佩戴适应与视力复查回访。与通用版「CRM 客户管理」的区别是把验光处方和配镜工艺做成了结构化字段。';
const SUPPORTED_PLATFORMS = ['win32-x64'];

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const json = (value) => Buffer.from(JSON.stringify(value, null, 2) + '\n', 'utf8');
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function readIcon() {
  const iconPath = path.join(__dirname, 'icon-256.webp');
  const iconBytes = fs.readFileSync(iconPath);
  const iconSha = sha256(iconBytes);
  // 与已上架 0.1.0 图标保持一致（防误换图）
  const expected = 'c13d7fac1017c00a031db848cc1dbf498b5e0a6a7ea74248a31ef81b253cccfb';
  if (iconSha !== expected) throw new Error(`icon-256.webp sha256 变了（${iconSha}），请确认是否要发布新图标并同步 ICON_URI/sha`);
  return { bytes: iconBytes, sha256: iconSha };
}

function indexHtml() {
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; base-uri 'none'; form-action 'none'"><title>${escapeHtml(NAME)} · 万象云应用</title><style>body{margin:0;background:#f6f6f9;color:#171a2b;font:16px/1.7 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif}main{max-width:600px;margin:12vh auto;padding:32px;background:#fff;border:1px solid #dedfe7;border-radius:12px}img{width:72px;height:72px}h1{font-size:28px;margin:16px 8px}p{color:#50556b}small{display:block;color:#50556b}</style><main><img src="icon.png" alt=""><h1>${escapeHtml(NAME)}</h1><p>云端入口已安装。请从万象 AI 市集打开应用，系统会验证当前身份和组织权限后进入云端工作区。</p><small>业务数据与计算在云端处理；此入口不包含本地运行时或登录凭据。</small></main></html>\n`;
}

function noticeText() {
  return `万象 AI 市集云入口：${NAME}\n此包只包含静态入口页与图标，不包含云端业务实现或任何登录凭据。\n眼镜店 CRM 业务代码由九章一方提供（MIT）；图标为本应用专属图形。\n打开应用时由桌面壳向 Kaypal 申请一次性 launch_code，再由云端 CRM 服务端换取组织级 app_session。\n`;
}

function buildArtifact(icon) {
  const files = {
    'index.html': indexHtml(),
    'icon.png': { encoding: 'base64', data: icon.bytes.toString('base64') },
    'NOTICE.txt': noticeText(),
  };
  // 确定性自检：同一输入两次构建字节一致
  const bytes = json({ files });
  if (!bytes.equals(json({ files: { 'index.html': indexHtml(), 'icon.png': { encoding: 'base64', data: icon.bytes.toString('base64') }, 'NOTICE.txt': noticeText() } }))) {
    throw new Error('artifact 非确定性');
  }
  return bytes;
}

function buildSbom(details, icon) {
  return json({
    bomFormat: 'CycloneDX',
    specVersion: '1.5',
    version: 1,
    metadata: {
      timestamp: '2026-12-22T00:00:00Z',
      component: {
        type: 'application',
        'bom-ref': `${APP_ID}@${VERSION}`,
        name: `${NAME} cloud entry`,
        version: VERSION,
        hashes: [{ alg: 'SHA-256', content: details.artifactSha }],
        licenses: [{ license: { name: 'MIT' } }],
      },
    },
    components: [
      { type: 'file', 'bom-ref': 'entry-index-html', name: 'index.html', hashes: [{ alg: 'SHA-256', content: sha256(Buffer.from(indexHtml(), 'utf8')) }] },
      { type: 'file', 'bom-ref': 'entry-icon-png', name: 'icon.png', hashes: [{ alg: 'SHA-256', content: icon.sha256 }] },
      { type: 'file', 'bom-ref': 'entry-notice', name: 'NOTICE.txt', hashes: [{ alg: 'SHA-256', content: sha256(Buffer.from(noticeText(), 'utf8')) }] },
    ],
    dependencies: [{ ref: `${APP_ID}@${VERSION}`, dependsOn: ['entry-index-html', 'entry-icon-png', 'entry-notice'] }],
    properties: [
      { name: 'wanxiang:scope', value: 'Static cloud entry only; excludes hosted application and its runtime dependencies.' },
      { name: 'wanxiang:hosted-application-license', value: 'MIT' },
    ],
  });
}

function buildManifest(details, artifactName) {
  return {
    schemaVersion: 'jiuzhang.app-manifest.v1',
    appId: APP_ID,
    kind: 'app',
    publisher: { publisherId: 'jiuzhang-first-party', name: '九章一方' },
    name: NAME,
    description: DESCRIPTION,
    icon: { type: 'https', uri: ICON_URI, sha256: details.iconSha },
    category: 'commerce',
    version: VERSION,
    channel: 'stable',
    entry: 'remote-web',
    canonicalUrl: `${ORIGIN}/`,
    allowedOrigins: [ORIGIN],
    uiShell: 'wanxiang',
    permissions: [],
    capabilities: [],
    dataScope: { tenant: true, workspace: false, user: true, device: false },
    runtimeRequirements: { os: ['win32'], arch: ['x64'], runtimes: [] },
    minShellVersion: MIN_SHELL,
    authContract: { type: 'kaypal-app-session', audience: APP_ID, tokenTtlSeconds: 300, refresh: 'shell-mediated' },
    artifact: {
      type: 'remote-manifest',
      uri: `${ASSET_ORIGIN}${details.artifactPath}`,
      sha256: details.artifactSha,
      signature: null, // 壳安装链只校验 /signed-manifest/<name>.manifest.json 的九字段签名；内层清单签名为归档可选
      sbomUri: `${ASSET_ORIGIN}${details.sbomPath}`,
      license: 'MIT',
    },
    lifecycle: { install: 'shell-managed', update: 'shell-managed', rollback: 'shell-managed', uninstall: 'shell-managed' },
    health: { startupTimeoutSeconds: 30, readySignal: 'index-html-present', checks: ['index.html'] },
    pricing: {},
    interop: { emits: [], accepts: [] },
    license: { spdxId: 'MIT', name: 'MIT 许可证' },
  };
}

function bindingOf(details, manifestDigest) {
  // 九字段固定顺序，与平台 release-signing.ts buildBindingDigest 及壳侧验签逐字节一致
  return {
    appId: APP_ID,
    appVersion: VERSION,
    manifestDigest,
    artifactDigest: details.artifactSha,
    artifactPath: details.artifactPath,
    sbomPath: details.sbomPath,
    sbomDigest: details.sbomSha,
    supportedPlatforms: SUPPORTED_PLATFORMS,
    minShellVersion: MIN_SHELL,
  };
}

function catalogEntry(details, manifestDigest) {
  return {
    appId: APP_ID,
    name: NAME,
    kind: 'app',
    entry: 'remote-web',
    version: VERSION,
    publisher: { publisherId: 'jiuzhang-first-party', name: '九章一方' },
    category: 'commerce',
    channel: 'stable',
    withdrawn: false,
    canonicalOrigin: ORIGIN,
    allowedOrigins: [ORIGIN],
    manifestDigest,
    minShellVersion: MIN_SHELL,
    icon: { uri: ICON_URI, sha256: details.iconSha },
    permissions: [],
    capabilities: [],
    runtimeRequirements: { os: ['win32'], arch: ['x64'], runtimes: [] },
    dataScope: { tenant: true, workspace: false, user: true, device: false },
    authContract: { type: 'kaypal-app-session', audience: APP_ID, tokenTtlSeconds: 300, refresh: 'shell-mediated' },
    artifact: { digest: details.artifactSha, path: details.artifactPath, size: details.artifactSize },
    description: DESCRIPTION,
    firstParty: false,
    accessModel: 'app_subscription',
    license: { spdxId: 'MIT', name: 'MIT 许可证' },
  };
}

function applySql(entry) {
  const entryJson = JSON.stringify(entry);
  if (entryJson.includes('$json$')) throw new Error('目录条目不能包含 $json$ 定界符');
  return `
\\set ON_ERROR_STOP on
BEGIN;

-- 1) 幂等登记/更新 app 行；存在其他指针（beta/canary）时保留，只把 stable 指向新版本
INSERT INTO shell_listing_app (app_id, lifecycle, pointers, updated_at)
VALUES ('${APP_ID}', 'published', '{"stable":"${VERSION}"}'::jsonb, now())
ON CONFLICT (app_id) DO UPDATE
  SET lifecycle = 'published',
      pointers = shell_listing_app.pointers || jsonb_build_object('stable', '${VERSION}'),
      updated_at = now();

-- 2) 幂等登记云条目版本行（版本不可变：已存在则不覆盖）
INSERT INTO shell_listing_version
  (id, app_id, version, channel, entry, pricing, published_at, submission_id, withdrawn, updated_at)
SELECT 'optical-listing-0-2-0', '${APP_ID}', '${VERSION}', 'stable',
       $json$${entryJson}$json$::jsonb, NULL, now(), '${SUBMISSION_ID}', false, now()
WHERE NOT EXISTS (
  SELECT 1 FROM shell_listing_version
  WHERE app_id = '${APP_ID}' AND version = '${VERSION}' AND channel = 'stable'
);

-- 3) 撤回旧版 0.1.0（original-website）：已装旧版的壳既不能更新到 0.2.0（minShellVersion=${MIN_SHELL}），
--    也不能继续用旧条目启动；必须升级到支持云启动的新壳后再从市集打开。
UPDATE shell_listing_version
   SET withdrawn = true, updated_at = now()
 WHERE app_id = '${APP_ID}' AND version = '${PREVIOUS_VERSION}' AND channel = 'stable';

COMMIT;

SELECT app_id, lifecycle, pointers::text FROM shell_listing_app WHERE app_id = '${APP_ID}';
SELECT app_id, version, channel, withdrawn, length(entry::text) AS entry_len
  FROM shell_listing_version WHERE app_id = '${APP_ID}' ORDER BY version;
`;
}

function rollbackSql() {
  return `
\\set ON_ERROR_STOP on
BEGIN;

-- 1) 删除云条目版本行
DELETE FROM shell_listing_version
 WHERE app_id = '${APP_ID}' AND version = '${VERSION}' AND channel = 'stable';

-- 2) 恢复旧版 0.1.0（original-website）为可用状态并把 stable 指针切回
UPDATE shell_listing_version
   SET withdrawn = false, updated_at = now()
 WHERE app_id = '${APP_ID}' AND version = '${PREVIOUS_VERSION}' AND channel = 'stable';

UPDATE shell_listing_app
   SET pointers = pointers || '{"stable":"${PREVIOUS_VERSION}"}'::jsonb,
       updated_at = now()
 WHERE app_id = '${APP_ID}';

COMMIT;

SELECT app_id, lifecycle, pointers::text FROM shell_listing_app WHERE app_id = '${APP_ID}';
SELECT app_id, version, channel, withdrawn FROM shell_listing_version WHERE app_id = '${APP_ID}' ORDER BY version;
`;
}

function main() {
  const icon = readIcon();
  const artifactBytes = buildArtifact(icon);
  const artifactName = `${APP_ID}-${VERSION}`;
  const artifactPath = `/artifact/${artifactName}.bin`;
  const sbomPath = `/sbom/${artifactName}.cdx.json`;
  const details = {
    artifactPath,
    artifactSha: sha256(artifactBytes),
    artifactSize: artifactBytes.length,
    sbomPath,
    iconSha: icon.sha256,
  };
  const sbomBytes = buildSbom(details, icon);
  details.sbomSha = sha256(sbomBytes);

  const manifest = buildManifest(details, artifactName);
  const manifestBytes = json(manifest);
  const manifestDigest = sha256(manifestBytes);
  const binding = bindingOf(details, manifestDigest);
  const entry = catalogEntry(details, manifestDigest);

  fs.mkdirSync(OUT, { recursive: true });
  const write = (name, bytes) => fs.writeFileSync(path.join(OUT, name), bytes);
  write(`${artifactName}.bin`, artifactBytes);
  write(`${artifactName}.cdx.json`, sbomBytes);
  write(`${artifactName}.manifest.json`, manifestBytes);
  write(`${artifactName}.binding.json`, json(binding));
  write('catalog-entry.cloud.json', json(entry));
  write('apply-cloud.sql', Buffer.from(applySql(entry), 'utf8'));
  write('rollback-cloud.sql', Buffer.from(rollbackSql(), 'utf8'));

  console.log(JSON.stringify({
    output: OUT,
    version: VERSION,
    minShellVersion: MIN_SHELL,
    artifact: { path: artifactPath, digest: details.artifactSha, size: details.artifactSize },
    sbom: { path: sbomPath, digest: details.sbomSha },
    manifestDigest,
    bindingDigest: sha256(Buffer.from(JSON.stringify(binding), 'utf8')),
  }, null, 2));
}

if (require.main === module) main();
module.exports = { APP_ID, VERSION, MIN_SHELL, PREVIOUS_VERSION, SUBMISSION_ID };
