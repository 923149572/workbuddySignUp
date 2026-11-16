/**
 * 极简日志器：时间统一按 Asia/Shanghai 输出，便于对照签到日期。
 */
const TZ = "Asia/Shanghai";

let verbose = process.env.WB_DEBUG === "1";

export function setVerbose(value: boolean): void {
  verbose = value;
}

export function isVerbose(): boolean {
  return verbose;
}

function stamp(): string {
  const parts = new Intl.DateTimeFormat("sv-SE", {
    timeZone: TZ,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(new Date());
  return parts.replace("T", " ");
}

const useColor = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;

function paint(code: string, text: string): string {
  return useColor ? `\u001b[${code}m${text}\u001b[0m` : text;
}

function emit(stream: "stdout" | "stderr", line: string): void {
  const prefix = paint("90", `[${stamp()}]`);
  if (stream === "stdout") {
    console.log(`${prefix} ${line}`);
  } else {
    console.error(`${prefix} ${line}`);
  }
}

export const log = {
  info(message: string): void {
    emit("stdout", `${paint("36", "i")} ${message}`);
  },
  ok(message: string): void {
    emit("stdout", `${paint("32", "✔")} ${message}`);
  },
  warn(message: string): void {
    emit("stderr", `${paint("33", "▲")} ${message}`);
  },
  fail(message: string): void {
    emit("stderr", `${paint("31", "✖")} ${message}`);
  },
  detail(message: string): void {
    emit("stdout", `  ${paint("90", message)}`);
  },
  debug(message: string): void {
    if (verbose) emit("stderr", paint("90", `[debug] ${message}`));
  },
  title(message: string): void {
    emit("stdout", paint("1", message));
  },
};
