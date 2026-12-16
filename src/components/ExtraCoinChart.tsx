// Coin page, large desktops: an extra coin chart shown beside the main one
// (up to 2 extras — see App.tsx's extraChartCoins). Deliberately light: its
// own coin, interval, candles + volume, refreshed every 15s — none of the
// main chart's ProVision / alerts / drawing machinery.
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  createChart, CandlestickSeries, HistogramSeries, ColorType, CrosshairMode,
  type IChartApi, type ISeriesApi, type UTCTimestamp,
} from "lightweight-charts";
import { createPortal } from "react-dom";
import { coinglass, type CandleDataPoint } from "../services/coinglass";
import { TV_MAIN_INTERVALS, TV_MENU_INTERVALS, TV_INTERVAL_NAME, PRO_INTERVALS, DESK_IV_LABEL, formatLivePrice, makeFakeFirstLoadCandles, readChartCandleCache, writeChartCandleCache, type TimeInterval } from "./PriceChart";
import { useAIQuota } from "../hooks/useAIQuota";
import { useChartIndicators, useIndicatorSelection } from "../hooks/useChartIndicators";
import { IndicatorPicker } from "./IndicatorPicker";
import { chartDndProps, type ChartDnd } from "./chartDnd";
import "../styles/ExtraCoinChart.css";

// Same intervals as the main chart: three buttons, the rest in a dropdown
// whose button shows the picked one (1D by default).
type Iv = TimeInterval;
const SHOWN = TV_MAIN_INTERVALS;
const MENU: Iv[] = TV_MENU_INTERVALS;
const ALL_IVS = new Set<Iv>([...SHOWN, ...MENU]);

const UP = "#089981";
const DOWN = "#f23645";
const LS_IV = "extraChartInterval";

const fmt = (n: number) =>
  n.toLocaleString("en-US", { minimumFractionDigits: n >= 1 ? 2 : 4, maximumFractionDigits: n >= 1 ? 2 : 6 });

