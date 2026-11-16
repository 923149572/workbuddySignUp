import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { buildConfigYaml } from "./capture.js";
import {
  runCheckin,
  statusLabel,
  exitCodeFor,
  type CheckinResult,
} from "./checkin.js";
import { bearerToken, ConfigError, describeConfig, hasCredential, loadConfig, type Config } from "./config.js";
import { CurlParseError, parseCurl } from "./curl.js";
import { appendHistory, readHistory, readState, writeState } from "./history.js";
import { log, setVerbose } from "./logger.js";
import { pushNotify } from "./notify.js";
import { dateKeyInTz, maskSecret, truncate } from "./util.js";

const HELP = `WorkBuddy 每日签到（请求重放）

用法：
  npm run checkin                            执行签到
  npm run capture -- --from-curl curl.txt    把抓到的 cURL 写进 config.yaml
  npm run doctor                             体检：打印配置 + 可选发一次真实请求
  npm run history                            查看最近签到记录

常用参数：
  --config <path>        配置文件，默认 config.yaml
  --verbose              打印调试信息（含重试细节）
  --dry-run              只打印将要发出的请求，不真正请求
  --print-response       打印接口原始返回，便于确认字段
  --no-notify            本次不推送
  --if-needed            今天已成功过就跳过

capture 专用：
  --from-curl <file|->   从文件或标准输入读取 cURL（- 表示 stdin）
  --out <path>           输出配置路径，默认 config.yaml
  --name <text>          账号显示名
  --force                覆盖已存在的配置文件

退出码：0 成功/已签到，1 失败，2 登录态失效或配置错误
`;

function resolveTimezone(config: Config | undefined): string {
  const tz = config?.options.timezone || "Asia/Shanghai";
  try {
    dateKeyInTz(tz);
    return tz;
  } catch {
    log.warn(`时区 ${tz} 无效，回退到 Asia/Shanghai`);
    return "Asia/Shanghai";
  }
}

