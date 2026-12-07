import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ForecastChart } from "../services/paperTrading";
import "../styles/ForecastChartCard.css";

/* Agent ready's own forecast chart: the recent candles, then its predicted
 * path (median, dashed) with the 50% (P25–P75) and 80% (P10–P90) bands
 * fanning out to the horizon, plus Target / Invalidation / Magnet lines.
 * Plain SVG, sized to the chat bubble. Tap/hover reads a point. */

const W = 340, H = 210, PAD_L = 6, PAD_R = 58, PAD_T = 30, PAD_B = 20;
const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: n >= 1000 ? 0 : n >= 1 ? 2 : 5 });
const LEVEL_COLOR: Record<ForecastChart["levels"][number]["kind"], string> = {
  target: "#818cf8", invalidation: "#f43f5e", magnetUp: "#22c55e", magnetDown: "#f59e0b",
};

export function ForecastChartCard({ data }: { data: ForecastChart }) {
  const { t } = useTranslation();
  const [hover, setHover] = useState<number | null>(null);

  const g = useMemo(() => {
    const cs = data.candles;
    const t0 = cs.length ? cs[0][0] : data.nowTime;
    const t1 = data.path.length ? data.path[data.path.length - 1].t : data.nowTime;
    let lo = Infinity, hi = -Infinity;
    for (const c of cs) { lo = Math.min(lo, c[3]); hi = Math.max(hi, c[2]); }
    for (const p of data.path) { lo = Math.min(lo, p.p10); hi = Math.max(hi, p.p90); }
    for (const l of data.levels) { lo = Math.min(lo, l.price); hi = Math.max(hi, l.price); }
    const pad = (hi - lo) * 0.06 || hi * 0.01;
    lo -= pad; hi += pad;
    const x = (tm: number) => PAD_L + ((tm - t0) / Math.max(1, t1 - t0)) * (W - PAD_L - PAD_R);
    const y = (p: number) => PAD_T + (1 - (p - lo) / (hi - lo)) * (H - PAD_T - PAD_B);
    const band = (a: "p10" | "p25", b: "p90" | "p75") =>
      [...data.path.map((p) => `${x(p.t)},${y(p[b])}`), ...[...data.path].reverse().map((p) => `${x(p.t)},${y(p[a])}`)].join(" ");
    const cw = cs.length > 1 ? Math.max(1, (x(cs[1][0]) - x(cs[0][0])) * 0.6) : 3;
    return { x, y, lo, hi, band80: band("p10", "p90"), band50: band("p25", "p75"), cw };
  }, [data]);

  // The 80% band's ends get their own tags (P90 / P10) unless a level
  // already sits there — so the stated range is readable on the chart.
  const levels = useMemo(() => {
    const endP = data.path[data.path.length - 1];
    const out: (ForecastChart["levels"][number] | { label: string; price: number; kind: "band" })[] = [...data.levels];
    if (endP) {
      for (const [label, price] of [["P90", endP.p90], ["P10", endP.p10]] as const) {
        if (!data.levels.some((l) => Math.abs(l.price / price - 1) < 0.004)) out.push({ label, price, kind: "band" });
      }
    }
    return out;
  }, [data]);
  // Level tags on the right axis: spread apart so close levels don't overlap.
  const tagY = useMemo(() => {
    const order = levels.map((l, i) => ({ i, y: g.y(l.price) })).sort((a, b) => a.y - b.y);
    for (let k = 1; k < order.length; k++) if (order[k].y - order[k - 1].y < 15) order[k].y = order[k - 1].y + 15;
    const out: number[] = [];
    for (const o of order) out[o.i] = o.y;
    return out;
  }, [levels, g]);
  const end = data.path[data.path.length - 1];
  const up = end ? end.p50 >= data.now : true;
  const dirColor = up ? "#22c55e" : "#f43f5e";
  const median = data.path.map((p) => `${g.x(p.t)},${g.y(p.p50)}`).join(" ");
  const nowX = g.x(data.nowTime);

  // Hover over the projected part reads that step's range.
  const onMove = (clientX: number, rect: DOMRect) => {
    const px = ((clientX - rect.left) / rect.width) * W;
    if (px < nowX) { setHover(null); return; }
    let best = 0, bd = Infinity;
    data.path.forEach((p, i) => { const d = Math.abs(g.x(p.t) - px); if (d < bd) { bd = d; best = i; } });
    setHover(best);
  };
  const hp = hover != null ? data.path[hover] : null;
  const when = (sec: number) => {
    const d = new Date(sec * 1000);
    return data.tf === "1d" ? `${d.getMonth() + 1}/${d.getDate()}` : `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:00`;
  };
  const confCls = data.confLabel === "HIGH" ? "hi" : data.confLabel === "MEDIUM" ? "mid" : "lo";

  return (
    <div className="fc-card">
      <div className="fc-head">
        <b>{t("forecastChart.title", { coin: data.coin, horizon: t(`forecastChart.h.${data.horizon}`, { defaultValue: data.horizon }) })}</b>
        <span className={`fc-conf fc-conf--${confCls}`}>{t("forecastChart.confidence", { pct: data.confidence, label: t(`forecastChart.conf.${confCls}`) })}</span>
      </div>
      <div className="fc-sub">
        <span style={{ color: dirColor }}>{t("forecastChart.target", { price: fmt(end?.p50 ?? data.now) })} ({end ? `${((end.p50 / data.now - 1) * 100).toFixed(1)}%` : ""})</span>
        <span>{t("forecastChart.pUp", { pct: data.pUp })}</span>
        <span>{t("forecastChart.range", { lo: fmt(end?.p10 ?? data.now), hi: fmt(end?.p90 ?? data.now) })}</span>
      </div>
      <svg
        className="fc-svg" viewBox={`0 0 ${W} ${H}`} role="img"
        aria-label={t("forecastChart.aria", { coin: data.coin })}
        onMouseMove={(e) => onMove(e.clientX, e.currentTarget.getBoundingClientRect())}
        onMouseLeave={() => setHover(null)}
        onTouchStart={(e) => onMove(e.touches[0].clientX, e.currentTarget.getBoundingClientRect())}
        onTouchMove={(e) => onMove(e.touches[0].clientX, e.currentTarget.getBoundingClientRect())}
      >
        {/* price grid */}
        {[0.2, 0.5, 0.8].map((f) => {
          const p = g.lo + (g.hi - g.lo) * f;
          const clash = tagY.some((ty) => Math.abs(ty - g.y(p)) < 12);
          return (
            <g key={f}>
              <line x1={PAD_L} x2={W - PAD_R} y1={g.y(p)} y2={g.y(p)} className="fc-grid" />
              {!clash && <text x={W - PAD_R + 4} y={g.y(p) + 3} className="fc-axis">{fmt(p)}</text>}
            </g>
          );
        })}
        {/* forecast zone + bands */}
        <rect x={nowX} y={PAD_T} width={W - PAD_R - nowX} height={H - PAD_T - PAD_B} className="fc-zone" />
        <polygon points={g.band80} fill={dirColor} opacity={0.16} />
        <polygon points={g.band50} fill={dirColor} opacity={0.3} />
        {/* band edges, so the fan's top and bottom (P90 / P10) read clearly */}
        <polyline points={data.path.map((p) => `${g.x(p.t)},${g.y(p.p90)}`).join(" ")} fill="none" stroke={dirColor} strokeWidth={1} opacity={0.55} />
        <polyline points={data.path.map((p) => `${g.x(p.t)},${g.y(p.p10)}`).join(" ")} fill="none" stroke={dirColor} strokeWidth={1} opacity={0.55} />
        {/* candles */}
        {data.candles.map((c, i) => {
          const cx = g.x(c[0]), upc = c[4] >= c[1];
          return (
            <g key={i} className={upc ? "fc-up" : "fc-dn"}>
              <line x1={cx} x2={cx} y1={g.y(c[2])} y2={g.y(c[3])} />
              <rect x={cx - g.cw / 2} y={Math.min(g.y(c[1]), g.y(c[4]))} width={g.cw} height={Math.max(1, Math.abs(g.y(c[1]) - g.y(c[4])))} />
            </g>
          );
        })}
        {/* levels */}
        {levels.map((l, i) => {
          const band = l.kind === "band";
          const col = band ? dirColor : LEVEL_COLOR[l.kind];
          return (
            <g key={i}>
              {!band && <line x1={PAD_L} x2={W - PAD_R} y1={g.y(l.price)} y2={g.y(l.price)} stroke={col} strokeDasharray="4 3" strokeWidth={1} opacity={0.9} />}
              <rect x={W - PAD_R + 2} y={tagY[i] - 7} width={PAD_R - 3} height={14} rx={3} fill={band ? "transparent" : col} stroke={band ? col : "none"} />
              <text x={W - PAD_R + 5} y={tagY[i] + 3} className="fc-tag" style={band ? { fill: col } : undefined}>{fmt(l.price)}</text>
              <text x={W - PAD_R - 3} y={tagY[i] + (tagY[i] >= g.y(l.price) ? 10 : -3)} className="fc-lvl" fill={col} textAnchor="end">
                {band ? l.label : t(`forecastChart.level.${l.kind}`, { defaultValue: l.label })}
              </text>
            </g>
          );
        })}
        {/* median path + now marker */}
        <polyline points={median} fill="none" stroke={dirColor} strokeWidth={2} strokeDasharray="5 3" strokeLinecap="round" />
        <line x1={nowX} x2={nowX} y1={PAD_T} y2={H - PAD_B} className="fc-now" />
        <circle cx={nowX} cy={g.y(data.now)} r={3.2} fill="#fff" stroke={dirColor} strokeWidth={1.5} />
        {end && <circle cx={g.x(end.t)} cy={g.y(end.p50)} r={3.2} fill={dirColor} />}
        <text x={nowX - 3} y={H - 6} className="fc-axis" textAnchor="end">{t("forecastChart.now")}</text>
        {end && <text x={W - PAD_R - 2} y={H - 6} className="fc-axis" textAnchor="end">{when(end.t)}</text>}
        {/* hover read-out */}
        {hp && (
          <g>
            <line x1={g.x(hp.t)} x2={g.x(hp.t)} y1={PAD_T} y2={H - PAD_B} className="fc-cross" />
            <text x={Math.min(g.x(hp.t) + 4, W - PAD_R - 110)} y={PAD_T - 6} className="fc-read">
              {when(hp.t)} · {fmt(hp.p50)} ({fmt(hp.p10)}–{fmt(hp.p90)})
            </text>
          </g>
        )}
      </svg>
      <div className="fc-legend">
        <span><i className="fc-key fc-key--path" style={{ borderColor: dirColor }} />{t("forecastChart.legend.path")}</span>
        <span><i className="fc-key" style={{ background: dirColor, opacity: 0.35 }} />{t("forecastChart.legend.band50")}</span>
        <span><i className="fc-key" style={{ background: dirColor, opacity: 0.15 }} />{t("forecastChart.legend.band80")}</span>
      </div>
      <p className="fc-note">{t("forecastChart.note")}</p>
    </div>
  );
}
