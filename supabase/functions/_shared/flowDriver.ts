// Is a move spot-led or perps-led? Server copy (Agent ready's
// `flow_driver` tool) of src/services/flowDriver.ts — same OKX data and
// the same classifier; keep the two in step. Only BASE differs (direct
// OKX here), plus describeDriver() for the model's fact sheet.

export type DriverVerdict = "spot" | "perps" | "mixed" | "squeeze_short" | "squeeze_long" | "quiet";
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
  funding: number | null;
  premiumPct: number | null;
  verdict: DriverVerdict;
  spotShare: number;
  confidence: number;
  reasons: DriverReason[];
  series: { t: number; spotCvd: number; perpCvd: number; price: number }[];
  at: number;
}

const BASE = "https://www.okx.com";
const BAR_MIN = 5;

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

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const fmtUsd = (n: number) => {
  const a = Math.abs(n), s = n < 0 ? "-" : "+";
  return a >= 1e9 ? `${s}$${(a / 1e9).toFixed(2)}B` : a >= 1e6 ? `${s}$${(a / 1e6).toFixed(1)}M` : a >= 1e3 ? `${s}$${(a / 1e3).toFixed(0)}K` : `${s}$${a.toFixed(0)}`;
};
const fmtPct = (n: number, d = 2) => `${n >= 0 ? "+" : ""}${n.toFixed(d)}%`;

export function classifyDriver(x: { priceChgPct: number; spot: DriverSide; perp: DriverSide; oiChgPct: number; premiumPct: number | null; funding: number | null }) {
  const { priceChgPct: p, spot, perp, oiChgPct: o, premiumPct } = x;
  const reasons: DriverReason[] = [];
  const d = Math.sign(p);
  if (Math.abs(p) < 0.12) {
    reasons.push({ key: "quiet", vars: { p: fmtPct(p) } });
    return { verdict: "quiet" as DriverVerdict, spotShare: 0.5, confidence: 0, reasons };
  }
  if (o <= -0.6 && d * perp.imb > 0) {
    reasons.push({ key: d > 0 ? "squeezeShort" : "squeezeLong", vars: { o: fmtPct(o) } });
    return { verdict: (d > 0 ? "squeeze_short" : "squeeze_long") as DriverVerdict, spotShare: 0.3, confidence: Math.round(clamp(-o / 2, 0.4, 1) * 100), reasons };
  }
  const spotAlign = d * spot.imb, perpAlign = d * perp.imb;
  let spotPts = Math.max(0, spotAlign) * 1.6;
  let perpPts = Math.max(0, perpAlign) * 1.0;
  if (o > 0.15) perpPts += clamp(o / 1.0, 0, 1.2);
  else if (o < -0.15 && spotAlign > 0.05) spotPts += 0.4;
  if (premiumPct != null && d * premiumPct > 0.04) perpPts += clamp((d * premiumPct) / 0.12, 0, 0.6);
  const total = spotPts + perpPts;
  const share = total > 0 ? spotPts / total : 0.5;
  const verdict: DriverVerdict = total < 0.3 ? "mixed" : share >= 0.6 ? "spot" : share <= 0.4 ? "perps" : "mixed";
  const confidence = Math.round(Math.abs(share - 0.5) * 200 * clamp(total / 0.9, 0, 1));

  reasons.push({ key: spotAlign > 0.05 ? "spotWith" : spotAlign < -0.05 ? "spotAgainst" : "spotFlat", vars: { cvd: fmtUsd(spot.cvd), imb: `${Math.round(Math.abs(spot.imb) * 100)}%` } });
  reasons.push({ key: perpAlign > 0.05 ? "perpWith" : perpAlign < -0.05 ? "perpAgainst" : "perpFlat", vars: { cvd: fmtUsd(perp.cvd), imb: `${Math.round(Math.abs(perp.imb) * 100)}%` } });
  reasons.push({ key: o > 0.15 ? "oiUp" : o < -0.15 ? "oiDown" : "oiFlat", vars: { o: fmtPct(o) } });
  if (premiumPct != null) reasons.push({ key: d * premiumPct > 0.04 ? "premiumStretched" : "premiumCalm", vars: { pr: fmtPct(premiumPct, 3) } });
  return { verdict, spotShare: share, confidence, reasons };
}

