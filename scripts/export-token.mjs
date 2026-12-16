#!/usr/bin/env node
/**
 * 从本机 WorkBuddy 客户端里导出一份可用的 access token（一次性动作）。
 *
 * 为什么要这么麻烦：客户端把 token 用 AES-256-GCM 加密存在
 *   %LOCALAPPDATA%\CodeBuddyExtension\Data\Public\auth\workbuddy-desktop.info
 * 密钥在客户端自己的原生存储里（atRestSecretKey），所以只能借客户端的
 * Electron 运行时解密一次。解出来的 token 就是 GitHub Actions 里要用的
 * secret WB_TOKEN，有效期约 28 天，到期再跑一遍这个脚本即可。
 *
 * 用法：
 *   npm run token                    # 导出 + 打印（含账号、到期时间）
 *   npm run token -- --verify        # 顺便调一次查询接口，确认 token 真能用
 *   npm run token -- --json          # 机器可读（方便自己塞进 gh secret set）
 *   npm run token -- --clip          # 复制到剪贴板（Windows/macOS）
 *   npm run token -- --out token.txt # 写到文件，不往终端里刷
 *
 * 环境变量：
 *   WORKBUDDY_EXE   指定客户端可执行文件（默认自动找）
 *   WB_AUTH_FILE    指定凭据文件（默认 %LOCALAPPDATA% 下那个）
 *
 * 安全提示：token 等同于你的登录态，别提交、别贴到公开地方。
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const EXE_CANDIDATES = [
  process.env.WORKBUDDY_EXE,
  "F:\\WorkBuddy\\WorkBuddy.exe",
  "C:\\Program Files\\WorkBuddy\\WorkBuddy.exe",
  "C:\\Program Files (x86)\\WorkBuddy\\WorkBuddy.exe",
  join(process.env.LOCALAPPDATA ?? "", "Programs", "WorkBuddy", "WorkBuddy.exe"),
  join(process.env.LOCALAPPDATA ?? "", "WorkBuddy", "WorkBuddy.exe"),
  join(process.env.ProgramFiles ?? "", "Tencent", "WorkBuddy", "WorkBuddy.exe"),
  "/Applications/WorkBuddy.app/Contents/MacOS/WorkBuddy",
].filter((item) => typeof item === "string" && item.length > 0);

const AUTH_FILE_CANDIDATES = [
  process.env.WB_AUTH_FILE,
  join(process.env.LOCALAPPDATA ?? "", "CodeBuddyExtension", "Data", "Public", "auth", "workbuddy-desktop.info"),
  join(homedir(), "Library", "Application Support", "CodeBuddyExtension", "Data", "Public", "auth", "workbuddy-desktop.info"),
  join(homedir(), ".config", "CodeBuddyExtension", "Data", "Public", "auth", "workbuddy-desktop.info"),
].filter((item) => typeof item === "string" && item.length > 0);

const AUTH_REASONS = {
  INVALID_FORMAT: "登录凭据格式无效，请检查凭据来源和客户端版本",
  UNSUPPORTED_ENVELOPE: "尚不支持此加密凭据格式（只支持 sym-v1 / suite 1），请更新脚本",
  RUNTIME_NOT_FOUND: "未找到 WorkBuddy 客户端，请用 WORKBUDDY_EXE 指定其可执行文件",
  INVALID_RUNTIME_PATH: "WORKBUDDY_EXE 不是可用的可执行文件，请核对路径",
  RUNTIME_UNAVAILABLE: "客户端运行时不支持所需的原生存储接口，请确认客户端已登录并更新到新版",
  KEY_MISMATCH: "凭据与所选客户端的密钥不匹配，请用 WORKBUDDY_EXE 指定正确的客户端",
  DECRYPT_FAILED: "加密凭据认证失败，请检查客户端版本及凭据是否完整",
  HELPER_TIMEOUT: "解密助手超时（客户端可能正在升级），请稍后重试",
  HELPER_PROTOCOL: "凭据助手返回无效结果，请检查客户端和脚本版本",
};

// 与 signin.py 的 AUTH_HELPER_JS 同一套逻辑：用客户端原生存储拿 atRestSecretKey，
// 再按 AAD 构造 AES-256-GCM 解信封。argv 里只有固定代码，密文走 stdin。
const HELPER_JS = String.raw`
'use strict';
const crypto = require('crypto');
const inputLimit = 65536;
const failure = reason => { throw {reason}; };
const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
function base64(value, length) {
  if (typeof value !== 'string' || value.length > inputLimit) failure('INVALID_FORMAT');
  const bytes = Buffer.from(value, 'base64');
  if (bytes.toString('base64') !== value || (length !== undefined && bytes.length !== length))
    failure('INVALID_FORMAT');
  return bytes;
}
function utf8(bytes) {
  const text = bytes.toString('utf8');
  if (!Buffer.from(text, 'utf8').equals(bytes)) failure('INVALID_FORMAT');
  return text;
}
function decode(value) {
  if (!object(value) || Object.keys(value).sort().join(',') !== '$wbEncrypted,envelope' || value.$wbEncrypted !== 1)
    failure('UNSUPPORTED_ENVELOPE');
  let envelope;
  try { envelope = JSON.parse(utf8(base64(value.envelope))); }
  catch (e) { failure(e.reason || 'INVALID_FORMAT'); }
  if (!object(envelope) || !Number.isInteger(envelope.suite)) failure('INVALID_FORMAT');
  if (envelope.suite !== 1) failure('UNSUPPORTED_ENVELOPE');
  if (Object.keys(envelope).sort().join(',') !== 'authTag,ciphertext,keyId,nonce,suite' ||
      typeof envelope.keyId !== 'string' || !/^[0-9a-f]{16}$/.test(envelope.keyId)) failure('INVALID_FORMAT');
  return {keyId: envelope.keyId, nonce: base64(envelope.nonce, 12),
    tag: base64(envelope.authTag, 16), ciphertext: base64(envelope.ciphertext)};
}
function nativeStorage() {
  try {
    const storage = process._linkedBinding('electron_browser_workbuddy_storage');
    if (typeof storage.loggerGet !== 'function') failure('RUNTIME_UNAVAILABLE');
    return storage;
  } catch (_) { failure('RUNTIME_UNAVAILABLE'); }
}
function decrypt(envelope) {
  let payload;
  try { payload = JSON.parse(nativeStorage().loggerGet()); }
  catch (_) { failure('RUNTIME_UNAVAILABLE'); }
  let key;
  let plaintext;
  try {
    if (!object(payload) || payload.version !== 1) failure('RUNTIME_UNAVAILABLE');
    let secret;
    try { secret = base64(payload.atRestSecretKey, 32); }
    catch (_) { failure('RUNTIME_UNAVAILABLE'); }
    const empty = secret.every(b => b === 0);
    secret.fill(0);
    if (empty) failure('RUNTIME_UNAVAILABLE');
    key = crypto.createHash('sha256').update(payload.atRestSecretKey, 'utf8').digest();
    payload = null;
    if (crypto.createHash('sha256').update(key).digest('hex').slice(0, 16) !== envelope.keyId)
      failure('KEY_MISMATCH');
    const lp = s => {
      const bytes = Buffer.from(s, 'utf8');
      const length = Buffer.alloc(4); length.writeUInt32BE(bytes.length);
      return Buffer.concat([length, bytes]);
    };
    const aad = Buffer.concat([Buffer.from('WB-AAD\0', 'ascii'), Buffer.from([1]),
      lp('WBEV1'), lp('sym-v1'), Buffer.from([0, 0, 0, 1]), lp(envelope.keyId), Buffer.from([2, 0, 0])]);
    try {
      const cipher = crypto.createDecipheriv('aes-256-gcm', key, envelope.nonce, {authTagLength: 16});
      cipher.setAAD(aad); cipher.setAuthTag(envelope.tag);
      plaintext = Buffer.concat([cipher.update(envelope.ciphertext), cipher.final()]);
    } catch (_) { failure('DECRYPT_FAILED'); }
    const token = utf8(plaintext);
    if (!token.length || token.length > 32768 || !/^[A-Za-z0-9._~+\/-]+=*$/.test(token))
      failure('INVALID_FORMAT');
    return token;
  } finally {
    if (key) key.fill(0);
    if (plaintext) plaintext.fill(0);
  }
}
let chunks = [], size = 0;
function reply(value) {
  process.stdout.write(JSON.stringify({version: 1, ...value}), () => process.exit(value.ok ? 0 : 1));
}
process.stdin.on('data', chunk => {
  size += chunk.length;
  if (size > inputLimit) reply({ok: false, reason: 'INVALID_FORMAT'});
  else chunks.push(chunk);
});
process.stdin.on('error', () => reply({ok: false, reason: 'HELPER_PROTOCOL'}));
process.stdin.on('end', () => {
  try {
    const request = JSON.parse(utf8(Buffer.concat(chunks))); chunks = [];
    if (!object(request) || request.version !== 1) failure('HELPER_PROTOCOL');
    if (request.operation === 'probe') {
      nativeStorage();
      if (!crypto.getCiphers().includes('aes-256-gcm')) failure('RUNTIME_UNAVAILABLE');
      reply({ok: true, electron: process.versions.electron || 'unknown'});
    } else if (request.operation === 'decrypt') {
      reply({ok: true, accessToken: decrypt(decode(request.value))});
    } else failure('HELPER_PROTOCOL');
  } catch (e) {
    const reasons = ['INVALID_FORMAT','UNSUPPORTED_ENVELOPE','RUNTIME_UNAVAILABLE',
      'KEY_MISMATCH','DECRYPT_FAILED','HELPER_PROTOCOL'];
    reply({ok: false, reason: reasons.includes(e.reason) ? e.reason : 'HELPER_PROTOCOL'});
  }
});
`;

const HELPER_TIMEOUT_MS = 20_000;

function fail(message, hint) {
  console.error(`✖ ${message}`);
  if (hint) console.error(`  ${hint}`);
  process.exitCode = 1;
}

function findExisting(candidates, what) {
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  throw new Error(`没找到${what}。候选路径都试过了：\n  ${candidates.join("\n  ")}`);
}

/**
 * 新版 WorkBuddy 的 WorkBuddy.exe 只是一个启动器：它会把 activation-log 打到
 * stdout，真正的 Electron 在 versions/<版本>/WorkBuddy-app.exe。
 * 助手需要的是能响应 ELECTRON_RUN_AS_NODE 的后者，所以这里把启动器换成运行时。
 */
