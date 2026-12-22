#!/usr/bin/env node
/* 给九字段绑定清单签名，产出壳安装链消费的 /signed-manifest/<name>.manifest.json。
 *
 * 用法：
 *   node sign-manifest.cjs <binding.json> <signed-manifest.json>
 *
 * 签名口径（与平台 src/lib/shell-contract/release-signing.ts、壳 installer.ts 逐字节一致）：
 *   1) 九字段固定顺序构造 payload：appId → appVersion → manifestDigest → artifactDigest →
 *      artifactPath → sbomPath → sbomDigest → supportedPlatforms → minShellVersion；
 *   2) digest = sha256(JSON.stringify(payload)) 的小写 hex（64 位）；
 *   3) 用 Ed25519 私钥对 **该 hex 字符串的 UTF-8 字节** 签名（不是 32 字节原始摘要）。
 *
 * 两种后端（与平台同口径，默认优先 PEM，其次 KMS）：
 *   - 本地 PEM（联调/staging）：
 *       SHELL_ARTIFACT_ED25519_PRIVATE_KEY_PEM  私钥 PEM（可用 \n 转义）
 *       可选 SHELL_ARTIFACT_KEY_ID（缺省 artifact-<16hex> 公钥派生）
 *   - KMS 网关（生产；进程内不持有私钥）：
 *       SHELL_ARTIFACT_KMS_ENDPOINT   POST { keyId, algorithm:'ed25519', message:<digestHex>, messageEncoding:'utf8' }
 *                                     → { signature:<base64>, keyId }
 *       可选 SHELL_ARTIFACT_KMS_TOKEN（Bearer）
 *       SHELL_ARTIFACT_PUBLIC_KEY_PEM 用于签后自证
 *
 * keyId 不得以 test- 开头，除非显式 SHELL_ARTIFACT_ALLOW_TEST_KEY=1（生产命名空间隔离）。
 * 本脚本只输出签名清单；私钥/令牌不会写入任何文件或日志。
 */
'use strict';
const fs = require('fs');
const crypto = require('crypto');

const BINDING_FIELDS = [
  'appId', 'appVersion', 'manifestDigest', 'artifactDigest', 'artifactPath',
  'sbomPath', 'sbomDigest', 'supportedPlatforms', 'minShellVersion',
];

function normalizePem(raw) {
  return String(raw || '').trim().replace(/\\n/g, '\n');
}

function sha256Hex(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function bindingDigest(binding) {
  const payload = {};
  for (const key of BINDING_FIELDS) payload[key] = binding[key];
  for (const key of BINDING_FIELDS) {
    if (payload[key] === undefined || payload[key] === null || payload[key] === '') {
      throw new Error(`绑定清单缺少字段：${key}`);
    }
  }
  return sha256Hex(JSON.stringify(payload));
}

function deriveKeyId(publicKeyPem) {
  return `artifact-${sha256Hex(publicKeyPem.replace(/\s+/g, '')).slice(0, 16)}`;
}

function assertKeyIdAllowed(keyId) {
  if (keyId.startsWith('test-') && process.env.SHELL_ARTIFACT_ALLOW_TEST_KEY !== '1') {
    throw new Error(`artifact keyId 不得带 test- 前缀（${keyId}）；联调请显式设 SHELL_ARTIFACT_ALLOW_TEST_KEY=1`);
  }
}

async function signDigest(digestHex, keyId) {
  const pem = normalizePem(process.env.SHELL_ARTIFACT_ED25519_PRIVATE_KEY_PEM);
  if (pem) {
    const publicKeyPem = crypto.createPublicKey(pem).export({ type: 'spki', format: 'pem' }).toString();
    return {
      signature: crypto.sign(null, Buffer.from(digestHex, 'utf8'), pem).toString('base64'),
      publicKeyPem,
      mode: 'local-pem',
    };
  }
  const endpoint = String(process.env.SHELL_ARTIFACT_KMS_ENDPOINT || '').trim();
  if (!endpoint) {
    throw new Error('未配置签名后端：需要 SHELL_ARTIFACT_ED25519_PRIVATE_KEY_PEM（联调）或 SHELL_ARTIFACT_KMS_ENDPOINT（生产）');
  }
  const token = String(process.env.SHELL_ARTIFACT_KMS_TOKEN || '').trim();
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ keyId, algorithm: 'ed25519', message: digestHex, messageEncoding: 'utf8' }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`KMS 签名失败：HTTP ${response.status}`);
  const body = await response.json();
  const signature = typeof body.signature === 'string' ? body.signature.trim() : '';
  if (!signature) throw new Error('KMS 响应缺少 signature');
  if (body.keyId !== undefined && body.keyId !== keyId) {
    throw new Error(`KMS 回显 keyId ${String(body.keyId)} 与请求 ${keyId} 不一致`);
  }
  const publicKeyPem = normalizePem(process.env.SHELL_ARTIFACT_PUBLIC_KEY_PEM);
  if (!publicKeyPem) throw new Error('KMS 模式需要 SHELL_ARTIFACT_PUBLIC_KEY_PEM 用于签后自证');
  return { signature, publicKeyPem: crypto.createPublicKey(publicKeyPem).export({ type: 'spki', format: 'pem' }).toString(), mode: 'kms' };
}

async function main() {
  const [bindingFile, outFile] = process.argv.slice(2);
  if (!bindingFile || !outFile) {
    console.error('用法：node sign-manifest.cjs <binding.json> <signed-manifest.json>');
    process.exitCode = 1;
    return;
  }
  const binding = JSON.parse(fs.readFileSync(bindingFile, 'utf8'));
  const digest = bindingDigest(binding);
  // keyId 需要在签名前确定：PEM 模式从私钥派生，KMS 模式取 env
  let keyId = String(process.env.SHELL_ARTIFACT_KEY_ID || '').trim();
  if (!keyId) {
    const pem = normalizePem(process.env.SHELL_ARTIFACT_ED25519_PRIVATE_KEY_PEM);
    const pub = pem
      ? crypto.createPublicKey(pem).export({ type: 'spki', format: 'pem' }).toString()
      : normalizePem(process.env.SHELL_ARTIFACT_PUBLIC_KEY_PEM);
    if (!pub) throw new Error('缺少 SHELL_ARTIFACT_KEY_ID 且无法从公钥/私钥派生');
    keyId = deriveKeyId(crypto.createPublicKey(pub).export({ type: 'spki', format: 'pem' }).toString());
  }
  assertKeyIdAllowed(keyId);
  const { signature, publicKeyPem, mode } = await signDigest(digest, keyId);
  const verified = crypto.verify(
    null,
    Buffer.from(digest, 'utf8'),
    publicKeyPem,
    Buffer.from(signature, 'base64'),
  );
  if (!verified) throw new Error('签后自证失败：签名与公钥不匹配');
  const signed = { ...binding, signature: { algorithm: 'ed25519', keyId, value: signature } };
  fs.writeFileSync(outFile, JSON.stringify(signed, null, 2) + '\n', 'utf8');
  console.log(JSON.stringify({ outFile, mode, keyId, bindingDigest: digest, verified }, null, 2));
}

main().catch((error) => {
  console.error(`[sign-manifest] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