export function ExtraCoinChart({ slot, coin, theme, icon, iconColor, onPickCoin, onClose, onOpenUpgrade, onOpenAdvance, dnd, showAskAgent }: {
  /** Advance Chart grid: an "Ask Agent ready" button that sends this chart. */
  showAskAgent?: boolean;
  /** Which extra chart this is (0 or 1) — its indicators are saved per slot. */
  slot: number;
  coin: string;
  theme: "dark" | "light";
  icon?: string;
  iconColor?: string;
  onPickCoin: (anchor: HTMLElement) => void;
  onClose: () => void;
  /** Pro-only intervals (1s, All) for free users. */
  onOpenUpgrade?: () => void;
  /** Double-click on the chart: open this coin on the Advance Chart page. */
  onOpenAdvance?: () => void;
  /** Drag the header onto another chart to swap places. */
  dnd?: ChartDnd;
}) {
  const dndP = chartDndProps(dnd);
  const { t } = useTranslation();
  const { isPaid } = useAIQuota();
  // Interval dropdown, portaled (the header scrolls sideways, which would
  // clip a dropdown inside it).
  const [menuPos, setMenuPos] = useState<{ top: number; left: number } | null>(null);
  useEffect(() => {
    if (!menuPos) return;
    const close = () => setMenuPos(null);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => { window.removeEventListener("scroll", close, true); window.removeEventListener("resize", close); };
  }, [menuPos]);
  // Indicators: the main chart's full catalog and picker, with this chart's
  // own selection (saved per extra-chart slot).
  const [indOpen, setIndOpen] = useState(false);
  const [libInds, toggleLibInd] = useIndicatorSelection(`extra-chart:${slot}`);
  const dataRef = useRef<CandleDataPoint[]>([]);
  // The live chart + candle series as state, so the indicator hook rebuilds
  // when the chart is (re)created.
  const [chartObj, setChartObj] = useState<IChartApi | null>(null);
  const [mainSeries, setMainSeries] = useState<ISeriesApi<"Candlestick"> | null>(null);
  useChartIndicators({
    chart: chartObj,
    mainSeries,
    getCandles: () => dataRef.current.map((c) => ({ time: c.time, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume ?? 0 })),
    enabled: libInds,
    isDark: theme === "dark",
  });
  const boxRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const volRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  const [iv, setIv] = useState<Iv>(() => {
    // Each extra chart keeps its own interval (per slot); falls back to the
    // old shared key once. Pro-only 1s / All aren't restored.
    try {
      const s = (localStorage.getItem(`${LS_IV}:${slot}`) ?? localStorage.getItem(LS_IV)) as Iv | null;
      return s && s !== "all" && ALL_IVS.has(s) && !PRO_INTERVALS.has(s) ? s : "1day";
    } catch { return "1day"; }
  });
  // The dropdown's own button shows the interval only when it isn't one of
  // the row buttons (e.g. 4h).
  const ddIv: Iv | null = SHOWN.includes(iv) ? null : iv;
  const pickIv = (x: Iv) => {
    setMenuPos(null);
    if (PRO_INTERVALS.has(x) && !isPaid) { onOpenUpgrade?.(); return; }
    setIv(x);
    try { localStorage.setItem(`${LS_IV}:${slot}`, x); } catch { /* ignore */ }
  };
  const [loading, setLoading] = useState(true);
  // ↺ reset view (like the main chart): shown after the user drags / zooms.
  const [viewMoved, setViewMoved] = useState(false);
  const countRef = useRef(0);
  const resetView = () => {
    const chart = chartRef.current;
    if (chart) {
      const n = countRef.current;
      chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - 90), to: n + 4 });
      chart.priceScale("right").applyOptions({ autoScale: true });
    }
    setViewMoved(false);
  };
  const dark = theme === "dark";
  // OHLC line, written to the DOM directly (fires on every mouse move).
  const ohlcRef = useRef<HTMLDivElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  // Current price, shown next to the coin picker.
  const [lastPrice, setLastPrice] = useState<number | null>(null);
  type Ohlc = { open: number; high: number; low: number; close: number };
  const lastCandleRef = useRef<Ohlc | null>(null);
  const renderOhlc = (d: Ohlc | null) => {
    const el = ohlcRef.current;
    if (!el || !d) return;
    const chg = d.close - d.open;
    const pct = d.open ? (chg / d.open) * 100 : 0;
    const cls = chg >= 0 ? "up" : "dn";
    el.innerHTML =
      `<span>${t("priceChart.ohlc.o")}</span><b class="${cls}">${fmt(d.open)}</b><span>${t("priceChart.ohlc.h")}</span><b class="${cls}">${fmt(d.high)}</b>` +
      `<span>${t("priceChart.ohlc.l")}</span><b class="${cls}">${fmt(d.low)}</b><span>${t("priceChart.ohlc.c")}</span><b class="${cls}">${fmt(d.close)}</b>` +
      `<b class="${cls}">${chg >= 0 ? "" : "−"}${fmt(Math.abs(chg))} (${chg >= 0 ? "+" : "−"}${Math.abs(pct).toFixed(2)}%)</b>`;
  };

  // Chart instance (rebuilt on theme change).
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const chart = createChart(el, {
      width: el.clientWidth,
      height: el.clientHeight,
      layout: {
        background: { type: ColorType.Solid, color: "transparent" },
        textColor: dark ? "rgba(255,255,255,0.55)" : "rgba(15,23,42,0.6)",
        fontSize: 11,
        attributionLogo: false,
      },
      grid: {
        vertLines: { color: dark ? "rgba(255,255,255,0.04)" : "rgba(15,23,42,0.05)" },
        horzLines: { color: dark ? "rgba(255,255,255,0.04)" : "rgba(15,23,42,0.05)" },
      },
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.1, bottom: 0.22 } },
      timeScale: { borderVisible: false, timeVisible: true, secondsVisible: false, rightOffset: 4 },
      crosshair: { mode: CrosshairMode.Normal },
    });
    const candles = chart.addSeries(CandlestickSeries, {
      upColor: UP, downColor: DOWN, borderUpColor: UP, borderDownColor: DOWN, wickUpColor: UP, wickDownColor: DOWN,
    });
    const vol = chart.addSeries(HistogramSeries, { priceScaleId: "vol", priceFormat: { type: "volume" }, lastValueVisible: false, priceLineVisible: false });
    chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    chartRef.current = chart; candleRef.current = candles; volRef.current = vol;
    // O H L C + change (like the main chart): hovered candle, else the latest.
    chart.subscribeCrosshairMove((param) => {
      const d = param.seriesData.get(candles) as { open?: number; high?: number; low?: number; close?: number } | undefined;
      if (d && d.open != null && d.high != null && d.low != null && d.close != null) {
        renderOhlc({ open: d.open, high: d.high, low: d.low, close: d.close });
      } else {
        renderOhlc(lastCandleRef.current);
      }
      // Date + price bubble beside the cursor (the main chart's).
      const tip = tipRef.current;
      if (!tip) return;
      if (!param.point || !d || d.close == null || param.point.x < 0 || param.point.x > el.clientWidth || param.point.y < 0 || param.point.y > el.clientHeight) {
        tip.style.opacity = "0";
        return;
      }
      tip.querySelector(".chart-crosshair-tooltip-date")!.textContent =
        new Date((param.time as number) * 1000).toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric" });
      tip.querySelector(".chart-crosshair-tooltip-price")!.textContent = formatLivePrice(d.close);
      const w = 150;
      let left = param.point.x + 14;
      if (left + w > el.clientWidth) left = param.point.x - w - 14;
      let top = param.point.y - 44;
      if (top < 0) top = param.point.y + 14;
      tip.style.left = `${left}px`;
      tip.style.top = `${top}px`;
      tip.style.opacity = "1";
    });
    const ro = new ResizeObserver(() => chart.applyOptions({ width: el.clientWidth, height: el.clientHeight }));
    ro.observe(el);
    setChartObj(chart); setMainSeries(candles);
    return () => { ro.disconnect(); setChartObj(null); setMainSeries(null); chart.remove(); chartRef.current = null; candleRef.current = null; volRef.current = null; };
  }, [dark]);

  // Data: load on coin / interval change, then refresh every 15s.
  useEffect(() => {
    let alive = true;
    let first = true;
    setLoading(true);
    // Loading works exactly like the main chart's: blurred behind the pill,
    // the candles last saved for this coin + interval (same cache the main
    // chart uses), else the shared placeholder — at the normal zoom.
    if (candleRef.current && volRef.current) {
      const back = readChartCandleCache(coin, iv) ?? makeFakeFirstLoadCandles();
      candleRef.current.setData(back.map((c) => ({ time: c.time as UTCTimestamp, open: c.open, high: c.high, low: c.low, close: c.close })));
      volRef.current.setData(back.map((c) => ({ time: c.time as UTCTimestamp, value: c.volume ?? 0, color: c.close >= c.open ? `${UP}55` : `${DOWN}55` })));
      const n = back.length;
      chartRef.current?.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - 90), to: n + 4 });
    }
    const load = () => coinglass.getHistoricalCandles(iv, coin).then((cs: CandleDataPoint[]) => {
      if (!alive || !candleRef.current || !volRef.current || !cs.length) return;
      const data = cs.slice(-500);
      countRef.current = data.length;
      dataRef.current = data;
      // Saved for the next load's blurred backdrop (shared with the main chart).
      writeChartCandleCache(coin, iv, data);
      candleRef.current.setData(data.map((c) => ({ time: c.time as UTCTimestamp, open: c.open, high: c.high, low: c.low, close: c.close })));
      volRef.current.setData(data.map((c) => ({
        time: c.time as UTCTimestamp,
        value: c.volume ?? 0,
        color: c.close >= c.open ? `${UP}55` : `${DOWN}55`,
      })));
      if (first) {
        first = false;
        setViewMoved(false);
        const n = data.length;
        chartRef.current?.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - 90), to: n + 4 });
      }
      const lastC = data[data.length - 1];
      lastCandleRef.current = { open: lastC.open, high: lastC.high, low: lastC.low, close: lastC.close };
      renderOhlc(lastCandleRef.current);
      setLastPrice(lastC.close);
      setLoading(false);
    }).catch(() => { if (alive) setLoading(false); });
    load();
    const id = window.setInterval(() => { if (!document.hidden) load(); }, 15_000);
    return () => { alive = false; window.clearInterval(id); };
  }, [coin, iv, dark]);

  return (
    <div className={`xcc${dndP.cls}`} {...dndP.box}>
      <div className="xcc-head" {...dndP.head}>
        <button type="button" className="xcc-coin" onClick={(e) => onPickCoin(e.currentTarget)}>
          <span className="xcc-coin-ic" style={{ background: iconColor ?? "#64748b" }}>{icon ?? coin[0]}</span>
          {coin}USD
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9" /></svg>
        </button>
        {lastPrice != null && <span className="xcc-price">{formatLivePrice(lastPrice)}</span>}
        <button type="button" className={`xcc-ind${indOpen ? " xcc-ind--on" : ""}`} onClick={() => setIndOpen(true)}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 20h18" /><path d="M5 16l4-5 4 3 6-8" /><path d="M6 20v-3M10 20v-5M14 20v-4M18 20v-7" opacity="0.5" /></svg>
          {t("chartBar.indicators", "Indicators")}
          {libInds.length > 0 && <span className="xcc-ind-count">{libInds.length}</span>}
        </button>
        <IndicatorPicker
          open={indOpen}
          onClose={() => setIndOpen(false)}
          enabled={libInds}
          onToggle={toggleLibInd}
          isPaid={isPaid}
          onUpgrade={() => { setIndOpen(false); onOpenUpgrade?.(); }}
        />
        <span className="xcc-ivs">
          {SHOWN.map((x) => (
            <button key={x} type="button" className={`xcc-iv${iv === x ? " xcc-iv--on" : ""}`} onClick={() => pickIv(x)}>
              {DESK_IV_LABEL(x)}
            </button>
          ))}
          <button
            type="button"
            className={`xcc-iv xcc-iv--dd${ddIv ? " xcc-iv--on" : ""}`}
            aria-expanded={!!menuPos}
            onClick={(e) => {
              if (menuPos) { setMenuPos(null); return; }
              const r = e.currentTarget.getBoundingClientRect();
              setMenuPos({ top: r.bottom + 6, left: r.left + r.width / 2 });
            }}
          >
            {ddIv && DESK_IV_LABEL(ddIv)}
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
          </button>
        </span>
        {menuPos && createPortal(
          <>
            <div className="xcc-menu-backdrop" onClick={() => setMenuPos(null)} />
            <div className="cmct-menu xcc-menu" role="menu" style={{ top: menuPos.top, left: menuPos.left }}>
              {MENU.map((x) => {
                const pro = PRO_INTERVALS.has(x) && !isPaid;
                return (
                  <button key={x} type="button" role="menuitem" className={`cmct-menu-item${iv === x ? " cmct-menu-item--on" : ""}`} onClick={() => pickIv(x)}>
                    {t(`chartBar.ivName.${x}`, TV_INTERVAL_NAME[x])}
                    {pro ? <span className="cmct-menu-pro">PRO</span> : iv === x ? <span aria-hidden="true">✓</span> : null}
                  </button>
                );
              })}
            </div>
          </>,
          document.body,
        )}
        {showAskAgent && (
          <button
            type="button"
            className="xcc-ask"
            title={t("appShell.askAgent")}
            aria-label={t("appShell.askAgent")}
            onClick={() => {
              // This chart's own picture + its coin and interval → Agent ready.
              const canvas = chartRef.current?.takeScreenshot();
              if (!canvas) return;
              window.dispatchEvent(new CustomEvent("open-trading-agent-with-image", {
                detail: {
                  imageDataUrl: canvas.toDataURL("image/png"),
                  prompt: t("priceChart.askAgentDeepPrompt", { coin, interval: t(`chartBar.ivName.${iv}`, TV_INTERVAL_NAME[iv]) }),
                },
              }));
            }}
          >
            <span className="ta-trigger-orb chart-ask-agent-orb" aria-hidden="true" />
            <span className="chart-ask-agent-text">{t("appShell.askAgent")}</span>
          </button>
        )}
        <button type="button" className="xcc-close" onClick={onClose} aria-label={t("extraChart.close")} title={t("extraChart.close")}>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" /></svg>
        </button>
      </div>
      <div
        className={`xcc-body${loading ? " xcc-body--loading" : ""}`}
        // Same as the main chart: dragging / zooming shows the ↺ reset button.
        onPointerDown={(e) => { if (!(e.target as Element).closest(".chart-view-reset")) setViewMoved(true); }}
        onWheel={() => setViewMoved(true)}
        // Like the main chart: double-click opens the Advance Chart.
        onDoubleClick={(e) => { if (!(e.target as Element).closest(".chart-view-reset")) onOpenAdvance?.(); }}
      >
        <div ref={boxRef} className="xcc-canvas" />
        <div className="chart-ohlc xcc-ohlc" ref={ohlcRef} aria-live="off" />
        <div ref={tipRef} className="chart-crosshair-tooltip" style={{ opacity: 0 }}>
          <span className="chart-crosshair-tooltip-date" />
          <span className="chart-crosshair-tooltip-price" />
        </div>
        {viewMoved && (
          <button type="button" className="chart-view-reset" onClick={resetView} aria-label={t("priceChart.resetView")} title={t("priceChart.resetView")}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" /><path d="M3 3v5h5" /></svg>
          </button>
        )}
        {loading && (
          <div className="chart-loading-overlay xcc-loading-overlay">
            <span className="chart-loading-label">
              {t("chart.loading")}
              <svg className="chart-loading-line" viewBox="0 0 28 14" width="28" height="14" fill="none">
                <path pathLength={1} d="M1,11 L6,8 L10,10 L14,4 L18,7 L22,3 L27,6" />
              </svg>
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