function printResult(result: CheckinResult): void {
  const meta = [
    `HTTP ${result.httpStatus}`,
    result.code !== undefined ? `code=${String(result.code)}` : "",
    `${result.durationMs}ms`,
    result.attempts > 1 ? `重试 ${result.attempts - 1} 次` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  if (result.status === "success") {
    log.ok(`签到成功  ${meta}`);
  } else if (result.status === "already") {
    log.ok(`今日已签到  ${meta}`);
  } else if (result.status === "expired") {
    log.fail(`登录态失效  ${meta}`);
  } else {
    log.fail(`签到失败  ${meta}`);
  }

  if (result.reward) log.detail(`奖励：${result.reward}`);
  if (result.message) log.detail(`返回：${truncate(result.message, 300)}`);

  if (result.status === "expired") {
    log.detail("处理办法：凭据失效。Token 方案就重新导出 token 并更新 secret WB_TOKEN；Cookie 方案就按 README 重抓 Cookie");
  }
  if (result.status === "failed") {
    log.detail(`原始返回：${truncate(result.rawBody, 400) || "(空)"}`);
    log.detail("若是判定规则不对，改 config.yaml 的 expect 段（或用 --print-response 看字段）");
  }
  if (result.newCookies.length > 0) {
    log.detail(`服务端下发了新 Cookie（${result.newCookies.length} 条），若下次签到失效请更新配置`);
  }
}

async function cmdCheckin(values: Record<string, unknown>): Promise<number> {
  const config = loadConfig(String(values.config ?? "config.yaml"));
  for (const warning of config.warnings) log.warn(warning);

  const timezone = resolveTimezone(config);
  const today = dateKeyInTz(timezone);
  log.title(`WorkBuddy 每日签到 · ${config.account.name} · ${today}`);

  if (values["if-needed"]) {
    const state = readState(config.options.state_file);
    if (state?.lastDate === today && (state.lastStatus === "success" || state.lastStatus === "already")) {
      log.ok(`今天已经签到过（${state.lastStatus}），按 --if-needed 跳过`);
      return 0;
    }
  }

  if (values["dry-run"]) {
    log.info("dry-run：以下请求不会被发送");
    log.detail(`${config.request.method} ${config.request.url}`);
    for (const [key, value] of Object.entries(config.request.headers)) {
      const lower = key.toLowerCase();
      const shown =
        lower === "cookie"
          ? maskSecret(value, 8, 6)
          : lower === "authorization"
            ? `Bearer ${maskSecret(bearerToken(value), 10, 6)}`
            : value;
      log.detail(`${key}: ${shown}`);
    }
    if (config.request.body) log.detail(`Body: ${truncate(config.request.body, 400)}`);
    return 0;
  }

  let result: CheckinResult;
  try {
    result = await runCheckin(config, { printResponse: Boolean(values["print-response"]) });
  } catch (error) {
    log.fail(`请求发不出去：${(error as Error).message}`);
    return 1;
  }

  printResult(result);

  appendHistory(config.options.history_file, {
    ts: new Date().toISOString(),
    date: today,
    account: config.account.name,
    status: result.status,
    httpStatus: result.httpStatus,
    ...(result.code !== undefined ? { code: result.code } : {}),
    ...(result.message ? { message: truncate(result.message, 200) } : {}),
    ...(result.reward ? { reward: result.reward } : {}),
    durationMs: result.durationMs,
  });
  writeState(config.options.state_file, {
    lastDate: today,
    lastStatus: result.status,
    updatedAt: new Date().toISOString(),
  });

  if (!values["no-notify"] && config.notify) {
    const delivered = await pushNotify(config.notify, `WorkBuddy 签到：${statusLabel(result.status)}`, [
      `账号：${config.account.name}`,
      `日期：${today}`,
      `结果：${statusLabel(result.status)}（HTTP ${result.httpStatus}${result.code !== undefined ? `, code=${String(result.code)}` : ""}）`,
      `耗时：${result.durationMs}ms`,
      result.reward ? `奖励：${result.reward}` : "",
      result.message ? `返回：${truncate(result.message, 120)}` : "",
    ].filter(Boolean));
    if (delivered.length > 0) log.detail(`已推送：${delivered.join("、")}`);
  }

  return exitCodeFor(result.status);
}

function cmdCapture(values: Record<string, unknown>): number {
  const source = values["from-curl"];
  if (typeof source !== "string" || !source.trim()) {
    throw new CurlParseError(
      "缺少 --from-curl。用法：npm run capture -- --from-curl curl.txt（也可以用 - 从剪贴板/标准输入读）",
    );
  }

  let raw: string;
  if (source === "-") {
    raw = readFileSync(0, "utf8");
  } else {
    if (!existsSync(source)) throw new CurlParseError(`找不到文件：${source}`);
    raw = readFileSync(source, "utf8");
  }

  const parsed = parseCurl(raw);
  log.ok(`已解析：${parsed.method} ${parsed.url}`);
  for (const note of parsed.notes) log.warn(note);
  if (!parsed.cookie) {
    log.warn("没有解析到 Cookie。请确认复制的那条请求带着 Cookie 请求头，否则签到会因未登录失败");
  }
  if (parsed.body) log.detail(`Body：${truncate(parsed.body, 200)}`);

  const outPath = String(values.out ?? "config.yaml");
  if (existsSync(outPath) && !values.force) {
    log.fail(`${outPath} 已存在。确认要覆盖就加 --force，或换 --out 别的文件名`);
    return 1;
  }

  const accountName = typeof values.name === "string" ? values.name : undefined;
  writeFileSync(outPath, buildConfigYaml(parsed, { accountName }), "utf8");
  log.ok(`已写入 ${outPath}`);

  log.title("下一步：");
  log.detail("1) npm run doctor                 检查配置是否完整");
  log.detail("2) npm run checkin -- --dry-run    确认请求长相");
  log.detail("3) npm run checkin                 正式签到");
  return 0;
}

async function cmdDoctor(values: Record<string, unknown>): Promise<number> {
  let config: Config;
  try {
  config = loadConfig(String(values.config ?? "config.yaml"), {
      requireCredential: false,
      allowPlaceholder: true,
    });
  } catch (error) {
    if (error instanceof ConfigError) {
      log.fail(error.message);
      return 2;
    }
    throw error;
  }

  log.title("配置体检");
  for (const [key, value] of describeConfig(config)) {
    log.detail(`${key.padEnd(14, " ")} ${value}`);
  }
  for (const warning of config.warnings) log.warn(warning);
  if (!hasCredential(config)) {
    log.warn("没有 Cookie 也没有 Authorization：签到大概率会返回未登录，先把凭据写进配置");
  }
  if (config.request.url.includes("REPLACE_ME")) {
    log.warn("request.url 还是占位符，先运行 npm run capture");
  }

  if (values["print-response"]) {
    if (!hasCredential(config)) {
      log.fail("没有 Cookie 也没有 Authorization，无法发送真实请求");
      return 2;
    }
    log.title("真实请求（会把这次签到真的发出去）");
    try {
      const result = await runCheckin(config, { printResponse: true });
      printResult(result);
      return exitCodeFor(result.status);
    } catch (error) {
      log.fail(`请求失败：${(error as Error).message}`);
      return 1;
    }
  }
  return 0;
}

function cmdHistory(values: Record<string, unknown>): number {
  const limitRaw = Number(values.limit ?? 10);
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : 10;
  let config: Config | undefined;
  try {
    config = loadConfig(String(values.config ?? "config.yaml"), { requireCredential: false });
  } catch {
    config = undefined;
  }
  const file = config?.options.history_file ?? "data/history.jsonl";
  const records = readHistory(file, limit);
  if (records.length === 0) {
    log.info(`还没有记录（${file}）`);
    return 0;
  }
  log.title(`最近 ${records.length} 次签到 · ${file}`);
  for (const record of records) {
    const flag = record.status === "success" ? "✔" : record.status === "already" ? "•" : record.status === "expired" ? "!" : "✖";
    log.detail(
      `${flag} ${record.date} ${record.status.padEnd(8, " ")} HTTP ${String(record.httpStatus).padEnd(4, " ")} ${String(record.code ?? "-").padEnd(6, " ")} ${record.reward ?? ""} ${record.message ?? ""}`,
    );
  }
  return 0;
}

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      config: { type: "string", default: "config.yaml" },
      verbose: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      "print-response": { type: "boolean", default: false },
      "no-notify": { type: "boolean", default: false },
      "if-needed": { type: "boolean", default: false },
      "from-curl": { type: "string" },
      out: { type: "string", default: "config.yaml" },
      name: { type: "string" },
      force: { type: "boolean", default: false },
      limit: { type: "string", default: "10" },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  if (values.help) {
    console.log(HELP);
    return 0;
  }
  setVerbose(values.verbose || process.env.WB_DEBUG === "1");

  const command = positionals[0] ?? "checkin";
  switch (command) {
    case "checkin":
      return cmdCheckin(values);
    case "capture":
      return cmdCapture(values);
    case "doctor":
      return cmdDoctor(values);
    case "history":
      return cmdHistory(values);
    default:
      log.fail(`未知命令：${command}`);
      console.log(HELP);
      return 2;
  }
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    if (error instanceof ConfigError) {
      log.fail(error.message);
    } else if (error instanceof CurlParseError) {
      log.fail(error.message);
    } else {
      log.fail(`未处理的错误：${(error as Error)?.stack ?? String(error)}`);
    }
    process.exitCode = 2;
  });
