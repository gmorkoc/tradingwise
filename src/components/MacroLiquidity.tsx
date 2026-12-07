import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { BottomSheet } from "./BottomSheet";
import {
  GROUPS, SPEC_BY_ID, SERIES_COUNT, Series, SeriesSpec, Fmt, GroupKey, RegimeRead,
  loadRaw, applyTransform, netLiquidity, globalLiquidity, readRegime, sampleAt,
  pearson, rollingCorr, pctChange, absChange, asOf,
} from "../services/macroLiquidity";
import "../styles/MacroLiquidity.css";

/* Macro & Liquidity (Pro) — ~45 macro series from FRED (+ gold, BTC), a
 * liquidity regime read-out from Fed net liquidity (WALCL − TGA − RRP) and
 * global central-bank liquidity, a Net Liquidity vs BTC chart with rolling
 * correlation, and grouped tiles that open a large chart in a sheet.
 * Groups load lazily (when scrolled near) through a concurrency-limited,
 * 6h-cached fetcher. */

interface Props {
  onOpenAuth?: (view?: "login" | "signup") => void;
  onOpenUpgrade?: () => void;
}

const DAY = 86_400_000;
const HERO_IDS = ["WALCL", "WTREGEN", "RRPONTSYD", "BTC", "ECBASSETSW", "JPNASSETS", "DEXUSEU", "DEXJPUS"];
const RANGES = ["1Y", "3Y", "5Y", "MAX"] as const;
type Range = typeof RANGES[number];
const RANGE_DAYS: Record<Range, number> = { "1Y": 365, "3Y": 3 * 365, "5Y": 5 * 365, MAX: Infinity };
const CORR_WIN = 26;
// Validated (CVD + contrast) on the dark chart surface.
const C_LIQ = "#1ba7c9";
const C_BTC = "#d9790a";
const C_CORR = "#8b6cf0";
const CHART_BG = "#131622";

/* ── Formatting ──────────────────────────────────────────────────────────── */
function money(x: number, sym = "$"): string {
  if (!isFinite(x)) return "—";
  const a = Math.abs(x), s = x < 0 ? "-" : "";
  if (a >= 1e12) return `${s}${sym}${(a / 1e12).toFixed(2)}T`;
  if (a >= 1e9) return `${s}${sym}${(a / 1e9).toFixed(a >= 1e11 ? 0 : 1)}B`;
  if (a >= 1e6) return `${s}${sym}${(a / 1e6).toFixed(0)}M`;
  return `${s}${sym}${a.toFixed(0)}`;
}
const num = (v: number, max = 2) => v.toLocaleString("en-US", { maximumFractionDigits: max, minimumFractionDigits: 0 });

function fmtVal(fmt: Fmt, v: number): string {
  if (!isFinite(v)) return "—";
  switch (fmt) {
    case "usdM": return money(v * 1e6);
    case "usdB": return money(v * 1e9);
    case "eurM": return money(v * 1e6, "€");
    case "jpy100M": return `¥${(v / 1e4).toFixed(1)}T`;
    case "pct": return `${v.toFixed(2)}%`;
    case "idx": return num(v, Math.abs(v) >= 1000 ? 0 : 2);
    case "px": return "$" + num(v, v >= 1000 ? 0 : 2);
    case "fx": return v.toFixed(v >= 100 ? 2 : 4);
    case "k": return `${num(v / 1000, 0)}K`;
    case "kDiff": return `${v >= 0 ? "+" : ""}${num(v, 0)}K`;
  }
}
const signed = (x: number, d = 2) => `${x >= 0 ? "+" : ""}${x.toFixed(d)}`;

/** Change text + sign for a spec over `days`. */
function changeOf(spec: SeriesSpec, s: Series, days: number, bp: string, pp: string): { text: string; sign: number } {
  if (spec.chg === "rel") {
    const c = pctChange(s, days);
    return { text: isFinite(c) ? `${signed(c)}%` : "—", sign: Math.sign(c) || 0 };
  }
  const d = absChange(s, days);
  if (!isFinite(d)) return { text: "—", sign: 0 };
  if (spec.chg === "bp") return { text: `${signed(d * 100, 0)} ${bp}`, sign: Math.sign(d) };
  if (spec.chg === "pp") return { text: `${signed(d)} ${pp}`, sign: Math.sign(d) };
  if (spec.fmt === "kDiff") return { text: `${d >= 0 ? "+" : ""}${num(d, 0)}K`, sign: Math.sign(d) };
  return { text: signed(d), sign: Math.sign(d) };
}

/** Typical spacing in days (quarterly series compare vs the prior quarter). */
function spacingDays(s: Series): number {
  const n = s.t.length;
  if (n < 3) return 1;
  return (s.t[n - 1] - s.t[Math.max(0, n - 7)]) / Math.min(6, n - 1) / DAY;
}

