import { coinglass } from './coinglass';
import { fetchProxiedText } from './externalFetch';

/* Macro & Liquidity data: FRED series (CSV through our /fred-api proxy),
 * gold from Yahoo (/yf-api), BTC daily from Binance. FRED is slow and
 * sometimes drops a request, so every series is cached in memory and in
 * localStorage (compactly encoded) for 6h, fetched with limited
 * concurrency, and retried once. */

// Web goes through our proxy; the native app fetches FRED/Yahoo directly
// with native HTTP (see externalFetch.ts).
const FRED_START = '2016-01-01';
const TTL = 6 * 3600_000;
const BTC_TTL = 3600_000;
const CONCURRENCY = 4;
const DAY = 86_400_000;
const LS_PREFIX = 'mx:v1:';

export interface Series { t: number[]; v: number[] }

/** How a tile formats its value. */
export type Fmt =
  | 'usdM'    // millions of $ → $T / $B
  | 'usdB'    // billions of $ → $T / $B
  | 'eurM'    // millions of € → €T / €B
  | 'jpy100M' // 100 millions of ¥ → ¥T
  | 'pct'     // percent level
  | 'idx'     // index / plain number, 2 decimals
  | 'px'      // $ price
  | 'fx'      // exchange rate, 4 significant
  | 'k'       // count → K
  | 'kDiff';  // thousands, signed (payroll change)

export type Chg = 'rel' | 'bp' | 'pp' | 'abs';

export interface SeriesSpec {
  id: string;
  src: 'fred' | 'gold' | 'btc' | 'derived';
  fmt: Fmt;
  chg: Chg;
  /** Transform applied after fetching: year-over-year %, or change vs prior obs. */
  tf?: 'yoy' | 'diff';
  /** FRED series this derived one is built from. */
  deps?: string[];
}

export type GroupKey = 'liquidity' | 'rates' | 'dollar' | 'macro' | 'markets';

