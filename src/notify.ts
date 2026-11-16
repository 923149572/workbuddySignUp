import type { NotifyConfig } from "./config.js";
import { log } from "./logger.js";
import { truncate } from "./util.js";

async function postJson(url: string, payload: unknown, timeoutMs = 10_000): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("推送超时")), timeoutMs);
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} ${truncate(await response.text(), 120)}`);
    }
  } finally {
    clearTimeout(timer);
  }
}

async function postForm(url: string, payload: Record<string, string>, timeoutMs = 10_000): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("推送超时")), timeoutMs);
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(payload).toString(),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} ${truncate(await response.text(), 120)}`);
    }
  } finally {
    clearTimeout(timer);
  }
}

/** 逐个渠道推送；某个渠道失败只告警，不影响签到结果 */
export async function pushNotify(
  config: NotifyConfig | undefined,
  title: string,
  lines: string[],
): Promise<string[]> {
  if (!config) return [];
  const body = lines.join("\n");
  const delivered: string[] = [];

  const channels: Array<{ name: string; run: () => Promise<void> }> = [];

  if (config.wecom) {
    channels.push({
      name: "企业微信",
      run: () =>
        postJson(config.wecom!, {
          msgtype: "markdown",
          markdown: { content: `**${title}**\n${body}` },
        }),
    });
  }

  if (config.serverchan) {
    const key = config.serverchan;
    const url = key.startsWith("http") ? key : `https://sctapi.ftqq.com/${key}.send`;
    channels.push({
      name: "Server酱",
      run: () => postForm(url, { title, desp: body }),
    });
  }

  if (config.bark) {
    const raw = config.bark.replace(/\/+$/, "");
    const url = raw.includes("://")
      ? raw.endsWith("/push")
        ? raw
        : `${raw}/push`
      : "https://api.day.app/push";
    const payload = raw.includes("://") ? { title, body, group: "WorkBuddy" } : { title, body, group: "WorkBuddy", device_key: raw };
    channels.push({ name: "Bark", run: () => postJson(url, payload) });
  }

  if (config.telegram) {
    const { token, chat_id } = config.telegram;
    channels.push({
      name: "Telegram",
      run: () =>
        postJson(`https://api.telegram.org/bot${token}/sendMessage`, {
          chat_id,
          text: `${title}\n${body}`,
          disable_web_page_preview: true,
        }),
    });
  }

  for (const channel of channels) {
    try {
      await channel.run();
      delivered.push(channel.name);
      log.debug(`推送成功：${channel.name}`);
    } catch (error) {
      log.warn(`推送失败（${channel.name}）：${(error as Error).message}`);
    }
  }

  return delivered;
}
