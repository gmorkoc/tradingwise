import { Capacitor } from "@capacitor/core";

// Is a move spot-led or perps-led?
// Over one window (15m / 1h / 4h, in 5-minute bars) it compares (OKX, plus
// Binance + Coinbase taker flow — see "Binance + Coinbase" below):
//   • spot vs perps taker flow — net aggressive buying (CVD) and how
//     one-sided each market was (imbalance = CVD ÷ volume)
//   • open-interest change — new leverage opening vs positions closing
//   • perp premium over the spot index + funding
// and turns that into a verdict: spot-led, perps-led, mixed, a short/long
// squeeze (price moving while OI collapses) or quiet (no real move).
// OKX's public stats API has every series for both markets and is already
// reachable from the app (web via the /okx-api rewrite, native direct).
// Mirror of supabase/functions/_shared/flowDriver.ts (the agent's tool) —
// keep the two in step.

export type DriverVerdict = "spot" | "perps" | "mixed" | "squeeze_short" | "squeeze_long" | "build_short" | "build_long" | "build" | "quiet";
export type DriverWindow = 15 | 60 | 240;
export interface DriverSide { buy: number; sell: number; cvd: number; vol: number; imb: number }
export interface DriverReason { key: string; vars?: Record<string, string> }
export interface FlowDriver {
  coin: string;
  windowMin: DriverWindow;
  price: number;
  priceChgPct: number;
  spot: DriverSide;
  perp: DriverSide;
  oiUsd: number;
  oiChgPct: number;
  funding: number | null;      // per 8h, e.g. 0.0001
  premiumPct: number | null;   // perp mark vs spot index, %
  verdict: DriverVerdict;
  spotShare: number;           // 0…1 — how much of the push came from spot
  confidence: number;          // 0…100
  reasons: DriverReason[];
  series: { t: number; spotCvd: number; perpCvd: number; price: number }[];
  /** Only during a squeeze: how much of the leverage built before the move
   *  is already flushed. pct 0…1; leftUsd = OI still above the pre-build
   *  baseline; ls = OKX long/short account ratio (null if unavailable). */
  squeeze: { pct: number; leftUsd: number; builtUsd: number; hours: number; ls: number | null } | null;
  /** Exchanges whose taker flow is in spot / perp for this window. */
  sources: { spot: string[]; perp: string[] };
  at: number;
}

const BASE = Capacitor.isNativePlatform() ? "https://www.okx.com" : "/okx-api";
const BAR_MIN = 5;

// OKX's stats endpoints allow ~5 calls / 2s per IP: calls go out one at a
// time, ≥ 450ms apart, and a 429 is retried once after a pause.
let queue: Promise<unknown> = Promise.resolve();
let lastCall = 0;
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
function okx<T>(path: string): Promise<T> {
  const run = async (): Promise<T> => {
    for (let attempt = 0; ; attempt++) {
      const gap = 450 - (Date.now() - lastCall);
      if (gap > 0) await wait(gap);
      lastCall = Date.now();
      const r = await fetch(`${BASE}${path}`);
      if (r.status === 429 && attempt === 0) { await wait(1500); continue; }
      if (!r.ok) throw new Error(`OKX ${r.status}`);
      const j = await r.json();
      if (j?.code !== "0") throw new Error(`OKX ${j?.msg || j?.code}`);
      return j.data as T;
    }
  };
  const p = queue.then(run, run);
  queue = p.catch(() => {});
  return p;
}

// ── Binance + Coinbase taker flow ───────────────────────────────────────
// OKX alone is a thin sample for smaller coins, so spot flow also adds
// Binance spot and Coinbase spot, and perp flow adds Binance USDⓈ-M
// futures when reachable (fapi refuses some regions, e.g. the US). All are
// bucketed into the same 5-minute bars (open time, ms) in USD.
type Flow = Map<number, { buy: number; sell: number }>;
const NATIVE = Capacitor.isNativePlatform();
const BN_SPOT = NATIVE ? "https://data-api.binance.vision" : "/bn-api";
const BN_PERP = NATIVE ? "https://fapi.binance.com" : "/bnf-api";
const CB = "https://api.exchange.coinbase.com"; // open CORS