export const GROUPS: { key: GroupKey; series: SeriesSpec[] }[] = [
  {
    key: 'liquidity',
    series: [
      { id: 'NETLIQ', src: 'derived', fmt: 'usdB', chg: 'rel', deps: ['WALCL', 'WTREGEN', 'RRPONTSYD'] },
      { id: 'GLOBALLIQ', src: 'derived', fmt: 'usdB', chg: 'rel', deps: ['WALCL', 'WTREGEN', 'RRPONTSYD', 'ECBASSETSW', 'JPNASSETS', 'DEXUSEU', 'DEXJPUS'] },
      { id: 'WALCL', src: 'fred', fmt: 'usdM', chg: 'rel' },
      { id: 'WTREGEN', src: 'fred', fmt: 'usdM', chg: 'rel' },
      { id: 'RRPONTSYD', src: 'fred', fmt: 'usdB', chg: 'rel' },
      { id: 'WRESBAL', src: 'fred', fmt: 'usdM', chg: 'rel' },
      { id: 'M2SL', src: 'fred', fmt: 'usdB', chg: 'rel' },
      { id: 'BOGMBASE', src: 'fred', fmt: 'usdB', chg: 'rel' },
      { id: 'ECBASSETSW', src: 'fred', fmt: 'eurM', chg: 'rel' },
      { id: 'JPNASSETS', src: 'fred', fmt: 'jpy100M', chg: 'rel' },
    ],
  },
  {
    key: 'rates',
    series: [
      { id: 'FEDFUNDS', src: 'fred', fmt: 'pct', chg: 'bp' },
      { id: 'SOFR', src: 'fred', fmt: 'pct', chg: 'bp' },
      { id: 'DGS3MO', src: 'fred', fmt: 'pct', chg: 'bp' },
      { id: 'DGS2', src: 'fred', fmt: 'pct', chg: 'bp' },
      { id: 'DGS10', src: 'fred', fmt: 'pct', chg: 'bp' },
      { id: 'DGS30', src: 'fred', fmt: 'pct', chg: 'bp' },
      { id: 'T10Y2Y', src: 'fred', fmt: 'pct', chg: 'bp' },
      { id: 'T10Y3M', src: 'fred', fmt: 'pct', chg: 'bp' },
      { id: 'DFII10', src: 'fred', fmt: 'pct', chg: 'bp' },
      { id: 'T10YIE', src: 'fred', fmt: 'pct', chg: 'bp' },
      { id: 'MORTGAGE30US', src: 'fred', fmt: 'pct', chg: 'bp' },
    ],
  },
  {
    key: 'dollar',
    series: [
      { id: 'DTWEXBGS', src: 'fred', fmt: 'idx', chg: 'rel' },
      { id: 'DEXUSEU', src: 'fred', fmt: 'fx', chg: 'rel' },
      { id: 'DEXJPUS', src: 'fred', fmt: 'fx', chg: 'rel' },
      { id: 'DEXCHUS', src: 'fred', fmt: 'fx', chg: 'rel' },
      { id: 'BAMLH0A0HYM2', src: 'fred', fmt: 'pct', chg: 'bp' },
      { id: 'BAMLC0A0CM', src: 'fred', fmt: 'pct', chg: 'bp' },
      { id: 'NFCI', src: 'fred', fmt: 'idx', chg: 'abs' },
      { id: 'STLFSI4', src: 'fred', fmt: 'idx', chg: 'abs' },
    ],
  },
  {
    key: 'macro',
    series: [
      { id: 'CPIAUCSL', src: 'fred', fmt: 'pct', chg: 'pp', tf: 'yoy' },
      { id: 'CPILFESL', src: 'fred', fmt: 'pct', chg: 'pp', tf: 'yoy' },
      { id: 'PCEPILFE', src: 'fred', fmt: 'pct', chg: 'pp', tf: 'yoy' },
      { id: 'UNRATE', src: 'fred', fmt: 'pct', chg: 'pp' },
      { id: 'PAYEMS', src: 'fred', fmt: 'kDiff', chg: 'abs', tf: 'diff' },
      { id: 'ICSA', src: 'fred', fmt: 'k', chg: 'rel' },
      { id: 'INDPRO', src: 'fred', fmt: 'pct', chg: 'pp', tf: 'yoy' },
      { id: 'GDPC1', src: 'fred', fmt: 'pct', chg: 'pp', tf: 'yoy' },
      { id: 'UMCSENT', src: 'fred', fmt: 'idx', chg: 'abs' },
    ],
  },
  {
    key: 'markets',
    series: [
      { id: 'BTC', src: 'btc', fmt: 'px', chg: 'rel' },
      { id: 'SP500', src: 'fred', fmt: 'idx', chg: 'rel' },
      { id: 'NASDAQCOM', src: 'fred', fmt: 'idx', chg: 'rel' },
      { id: 'VIXCLS', src: 'fred', fmt: 'idx', chg: 'rel' },
      { id: 'GOLD', src: 'gold', fmt: 'px', chg: 'rel' },
      { id: 'DCOILWTICO', src: 'fred', fmt: 'px', chg: 'rel' },
      { id: 'DCOILBRENTEU', src: 'fred', fmt: 'px', chg: 'rel' },
      { id: 'DHHNGSP', src: 'fred', fmt: 'px', chg: 'rel' },
    ],
  },
];

export const ALL_SPECS: SeriesSpec[] = GROUPS.flatMap(g => g.series);
export const SERIES_COUNT = ALL_SPECS.length;
export const SPEC_BY_ID: Record<string, SeriesSpec> = Object.fromEntries(ALL_SPECS.map(s => [s.id, s]));

/* ── Parsing ─────────────────────────────────────────────────────────────── */

/** FRED fredgraph.csv → series. "." (holidays) and blanks are skipped. */
export function parseFredCsv(text: string): Series {
  const t: number[] = [];
  const v: number[] = [];
  const lines = text.split('\n');
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const comma = line.indexOf(',');
    if (comma < 0) continue;
    const ms = Date.parse(line.slice(0, comma) + 'T00:00:00Z');
    const val = parseFloat(line.slice(comma + 1));
    if (!isFinite(ms) || !isFinite(val)) continue;
    t.push(ms);
    v.push(val);
  }
  return { t, v };
}

