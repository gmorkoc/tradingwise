import { Capacitor } from "@capacitor/core";
import { coinglass, computeCMEGap } from "./coinglass";
import { fetchProxiedJson } from "./externalFetch";

/* Data for the Bitcoin Models page (Pro): hashrate / chain state from
 * mempool.space (CORS-open), gold + CME futures from Yahoo through our
 * /yf-api proxy, public-company treasuries from CoinGecko through
 * /gecko-api, BTC spot from Binance. Every slow response is cached in
 * memory + localStorage with a TTL. */

// The app loads from capacitor://localhost, so relative proxy paths point
// nowhere there — it calls the live site's proxies instead.
const SITE = Capacitor.isNativePlatform() ? "https://www.coinhintz.io" : "";
const MEMPOOL = "https://mempool.space/api";
// Yahoo: web via our proxy, native app direct (externalFetch.ts).
const YF = `/yf-api/v8/finance/chart`;
const GECKO = `${SITE}/gecko-api/api/v3`;

export type Pt = { t: number; v: number }; // t = unix seconds

// ── Cache ──────────────────────────────────────────────────────────────────
const mem = new Map<string, { at: number; data: unknown }>();
const LS_PREFIX = "bm:cache:";

async function cached<T>(key: string, ttlMs: number, fetcher: () => Promise<T>): Promise<T> {
  const now = Date.now();
  const m = mem.get(key);
  if (m && now - m.at < ttlMs) return m.data as T;
  try {
    const raw = localStorage.getItem(LS_PREFIX + key);
    if (raw) {
      const parsed = JSON.parse(raw) as { at: number; data: T };
      if (parsed && now - parsed.at < ttlMs) {
        mem.set(key, parsed);
        return parsed.data;
      }
    }
  } catch { /* storage unavailable */ }
  const data = await fetcher();
  mem.set(key, { at: now, data });
  try { localStorage.setItem(LS_PREFIX + key, JSON.stringify({ at: now, data })); } catch { /* quota / private mode */ }
  return data;
}

async function getJson<T>(url: string): Promise<T> {
  if (url.startsWith("/yf-api/")) return fetchProxiedJson<T>(url);
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r.json() as Promise<T>;
}

const HOUR = 3_600_000;

// ── Bitcoin constants ──────────────────────────────────────────────────────
export const HALVING_INTERVAL = 210_000;
export const MAX_SUPPLY = 21_000_000;
/** Real halving dates (unix s) for halvings 1–4. */
export const HALVING_DATES = [1354116278, 1468082773, 1589225023, 1713571767];

export function subsidyAt(height: number): number {
  const era = Math.floor(height / HALVING_INTERVAL);
  return era >= 64 ? 0 : 50 / 2 ** era;
}

/** BTC issued up to (and including) block `height`. */
export function supplyAt(height: number): number {
  let total = 0;
  let h = height + 1; // blocks 0..height
  let era = 0;
  while (h > 0 && era < 64) {
    const n = Math.min(h, HALVING_INTERVAL);
    total += n * (50 / 2 ** era);
    h -= n;
    era++;
  }
  return Math.min(total, MAX_SUPPLY);
}

/** Block subsidy in force at a given time (by halving date). */
export function subsidyAtTime(tSec: number): number {
  let s = 50;
  for (const d of HALVING_DATES) if (tSec >= d) s /= 2;
  return s;
}

// ── Fetchers ───────────────────────────────────────────────────────────────
/** Daily network hashrate in TH/s, last 3 years. */
export function getHashrate(): Promise<Pt[]> {
  return cached("hashrate3y", 6 * HOUR, async () => {
    const j = await getJson<{ hashrates: { timestamp: number; avgHashrate: number }[] }>(`${MEMPOOL}/v1/mining/hashrate/3y`);
    return (j.hashrates || []).filter(h => h.avgHashrate > 0).map(h => ({ t: h.timestamp, v: h.avgHashrate / 1e12 }));
  });
}

/** BTC daily closes (Binance, ~1500 days). */
export function getBtcDaily(): Promise<Pt[]> {
  return cached("btc1d", HOUR, async () => {
    const c = await coinglass.getCandles("BTC", "1d", 1500);
    return c.map(k => ({ t: k.time, v: k.close }));
  });
}

export interface ChainState {
  height: number;
  /** Average block time in seconds (current difficulty epoch). */
  blockTime: number;
  /** Avg fees per block in BTC over the last ~day. */
  feesPerBlock: number;
}

