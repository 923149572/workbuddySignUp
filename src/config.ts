import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import YAML from "yaml";
import { maskSecret } from "./util.js";

export interface TelegramConfig {
  token: string;
  chat_id: string;
}

export interface NotifyConfig {
  wecom?: string;
  serverchan?: string;
  bark?: string;
  telegram?: TelegramConfig;
}

export interface ExpectConfig {
  code_path?: string;
  success_values: Array<string | number>;
  already_values: Array<string | number>;
  auth_expired_values: Array<string | number>;
  message_path?: string;
  reward_path?: string;
}

export interface Options {
  timeout_ms: number;
  retries: number;
  timezone: string;
  history_file: string;
  state_file: string;
}

export interface RequestConfig {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: string;
}

export interface Config {
  account: { name: string; cookie: string };
  request: RequestConfig;
  expect: ExpectConfig;
  options: Options;
  auth: AuthConfig;
  notify?: NotifyConfig;
  /** 非致命问题，例如某个环境变量没设置 */
  warnings: string[];
  sourcePath: string;
}

export interface AuthConfig {
  /**
   * 从 `Authorization: Bearer <JWT>` 里取出 sub，自动补成 X-User-Id。
   * 有些接口（例如 WorkBuddy 的 billing）要求带一个用户标识，而它就在 token 里。
   */
  deriveUserIdFromToken: boolean;
}

export class ConfigError extends Error {}

export const DEFAULT_EXPECT: ExpectConfig = {
  code_path: undefined,
  success_values: [0, 200, "success", "ok"],
  already_values: [1001, 40001],
  auth_expired_values: [401, 403],
  message_path: undefined,
  reward_path: undefined,
};

export const DEFAULT_OPTIONS: Options = {
  timeout_ms: 15_000,
  retries: 2,
  timezone: "Asia/Shanghai",
  history_file: "data/history.jsonl",
  state_file: "data/state.json",
};

type Dict = Record<string, unknown>;

function isDict(value: unknown): value is Dict {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return undefined;
}

function asNumber(value: unknown, fallback: number): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function asValueList(value: unknown): Array<string | number> | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: Array<string | number> = [];
  for (const item of value) {
    if (typeof item === "string" || typeof item === "number") out.push(item);
  }
  return out;
}

function asBoolean(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  return undefined;
}

/** `Bearer xxx` → `xxx` */
export function bearerToken(authorization: string | undefined): string {
  if (!authorization) return "";
  const match = /^bearer\s+(\S+)$/i.exec(authorization.trim());
  return match?.[1] ?? "";
}

/** 解出 JWT 的 payload；不是 JWT 或解不出来就返回 undefined（不校验签名） */
export function decodeJwtPayload(token: string): Dict | undefined {
  const parts = token.split(".");
  const payload = parts[1];
  if (parts.length < 2 || !payload) return undefined;
  try {
    const normalized = payload.replace(/-/g, "+").replace(/_/g, "/");
    const parsed: unknown = JSON.parse(Buffer.from(normalized, "base64").toString("utf8"));
    return isDict(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

interface EnvExpansion {
  value: unknown;
  missing: string[];
}

/** 递归替换 `${VAR}`；缺失的变量替换成空串并记录，避免直接崩掉 */
function expandEnv(input: unknown, missing: Set<string>): unknown {
  if (typeof input === "string") {
    return input.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name: string) => {
      const found = process.env[name];
      if (found === undefined) {
        missing.add(name);
        return "";
      }
      return found;
    });
  }
  if (Array.isArray(input)) {
    return input.map((item) => expandEnv(item, missing));
  }
  if (isDict(input)) {
    const out: Dict = {};
    for (const [key, value] of Object.entries(input)) {
      out[key] = expandEnv(value, missing);
    }
    return out;
  }
  return input;
}

function getHeader(headers: Record<string, string>, name: string): string | undefined {
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) return value;
  }
  return undefined;
}

function setHeader(headers: Record<string, string>, name: string, value: string): void {
  const target = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === target && key !== name) delete headers[key];
  }
  headers[name] = value;
}

