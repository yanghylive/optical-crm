# 眼镜店 CRM 云应用条目（0.2.0）发布与回滚 Runbook

> 目标：把 `cn.kaypal.original.optical` 从 `original-website` 外链条目切换为
> `remote-web + kaypal-app-session` 云应用条目（不改变 appId / SKU / 商品身份）。
>
> 物料由 `node build-cloud-listing.cjs` 确定性生成（本目录全部文件）；**正式签名由平台 KMS 完成**，
> 本仓库不生成、不保存任何私钥或令牌。

## 0. 变更摘要

| 项 | 旧（0.1.0，线上） | 新（0.2.0） |
|---|---|---|
| `entry` | `remote-web` | `remote-web` |
| `launchMode` | `original-website` | **移除** |
| `authContract` | 无 | `{type:'kaypal-app-session', audience:appId, tokenTtlSeconds:300, refresh:'shell-mediated'}` |
| `dataScope` | 全 `false` | `{tenant:true, workspace:false, user:true, device:false}` |
| `accessModel` | 读路径派生（SKU） | 固定 `app_subscription`（读路径仍由服务端派生） |
| `minShellVersion` | `0.1.66` | `1.2.10`（支持 optical 云入口的壳版本） |
| `artifact` | 原站描述符包 | 云入口静态包（`index.html` + `icon.png` + `NOTICE.txt`） |
| 制品/清单 | 仅 `.bin` | `.bin` + `.cdx.json` SBOM + `/signed-manifest/...manifest.json`（九字段 Ed25519 签名） |

`appId` / `name` / `canonicalOrigin`（`https://optical.opensource.kaypal.cn`）/ `allowedOrigins` /
`publisher` / `category` / 图标（`icon.webp`，sha256 不变）/ SKU 绑定（`optical-crm` / `ent.cn.kaypal.original.optical`）均不变。

## 1. 前置条件（缺一不可）

1. **平台 K1–K5 已部署**：`CLOUD_SESSION_APP_IDS` 含 `cn.kaypal.original.optical`、
   `launch` 协议闸按 `entry.launchMode === 'original-website'` 判定、
   `getCloudDeliveryAccessModel('cn.kaypal.original.optical') === 'app_subscription'`。
2. **OIDC client（K4）已入库**（`active=true`）：
   - `appKey` / `clientId` = `cn.kaypal.original.optical`
   - `launchUrl` = `https://optical.opensource.kaypal.cn/api/kaypal/launch`
   - `redirectUris` 至少包含 `https://optical.opensource.kaypal.cn/`
   - 可用平台 `scripts/seed-oidc-clients.ts`（本次已新增该条）；生产也可直接核对/写入 `OidcClient` 表。
3. **App Credential（K5）已注入两侧**（同一 `apiKey`，只在服务端）：
   - 生成（在平台仓库根目录执行，一次性输出，不落盘）：
     `node scripts/issue-cloud-app-credential.cjs --app-id cn.kaypal.original.optical --days 365 --format both`
   - 平台：把 `platform-entry` 那行 JSON 追加进 `KAYPAL_APP_CREDENTIALS_JSON` 数组并重启平台进程。
   - CRM 后端：设置 `KAYPAL_APP_CREDENTIAL=<同一 apiKey>`、`KAYPAL_APP_ID=cn.kaypal.original.optical`。
   - 不得把该值写入仓库、工单、文档、聊天或日志。
4. **新壳 1.2.10 已发布到更新通道**（`cloud-entry-policy.ts` 已登记 `cn.kaypal.original.optical → /api/kaypal/launch`，
   目录 `minShellVersion=1.2.10` 依赖它）。**先发壳，后切目录**。
5. **CRM v1.8.0 已部署**（可先以 `DEPLOY_MODE=standalone` 上线，行为与 v1.7.0 等价），
   并确认 `https://optical.opensource.kaypal.cn/api/kaypal/launch` 经现有 Nginx `/api` 反代能到达 Node。
6. **K6 权益**：`accessModel=app_subscription` 要求组织持有有效 `AppEntitlement`
   （商品价目/测试支付/发放验收尚未完成时，launch 会按设计返回 403；可先用平台后台给博爱组织与测试组织手工发权益验收）。
7. 博爱对应的 Kaypal `Tenant` 与店主 owner 账号已存在（已确认）。

## 2. 制品、SBOM 与签名清单上传

```bash
# 本地产物（仓库 deploy/wanxiang-listing/cloud/）
#   cn.kaypal.original.optical-0.2.0.bin        sha256 = 32a0db8870bbb2ad31782f254e893f109676b6a4285e2e61c98123a493b4d098 (9751 B)
#   cn.kaypal.original.optical-0.2.0.cdx.json   sha256 = 71a64cdb3b601bcae63cac6832df6be651c25f35939da2a97201a7f968170288
#   cn.kaypal.original.optical-0.2.0.binding.json  （九字段绑定，待签名）
#   catalog-entry.cloud.json / apply-cloud.sql / rollback-cloud.sql
```

1. 上传制品与 SBOM（正式服 `kaypal-prod`，`/www/kaypal-artifact-repo/` 为 `vip.kaypal.cn` 根）：
   ```bash
   scp cloud/cn.kaypal.original.optical-0.2.0.bin          kaypal-prod:/www/kaypal-artifact-repo/artifact/
   scp cloud/cn.kaypal.original.optical-0.2.0.cdx.json     kaypal-prod:/www/kaypal-artifact-repo/sbom/
   ```
   图标未变化（`/www/kaypal-artifact-repo/assets/cn.kaypal.original.optical/icon.webp` 已存在）。
