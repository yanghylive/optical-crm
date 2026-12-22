#!/usr/bin/env node
'use strict';
/**
 * 阶段 2 · 博爱既有门店数据绑定工具（运维在服务器上执行，线下把绑定码交给店主本人）。
 *
 * 用法（在 app 目录）：
 *   node scripts/issue-bind-code.js [--ttl-minutes 60]   # 生成一次性绑定码（只输出一次，platform.json 只存哈希）
 *   node scripts/issue-bind-code.js status               # 查看待绑定码是否过期 / 已绑定租户 / 旧库计数（不输出任何令牌）
 *   node scripts/issue-bind-code.js revoke               # 作废当前待绑定码
 *
 * 说明：
 *   - 数据目录与服务端一致：优先 CRM_DATA_DIR，其次 app/data。
 *   - 店主从万象市集打开眼镜店 CRM（云端 owner 身份）后，在页面/接口提交该绑定码：
 *     POST /api/tenant/bind  { "code": "<绑定码>" }（需同源 Cookie 会话）。
 *   - 绑定会把 data/db.json 原样复制为 data/tenants/<tenantId>/db.json，并把原 data/db.json 保留作回滚源；
 *     云模式服务端不会自动读取 data/db.json，未绑定前不会泄露旧数据。
 *   - 脚本不打印、不落盘完整业务数据或任何知识库令牌；只打印计数与时间。
 */
const fs = require('fs');
const path = require('path');
const { TenantStore } = require('../lib/tenant-store');

function readArg(name, fallback) {
  const index = process.argv.indexOf('--' + name);
  if (index === -1) return fallback;
  const value = process.argv[index + 1];
  if (value === undefined) throw new Error('missing value for --' + name);
  return value;
}

function main() {
  const command = (process.argv[2] || 'issue').toLowerCase();
  const dataDir = process.env.CRM_DATA_DIR ? path.resolve(process.env.CRM_DATA_DIR) : path.join(__dirname, '..', 'data');
  const store = new TenantStore({
    dataDir,
    mode: 'cloud',
    legacyTenantId: process.env.CRM_LEGACY_TENANT_ID || 'legacy',
    createEmptyDb: () => ({ settings: {} }),
  });

  if (command === 'status') {
    process.stdout.write(JSON.stringify(store.getBindingStatus(), null, 2) + '\n');
    return;
  }
  if (command === 'revoke') {
    const platform = store.reloadPlatform();
    if (platform.pendingBinding) {
      delete platform.pendingBinding;
      store._persistPlatform();
      process.stdout.write('pending binding revoked\n');
    } else {
      process.stdout.write('no pending binding\n');
    }
    return;
  }
  if (command !== 'issue') throw new Error('unknown command: ' + command);

  const ttlMinutes = Number(readArg('ttl-minutes', '60'));
  if (!Number.isFinite(ttlMinutes) || ttlMinutes <= 0) throw new Error('--ttl-minutes must be a positive number');
  const result = store.createPendingBinding({ ttlMinutes });
  if (!result.ok) throw new Error('failed to create binding code: ' + result.error);
  // 绑定码只在这里输出一次；不写入日志/文件（platform.json 只保存 sha256 哈希）
  process.stdout.write('一次性绑定码（仅本次显示，请线下交给店主本人；过期时间 ' + result.expiresAt + '）：\n');
  process.stdout.write(result.code + '\n');
  process.stdout.write('店主从万象市集打开眼镜店 CRM 后，以店主身份提交该绑定码（POST /api/tenant/bind）。\n');
}

try {
  main();
} catch (error) {
  process.stderr.write(`[issue-bind-code] ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