interface Raw { spotTk: string[][]; perpTk: string[][]; oiRows: string[][]; candles: string[][]; fund: { fundingRate: string }[]; mark: { markPx: string }[]; index: { idxPx: string }[]; at: number }
const rawCache = new Map<string, Promise<Raw>>();
function getRaw(coin: string): Promise<Raw> {
  const hit = rawCache.get(coin);
  if (hit) return hit;
  const p = (async (): Promise<Raw> => {
    const spotTk = await okx<string[][]>(`/api/v5/rubik/stat/taker-volume?ccy=${coin}&instType=SPOT&period=5m`);
    const perpTk = await okx<string[][]>(`/api/v5/rubik/stat/taker-volume?ccy=${coin}&instType=CONTRACTS&period=5m`);
    const oiRows = await okx<string[][]>(`/api/v5/rubik/stat/contracts/open-interest-volume?ccy=${coin}&period=5m`);
    const candles = await okx<string[][]>(`/api/v5/market/candles?instId=${coin}-USDT&bar=5m&limit=49`);
    const fund = await okx<{ fundingRate: string }[]>(`/api/v5/public/funding-rate?instId=${coin}-USDT-SWAP`).catch(() => []);
    const mark = await okx<{ markPx: string }[]>(`/api/v5/public/mark-price?instType=SWAP&instId=${coin}-USDT-SWAP`).catch(() => []);
    const index = await okx<{ idxPx: string }[]>(`/api/v5/market/index-tickers?instId=${coin}-USDT`).catch(() => []);
    if (!candles.length || !spotTk.length || !perpTk.length) throw new Error("no data");
    return { spotTk, perpTk, oiRows, candles, fund, mark, index, at: Date.now() };
  })();
  rawCache.set(coin, p);
  p.then(() => setTimeout(() => { if (rawCache.get(coin) === p) rawCache.delete(coin); }, 45_000),
    () => { if (rawCache.get(coin) === p) rawCache.delete(coin); });
  return p;
}

export async function getFlowDriver(coinIn: string, windowMin: DriverWindow = 60): Promise<FlowDriver> {
  const coin = coinIn.toUpperCase().replace(/USDT$/, "");
  const n = windowMin / BAR_MIN;
  const { spotTk, perpTk, oiRows, candles: allCandles, fund, mark, index } = await getRaw(coin);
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
  for (const r of spotRows) {
    const t = +r[0], px = closeAt.get(t) ?? price;
    const sSell = +r[1] * px, sBuy = +r[2] * px;
    spot.buy += sBuy; spot.sell += sSell; sc += sBuy - sSell;
    const pr = perpByT.get(t);
    if (pr) { const pS = +pr[1], pB = +pr[2]; perp.buy += pB; perp.sell += pS; pc += pB - pS; }
    series.push({ t, spotCvd: sc, perpCvd: pc, price: px });
  }
  for (const s of [spot, perp]) { s.cvd = s.buy - s.sell; s.vol = s.buy + s.sell; s.imb = s.vol > 0 ? s.cvd / s.vol : 0; }

  const oiNow = +(oiRows[0]?.[1] ?? NaN), oiThen = +(oiRows[Math.min(oiRows.length - 1, n)]?.[1] ?? NaN);
  const oiChgPct = oiThen > 0 ? ((oiNow - oiThen) / oiThen) * 100 : 0;
  const funding = fund[0] ? +fund[0].fundingRate : null;
  const mk = mark[0] ? +mark[0].markPx : NaN, ix = index[0] ? +index[0].idxPx : NaN;
  const premiumPct = mk > 0 && ix > 0 ? ((mk - ix) / ix) * 100 : null;

  const c = classifyDriver({ priceChgPct, spot, perp, oiChgPct, premiumPct, funding });
  return { coin, windowMin, price, priceChgPct, spot, perp, oiUsd: oiNow, oiChgPct, funding, premiumPct, ...c, series, at: Date.now() };
}

