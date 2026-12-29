// "Compact" view (phones / iPhone Duo folded) — Advance Chart (☰ Menu /
// its bottom sheet) and the coin page (Chart tools → Compact view).
// A calm, glanceable price screen instead of the full trading chart:
//   • coin name, big live price, change over the picked range (↗/↘)
//   • coin icon + 24h volume on the right
//   • a line (or candles) with a dotted fill, a dashed closing line at the
//     range's start price, a dotted line + tag at the live price
//   • ranges: Now (PRO, 1-second data) · 1H · 24H · 1W · 1M · 1Y, then ⚙
//     → "Chart display" sheet: Line/Candles, Y-axis on/off, Price/Mcap,
//     Closing line, Reset. Remembered.
//   • touch / hover to scrub — the header shows that point's value and time.
// Drawn as plain SVG (no chart library).
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { coinglass, COINS, fetchCoin24hTickers, type CoinSymbol } from "../services/coinglass";
import { fetchCoinMeta } from "../services/coinMeta";
import { BottomSheet } from "./BottomSheet";
import "../styles/CompactChart.css";

type Range = "now" | "1h" | "24h" | "1w" | "1m" | "1y";
// [candle interval, seconds of history]
const RANGES: Record<Range, ["1sec" | "1min" | "15min" | "1h" | "4h" | "1day", number]> = {
  now: ["1sec", 300],
  "1h": ["1min", 3600],
  "24h": ["15min", 86400],
  "1w": ["1h", 7 * 86400],
  "1m": ["4h", 30 * 86400],
  "1y": ["1day", 365 * 86400],
};
const RANGE_ORDER: Range[] = ["now", "1h", "24h", "1w", "1m", "1y"];
const RANGE_KEY = "compactChart.range";

interface Display { type: "line" | "candles"; yAxis: boolean; scale: "price" | "mcap"; closeLine: boolean }
const DEFAULT_DISPLAY: Display = { type: "line", yAxis: true, scale: "price", closeLine: true };
const DISPLAY_KEY = "compactChart.display";

interface Props {
  coin: CoinSymbol;
  name: string;
  glyph: string;
  color: string;
  theme: "dark" | "light";
  /** "Now" (1-second data) is PRO; free users get the upgrade instead. */
  isPaid?: boolean;
  onUpgrade?: () => void;
  /** Coin page: shown in a bottom sheet (no Menu-button corner to dodge),
      and keeps its taps away from the chart's own gestures. */
  inline?: boolean;
}

interface Pt { t: number; o: number; h: number; l: number; p: number }

const fmtMoney = (v: number) => {
  const a = Math.abs(v);
  if (a >= 1e12) return `$${(v / 1e12).toFixed(2)}T`;
  if (a >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `$${(v / 1e6).toFixed(2)}M`;
  return "$" + v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: a >= 1 ? 2 : 6 });
};
const fmtVol = (v: number) =>
  v >= 1e9 ? `$${(v / 1e9).toFixed(1)}B` : v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `$${(v / 1e3).toFixed(1)}K` : `$${v.toFixed(0)}`;