export function getChainState(): Promise<ChainState> {
  return cached("chain", 5 * 60_000, async () => {
    const [height, diff, fees] = await Promise.all([
      fetch(`${MEMPOOL}/blocks/tip/height`).then(r => r.text()).then(Number),
      getJson<{ timeAvg: number }>(`${MEMPOOL}/v1/difficulty-adjustment`).catch(() => null),
      getJson<{ startBlock: number; endBlock: number; totalFee: string }>(`${MEMPOOL}/v1/mining/reward-stats/144`).catch(() => null),
    ]);
    if (!isFinite(height) || height <= 0) throw new Error("tip height");
    const blockTime = diff && diff.timeAvg > 0 ? diff.timeAvg / 1000 : 600;
    const nBlocks = fees ? fees.endBlock - fees.startBlock + 1 : 0;
    const feesPerBlock = fees && nBlocks > 0 ? Number(fees.totalFee) / 1e8 / nBlocks : 0;
    return { height, blockTime, feesPerBlock: isFinite(feesPerBlock) ? feesPerBlock : 0 };
  });
}

interface YahooChart {
  chart: {
    result: {
      meta: { regularMarketPrice?: number; shortName?: string };
      timestamp?: number[];
      indicators: { quote: { close: (number | null)[] }[] };
    }[] | null;
  };
}

async function yahoo(symbol: string, range: string): Promise<{ series: Pt[]; last: number; name: string }> {
  const j = await getJson<YahooChart>(`${YF}/${encodeURIComponent(symbol)}?range=${range}&interval=1d`);
  const r = j.chart.result?.[0];
  if (!r) throw new Error(`yahoo ${symbol}`);
  const ts = r.timestamp || [];
  const cl = r.indicators.quote[0]?.close || [];
  const series: Pt[] = [];
  ts.forEach((t, i) => { const v = cl[i]; if (typeof v === "number" && isFinite(v)) series.push({ t, v }); });
  const last = r.meta.regularMarketPrice ?? series[series.length - 1]?.v ?? NaN;
  return { series, last, name: r.meta.shortName || symbol };
}

export function getGold(): Promise<{ series: Pt[]; last: number }> {
  return cached("gold5y", 3 * HOUR, async () => {
    const y = await yahoo("GC=F", "5y");
    return { series: y.series, last: y.last };
  });
}

export interface CmeData {
  series: Pt[];
  last: number;
  /** Contract expiry (unix s) parsed from Yahoo's name, e.g. "Dec-2026". */
  expiry: number | null;
  contract: string;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
/** CME BTC futures expire on the last Friday of the contract month (16:00 London ≈ 15:00/16:00 UTC). */
function lastFriday(year: number, month: number): number {
  const d = new Date(Date.UTC(year, month + 1, 0, 15, 0, 0));
  while (d.getUTCDay() !== 5) d.setUTCDate(d.getUTCDate() - 1);
  return Math.floor(d.getTime() / 1000);
}

export function getCme(): Promise<CmeData> {
  return cached("cme3mo", 15 * 60_000, async () => {
    const y = await yahoo("BTC=F", "3mo");
    const m = /([A-Za-z]{3})-(\d{4})/.exec(y.name);
    const mi = m ? MONTHS.indexOf(m[1].toLowerCase()) : -1;
    const expiry = m && mi >= 0 ? lastFriday(Number(m[2]), mi) : null;
    return { series: y.series, last: y.last, expiry, contract: m ? `${m[1]} ${m[2]}` : "" };
  });
}

export interface SpotState {
  price: number;
  gap: ReturnType<typeof computeCMEGap>;
}

/** BTC spot (Binance 1h) + nearest unfilled CME weekend gaps above/below. */
export function getSpotAndGap(): Promise<SpotState> {
  return cached("spotGap", 10 * 60_000, async () => {
    const c = await coinglass.getCandles("BTC", "1h", 1440);
    const price = c[c.length - 1]?.close ?? NaN;
    return { price, gap: computeCMEGap(c, price) };
  });
}

export interface Company {
  name: string;
  symbol: string;
  country: string;
  holdings: number;
  value: number;
  pct: number;
}

export function getCompanies(): Promise<{ companies: Company[]; totalHoldings: number; totalValue: number }> {
  return cached("treasuries", 6 * HOUR, async () => {
    const j = await getJson<{
      total_holdings: number;
      total_value_usd: number;
      companies: { name: string; symbol: string; country: string; total_holdings: number; total_current_value_usd: number; percentage_of_total_supply: number }[];
    }>(`${GECKO}/companies/public_treasury/bitcoin`);
    const companies = (j.companies || []).map(c => ({
      name: c.name,
      symbol: c.symbol,
      country: c.country,
      holdings: c.total_holdings,
      value: c.total_current_value_usd,
      pct: (c.total_holdings / MAX_SUPPLY) * 100,
    })).sort((a, b) => b.holdings - a.holdings);
    return { companies, totalHoldings: j.total_holdings, totalValue: j.total_value_usd };
  });
}

/** Value at or before t in a time-sorted series (binary search). */
export function valueAt(series: Pt[], t: number): number {
  let lo = 0, hi = series.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (series[mid].t <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans >= 0 ? series[ans].v : NaN;
}
