import { log } from "./logger.js";
import { sleep, truncate } from "./util.js";

export interface HttpRequestSpec {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: string;
}

export interface HttpResponse {
  status: number;
  headers: Headers;
  body: string;
  newCookies: string[];
  attempts: number;
  durationMs: number;
}

export class NetworkError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "NetworkError";
  }
}

const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);

function readSetCookies(headers: Headers): string[] {
  const getter = (headers as Headers & { getSetCookie?: () => string[] }).getSetCookie;
  if (typeof getter === "function") {
    const list = getter.call(headers);
    if (Array.isArray(list) && list.length > 0) return list;
  }
  const single = headers.get("set-cookie");
  return single ? [single] : [];
}

export async function sendRequest(
  spec: HttpRequestSpec,
  options: { timeoutMs: number; retries: number },
): Promise<HttpResponse> {
  const maxAttempts = Math.max(1, options.retries + 1);
  const startedAt = Date.now();
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error(`请求超时（${options.timeoutMs}ms）`)), options.timeoutMs);

    try {
      const response = await fetch(spec.url, {
        method: spec.method,
        headers: spec.headers,
        body: spec.body,
        redirect: "follow",
        signal: controller.signal,
      });
      const body = await response.text();
      clearTimeout(timer);

      if (RETRYABLE_STATUS.has(response.status) && attempt < maxAttempts) {
        log.warn(`HTTP ${response.status}，${attempt}/${maxAttempts} 次失败，稍后重试`);
        await sleep(600 * attempt);
        continue;
      }

      return {
        status: response.status,
        headers: response.headers,
        body,
        newCookies: readSetCookies(response.headers),
        attempts: attempt,
        durationMs: Date.now() - startedAt,
      };
    } catch (error) {
      clearTimeout(timer);
      lastError = error;
      const reason = error instanceof Error ? error.message : String(error);
      if (attempt < maxAttempts) {
        log.warn(`请求失败（${truncate(reason, 160)}），${attempt}/${maxAttempts} 次，稍后重试`);
        await sleep(600 * attempt);
        continue;
      }
    }
  }

  const reason = lastError instanceof Error ? lastError.message : String(lastError ?? "未知错误");
  throw new NetworkError(`请求彻底失败：${truncate(reason, 200)}`, { cause: lastError });
}
