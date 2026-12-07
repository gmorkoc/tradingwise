import React, { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Pt, Company, ChainState, CmeData, SpotState,
  getHashrate, getBtcDaily, getChainState, getGold, getCme, getSpotAndGap, getCompanies,
  subsidyAt, subsidyAtTime, supplyAt, valueAt,
  HALVING_INTERVAL, HALVING_DATES, MAX_SUPPLY,
} from "../services/btcModels";
import "../styles/BitcoinModels.css";

/* Bitcoin Models (Pro): miner production cost vs price, emission schedule,
 * BTC vs gold, public-company treasuries and CME futures basis + gaps.
 * The lead wires gating; the auth/upgrade callbacks are accepted for parity
 * with other Pro pages. */

interface Props {
  onOpenAuth?: (view?: "login" | "signup") => void;
  onOpenUpgrade?: () => void;
}

const GENESIS = 1231006505;
/** Above-ground gold stock, World Gold Council end-2024 estimate (tonnes). */
const GOLD_TONNES = 216_265;
const OZ_PER_TONNE = 32_150.7466;
const GOLD_OZ = GOLD_TONNES * OZ_PER_TONNE;
const C = {
  btc: "#f7931a",
  cost: "#22d3ee",
  gold: "#eab308",
  cme: "#818cf8",
  muted: "#94a3b8",
};

// ── Formatting ─────────────────────────────────────────────────────────────
const fmtUsd = (v: number): string => {
  if (!isFinite(v)) return "—";
  const a = Math.abs(v);
  if (a >= 1e12) return `$${(v / 1e12).toFixed(2)}T`;
  if (a >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `$${(v / 1e6).toFixed(2)}M`;
  if (a >= 1e4) return `$${(v / 1e3).toFixed(1)}K`;
  return `$${v.toLocaleString("en-US", { maximumFractionDigits: a < 10 ? 2 : 0 })}`;
};
const fmtPrice = (v: number): string => (isFinite(v) ? `$${Math.round(v).toLocaleString("en-US")}` : "—");
const fmtNum = (v: number, d = 0): string => (isFinite(v) ? v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }) : "—");
const fmtPct = (v: number, d = 2): string => (isFinite(v) ? `${v.toFixed(d)}%` : "—");
const fmtSigned = (v: number, d = 2): string => (isFinite(v) ? `${v >= 0 ? "+" : ""}${v.toFixed(d)}%` : "—");

// ── Async loader ───────────────────────────────────────────────────────────
function useLoad<T>(fn: () => Promise<T>): { data: T | null; error: boolean } {
  const [state, setState] = useState<{ data: T | null; error: boolean }>({ data: null, error: false });
  const fnRef = useRef(fn);
  useEffect(() => {
    let alive = true;
    fnRef.current()
      .then(d => { if (alive) setState({ data: d, error: false }); })
      .catch(() => { if (alive) setState({ data: null, error: true }); });
    return () => { alive = false; };
  }, []);
  return state;
}

// ── Chart ──────────────────────────────────────────────────────────────────
interface ChartSeries {
  key: string;
  label: string;
  color: string;
  data: Pt[];
  axis?: "l" | "r";
  dash?: boolean;
  step?: boolean;
  fmt?: (v: number) => string;
}
interface Zone { from: number; to: number; color: string }

interface ChartProps {
  series: ChartSeries[];
  ariaLabel: string;
  height?: number;
  logL?: boolean;
  zones?: Zone[];
  refLine?: number;
  marker?: { t: number; label: string };
  fmtL: (v: number) => string;
  fmtR?: (v: number) => string;
  fmtT?: (t: number) => string;
  fmtTip?: (t: number) => string;
  yMinL?: number;
  yMaxL?: number;
  yMinR?: number;
}

const PAD_T = 10;
const PAD_B = 22;