export function loadConfig(
  configPath: string,
  options: { requireCredential?: boolean; allowPlaceholder?: boolean } = {},
): Config {
  const requireCredential = options.requireCredential ?? true;
  const allowPlaceholder = options.allowPlaceholder ?? false;
  const absolute = resolve(configPath);
  if (!existsSync(absolute)) {
    throw new ConfigError(
      [
        `找不到配置文件：${absolute}`,
        "先复制一份模板：",
        "  Windows:      Copy-Item config.example.yaml config.yaml",
        "  macOS/Linux:  cp config.example.yaml config.yaml",
        "然后用 `npm run capture -- --from-curl curl.txt` 把抓到的签到请求写进去。",
      ].join("\n"),
    );
  }

  let parsed: unknown;
  try {
    parsed = YAML.parse(readFileSync(absolute, "utf8"), { prettyErrors: true });
  } catch (error) {
    throw new ConfigError(`配置文件不是合法 YAML：${(error as Error).message}`);
  }
  if (!isDict(parsed)) {
    throw new ConfigError("配置文件顶层必须是一个映射（key: value）");
  }

  const missing = new Set<string>();
  const expanded = expandEnv(parsed, missing) as Dict;
  const warnings: string[] = [];
  if (missing.size > 0) {
    warnings.push(
      `以下环境变量未设置，已按空值处理：${[...missing].join(", ")}（本地调试可直接把值写进 config.yaml）`,
    );
  }

  const accountRaw = isDict(expanded.account) ? expanded.account : {};
  const requestRaw = isDict(expanded.request) ? expanded.request : {};

  const headers: Record<string, string> = {};
  if (isDict(requestRaw.headers)) {
    for (const [key, value] of Object.entries(requestRaw.headers)) {
      const text = asString(value);
      if (text !== undefined) headers[key.trim()] = text;
    }
  }

  const accountCookie = asString(accountRaw.cookie)?.trim() ?? "";
  const headerCookie = getHeader(headers, "cookie")?.trim() ?? "";
  const cookie = accountCookie || headerCookie;

  const rawAuthorization = getHeader(headers, "authorization")?.trim() ?? "";
  const bearer = bearerToken(rawAuthorization);
  // `Authorization: Bearer ${WB_TOKEN}` 里变量没注入时只剩下 "Bearer"，按没凭据处理
  const authorization = bearer ? rawAuthorization : rawAuthorization && !/^bearer$/i.test(rawAuthorization) ? rawAuthorization : "";
  const authRaw = isDict(expanded.auth) ? expanded.auth : {};
  const auth: AuthConfig = {
    deriveUserIdFromToken: asBoolean(authRaw.derive_user_id_from_token) ?? false,
  };

  const url = asString(requestRaw.url)?.trim() ?? "";
  const method = (asString(requestRaw.method)?.trim() || "POST").toUpperCase();

  let body: string | undefined;
  const bodyRaw = requestRaw.body ?? requestRaw.data;
  if (typeof bodyRaw === "string") {
    body = bodyRaw;
  } else if (bodyRaw !== undefined) {
    body = JSON.stringify(bodyRaw);
  }

  if (!url) {
    throw new ConfigError("缺少 request.url：抓包后运行 `npm run capture -- --from-curl curl.txt` 自动生成");
  }
  if (url.includes("REPLACE_ME") && !allowPlaceholder) {
    throw new ConfigError(
      [
        "request.url 还是模板占位符，还没有填真实的签到接口。",
        "请按 README 的「第一步：抓到签到请求」操作，然后运行：",
        "  npm run capture -- --from-curl curl.txt",
      ].join("\n"),
    );
  }
  if (!/^https?:\/\//i.test(url)) {
    throw new ConfigError(`request.url 必须以 http:// 或 https:// 开头，当前是：${url}`);
  }
  if (requireCredential && !cookie && !authorization) {
    throw new ConfigError(
      [
        "没有登录凭据。签到依赖登录态，二选一：",
        "  1. Cookie 方案：把浏览器/客户端里的 Cookie 整段复制到 config.yaml 的 account.cookie",
        "     （或在抓包时由 capture 自动带入），也可用环境变量：cookie: \"${WB_COOKIE}\"",
        "  2. Token 方案（推荐，GitHub Actions 就是用它）：在 request.headers 里加",
        "     Authorization: \"Bearer ${WB_TOKEN}\"，并可选开启 auth.derive_user_id_from_token",
        rawAuthorization ? '当前 Authorization 头里只有 "Bearer"，后面的 token 是空的（WB_TOKEN 没设置？）' : "",
      ].join("\n"),
    );
  }
  if (cookie) setHeader(headers, "Cookie", cookie);

  if (authorization) {
    const claims = bearer ? decodeJwtPayload(bearer) : undefined;
    if (auth.deriveUserIdFromToken) {
      const existingUserId = getHeader(headers, "x-user-id")?.trim() ?? "";
      const sub = typeof claims?.sub === "string" ? claims.sub.trim() : "";
      if (!existingUserId && sub) {
        setHeader(headers, "X-User-Id", sub);
      } else if (!existingUserId && !sub) {
        warnings.push(
          "auth.derive_user_id_from_token 已开启，但 Authorization 不是可解析的 JWT（或缺 sub），X-User-Id 没有自动补齐",
        );
      }
    }
    const exp = typeof claims?.exp === "number" ? claims.exp : undefined;
    if (exp !== undefined && exp * 1000 <= Date.now()) {
      warnings.push(
        `Bearer token 已于 ${new Date(exp * 1000).toISOString()} 过期，请重新导出并更新 secret WB_TOKEN`,
      );
    }
  }
  if (!getHeader(headers, "user-agent")) {
    setHeader(
      headers,
      "User-Agent",
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    );
  }

  const expectRaw = isDict(expanded.expect) ? expanded.expect : {};
  const expect: ExpectConfig = {
    code_path: asString(expectRaw.code_path) ?? DEFAULT_EXPECT.code_path,
    success_values: asValueList(expectRaw.success_values) ?? DEFAULT_EXPECT.success_values,
    already_values: asValueList(expectRaw.already_values) ?? DEFAULT_EXPECT.already_values,
    auth_expired_values: asValueList(expectRaw.auth_expired_values) ?? DEFAULT_EXPECT.auth_expired_values,
    message_path: asString(expectRaw.message_path) ?? DEFAULT_EXPECT.message_path,
    reward_path: asString(expectRaw.reward_path) ?? DEFAULT_EXPECT.reward_path,
  };

  const optionsRaw = isDict(expanded.options) ? expanded.options : {};
  const runtimeOptions: Options = {
    timeout_ms: Math.max(1000, asNumber(optionsRaw.timeout_ms, DEFAULT_OPTIONS.timeout_ms)),
    retries: Math.max(0, Math.min(5, asNumber(optionsRaw.retries, DEFAULT_OPTIONS.retries))),
    timezone: asString(optionsRaw.timezone) ?? DEFAULT_OPTIONS.timezone,
    history_file: asString(optionsRaw.history_file) ?? DEFAULT_OPTIONS.history_file,
    state_file: asString(optionsRaw.state_file) ?? DEFAULT_OPTIONS.state_file,
  };

  let notify: NotifyConfig | undefined;
  if (isDict(expanded.notify)) {
    const notifyRaw = expanded.notify;
    const telegramRaw = isDict(notifyRaw.telegram) ? notifyRaw.telegram : undefined;
    const telegramToken = telegramRaw ? asString(telegramRaw.token)?.trim() : undefined;
    const telegramChat = telegramRaw ? asString(telegramRaw.chat_id)?.trim() : undefined;
    const candidate: NotifyConfig = {
      wecom: asString(notifyRaw.wecom)?.trim() || undefined,
      serverchan: asString(notifyRaw.serverchan)?.trim() || undefined,
      bark: asString(notifyRaw.bark)?.trim() || undefined,
      telegram:
        telegramToken && telegramChat ? { token: telegramToken, chat_id: telegramChat } : undefined,
    };
    if (candidate.wecom || candidate.serverchan || candidate.bark || candidate.telegram) {
      notify = candidate;
    } else {
      warnings.push("notify 段存在但没有可用渠道，已忽略");
    }
  }

  return {
    account: { name: asString(accountRaw.name)?.trim() || "WorkBuddy", cookie },
    request: { method, url, headers, body },
    expect,
    options: runtimeOptions,
    auth,
    notify,
    warnings,
    sourcePath: absolute,
  };
}

