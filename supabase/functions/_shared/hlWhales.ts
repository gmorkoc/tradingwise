// Hyperliquid "Whales" snapshot — used by the hl-whales edge function (Deno)
// and a local Node test, so it only uses fetch.
//
// 1. Leaderboard (stats-data.hyperliquid.xyz, ~38 MB, every account with its
//    account value + day/week/month/allTime PnL) → the top CANDIDATES
//    accounts by account value. The ranking is cached for LB_TTL_MS: it
//    barely moves and is by far the heaviest download.
// 2. clearinghouseState per account (api.hyperliquid.xyz/info, ≤ CONCURRENCY
//    at a time, each with a timeout) → their open perp positions.
// 3. metaAndAssetCtxs → live mark price per coin.
// Nothing is invented: an account whose state didn't load is kept with
// `positionsOk: false`; a missing liquidation price stays null.

const LEADERBOARD_URL = "https://stats-data.hyperliquid.xyz/Mainnet/leaderboard";
const INFO_URL = "https://api.hyperliquid.xyz/info";

export const TOP_N = 60;
// Candidates fetched before re-ranking by live perp equity (see scanWhales).
const CANDIDATES = 100;
// Dust positions are dropped to keep the response small.
const MIN_POSITION_USD = 5_000;
const CONCURRENCY = 8;
const LB_TIMEOUT_MS = 30_000;
const INFO_TIMEOUT_MS = 8_000;
const LB_TTL_MS = 10 * 60_000;

type Window = "day" | "week" | "month" | "allTime";
interface LbRow {
  ethAddress: string;
  accountValue: string;
  displayName: string | null;
  windowPerformances: [Window, { pnl: string; roi: string; vlm: string }][];
}

// clearinghouseState response (only the fields used; numbers come as strings).
interface ChState {
  marginSummary?: { accountValue?: string };
  assetPositions?: {
    position?: {
      coin: string;
      szi: string;
      entryPx?: string;
      positionValue?: string;
      unrealizedPnl?: string;
      liquidationPx?: string | null;
      marginUsed?: string;
      leverage?: { type?: string; value?: number };
    };
  }[];
}

export interface WhaleAccount {
  address: string;
  displayName: string | null;
  accountValue: number;
  dayPnl: number;
  weekPnl: number;
  monthPnl: number;
  allTimePnl: number;
  positionsOk: boolean;
}

export interface WhalePosition {
  address: string;
  coin: string;
  side: "long" | "short";
  size: number;           // coins, absolute
  sizeUsd: number;        // position value at mark
  entry: number;
  mark: number;
  liq: number | null;
  upnl: number;
  leverage: number;
  levType: "cross" | "isolated";
  margin: number;
}

export interface WhalesSnapshot {
  at: number;
  accounts: WhaleAccount[];
  positions: WhalePosition[];
  marks: Record<string, number>;
}

const num = (v: unknown): number => {
  const n = typeof v === "number" ? v : parseFloat(String(v ?? ""));
  return Number.isFinite(n) ? n : 0;
};

function perf(r: LbRow, w: Window): number {
  return num(r.windowPerformances?.find(([k]) => k === w)?.[1]?.pnl);
}

async function fetchJson(url: string, init: RequestInit | undefined, timeoutMs: number): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal });
    if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

const info = (body: unknown) =>
  fetchJson(INFO_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }, INFO_TIMEOUT_MS);

async function pool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx]);
    }
  }));
  return out;
}

let lbCache: { at: number; rows: LbRow[] } | null = null;

async function topAccounts(): Promise<LbRow[]> {
  if (lbCache && Date.now() - lbCache.at < LB_TTL_MS) return lbCache.rows;
  const lb = (await fetchJson(LEADERBOARD_URL, undefined, LB_TIMEOUT_MS)) as { leaderboardRows?: LbRow[] };
  const rows = (lb.leaderboardRows ?? [])
    .filter((r) => r?.ethAddress && num(r.accountValue) > 0)
    .sort((a, b) => num(b.accountValue) - num(a.accountValue))
    .slice(0, CANDIDATES);
  if (!rows.length) throw new Error("leaderboard empty");
  lbCache = { at: Date.now(), rows };
  return rows;
}