const sliceFrom = (s: Series, from: number): Series => {
  let i = 0;
  while (i < s.t.length && s.t[i] < from) i++;
  return { t: s.t.slice(i), v: s.v.slice(i) };
};

const niceStep = (span: number, target = 5) => {
  const raw = span / target, mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const n = raw / mag;
  return (n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10) * mag;
};

/* ── Canvas chart ────────────────────────────────────────────────────────── */
interface Line { s: Series; color: string; label: string; fmt: (v: number) => string; log?: boolean }

interface ChartProps {
  a: Line;
  b?: Line;
  corr?: Series;
  corrLabel?: string;
  height: number;
  locale: string;
}

function extent(vals: number[], log?: boolean): [number, number] {
  let lo = Infinity, hi = -Infinity;
  for (const v of vals) if (isFinite(v) && (!log || v > 0)) { if (v < lo) lo = v; if (v > hi) hi = v; }
  if (!isFinite(lo)) return [0, 1];
  if (log) { lo = Math.log10(lo); hi = Math.log10(hi); }
  const pad = (hi - lo) * 0.08 || Math.abs(hi) * 0.05 || 1;
  return [lo - pad, hi + pad];
}

function logTicks(lo: number, hi: number): number[] {
  const out: number[] = [];
  for (let e = Math.floor(lo); e <= Math.ceil(hi); e++) {
    for (const m of [1, 2, 5]) {
      const v = m * Math.pow(10, e);
      const l = Math.log10(v);
      if (l >= lo && l <= hi) out.push(v);
    }
  }
  return out;
}

