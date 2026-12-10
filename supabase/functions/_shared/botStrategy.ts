// Internal trading bot — the rule set (spot, long-only). Shared by the admin
// preview (bot-signals) and, later, the runner, so what the admin page shows
// is exactly what the bot would do.
import { priceForecast, ForecastChart } from "./agentTools.ts";

export interface BotCoin { symbol: string; enabled: boolean; allocationUsd: number; maxPositionUsd: number }
export interface BotStrategy {
  horizon: string; minConfidence: number; minProvisionAgree: number;
  takeProfit: "target"; stopLoss: "invalidation"; intervalMinutes: number;
}
export interface BotSignal {
  symbol: string;
  price: number | null;
  score: number | null;
  confidence: number | null;
  confLabel: string | null;
  pUp: number | null;
  target: number | null;
  invalidation: number | null;
  factors: ForecastChart["factors"];
  suggestion: "buy" | "exit" | "hold" | "error";
  sizeUsd: number;
  reason: string;
}

/** ProVision's factor score is ±agree/total (7 checks) → agreeing checks. */
const provisionAgree = (f: ForecastChart["factors"]) => {
  const pv = f?.find((x) => x.name === "ProVision");
  return pv ? Math.round(pv.s * 7) : 0; // signed: +5 = 5/7 bullish
};

export async function evaluateCoin(c: BotCoin, st: BotStrategy): Promise<BotSignal> {
  try {
    const out = await priceForecast({ coin: c.symbol, horizon: st.horizon });
    if (typeof out === "string") throw new Error(out);
    const ch = out.chart;
    const target = ch.levels.find((l) => l.kind === "target")?.price ?? null;
    const inval = ch.levels.find((l) => l.kind === "invalidation")?.price ?? null;
    const pvAgree = provisionAgree(ch.factors);
    const base = {
      symbol: c.symbol, price: ch.now, score: ch.score, confidence: ch.confidence, confLabel: ch.confLabel,
      pUp: ch.pUp, target, invalidation: inval, factors: ch.factors,
    };
    if (ch.score > 0 && ch.confidence >= st.minConfidence && pvAgree >= st.minProvisionAgree) {
      return { ...base, suggestion: "buy", sizeUsd: c.allocationUsd,
        reason: `Bullish ${ch.score.toFixed(2)}, confidence ${ch.confidence}% ≥ ${st.minConfidence}%, ProVision ${pvAgree}/7 ≥ ${st.minProvisionAgree}. TP ${target?.toFixed(2)}, SL ${inval?.toFixed(2)}.` };
    }
    if (ch.score < 0 && ch.confidence >= st.minConfidence) {
      return { ...base, suggestion: "exit", sizeUsd: 0,
        reason: `Bearish ${ch.score.toFixed(2)} at ${ch.confidence}% confidence — exit/avoid longs (spot can't short).` };
    }
    const why: string[] = [];
    if (ch.score <= 0) why.push(`direction ${ch.score.toFixed(2)} not bullish`);
    if (ch.confidence < st.minConfidence) why.push(`confidence ${ch.confidence}% < ${st.minConfidence}%`);
    if (pvAgree < st.minProvisionAgree) why.push(`ProVision ${pvAgree}/7 < ${st.minProvisionAgree}`);
    return { ...base, suggestion: "hold", sizeUsd: 0, reason: `No trade: ${why.join(", ")}.` };
  } catch (e) {
    return {
      symbol: c.symbol, price: null, score: null, confidence: null, confLabel: null, pUp: null, target: null, invalidation: null,
      factors: [], suggestion: "error", sizeUsd: 0, reason: e instanceof Error ? e.message : String(e),
    };
  }
}