export function resolveRuntimeExe(exePath) {
  const installDir = dirname(exePath);
  const versionsDir = join(installDir, "versions");
  if (!existsSync(versionsDir)) return exePath;

  const candidates = [];
  try {
    const record = readFileSync(join(installDir, "activation.record"), "utf8")
      .split(/\r?\n/)
      .map((line) => line.trim());
    // activation.record 第 4 行是当前健康版本；只接受像版本号的内容。
    if (/^\d+\.\d+\.\d+(?:[.-][0-9A-Za-z.-]+)?$/.test(record[3] ?? "")) {
      candidates.push(record[3]);
    }
  } catch {
    // 老版本客户端没有这个文件，继续按目录里的版本兜底。
  }
  try {
    const installed = readdirSync(versionsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map((entry) => entry.name)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    candidates.push(...installed);
  } catch {
    // 读不到 versions 就按原路径试。
  }

  for (const version of candidates) {
    const runtime = join(versionsDir, version, "WorkBuddy-app.exe");
    if (existsSync(runtime)) return runtime;
  }
  return exePath;
}

function decodeJwt(token) {
  const payload = token.split(".")[1];
  if (!payload) return undefined;
  try {
    const normalized = payload.replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(Buffer.from(normalized, "base64").toString("utf8"));
  } catch {
    return undefined;
  }
}

function callHelper(exe, envelope) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, ["-e", HELPER_JS], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(AUTH_REASONS.HELPER_TIMEOUT));
    }, HELPER_TIMEOUT_MS);

    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", () => {
      clearTimeout(timer);
      const parsed = parseHelperOutput(stdout);
      if (!parsed) {
        return reject(new Error(`${AUTH_REASONS.HELPER_PROTOCOL}${stderr.trim() ? `：${stderr.trim().slice(0, 300)}` : ""}`));
      }
      if (parsed.ok && typeof parsed.accessToken === "string") return resolve(parsed.accessToken);
      const reason = AUTH_REASONS[parsed.reason] ?? parsed.reason ?? "解密失败";
      return reject(new Error(reason));
    });

    child.stdin.end(JSON.stringify({ version: 1, operation: "decrypt", value: envelope }));
  });
}

