
\set ON_ERROR_STOP on
BEGIN;

-- 1) 幂等登记/更新 app 行；存在其他指针（beta/canary）时保留，只把 stable 指向新版本
INSERT INTO shell_listing_app (app_id, lifecycle, pointers, updated_at)
VALUES ('cn.kaypal.original.optical', 'published', '{"stable":"0.2.0"}'::jsonb, now())
ON CONFLICT (app_id) DO UPDATE
  SET lifecycle = 'published',
      pointers = shell_listing_app.pointers || jsonb_build_object('stable', '0.2.0'),
      updated_at = now();

-- 2) 幂等登记云条目版本行（版本不可变：已存在则不覆盖）
INSERT INTO shell_listing_version
  (id, app_id, version, channel, entry, pricing, published_at, submission_id, withdrawn, updated_at)
SELECT 'optical-listing-0-2-0', 'cn.kaypal.original.optical', '0.2.0', 'stable',
       $json${"appId":"cn.kaypal.original.optical","name":"眼镜店 CRM · 行业版","kind":"app","entry":"remote-web","version":"0.2.0","publisher":{"publisherId":"jiuzhang-first-party","name":"九章一方"},"category":"commerce","channel":"stable","withdrawn":false,"canonicalOrigin":"https://optical.opensource.kaypal.cn","allowedOrigins":["https://optical.opensource.kaypal.cn"],"manifestDigest":"1f9d14f02e086a72f13d6f3d324b598bccab06d52c7b7d10331c32c03609f8c6","minShellVersion":"1.2.10","icon":{"uri":"https://vip.kaypal.cn/assets/cn.kaypal.original.optical/icon.webp","sha256":"c13d7fac1017c00a031db848cc1dbf498b5e0a6a7ea74248a31ef81b253cccfb"},"permissions":[],"capabilities":[],"runtimeRequirements":{"os":["win32"],"arch":["x64"],"runtimes":[]},"dataScope":{"tenant":true,"workspace":false,"user":true,"device":false},"authContract":{"type":"kaypal-app-session","audience":"cn.kaypal.original.optical","tokenTtlSeconds":300,"refresh":"shell-mediated"},"artifact":{"digest":"32a0db8870bbb2ad31782f254e893f109676b6a4285e2e61c98123a493b4d098","path":"/artifact/cn.kaypal.original.optical-0.2.0.bin","size":9751},"description":"眼镜/视光行业专用版 CRM：23 列配镜销售台账（含验光处方与瞳距）、会员储值/次卡/积分/等级、优惠券与充值赠送满减活动、佩戴适应与视力复查回访。与通用版「CRM 客户管理」的区别是把验光处方和配镜工艺做成了结构化字段。","firstParty":false,"accessModel":"app_subscription","license":{"spdxId":"MIT","name":"MIT 许可证"}}$json$::jsonb, NULL, now(), 'optical-cloud-session-20261222', false, now()
WHERE NOT EXISTS (
  SELECT 1 FROM shell_listing_version
  WHERE app_id = 'cn.kaypal.original.optical' AND version = '0.2.0' AND channel = 'stable'
);

-- 3) 撤回旧版 0.1.0（original-website）：已装旧版的壳既不能更新到 0.2.0（minShellVersion=1.2.10），
--    也不能继续用旧条目启动；必须升级到支持云启动的新壳后再从市集打开。
UPDATE shell_listing_version
   SET withdrawn = true, updated_at = now()
 WHERE app_id = 'cn.kaypal.original.optical' AND version = '0.1.0' AND channel = 'stable';

COMMIT;

SELECT app_id, lifecycle, pointers::text FROM shell_listing_app WHERE app_id = 'cn.kaypal.original.optical';
SELECT app_id, version, channel, withdrawn, length(entry::text) AS entry_len
  FROM shell_listing_version WHERE app_id = 'cn.kaypal.original.optical' ORDER BY version;
