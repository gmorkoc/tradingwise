// Server copy of the Liquidation Pools engine (src/utils/liquidationClusters.ts
// buildPools/poolZones) so Agent ready can read the same pools, magnets and
// sweeps the Liquidation Pools page shows. Pure TS, no imports beyond types.
import { CandleDataPoint } from "./indicators.ts";

const LEVS = [10, 25, 50, 100] as const;
const LEV_W: Record<number, number> = { 10: 0.35, 25: 0.55, 50: 1.0, 100: 0.8 };

export interface PoolZone { lo: number; hi: number; center: number; amount: number }
export interface PoolSweep { time: number; side: "long" | "short"; price: number; amount: number }
export interface PoolsSummary {
  above: PoolZone[]; // biggest open pools above price (shorts liquidate there)
  below: PoolZone[]; // biggest open pools below price (longs liquidate there)
  sweeps: PoolSweep[]; // biggest recent sweeps, newest first
  totalOpen: number; // raw units; × k → USD
}

export function analysePools(candles: CandleDataPoint[], rows = 260, pad = 0.12): PoolsSummary | null {
  if (candles.length < 30) return null;
  let minP = Infinity, maxP = -Infinity;
  for (const c of candles) { if (c.low < minP) minP = c.low; if (c.high > maxP) maxP = c.high; }
  const pMin = minP * (1 - pad), pMax = maxP * (1 + pad), step = (pMax - pMin) / rows;
  const toRow = (p: number) => Math.floor((p - pMin) / step);
  const clamp = (r: number) => Math.max(0, Math.min(rows - 1, r));
  const vols = candles.map((c) => c.volume ?? 0).filter((v) => v > 0).sort((a, b) => a - b);
  const medVol = vols.length ? vols[Math.floor(vols.length / 2)] : 0;
  const acc = LEVS.map(() => new Float64Array(rows));
  const sweeps: PoolSweep[] = [];

  for (const c of candles) {
    const mid = (c.open + c.close) / 2;
    const vol = medVol > 0 && c.volume ? Math.min(c.volume / medVol, 6) : 1;
    const lo = clamp(toRow(c.low)), hi = clamp(toRow(c.high)), openRow = toRow(c.open);
    let lA = 0, lP = 0, sA = 0, sP = 0;
    LEVS.forEach((lev, li) => {
      const a = acc[li];
      for (let r = lo; r <= hi; r++) {
        const v = a[r];
        if (v > 0) { const px = pMin + (r + 0.5) * step; if (r < openRow) { lA += v; lP += v * px; } else { sA += v; sP += v * px; } }
        a[r] = 0;
      }
      const w = LEV_W[lev] * vol, d = 0.95 / lev;
      for (const [entry, k] of [[c.close, 0.6], [mid, 0.4]] as const) {
        const rl = toRow(entry * (1 - d)), rs = toRow(entry * (1 + d));
        if (rl >= 0 && rl < rows && (rl < lo || rl > hi)) a[rl] += w * k;
        if (rs >= 0 && rs < rows && (rs < lo || rs > hi)) a[rs] += w * k;
      }
    });
    if (lA > 0) sweeps.push({ time: c.time, side: "long", price: lP / lA, amount: lA });
    if (sA > 0) sweeps.push({ time: c.time, side: "short", price: sP / sA, amount: sA });
  }

  const total = new Float64Array(rows);
  for (const a of acc) for (let r = 0; r < rows; r++) total[r] += a[r];
  let totalOpen = 0;
  for (let r = 0; r < rows; r++) totalOpen += total[r];

  // Zones: neighbouring rows ≥ 12% of the 98th-percentile row join up.
  const vals = Array.from(total).filter((v) => v > 0).sort((a, b) => a - b);
  const ref = vals.length ? vals[Math.min(vals.length - 1, Math.floor(vals.length * 0.98))] : 0;
  const zones: PoolZone[] = [];
  let cur: { r0: number; r1: number; amt: number; w: number } | null = null;
  for (let r = 0; r <= rows; r++) {
    const v = r < rows ? total[r] : 0;
    if (ref > 0 && v >= ref * 0.12) {
      if (!cur) cur = { r0: r, r1: r, amt: 0, w: 0 };
      cur.r1 = r; cur.amt += v; cur.w += v * (pMin + (r + 0.5) * step);
    } else if (cur) {
      zones.push({ lo: pMin + cur.r0 * step, hi: pMin + (cur.r1 + 1) * step, center: cur.w / cur.amt, amount: cur.amt });
      cur = null;
    }
  }
  const price = candles[candles.length - 1].close;
  const top = (xs: PoolZone[]) => [...xs].sort((a, b) => b.amount - a.amount).slice(0, 3).sort((a, b) => b.center - a.center);
  const amts = sweeps.map((s) => s.amount).sort((a, b) => a - b);
  const cut = amts.length ? amts[Math.floor(amts.length * 0.88)] : Infinity;
  return {
    above: top(zones.filter((z) => z.lo > price)),
    below: top(zones.filter((z) => z.hi < price)),
    sweeps: sweeps.filter((s) => s.amount >= cut).sort((a, b) => b.time - a.time).slice(0, 5),
    totalOpen,
  };
}
