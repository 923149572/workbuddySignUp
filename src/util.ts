export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 支持 `a.b[0].c`、`$.a.b` 这类简单路径取值 */
export function getPath(root: unknown, path: string | undefined): unknown {
  if (!path) return undefined;
  const clean = path
    .trim()
    .replace(/^\$\.?/, "")
    .replace(/\[(\d+)\]/g, ".$1");
  if (!clean) return root;

  let current: unknown = root;
  for (const key of clean.split(".").filter(Boolean)) {
    if (current === null || current === undefined) return undefined;
    if (typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

/** 统一比较口径：全部转成小写字符串 */
export function norm(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value).trim().toLowerCase();
}

export function inValues(value: unknown, list: Array<string | number> | undefined): boolean {
  if (!list || list.length === 0) return false;
  const target = norm(value);
  if (!target) return false;
  return list.some((item) => norm(item) === target);
}

export function maskSecret(value: string | undefined, head = 6, tail = 4): string {
  if (!value) return "(空)";
  if (value.length <= head + tail) return `${value.slice(0, 2)}***`;
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}

/** 指定时区的日期键，如 2026-10-30 */
export function dateKeyInTz(timeZone: string): string {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

export function truncate(text: string, max = 400): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max)}…`;
}