// ── Plain-English fact sheet for the model ────────────────────────────
const VERDICT_TEXT: Record<DriverVerdict, string> = {
  spot: "SPOT-LED — real buying/selling on spot is carrying the move (usually more durable)",
  perps: "PERPS-LED — leverage is carrying the move (prone to reversal / liquidation flushes)",
  mixed: "MIXED — spot and perps are both contributing",
  squeeze_short: "SHORT SQUEEZE — price rising while open interest drains (shorts being forced out)",
  squeeze_long: "LONG SQUEEZE / FLUSH — price falling while open interest drains (longs being liquidated)",
  quiet: "QUIET — no meaningful move in this window",
};
const REASON_TEXT: Record<string, (v: Record<string, string>) => string> = {
  quiet: (v) => `price barely moved (${v.p})`,
  squeezeShort: (v) => `open interest ${v.o} while price rose`,
  squeezeLong: (v) => `open interest ${v.o} while price fell`,
  spotWith: (v) => `spot net taker flow ${v.cvd} (${v.imb} one-sided) in the move's direction`,
  spotAgainst: (v) => `spot net taker flow ${v.cvd} (${v.imb}) AGAINST the move`,
  spotFlat: (v) => `spot taker flow balanced (${v.cvd})`,
  perpWith: (v) => `perps net taker flow ${v.cvd} (${v.imb} one-sided) in the move's direction`,
  perpAgainst: (v) => `perps net taker flow ${v.cvd} (${v.imb}) AGAINST the move`,
  perpFlat: (v) => `perps taker flow balanced (${v.cvd})`,
  oiUp: (v) => `open interest ${v.o} (new leverage opening)`,
  oiDown: (v) => `open interest ${v.o} (positions closing)`,
  oiFlat: (v) => `open interest flat (${v.o})`,
  premiumStretched: (v) => `perp premium over spot index stretched (${v.pr})`,
  premiumCalm: (v) => `perp premium calm (${v.pr})`,
};
export function describeDriver(d: FlowDriver): string {
  const w = d.windowMin === 15 ? "15m" : d.windowMin === 60 ? "1h" : "4h";
  const why = d.reasons.map(r => REASON_TEXT[r.key]?.(r.vars ?? {}) ?? r.key).join("; ");
  const f = d.funding != null ? `${(d.funding * 100).toFixed(4)}%/8h` : "n/a";
  return `flow_driver ${d.coin}, last ${w} (OKX spot vs perps) — price ${d.priceChgPct >= 0 ? "+" : ""}${d.priceChgPct.toFixed(2)}%.
Verdict: ${VERDICT_TEXT[d.verdict]}. Spot share of the push ${Math.round(d.spotShare * 100)}%, confidence ${d.confidence}%.
Why: ${why}.
Numbers: spot taker buys $${(d.spot.buy / 1e6).toFixed(2)}M / sells $${(d.spot.sell / 1e6).toFixed(2)}M; perps taker buys $${(d.perp.buy / 1e6).toFixed(2)}M / sells $${(d.perp.sell / 1e6).toFixed(2)}M; open interest ${(d.oiUsd / 1e9).toFixed(2)}B (${d.oiChgPct >= 0 ? "+" : ""}${d.oiChgPct.toFixed(2)}%); funding ${f}; perp premium ${d.premiumPct != null ? d.premiumPct.toFixed(3) + "%" : "n/a"}.
Caveat: OKX only (one venue's flow); short windows are noisy.`;
}