/* ── Cache ───────────────────────────────────────────────────────────────── */

const mem = new Map<string, { at: number; s: Series }>();
const inflight = new Map<string, Promise<Series>>();

// Stored as day offsets + values in one string each; ~10x smaller than JSON
// of {date,value} objects, so ~40 series fit comfortably in localStorage.
function encode(s: Series): { d0: number; dd: string; vv: string } {
  const days = s.t.map(ms => Math.round(ms / DAY));
  const d0 = days[0] ?? 0;
  const dd = days.map((d, i) => (i === 0 ? 0 : d - days[i - 1])).join(',');
  const vv = s.v.map(x => Number(x.toPrecision(7))).join(',');
  return { d0, dd, vv };
}
function decode(o: { d0: number; dd: string; vv: string }): Series {
  const t: number[] = [];
  let d = o.d0;
  for (const p of o.dd ? o.dd.split(',') : []) { d += Number(p); t.push(d * DAY); }
  const v = o.vv ? o.vv.split(',').map(Number) : [];
  return { t, v };
}

function readCache(key: string, ttl: number): Series | null {
  const m = mem.get(key);
  if (m && Date.now() - m.at < ttl) return m.s;
  try {
    const raw = localStorage.getItem(LS_PREFIX + key);
    if (!raw) return null;
    const o = JSON.parse(raw);
    if (!o || typeof o.at !== 'number' || Date.now() - o.at >= ttl) return null;
    const s = decode(o);
    if (!s.t.length || s.t.length !== s.v.length) return null;
    mem.set(key, { at: o.at, s });
    return s;
  } catch {
    return null;
  }
}
function writeCache(key: string, s: Series) {
  const at = Date.now();
  mem.set(key, { at, s });
  try {
    localStorage.setItem(LS_PREFIX + key, JSON.stringify({ at, ...encode(s) }));
  } catch {
    // Quota or blocked storage: the memory cache still serves this session.
  }
}
/** Stale copy (any age) — shown when a fresh fetch fails. */
function readStale(key: string): Series | null {
  return readCache(key, Infinity);
}

/* ── Concurrency-limited fetch ───────────────────────────────────────────── */

let running = 0;
const queue: (() => void)[] = [];
async function limited<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= CONCURRENCY) await new Promise<void>(r => queue.push(r));
  running++;
  try {
    return await fn();
  } finally {
    running--;
    queue.shift()?.();
  }
}

async function fetchText(url: string, timeoutMs = 30_000): Promise<string> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      // Web: our proxy. App: native HTTP straight to FRED/Yahoo (no CORS).
      return await fetchProxiedText(url, timeoutMs);
    } catch (e) {
      lastErr = e;
      if (attempt === 0) await new Promise(r => setTimeout(r, 1200));
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('fetch failed');
}

async function fetchFred(id: string): Promise<Series> {
  const text = await fetchText(`/fred-api/graph/fredgraph.csv?id=${encodeURIComponent(id)}&cosd=${FRED_START}`);
  const s = parseFredCsv(text);
  if (s.t.length < 3) throw new Error(`FRED ${id}: no data`);
  return s;
}

async function fetchGold(): Promise<Series> {
  const text = await fetchText(`/yf-api/v8/finance/chart/GC=F?range=5y&interval=1d`);
  const j = JSON.parse(text);
  const r = j?.chart?.result?.[0];
  const ts: number[] = r?.timestamp ?? [];
  const closes: (number | null)[] = r?.indicators?.quote?.[0]?.close ?? [];
  const t: number[] = [];
  const v: number[] = [];
  ts.forEach((sec, i) => {
    const c = closes[i];
    if (c != null && isFinite(c)) { t.push(Math.floor(sec / 86400) * DAY); v.push(c); }
  });
  if (t.length < 3) throw new Error('gold: no data');
  return { t, v };
}

