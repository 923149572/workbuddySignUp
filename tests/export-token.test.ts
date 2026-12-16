import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
// @ts-expect-error -- 纯 JS 脚本没有类型声明，这里只测导出的两个纯函数。
import { parseHelperOutput, resolveRuntimeExe } from "../scripts/export-token.mjs";

test("凭据助手输出里混入日志行时仍能找到 JSON", () => {
  const output = [
    "activation-log launch version=5.12.3 pendingRevision=0",
    '{"version":1,"ok":true,"accessToken":"abc.def.ghi"}',
    "some trailing warning",
  ].join("\r\n");
  assert.deepEqual(parseHelperOutput(output), { version: 1, ok: true, accessToken: "abc.def.ghi" });
  assert.equal(parseHelperOutput("activation-log only\nnot json"), undefined);
});

test("新版启动器会被解析为 activation.record 指向的 Electron 运行时", () => {
  const root = mkdtempSync(join(tmpdir(), "wb-runtime-"));
  const launcher = join(root, "WorkBuddy.exe");
  const active = join(root, "versions", "5.12.3", "WorkBuddy-app.exe");
  const staging = join(root, "versions", ".5.13.1.staging", "WorkBuddy-app.exe");
  mkdirSync(join(root, "versions", "5.12.3"), { recursive: true });
  mkdirSync(join(root, "versions", ".5.13.1.staging"), { recursive: true });
  writeFileSync(launcher, "");
  writeFileSync(active, "");
  writeFileSync(staging, "");
  writeFileSync(join(root, "activation.record"), "WB-ACTIVATION-1\n1\nhealthy\n5.12.3\n-\n0\n");
  assert.equal(resolveRuntimeExe(launcher), active);
});

test("没有 activation.record 时忽略升级中的 staging 目录", () => {
  const root = mkdtempSync(join(tmpdir(), "wb-runtime-"));
  const launcher = join(root, "WorkBuddy.exe");
  const stable = join(root, "versions", "5.12.3", "WorkBuddy-app.exe");
  mkdirSync(join(root, "versions", "5.12.3"), { recursive: true });
  mkdirSync(join(root, "versions", ".5.13.1.staging"), { recursive: true });
  writeFileSync(launcher, "");
  writeFileSync(stable, "");
  writeFileSync(join(root, "versions", ".5.13.1.staging", "WorkBuddy-app.exe"), "");
  assert.equal(resolveRuntimeExe(launcher), stable);
  assert.equal(resolveRuntimeExe(stable), stable);
});