const MxChart: React.FC<ChartProps> = ({ a, b, corr, corrLabel, height, locale }) => {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(0);
  const [hoverX, setHoverX] = useState<number | null>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const dual = !!b;
  const padL = dual ? 56 : 8;
  const padR = 58;
  const padT = 10;
  const timeH = 22;
  const corrH = corr ? 70 : 0;
  const mainH = height - padT - timeH - corrH - (corr ? 10 : 0);

  const t0 = a.s.t[0] ?? 0;
  const t1 = a.s.t[a.s.t.length - 1] ?? 1;
  const plotW = Math.max(10, width - padL - padR);
  const xOf = useCallback((t: number) => padL + ((t - t0) / Math.max(1, t1 - t0)) * plotW, [padL, t0, t1, plotW]);
  const tOf = (x: number) => t0 + ((x - padL) / plotW) * (t1 - t0);

  const aExt = useMemo(() => extent(a.s.v, a.log), [a.s.v, a.log]);
  const bExt = useMemo(() => (b ? extent(b.s.v, b.log) : ([0, 1] as [number, number])), [b]);

  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv || width <= 0) return;
    const dpr = window.devicePixelRatio || 1;
    cv.width = Math.round(width * dpr);
    cv.height = Math.round(height * dpr);
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = CHART_BG;
    ctx.fillRect(0, 0, width, height);
    ctx.font = "600 10.5px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
    ctx.textBaseline = "middle";

    const yA = (v: number) => {
      const x = a.log ? Math.log10(v) : v;
      return padT + (1 - (x - aExt[0]) / (aExt[1] - aExt[0])) * mainH;
    };
    const yB = (v: number) => {
      const x = b?.log ? Math.log10(v) : v;
      return padT + (1 - (x - bExt[0]) / (bExt[1] - bExt[0])) * mainH;
    };

    // Grid + axis labels (a: left when dual, right when single; b: right).
    const aTicks = a.log ? logTicks(aExt[0], aExt[1]) : (() => {
      const st = niceStep(aExt[1] - aExt[0]);
      const out: number[] = [];
      for (let v = Math.ceil(aExt[0] / st) * st; v <= aExt[1]; v += st) out.push(v);
      return out;
    })();
    ctx.strokeStyle = "rgba(255,255,255,0.06)";
    ctx.lineWidth = 1;
    ctx.fillStyle = "rgba(255,255,255,0.55)";
    for (const v of aTicks) {
      const y = Math.round(yA(v)) + 0.5;
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(width - padR, y); ctx.stroke();
      ctx.textAlign = dual ? "right" : "left";
      ctx.fillText(a.fmt(v), dual ? padL - 6 : width - padR + 6, y);
    }
    if (b) {
      const bTicks = b.log ? logTicks(bExt[0], bExt[1]) : (() => {
        const st = niceStep(bExt[1] - bExt[0]);
        const out: number[] = [];
        for (let v = Math.ceil(bExt[0] / st) * st; v <= bExt[1]; v += st) out.push(v);
        return out;
      })();
      ctx.textAlign = "left";
      for (const v of bTicks) ctx.fillText(b.fmt(v), width - padR + 6, yB(v));
    }

    // Time axis
    const span = (t1 - t0) / DAY;
    const ticks: { t: number; label: string }[] = [];
    const d0 = new Date(t0);
    const stepM = span > 4 * 365 ? 12 : span > 1.5 * 365 ? 6 : span > 200 ? 3 : 1;
    const cur = new Date(Date.UTC(d0.getUTCFullYear(), Math.ceil(d0.getUTCMonth() / stepM) * stepM, 1));
    while (cur.getTime() <= t1) {
      const m = cur.getUTCMonth();
      ticks.push({
        t: cur.getTime(),
        label: m === 0 ? String(cur.getUTCFullYear()) : cur.toLocaleDateString(locale, { month: "short", timeZone: "UTC" }),
      });
      cur.setUTCMonth(m + stepM);
    }
    const axisY = height - timeH / 2;
    ctx.textAlign = "center";
    let lastX = -Infinity;
    for (const tk of ticks) {
      const x = xOf(tk.t);
      if (x - lastX < 44 || x < padL + 10 || x > width - padR - 10) continue;
      lastX = x;
      ctx.strokeStyle = "rgba(255,255,255,0.04)";
      ctx.beginPath(); ctx.moveTo(Math.round(x) + 0.5, padT); ctx.lineTo(Math.round(x) + 0.5, height - timeH); ctx.stroke();
      ctx.fillStyle = "rgba(255,255,255,0.5)";
      ctx.fillText(tk.label, x, axisY);
    }

    // Lines
    const drawLine = (s: Series, color: string, y: (v: number) => number, log?: boolean) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.lineJoin = "round";
      ctx.beginPath();
      let pen = false;
      for (let i = 0; i < s.t.length; i++) {
        const v = s.v[i];
        if (!isFinite(v) || (log && v <= 0)) { pen = false; continue; }
        const x = xOf(s.t[i]), yy = y(v);
        if (pen) ctx.lineTo(x, yy); else { ctx.moveTo(x, yy); pen = true; }
      }
      ctx.stroke();
    };
    ctx.save();
    ctx.beginPath(); ctx.rect(padL, padT, plotW, mainH); ctx.clip();
    if (b) drawLine(b.s, b.color, yB, b.log);
    drawLine(a.s, a.color, yA, a.log);
    ctx.restore();

    // Correlation panel (−1…+1, zero line)
    if (corr) {
      const top = padT + mainH + 10;
      const yC = (v: number) => top + (1 - (v + 1) / 2) * corrH;
      ctx.fillStyle = "rgba(255,255,255,0.03)";
      ctx.fillRect(padL, top, plotW, corrH);
      ctx.strokeStyle = "rgba(255,255,255,0.14)";
      ctx.beginPath(); ctx.moveTo(padL, Math.round(yC(0)) + 0.5); ctx.lineTo(width - padR, Math.round(yC(0)) + 0.5); ctx.stroke();
      ctx.fillStyle = "rgba(255,255,255,0.5)";
      ctx.textAlign = "left";
      for (const v of [1, 0, -1]) ctx.fillText(v === 0 ? "0" : v > 0 ? "+1" : "−1", width - padR + 6, yC(v));
      ctx.save();
      ctx.beginPath(); ctx.rect(padL, top, plotW, corrH); ctx.clip();
      drawLine(corr, C_CORR, yC);
      ctx.restore();
      if (corrLabel) {
        ctx.fillStyle = "rgba(255,255,255,0.55)";
        ctx.fillText(corrLabel, padL + 6, top + 9);
      }
    }

    // Crosshair
    if (hoverX != null && hoverX >= padL && hoverX <= width - padR) {
      const t = tOfLocal(hoverX);
      const x = xOf(nearestT(a.s, t));
      ctx.strokeStyle = "rgba(255,255,255,0.35)";
      ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(Math.round(x) + 0.5, padT); ctx.lineTo(Math.round(x) + 0.5, height - timeH); ctx.stroke();
      ctx.setLineDash([]);
      const dot = (v: number, y: number, color: string) => {
        if (!isFinite(v) || !isFinite(y)) return;
        ctx.beginPath(); ctx.arc(x, y, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = color; ctx.fill();
        ctx.lineWidth = 2; ctx.strokeStyle = CHART_BG; ctx.stroke();
      };
      const tt = nearestT(a.s, t);
      dot(asOf(a.s, tt), yA(asOf(a.s, tt)), a.color);
      if (b) { const bv = asOf(b.s, tt); if (isFinite(bv) && (!b.log || bv > 0)) dot(bv, yB(bv), b.color); }
    }

    function tOfLocal(x: number) { return t0 + ((x - padL) / plotW) * (t1 - t0); }
  }, [a, b, dual, corr, corrLabel, width, height, hoverX, aExt, bExt, padL, padR, padT, mainH, corrH, plotW, t0, t1, xOf, locale]);

  const onMove = (e: React.PointerEvent) => {
    const r = canvasRef.current?.getBoundingClientRect();
    if (r) setHoverX(e.clientX - r.left);
  };

  // Legend shows the hovered point, else the latest.
  const legendT = hoverX != null ? nearestT(a.s, tOf(hoverX)) : t1;
  const aV = asOf(a.s, legendT);
  const bV = b ? asOf(b.s, legendT) : NaN;
  const cV = corr ? asOf(corr, legendT) : NaN;

  return (
    <div className="mx-chart" ref={wrapRef} style={{ height }}>
      <canvas
        ref={canvasRef}
        className="mx-canvas"
        style={{ width: "100%", height }}
        onPointerDown={onMove}
        onPointerMove={onMove}
        onPointerLeave={() => setHoverX(null)}
        onPointerCancel={() => setHoverX(null)}
      />
      <div className="mx-legend" aria-live="polite">
        <span className="mx-legend-date">{a.s.t.length ? new Date(legendT).toLocaleDateString(locale, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : ""}</span>
        <span><i style={{ background: a.color }} />{a.label} <b>{a.fmt(aV)}</b></span>
        {b && <span><i style={{ background: b.color }} />{b.label} <b>{b.fmt(bV)}</b></span>}
        {corr && isFinite(cV) && <span><i style={{ background: C_CORR }} />{corrLabel} <b>{signed(cV)}</b></span>}
      </div>
    </div>
  );
};

