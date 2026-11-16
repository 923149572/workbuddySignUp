import type { Config } from "./config.js";
import { NetworkError, sendRequest, type HttpResponse } from "./http.js";
import { log } from "./logger.js";
import { getPath, inValues, truncate } from "./util.js";

export type CheckinStatus = "success" | "already" | "expired" | "failed";

export interface CheckinResult {
  status: CheckinStatus;
  httpStatus: number;
  code?: string | number;
  message: string;
  reward?: string;
  codePath?: string;
  durationMs: number;
  attempts: number;
  newCookies: string[];
  rawBody: string;
}

const CODE_PATHS = ["code", "errcode", "err_code", "errCode", "ret", "status", "result.code", "data.code"];
const MESSAGE_PATHS = ["msg", "message", "errmsg", "errMsg", "error", "result.msg", "data.msg", "data.message"];
const REWARD_KEY = /reward|point|credit|token|balance|integral|quota|积分|奖励/i;
const ALREADY_TEXT = /已(?:签到|领取|签)|重复签到|今日已|already\s*(?:signed|checked)/i;

function tryParseJson(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    return undefined;
  }
}

function pickValue(body: unknown, configured: string | undefined, candidates: string[]): {
  value: unknown;
  path?: string;
} {
  if (configured) {
    return { value: getPath(body, configured), path: configured };
  }
  for (const path of candidates) {
    const value = getPath(body, path);
    if (value !== undefined && value !== null && value !== "") return { value, path };
  }
  return { value: undefined };
}

function findReward(node: unknown, depth = 0): string | undefined {
  if (depth > 3 || node === null || typeof node !== "object") return undefined;
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    if (REWARD_KEY.test(key) && (typeof value === "string" || typeof value === "number")) {
      return `${String(value)}（${key}）`;
    }
    if (value && typeof value === "object") {
      const nested = findReward(value, depth + 1);
      if (nested) return nested;
    }
  }
  return undefined;
}

function asCode(value: unknown): string | number | undefined {
  if (typeof value === "string" || typeof value === "number") return value;
  if (typeof value === "boolean") return value ? 0 : 1;
  return undefined;
}

function buildResult(
  base: Omit<CheckinResult, "status" | "message">,
  status: CheckinStatus,
  message: string,
): CheckinResult {
  return { ...base, status, message };
}

export async function runCheckin(config: Config, options: { printResponse?: boolean } = {}): Promise<CheckinResult> {
  const { request, expect, options: opts } = config;

  const response: HttpResponse = await sendRequest(
    {
      method: request.method,
      url: request.url,
      headers: request.headers,
      ...(request.body !== undefined ? { body: request.body } : {}),
    },
    { timeoutMs: opts.timeout_ms, retries: opts.retries },
  );

  if (options.printResponse) {
    log.detail(`HTTP ${response.status}，原始返回：`);
    log.detail(truncate(response.body, 2000));
  }

  const json = tryParseJson(response.body);
  const codePick = json === undefined ? { value: undefined } : pickValue(json, expect.code_path, CODE_PATHS);
  const messagePick = json === undefined ? { value: undefined } : pickValue(json, expect.message_path, MESSAGE_PATHS);
  const configuredReward = expect.reward_path ? getPath(json, expect.reward_path) : undefined;
  const reward =
    configuredReward !== undefined && configuredReward !== null
      ? `${expect.reward_path}=${String(configuredReward)}`
      : json === undefined
        ? undefined
        : findReward(json);

  const base = {
    httpStatus: response.status,
    code: asCode(codePick.value),
    codePath: codePick.path,
    reward,
    durationMs: response.durationMs,
    attempts: response.attempts,
    newCookies: response.newCookies,
    rawBody: response.body,
  };

  const messageFromBody = messagePick.value !== undefined ? String(messagePick.value) : "";

  if (response.status === 401 || response.status === 403) {
    return buildResult(base, "expired", messageFromBody || `HTTP ${response.status}，登录态已失效`);
  }

  if (json !== undefined && typeof json === "object") {
    if (inValues(base.code, expect.auth_expired_values)) {
      return buildResult(base, "expired", messageFromBody || "接口返回登录态失效");
    }
    if (inValues(base.code, expect.already_values)) {
      return buildResult(base, "already", messageFromBody || "今天已经签到过了");
    }
    if (inValues(base.code, expect.success_values)) {
      return buildResult(base, "success", messageFromBody || "签到成功");
    }

    if (base.code === undefined) {
      const booleanFlags = ["success", "ok", "succeeded"];
      for (const flag of booleanFlags) {
        const value = getPath(json, flag);
        if (typeof value === "boolean") {
          return buildResult(base, value ? "success" : "failed", messageFromBody || (value ? "签到成功" : "签到失败"));
        }
      }
    }

    if (ALREADY_TEXT.test(messageFromBody)) {
      return buildResult(base, "already", messageFromBody);
    }

    if (base.code !== undefined) {
      return buildResult(base, "failed", messageFromBody || `接口返回 code=${String(base.code)}，不在成功/已签到判定列表里`);
    }

    if (response.status >= 200 && response.status < 300) {
      return buildResult(base, "success", messageFromBody || `签到成功（HTTP ${response.status}，未发现状态码字段）`);
    }
    return buildResult(base, "failed", messageFromBody || `HTTP ${response.status}`);
  }

  // 非 JSON 返回
  const text = truncate(response.body, 200);
  if (ALREADY_TEXT.test(text)) {
    return buildResult(base, "already", text);
  }
  if (response.status >= 200 && response.status < 300) {
    return buildResult(base, "success", text || "签到成功");
  }
  return buildResult(base, "failed", text || `HTTP ${response.status}`);
}

export function statusLabel(status: CheckinStatus): string {
  switch (status) {
    case "success":
      return "签到成功";
    case "already":
      return "今日已签到";
    case "expired":
      return "登录态失效";
    case "failed":
      return "签到失败";
  }
}

export function exitCodeFor(status: CheckinStatus): number {
  if (status === "success" || status === "already") return 0;
  if (status === "expired") return 2;
  return 1;
}

export function isNetworkFailure(error: unknown): error is NetworkError {
  return error instanceof NetworkError;
}