/** Binance kline rows: [openTime, o, h, l, c, vol, closeTime, quoteVol, n, takerBuyBase, takerBuyQuote, …]. */
async function binanceFlow(base: string, path: string, sym: string): Promise<Flow | null> {
  try {
    const r = await fetch(`${base}${path}?symbol=${sym}&interval=5m&limit=49`);
    if (!r.ok) return null;
    const rows = await r.json();
    if (!Array.isArray(rows) || !rows.length) return null;
    const m: Flow = new Map();
    for (const k of rows) { const q = +k[7], b = +k[10]; if (q > 0) m.set(+k[0], { buy: b, sell: q - b }); }
    return m.size ? m : null;
  } catch { return null; }
}

// Coinbase has no taker split in its candles, so it is built from the trade
// tape: each trade's `side` is the MAKER's side, so "sell" = a taker buy.
// Kept per coin and topped up with only the new trades on each refresh;
// the first load reads back up to 4h (capped, so busy books cover less —
// `from` says how far back it reaches).
interface CbTape { flow: Flow; newestId: number; from: number }
const cbTapes = new Map<string, CbTape>();
const CB_SPAN = 245 * 60_000, CB_FIRST_PAGES = 30, CB_TOPUP_PAGES = 12;
async function coinbaseFlow(coin: string): Promise<CbTape | null> {
  const product = `${coin}-USD`;
  const old = cbTapes.get(coin);
  const tape: CbTape = old ?? { flow: new Map(), newestId: 0, from: Date.now() };
  const stopAt = Date.now() - CB_SPAN;
  let after: string | null = null, topNewest = 0, reachedKnown = false;
  try {
    for (let page = 0; page < (old ? CB_TOPUP_PAGES : CB_FIRST_PAGES); page++) {
      if (page) await wait(120); // public limit ~10 req/s
      const r: Response = await fetch(`${CB}/products/${product}/trades?limit=1000${after ? `&after=${after}` : ""}`);
      if (!r.ok) { if (!old && page === 0) return null; break; }
      const rows = (await r.json()) as { trade_id: number; side: string; size: string; price: string; time: string }[];
      if (!Array.isArray(rows) || !rows.length) break;
      let oldestT = Infinity;
      for (const tr of rows) {
        if (tr.trade_id <= tape.newestId) { reachedKnown = true; break; }
        topNewest = Math.max(topNewest, tr.trade_id);
        const t = Date.parse(tr.time); oldestT = Math.min(oldestT, t);
        const usd = +tr.size * +tr.price, b = Math.floor(t / 300_000) * 300_000;
        const cell = tape.flow.get(b) ?? { buy: 0, sell: 0 };
        if (tr.side === "sell") cell.buy += usd; else cell.sell += usd;
        tape.flow.set(b, cell);
      }
      if (!old) tape.from = Math.min(tape.from, oldestT);
      if (reachedKnown || oldestT < stopAt) break;
      after = r.headers.get("cb-after");
      if (!after) break;
    }
  } catch { if (!old) return null; }
  if (old && !reachedKnown && topNewest) {
    // Gap too big to top up: what's there is no longer continuous.
    cbTapes.delete(coin);
    return null;
  }
  if (topNewest) tape.newestId = Math.max(tape.newestId, topNewest);
  for (const k of tape.flow.keys()) if (k < stopAt - 300_000) tape.flow.delete(k);
  tape.from = Math.max(tape.from, stopAt);
  if (!tape.flow.size) return null;
  cbTapes.set(coin, tape);
  return tape;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const fmtUsd = (n: number) => {
  const a = Math.abs(n), s = n < 0 ? "-" : "+";
  return a >= 1e9 ? `${s}$${(a / 1e9).toFixed(2)}B` : a >= 1e6 ? `${s}$${(a / 1e6).toFixed(1)}M` : a >= 1e3 ? `${s}$${(a / 1e3).toFixed(0)}K` : `${s}$${a.toFixed(0)}`;
};
const fmtPct = (n: number, d = 2) => `${n >= 0 ? "+" : ""}${n.toFixed(d)}%`;

/** Pure classifier — shared verbatim with the server copy. */
export function classifyDriver(x: { priceChgPct: number; spot: DriverSide; perp: DriverSide; oiChgPct: number; premiumPct: number | null; funding: number | null }) {
  const { priceChgPct: p, spot, perp, oiChgPct: o, premiumPct } = x;
  const reasons: DriverReason[] = [];
  const d = Math.sign(p);
  // Leverage building while price goes nowhere: a lot of new positions
  // opening (OI ≥ +1%) but price within ±0.35%. Nothing is "leading" a
  // move yet — this is fuel being stacked. Perp taker flow says which side
  // is loading: aggressive perp selling into flat price = new shorts
  // (absorbed by someone), aggressive buying = new longs.
  if (Math.abs(p) < 0.35 && o >= 1) {
    const side = perp.imb < -0.04 ? "short" : perp.imb > 0.04 ? "long" : "both";
    reasons.push({ key: side === "short" ? "buildShort" : side === "long" ? "buildLong" : "buildBoth", vars: { o: fmtPct(o), p: fmtPct(p), cvd: fmtUsd(perp.cvd) } });
    reasons.push({ key: spot.imb > 0.05 ? "buildSpotBuy" : spot.imb < -0.05 ? "buildSpotSell" : "buildSpotFlat", vars: { cvd: fmtUsd(spot.cvd) } });
    const verdict = (side === "short" ? "build_short" : side === "long" ? "build_long" : "build") as DriverVerdict;
    return { verdict, spotShare: 0.5, confidence: Math.round(clamp(o / 3, 0.4, 1) * 100), reasons };
  }
  if (Math.abs(p) < 0.12) {
    reasons.push({ key: "quiet", vars: { p: fmtPct(p) } });
    return { verdict: "quiet" as DriverVerdict, spotShare: 0.5, confidence: 0, reasons };
  }
  // Squeeze: price runs while open interest drains — positions being
  // forced shut, not new money arriving.
  if (o <= -0.6 && d * perp.imb > 0) {
    reasons.push({ key: d > 0 ? "squeezeShort" : "squeezeLong", vars: { o: fmtPct(o) } });
    return { verdict: (d > 0 ? "squeeze_short" : "squeeze_long") as DriverVerdict, spotShare: 0.3, confidence: Math.round(clamp(-o / 2, 0.4, 1) * 100), reasons };
  }
  const spotAlign = d * spot.imb, perpAlign = d * perp.imb;
  let spotPts = Math.max(0, spotAlign) * 1.6;
  let perpPts = Math.max(0, perpAlign) * 1.0;
  if (o > 0.15) perpPts += clamp(o / 1.0, 0, 1.2);          // leverage opening with the move
  else if (o < -0.15 && spotAlign > 0.05) spotPts += 0.4;    // leverage shrinking while spot pushes
  if (premiumPct != null && d * premiumPct > 0.04) perpPts += clamp((d * premiumPct) / 0.12, 0, 0.6);
  const total = spotPts + perpPts;
  const share = total > 0 ? spotPts / total : 0.5;
  // Too little evidence either way (both flows near-balanced, OI flat) →
  // mixed, and confidence scales with how much evidence there is.
  const verdict: DriverVerdict = total < 0.3 ? "mixed" : share >= 0.6 ? "spot" : share <= 0.4 ? "perps" : "mixed";
  const confidence = Math.round(Math.abs(share - 0.5) * 200 * clamp(total / 0.9, 0, 1));

  reasons.push({ key: spotAlign > 0.05 ? "spotWith" : spotAlign < -0.05 ? "spotAgainst" : "spotFlat", vars: { cvd: fmtUsd(spot.cvd), imb: `${Math.round(Math.abs(spot.imb) * 100)}%` } });
  reasons.push({ key: perpAlign > 0.05 ? "perpWith" : perpAlign < -0.05 ? "perpAgainst" : "perpFlat", vars: { cvd: fmtUsd(perp.cvd), imb: `${Math.round(Math.abs(perp.imb) * 100)}%` } });
  reasons.push({ key: o > 0.15 ? "oiUp" : o < -0.15 ? "oiDown" : "oiFlat", vars: { o: fmtPct(o) } });
  if (premiumPct != null) reasons.push({ key: d * premiumPct > 0.04 ? "premiumStretched" : "premiumCalm", vars: { pr: fmtPct(premiumPct, 3) } });
  return { verdict, spotShare: share, confidence, reasons };
}

// Raw series per coin (one fetch serves every window), kept 25s; a fetch
// already in flight is shared.
interface Raw { spotTk: string[][]; perpTk: string[][]; oiRows: string[][]; candles: string[][]; fund: { fundingRate: string }[]; mark: { markPx: string }[]; index: { idxPx: string }[]; lsRows: string[][]; bnSpot: Flow | null; bnPerp: Flow | null; cb: CbTape | null; at: number }
const rawCache = new Map<string, Promise<Raw>>();
function getRaw(coin: string): Promise<Raw> {
  const hit = rawCache.get(coin);
  if (hit) return hit;
  // Rubik rows are newest first: taker [ts, sellVol, buyVol]; OI [ts, oiUsd, volUsd];
  // candles [ts, o, h, l, c, …].
  const p = (async (): Promise<Raw> => {
    // Other venues run alongside OKX's (rate-limited, serial) queue.
    const others = Promise.all([
      binanceFlow(BN_SPOT, "/api/v3/klines", `${coin}USDT`),
      binanceFlow(BN_PERP, "/fapi/v1/klines", `${coin}USDT`),
      coinbaseFlow(coin),
    ]);
    const spotTk = await okx<string[][]>(`/api/v5/rubik/stat/taker-volume?ccy=${coin}&instType=SPOT&period=5m`);
    const perpTk = await okx<string[][]>(`/api/v5/rubik/stat/taker-volume?ccy=${coin}&instType=CONTRACTS&period=5m`);
    const oiRows = await okx<string[][]>(`/api/v5/rubik/stat/contracts/open-interest-volume?ccy=${coin}&period=5m`);
    const candles = await okx<string[][]>(`/api/v5/market/candles?instId=${coin}-USDT&bar=5m&limit=49`);
    const fund = await okx<{ fundingRate: string }[]>(`/api/v5/public/funding-rate?instId=${coin}-USDT-SWAP`).catch(() => []);
    const mark = await okx<{ markPx: string }[]>(`/api/v5/public/mark-price?instType=SWAP&instId=${coin}-USDT-SWAP`).catch(() => []);
    const index = await okx<{ idxPx: string }[]>(`/api/v5/market/index-tickers?instId=${coin}-USDT`).catch(() => []);
    const lsRows = await okx<string[][]>(`/api/v5/rubik/stat/contracts/long-short-account-ratio?ccy=${coin}&period=5m`).catch(() => []);
    if (!candles.length || !spotTk.length || !perpTk.length) throw new Error("no data");
    const [bnSpot, bnPerp, cb] = await others;
    return { spotTk, perpTk, oiRows, candles, fund, mark, index, lsRows, bnSpot, bnPerp, cb, at: Date.now() };
  })();
  rawCache.set(coin, p);
  p.then(() => setTimeout(() => { if (rawCache.get(coin) === p) rawCache.delete(coin); }, 25_000),
    () => { if (rawCache.get(coin) === p) rawCache.delete(coin); });
  return p;
}

export async function getFlowDriver(coinIn: string, windowMin: DriverWindow = 60): Promise<FlowDriver> {
  const coin = coinIn.toUpperCase().replace(/USDT$/, "");
  const n = windowMin / BAR_MIN;
  const { spotTk, perpTk, oiRows, candles: allCandles, fund, mark, index, lsRows, bnSpot, bnPerp, cb } = await getRaw(coin);
  const candles = allCandles.slice(0, n + 1);

  const closeAt = new Map<number, number>();
  for (const c of candles) closeAt.set(+c[0], +c[4]);
  const price = +candles[0][4];
  const first = +candles[Math.min(candles.length - 1, n)][4];
  const priceChgPct = first > 0 ? ((price - first) / first) * 100 : 0;

  const spotRows = spotTk.slice(0, n).reverse(), perpRows = perpTk.slice(0, n).reverse();
  const perpByT = new Map(perpRows.map(r => [+r[0], r]));
  const side = (): DriverSide => ({ buy: 0, sell: 0, cvd: 0, vol: 0, imb: 0 });
  const spot = side(), perp = side();
  const series: FlowDriver["series"] = [];
  let sc = 0, pc = 0;
  const used = { bnSpot: false, bnPerp: false, cb: false };
  // Coinbase's bucket holding its oldest trade is only partly read: skip it.
  const cbFrom = cb ? Math.ceil(cb.from / 300_000) * 300_000 : Infinity;
  for (const r of spotRows) {
    const t = +r[0], px = closeAt.get(t) ?? price;
    let sSell = +r[1] * px, sBuy = +r[2] * px; // OKX spot volumes are in coin units
    const bs = bnSpot?.get(t);
    if (bs) { sBuy += bs.buy; sSell += bs.sell; used.bnSpot = true; }
    const cs = t >= cbFrom ? cb?.flow.get(t) : undefined;
    if (cs) { sBuy += cs.buy; sSell += cs.sell; used.cb = true; }
    spot.buy += sBuy; spot.sell += sSell; sc += sBuy - sSell;
    const pr = perpByT.get(t);
    if (pr) {
      let pS = +pr[1], pB = +pr[2]; // OKX contracts: USD
      const bp = bnPerp?.get(t);
      if (bp) { pB += bp.buy; pS += bp.sell; used.bnPerp = true; }
      perp.buy += pB; perp.sell += pS; pc += pB - pS;
    }
    series.push({ t, spotCvd: sc, perpCvd: pc, price: px });
  }
  const sources = {
    spot: ["OKX", ...(used.bnSpot ? ["Binance"] : []), ...(used.cb ? ["Coinbase"] : [])],
    perp: ["OKX", ...(used.bnPerp ? ["Binance"] : [])],
  };
  for (const s of [spot, perp]) { s.cvd = s.buy - s.sell; s.vol = s.buy + s.sell; s.imb = s.vol > 0 ? s.cvd / s.vol : 0; }

  const oiNow = +(oiRows[0]?.[1] ?? NaN), oiThen = +(oiRows[Math.min(oiRows.length - 1, n)]?.[1] ?? NaN);
  const oiChgPct = oiThen > 0 ? ((oiNow - oiThen) / oiThen) * 100 : 0;
  const funding = fund[0] ? +fund[0].fundingRate : null;
  const mk = mark[0] ? +mark[0].markPx : NaN, ix = index[0] ? +index[0].idxPx : NaN;
  const premiumPct = mk > 0 && ix > 0 ? ((mk - ix) / ix) * 100 : null;

  const c = classifyDriver({ priceChgPct, spot, perp, oiChgPct, premiumPct, funding });

  // Squeeze fuel: over the last 24h, find the OI peak (where the squeeze
  // started draining it) and the lowest OI before that peak (before the
  // leverage was built). Flushed share = drained ÷ built; what's left is
  // the OI still above that baseline. An estimate: OI counts both sides.
  let squeeze: FlowDriver["squeeze"] = null;
  if (c.verdict === "squeeze_short" || c.verdict === "squeeze_long") {
    const oi = oiRows.slice(0, 288).map(r => +r[1]).filter(v => v > 0); // newest first
    if (oi.length > n + 12) {
      let peakI = 0;
      for (let i = 0; i < oi.length; i++) if (oi[i] > oi[peakI]) peakI = i;
      let base = oi[peakI], baseI = peakI;
      for (let i = peakI; i < oi.length; i++) if (oi[i] < base) { base = oi[i]; baseI = i; }
      const built = oi[peakI] - base, drained = oi[peakI] - oi[0];
      if (built > oi[0] * 0.005 && drained > 0) {
        const ls = lsRows[0] ? +lsRows[0][1] : NaN;
        squeeze = {
          pct: clamp(drained / built, 0, 1),
          leftUsd: Math.max(0, oi[0] - base),
          builtUsd: built,
          hours: Math.max(1, Math.round((baseI * BAR_MIN) / 60)),
          ls: ls > 0 ? ls : null,
        };
      }
    }
  }
  return { coin, windowMin, price, priceChgPct, spot, perp, oiUsd: oiNow, oiChgPct, funding, premiumPct, ...c, series, squeeze, sources, at: Date.now() };
}
