// Shared candle-pattern geometry — the size/trend checks the textbook
// patterns need. Without them "red, small, green" anywhere in a sideways
// range was being called a Morning Star.

export interface OHLC { open: number; high: number; low: number; close: number }

export const body = (c: OHLC) => Math.abs(c.close - c.open);
export const range = (c: OHLC) => Math.max(c.high - c.low, 1e-9);
export const mid = (c: OHLC) => (c.open + c.close) / 2;
export const isBull = (c: OHLC) => c.close > c.open;
export const isBear = (c: OHLC) => c.close < c.open;
const bodyTop = (c: OHLC) => Math.max(c.open, c.close);
const bodyBot = (c: OHLC) => Math.min(c.open, c.close);

export interface PatternCtx {
  /** Average body of the candles before the pattern (or of the pattern itself if no history). */
  avgBody: number;
  /** Trend into candle `n` from the end (1 = last): "up" | "down" | "flat", or null when there's too little history to tell. */
  trendInto: (n: number) => "up" | "down" | "flat" | null;
}

/** Context from the ~10 candles before the last `size` candles. */
export function patternCtx(candles: OHLC[], size = 3): PatternCtx {
  const prior = candles.slice(Math.max(0, candles.length - size - 10), candles.length - size);
  const sample = prior.length >= 3 ? prior : candles.slice(-size);
  const avgBody = Math.max(sample.reduce((s, c) => s + body(c), 0) / Math.max(sample.length, 1), 1e-9);
  const trendInto = (n: number) => {
    // Window ending at the candle `n` from the end, starting 10 candles before it.
    const end = candles.length - n;
    const start = Math.max(0, end - 10);
    if (end - start < 4) return null;
    const move = candles[end].close - candles[start].close;
    // A real trend moved at least ~2 average bodies; less than that is chop.
    if (move <= -2 * avgBody) return "down";
    if (move >= 2 * avgBody) return "up";
    return "flat";
  };
  return { avgBody, trendInto };
}

/**
 * Morning / Evening Star on the last three candles:
 *  1. a long candle in the trend direction (body ≥ average, mostly body),
 *     coming after a real trend (when there's history to judge it);
 *  2. a small-bodied star (≤ 40% of the first body) that sits at or beyond
 *     the first candle's close;
 *  3. a strong opposite candle (body ≥ 60% of average) closing past the
 *     midpoint of the first candle's body.
 */
export function starPattern(candles: OHLC[]): "morning" | "evening" | null {
  if (candles.length < 3) return null;
  const [c2, c1, c0] = candles.slice(-3);
  const { avgBody, trendInto } = patternCtx(candles, 3);
  const b2 = body(c2), b1 = body(c1), b0 = body(c0);
  const long2 = b2 >= avgBody && b2 / range(c2) >= 0.5;
  const star = b1 <= 0.4 * b2;
  const strong0 = b0 >= 0.6 * avgBody && b0 / range(c0) >= 0.5;
  if (!long2 || !star || !strong0) return null;
  const tol = 0.15 * b2;
  const trend = trendInto(3); // trend into the first candle

  if (isBear(c2) && isBull(c0) && bodyTop(c1) <= c2.close + tol && c0.close > mid(c2) && trend !== "up" && trend !== "flat")
    return "morning";
  if (isBull(c2) && isBear(c0) && bodyBot(c1) >= c2.close - tol && c0.close < mid(c2) && trend !== "down" && trend !== "flat")
    return "evening";
  return null;
}

/** Engulfing on the last two candles — real prior body, after a move the other way. */
export function engulfing(candles: OHLC[]): "bullish" | "bearish" | null {
  if (candles.length < 2) return null;
  const [c1, c0] = candles.slice(-2);
  const { avgBody, trendInto } = patternCtx(candles, 2);
  const b1 = body(c1), b0 = body(c0);
  // Engulfing a doji isn't engulfing anything.
  if (b1 < 0.3 * avgBody || b0 <= b1 || b0 < 0.8 * avgBody) return null;
  const trend = trendInto(2);
  if (isBear(c1) && isBull(c0) && c0.open <= c1.close && c0.close > c1.open && trend !== "up" && trend !== "flat")
    return "bullish";
  if (isBull(c1) && isBear(c0) && c0.open >= c1.close && c0.close < c1.open && trend !== "down" && trend !== "flat")
    return "bearish";
  return null;
}

/** Three White Soldiers / Black Crows — three real bodies, each opening inside the prior body. */
export function threeSoldiers(candles: OHLC[]): "bullish" | "bearish" | null {
  if (candles.length < 3) return null;
  const [c2, c1, c0] = candles.slice(-3);
  const { avgBody } = patternCtx(candles, 3);
  const solid = (c: OHLC) => body(c) >= 0.7 * avgBody && body(c) / range(c) >= 0.5;
  if (!solid(c2) || !solid(c1) || !solid(c0)) return null;
  const inside = (c: OHLC, p: OHLC) => c.open >= bodyBot(p) && c.open <= bodyTop(p);
  if (isBull(c2) && isBull(c1) && isBull(c0) && c1.close > c2.close && c0.close > c1.close && inside(c1, c2) && inside(c0, c1))
    return "bullish";
  if (isBear(c2) && isBear(c1) && isBear(c0) && c1.close < c2.close && c0.close < c1.close && inside(c1, c2) && inside(c0, c1))
    return "bearish";
  return null;
}