function nearestT(s: Series, t: number): number {
  if (!s.t.length) return t;
  let lo = 0, hi = s.t.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (s.t[mid] <= t) lo = mid; else hi = mid;
  }
  return Math.abs(s.t[lo] - t) <= Math.abs(s.t[hi] - t) ? s.t[lo] : s.t[hi];
}

/* ── Sparkline ───────────────────────────────────────────────────────────── */
const Spark: React.FC<{ s: Series; sign: number }> = ({ s, sign }) => {
  const from = (s.t[s.t.length - 1] ?? 0) - 365 * DAY;
  const pts = sliceFrom(s, from);
  if (pts.t.length < 2) return <svg className="mx-spark" aria-hidden="true" />;
  let lo = Infinity, hi = -Infinity;
  for (const v of pts.v) { if (v < lo) lo = v; if (v > hi) hi = v; }
  const span = hi - lo || 1;
  const t0 = pts.t[0], t1 = pts.t[pts.t.length - 1];
  const d = pts.t.map((t, i) => `${((t - t0) / Math.max(1, t1 - t0) * 100).toFixed(2)},${(28 - ((pts.v[i] - lo) / span) * 26).toFixed(2)}`).join(" ");
  return (
    <svg className={`mx-spark${sign > 0 ? " mx-spark--up" : sign < 0 ? " mx-spark--down" : ""}`} viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true">
      <polyline points={d} fill="none" vectorEffect="non-scaling-stroke" />
    </svg>
  );
};

