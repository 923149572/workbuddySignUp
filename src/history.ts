import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { CheckinStatus } from "./checkin.js";

export interface HistoryRecord {
  ts: string;
  date: string;
  account: string;
  status: CheckinStatus;
  httpStatus: number;
  code?: string | number;
  message?: string;
  reward?: string;
  durationMs: number;
}

export interface RunState {
  lastDate: string;
  lastStatus: CheckinStatus;
  updatedAt: string;
}

function ensureDir(file: string): string {
  const absolute = resolve(file);
  mkdirSync(dirname(absolute), { recursive: true });
  return absolute;
}

export function appendHistory(file: string, record: HistoryRecord): string {
  const absolute = ensureDir(file);
  appendFileSync(absolute, `${JSON.stringify(record)}\n`, "utf8");
  return absolute;
}

export function readHistory(file: string, limit = 10): HistoryRecord[] {
  const absolute = resolve(file);
  if (!existsSync(absolute)) return [];
  const records: HistoryRecord[] = [];
  for (const line of readFileSync(absolute, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      records.push(JSON.parse(trimmed) as HistoryRecord);
    } catch {
      // 坏行直接跳过，不阻塞历史查看
    }
  }
  return records.slice(-limit);
}

export function readState(file: string): RunState | undefined {
  const absolute = resolve(file);
  if (!existsSync(absolute)) return undefined;
  try {
    return JSON.parse(readFileSync(absolute, "utf8")) as RunState;
  } catch {
    return undefined;
  }
}

export function writeState(file: string, state: RunState): void {
  const absolute = ensureDir(file);
  writeFileSync(absolute, `${JSON.stringify(state, null, 2)}\n`, "utf8");
}