async function fetchBtc(): Promise<Series> {
  const candles = await coinglass.getCandles('BTC', '1d', 3500);
  const sorted = [...candles].sort((a, b) => a.time - b.time);
  const s = { t: sorted.map(c => c.time * 1000), v: sorted.map(c => c.close) };
  if (s.t.length < 3) throw new Error('btc: no data');
  return s;
}

/** Raw series (no transform) for a FRED id, 'GOLD' or 'BTC'. */
export function loadRaw(id: string): Promise<Series> {
  const ttl = id === 'BTC' ? BTC_TTL : TTL;
  const hit = readCache(id, ttl);
  if (hit) return Promise.resolve(hit);
  const flying = inflight.get(id);
  if (flying) return flying;
  const p = limited(() => (id === 'BTC' ? fetchBtc() : id === 'GOLD' ? fetchGold() : fetchFred(id)))
    .then(s => { writeCache(id, s); return s; })
    .catch(err => {
      const stale = readStale(id);
      if (stale) return stale;
      throw err;
    })
    .finally(() => { inflight.delete(id); });
  inflight.set(id, p);
  return p;
}

/* ── Transforms & math ───────────────────────────────────────────────────── */

/** Index of the last point at or before `t` (−1 if none). */
export function asOfIndex(s: Series, t: number): number {
  let lo = 0, hi = s.t.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (s.t[mid] <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}
export function asOf(s: Series, t: number): number {
  const i = asOfIndex(s, t);
  return i >= 0 ? s.v[i] : NaN;
}

/** Year-over-year % change: each point vs the value ~1 year earlier. */
function yoy(s: Series): Series {
  const t: number[] = [];
  const v: number[] = [];
  for (let i = 0; i < s.t.length; i++) {
    const j = asOfIndex(s, s.t[i] - 360 * DAY);
    if (j < 0 || s.t[i] - s.t[j] > 400 * DAY || !s.v[j]) continue;
    t.push(s.t[i]);
    v.push((s.v[i] / s.v[j] - 1) * 100);
  }
  return { t, v };
}
function diff(s: Series): Series {
  return { t: s.t.slice(1), v: s.v.slice(1).map((x, i) => x - s.v[i]) };
}

export function applyTransform(spec: SeriesSpec, s: Series): Series {
  if (spec.tf === 'yoy') return yoy(s);
  if (spec.tf === 'diff') return diff(s);
  return s;
}

/**
 * Fed net liquidity in billions of $, weekly on the Fed's Wednesday H.4.1
 * dates: WALCL (millions) − TGA (WTREGEN, millions) − RRP (RRPONTSYD,
 * billions, last print at or before that Wednesday).
 */
export function netLiquidity(walcl: Series, tga: Series, rrp: Series): Series {
  const t: number[] = [];
  const v: number[] = [];
  for (let i = 0; i < walcl.t.length; i++) {
    const d = walcl.t[i];
    const g = asOf(tga, d);
    if (!isFinite(g)) continue;
    const r = asOf(rrp, d);
    t.push(d);
    v.push(walcl.v[i] / 1000 - g / 1000 - (isFinite(r) ? r : 0));
  }
  return { t, v };
}

/**
 * Global liquidity in billions of $: Fed net liquidity + ECB total assets
 * (millions €, × EURUSD) + BoJ total assets (100 millions ¥, ÷ USDJPY).
 * Each component taken at or before the Fed's weekly date.
 */
export function globalLiquidity(net: Series, ecb: Series, boj: Series, eurusd: Series, usdjpy: Series): Series {
  const t: number[] = [];
  const v: number[] = [];
  for (let i = 0; i < net.t.length; i++) {
    const d = net.t[i];
    const e = asOf(ecb, d), b = asOf(boj, d), fx1 = asOf(eurusd, d), fx2 = asOf(usdjpy, d);
    if (![e, b, fx1, fx2].every(isFinite) || fx2 <= 0) continue;
    t.push(d);
    v.push(net.v[i] + (e * fx1) / 1000 + (b * 0.1) / fx2);
  }
  return { t, v };
}

/** Value sampled at each of `dates` (last point at or before). */
export function sampleAt(s: Series, dates: number[]): number[] {
  return dates.map(d => asOf(s, d));
}

export function pearson(xs: number[], ys: number[]): number | null {
  let n = 0, sx = 0, sy = 0;
  for (let i = 0; i < xs.length; i++) if (isFinite(xs[i]) && isFinite(ys[i])) { n++; sx += xs[i]; sy += ys[i]; }
  if (n < 5) return null;
  const mx = sx / n, my = sy / n;
  let num = 0, dx2 = 0, dy2 = 0;
  for (let i = 0; i < xs.length; i++) {
    if (!isFinite(xs[i]) || !isFinite(ys[i])) continue;
    const dx = xs[i] - mx, dy = ys[i] - my;
    num += dx * dy; dx2 += dx * dx; dy2 += dy * dy;
  }
  const den = Math.sqrt(dx2 * dy2);
  return den > 0 ? num / den : null;
}

/** Rolling correlation of two aligned arrays over `win` points. */
export function rollingCorr(xs: number[], ys: number[], win: number): number[] {
  return xs.map((_, i) => {
    if (i < win - 1) return NaN;
    const r = pearson(xs.slice(i - win + 1, i + 1), ys.slice(i - win + 1, i + 1));
    return r == null ? NaN : r;
  });
}

/** % change of a series over the last `days` (vs the point at or before). */
export function pctChange(s: Series, days: number): number {
  const n = s.t.length;
  if (n < 2) return NaN;
  const j = asOfIndex(s, s.t[n - 1] - days * DAY);
  if (j < 0 || !s.v[j]) return NaN;
  return (s.v[n - 1] / s.v[j] - 1) * 100;
}
export function absChange(s: Series, days: number): number {
  const n = s.t.length;
  if (n < 2) return NaN;
  const j = asOfIndex(s, s.t[n - 1] - days * DAY);
  if (j < 0) return NaN;
  return s.v[n - 1] - s.v[j];
}

export type Regime = 'expanding' | 'neutral' | 'contracting';

export interface RegimeRead {
  regime: Regime;
  score: number;
  net4: number;
  net13: number;
  glob4: number;
  glob13: number;
  /** 4-week $B moves of each component (positive = adds liquidity). */
  drivers: { key: 'fed' | 'tga' | 'rrp'; deltaB: number }[];
}

const pts = (x: number, th: number) => (!isFinite(x) ? 0 : x > th ? 1 : x < -th ? -1 : 0);

/**
 * Regime from the 4- and 13-week % change in net liquidity (full weight)
 * and global liquidity (half weight). ≥ +1.5 points → expanding, ≤ −1.5 →
 * contracting, otherwise neutral.
 */
export function readRegime(net: Series, glob: Series | null, walcl: Series, tga: Series, rrp: Series): RegimeRead {
  const net4 = pctChange(net, 28), net13 = pctChange(net, 91);
  const glob4 = glob ? pctChange(glob, 28) : NaN, glob13 = glob ? pctChange(glob, 91) : NaN;
  const score = pts(net4, 1) + pts(net13, 2) + 0.5 * (pts(glob4, 1) + pts(glob13, 2));
  const regime: Regime = score >= 1.5 ? 'expanding' : score <= -1.5 ? 'contracting' : 'neutral';
  const last = net.t[net.t.length - 1];
  const prev = last - 28 * DAY;
  const d = (s: Series, scale: number) => (asOf(s, last) - asOf(s, prev)) * scale;
  const drivers = [
    { key: 'fed' as const, deltaB: d(walcl, 1 / 1000) },
    { key: 'tga' as const, deltaB: -d(tga, 1 / 1000) },
    { key: 'rrp' as const, deltaB: -d(rrp, 1) },
  ].filter(x => isFinite(x.deltaB)).sort((a, b) => Math.abs(b.deltaB) - Math.abs(a.deltaB));
  return { regime, score, net4, net13, glob4, glob13, drivers };
}