/* ── Lazy group section ──────────────────────────────────────────────────── */
const LazySection: React.FC<{ onVisible: () => void; className: string; children: React.ReactNode }> = ({ onVisible, className, children }) => {
  const ref = useRef<HTMLElement>(null);
  const cb = useRef(onVisible);
  cb.current = onVisible;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === "undefined") { cb.current(); return; }
    const io = new IntersectionObserver((entries) => {
      if (entries.some(e => e.isIntersecting)) { cb.current(); io.disconnect(); }
    }, { rootMargin: "600px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return <section ref={ref} className={className}>{children}</section>;
};

/* ── Page ────────────────────────────────────────────────────────────────── */
export const MacroLiquidity: React.FC<Props> = () => {
  const { t, i18n } = useTranslation();
  const locale = i18n.language || "en";
  const [raw, setRaw] = useState<Record<string, Series>>({});
  const [failed, setFailed] = useState<Record<string, true>>({});
  const requested = useRef(new Set<string>());
  const mounted = useRef(true);
  const [range, setRange] = useState<Range>("3Y");
  const [liqMode, setLiqMode] = useState<"net" | "global">("net");
  const [openId, setOpenId] = useState<string | null>(null);
  const [sheetRange, setSheetRange] = useState<Range>("5Y");

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const request = useCallback((ids: string[]) => {
    for (const id of ids) {
      if (requested.current.has(id)) continue;
      requested.current.add(id);
      loadRaw(id)
        .then(s => { if (mounted.current) setRaw(prev => ({ ...prev, [id]: s })); })
        .catch(() => { if (mounted.current) setFailed(prev => ({ ...prev, [id]: true })); });
    }
  }, []);

  const retry = useCallback((ids: string[]) => {
    setFailed(prev => {
      const next = { ...prev };
      for (const id of ids) { delete next[id]; requested.current.delete(id); }
      return next;
    });
    request(ids);
  }, [request]);

  useEffect(() => { request(HERO_IDS); }, [request]);

  const groupIds = useCallback((key: GroupKey) => {
    const g = GROUPS.find(x => x.key === key);
    if (!g) return [];
    return [...new Set(g.series.flatMap(s => (s.src === "derived" ? s.deps ?? [] : [s.id])))];
  }, []);

  /* Derived series */
  const net = useMemo(() => (raw.WALCL && raw.WTREGEN && raw.RRPONTSYD ? netLiquidity(raw.WALCL, raw.WTREGEN, raw.RRPONTSYD) : null), [raw.WALCL, raw.WTREGEN, raw.RRPONTSYD]);
  const glob = useMemo(() => (net && raw.ECBASSETSW && raw.JPNASSETS && raw.DEXUSEU && raw.DEXJPUS
    ? globalLiquidity(net, raw.ECBASSETSW, raw.JPNASSETS, raw.DEXUSEU, raw.DEXJPUS) : null), [net, raw.ECBASSETSW, raw.JPNASSETS, raw.DEXUSEU, raw.DEXJPUS]);

  const seriesOf = useCallback((spec: SeriesSpec): Series | null => {
    if (spec.id === "NETLIQ") return net;
    if (spec.id === "GLOBALLIQ") return glob && glob.t.length ? glob : null;
    const r = raw[spec.id];
    return r ? applyTransform(spec, r) : null;
  }, [raw, net, glob]);

  const statusOf = (spec: SeriesSpec): "ok" | "err" | "loading" => {
    if (seriesOf(spec)) return "ok";
    const ids = spec.src === "derived" ? spec.deps ?? [] : [spec.id];
    return ids.some(id => failed[id]) ? "err" : "loading";
  };

  const regime: RegimeRead | null = useMemo(
    () => (net && net.t.length > 20 && raw.WALCL && raw.WTREGEN && raw.RRPONTSYD ? readRegime(net, glob, raw.WALCL, raw.WTREGEN, raw.RRPONTSYD) : null),
    [net, glob, raw.WALCL, raw.WTREGEN, raw.RRPONTSYD],
  );
  const heroFailed = ["WALCL", "WTREGEN", "RRPONTSYD"].some(id => failed[id]);

  /* Net liquidity vs BTC (weekly) */
  const liq = liqMode === "global" && glob && glob.t.length ? glob : net;
  const weekly = useMemo(() => {
    if (!liq || !raw.BTC) return null;
    const btc = sampleAt(raw.BTC, liq.t).map((v, i) => (liq.t[i] < raw.BTC.t[0] ? NaN : v));
    const corr = rollingCorr(liq.v, btc.map(v => (v > 0 ? Math.log(v) : NaN)), CORR_WIN);
    return { t: liq.t, liq: liq.v, btc, corr };
  }, [liq, raw.BTC]);

  const view = useMemo(() => {
    if (!weekly || !weekly.t.length) return null;
    const last = weekly.t[weekly.t.length - 1];
    const from = range === "MAX" ? -Infinity : last - RANGE_DAYS[range] * DAY;
    let i0 = weekly.t.findIndex(x => x >= from);
    if (i0 < 0) i0 = 0;
    // Max starts where BTC history starts.
    if (range === "MAX") { const k = weekly.btc.findIndex(isFinite); if (k > 0) i0 = k; }
    const tt = weekly.t.slice(i0);
    const lv = weekly.liq.slice(i0), bv = weekly.btc.slice(i0), cv = weekly.corr.slice(i0);
    const logB = bv.map(v => (v > 0 ? Math.log(v) : NaN));
    const chg = (arr: number[]) => arr.map((v, i) => (i === 0 || !(arr[i - 1] > 0) ? NaN : v / arr[i - 1] - 1));
    return {
      liq: { t: tt, v: lv },
      btc: { t: tt, v: bv },
      corr: { t: tt, v: cv },
      corrLevels: pearson(lv, logB),
      corrChanges: pearson(chg(lv), chg(bv)),
    };
  }, [weekly, range]);

  const latestCorr = weekly ? weekly.corr[weekly.corr.length - 1] : NaN;

  /* Labels */
  const nameOf = (id: string) => t(`macroLiq.s.${id}.n`);
  const fmtDate = (ms: number) => new Date(ms).toLocaleDateString(locale, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  const bp = t("macroLiq.unit.bp"), pp = t("macroLiq.unit.pp");
  const fmtPct = (x: number) => (isFinite(x) ? `${signed(x)}%` : "—");
  const tone = (x: number) => (!isFinite(x) || x === 0 ? "" : x > 0 ? "mx-up" : "mx-down");
  const fmtLiq = (v: number) => money(v * 1e9);

  const heroText = regime ? [
    t("macroLiq.hero.summary", { c4: fmtPct(regime.net4), c13: fmtPct(regime.net13) }),
    isFinite(regime.glob4) ? t("macroLiq.hero.global", { g4: fmtPct(regime.glob4), g13: fmtPct(regime.glob13) }) : "",
    t(`macroLiq.regime.${regime.regime}.text`),
  ].filter(Boolean).join(" ") : "";

  /* Sheet */
  const openSpec = openId ? SPEC_BY_ID[openId] : null;
  const openSeries = openSpec ? seriesOf(openSpec) : null;
  const sheetView = useMemo(() => {
    if (!openSeries || !openSeries.t.length) return null;
    const last = openSeries.t[openSeries.t.length - 1];
    return sheetRange === "MAX" ? openSeries : sliceFrom(openSeries, last - RANGE_DAYS[sheetRange] * DAY);
  }, [openSeries, sheetRange]);

  const sourceOf = (spec: SeriesSpec) =>
    spec.src === "fred" ? t("macroLiq.src.fred", { id: spec.id })
      : spec.src === "gold" ? t("macroLiq.src.gold")
        : spec.src === "btc" ? t("macroLiq.src.btc")
          : t("macroLiq.src.derived");

  const groupCount = (key: GroupKey) => GROUPS.find(g => g.key === key)?.series.length ?? 0;

  return (
    <div className="mx">
      {/* ── Header ───────────────────────────────────────────────────────── */}
      <header className="mx-head">
        <div className="mx-id">
          <h2 className="mx-title">{t("macroLiq.title")}</h2>
          <span className="mx-pair">{t("macroLiq.badge", { n: SERIES_COUNT })}</span>
        </div>
        <div className="mx-ticker" aria-live="polite">
          <div className="mx-tk"><span>{t("macroLiq.tk.regime")}</span>
            <b className={regime ? `mx-rg-txt--${regime.regime}` : ""}>{regime ? t(`macroLiq.regime.${regime.regime}.name`) : "—"}</b>
          </div>
          <div className="mx-tk"><span>{t("macroLiq.tk.netLiq")}</span>
            <b>{net && net.t.length ? fmtLiq(net.v[net.v.length - 1]) : "—"}{regime && <em className={tone(regime.net4)}>{fmtPct(regime.net4)}</em>}</b>
          </div>
          <div className="mx-tk"><span>{t("macroLiq.tk.globalLiq")}</span>
            <b>{glob && glob.t.length ? fmtLiq(glob.v[glob.v.length - 1]) : "—"}{regime && isFinite(regime.glob4) && <em className={tone(regime.glob4)}>{fmtPct(regime.glob4)}</em>}</b>
          </div>
          <div className="mx-tk"><span>{t("macroLiq.tk.btcCorr")}</span><b>{isFinite(latestCorr) ? signed(latestCorr) : "—"}</b></div>
        </div>
      </header>

      <div className="mx-top">
        {/* ── Regime hero ─────────────────────────────────────────────────── */}
        <section className={`mx-card mx-hero${regime ? ` mx-hero--${regime.regime}` : ""}`}>
          <div className="mx-hero-top">
            <span className="mx-kicker">{t("macroLiq.regime.label")}</span>
            {net && net.t.length > 0 && <span className="mx-asof">{t("macroLiq.hero.asOf", { date: fmtDate(net.t[net.t.length - 1]) })}</span>}
          </div>
          {regime ? (
            <>
              <div className="mx-regime">
                <span className="mx-regime-dot" aria-hidden="true" />
                {t(`macroLiq.regime.${regime.regime}.name`)}
              </div>
              <p className="mx-hero-text">{heroText}</p>
              <dl className="mx-facts">
                <div><dt>{t("macroLiq.hero.net4")}</dt><dd className={tone(regime.net4)}>{fmtPct(regime.net4)}</dd></div>
                <div><dt>{t("macroLiq.hero.net13")}</dt><dd className={tone(regime.net13)}>{fmtPct(regime.net13)}</dd></div>
                <div><dt>{t("macroLiq.hero.glob4")}</dt><dd className={tone(regime.glob4)}>{fmtPct(regime.glob4)}</dd></div>
                <div><dt>{t("macroLiq.hero.glob13")}</dt><dd className={tone(regime.glob13)}>{fmtPct(regime.glob13)}</dd></div>
              </dl>
              <div className="mx-drivers">
                <h4>{t("macroLiq.hero.drivers")}</h4>
                <ul>
                  {regime.drivers.map(d => (
                    <li key={d.key}>
                      <span>{t(`macroLiq.drivers.${d.key}`)}</span>
                      <b className={tone(d.deltaB)}>{d.deltaB >= 0 ? "+" : ""}{money(d.deltaB * 1e9)}</b>
                      <em>{d.deltaB >= 0 ? t("macroLiq.hero.adds") : t("macroLiq.hero.drains")}</em>
                    </li>
                  ))}
                </ul>
              </div>
              <p className="mx-method">{t("macroLiq.hero.method")}</p>
            </>
          ) : heroFailed ? (
            <div className="mx-state">
              <p>{t("macroLiq.hero.error")}</p>
              <button type="button" className="mx-btn" onClick={() => retry(HERO_IDS)}>{t("macroLiq.retry")}</button>
            </div>
          ) : (
            <div className="mx-state"><span className="mx-spin" aria-hidden="true" />{t("macroLiq.hero.loading")}</div>
          )}
        </section>

        {/* ── Net liquidity vs BTC ────────────────────────────────────────── */}
        <section className="mx-chart-card">
          <div className="mx-toolbar">
            <h3 className="mx-chart-title">{t("macroLiq.chart.title")}</h3>
            <div className="mx-tools">
              <div className="mx-tabs" role="group" aria-label={t("macroLiq.chart.modeLabel")}>
                <button type="button" className={liqMode === "net" ? "on" : ""} onClick={() => setLiqMode("net")}>{t("macroLiq.chart.net")}</button>
                <button type="button" className={liqMode === "global" ? "on" : ""} disabled={!glob || !glob.t.length} onClick={() => setLiqMode("global")}>{t("macroLiq.chart.global")}</button>
              </div>
              <div className="mx-tabs" role="group" aria-label={t("macroLiq.chart.rangeLabel")}>
                {RANGES.map(r => (
                  <button key={r} type="button" className={range === r ? "on" : ""} onClick={() => setRange(r)}>{t(`macroLiq.range.${r}`)}</button>
                ))}
              </div>
            </div>
          </div>
          {view && view.liq.t.length > 1 ? (
            <MxChart
              a={{ s: view.liq, color: C_LIQ, label: liqMode === "global" ? t("macroLiq.chart.global") : t("macroLiq.chart.net"), fmt: fmtLiq }}
              b={{ s: view.btc, color: C_BTC, label: t("macroLiq.chart.btc"), fmt: v => "$" + (v >= 1000 ? `${num(v / 1000, 0)}K` : num(v, 0)), log: true }}
              corr={view.corr}
              corrLabel={t("macroLiq.chart.corr")}
              height={380}
              locale={locale}
            />
          ) : (
            <div className="mx-chart-empty">
              {failed.BTC || heroFailed ? (
                <>
                  <span>{t("macroLiq.chart.error")}</span>
                  <button type="button" className="mx-btn" onClick={() => retry(HERO_IDS)}>{t("macroLiq.retry")}</button>
                </>
              ) : <><span className="mx-spin" aria-hidden="true" />{t("macroLiq.hero.loading")}</>}
            </div>
          )}
          <div className="mx-foot">
            <span>{t("macroLiq.chart.corrLevels")} <b>{view?.corrLevels != null ? signed(view.corrLevels) : "—"}</b></span>
            <span>{t("macroLiq.chart.corrChanges")} <b>{view?.corrChanges != null ? signed(view.corrChanges) : "—"}</b></span>
            <span className="mx-foot-hint">{t("macroLiq.chart.hint")}</span>
          </div>
        </section>
      </div>

      {/* ── Grouped tiles ─────────────────────────────────────────────────── */}
      {GROUPS.map(g => (
        <LazySection key={g.key} className="mx-group" onVisible={() => request(groupIds(g.key))}>
          <div className="mx-group-head">
            <h3>{t(`macroLiq.groups.${g.key}.name`)} <span>{groupCount(g.key)}</span></h3>
            <p>{t(`macroLiq.groups.${g.key}.desc`)}</p>
          </div>
          <div className="mx-tiles">
            {g.series.map(spec => {
              const s = seriesOf(spec);
              const st = statusOf(spec);
              if (!s || st !== "ok") {
                return (
                  <div key={spec.id} className={`mx-tile mx-tile--${st}`}>
                    <span className="mx-tile-name">{nameOf(spec.id)}</span>
                    {st === "err" ? (
                      <button type="button" className="mx-tile-retry" onClick={() => retry(spec.src === "derived" ? spec.deps ?? [] : [spec.id])}>
                        {t("macroLiq.tile.unavailable")} · {t("macroLiq.retry")}
                      </button>
                    ) : <span className="mx-skel" aria-label={t("macroLiq.tile.loading")} />}
                  </div>
                );
              }
              const quarterly = spacingDays(s) > 80;
              const ch = changeOf(spec, s, quarterly ? 91 : 30, bp, pp);
              const last = s.v[s.v.length - 1];
              return (
                <button
                  key={spec.id}
                  type="button"
                  className="mx-tile"
                  onClick={() => { setSheetRange("5Y"); setOpenId(spec.id); }}
                  aria-label={t("macroLiq.tile.open", { name: nameOf(spec.id) })}
                >
                  <span className="mx-tile-name">{nameOf(spec.id)}</span>
                  <span className="mx-tile-val">{fmtVal(spec.fmt, last)}</span>
                  <span className="mx-tile-chg">
                    <b className={ch.sign > 0 ? "mx-up" : ch.sign < 0 ? "mx-down" : ""}>{ch.text}</b>
                    <em>{quarterly ? t("macroLiq.tile.chg1q") : t("macroLiq.tile.chg1m")}</em>
                    <time>{new Date(s.t[s.t.length - 1]).toLocaleDateString(locale, { day: spacingDays(s) > 20 ? undefined : "numeric", month: "short", year: "2-digit", timeZone: "UTC" })}</time>
                  </span>
                  <Spark s={s} sign={ch.sign} />
                </button>
              );
            })}
          </div>
        </LazySection>
      ))}

      <p className="mx-disclaimer">{t("macroLiq.foot")}</p>

      {/* ── Series sheet ──────────────────────────────────────────────────── */}
      <BottomSheet
        open={!!openSpec}
        onClose={() => setOpenId(null)}
        title={openSpec ? nameOf(openSpec.id) : ""}
        desktopModal
        className="mx-sheet"
      >
        {openSpec && openSeries && sheetView && (
          <div className="mx-sheet-body">
            <p className="mx-sheet-desc">{t(`macroLiq.s.${openSpec.id}.d`)}</p>
            <div className="mx-sheet-stats">
              {(() => {
                const ch1 = changeOf(openSpec, openSeries, spacingDays(openSeries) > 80 ? 91 : 30, bp, pp);
                const ch12 = changeOf(openSpec, openSeries, 365, bp, pp);
                let hi = -Infinity, lo = Infinity;
                for (const v of sheetView.v) { if (v > hi) hi = v; if (v < lo) lo = v; }
                return (
                  <>
                    <div><span>{t("macroLiq.sheet.latest")}</span><b>{fmtVal(openSpec.fmt, openSeries.v[openSeries.v.length - 1])}</b></div>
                    <div><span>{spacingDays(openSeries) > 80 ? t("macroLiq.sheet.chg1q") : t("macroLiq.sheet.chg1m")}</span><b className={ch1.sign > 0 ? "mx-up" : ch1.sign < 0 ? "mx-down" : ""}>{ch1.text}</b></div>
                    <div><span>{t("macroLiq.sheet.chg1y")}</span><b className={ch12.sign > 0 ? "mx-up" : ch12.sign < 0 ? "mx-down" : ""}>{ch12.text}</b></div>
                    <div><span>{t("macroLiq.sheet.high")}</span><b>{fmtVal(openSpec.fmt, hi)}</b></div>
                    <div><span>{t("macroLiq.sheet.low")}</span><b>{fmtVal(openSpec.fmt, lo)}</b></div>
                  </>
                );
              })()}
            </div>
            <div className="mx-chart-card mx-chart-card--sheet">
              <div className="mx-toolbar">
                <div className="mx-tabs" role="group" aria-label={t("macroLiq.chart.rangeLabel")}>
                  {RANGES.map(r => (
                    <button key={r} type="button" className={sheetRange === r ? "on" : ""} onClick={() => setSheetRange(r)}>{t(`macroLiq.range.${r}`)}</button>
                  ))}
                </div>
              </div>
              {sheetView.t.length > 1 ? (
                <MxChart
                  a={{ s: sheetView, color: C_LIQ, label: nameOf(openSpec.id), fmt: v => fmtVal(openSpec.fmt, v) }}
                  height={300}
                  locale={locale}
                />
              ) : <div className="mx-chart-empty">{t("macroLiq.chart.empty")}</div>}
            </div>
            <p className="mx-sheet-src">
              {sourceOf(openSpec)} · {t("macroLiq.sheet.asOf", { date: fmtDate(openSeries.t[openSeries.t.length - 1]) })}
            </p>
          </div>
        )}
      </BottomSheet>
    </div>
  );
};
