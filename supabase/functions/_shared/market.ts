// Shared by trading-agent-reply (proposing trades) and agent-watch-scan
// (re-checking standing watch conditions + TP/SL/liquidation) — both need
// the exact same live indicator snapshot for a coin, and having them drift
// out of sync would mean a watch could trigger on a reading the agent
// itself would never have proposed against.
import { fetchKlines } from "./klines.ts";
import { calcRSI, calcMACD, calcBB, calcATR, calcVolRatio, calcSMA, CandleDataPoint } from "./indicators.ts";

export type MarketInterval = "1h" | "4h" | "1d";

export interface MarketContext {
  coin: string;
  interval: MarketInterval;
  price: number;
  rsi: number | null;
  macdHist: number | null;
  bbPct: number | null;
  atr: number | null;
  volRatio: number | null;
  htfTrend: "up" | "down" | "range" | null;
  riskPct: number | null;
  // Last ~30 closes, oldest first — free to include (candles are already
  // fetched below regardless), just a trimmed slice for a client to draw a
  // sparkline from. agent-watch-scan, the other consumer of this function,
  // simply ignores the extra field — same cost as before for it.
  recentCloses: number[];
  // Plain price facts for "how low did it go today / what's the 24h high /
  // how much is it down" questions — the agent had no day high/low at all
  // and deflected simple questions. Optional: agent-watch-scan ignores it.
  stats?: PriceStats | null;
}

export interface PriceStats {
  /** Today's UTC session (since 00:00 UTC). */
  today: { open: number; high: number; low: number; highAt: number; lowAt: number; changePct: number } | null;
  /** Rolling last 24 hours (from 1h candles). */
  last24h: { high: number; low: number; highAt: number; lowAt: number; changePct: number; volumeUsd: number } | null;
  /** Previous UTC day. */
  yesterday: { high: number; low: number; close: number } | null;
  range7d: { high: number; low: number } | null;
  range30d: { high: number; low: number } | null;
}

/** Day/24h/7d/30d highs & lows from 1h + 1d candles. Times are unix seconds. */
function buildStats(h1: CandleDataPoint[], d1: CandleDataPoint[], price: number): PriceStats {
  const extremes = (cs: CandleDataPoint[]) => {
    let hi = -Infinity, lo = Infinity, hiAt = 0, loAt = 0;
    for (const c of cs) {
      if (c.high > hi) { hi = c.high; hiAt = c.time; }
      if (c.low < lo) { lo = c.low; loAt = c.time; }
    }
    return { hi, lo, hiAt, loAt };
  };
  const last24 = h1.slice(-24);
  let last24h: PriceStats["last24h"] = null;
  if (last24.length) {
    const e = extremes(last24);
    const vol = last24.reduce((s, c) => s + (c.volume ?? 0) * c.close, 0);
    last24h = { high: e.hi, low: e.lo, highAt: e.hiAt, lowAt: e.loAt, changePct: ((price - last24[0].open) / last24[0].open) * 100, volumeUsd: vol };
  }
  // Today's UTC session: the daily candle's open/high/low, with the times of
  // the high and low taken from today's hourly candles.
  let today: PriceStats["today"] = null;
  const td = d1[d1.length - 1];
  if (td) {
    const todays = h1.filter((c) => c.time >= td.time);
    const e = todays.length ? extremes(todays) : { hi: td.high, lo: td.low, hiAt: td.time, loAt: td.time };
    today = { open: td.open, high: td.high, low: td.low, highAt: e.hiAt, lowAt: e.loAt, changePct: ((price - td.open) / td.open) * 100 };
  }
  const yd = d1[d1.length - 2];
  const range = (n: number) => {
    const cs = d1.slice(-n);
    if (!cs.length) return null;
    const e = extremes(cs);
    return { high: e.hi, low: e.lo };
  };
  return {
    today, last24h,
    yesterday: yd ? { high: yd.high, low: yd.low, close: yd.close } : null,
    range7d: range(7), range30d: range(30),
  };
}

// The timeframe one step up from each supported interval — used for the
// higher-timeframe trend read, same "never read one timeframe in
// isolation" reasoning regardless of which interval is the primary one.
const HTF_FOR: Record<MarketInterval, string> = { "1h": "4h", "4h": "1d", "1d": "1w" };

// Default ("4h") is deliberate, not arbitrary — it matches the number this
// app's own header widget shows elsewhere (coinglass.ts's getAllBTCData,
// also built off 4h candles). Reasoning off a different timeframe than what
// the user can see on screen caused real, repeated confusion (a user
// quoting the header's RSI, which never matched what a watch here was
// actually checking) before this was aligned. A standing watch can still
// choose "1h" or "1d" explicitly (see agent_watches.interval) when the user
// wants faster or slower alerts than the header's own default.
export async function getMarketContext(coin: string, interval: MarketInterval = "4h", withStats = false): Promise<MarketContext | null> {
  try {
    const none = Promise.resolve([] as CandleDataPoint[]);
    const [candles, htfCandles, h1, d1]: [CandleDataPoint[], CandleDataPoint[], CandleDataPoint[], CandleDataPoint[]] = await Promise.all([
      fetchKlines(coin, interval, 100),
      fetchKlines(coin, HTF_FOR[interval], 60),
      // Price facts (today / 24h / 7d / 30d) for the chat agent only (the
      // watch scanner doesn't need them) — failures just drop the stats.
      withStats ? fetchKlines(coin, "1h", 48).catch(() => [] as CandleDataPoint[]) : none,
      withStats ? fetchKlines(coin, "1d", 31).catch(() => [] as CandleDataPoint[]) : none,
    ]);
    if (candles.length < 20) return null;
    const price = candles[candles.length - 1].close;
    const macd = calcMACD(candles);
    const bb = calcBB(candles);
    const atr = calcATR(candles);

    let htfTrend: MarketContext["htfTrend"] = null;
    if (htfCandles.length >= 50) {
      const sma20 = calcSMA(htfCandles, 20);
      const sma50 = calcSMA(htfCandles, 50);
      if (sma20 != null && sma50 != null) {
        const spread = (sma20 - sma50) / sma50;
        htfTrend = spread > 0.01 ? "up" : spread < -0.01 ? "down" : "range";
      }
    }

    return {
      coin,
      interval,
      price,
      rsi: calcRSI(candles),
      macdHist: macd.hist,
      bbPct: bb?.pct ?? null,
      atr,
      volRatio: calcVolRatio(candles),
      htfTrend,
      riskPct: atr != null && price > 0 ? (atr / price) * 100 : null,
      recentCloses: candles.slice(-30).map((c) => c.close),
      stats: h1.length || d1.length ? buildStats(h1, d1, price) : null,
    };
  } catch {
    return null;
  }
}