2. **用生产 KMS 签名**（在配置了 `SHELL_ARTIFACT_KMS_ENDPOINT` / `SHELL_ARTIFACT_PUBLIC_KEY_PEM` / `SHELL_ARTIFACT_KEY_ID` 的发布环境执行；
   算法与平台 `src/lib/shell-contract/release-signing.ts` 完全一致：对九字段 JSON 的 sha256 hex 的 UTF-8 字节做 Ed25519 签名）：
   ```bash
   node sign-manifest.cjs cloud/cn.kaypal.original.optical-0.2.0.binding.json cloud/cn.kaypal.original.optical-0.2.0.manifest.signed.json
   ```
   （联调可用 `SHELL_ARTIFACT_ED25519_PRIVATE_KEY_PEM` + `SHELL_ARTIFACT_ALLOW_TEST_KEY=1`，产物**不得**进生产。）
3. 把签好的清单放到 `vip.kaypal.cn` 的 `/signed-manifest/` 实际服务位置（与既有应用一致）：
   ```bash
   scp cloud/cn.kaypal.original.optical-0.2.0.manifest.signed.json \
       kaypal-prod:/www/kaypal-artifact-repo/signed-manifest/cn.kaypal.original.optical-0.2.0.manifest.json
   ```
   若正式服 `/signed-manifest/` 由平台 `SHELL_ARTIFACT_MANIFESTS_DIR` 提供，则放到该目录同名文件。
4. 公网校验（应均为 200，且带 `ed25519` 签名 `keyId`）：
   ```bash
   curl -fsS https://vip.kaypal.cn/signed-manifest/cn.kaypal.original.optical-0.2.0.manifest.json
   curl -fsSI https://vip.kaypal.cn/artifact/cn.kaypal.original.optical-0.2.0.bin
   curl -fsSI https://vip.kaypal.cn/sbom/cn.kaypal.original.optical-0.2.0.cdx.json
   ```

## 3. 切换顺序（建议维护窗口内原子完成 3–4 步）

1. **已提前完成**：平台 K1–K5 上线；CRM v1.8.0 以 `DEPLOY_MODE=standalone` 上线；壳 1.2.10 发布；制品/SBOM/签名清单就绪。
2. **发布云目录条目**（3 秒内生效，无需重启平台）：
   ```bash
   scp cloud/apply-cloud.sql kaypal-prod:/tmp/optical-apply-cloud.sql
   ssh kaypal-prod 'docker exec -i kaypal-postgres-baota psql -U kaypal_user -d kaypal_db -f - < /tmp/optical-apply-cloud.sql'
   ```
   该 SQL 在一个事务里：登记 `0.2.0` 版本 → app 行 `stable` 指针切到 `0.2.0` → 旧版 `0.1.0` 置 `withdrawn=true`
   （旧壳既无法装 0.2.0——`minShellVersion=1.2.10`——也无法继续启动 0.1.0，从而强制升级到新壳）。
3. **切换 CRM 为云模式**：设置后端环境变量并重启 CRM 容器/进程：
   ```
   DEPLOY_MODE=cloud
   KAYPAL_API_ORIGIN=https://vip.kaypal.cn
   KAYPAL_APP_ID=cn.kaypal.original.optical
   KAYPAL_APP_CREDENTIAL=<K5 生成的同一 apiKey，仅密钥注入>
   PUBLIC_BASE_URL=https://optical.opensource.kaypal.cn
   ```
   云模式下 `/api/login`、`/api/changePassword` 返回 410；`/api/kaypal/launch` 启用；数据落在
   `CRM_DATA_DIR/tenants/<tenantId>/db.json`（博爱现有 `data/db.json` 的迁移与绑定见阶段 2 方案，未在这次发布中执行）。
4. **验收**：
   - `curl -fsS https://kaypal.cn/api/v1/apps/cn.kaypal.original.optical` → `version=0.2.0`、无 `launchMode`、有 `authContract`、`dataScope.tenant=true`、`accessModel=app_subscription`；
   - 用壳 1.2.10（已登录、org 有权益）从市集打开 → 安装 0.2.0 → 地址栏最终为 `/`（无 `launch_code`），Cookie `oc_session` 为 `HttpOnly; Secure; SameSite=Lax`；
   - 无权益组织/直连 CRM 未带 Cookie → 401/403；移除成员或撤销权益后下一次请求立即失效；
   - 旧壳（<1.2.10）打开光学时被引导升级新壳（不能打开 0.1.0）。

## 4. 回滚

```bash
# 1) 恢复目录（stable → 0.1.0、0.1.0 撤销状态恢复、删 0.2.0 行）
scp cloud/rollback-cloud.sql kaypal-prod:/tmp/optical-rollback-cloud.sql
ssh kaypal-prod 'docker exec -i kaypal-postgres-baota psql -U kaypal_user -d kaypal_db -f - < /tmp/optical-rollback-cloud.sql'
# 2) CRM 回到 standalone（v1.8.0 standalone 行为等价 v1.7.0；或直接回退到 v1.7.0 镜像 + 旧 db.json 备份）
#    设置 DEPLOY_MODE=standalone 并重启；旧密码登录恢复
```
制品/SBOM/签名清单文件可保留（不被引用的版本不可见），无需删除。

## 5. 仓库内检查

```bash
# 重新生成全部物料（确定性；会覆盖 cloud/ 下同名文件）
cd deploy/wanxiang-listing && node build-cloud-listing.cjs
```