/** 这份配置带没带登录凭据（Cookie 或 Authorization 之一） */
export function hasCredential(config: Config): boolean {
  return Boolean(config.account.cookie) || Boolean(bearerToken(getHeader(config.request.headers, "authorization")));
}

/** doctor 用的脱敏预览 */
export function describeConfig(config: Config): Array<[string, string]> {
  const { request } = config;
  const token = bearerToken(getHeader(request.headers, "authorization"));
  const rows: Array<[string, string]> = [
    ["配置文件", config.sourcePath],
    ["账号名称", config.account.name],
    ["登录凭据", token ? `Bearer ${maskSecret(token, 10, 6)}` : config.account.cookie ? `Cookie ${maskSecret(config.account.cookie, 8, 6)}` : "(无)"],
    ["请求方法", request.method],
    ["请求地址", request.url],
    ["请求头", Object.keys(request.headers).join(", ") || "(无)"],
    ["请求体", request.body ? `${request.body.slice(0, 200)}${request.body.length > 200 ? "…" : ""}` : "(空)"],
    ["成功判定", config.expect.success_values.join(" / ")],
    ["已签到判定", config.expect.already_values.join(" / ")],
    ["登录失效判定", config.expect.auth_expired_values.join(" / ")],
    ["超时 / 重试", `${config.options.timeout_ms}ms / ${config.options.retries} 次`],
    ["时区", config.options.timezone],
  ];
  if (config.notify) {
    const channels = [
      config.notify.wecom ? "企业微信" : "",
      config.notify.serverchan ? "Server酱" : "",
      config.notify.bark ? "Bark" : "",
      config.notify.telegram ? "Telegram" : "",
    ].filter(Boolean);
    rows.push(["推送渠道", channels.join(", ")]);
  }
  return rows;
}
