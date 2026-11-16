import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ConfigError, decodeJwtPayload, hasCredential, loadConfig } from "../src/config.js";

function writeConfig(yaml: string): string {
  const dir = mkdtempSync(join(tmpdir(), "wb-config-"));
  const file = join(dir, "config.yaml");
  writeFileSync(file, yaml, "utf8");
  return file;
}

function makeJwt(payload: Record<string, unknown>): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "RS256", typ: "JWT" })}.${encode(payload)}.signature`;
}

const BASE = `request:
  method: POST
  url: "https://example.com/checkin"
`;

test("Authorization 头也算登录凭据，不需要 Cookie", () => {
  const token = makeJwt({ sub: "user-1", exp: Math.floor(Date.now() / 1000) + 3600 });
  const file = writeConfig(`${BASE}  headers:
    Authorization: "Bearer ${token}"
`);
  const config = loadConfig(file);
  assert.equal(config.account.cookie, "");
  assert.equal(hasCredential(config), true);
  assert.equal(config.request.headers["Authorization"], `Bearer ${token}`);
});

test("Bearer 后面没有 token 时按没凭据处理", () => {
  const file = writeConfig(`${BASE}  headers:
    Authorization: "Bearer "
`);
  assert.throws(() => loadConfig(file), (error: unknown) => {
    assert.ok(error instanceof ConfigError);
    assert.match(error.message, /没有登录凭据/);
    return true;
  });
});

test("derive_user_id_from_token 用 JWT 的 sub 补 X-User-Id", () => {
  const token = makeJwt({ sub: "11145ee5-854a-4e8d-8cf8-12d30c33de5d", exp: Math.floor(Date.now() / 1000) + 3600 });
  const file = writeConfig(`auth:
  derive_user_id_from_token: true
${BASE}  headers:
    Authorization: "Bearer ${token}"
`);
  const config = loadConfig(file);
  assert.equal(config.auth.deriveUserIdFromToken, true);
  assert.equal(config.request.headers["X-User-Id"], "11145ee5-854a-4e8d-8cf8-12d30c33de5d");
});

test("没开 derive 时不会乱加 X-User-Id", () => {
  const token = makeJwt({ sub: "user-2", exp: Math.floor(Date.now() / 1000) + 3600 });
  const file = writeConfig(`${BASE}  headers:
    Authorization: "Bearer ${token}"
`);
  const config = loadConfig(file);
  assert.equal(config.request.headers["X-User-Id"], undefined);
});

test("已配置的 X-User-Id 不会被覆盖", () => {
  const token = makeJwt({ sub: "from-token", exp: Math.floor(Date.now() / 1000) + 3600 });
  const file = writeConfig(`auth:
  derive_user_id_from_token: true
${BASE}  headers:
    Authorization: "Bearer ${token}"
    X-User-Id: "from-config"
`);
  const config = loadConfig(file);
  assert.equal(config.request.headers["X-User-Id"], "from-config");
});

test("token 过期会给出警告而不是直接失败", () => {
  const token = makeJwt({ sub: "user-3", exp: Math.floor(Date.now() / 1000) - 60 });
  const file = writeConfig(`${BASE}  headers:
    Authorization: "Bearer ${token}"
`);
  const config = loadConfig(file);
  assert.ok(config.warnings.some((item) => item.includes("过期")));
});

test("环境变量缺失时 Authorization 变成空 Bearer（Actions 里的典型错配）", () => {
  const file = writeConfig(`${BASE}  headers:
    Authorization: "Bearer \${WB_TOKEN_NOT_SET}"
`);
  assert.throws(() => loadConfig(file), ConfigError);
});

test("decodeJwtPayload 能解出 payload，非 JWT 返回 undefined", () => {
  const token = makeJwt({ sub: "abc", exp: 123 });
  assert.deepEqual(decodeJwtPayload(token), { sub: "abc", exp: 123 });
  assert.equal(decodeJwtPayload("not-a-jwt"), undefined);
  assert.equal(decodeJwtPayload("a.b"), undefined);
});