const LineChart: React.FC<ChartProps> = ({
  series, ariaLabel, height = 260, logL, zones, refLine, marker, fmtL, fmtR, fmtT, fmtTip, yMinL, yMaxL, yMinR,
}) => {
  const { i18n } = useTranslation();
  const wrapRef = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  const [hoverT, setHoverT] = useState<number | null>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(entries => setW(Math.floor(entries[0].contentRect.width)));
    ro.observe(el);
    setW(Math.floor(el.getBoundingClientRect().width));
    return () => ro.disconnect();
  }, []);

  const hasR = series.some(s => s.axis === "r");
  const padL = w < 420 ? 44 : 54;
  const padR = hasR ? padL : 10;
  const plotW = Math.max(1, w - padL - padR);
  const plotH = height - PAD_T - PAD_B;

  const geo = useMemo(() => {
    const all = series.flatMap(s => s.data);
    if (!all.length || w <= 0) return null;
    let tMin = Infinity, tMax = -Infinity;
    for (const p of all) { if (p.t < tMin) tMin = p.t; if (p.t > tMax) tMax = p.t; }
    if (tMax <= tMin) tMax = tMin + 1;
    const trL = (v: number) => (logL ? Math.log10(v) : v);
    const invL = (v: number) => (logL ? 10 ** v : v);
    const dom = (axis: "l" | "r", tr: (v: number) => number, minO?: number, maxO?: number) => {
      let lo = Infinity, hi = -Infinity;
      for (const s of series) {
        if ((s.axis ?? "l") !== axis) continue;
        for (const p of s.data) {
          if (!isFinite(p.v) || (axis === "l" && logL && p.v <= 0)) continue;
          const v = tr(p.v);
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
      }
      if (axis === "l" && refLine != null && isFinite(refLine)) { lo = Math.min(lo, tr(refLine)); hi = Math.max(hi, tr(refLine)); }
      if (!isFinite(lo)) { lo = 0; hi = 1; }
      if (hi === lo) { hi = lo + 1; }
      const pad = (hi - lo) * 0.06;
      lo -= pad; hi += pad;
      if (minO != null) lo = tr(minO);
      if (maxO != null) hi = tr(maxO);
      return { lo, hi };
    };
    const L = dom("l", trL, yMinL, yMaxL);
    const R = hasR ? dom("r", v => v, yMinR) : { lo: 0, hi: 1 };
    const x = (t: number) => padL + ((t - tMin) / (tMax - tMin)) * plotW;
    const yL = (v: number) => PAD_T + (1 - (trL(v) - L.lo) / (L.hi - L.lo)) * plotH;
    const yR = (v: number) => PAD_T + (1 - (v - R.lo) / (R.hi - R.lo)) * plotH;
    const paths = series.map(s => {
      const y = s.axis === "r" ? yR : yL;
      const pts = s.data.filter(p => isFinite(p.v) && (!(logL && (s.axis ?? "l") === "l") || p.v > 0));
      const step = Math.max(1, Math.floor(pts.length / (plotW * 1.5)));
      let d = "";
      pts.forEach((p, i) => {
        if (i % step !== 0 && i !== pts.length - 1) return;
        const X = x(p.t).toFixed(1), Y = y(p.v).toFixed(1);
        if (!d) d = `M${X},${Y}`;
        else d += s.step ? `H${X}V${Y}` : `L${X},${Y}`;
      });
      return d;
    });
    const ticksL = Array.from({ length: 5 }, (_, i) => {
      const tv = L.lo + ((L.hi - L.lo) * i) / 4;
      return { y: PAD_T + (1 - i / 4) * plotH, label: fmtL(invL(tv)) };
    });
    const ticksR = hasR && fmtR ? Array.from({ length: 5 }, (_, i) => {
      const tv = R.lo + ((R.hi - R.lo) * i) / 4;
      return { y: PAD_T + (1 - i / 4) * plotH, label: fmtR(tv) };
    }) : [];
    const nT = Math.max(2, Math.floor(plotW / 90));
    const ticksT = Array.from({ length: nT }, (_, i) => tMin + ((tMax - tMin) * (i + 0.5)) / nT);
    const zoneRects = (zones || []).map(z => {
      const clampV = (v: number) => {
        const tv = Math.max(L.lo, Math.min(L.hi, trL(Math.max(v, logL ? 1e-9 : -Infinity))));
        return PAD_T + (1 - (tv - L.lo) / (L.hi - L.lo)) * plotH;
      };
      const y1 = clampV(z.to), y2 = clampV(z.from);
      return { y: y1, h: Math.max(0, y2 - y1), color: z.color };
    });
    return { tMin, tMax, x, yL, yR, paths, ticksL, ticksR, ticksT, zoneRects };
  }, [series, w, logL, refLine, yMinL, yMaxL, yMinR, hasR, padL, plotW, plotH, fmtL, fmtR, zones]);

  const defT = (t: number) => new Date(t * 1000).toLocaleDateString(i18n.language, { month: "short", year: "2-digit", timeZone: "UTC" });
  const tipT = (t: number) => new Date(t * 1000).toLocaleDateString(i18n.language, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!geo) return;
    const r = e.currentTarget.getBoundingClientRect();
    const px = Math.max(padL, Math.min(padL + plotW, e.clientX - r.left));
    setHoverT(geo.tMin + ((px - padL) / plotW) * (geo.tMax - geo.tMin));
  };

  const hx = geo && hoverT != null ? geo.x(hoverT) : 0;

  return (
    <div className="bm-chart" ref={wrapRef} style={{ height }}>
      {geo && (
        <svg
          width={w}
          height={height}
          role="img"
          aria-label={ariaLabel}
          onPointerMove={onMove}
          onPointerDown={onMove}
          onPointerLeave={() => setHoverT(null)}
          onPointerCancel={() => setHoverT(null)}
        >
          {geo.zoneRects.map((z, i) => <rect key={i} x={padL} y={z.y} width={plotW} height={z.h} fill={z.color} />)}
          {geo.ticksL.map((tk, i) => (
            <g key={`l${i}`}>
              <line x1={padL} x2={padL + plotW} y1={tk.y} y2={tk.y} className="bm-gl" />
              <text x={padL - 6} y={tk.y + 3} textAnchor="end" className="bm-axis">{tk.label}</text>
            </g>
          ))}
          {geo.ticksR.map((tk, i) => (
            <text key={`r${i}`} x={padL + plotW + 6} y={tk.y + 3} textAnchor="start" className="bm-axis">{tk.label}</text>
          ))}
          {geo.ticksT.map((t, i) => (
            <text key={`t${i}`} x={geo.x(t)} y={height - 6} textAnchor="middle" className="bm-axis">{(fmtT || defT)(t)}</text>
          ))}
          {refLine != null && isFinite(refLine) && (
            <line x1={padL} x2={padL + plotW} y1={geo.yL(refLine)} y2={geo.yL(refLine)} className="bm-ref" />
          )}
          {marker && marker.t >= geo.tMin && marker.t <= geo.tMax && (
            <g>
              <line x1={geo.x(marker.t)} x2={geo.x(marker.t)} y1={PAD_T} y2={PAD_T + plotH} className="bm-ref" />
              <text x={geo.x(marker.t) + 4} y={PAD_T + 10} className="bm-axis bm-axis--strong">{marker.label}</text>
            </g>
          )}
          {series.map((s, i) => (
            <path key={s.key} d={geo.paths[i]} fill="none" stroke={s.color} strokeWidth={1.7}
              strokeDasharray={s.dash ? "4 3" : undefined} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
          ))}
          {hoverT != null && (
            <g>
              <line x1={hx} x2={hx} y1={PAD_T} y2={PAD_T + plotH} className="bm-cross" />
              {series.map(s => {
                const v = valueAt(s.data, hoverT);
                if (!isFinite(v) || (logL && (s.axis ?? "l") === "l" && v <= 0)) return null;
                const y = s.axis === "r" ? geo.yR(v) : geo.yL(v);
                return <circle key={s.key} cx={hx} cy={y} r={3.2} fill={s.color} />;
              })}
            </g>
          )}
        </svg>
      )}
      {geo && hoverT != null && (
        <div className="bm-tip" style={hx > w / 2 ? { right: w - hx + 10 } : { left: hx + 10 }}>
          <div className="bm-tip-date">{(fmtTip || tipT)(hoverT)}</div>
          {series.map(s => {
            const v = valueAt(s.data, hoverT);
            return (
              <div key={s.key} className="bm-tip-row">
                <i style={{ background: s.color }} />
                <span>{s.label}</span>
                <b>{isFinite(v) ? (s.fmt || (s.axis === "r" && fmtR ? fmtR : fmtL))(v) : "—"}</b>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

const Legend: React.FC<{ items: { label: string; color: string; dash?: boolean }[] }> = ({ items }) => (
  <div className="bm-legend">
    {items.map(it => (
      <span key={it.label}><i className={it.dash ? "bm-dash" : ""} style={{ background: it.dash ? undefined : it.color, borderColor: it.color }} />{it.label}</span>
    ))}
  </div>
);

const Stat: React.FC<{ label: string; value: React.ReactNode; sub?: React.ReactNode; tone?: "up" | "down" }> = ({ label, value, sub, tone }) => (
  <div className="bm-stat">
    <span>{label}</span>
    <b className={tone ? `bm-${tone}` : undefined}>{value}</b>
    {sub != null && <em>{sub}</em>}
  </div>
);

const Status: React.FC<{ error: boolean }> = ({ error }) => {
  const { t } = useTranslation();
  return <div className={`bm-status${error ? " bm-status--err" : ""}`}>{error ? t("btcModels.error") : t("btcModels.loading")}</div>;
};

// ── Supplier model helpers ─────────────────────────────────────────────────
function sma(data: Pt[], n: number): Pt[] {
  const out: Pt[] = [];
  let sum = 0;
  for (let i = 0; i < data.length; i++) {
    sum += data[i].v;
    if (i >= n) sum -= data[i - n].v;
    out.push({ t: data[i].t, v: sum / Math.min(i + 1, n) });
  }
  return out;
}

const ZONES = [
  { key: "below", from: 0, to: 1, color: "rgba(34,197,94,0.14)" },
  { key: "near", from: 1, to: 1.5, color: "rgba(34,211,238,0.10)" },
  { key: "fair", from: 1.5, to: 2.5, color: "rgba(234,179,8,0.08)" },
  { key: "hot", from: 2.5, to: 1000, color: "rgba(244,63,94,0.10)" },
] as const;
const zoneOf = (r: number) => ZONES.find(z => r >= z.from && r < z.to) ?? ZONES[3];

// ── Page ───────────────────────────────────────────────────────────────────
export const BitcoinModels: React.FC<Props> = () => {
  const { t, i18n } = useTranslation();
  const hash = useLoad(getHashrate);
  const btc = useLoad(getBtcDaily);
  const chain = useLoad<ChainState>(getChainState);
  const gold = useLoad(getGold);
  const cme = useLoad<CmeData>(getCme);
  const spot = useLoad<SpotState>(getSpotAndGap);
  const comp = useLoad(getCompanies);

  const [eff, setEff] = useState(22);
  const [power, setPower] = useState(0.06);
  const [withFees, setWithFees] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const btcPrice = spot.data?.price ?? btc.data?.[btc.data.length - 1]?.v ?? NaN;
  const feesPerBlock = chain.data?.feesPerBlock ?? 0;

  // ── 1. Supplier model ──────────────────────────────────────────────────
  const model = useMemo(() => {
    if (!hash.data?.length) return null;
    const hs = sma(hash.data, 7);
    const cost: Pt[] = hs.map(p => {
      const kwhDay = (p.v * eff * 24) / 1000;
      const btcDay = subsidyAtTime(p.t) * 144 + (withFees ? feesPerBlock * 144 : 0);
      return { t: p.t, v: (kwhDay * power) / btcDay };
    });
    const t0 = cost[0].t;
    const price = (btc.data || []).filter(p => p.t >= t0);
    const ratio: Pt[] = btc.data ? cost.map(c => ({ t: c.t, v: valueAt(btc.data!, c.t) / c.v })).filter(p => isFinite(p.v)) : [];
    const last = hs[hs.length - 1];
    const kwhDay = (last.v * eff * 24) / 1000;
    const btcDay = subsidyAtTime(last.t) * 144 + (withFees ? feesPerBlock * 144 : 0);
    const curCost = (kwhDay * power) / btcDay;
    const breakeven = isFinite(btcPrice) ? (btcPrice * btcDay) / kwhDay : NaN;
    const below = ratio.filter(r => r.v < 1).length;
    return { cost, price, ratio, curCost, hashNow: last.v, breakeven, belowPct: ratio.length ? (below / ratio.length) * 100 : NaN, powerGW: (last.v * eff) / 1e9 };
  }, [hash.data, btc.data, eff, power, withFees, feesPerBlock, btcPrice]);
  const curRatio = model ? btcPrice / model.curCost : NaN;

  // ── 2. Emission ────────────────────────────────────────────────────────
  const emission = useMemo(() => {
    if (!chain.data) return null;
    const { height, blockTime } = chain.data;
    const subsidy = subsidyAt(height);
    const supply = supplyAt(height);
    const blocksPerDay = 86400 / blockTime;
    const nextHalving = (Math.floor(height / HALVING_INTERVAL) + 1) * HALVING_INTERVAL;
    const remaining = nextHalving - height;
    const fetchedAt = Date.now();
    const etaMs = fetchedAt + remaining * blockTime * 1000;
    // Era boundary dates: genesis, real halvings, then estimated future ones.
    const eras = 9;
    const bounds: number[] = [GENESIS, ...HALVING_DATES];
    const nextEra = Math.floor(height / HALVING_INTERVAL) + 1;
    for (let e = bounds.length; e <= eras; e++) {
      bounds.push(e === nextEra ? etaMs / 1000 : bounds[e - 1] + HALVING_INTERVAL * 600);
    }
    const supplyPts: Pt[] = [];
    const subsidyPts: Pt[] = [];
    for (let e = 0; e < eras; e++) {
      const t0 = bounds[e], t1 = bounds[e + 1];
      for (let k = 0; k <= 8; k++) {
        const h = e * HALVING_INTERVAL + (HALVING_INTERVAL * k) / 8;
        supplyPts.push({ t: t0 + ((t1 - t0) * k) / 8, v: (supplyAt(h - 1) / MAX_SUPPLY) * 100 });
      }
      subsidyPts.push({ t: t0, v: 50 / 2 ** e });
    }
    subsidyPts.push({ t: bounds[eras], v: 50 / 2 ** eras });
    return {
      height, subsidy, supply, blockTime, blocksPerDay, nextHalving, remaining, etaMs,
      daily: subsidy * blocksPerDay,
      inflation: ((subsidy * blocksPerDay * 365) / supply) * 100,
      nextInflation: (((subsidy / 2) * blocksPerDay * 365) / supplyAt(nextHalving)) * 100,
      supplyPts, subsidyPts,
    };
  }, [chain.data]);
  const countdown = useMemo(() => {
    if (!emission) return null;
    const s = Math.max(0, Math.floor((emission.etaMs - now) / 1000));
    return { d: Math.floor(s / 86400), h: Math.floor((s % 86400) / 3600), m: Math.floor((s % 3600) / 60), s: s % 60 };
  }, [emission, now]);

  // ── 3. Gold ────────────────────────────────────────────────────────────
  const goldModel = useMemo(() => {
    if (!gold.data?.series.length || !btc.data?.length) return null;
    const g = gold.data.series;
    const ratio: Pt[] = btc.data.filter(p => p.t >= g[0].t).map(p => ({ t: p.t, v: p.v / valueAt(g, p.t + 86399) })).filter(p => isFinite(p.v));
    const goldPrice = gold.data.last;
    const supply = emission?.supply ?? NaN;
    const btcCap = btcPrice * supply;
    const goldCap = goldPrice * GOLD_OZ;
    return { ratio, goldPrice, btcOz: btcPrice / goldPrice, btcCap, goldCap, share: (btcCap / goldCap) * 100, parity: goldCap / supply };
  }, [gold.data, btc.data, btcPrice, emission?.supply]);

  // ── 5. CME ─────────────────────────────────────────────────────────────
  const cmeModel = useMemo(() => {
    if (!cme.data?.series.length) return null;
    const fut = cme.data.series;
    const spotDaily = btc.data ? btc.data.filter(p => p.t >= fut[0].t - 86400) : [];
    const basisPts: Pt[] = btc.data ? fut.map(p => ({ t: p.t, v: (p.v / valueAt(btc.data!, p.t) - 1) * 100 })).filter(p => isFinite(p.v)) : [];
    const basis = cme.data.last - btcPrice;
    const basisPct = (cme.data.last / btcPrice - 1) * 100;
    const days = cme.data.expiry ? (cme.data.expiry * 1000 - Date.now()) / 86_400_000 : NaN;
    const annualized = isFinite(days) && days > 0.5 ? basisPct * (365 / days) : NaN;
    return { fut, spotDaily, basisPts, basis, basisPct, days, annualized };
  }, [cme.data, btc.data, btcPrice]);

  const companies: Company[] = comp.data?.companies ?? [];
  const shown = showAll ? companies : companies.slice(0, 15);
  const fmtRatio = (v: number) => `${v.toFixed(2)}×`;
  const fmtShortUsd = (v: number) => fmtUsd(v);
  const fmtOz = (v: number) => `${v.toFixed(v < 10 ? 1 : 0)} oz`;
  const fmtPctAxis = (v: number) => `${v.toFixed(Math.abs(v) < 10 ? 1 : 0)}%`;
  const fmtBtcAxis = (v: number) => `${v.toFixed(v < 10 ? 2 : 0)}`;
  const yearFmt = (tt: number) => String(new Date(tt * 1000).getUTCFullYear());
  const dateFmt = (ms: number) => new Date(ms).toLocaleDateString(i18n.language, { day: "numeric", month: "short", year: "numeric" });

  const costSeries: ChartSeries[] = model ? [
    { key: "price", label: t("btcModels.supplier.price"), color: C.btc, data: model.price, fmt: fmtPrice },
    { key: "cost", label: t("btcModels.supplier.cost"), color: C.cost, data: model.cost, dash: true, fmt: fmtPrice },
  ] : [];
  const ratioSeries: ChartSeries[] = model ? [
    { key: "ratio", label: t("btcModels.supplier.ratio"), color: C.btc, data: model.ratio, fmt: fmtRatio },
  ] : [];
  const zone = isFinite(curRatio) ? zoneOf(curRatio) : null;

  return (
    <div className="bm">
      {/* ── Header ─────────────────────────────────────────────────────── */}
      <header className="bm-head">
        <div className="bm-id">
          <h2 className="bm-title">{t("btcModels.title")}</h2>
          <span className="bm-pill">{t("btcModels.subtitle")}</span>
        </div>
        <div className="bm-ticker" aria-live="polite">
          <div className="bm-tk"><span>{t("btcModels.ticker.price")}</span><b>{fmtPrice(btcPrice)}</b></div>
          <div className="bm-tk"><span>{t("btcModels.ticker.cost")}</span><b>{model ? fmtPrice(model.curCost) : "—"}</b></div>
          <div className="bm-tk"><span>{t("btcModels.ticker.ratio")}</span>
            <b className={isFinite(curRatio) ? (curRatio < 1 ? "bm-up" : curRatio > 2.5 ? "bm-down" : undefined) : undefined}>{isFinite(curRatio) ? fmtRatio(curRatio) : "—"}</b>
          </div>
          <div className="bm-tk"><span>{t("btcModels.ticker.inflation")}</span><b>{emission ? fmtPct(emission.inflation) : "—"}</b></div>
          <div className="bm-tk"><span>{t("btcModels.ticker.halving")}</span>
            <b>{countdown ? t("btcModels.emission.countdownShort", { d: countdown.d, h: countdown.h }) : "—"}</b>
          </div>
        </div>
      </header>

      {/* ── 1. Supplier model ─────────────────────────────────────────── */}
      <section className="bm-card">
        <div className="bm-card-head">
          <h3 className="bm-h">{t("btcModels.supplier.title")}</h3>
          {zone && <span className={`bm-badge bm-badge--${zone.key}`}>{t(`btcModels.zones.${zone.key}`)}</span>}
        </div>
        <p className="bm-sub">{t("btcModels.supplier.desc")}</p>

        <div className="bm-controls">
          <label className="bm-slider">
            <span>{t("btcModels.supplier.efficiency")}<b>{t("btcModels.supplier.jth", { v: eff.toFixed(1) })}</b></span>
            <input type="range" min={10} max={40} step={0.5} value={eff} onChange={e => setEff(+e.target.value)} aria-label={t("btcModels.supplier.efficiency")} />
          </label>
          <label className="bm-slider">
            <span>{t("btcModels.supplier.power")}<b>{t("btcModels.supplier.kwh", { v: power.toFixed(3) })}</b></span>
            <input type="range" min={0.02} max={0.12} step={0.005} value={power} onChange={e => setPower(+e.target.value)} aria-label={t("btcModels.supplier.power")} />
          </label>
          <button type="button" className={`bm-toggle${withFees ? " on" : ""}`} aria-pressed={withFees} onClick={() => setWithFees(v => !v)}>
            <i aria-hidden="true" />
            <span>{t("btcModels.supplier.fees")}<em>{t("btcModels.supplier.feesSub", { v: (feesPerBlock * 144).toFixed(2) })}</em></span>
          </button>
          <button type="button" className="bm-link" onClick={() => { setEff(22); setPower(0.06); setWithFees(false); }}>{t("btcModels.supplier.reset")}</button>
        </div>

        {model ? (
          <>
            <div className="bm-stats">
              <Stat label={t("btcModels.supplier.costNow")} value={fmtPrice(model.curCost)} />
              <Stat label={t("btcModels.supplier.ratioNow")} value={isFinite(curRatio) ? fmtRatio(curRatio) : "—"} tone={curRatio < 1 ? "up" : curRatio > 2.5 ? "down" : undefined} />
              <Stat label={t("btcModels.supplier.hashrate")} value={t("btcModels.supplier.ehs", { v: fmtNum(model.hashNow / 1e6, 0) })} sub={t("btcModels.supplier.gw", { v: model.powerGW.toFixed(1) })} />
              <Stat label={t("btcModels.supplier.breakeven")} value={isFinite(model.breakeven) ? t("btcModels.supplier.kwh", { v: model.breakeven.toFixed(3) }) : "—"} />
              <Stat label={t("btcModels.supplier.belowDays")} value={fmtPct(model.belowPct, 0)} />
            </div>
            <Legend items={[{ label: t("btcModels.supplier.price"), color: C.btc }, { label: t("btcModels.supplier.cost"), color: C.cost, dash: true }]} />
            <LineChart series={costSeries} logL ariaLabel={t("btcModels.supplier.title")} fmtL={fmtShortUsd} />
            <div className="bm-subhead">{t("btcModels.supplier.ratioTitle")}</div>
            <LineChart series={ratioSeries} height={180} logL refLine={1} ariaLabel={t("btcModels.supplier.ratioTitle")} fmtL={fmtRatio}
              zones={ZONES.map(z => ({ from: z.from, to: z.to, color: z.color }))} />
            <div className="bm-zones">
              {ZONES.map(z => (
                <span key={z.key}><i style={{ background: z.color.replace(/0\.\d+\)$/, "0.7)") }} />{t(`btcModels.zones.${z.key}`)} <em>{t(`btcModels.zones.${z.key}Range`)}</em></span>
              ))}
            </div>
          </>
        ) : <Status error={hash.error} />}
        <p className="bm-note">{t("btcModels.supplier.note")}</p>
      </section>

      <div className="bm-grid">
        {/* ── 2. Emission ───────────────────────────────────────────────── */}
        <section className="bm-card">
          <div className="bm-card-head"><h3 className="bm-h">{t("btcModels.emission.title")}</h3></div>
          <p className="bm-sub">{t("btcModels.emission.desc")}</p>
          {emission ? (
            <>
              <div className="bm-countdown" aria-live="off">
                <span className="bm-countdown-label">{t("btcModels.emission.next", { n: fmtNum(emission.nextHalving) })}</span>
                {countdown && (
                  <div className="bm-countdown-units">
                    {(["d", "h", "m", "s"] as const).map(u => (
                      <div key={u}><b>{String(countdown[u]).padStart(u === "d" ? 1 : 2, "0")}</b><span>{t(`btcModels.emission.units.${u}`)}</span></div>
                    ))}
                  </div>
                )}
                <span className="bm-countdown-eta">{t("btcModels.emission.eta", { date: dateFmt(emission.etaMs), n: fmtNum(emission.remaining) })}</span>
              </div>
              <div className="bm-stats">
                <Stat label={t("btcModels.emission.height")} value={fmtNum(emission.height)} />
                <Stat label={t("btcModels.emission.subsidy")} value={`${emission.subsidy} BTC`} sub={t("btcModels.emission.afterHalving", { v: `${emission.subsidy / 2} BTC` })} />
                <Stat label={t("btcModels.emission.mined")} value={fmtPct((emission.supply / MAX_SUPPLY) * 100, 3)} sub={t("btcModels.emission.btc", { v: fmtNum(emission.supply, 0) })} />
                <Stat label={t("btcModels.emission.left")} value={t("btcModels.emission.btc", { v: fmtNum(MAX_SUPPLY - emission.supply, 0) })} />
                <Stat label={t("btcModels.emission.inflation")} value={fmtPct(emission.inflation)} sub={t("btcModels.emission.afterHalving", { v: fmtPct(emission.nextInflation) })} />
                <Stat label={t("btcModels.emission.daily")} value={t("btcModels.emission.btc", { v: fmtNum(emission.daily, 0) })} sub={fmtUsd(emission.daily * btcPrice)} />
                <Stat label={t("btcModels.emission.blockTime")} value={t("btcModels.emission.blockTimeV", { m: Math.floor(emission.blockTime / 60), s: String(Math.round(emission.blockTime % 60)).padStart(2, "0") })} />
              </div>
              <Legend items={[{ label: t("btcModels.emission.supplyPct"), color: C.btc }, { label: t("btcModels.emission.subsidyBtc"), color: C.cost }]} />
              <LineChart
                series={[
                  { key: "sup", label: t("btcModels.emission.supplyPct"), color: C.btc, data: emission.supplyPts, fmt: v => fmtPct(v, 2) },
                  { key: "sub", label: t("btcModels.emission.subsidyBtc"), color: C.cost, data: emission.subsidyPts, axis: "r", step: true, fmt: v => `${v} BTC` },
                ]}
                height={220}
                ariaLabel={t("btcModels.emission.title")}
                fmtL={fmtPctAxis}
                fmtR={fmtBtcAxis}
                fmtT={yearFmt}
                fmtTip={yearFmt}
                yMinL={0}
                yMaxL={100}
                yMinR={0}
                marker={{ t: now / 1000, label: t("btcModels.emission.now") }}
              />
            </>
          ) : <Status error={chain.error} />}
        </section>

        {/* ── 3. BTC vs Gold ───────────────────────────────────────────── */}
        <section className="bm-card">
          <div className="bm-card-head"><h3 className="bm-h">{t("btcModels.gold.title")}</h3></div>
          <p className="bm-sub">{t("btcModels.gold.desc")}</p>
          {goldModel ? (
            <>
              <div className="bm-stats">
                <Stat label={t("btcModels.gold.ratioNow")} value={fmtOz(goldModel.btcOz)} />
                <Stat label={t("btcModels.gold.goldPrice")} value={fmtPrice(goldModel.goldPrice)} />
                <Stat label={t("btcModels.gold.share")} value={fmtPct(goldModel.share)} />
                <Stat label={t("btcModels.gold.parity")} value={fmtPrice(goldModel.parity)} sub={t("btcModels.gold.parityX", { v: (goldModel.parity / btcPrice).toFixed(1) })} />
              </div>
              <div className="bm-bars">
                {[
                  { key: "gold", label: t("btcModels.gold.goldCap"), v: goldModel.goldCap, color: C.gold },
                  { key: "btc", label: t("btcModels.gold.btcCap"), v: goldModel.btcCap, color: C.btc },
                ].map(b => (
                  <div key={b.key} className="bm-bar">
                    <span>{b.label}</span>
                    <div className="bm-bar-track"><i style={{ width: `${Math.max(1, (b.v / Math.max(goldModel.goldCap, goldModel.btcCap)) * 100)}%`, background: b.color }} /></div>
                    <b>{fmtUsd(b.v)}</b>
                  </div>
                ))}
              </div>
              <div className="bm-subhead">{t("btcModels.gold.ratioTitle")}</div>
              <LineChart
                series={[{ key: "oz", label: t("btcModels.gold.ratio"), color: C.gold, data: goldModel.ratio, fmt: v => fmtOz(v) }]}
                height={200}
                ariaLabel={t("btcModels.gold.ratioTitle")}
                fmtL={fmtOz}
              />
              <p className="bm-note">{t("btcModels.gold.note")}</p>
            </>
          ) : <Status error={gold.error || btc.error} />}
        </section>
      </div>

      {/* ── 4. Public companies ──────────────────────────────────────── */}
      <section className="bm-card">
        <div className="bm-card-head"><h3 className="bm-h">{t("btcModels.companies.title")}</h3></div>
        <p className="bm-sub">{t("btcModels.companies.desc")}</p>
        {comp.data ? (
          <>
            <div className="bm-stats">
              <Stat label={t("btcModels.companies.count")} value={fmtNum(companies.length)} />
              <Stat label={t("btcModels.companies.totalBtc")} value={t("btcModels.emission.btc", { v: fmtNum(comp.data.totalHoldings, 0) })} />
              <Stat label={t("btcModels.companies.totalValue")} value={fmtUsd(comp.data.totalValue)} />
              <Stat label={t("btcModels.companies.totalPct")} value={fmtPct((comp.data.totalHoldings / MAX_SUPPLY) * 100)} />
            </div>
            <div className="bm-table-wrap">
              <table className="bm-table">
                <thead>
                  <tr>
                    <th className="bm-col-rank">#</th>
                    <th>{t("btcModels.companies.company")}</th>
                    <th className="bm-col-country">{t("btcModels.companies.country")}</th>
                    <th className="bm-num">{t("btcModels.companies.btc")}</th>
                    <th className="bm-num bm-col-value">{t("btcModels.companies.value")}</th>
                    <th className="bm-num">{t("btcModels.companies.pct")}</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((c, i) => (
                    <tr key={`${c.symbol}-${i}`}>
                      <td className="bm-col-rank">{i + 1}</td>
                      <td className="bm-co"><b>{c.name}</b><em>{c.symbol}</em></td>
                      <td className="bm-col-country">{c.country}</td>
                      <td className="bm-num">{fmtNum(c.holdings, 0)}</td>
                      <td className="bm-num bm-col-value">{fmtUsd(c.value)}</td>
                      <td className="bm-num">{c.pct < 0.001 ? "<0.001%" : fmtPct(c.pct, 3)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td className="bm-col-rank" />
                    <td>{t("btcModels.companies.total")}</td>
                    <td className="bm-col-country" />
                    <td className="bm-num">{fmtNum(comp.data.totalHoldings, 0)}</td>
                    <td className="bm-num bm-col-value">{fmtUsd(comp.data.totalValue)}</td>
                    <td className="bm-num">{fmtPct((comp.data.totalHoldings / MAX_SUPPLY) * 100, 3)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
            {companies.length > 15 && (
              <button type="button" className="bm-more" onClick={() => setShowAll(v => !v)}>
                {showAll ? t("btcModels.companies.less") : t("btcModels.companies.all", { n: companies.length })}
              </button>
            )}
          </>
        ) : <Status error={comp.error} />}
      </section>

      {/* ── 5. CME futures ───────────────────────────────────────────── */}
      <section className="bm-card">
        <div className="bm-card-head">
          <h3 className="bm-h">{t("btcModels.cme.title")}</h3>
          {cme.data?.contract && <span className="bm-pill">{t("btcModels.cme.contract", { c: cme.data.contract })}</span>}
        </div>
        <p className="bm-sub">{t("btcModels.cme.desc")}</p>
        {cmeModel && cme.data ? (
          <>
            <div className="bm-stats">
              <Stat label={t("btcModels.cme.price")} value={fmtPrice(cme.data.last)} />
              <Stat label={t("btcModels.cme.spot")} value={fmtPrice(btcPrice)} />
              <Stat label={t("btcModels.cme.basis")} value={fmtSigned(cmeModel.basisPct)} sub={`${cmeModel.basis >= 0 ? "+" : "−"}${fmtPrice(Math.abs(cmeModel.basis))}`}
                tone={cmeModel.basisPct >= 0 ? "up" : "down"} />
              <Stat label={t("btcModels.cme.annualized")} value={fmtSigned(cmeModel.annualized)}
                sub={isFinite(cmeModel.days) ? t("btcModels.cme.days", { n: Math.max(0, Math.round(cmeModel.days)) }) : undefined} />
            </div>
            <div className="bm-gaps">
              {(["above", "below"] as const).map(side => {
                const g = spot.data?.gap?.[side];
                const mid = g ? (g.low + g.high) / 2 : NaN;
                return (
                  <div key={side} className={`bm-gap bm-gap--${side}`}>
                    <span>{t(`btcModels.cme.gap.${side}`)}</span>
                    {g ? (
                      <>
                        <b>{fmtPrice(g.low)} – {fmtPrice(g.high)}</b>
                        <em>{fmtSigned((mid / btcPrice - 1) * 100)}</em>
                      </>
                    ) : <b className="bm-muted">{spot.data ? t("btcModels.cme.gap.none") : spot.error ? t("btcModels.error") : t("btcModels.loading")}</b>}
                  </div>
                );
              })}
            </div>
            <Legend items={[{ label: t("btcModels.cme.price"), color: C.cme }, { label: t("btcModels.cme.spot"), color: C.btc, dash: true }, { label: t("btcModels.cme.basisLine"), color: C.muted }]} />
            <LineChart
              series={[
                { key: "fut", label: t("btcModels.cme.price"), color: C.cme, data: cmeModel.fut, fmt: fmtPrice },
                { key: "spot", label: t("btcModels.cme.spot"), color: C.btc, data: cmeModel.spotDaily, dash: true, fmt: fmtPrice },
                { key: "basis", label: t("btcModels.cme.basisLine"), color: C.muted, data: cmeModel.basisPts, axis: "r", fmt: v => fmtSigned(v) },
              ]}
              height={240}
              ariaLabel={t("btcModels.cme.title")}
              fmtL={fmtShortUsd}
              fmtR={v => `${v.toFixed(1)}%`}
            />
            <p className="bm-note">{t("btcModels.cme.note")}</p>
          </>
        ) : <Status error={cme.error} />}
      </section>

      <p className="bm-foot">{t("btcModels.sources")}</p>
    </div>
  );
};

export default BitcoinModels;
