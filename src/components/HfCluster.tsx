import { useTranslation } from "react-i18next";
import { useFlowDriver } from "../hooks/useFlowDriver";
import type { FlowDriver } from "../services/flowDriver";
import { HfStory } from "./HfStory";

// High-Frequency Chart, right column: "instrument cluster".
// - Big gauge: the 10-second live read (needle = momentum score).
// - Three small gauges: spot flow, perp flow and open interest over 1h.
// - Grid: momentum / spot flow / perp flow / leverage / bots across
//   10s · 1m (live trade stream, Binance spot) and 15m · 1h · 4h (OKX +
//   Binance + Coinbase via flowDriver). A cell with no source at that speed
//   shows "·" (perp flow and open interest have no per-second feed); bots
//   are only detected over the last minute, so longer windows show "—".

type Lvl = -2 | -1 | 0 | 1 | 2;
type Cell = { v: Lvl; tip: string; lev?: boolean } | "nodata" | "na";

export interface HfClusterProps {
  coin: string;
  read: { level: Lvl; score: number; chg10: number; delta10: number } | null;
  /** Last 60s of the live stream: price change %, buy / sell USD, 5s buckets. */
  flow: { chg: number; buy: number; sell: number; hist: { buy: number; sell: number }[] } | null;
  bot: { dir: "buy" | "sell" | "neutral"; strength: number; enough: boolean } | null;
  bot10: { b: number; s: number } | null;
  fmtSigned: (v: number) => string;
  fmtUsd: (v: number) => string;
  levelLabel: string;
}

const lvl = (x: number, lo: number, hi: number): Lvl => {
  const a = Math.abs(x);
  const m = a >= hi ? 2 : a >= lo ? 1 : 0;
  return (x < 0 ? -m : m) as Lvl;
};
const imbOf = (b: number, s: number) => (b + s > 0 ? (b - s) / (b + s) : 0);
const pct = (x: number, d = 2) => `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(x).toFixed(d)}%`;

// Momentum thresholds (price change %) per window.
const MOM: Record<number, [number, number]> = { 15: [0.25, 0.75], 60: [0.5, 1.5], 240: [1, 3] };
// Open-interest change % that counts as leverage opening / closing.
const LEV: Record<number, [number, number]> = { 15: [0.3, 1], 60: [0.6, 2], 240: [1.2, 4] };

function longCells(d: FlowDriver | null, w: 15 | 60 | 240) {
  if (!d) return { mom: "nodata", spot: "nodata", perp: "nodata", lev: "nodata" } as Record<string, Cell>;
  return {
    mom: { v: lvl(d.priceChgPct, ...MOM[w]), tip: pct(d.priceChgPct) },
    spot: { v: lvl(d.spot.imb, 0.05, 0.2), tip: `${(d.spot.imb * 100).toFixed(0)}%` },
    perp: { v: lvl(d.perp.imb, 0.05, 0.2), tip: `${(d.perp.imb * 100).toFixed(0)}%` },
    lev: { v: lvl(d.oiChgPct, ...LEV[w]), tip: `OI ${pct(d.oiChgPct)}`, lev: true },
  } as Record<string, Cell>;
}

// Semicircle point: angle in degrees (180 = left, 0 = right).
const pt = (cx: number, cy: number, r: number, deg: number) => {
  const a = (deg * Math.PI) / 180;
  return [cx + r * Math.cos(a), cy - r * Math.sin(a)] as const;
};
const arc = (cx: number, cy: number, r: number, from: number, to: number) => {
  const [x1, y1] = pt(cx, cy, r, from);
  const [x2, y2] = pt(cx, cy, r, to);
  return `M ${x1} ${y1} A ${r} ${r} 0 ${Math.abs(from - to) > 180 ? 1 : 0} 1 ${x2} ${y2}`;
};

function Mini({ frac, cls, label, value }: { frac: number; cls: string; label: string; value: string }) {
  const f = Math.max(0.02, Math.min(1, frac));
  return (
    <div className={`hfc-mini hfc-mini--${cls}`}>
      <svg viewBox="0 0 60 34" aria-hidden="true">
        <path d={arc(30, 30, 24, 180, 0)} className="hfc-mini-track" />
        <path d={arc(30, 30, 24, 180, 180 - 180 * f)} className="hfc-mini-fill" />
      </svg>
      <span className="hfc-mini-lbl">{label}</span>
      <b className="hfc-mini-val">{value}</b>
    </div>
  );
}

