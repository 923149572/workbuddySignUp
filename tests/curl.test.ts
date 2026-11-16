import assert from "node:assert/strict";
import test from "node:test";
import { CurlParseError, parseCurl } from "../src/curl.js";

test("解析 bash 风格（单引号 + 反斜杠续行）", () => {
  const raw = `curl 'https://open.workbuddy.cn/api/daily/checkin' \\
  -H 'accept: application/json, text/plain, */*' \\
  -H 'content-type: application/json' \\
  -H 'cookie: uid=abc; wb_token=def' \\
  --data-raw '{"channel":"web"}' \\
  --compressed`;
  const parsed = parseCurl(raw);

  assert.equal(parsed.url, "https://open.workbuddy.cn/api/daily/checkin");
  assert.equal(parsed.method, "POST");
  assert.equal(parsed.body, '{"channel":"web"}');
  assert.equal(parsed.cookie, "uid=abc; wb_token=def");
  assert.equal(parsed.headers["content-type"], "application/json");
  assert.equal(parsed.headers["accept"], "application/json, text/plain, */*");
  assert.equal(
    Object.keys(parsed.headers).some((key) => key.toLowerCase() === "cookie"),
    false,
    "Cookie 应该被挪到 cookie 字段，避免在 YAML 里重复",
  );
});

test("解析 Windows cmd 风格（双引号 + ^ 续行 + \\\" 转义）", () => {
  const raw = `curl "https://example.com/api/checkin?x=1" ^
  -H "accept: */*" ^
  -H "cookie: a=1; b=2" ^
  --data-raw "{\\"channel\\":\\"pc\\"}"`;
  const parsed = parseCurl(raw);

  assert.equal(parsed.url, "https://example.com/api/checkin?x=1");
  assert.equal(parsed.body, '{"channel":"pc"}');
  assert.equal(parsed.cookie, "a=1; b=2");
  assert.equal(parsed.method, "POST");
});

test("GET 请求没有 body 时方法为 GET，并支持 --url / -X", () => {
  const parsed = parseCurl(`curl --url "https://example.com/status" -X PUT -H "x-a: 1"`);
  assert.equal(parsed.url, "https://example.com/status");
  assert.equal(parsed.method, "PUT");
  assert.equal(parsed.body, undefined);
});

test("-b 传 Cookie 字符串、-A 传 UA、--json 自动补 Content-Type", () => {
  const parsed = parseCurl(
    `curl https://example.com/x -b "sid=1; uid=2" -A "MyAgent/1.0" --json '{"a":1}'`,
  );
  assert.equal(parsed.cookie, "sid=1; uid=2");
  assert.equal(parsed.headers["User-Agent"], "MyAgent/1.0");
  assert.equal(parsed.headers["Content-Type"], "application/json");
  assert.equal(parsed.body, '{"a":1}');
});

test("丢弃 Host / Content-Length，避免重放时出错", () => {
  const parsed = parseCurl(
    `curl https://example.com/x -H "Host: example.com" -H "Content-Length: 999" --data-raw "{}"`,
  );
  assert.equal(
    Object.keys(parsed.headers).some((key) => /^(host|content-length)$/i.test(key)),
    false,
  );
});

test("缺少 URL 时抛出可读错误", () => {
  assert.throws(() => parseCurl(`curl -H 'a: b'`), (error: unknown) => {
    assert.ok(error instanceof CurlParseError);
    assert.match((error as Error).message, /URL/);
    return true;
  });
});