async function markPrices(): Promise<Record<string, number>> {
  try {
    const d = (await info({ type: "metaAndAssetCtxs" })) as [{ universe: { name: string }[] }, { markPx: string }[]];
    const out: Record<string, number> = {};
    d[0].universe.forEach((u, i) => {
      const px = num(d[1][i]?.markPx);
      if (px > 0) out[u.name] = px;
    });
    return out;
  } catch {
    return {};
  }
}

export async function scanWhales(): Promise<WhalesSnapshot> {
  const [ranked, marks] = await Promise.all([topAccounts(), markPrices()]);

  const states = await pool(ranked, CONCURRENCY, async (r) => {
    try {
      return (await info({ type: "clearinghouseState", user: r.ethAddress })) as ChState;
    } catch {
      return null;
    }
  });

  // The leaderboard's accountValue also counts spot / staked / vault money,
  // so a few "whales" there hold no perps at all. Re-rank the candidates by
  // their live perp account value and keep TOP_N; accounts whose state
  // didn't load only fill up leftover slots (by leaderboard value).
  const loaded = ranked
    .map((r, i) => ({ r, st: states[i] }))
    .filter((x) => Array.isArray(x.st?.assetPositions))
    .sort((a, b) => num(b.st?.marginSummary?.accountValue) - num(a.st?.marginSummary?.accountValue));
  const failed = ranked.map((r, i) => ({ r, st: states[i] })).filter((x) => !Array.isArray(x.st?.assetPositions));
  const picked = [...loaded, ...failed].slice(0, TOP_N);

  const accounts: WhaleAccount[] = [];
  const positions: WhalePosition[] = [];
  picked.forEach(({ r, st }) => {
    const address = r.ethAddress.toLowerCase();
    const aps = st?.assetPositions;
    const ok = Array.isArray(aps);
    accounts.push({
      address,
      displayName: r.displayName || null,
      accountValue: ok ? num(st?.marginSummary?.accountValue) : num(r.accountValue),
      dayPnl: perf(r, "day"),
      weekPnl: perf(r, "week"),
      monthPnl: perf(r, "month"),
      allTimePnl: perf(r, "allTime"),
      positionsOk: ok,
    });
    if (!ok) return;
    for (const ap of aps) {
      const p = ap?.position;
      if (!p) continue;
      const szi = num(p.szi);
      if (!szi) continue;
      const size = Math.abs(szi);
      const sizeUsd = Math.abs(num(p.positionValue));
      if (sizeUsd < MIN_POSITION_USD) continue;
      const coin = String(p.coin);
      const liq = num(p.liquidationPx);
      positions.push({
        address,
        coin,
        side: szi > 0 ? "long" : "short",
        size,
        sizeUsd,
        entry: num(p.entryPx),
        mark: marks[coin] ?? (size > 0 ? sizeUsd / size : 0),
        liq: liq > 0 ? liq : null,
        upnl: num(p.unrealizedPnl),
        leverage: num(p.leverage?.value),
        levType: p.leverage?.type === "isolated" ? "isolated" : "cross",
        margin: num(p.marginUsed),
      });
    }
  });

  if (!accounts.some((a) => a.positionsOk)) throw new Error("no account states loaded");
  positions.sort((a, b) => b.sizeUsd - a.sizeUsd);
  // Only the marks the page can use (coins someone holds), to keep it small.
  const usedMarks: Record<string, number> = {};
  for (const p of positions) if (p.mark > 0) usedMarks[p.coin] = p.mark;
  return { at: Date.now(), accounts, positions, marks: usedMarks };
}
