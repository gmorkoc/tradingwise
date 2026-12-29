// Whale transfers are detected in the app (no server push), so they're kept
// on this device: the newest 50, listed in Notifications → Whale alerts.
import type { WhaleTx } from "./whaleAlerts";

export interface WhaleLogEntry {
  id: string;
  time: number; // ms
  amount: number; // BTC
  usd: number | null;
  from: string;
  to: string;
  sentiment: WhaleTx["sentiment"];
  hash: string;
  read: boolean;
}

const KEY = "whale-log";
const MAX = 50;
export const WHALE_LOG_EVENT = "whale-log-change";

export function getWhaleLog(): WhaleLogEntry[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

function save(list: WhaleLogEntry[]) {
  try { localStorage.setItem(KEY, JSON.stringify(list.slice(0, MAX))); } catch { /* full / private mode */ }
  window.dispatchEvent(new CustomEvent(WHALE_LOG_EVENT));
}

export function addWhaleToLog(e: Omit<WhaleLogEntry, "read">) {
  const list = getWhaleLog();
  if (list.some((x) => x.id === e.id)) return;
  save([{ ...e, read: false }, ...list]);
}

export function markWhaleRead(id: string) {
  save(getWhaleLog().map((x) => (x.id === id ? { ...x, read: true } : x)));
}

export function markAllWhalesRead() {
  save(getWhaleLog().map((x) => ({ ...x, read: true })));
}

export const whaleUnreadCount = () => getWhaleLog().filter((x) => !x.read).length;