export function HfCluster({ coin, read, flow, bot, bot10, fmtSigned, fmtUsd, levelLabel }: HfClusterProps) {
  const { t } = useTranslation();
  const d15 = useFlowDriver(coin, 15).data;
  const d60 = useFlowDriver(coin, 60).data;
  const d240 = useFlowDriver(coin, 240).data;

  // ── Big gauge ──
  const score = read ? Math.max(-1, Math.min(1, read.score)) : 0;
  const tone = !read ? "neutral" : read.level > 0 ? "buy" : read.level < 0 ? "sell" : "neutral";
  const needle = pt(100, 100, 66, 90 - score * 90);

  // ── Grid ──
  const h = flow?.hist ?? [];
  const s10 = h.slice(-2).reduce((a, x) => ({ b: a.b + x.buy, s: a.s + x.sell }), { b: 0, s: 0 });
  const botCell = (b: number, s: number, tip: string): Cell =>
    b + s < 1 ? { v: 0, tip } : { v: lvl(imbOf(b, s), 0.2, 0.5), tip };
  const L15 = longCells(d15, 15), L60 = longCells(d60, 60), L240 = longCells(d240, 240);
  const rows: { key: string; cells: Cell[] }[] = [
    { key: "momentum", cells: [
      read ? { v: read.level, tip: pct(read.chg10, 3) } : "nodata",
      flow ? { v: lvl(flow.chg, 0.05, 0.15), tip: pct(flow.chg, 3) } : "nodata",
      L15.mom, L60.mom, L240.mom,
    ] },
    { key: "spot", cells: [
      flow ? { v: lvl(imbOf(s10.b, s10.s), 0.05, 0.2), tip: `${fmtSigned(s10.b - s10.s)}` } : "nodata",
      flow ? { v: lvl(imbOf(flow.buy, flow.sell), 0.05, 0.2), tip: `${fmtSigned(flow.buy - flow.sell)}` } : "nodata",
      L15.spot, L60.spot, L240.spot,
    ] },
    { key: "perp", cells: ["nodata", "nodata", L15.perp, L60.perp, L240.perp] },
    { key: "leverage", cells: ["nodata", "nodata", L15.lev, L60.lev, L240.lev] },
    { key: "bots", cells: [
      bot10 ? botCell(bot10.b, bot10.s, fmtSigned(bot10.b - bot10.s)) : "nodata",
      bot && bot.enough
        ? { v: (bot.dir === "neutral" ? 0 : (bot.dir === "buy" ? 1 : -1) * (bot.strength >= 50 ? 2 : 1)) as Lvl, tip: `${bot.strength}%` }
        : "nodata",
      "na", "na", "na",
    ] },
  ];

  const cellView = (c: Cell, i: number) => {
    if (c === "nodata") return <span key={i} className="hfc-cell hfc-cell--none" title={t("hfChart.cluster.noData")}>·</span>;
    if (c === "na") return <span key={i} className="hfc-cell hfc-cell--none" title={t("hfChart.cluster.na")}>—</span>;
    if (c.lev) {
      const txt = c.v === 0 ? "0" : c.v > 0 ? "↑".repeat(c.v) : "↓".repeat(-c.v);
      const cls = c.v > 0 ? ` hfc-cell--lev${c.v}` : c.v < 0 ? " hfc-cell--levdown" : "";
      return <span key={i} className={`hfc-cell${cls}`} title={c.tip}>{txt}</span>;
    }
    const cls = c.v > 0 ? ` hfc-cell--buy${c.v}` : c.v < 0 ? ` hfc-cell--sell${-c.v}` : "";
    return <span key={i} className={`hfc-cell${cls}`} title={c.tip}>{c.v > 0 ? `+${c.v}` : c.v < 0 ? `−${-c.v}` : "0"}</span>;
  };

  const oi = d60?.oiChgPct ?? null;
  return (
    <div className="hfc">
      <div className={`hfc-gauge hfc-gauge--${tone}`}>
        <svg viewBox="0 0 200 116" aria-hidden="true">
          <path d={arc(100, 100, 82, 180, 0)} className="hfc-track" />
          <path d={arc(100, 100, 82, 180, 118)} className="hfc-zone hfc-zone--sell" />
          <path d={arc(100, 100, 82, 62, 0)} className="hfc-zone hfc-zone--buy" />
          {[135, 90, 45].map((a) => {
            const [x1, y1] = pt(100, 100, 92, a);
            const [x2, y2] = pt(100, 100, 100, a);
            return <line key={a} x1={x1} y1={y1} x2={x2} y2={y2} className="hfc-tick" />;
          })}
          <line x1={100} y1={100} x2={needle[0]} y2={needle[1]} className="hfc-needle" />
          <circle cx={100} cy={100} r={6} className="hfc-hub" />
        </svg>
        <div className="hfc-ends" aria-hidden="true"><span>{t("hfChart.cluster.sell")}</span><span>{t("hfChart.cluster.buy")}</span></div>
        {read ? (
          <>
            <b className="hfc-verdict">{levelLabel}</b>
            <span className="hfc-sub">{pct(read.chg10, 3)} · Δ {fmtSigned(read.delta10)} · 10s</span>
          </>
        ) : <span className="hfc-sub">{t("hfChart.bot.collecting")}</span>}
      </div>

      <div className="hfc-minis">
        <Mini cls="spot" label={t("hfChart.cluster.spot")} frac={d60 ? (d60.spot.imb + 1) / 2 : 0} value={d60 ? fmtSigned(d60.spot.cvd) : "—"} />
        <Mini cls="perp" label={t("hfChart.cluster.perps")} frac={d60 ? (d60.perp.imb + 1) / 2 : 0} value={d60 ? fmtSigned(d60.perp.cvd) : "—"} />
        <Mini cls="oi" label={t("hfChart.cluster.oi")} frac={oi === null ? 0 : Math.abs(oi) / 5} value={oi === null ? "—" : pct(oi)} />
      </div>
      <span className="hfc-minis-cap">{t("hfChart.cluster.minisWindow")}</span>

      <div className="hfc-grid" role="table" aria-label={t("hfChart.cluster.gridLabel")}>
        <span className="hfc-corner" />
        {["10s", "1m", "15m", "1h", "4h"].map((w) => <span key={w} className="hfc-col">{w}</span>)}
        {rows.map((r) => (
          <div key={r.key} className="hfc-row" role="row">
            <span className="hfc-rowlbl">{t(`hfChart.cluster.rows.${r.key}`)}</span>
            {r.cells.map(cellView)}
          </div>
        ))}
      </div>
      <div className="hfc-legend">
        <span><i className="hfc-key hfc-key--buy" />{t("hfChart.cluster.legend.buy")}</span>
        <span><i className="hfc-key hfc-key--sell" />{t("hfChart.cluster.legend.sell")}</span>
        <span><i className="hfc-key hfc-key--lev" />{t("hfChart.cluster.legend.lev")}</span>
      </div>
      <HfStory d={d60} level={read ? read.level : null} bot={bot} fmtUsd={fmtUsd} />
    </div>
  );
}
