/**
 * 把 DevTools / Fiddler 里 “Copy as cURL” 的文本解析成结构化请求。
 * 支持 bash（单引号、`\` 续行）和 Windows cmd（双引号、`^` 续行）两种格式。
 */

export interface ParsedCurl {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
  cookie?: string;
  /** 解析时被忽略/修正的地方，用于提示用户 */
  notes: string[];
}

export class CurlParseError extends Error {}

const NO_VALUE_FLAGS = new Set([
  "-L",
  "--location",
  "-k",
  "--insecure",
  "-s",
  "--silent",
  "-S",
  "--show-error",
  "-v",
  "--verbose",
  "--compressed",
  "-g",
  "--globoff",
  "--http1.1",
  "--http2",
  "--http2-prior-knowledge",
  "--ipv4",
  "--ipv6",
  "-i",
  "--include",
  "-#",
  "--progress-bar",
  "-N",
  "--no-buffer",
  "--no-keepalive",
  "-f",
  "--fail",
  "--fail-with-body",
]);

const HEADER_FLAGS = new Set(["-H", "--header"]);
const METHOD_FLAGS = new Set(["-X", "--request"]);
const DATA_FLAGS = new Set([
  "-d",
  "--data",
  "--data-raw",
  "--data-binary",
  "--data-ascii",
  "--data-urlencode",
]);
const COOKIE_FLAGS = new Set(["-b", "--cookie"]);
const UA_FLAGS = new Set(["-A", "--user-agent"]);
const URL_FLAGS = new Set(["--url"]);

function tokenize(input: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  let started = false;

  for (let i = 0; i < input.length; i += 1) {
    const char = input[i]!;

    if (quote) {
      if (char === quote) {
        quote = null;
        continue;
      }
      if (quote === '"' && char === "\\" && i + 1 < input.length) {
        const next = input[i + 1]!;
        i += 1;
        current += next === "n" ? "\n" : next === "t" ? "\t" : next === "r" ? "\r" : next;
        started = true;
        continue;
      }
      current += char;
      started = true;
      continue;
    }

    if (char === '"' || char === "'") {
      quote = char;
      started = true;
      continue;
    }
    if (char === "\\" && i + 1 < input.length) {
      i += 1;
      current += input[i] === "n" ? "\n" : input[i];
      started = true;
      continue;
    }
    if (/\s/.test(char)) {
      if (started) {
        tokens.push(current);
        current = "";
        started = false;
      }
      continue;
    }
    current += char;
    started = true;
  }

  if (quote) throw new CurlParseError("引号没有闭合，请确认完整复制了整条 cURL 命令");
  if (started) tokens.push(current);
  return tokens;
}

function normalizeCommand(input: string): string {
  return input
    .replace(/\r\n/g, "\n")
    .replace(/\\\s*\n/g, " ")
    .replace(/\^\s*\n/g, " ")
    .trim();
}

export function parseCurl(rawInput: string): ParsedCurl {
  if (!rawInput.trim()) throw new CurlParseError("输入为空，请把 Copy as cURL 的内容粘贴进来");

  const tokens = tokenize(normalizeCommand(rawInput));
  if (tokens.length === 0) throw new CurlParseError("没解析出任何参数");

  const headers: Record<string, string> = {};
  const notes: string[] = [];
  const dataParts: string[] = [];
  let url = "";
  let method = "";
  let cookieFlag = "";

  let index = 0;
  const first = tokens[0];
  if (first && /^(?:curl|curl\.exe)$/i.test(first.trim()) === false && /curl(?:\.exe)?$/i.test(first)) {
    index = 1;
  } else if (first && /^curl(?:\.exe)?$/i.test(first.trim())) {
    index = 1;
  }

  const nextValue = (flag: string, inline: string | undefined): string => {
    if (inline !== undefined) return inline;
    const value = tokens[index + 1];
    if (value === undefined) throw new CurlParseError(`参数 ${flag} 后面缺少值`);
    index += 1;
    return value;
  };

  for (; index < tokens.length; index += 1) {
    let token = tokens[index]!;
    let inline: string | undefined;

    if (token.startsWith("--") && token.includes("=")) {
      const cut = token.indexOf("=");
      inline = token.slice(cut + 1);
      token = token.slice(0, cut);
    }

    if (HEADER_FLAGS.has(token)) {
      const header = nextValue(token, inline);
      const cut = header.indexOf(":");
      if (cut > 0) {
        const name = header.slice(0, cut).trim();
        const value = header.slice(cut + 1).trim();
        if (!name.startsWith(":")) headers[name] = value;
      }
      continue;
    }
    if (METHOD_FLAGS.has(token)) {
      method = nextValue(token, inline).toUpperCase();
      continue;
    }
    if (DATA_FLAGS.has(token)) {
      dataParts.push(nextValue(token, inline));
      continue;
    }
    if (token === "--json") {
      const payload = nextValue(token, inline);
      dataParts.push(payload);
      if (!Object.keys(headers).some((key) => key.toLowerCase() === "content-type")) {
        headers["Content-Type"] = "application/json";
      }
      continue;
    }
    if (COOKIE_FLAGS.has(token)) {
      cookieFlag = nextValue(token, inline);
      continue;
    }
    if (UA_FLAGS.has(token)) {
      headers["User-Agent"] = nextValue(token, inline);
      continue;
    }
    if (URL_FLAGS.has(token)) {
      url = nextValue(token, inline);
      continue;
    }
    if (token.startsWith("-")) {
      if (!NO_VALUE_FLAGS.has(token)) {
        const peek = tokens[index + 1];
        if (inline === undefined && peek !== undefined && !peek.startsWith("-") && !/^https?:\/\//i.test(peek)) {
          index += 1;
          notes.push(`已忽略参数 ${token} ${peek}`);
        } else {
          notes.push(`已忽略参数 ${token}`);
        }
      }
      continue;
    }
    if (!url) {
      url = token;
      continue;
    }
    notes.push(`忽略多余片段：${token.slice(0, 40)}`);
  }

  if (!url) throw new CurlParseError("没有找到请求 URL，请确认复制的是完整的那条请求");
  if (!/^https?:\/\//i.test(url)) {
    throw new CurlParseError(`URL 看起来不合法：${url}`);
  }

  const headerCookieEntry = Object.keys(headers).find((key) => key.toLowerCase() === "cookie");
  const headerCookie = headerCookieEntry ? headers[headerCookieEntry] ?? "" : "";
  let cookie = (headerCookie || cookieFlag).trim();
  if (cookieFlag && !cookieFlag.includes("=")) {
    cookie = headerCookie.trim();
    notes.push("`-b` 指向的是 Cookie 文件，脚本无法读取，请改用浏览器里复制 Cookie 的值");
  }

  for (const key of ["host", "content-length", "cookie"]) {
    const hit = Object.keys(headers).find((name) => name.toLowerCase() === key);
    if (hit) delete headers[hit];
  }

  const body = dataParts.length === 0 ? undefined : dataParts.join("&");
  const finalMethod = method || (body ? "POST" : "GET");

  return {
    url,
    method: finalMethod,
    headers,
    body,
    cookie: cookie || undefined,
    notes,
  };
}
