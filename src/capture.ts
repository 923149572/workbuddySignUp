import YAML from "yaml";
import type { ParsedCurl } from "./curl.js";
import { DEFAULT_EXPECT, DEFAULT_OPTIONS } from "./config.js";

export function buildConfigYaml(parsed: ParsedCurl, options: { accountName?: string } = {}): string {
  const headers: Record<string, string> = { ...parsed.headers };
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === "cookie") delete headers[key];
  }

  const config = {
    account: {
      name: options.accountName?.trim() || "我的 WorkBuddy",
      cookie: parsed.cookie ?? "",
    },
    request: {
      method: parsed.method,
      url: parsed.url,
      headers,
      ...(parsed.body !== undefined ? { body: parsed.body } : {}),
    },
    expect: {
      success_values: DEFAULT_EXPECT.success_values,
      already_values: DEFAULT_EXPECT.already_values,
      auth_expired_values: DEFAULT_EXPECT.auth_expired_values,
    },
    options: DEFAULT_OPTIONS,
  };

  const header = [
    "# 由 `npm run capture -- --from-curl curl.txt` 自动生成。",
    "# Cookie 属于敏感信息，config.yaml 已在 .gitignore 里，不要提交。",
    "# 如果签到接口返回的状态码/字段不一样，改下面的 expect 段即可，不用动代码。",
    "",
  ].join("\n");

  return header + YAML.stringify(config, { lineWidth: 0 });
}
