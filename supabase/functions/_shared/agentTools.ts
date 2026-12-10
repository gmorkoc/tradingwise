// Agent ready's toolkit: when the user says "fetch", "check", "look up",
// "learn", "find out"… the agent pulls fresh data from coinhintz's OWN
// engines instead of only reading the snapshot it was handed. Each tool
// returns a short, plain-text fact sheet for the model. Nothing invented:
// failures come back as "unavailable" lines.
import { fetchKlines } from "./klines.ts";
import { CandleDataPoint } from "./indicators.ts";
import { fetchPositioning } from "./positioning.ts";
import { computeProVision, PvCandle } from "./proVisionEngine.ts";
import { analysePools } from "./liqPools.ts";
import { fetchCryptoNews } from "./news.ts";
import { getFlowDriver, describeDriver, type DriverWindow } from "./flowDriver.ts";

const BN = "https://data-api.binance.vision/api/v3";
const INTERVALS = ["15m", "1h", "4h", "1d", "1w"] as const;

// ── OpenAI tool schemas ────────────────────────────────────────────────
const coinParam = { type: "string", description: "Ticker, e.g. BTC, ETH, SOL (no USDT suffix)" };
export const AGENT_TOOLS = [
  {
    type: "function",
    function: {
      name: "price_history",
      description: "Real OHLC candles for a coin over any window: highs/lows (with times), open/close, change, volume. Use for 'how low/high did it go', 'what was the price on <date>', 'last week's range', 'since Monday', 'fetch the price'.",
      parameters: {
        type: "object",
        properties: {
          coin: coinParam,
          interval: { type: "string", enum: INTERVALS, description: "Candle size. 15m/1h for intraday, 1d for days/weeks, 1w for months." },
          from: { type: "string", description: "Optional start, ISO date or datetime in UTC (e.g. 2026-12-01 or 2026-12-03T14:00)." },
          to: { type: "string", description: "Optional end, ISO date/datetime UTC. Defaults to now." },
          candles: { type: "number", description: "If no from/to: how many most-recent candles (max 500)." },
        },
        required: ["coin", "interval"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "liquidation_pools",
      description: "coinhintz Liquidation Pools engine: biggest open liquidation pools above/below price (magnets, $ size, distance), and the latest big sweeps. Use for liquidation levels/zones, stop-hunt or 'where will price get pulled', safe stop placement.",
      parameters: { type: "object", properties: { coin: coinParam }, required: ["coin"] },
    },
  },
  {
    type: "function",
    function: {
      name: "order_book",
      description: "Live Binance order book: bid vs ask depth within 1%/2% of price, imbalance, and the biggest resting walls. Use for support/resistance from orders, 'who's stronger buyers or sellers', walls.",
      parameters: { type: "object", properties: { coin: coinParam }, required: ["coin"] },
    },
  },
  {
    type: "function",
    function: {
      name: "provision_signal",
      description: "coinhintz ProVision engine on a timeframe: verdict (bull/bear/neutral + agreement), the latest buy/sell signal with entry & invalidation, trend vs range regime, and the signal's historical win rate.",
      parameters: {
        type: "object",
        properties: { coin: coinParam, interval: { type: "string", enum: ["15m", "1h", "4h", "1d"] } },
        required: ["coin"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "whale_positions",
      description: "Hyperliquid's top ~60 accounts' live perp positions: total whale long vs short $ for a coin (or overall), biggest positions, and whale liquidation prices near the mark.",
      parameters: { type: "object", properties: { coin: { ...coinParam, description: "Optional; omit for the overall whale book." } } },
    },
  },
  {
    type: "function",
    function: {
      name: "funding_open_interest",
      description: "Aggregated perp funding rate and open interest ($) for any coin.",
      parameters: { type: "object", properties: { coin: coinParam }, required: ["coin"] },
    },
  },
  {
    type: "function",
    function: {
      name: "flow_driver",
      description: "Is the current move SPOT-led or PERPS-led? Compares spot vs perpetual-futures taker flow (CVD and how one-sided each was), open-interest change, perp premium over the spot index and funding over a window, and returns a verdict (spot-led, perps-led, mixed, short squeeze, long squeeze/flush, quiet) with confidence and reasons. Use for ANY question about what is driving price: 'is this pump real', 'spot or leverage', 'who is buying', 'is it a squeeze', 'is this move sustainable', 'spot vs futures'.",
      parameters: {
        type: "object",
        properties: {
          coin: coinParam,
          window: { type: "string", enum: ["15m", "1h", "4h"], description: "Lookback. Default 1h." },
        },
        required: ["coin"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "macro_liquidity",
      description: "Fed net liquidity (balance sheet − TGA − reverse repo) with 4-week/13-week change and the liquidity regime (expanding/neutral/contracting), plus 10Y yield and broad dollar index. Use for macro/liquidity/Fed/dollar questions.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "price_forecast",
      description: "coinhintz quant forecast for a coin over a horizon: blends every model we have (ProVision, trend & momentum, RSI, order book imbalance, funding, whale positioning, liquidation-pool magnets, macro liquidity) into a directional score, and uses EWMA volatility + historical simulation of real past moves for the range. Returns probability of finishing higher, expected move, P10–P90 price range, odds of hitting the nearest liquidation magnets, and per-factor reasons. Use for ANY prediction / forecast / target / 'where will it be' / 'will it go up' / 'how far can it drop' question.",
      parameters: {
        type: "object",
        properties: {
          coin: coinParam,
          horizon: { type: "string", enum: ["4h", "12h", "24h", "3d", "7d", "30d", "90d"], description: "How far ahead: 24h = day, 7d = week, 30d = month, 90d = quarter. Default 24h." },
        },
        required: ["coin"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "latest_news",
      description: "Latest crypto headlines (optionally filtered to a coin).",
      parameters: { type: "object", properties: { coin: { ...coinParam, description: "Optional filter." } } },
    },
  },
];

// ── helpers ────────────────────────────────────────────────────────────
const sym = (c: string) => `${String(c || "BTC").toUpperCase().replace(/USDT$/, "")}`;
const px = (n: number) => "$" + n.toLocaleString("en-US", { maximumFractionDigits: n >= 1000 ? 0 : n >= 1 ? 2 : 6 });
const usd = (n: number) => {
  const a = Math.abs(n);
  return a >= 1e9 ? `$${(n / 1e9).toFixed(2)}B` : a >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : a >= 1e3 ? `$${(n / 1e3).toFixed(0)}K` : `$${n.toFixed(0)}`;
};
const pct = (n: number) => `${n >= 0 ? "+" : ""}${n.toFixed(2)}%`;
const utc = (sec: number) => new Date(sec * 1000).toISOString().replace("T", " ").slice(0, 16) + " UTC";
const parseDate = (s?: string) => {
  if (!s) return null;
  const t = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : s + (s.length <= 10 ? "T00:00:00Z" : "Z"));
  return Number.isFinite(t) ? t : null;
};
async function getJson(url: string, ms = 8000, init?: RequestInit): Promise<any> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetch(url, { ...init, signal: ctrl.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally { clearTimeout(timer); }
}
async function klinesRange(coin: string, interval: string, fromMs: number | null, toMs: number | null, limit: number): Promise<CandleDataPoint[]> {
  const q = new URLSearchParams({ symbol: `${sym(coin)}USDT`, interval, limit: String(Math.min(1000, Math.max(1, limit))) });
  if (fromMs) q.set("startTime", String(fromMs));
  if (toMs) q.set("endTime", String(toMs));
  const raw: any[] = await getJson(`${BN}/klines?${q}`);
  return raw.map((r) => ({ time: Math.floor(r[0] / 1000), open: +r[1], high: +r[2], low: +r[3], close: +r[4], volume: +r[5] }));
}

// ── tools ──────────────────────────────────────────────────────────────
async function priceHistory(a: { coin: string; interval?: string; from?: string; to?: string; candles?: number }): Promise<string> {
  const coin = sym(a.coin), iv = INTERVALS.includes(a.interval as never) ? a.interval! : "1h";
  const fromMs = parseDate(a.from), toMs = parseDate(a.to);
  const cs = await klinesRange(coin, iv, fromMs, toMs, fromMs ? 1000 : Math.min(500, a.candles ?? 48));
  if (!cs.length) return `price_history ${coin}: no candles for that window.`;
  let hi = -Infinity, lo = Infinity, hiAt = 0, loAt = 0, vol = 0;
  for (const c of cs) {
    if (c.high > hi) { hi = c.high; hiAt = c.time; }
    if (c.low < lo) { lo = c.low; loAt = c.time; }
    vol += (c.volume ?? 0) * c.close;
  }
  const first = cs[0], last = cs[cs.length - 1];
  const rows = cs.length <= 30 ? cs : cs.filter((_, i) => i % Math.ceil(cs.length / 30) === 0 || i === cs.length - 1);
  const table = rows.map((c) => `${utc(c.time)} O${px(c.open)} H${px(c.high)} L${px(c.low)} C${px(c.close)}`).join("\n");
  return `price_history ${coin} ${iv} — window ${utc(first.time)} → ${utc(last.time)} (${cs.length} candles, Binance spot):
open ${px(first.open)}, last/close ${px(last.close)} (${pct(((last.close - first.open) / first.open) * 100)}), HIGH ${px(hi)} at ${utc(hiAt)}, LOW ${px(lo)} at ${utc(loAt)}, volume ~${usd(vol)}.
Candles${rows.length < cs.length ? " (sampled)" : ""}:\n${table}`;
}

async function liquidationPools(a: { coin: string }): Promise<string> {
  const coin = sym(a.coin);
  const [cs, pos] = await Promise.all([fetchKlines(coin, "1h", 1000), fetchPositioning(coin).catch(() => null)]);
  const res = analysePools(cs);
  if (!res) return `liquidation_pools ${coin}: not enough data.`;
  const price = cs[cs.length - 1].close;
  const oiUsd = pos?.openInterestContracts != null ? pos.openInterestContracts * price : null;
  const k = oiUsd && res.totalOpen > 0 ? (2 * oiUsd) / res.totalOpen : null;
  const amt = (v: number) => (k ? `~${usd(v * k)}` : `${((v / res.totalOpen) * 100).toFixed(1)}% of open pools`);
  const z = (zs: typeof res.above) => zs.map((x) => `${px(x.lo)}–${px(x.hi)} (${amt(x.amount)}, ${pct(((x.center - price) / price) * 100)} from price)`).join("; ") || "none significant";
  const sw = res.sweeps.map((s) => `${s.side === "long" ? "longs" : "shorts"} swept at ${px(s.price)} (${amt(s.amount)}) ${utc(s.time)}`).join("; ") || "none";
  return `liquidation_pools ${coin} (coinhintz Liquidation Pools engine, 1h, 10x–100x; sizes are estimates calibrated to open interest) — price ${px(price)}.
Biggest pools ABOVE (shorts get liquidated there, upside magnets): ${z(res.above)}.
Biggest pools BELOW (longs get liquidated there, downside magnets): ${z(res.below)}.
Recent big sweeps: ${sw}.`;
}

async function orderBook(a: { coin: string }): Promise<string> {
  const coin = sym(a.coin);
  const d = await getJson(`${BN}/depth?symbol=${coin}USDT&limit=1000`);
  const bids: [number, number][] = (d.bids ?? []).map((x: string[]) => [+x[0], +x[1]]);
  const asks: [number, number][] = (d.asks ?? []).map((x: string[]) => [+x[0], +x[1]]);
  if (!bids.length || !asks.length) return `order_book ${coin}: unavailable.`;
  const mid = (bids[0][0] + asks[0][0]) / 2;
  const within = (xs: [number, number][], p: number) => xs.filter(([q]) => Math.abs(q - mid) / mid <= p).reduce((s, [q, n]) => s + q * n, 0);
  const b1 = within(bids, 0.01), a1 = within(asks, 0.01), b2 = within(bids, 0.02), a2 = within(asks, 0.02);
  const walls = (xs: [number, number][]) => {
    const m = new Map<number, { u: number; w: number }>();
    for (const [p, q] of xs) {
      if (Math.abs(p - mid) / mid < 0.002) continue;
      const key = Math.round(Math.log(p) / 0.0005), cur = m.get(key) ?? { u: 0, w: 0 };
      cur.u += p * q; cur.w += p * p * q; m.set(key, cur);
    }
    return [...m.values()].sort((x, y) => y.u - x.u).slice(0, 3).map((v) => `${px(v.w / v.u)} (${usd(v.u)})`).join(", ");
  };
  return `order_book ${coin} (Binance spot, live) — mid ${px(mid)}, spread ${px(asks[0][0] - bids[0][0])}.
Depth within 1%: bids ${usd(b1)} vs asks ${usd(a1)} (${b1 >= a1 ? "buyers" : "sellers"} heavier, ratio ${(Math.max(b1, a1) / Math.max(1, Math.min(b1, a1))).toFixed(2)}x). Within 2%: bids ${usd(b2)} vs asks ${usd(a2)}.
Biggest bid walls: ${walls(bids)}. Biggest ask walls: ${walls(asks)}. (Binance spot only — not every venue.)`;
}

async function provisionSignal(a: { coin: string; interval?: string }): Promise<string> {
  const coin = sym(a.coin), iv = ["15m", "1h", "4h", "1d"].includes(a.interval ?? "") ? a.interval! : "4h";
  const cs = await fetchKlines(coin, iv, 300);
  const r = computeProVision(cs as PvCandle[]);
  if (!r) return `provision_signal ${coin} ${iv}: not enough data.`;
  const sig = r.signals[r.signals.length - 1];
  const wr = r.stats.winRate != null ? `${r.stats.winRate}%` : "n/a";
  return `provision_signal ${coin} ${iv} (coinhintz ProVision engine) — verdict ${r.verdict.bias.toUpperCase()} (${r.verdict.agree}/${r.verdict.total} checks agree), regime ${r.regime.kind} (ADX ${r.regime.adx.toFixed(0)}).
Latest signal: ${sig ? `${sig.side.toUpperCase()} at ${px(sig.price)} on ${utc(sig.time)}, invalidation ${px(sig.invalidation)}${sig.worked == null ? " (still open)" : sig.worked ? " (worked)" : " (failed)"}` : "none on this window"}.
${r.zone ? `Active ${r.zone.side} zone: entry ${px(r.zone.entry)}, invalidation ${px(r.zone.invalidation)}.` : "No active zone."} Track record on this chart: ${r.stats.total} signals, win rate ${wr}.`;
}

async function whalePositions(a: { coin?: string }): Promise<string> {
  const base = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  if (!base) return "whale_positions: unavailable.";
  const snap = await getJson(`${base}/functions/v1/hl-whales`, 20000, { headers: { apikey: key, Authorization: `Bearer ${key}` } });
  const all: any[] = Array.isArray(snap?.positions) ? snap.positions : [];
  if (!all.length) return "whale_positions: no data right now.";
  const coin = a.coin ? sym(a.coin) : null;
  const ps = coin ? all.filter((p) => String(p.coin).toUpperCase() === coin) : all;
  if (!ps.length) return `whale_positions ${coin}: none of Hyperliquid's top accounts hold ${coin} right now.`;
  const longs = ps.filter((p) => p.side === "long").reduce((s, p) => s + p.sizeUsd, 0);
  const shorts = ps.filter((p) => p.side === "short").reduce((s, p) => s + p.sizeUsd, 0);
  const top = [...ps].sort((x, y) => y.sizeUsd - x.sizeUsd).slice(0, 5)
    .map((p) => `${p.side} ${p.coin} ${usd(p.sizeUsd)} @ ${px(p.entry)} (${p.leverage}x, uPnL ${usd(p.upnl)}${p.liq ? `, liq ${px(p.liq)}` : ""})`).join("; ");
  let near = "";
  if (coin) {
    const mark = ps[0].mark;
    const liqs = ps.filter((p) => p.liq).sort((x, y) => Math.abs(x.liq - mark) - Math.abs(y.liq - mark)).slice(0, 4)
      .map((p) => `${px(p.liq)} (${p.side}, ${usd(p.sizeUsd)})`).join(", ");
    near = `\nNearest whale liquidation prices to mark ${px(mark)}: ${liqs || "none with a liq price"}.`;
  }
  return `whale_positions ${coin ?? "ALL"} (Hyperliquid top ~60 accounts, live) — longs ${usd(longs)} vs shorts ${usd(shorts)} (${longs >= shorts ? "whales net LONG" : "whales net SHORT"}, ${ps.length} positions).
Biggest: ${top}.${near}`;
}

async function fundingOI(a: { coin: string }): Promise<string> {
  const coin = sym(a.coin);
  const [pos, cs] = await Promise.all([fetchPositioning(coin), fetchKlines(coin, "1h", 1)]);
  const price = cs[cs.length - 1]?.close ?? 0;
  const f = pos.fundingRate != null ? `${pos.fundingRate * 100 >= 0 ? "+" : ""}${(pos.fundingRate * 100).toFixed(4)}% per 8h (${pos.fundingRate >= 0 ? "longs pay shorts" : "shorts pay longs"})` : "n/a";
  const oi = pos.openInterestContracts != null && price ? usd(pos.openInterestContracts * price) : "n/a";
  return `funding_open_interest ${coin} (aggregated perps) — funding ${f}, open interest ${oi}, price ${px(price)}.`;
}

async function flowDriverTool(a: { coin: string; window?: string }): Promise<string> {
  const coin = sym(a.coin);
  const w = (({ "15m": 15, "1h": 60, "4h": 240 } as Record<string, DriverWindow>)[a.window ?? "1h"]) ?? 60;
  try {
    return describeDriver(await getFlowDriver(coin, w));
  } catch {
    return `flow_driver ${coin}: unavailable (no OKX spot + perp data for this coin right now).`;
  }
}

async function fred(id: string, since: string): Promise<[string, number][]> {
  const r = await fetch(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${id}&cosd=${since}`, { headers: { "user-agent": "Mozilla/5.0 (compatible; coinhintz)" } });
  if (!r.ok) throw new Error(`FRED ${id} ${r.status}`);
  return (await r.text()).trim().split("\n").slice(1).map((l) => l.split(",")).filter((x) => x[1] && x[1] !== ".").map((x) => [x[0], +x[1]] as [string, number]);
}
async function macroLiquidity(): Promise<string> {
  const since = new Date(Date.now() - 400 * 86400e3).toISOString().slice(0, 10);
  const [walcl, tga, rrp, dgs10, dxy] = await Promise.all(["WALCL", "WTREGEN", "RRPONTSYD", "DGS10", "DTWEXBGS"].map((id) => fred(id, since).catch(() => [] as [string, number][])));
  if (!walcl.length || !tga.length) return "macro_liquidity: FRED data unavailable right now.";
  const at = (s: [string, number][], date: string) => { let v = s[0]?.[1] ?? 0; for (const [d, x] of s) { if (d <= date) v = x; else break; } return v; };
  // WALCL & WTREGEN are $ millions; RRPONTSYD is $ billions.
  const net = walcl.map(([d, v]) => [d, (v - at(tga, d) - at(rrp, d) * 1000) / 1e6] as [string, number]); // → $ trillions
  const last = net[net.length - 1], w4 = net[net.length - 5], w13 = net[net.length - 14];
  const c4 = w4 ? ((last[1] - w4[1]) / w4[1]) * 100 : 0, c13 = w13 ? ((last[1] - w13[1]) / w13[1]) * 100 : 0;
  const score = (c4 > 1 ? 1 : c4 < -1 ? -1 : 0) + (c13 > 2 ? 1 : c13 < -2 ? -1 : 0);
  const regime = score >= 1 ? "EXPANDING" : score <= -1 ? "CONTRACTING" : "NEUTRAL";
  const l = (s: [string, number][], f: (n: number) => string) => (s.length ? `${f(s[s.length - 1][1])} (${s[s.length - 1][0]})` : "n/a");
  return `macro_liquidity (FRED) — Fed net liquidity $${last[1].toFixed(2)}T as of ${last[0]}: 4-week ${pct(c4)}, 13-week ${pct(c13)} → regime ${regime}.
Components: balance sheet ${l(walcl, (v) => `$${(v / 1e6).toFixed(2)}T`)}, TGA ${l(tga, (v) => `$${(v / 1e3).toFixed(0)}B`)}, reverse repo ${l(rrp, (v) => `$${v.toFixed(0)}B`)}. 10Y yield ${l(dgs10, (v) => `${v.toFixed(2)}%`)}, broad dollar index ${l(dxy, (v) => v.toFixed(1))}.`;
}

async function latestNews(a: { coin?: string }): Promise<string> {
  const items = await fetchCryptoNews(20);
  const coin = a.coin ? sym(a.coin) : null;
  const f = coin ? items.filter((n) => n.title.toUpperCase().includes(coin)) : items;
  const list = (f.length ? f : items).slice(0, 6).map((n) => `- ${n.title} (${n.source}, ${utc(Math.floor(n.pubDate / (n.pubDate > 1e12 ? 1000 : 1)))})`).join("\n");
  return `latest_news${coin ? ` ${coin}` : ""}${coin && !f.length ? " (nothing coin-specific; general headlines)" : ""}:\n${list}`;
}

// ── Forecast: every model + real maths ─────────────────────────────────
// 1. Volatility: EWMA (RiskMetrics, λ 0.94) of log returns, scaled by √n to
//    the horizon — plus an empirical distribution of real past n-candle
//    moves (historical simulation) so crypto's fat tails are kept.
// 2. Direction: a weighted score in [-1, 1] from each model we have, each
//    with a plain reason; missing models are dropped and weights renormalised.
// 3. Drift = score × 0.5σ (a strong unanimous read shifts the median by half
//    a standard deviation — honest, not hype). Quantiles blend the lognormal
//    and the shifted empirical distribution. Touch odds use the reflection
//    principle (P(hit) ≈ 2·(1 − Φ(d/σ))).
const erf = (x: number) => {
  const s = Math.sign(x), a = Math.abs(x), t = 1 / (1 + 0.3275911 * a);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a);
  return s * y;
};
const Phi = (z: number) => 0.5 * (1 + erf(z / Math.SQRT2));
const clamp1 = (x: number) => Math.max(-1, Math.min(1, x));
const ema = (xs: number[], p: number) => { const k = 2 / (p + 1); let e = xs[0]; for (const x of xs) e = x * k + e * (1 - k); return e; };
const quantile = (sorted: number[], q: number) => {
  if (!sorted.length) return 0;
  const i = (sorted.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
};

/** Data for the inline forecast chart Agent ready draws in the chat. */
export interface ForecastChart {
  coin: string; horizon: string; tf: string; stepSec: number;
  candles: [number, number, number, number, number][]; // [time, o, h, l, c]
  now: number; nowTime: number;
  path: { t: number; p10: number; p25: number; p50: number; p75: number; p90: number }[];
  levels: { label: string; price: number; kind: "target" | "invalidation" | "magnetUp" | "magnetDown" }[];
  confidence: number; confLabel: string; pUp: number; score: number;
  /** Per-model scores (−1…+1) behind the call — used by the internal bot. */
  factors?: { name: string; s: number; why: string }[];
}
type ToolOut = string | { text: string; chart: ForecastChart };

export async function priceForecast(a: { coin: string; horizon?: string }): Promise<ToolOut> {
  const coin = sym(a.coin);
  const H = ({ "4h": 4, "12h": 12, "24h": 24, "3d": 72, "7d": 168, "30d": 720, "90d": 2160 } as Record<string, number>)[a.horizon ?? "24h"] ?? 24;
  const hLabel = a.horizon ?? "24h";
  const tf = H <= 24 ? "1h" : H <= 168 ? "4h" : "1d";
  const n = Math.max(1, Math.round(H / (tf === "1h" ? 1 : tf === "4h" ? 4 : 24)));
  const pvTf = H <= 12 ? "1h" : H <= 72 ? "4h" : "1d";
  const base = Deno.env.get("SUPABASE_URL"), anon = Deno.env.get("SUPABASE_ANON_KEY") ?? "";

  const [cs, pvCs, h1, book, pos, whales, macro] = await Promise.all([
    fetchKlines(coin, tf, 1000),
    fetchKlines(coin, pvTf, 300).catch(() => [] as CandleDataPoint[]),
    tf === "1h" ? Promise.resolve(null) : fetchKlines(coin, "1h", 1000).catch(() => null),
    H <= 24 ? getJson(`${BN}/depth?symbol=${coin}USDT&limit=1000`).catch(() => null) : Promise.resolve(null),
    fetchPositioning(coin).catch(() => null),
    base ? getJson(`${base}/functions/v1/hl-whales`, 20000, { headers: { apikey: anon, Authorization: `Bearer ${anon}` } }).catch(() => null) : Promise.resolve(null),
    H >= 168 ? macroLiquidity().catch(() => "") : Promise.resolve(""),
  ]);
  if (cs.length < 60) return `price_forecast ${coin}: not enough history.`;
  const S = cs[cs.length - 1].close;
  const closes = cs.map((c) => c.close);
  const rets = closes.slice(1).map((c, i) => Math.log(c / closes[i]));

  // Volatility (EWMA) → horizon σ
  let v = rets.slice(0, 30).reduce((s, r) => s + r * r, 0) / 30;
  for (const r of rets) v = 0.94 * v + 0.06 * r * r;
  const sig1 = Math.sqrt(v), sigH = sig1 * Math.sqrt(n);
  // Historical simulation: every real past n-candle log move
  const hist: number[] = [];
  for (let i = 0; i + n < closes.length; i++) hist.push(Math.log(closes[i + n] / closes[i]));
  hist.sort((x, y) => x - y);
  const histMean = hist.reduce((s, x) => s + x, 0) / Math.max(1, hist.length);

  // ── Factors ─────────────────────────────────────────────────────────
  type F = { name: string; w: number; s: number; why: string };
  const fs: F[] = [];
  const pv = pvCs.length >= 60 ? computeProVision(pvCs as PvCandle[]) : null;
  if (pv) {
    const s = pv.verdict.bias === "bull" ? pv.verdict.agree / pv.verdict.total : pv.verdict.bias === "bear" ? -pv.verdict.agree / pv.verdict.total : 0;
    fs.push({ name: "ProVision", w: 0.3, s, why: `${pv.verdict.bias} on ${pvTf} (${pv.verdict.agree}/${pv.verdict.total} checks), ${pv.regime.kind} regime` });
  }
  const e20 = ema(closes.slice(-120), 20), e50 = ema(closes.slice(-200), 50);
  const trendZ = clamp1(((e20 - e50) / e50) / (sig1 * Math.sqrt(20) || 1));
  fs.push({ name: "Trend", w: 0.2, s: trendZ, why: `EMA20 ${e20 > e50 ? "above" : "below"} EMA50 on ${tf}` });
  const roc = Math.log(S / closes[Math.max(0, closes.length - 1 - n)]);
  fs.push({ name: "Momentum", w: 0.1, s: clamp1(roc / (sigH || 1)), why: `${pct(roc * 100)} over the last ${hLabel}` });
  const rsiV = (() => {
    let g = 0, l = 0;
    for (let i = closes.length - 14; i < closes.length; i++) { const d = closes[i] - closes[i - 1]; if (d > 0) g += d; else l -= d; }
    return l === 0 ? 100 : 100 - 100 / (1 + g / l);
  })();
  const rsiS = rsiV > 70 ? -(rsiV - 70) / 30 : rsiV < 30 ? (30 - rsiV) / 30 : 0;
  fs.push({ name: "RSI", w: 0.1, s: rsiS, why: `RSI ${rsiV.toFixed(0)} on ${tf}${rsiS < 0 ? " (stretched — pullback risk)" : rsiS > 0 ? " (oversold — bounce odds)" : ""}` });
  if (book) {
    const mid = (+book.bids[0][0] + +book.asks[0][0]) / 2;
    const side = (xs: string[][]) => xs.filter((x) => Math.abs(+x[0] - mid) / mid <= 0.01).reduce((s, x) => s + +x[0] * +x[1], 0);
    const b = side(book.bids), k = side(book.asks);
    if (b + k > 0) fs.push({ name: "Order book", w: 0.1, s: clamp1(((b - k) / (b + k)) * 2), why: `bids ${usd(b)} vs asks ${usd(k)} within 1%` });
  }
  if (pos?.fundingRate != null) {
    const f = pos.fundingRate;
    fs.push({ name: "Funding", w: 0.05, s: clamp1(-f / 0.0005), why: `${(f * 100).toFixed(4)}%/8h — ${f > 0.0003 ? "crowded longs (contrarian bearish)" : f < -0.0001 ? "shorts paying (squeeze fuel)" : "neutral"}` });
  }
  const wp: any[] = Array.isArray(whales?.positions) ? whales.positions.filter((p: any) => String(p.coin).toUpperCase() === coin) : [];
  if (wp.length) {
    const L = wp.filter((p) => p.side === "long").reduce((s, p) => s + p.sizeUsd, 0), Sh = wp.filter((p) => p.side === "short").reduce((s, p) => s + p.sizeUsd, 0);
    if (L + Sh > 0) fs.push({ name: "Whales", w: 0.1, s: (L - Sh) / (L + Sh), why: `Hyperliquid top accounts ${usd(L)} long vs ${usd(Sh)} short` });
  }
  const pools = analysePools(h1 ?? (tf === "1h" ? cs : []));
  if (pools) {
    const reach = 3 * sigH;
    const pull = (zs: typeof pools.above) => zs.reduce((s, z) => { const d = Math.abs(Math.log(z.center / S)); return d <= reach ? s + z.amount / Math.max(d, sig1) : s; }, 0);
    const up = pull(pools.above), dn = pull(pools.below);
    if (up + dn > 0) fs.push({ name: "Liquidity magnets", w: 0.15, s: (up - dn) / (up + dn), why: `${up >= dn ? "bigger/closer pools above (upside pull)" : "bigger/closer pools below (downside pull)"}` });
  }
  if (macro) {
    const m = /regime (EXPANDING|CONTRACTING|NEUTRAL)/.exec(macro)?.[1];
    if (m) fs.push({ name: "Macro liquidity", w: 0.1, s: m === "EXPANDING" ? 0.5 : m === "CONTRACTING" ? -0.5 : 0, why: `Fed net liquidity ${m.toLowerCase()}` });
  }
  const wSum = fs.reduce((s, f) => s + f.w, 0) || 1;
  const score = fs.reduce((s, f) => s + f.w * f.s, 0) / wSum;
  const agreeing = fs.filter((f) => Math.sign(f.s) === Math.sign(score) && Math.abs(f.s) > 0.05).length;
  // Confidence 0–100: signal strength (45%) + how many models agree (35%) +
  // how much of the model set actually loaded (20%; max weight ≈ 1.2).
  const agreeFrac = fs.length ? agreeing / fs.length : 0;
  const coverage = Math.min(1, wSum / 1.2);
  // Capped at 90%: markets are never certain.
  const strength = Math.min(1, Math.abs(score));
  const confPct = Math.min(90, Math.round(100 * (0.45 * strength + 0.35 * agreeFrac + 0.2 * coverage)));
  const confidence = confPct >= 70 ? "HIGH" : confPct >= 45 ? "MEDIUM" : "LOW";

  // ── Distribution ─────────────────────────────────────────────────────
  const mu = score * 0.5 * sigH;
  const qs = [0.1, 0.25, 0.5, 0.75, 0.9], zs = [-1.2816, -0.6745, 0, 0.6745, 1.2816];
  const priceAt = (i: number) => {
    const ln = mu + zs[i] * sigH;
    const em = hist.length > 50 ? quantile(hist, qs[i]) - histMean + mu : ln;
    return S * Math.exp((ln + em) / 2);
  };
  const pUp = Phi(mu / (sigH || 1));
  const touch = (L: number) => Math.min(0.99, 2 * (1 - Phi(Math.abs(Math.log(L / S)) / (sigH || 1))));
  const near = (side: "above" | "below") => {
    const zs2 = pools ? (side === "above" ? pools.above : pools.below) : [];
    const z = [...zs2].sort((x, y) => Math.abs(x.center - S) - Math.abs(y.center - S))[0];
    return z ? `${px(z.center)} (${pct(((z.center - S) / S) * 100)}): ~${Math.round(touch(z.center) * 100)}% chance to reach within ${hLabel}` : "none in range";
  };
  // ── Chart data: recent candles + projected path with widening bands ──
  // Bands grow with √time toward the horizon's blended quantiles, so the
  // drawn fan ends exactly at the P10…P90 stated in the text.
  const stepSec = (tf === "1h" ? 1 : tf === "4h" ? 4 : 24) * 3600;
  const lnEnd = [0, 1, 2, 3, 4].map((i) => Math.log(priceAt(i) / S));
  const steps = Math.min(n, 30);
  const nowTime = cs[cs.length - 1].time;
  const path = Array.from({ length: steps + 1 }, (_, j) => {
    const f = j / steps, sq = Math.sqrt(f);
    const at = (i: number) => S * Math.exp(lnEnd[2] * f + (lnEnd[i] - lnEnd[2]) * sq);
    return { t: nowTime + Math.round(f * n) * stepSec, p10: at(0), p25: at(1), p50: at(2), p75: at(3), p90: at(4) };
  });
  const levels: ForecastChart["levels"] = [{ label: "Target", price: priceAt(2), kind: "target" }];
  const sig = pv?.signals[pv.signals.length - 1];
  const wantSide = score >= 0 ? "buy" : "sell";
  if (sig && sig.side === wantSide && Math.abs(Math.log(sig.invalidation / S)) < 2.5 * sigH) {
    levels.push({ label: "Invalidation", price: sig.invalidation, kind: "invalidation" });
  } else {
    levels.push({ label: "Invalidation", price: score >= 0 ? priceAt(0) : priceAt(4), kind: "invalidation" });
  }
  if (pools) {
    const nearest = (zs: typeof pools.above) => [...zs].sort((x, y) => Math.abs(x.center - S) - Math.abs(y.center - S))[0];
    const up = nearest(pools.above), dn = nearest(pools.below);
    // Only magnets inside the forecast's reach (≈ the 80% band) — a far one
    // would squash the chart and isn't in play for this horizon anyway.
    const inReach = (p: number) => p >= priceAt(0) * 0.97 && p <= priceAt(4) * 1.03;
    if (up && inReach(up.center)) levels.push({ label: "Magnet", price: up.center, kind: "magnetUp" });
    if (dn && inReach(dn.center)) levels.push({ label: "Magnet", price: dn.center, kind: "magnetDown" });
  }
  const chart: ForecastChart = {
    coin, horizon: hLabel, tf, stepSec,
    candles: cs.slice(-60).map((c) => [c.time, c.open, c.high, c.low, c.close]),
    now: S, nowTime, path, levels,
    confidence: confPct, confLabel: confidence, pUp: Math.round(pUp * 100), score: Math.round(score * 100) / 100,
    factors: fs.map((f) => ({ name: f.name, s: Math.round(f.s * 100) / 100, why: f.why })),
  };

  const text = `price_forecast ${coin}, horizon ${hLabel} (coinhintz quant model — probabilistic, not a promise) — now ${px(S)}.
CONFIDENCE ${confPct}% (${confidence}) — signal strength ${Math.round(strength * 100)}%, ${agreeing}/${fs.length} models agree on direction, ${Math.round(coverage * 100)}% of models loaded.
Direction score ${score >= 0 ? "+" : ""}${score.toFixed(2)} (−1 bearish … +1 bullish). P(higher in ${hLabel}) ≈ ${Math.round(pUp * 100)}%.
Expected move ±${(sigH * 100).toFixed(1)}% (1σ; EWMA vol ${(sig1 * 100).toFixed(2)}% per ${tf} candle). Median ${px(priceAt(2))}.
Range: P10 ${px(priceAt(0))} · P25 ${px(priceAt(1))} · P75 ${px(priceAt(3))} · P90 ${px(priceAt(4))} (80% band; blends lognormal + historical simulation of ${hist.length} real ${hLabel} moves).
Nearest liquidation magnet above: ${near("above")}. Below: ${near("below")}.
Factors: ${fs.map((f) => `${f.name} ${f.s >= 0 ? "+" : ""}${f.s.toFixed(2)} (w${f.w}) — ${f.why}`).join("; ")}.
Chart levels: ${levels.map((l) => `${l.label} ${px(l.price)}`).join(", ")}. (A forecast chart of this is shown to the user automatically, inline under your reply.)`;
  return { text, chart };
}

const RUNNERS: Record<string, (a: any) => Promise<ToolOut>> = {
  price_forecast: priceForecast,
  price_history: priceHistory,
  liquidation_pools: liquidationPools,
  order_book: orderBook,
  provision_signal: provisionSignal,
  whale_positions: whalePositions,
  funding_open_interest: fundingOI,
  flow_driver: flowDriverTool,
  macro_liquidity: macroLiquidity,
  latest_news: latestNews,
};

/** Run the model's tool calls in parallel (max 5), each time-boxed. Texts
 *  go to the model; any forecast chart rides along for the client. */
export async function runAgentTools(calls: { name: string; arguments: string }[]): Promise<{ texts: string[]; charts: ForecastChart[] }> {
  const outs = await Promise.all(calls.slice(0, 5).map(async (c): Promise<ToolOut> => {
    const fn = RUNNERS[c.name];
    if (!fn) return `${c.name}: unknown tool.`;
    let args: unknown = {};
    try { args = JSON.parse(c.arguments || "{}"); } catch { /* empty */ }
    try {
      return await Promise.race([
        fn(args),
        new Promise<string>((_, rej) => setTimeout(() => rej(new Error("timed out")), 22000)),
      ]);
    } catch (e) {
      return `${c.name}: unavailable right now (${e instanceof Error ? e.message : String(e)}).`;
    }
  }));
  return {
    texts: outs.map((o) => (typeof o === "string" ? o : o.text)),
    charts: outs.flatMap((o) => (typeof o === "string" ? [] : [o.chart])),
  };
}