export function CompactChart({ coin, name, glyph, color, theme, isPaid, onUpgrade, inline }: Props) {
  const { t, i18n } = useTranslation();
  const [range, setRange] = useState<Range>(() => {
    try {
      const r = localStorage.getItem(RANGE_KEY) as Range | null;
      return r && r in RANGES && (r !== "now" || isPaid) ? r : "24h";
    } catch { return "24h"; }
  });
  const [display, setDisplayState] = useState<Display>(() => {
    try { return { ...DEFAULT_DISPLAY, ...JSON.parse(localStorage.getItem(DISPLAY_KEY) || "{}") }; } catch { return DEFAULT_DISPLAY; }
  });
  const setDisplay = (patch: Partial<Display> | null) => {
    setDisplayState((d) => {
      const next = patch ? { ...d, ...patch } : DEFAULT_DISPLAY;
      try { localStorage.setItem(DISPLAY_KEY, JSON.stringify(next)); } catch { /* private mode */ }
      return next;
    });
  };
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [pts, setPts] = useState<Pt[]>([]);
  const [live, setLive] = useState<number | null>(null);
  const [vol24, setVol24] = useState<number | null>(null);
  const [supply, setSupply] = useState<number | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 360, h: 320 });

  // Lost PRO (or a stale saved range) → back to 24H.
  useEffect(() => { if (range === "now" && !isPaid) setRange("24h"); }, [range, isPaid]);

  // History for the picked range ("Now" refreshes every 2s).
  useEffect(() => {
    let cancelled = false;
    setPts([]);
    const [iv, span] = RANGES[range];
    const pull = () => coinglass.getHistoricalCandles(iv, coin, span).then((cs) => {
      if (cancelled) return;
      const now = Date.now() / 1000;
      const list = cs
        .map((c) => ({ t: c.time > 1e12 ? c.time / 1000 : c.time, o: c.open, h: c.high, l: c.low, p: c.close }))
        .filter((c) => c.t >= now - span - 60 && Number.isFinite(c.p) && c.p > 0);
      setPts(list);
    }).catch(() => { /* keep what we have */ });
    pull();
    const id = range === "now" ? window.setInterval(pull, 2000) : 0;
    return () => { cancelled = true; if (id) window.clearInterval(id); };
  }, [coin, range]);

  // Live price (every 5s) + 24h volume (shared, cached ticker map).
  useEffect(() => {
    let cancelled = false;
    setLive(null);
    const pull = () => coinglass.getLatestCandles(coin, "1min", 1).then((cs) => {
      const last = cs[cs.length - 1];
      if (!cancelled && last) setLive(last.close);
    }).catch(() => {});
    pull();
    const id = window.setInterval(pull, 5000);
    fetchCoin24hTickers(COINS).then((m) => { if (!cancelled) setVol24(m.get(coin)?.quoteVolume ?? null); }).catch(() => {});
    return () => { cancelled = true; window.clearInterval(id); };
  }, [coin]);

  // Circulating supply, for the Mcap scale.
  useEffect(() => {
    let cancelled = false;
    setSupply(null);
    fetchCoinMeta(coin).then((m) => { if (!cancelled) setSupply(m?.circulatingSupply ?? null); }).catch(() => {});
    return () => { cancelled = true; };
  }, [coin]);

  // Chart box size.
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  // Series with the live price as the last point (not for "Now": its
  // 1-second data is already live).
  const series = useMemo(() => {
    if (!pts.length || live == null || range === "now") return pts;
    const lastPt = pts[pts.length - 1];
    return [...pts.slice(0, -1), { ...lastPt, t: Date.now() / 1000, p: live, h: Math.max(lastPt.h, live), l: Math.min(lastPt.l, live) }];
  }, [pts, live, range]);

  // Price or market cap (price × circulating supply).
  const mcap = display.scale === "mcap" && supply != null && supply > 0;
  const k = mcap ? (supply as number) : 1;
  const candles = display.type === "candles";

  const AXIS_W = display.yAxis ? 78 : 0;
  const PAD_T = 18, PAD_B = 14;
  const geo = useMemo(() => {
    if (series.length < 2) return null;
    const plotW = Math.max(40, size.w - AXIS_W - (display.yAxis ? 0 : 8));
    const plotH = Math.max(40, size.h - PAD_T - PAD_B);
    let lo = Infinity, hi = -Infinity;
    for (const s of series) {
      const a = candles ? s.l : s.p, b = candles ? s.h : s.p;
      if (a < lo) lo = a; if (b > hi) hi = b;
    }
    if (hi === lo) { hi += hi * 0.001 || 1; lo -= lo * 0.001 || 1; }
    const t0 = series[0].t, t1 = series[series.length - 1].t;
    const x = (tt: number) => ((tt - t0) / Math.max(1, t1 - t0)) * plotW;
    const y = (p: number) => PAD_T + (1 - (p - lo) / (hi - lo)) * plotH;
    const line = series.map((s, i) => `${i ? "L" : "M"}${x(s.t).toFixed(1)},${y(s.p).toFixed(1)}`).join("");
    const area = `${line}L${x(t1).toFixed(1)},${(PAD_T + plotH).toFixed(1)}L0,${(PAD_T + plotH).toFixed(1)}Z`;
    const ticks = [0, 1 / 3, 2 / 3, 1].map((f) => hi - (hi - lo) * f);
    const bodyW = Math.max(1, Math.min(10, (plotW / series.length) * 0.65));
    return { plotW, plotH, lo, hi, x, y, line, area, ticks, t0, t1, bodyW };
  }, [series, size, AXIS_W, candles, display.yAxis]);

  const first = series[0]?.o ?? series[0]?.p ?? null;
  const last = series[series.length - 1]?.p ?? live;
  const shownIdx = hover ?? (series.length ? series.length - 1 : null);
  const shown = shownIdx != null ? series[shownIdx] : null;
  const price = shown?.p ?? live;
  const diff = price != null && first != null ? price - first : null;
  const pct = diff != null && first ? (diff / first) * 100 : null;
  const up = (last ?? 0) >= (first ?? 0);
  const tone = up ? "up" : "down";

  const onMove = (clientX: number) => {
    const el = boxRef.current;
    if (!el || !geo) return;
    const rx = clientX - el.getBoundingClientRect().left;
    const tt = geo.t0 + (Math.min(Math.max(rx, 0), geo.plotW) / geo.plotW) * (geo.t1 - geo.t0);
    let best = 0, bd = Infinity;
    for (let i = 0; i < series.length; i++) { const d = Math.abs(series[i].t - tt); if (d < bd) { bd = d; best = i; } }
    setHover(best);
  };

  const hoverTime = hover != null && shown
    ? new Date(shown.t * 1000).toLocaleString(i18n.language, range === "1y" || range === "1m"
      ? { month: "short", day: "numeric", year: range === "1y" ? "numeric" : undefined }
      : range === "now"
        ? { hour: "numeric", minute: "2-digit", second: "2-digit" }
        : { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
    : null;

  const pickRange = (r: Range) => {
    if (r === "now" && !isPaid) { onUpgrade?.(); return; }
    setHover(null);
    setRange(r);
    try { localStorage.setItem(RANGE_KEY, r); } catch { /* private mode */ }
  };

  const dotId = `cc-dots-${theme}${inline ? "-i" : ""}`;
  const stop = inline ? (e: { stopPropagation: () => void }) => e.stopPropagation() : undefined;

  return (
    <div
      className={`cc cc--${theme} cc--${tone}${inline ? " cc--inline" : ""}`}
      // Inline: the chart box's own handlers (↺ / double-tap → Advance
      // Chart) must not fire from taps on this view.
      onPointerDown={stop}
      onClick={stop}
      onDoubleClick={stop}
      onTouchEnd={stop}
    >
      <div className="cc-head">
        <div className="cc-head-main">
          <div className="cc-name">{name}</div>
          <div className="cc-price">{price != null ? fmtMoney(price * k) : "—"}</div>
          <div className={`cc-change cc-change--${diff != null && diff < 0 ? "down" : "up"}`}>
            {diff != null && pct != null ? (
              <>
                <span aria-hidden="true">{diff < 0 ? "↘" : "↗"}</span>{" "}
                {fmtMoney(Math.abs(diff) * k)} ({Math.abs(pct).toFixed(2)}%)
              </>
            ) : " "}
            {hoverTime && <span className="cc-when"> · {hoverTime}</span>}
          </div>
        </div>
        <div className="cc-head-side">
          <span className="cc-icon" style={{ background: color }} aria-hidden="true">{glyph}</span>
          <span className="cc-vol-label">{t("priceChart.compact.vol24")}</span>
          <span className="cc-vol">{vol24 != null ? fmtVol(vol24) : "—"}</span>
        </div>
      </div>

      <div
        ref={boxRef}
        className="cc-chart"
        onPointerMove={(e) => onMove(e.clientX)}
        onPointerDown={(e) => onMove(e.clientX)}
        onPointerLeave={() => setHover(null)}
        onPointerUp={(e) => { if (e.pointerType !== "mouse") setHover(null); }}
        onPointerCancel={() => setHover(null)}
      >
        {geo ? (
          <svg width={size.w} height={size.h} className="cc-svg" aria-hidden="true">
            <defs>
              <pattern id={dotId} width="7" height="7" patternUnits="userSpaceOnUse">
                <circle cx="1.5" cy="1.5" r="1.1" className="cc-dot" />
              </pattern>
              <linearGradient id={`${dotId}-fade`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor="#fff" stopOpacity="1" />
                <stop offset="1" stopColor="#fff" stopOpacity="0.15" />
              </linearGradient>
              <mask id={`${dotId}-mask`}>
                <rect x="0" y="0" width={geo.plotW} height={size.h} fill={`url(#${dotId}-fade)`} />
              </mask>
            </defs>
            {candles ? (
              // Candles: wick + body per point, green up / red down.
              series.map((s, i) => {
                const cx = geo.x(s.t);
                const upC = s.p >= s.o;
                const yo = geo.y(s.o), yc = geo.y(s.p);
                return (
                  <g key={i} className={upC ? "cc-c-up" : "cc-c-down"}>
                    <line x1={cx} x2={cx} y1={geo.y(s.h)} y2={geo.y(s.l)} className="cc-wick" />
                    <rect x={cx - geo.bodyW / 2} y={Math.min(yo, yc)} width={geo.bodyW} height={Math.max(1, Math.abs(yc - yo))} className="cc-body" />
                  </g>
                );
              })
            ) : (
              <>
                {/* Dotted fill under the line. */}
                <path d={geo.area} fill={`url(#${dotId})`} mask={`url(#${dotId}-mask)`} />
                <path d={geo.line} className="cc-line" fill="none" />
              </>
            )}
            {/* Closing line: the range's starting price, dashed. */}
            {display.closeLine && first != null && (
              <>
                <line x1="0" x2={geo.plotW} y1={geo.y(first)} y2={geo.y(first)} className="cc-hi" />
                {display.yAxis && (
                  <text x={size.w - 6} y={geo.y(first) + 5} textAnchor="end" className="cc-axis">{fmtMoney(first * k)}</text>
                )}
              </>
            )}
            {/* Live price: dotted across + dot + tag. */}
            {last != null && (
              <>
                <line x1="0" x2={geo.plotW} y1={geo.y(last)} y2={geo.y(last)} className="cc-live" />
                {!candles && <circle cx={geo.x(geo.t1)} cy={geo.y(last)} r="5" className="cc-live-dot" />}
              </>
            )}
            {display.yAxis && geo.ticks.map((v, i) => (
              <text key={i} x={size.w - 6} y={geo.y(v) + 5} textAnchor="end" className="cc-axis">{fmtMoney(v * k)}</text>
            ))}
            {display.yAxis && last != null && (
              <g transform={`translate(${geo.plotW + 2}, ${geo.y(last) - 13})`}>
                <rect width={AXIS_W - 4} height="26" rx="4" className="cc-tag" />
                <text x={(AXIS_W - 4) / 2} y="18" textAnchor="middle" className="cc-tag-text">{fmtMoney(last * k)}</text>
              </g>
            )}
            {/* Scrub cursor. */}
            {hover != null && shown && (
              <>
                <line x1={geo.x(shown.t)} x2={geo.x(shown.t)} y1={PAD_T} y2={PAD_T + geo.plotH} className="cc-cursor" />
                <circle cx={geo.x(shown.t)} cy={geo.y(shown.p)} r="5" className="cc-live-dot" />
              </>
            )}
          </svg>
        ) : (
          <div className="cc-loading">{t("priceChart.compact.loading")}</div>
        )}
      </div>

      <div className="cc-ranges" role="tablist" aria-label={t("priceChart.compact.range")}>
        {RANGE_ORDER.map((r) => (
          <button
            key={r}
            type="button"
            role="tab"
            aria-selected={range === r}
            className={`cc-range${range === r ? " cc-range--on" : ""}`}
            onClick={() => pickRange(r)}
          >
            {t(`priceChart.compact.r.${r}`)}
            {r === "now" && !isPaid && <span className="cc-range-pro">PRO</span>}
          </button>
        ))}
        <button
          type="button"
          className="cc-range cc-range--gear"
          aria-label={t("priceChart.compact.settings")}
          onClick={() => setSettingsOpen(true)}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
        </button>
      </div>

      {settingsOpen && (
        <BottomSheet
          open
          onClose={() => setSettingsOpen(false)}
          title={<>{t("priceChart.compact.display")}</>}
          ariaLabel={t("priceChart.compact.display")}
          className="ccd-sheet"
        >
          <div className="ccd">
            <div className="ccd-label">{t("priceChart.compact.type")}</div>
            <div className="ccd-types">
              {(["line", "candles"] as const).map((ty) => (
                <button
                  key={ty}
                  type="button"
                  className={`ccd-type${display.type === ty ? " ccd-type--on" : ""}`}
                  onClick={() => setDisplay({ type: ty })}
                >
                  {ty === "line" ? (
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 15l5-5 4 4 8-8" /><path d="M3 20h18" /></svg>
                  ) : (
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M7 4v16M17 4v16" /><rect x="5" y="8" width="4" height="7" rx="1" fill="currentColor" /><rect x="15" y="6" width="4" height="6" rx="1" fill="currentColor" /></svg>
                  )}
                  {t(`priceChart.compact.${ty}`)}
                </button>
              ))}
            </div>

            <div className="ccd-label">{t("priceChart.compact.yAxis")}</div>
            <button type="button" className="ccd-row" role="switch" aria-checked={display.yAxis} onClick={() => setDisplay({ yAxis: !display.yAxis })}>
              <span>{t("priceChart.compact.showY")}</span>
              <span className={`cts-switch${display.yAxis ? " cts-switch--on" : ""}`} aria-hidden="true"><i /></span>
            </button>
            <div className="ccd-seg" role="tablist">
              {(["price", "mcap"] as const).map((sc) => (
                <button
                  key={sc}
                  type="button"
                  role="tab"
                  aria-selected={display.scale === sc}
                  disabled={sc === "mcap" && !(supply && supply > 0)}
                  className={`ccd-seg-btn${display.scale === sc ? " ccd-seg-btn--on" : ""}`}
                  onClick={() => setDisplay({ scale: sc })}
                >
                  {t(`priceChart.compact.${sc}`)}
                </button>
              ))}
            </div>

            <div className="ccd-label">{t("priceChart.compact.overlays")}</div>
            <button type="button" className="ccd-row" role="switch" aria-checked={display.closeLine} onClick={() => setDisplay({ closeLine: !display.closeLine })}>
              <span>{t("priceChart.compact.closeLine")}</span>
              <span className={`cts-switch${display.closeLine ? " cts-switch--on" : ""}`} aria-hidden="true"><i /></span>
            </button>

            <button type="button" className="ccd-reset" onClick={() => setDisplay(null)}>
              {t("priceChart.compact.reset")}
            </button>
          </div>
        </BottomSheet>
      )}
    </div>
  );
}