/** 助手正常只输出一行 JSON；容忍 Electron 在前后夹带的其它日志行。 */
export function parseHelperOutput(stdout) {
  const attempts = [
    stdout.trim(),
    ...stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).reverse(),
  ];
  for (const attempt of attempts) {
    try {
      const parsed = JSON.parse(attempt);
      if (parsed && typeof parsed === "object" && typeof parsed.ok === "boolean") return parsed;
    } catch {
      // 不是 JSON 的输出行，继续找下一行。
    }
  }
  return undefined;
}

async function verifyToken(token, userId) {
  const response = await fetch("https://copilot.tencent.com/v2/billing/meter/checkin-activity-status", {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      "X-User-Id": userId,
      "User-Agent": "WorkBuddy",
    },
    body: "{}",
  });
  const text = await response.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: response.status, json, text };
}

function copyToClipboard(text) {
  const command = process.platform === "win32" ? ["clip"] : process.platform === "darwin" ? ["pbcopy"] : ["xclip", "-selection", "clipboard"];
  return new Promise((resolve, reject) => {
    const child = spawn(command[0], command.slice(1), { stdio: ["pipe", "ignore", "ignore"] });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`剪贴板命令退出码 ${code}`))));
    child.stdin.end(text);
  });
}

async function main() {
  const args = process.argv.slice(2);
  const asJson = args.includes("--json");
  const verify = args.includes("--verify");
  const clip = args.includes("--clip");
  const outIndex = args.indexOf("--out");
  const outPath = outIndex >= 0 ? args[outIndex + 1] : undefined;

  let exe;
  let authFile;
  try {
    exe = findExisting(EXE_CANDIDATES, " WorkBuddy 客户端");
    exe = resolveRuntimeExe(exe);
    authFile = findExisting(AUTH_FILE_CANDIDATES, " WorkBuddy 凭据文件");
  } catch (error) {
    return fail(error.message, "先登录一次 WorkBuddy 客户端，再用 WORKBUDDY_EXE / WB_AUTH_FILE 指定路径");
  }

  let store;
  try {
    store = JSON.parse(readFileSync(authFile, "utf8"));
  } catch (error) {
    return fail(`凭据文件不是合法 JSON：${error.message}`);
  }

  const envelope = store?.auth?.accessToken;
  if (!envelope || typeof envelope !== "object") {
    return fail("凭据文件里没有 auth.accessToken，先在客户端里登录");
  }

  let token;
  try {
    token = await callHelper(exe, envelope);
  } catch (error) {
    return fail(
      `导出失败：${error.message}`,
      "确认 WorkBuddy 已登录且不在升级；仍失败时可用 WORKBUDDY_EXE 指定 versions/<版本>/WorkBuddy-app.exe",
    );
  }

  const claims = decodeJwt(token) ?? {};
  const userId = typeof claims.sub === "string" ? claims.sub : "";
  const nickname =
    (typeof claims.nickname === "string" && claims.nickname) ||
    (typeof store?.account?.nickname === "string" ? store.account.nickname : "") ||
    "";
  const expSeconds = typeof claims.exp === "number" ? claims.exp : undefined;
  const expiresAt = expSeconds ? new Date(expSeconds * 1000) : undefined;
  const daysLeft = expiresAt ? Math.floor((expiresAt.getTime() - Date.now()) / 86_400_000) : undefined;

  let verification;
  if (verify) {
    try {
      verification = await verifyToken(token, userId);
    } catch (error) {
      verification = { error: error.message };
    }
  }

  if (outPath) writeFileSync(outPath, token, { encoding: "utf8", mode: 0o600 });
  if (clip) {
    try {
      await copyToClipboard(token);
    } catch (error) {
      console.error(`! 复制到剪贴板失败：${error.message}`);
    }
  }

  if (asJson) {
    console.log(
      JSON.stringify(
        {
          token,
          userId,
          nickname,
          expiresAt: expiresAt?.toISOString(),
          daysLeft,
          authFile,
          exe,
          ...(verification ? { verification } : {}),
        },
        null,
        2,
      ),
    );
    return;
  }

  console.log("WorkBuddy 凭据导出");
  console.log(`  凭据文件  ${authFile}`);
  console.log(`  客户端    ${exe}`);
  console.log(`  账号      ${nickname || "(未知)"}${userId ? ` · ${userId}` : ""}`);
  if (expiresAt) {
    const local = expiresAt.toLocaleString("zh-CN", { hour12: false });
    console.log(`  token 到期 ${local}（还剩 ${daysLeft} 天）`);
  }
  if (verification) {
    if ("error" in verification) {
      console.log(`  接口校验  失败：${verification.error}`);
    } else {
      const data = verification.json?.data ?? {};
      console.log(
        `  接口校验  HTTP ${verification.status} · code=${verification.json?.code ?? "-"} · 今日已签到=${data.today_checked_in ?? "-"} · 连续 ${data.streak_days ?? "-"} 天 · 累计 ${data.total_credits ?? "-"}`,
      );
    }
  }
  if (outPath) console.log(`\n已写入 ${outPath}（别提交它，.gitignore 里已经忽略了 token.txt）`);
  if (clip) console.log("\n已复制到剪贴板。");
  if (!outPath) {
    console.log("\n加到 GitHub：仓库 → Settings → Secrets and variables → Actions → New repository secret");
    console.log("Name: WB_TOKEN");
    console.log("Secret: 下面这一整行（不要把 Bearer 前缀带进去）\n");
    console.log(token);
  }
  console.log("\n这个 token 等同于你的登录态：别提交、别发群。到期重新跑一次 npm run token。");
}

const invokedDirectly = Boolean(process.argv[1]) && pathToFileURL(process.argv[1]).href === import.meta.url;
if (invokedDirectly) {
  main().catch((error) => fail(`未预期的错误：${error.stack ?? error.message}`));
}
