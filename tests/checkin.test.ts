import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { runCheckin } from "../src/checkin.js";
import { ConfigError, DEFAULT_EXPECT, DEFAULT_OPTIONS, loadConfig, type Config } from "../src/config.js";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let server: http.Server;
let baseUrl = "";
let retryHits = 0;

before(async () => {
  server = http.createServer((request, response) => {
    const url = request.url ?? "/";
    const json = (status: number, payload: unknown) => {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(payload));
    };

    if (url === "/ok") return json(200, { code: 0, msg: "签到成功", data: { reward: 500 } });
    if (url === "/already") return json(200, { code: 1001, msg: "今日已签到，明天再来" });
    if (url === "/expired") return json(401, { code: 401, msg: "登录态已过期" });
    if (url === "/fail") return json(200, { code: 500, msg: "系统繁忙" });
    if (url === "/retry") {
      retryHits += 1;
      if (retryHits === 1) return json(500, { code: 500, msg: "boom" });
      return json(200, { code: 0, msg: "ok" });
    }
    if (url === "/success-flag") return json(200, { success: true, msg: "done" });
    if (url === "/text") {
      response.writeHead(200, { "Content-Type": "text/plain" });
      return response.end("OK");
    }
    if (url === "/cookie") {
      response.writeHead(200, { "Content-Type": "application/json", "Set-Cookie": ["wb_token=new; Path=/"] });
      return response.end(JSON.stringify({ code: 0, msg: "签到成功" }));
    }
    return json(404, { code: 404, msg: "not found" });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(() => {
  server.close();
});

function makeConfig(path: string, overrides: Partial<Config["expect"]> = {}): Config {
  return {
    account: { name: "测试账号", cookie: "sid=1; uid=2" },
    request: {
      method: "POST",
      url: `${baseUrl}${path}`,
      headers: { Cookie: "sid=1; uid=2", "Content-Type": "application/json" },
      body: "{}",
    },
    expect: { ...DEFAULT_EXPECT, ...overrides },
    options: { ...DEFAULT_OPTIONS, retries: 0, timeout_ms: 3000 },
    auth: { deriveUserIdFromToken: false },
    warnings: [],
    sourcePath: "inline",
  };
}

test("成功签到：识别 code=0 并提取奖励字段", async () => {
  const result = await runCheckin(makeConfig("/ok"));
  assert.equal(result.status, "success");
  assert.equal(result.httpStatus, 200);
  assert.equal(String(result.code), "0");
  assert.match(result.reward ?? "", /500/);
});

test("今日已签到：按 already 处理，不算失败", async () => {
  const result = await runCheckin(makeConfig("/already"));
  assert.equal(result.status, "already");
});

test("HTTP 401：判定登录态失效", async () => {
  const result = await runCheckin(makeConfig("/expired"));
  assert.equal(result.status, "expired");
});

test("未列入成功列表的 code 判定失败", async () => {
  const result = await runCheckin(makeConfig("/fail"));
  assert.equal(result.status, "failed");
  assert.match(result.message, /系统繁忙|500/);
});

test("没有 code 字段但有 success:true 时判成功", async () => {
  const result = await runCheckin(makeConfig("/success-flag"));
  assert.equal(result.status, "success");
});

test("纯文本 200 返回判成功", async () => {
  const result = await runCheckin(makeConfig("/text"));
  assert.equal(result.status, "success");
});

test("5xx 自动重试后成功", async () => {
  const config = makeConfig("/retry");
  config.options.retries = 1;
  const result = await runCheckin(config);
  assert.equal(result.status, "success");
  assert.equal(result.attempts, 2);
});

test("记录服务端下发的新 Cookie", async () => {
  const result = await runCheckin(makeConfig("/cookie"));
  assert.equal(result.status, "success");
  assert.equal(result.newCookies.length, 1);
  assert.match(result.newCookies[0] ?? "", /wb_token=new/);
});

test("支持自定义 code_path / success_values", async () => {
  const config = makeConfig("/ok", {
    code_path: "data.reward",
    success_values: [500],
    already_values: [],
  });
  const result = await runCheckin(config);
  assert.equal(result.status, "success");
});

test("配置文件：环境变量占位符会被替换", () => {
  const dir = mkdtempSync(join(tmpdir(), "wb-config-"));
  const file = join(dir, "config.yaml");
  writeFileSync(
    file,
    [
      "account:",
      '  name: "env 测试"',
      '  cookie: "${WB_TEST_COOKIE}"',
      "request:",
      '  method: "POST"',
      '  url: "https://example.com/checkin"',
      "  headers:",
      '    "Content-Type": "application/json"',
      "  body: '{}'",
    ].join("\n"),
    "utf8",
  );

  process.env.WB_TEST_COOKIE = "sid=abc; uid=9";
  const config = loadConfig(file);
  assert.equal(config.account.cookie, "sid=abc; uid=9");
  assert.equal(config.request.headers.Cookie, "sid=abc; uid=9");
  delete process.env.WB_TEST_COOKIE;
});

test("配置文件：URL 还是占位符时给出可操作报错", () => {
  const dir = mkdtempSync(join(tmpdir(), "wb-config-"));
  const file = join(dir, "config.yaml");
  writeFileSync(
    file,
    [
      "account: { name: x, cookie: 'a=1' }",
      "request:",
      '  url: "https://open.workbuddy.cn/REPLACE_ME/checkin"',
    ].join("\n"),
    "utf8",
  );
  assert.throws(() => loadConfig(file), (error: unknown) => {
    assert.ok(error instanceof ConfigError);
    assert.match((error as Error).message, /capture/);
    return true;
  });
});

test("配置文件：没有 Cookie 时提示怎么填", () => {
  const dir = mkdtempSync(join(tmpdir(), "wb-config-"));
  const file = join(dir, "config.yaml");
  writeFileSync(file, ["request:", '  url: "https://example.com/checkin"'].join("\n"), "utf8");
  assert.throws(() => loadConfig(file), (error: unknown) => {
    assert.ok(error instanceof ConfigError);
    assert.match((error as Error).message, /Cookie/);
    return true;
  });
});
