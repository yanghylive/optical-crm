
\set ON_ERROR_STOP on
BEGIN;

-- 1) 删除云条目版本行
DELETE FROM shell_listing_version
 WHERE app_id = 'cn.kaypal.original.optical' AND version = '0.2.0' AND channel = 'stable';

-- 2) 恢复旧版 0.1.0（original-website）为可用状态并把 stable 指针切回
UPDATE shell_listing_version
   SET withdrawn = false, updated_at = now()
 WHERE app_id = 'cn.kaypal.original.optical' AND version = '0.1.0' AND channel = 'stable';

UPDATE shell_listing_app
   SET pointers = pointers || '{"stable":"0.1.0"}'::jsonb,
       updated_at = now()
 WHERE app_id = 'cn.kaypal.original.optical';

COMMIT;

SELECT app_id, lifecycle, pointers::text FROM shell_listing_app WHERE app_id = 'cn.kaypal.original.optical';
SELECT app_id, version, channel, withdrawn FROM shell_listing_version WHERE app_id = 'cn.kaypal.original.optical' ORDER BY version;
