import { useEffect, useMemo, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Capacitor } from "@capacitor/core";
import type { IChartApi } from "lightweight-charts";
import { fetchBn } from "../services/coinglass";

/**
 * Order-book "walls" drawn straight onto the price chart: horizontal bars
 * along the right edge (just left of the price scale), one per price band.
 * Red = resting sell orders (asks) above price, teal = buy orders (bids)
 * below. Bar length = USD size at that band, so big walls stand out.
 *
 * Sources: Binance, OKX, Coinbase and Hyperliquid — "All exchanges" adds
 * them together, or the dropdown picks one. (Bybit blocks US traffic, so
 * it's left out.) Hover a bar for its price and size.
 * Drawn on its own canvas — pointer-events: none, so the chart still pans.
 */

interface Props {
  chartRef: RefObject<IChartApi | null>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  seriesRef: RefObject<any>;
  hostRef: RefObject<HTMLDivElement | null>;
  coin: string;
  isDark: boolean;
}

type Level = [price: number, size: number];
type ExId = "binance" | "okx" | "coinbase" | "hyperliquid";
type Source = "all" | ExId;
interface ExBook { ex: ExId; bids: Level[]; asks: Level[]; }

const EXCHANGES: { id: ExId; name: string }[] = [
  { id: "binance", name: "Binance" },
  { id: "okx", name: "OKX" },
  { id: "coinbase", name: "Coinbase" },
  { id: "hyperliquid", name: "Hyperliquid" },
];
const EX_NAME: Record<ExId, string> = Object.fromEntries(EXCHANGES.map((e) => [e.id, e.name])) as Record<ExId, string>;
const SOURCE_KEY = "depthWalls.source";

const BINANCE_SYM: Record<string, string> = {
  BTC: "BTCUSDT", ETH: "ETHUSDT", XRP: "XRPUSDT", SOL: "SOLUSDT",
  DOGE: "DOGEUSDT", ADA: "ADAUSDT", SUI: "SUIUSDT", BNB: "BNBUSDT",
};
const OKX_BASE = Capacitor.isNativePlatform() ? "https://www.okx.com" : "/okx-api";

const ROW_PX = 4;          // height of one price band on screen
const MAX_LEN = 0.32;      // longest bar = 32% of the plot width
const LABELS_PER_SIDE = 3; // biggest walls get a "$1.2M" tag

const num = (raw: (string | number)[][]): Level[] =>
  raw.map((r) => [Number(r[0]), Number(r[1])] as Level).filter(([p, s]) => p > 0 && s > 0);

async function loadBinance(coin: string): Promise<ExBook> {
  const d = await fetchBn(`/api/v3/depth?symbol=${BINANCE_SYM[coin] ?? `${coin}USDT`}&limit=5000`);
  return { ex: "binance", bids: num(d.bids), asks: num(d.asks) };
}
async function loadOkx(coin: string): Promise<ExBook> {
  const r = await fetch(`${OKX_BASE}/api/v5/market/books?instId=${coin}-USDT&sz=400`);
  const d = (await r.json())?.data?.[0];
  if (!d) throw new Error("okx: no book");
  return { ex: "okx", bids: num(d.bids), asks: num(d.asks) };
}
async function loadCoinbase(coin: string): Promise<ExBook> {
  const r = await fetch(`https://api.exchange.coinbase.com/products/${coin}-USD/book?level=2`);
  if (!r.ok) throw new Error("coinbase: no market");
  const d = await r.json();
  // The full book is huge — keep ±15% around the top of the book.
  const bids = num(d.bids), asks = num(d.asks);
  const mid = bids.length && asks.length ? (bids[0][0] + asks[0][0]) / 2 : 0;
  return {
    ex: "coinbase",
    bids: bids.filter(([p]) => p >= mid * 0.85),
    asks: asks.filter(([p]) => p <= mid * 1.15),
  };
}
async function loadHyperliquid(coin: string): Promise<ExBook> {
  // Fine book (exact prices, near the price) + a coarse one (grouped,
  // reaching further out). Coarse levels only fill in beyond the fine range.
  const q = (nSigFigs?: number) =>
    fetch("https://api.hyperliquid.xyz/info", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(nSigFigs ? { type: "l2Book", coin, nSigFigs } : { type: "l2Book", coin }),
    }).then((r) => r.json());
  const [fine, coarse] = await Promise.all([q(), q(3)]);
  if (!fine?.levels) throw new Error("hyperliquid: no market");
  const side = (l: { px: string; sz: string }[] = []): Level[] => l.map((x) => [Number(x.px), Number(x.sz)] as Level);
  const fb = side(fine.levels[0]), fa = side(fine.levels[1]);
  const cb = side(coarse?.levels?.[0]), ca = side(coarse?.levels?.[1]);
  const fbLow = fb.length ? fb[fb.length - 1][0] : Infinity;
  const faHigh = fa.length ? fa[fa.length - 1][0] : -Infinity;
  return {
    ex: "hyperliquid",
    bids: [...fb, ...cb.filter(([p]) => p < fbLow)],
    asks: [...fa, ...ca.filter(([p]) => p > faHigh)],
  };
}
const LOADERS: Record<ExId, (coin: string) => Promise<ExBook>> = {
  binance: loadBinance, okx: loadOkx, coinbase: loadCoinbase, hyperliquid: loadHyperliquid,
};

function fmtUsd(v: number) {
  if (v >= 1e9) return "$" + (v / 1e9).toFixed(1) + "B";
  if (v >= 1e6) return "$" + (v / 1e6).toFixed(1) + "M";
  if (v >= 1e3) return "$" + Math.round(v / 1e3) + "K";
  return "$" + Math.round(v);
}
const fmtPrice = (p: number) =>
  "$" + p.toLocaleString("en-US", {
    minimumFractionDigits: p >= 1000 ? 0 : p >= 1 ? 2 : 4,
    maximumFractionDigits: p >= 1000 ? 1 : p >= 1 ? 2 : 6,
  });

export function DepthWalls({ chartRef, seriesRef, hostRef, coin, isDark }: Props) {
  const { t } = useTranslation();
  const sell = t("priceChart.depthSellWall");
  const buy = t("priceChart.depthBuyWall");
  const labels = useMemo(() => ({ sell, buy }), [sell, buy]);
  const [source, setSource] = useState<Source>(() => {
    const s = localStorage.getItem(SOURCE_KEY) as Source | null;
    return s === "all" || (s && s in EX_NAME) ? s : "all";
  });
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [scaleW, setScaleW] = useState(60);

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    setHost(el);
    const canvas = document.createElement("canvas");
    canvas.className = "chart-depth-walls";
    canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:3";
    el.appendChild(canvas);
    const ctx = canvas.getContext("2d");

    // Hover tooltip next to the bar.
    const tip = document.createElement("div");
    tip.className = "chart-depth-tip";
    tip.style.cssText =
      "position:absolute;z-index:5;pointer-events:none;display:none;white-space:nowrap;color:#fff;" +
      "padding:5px 9px;border-radius:7px;font:600 11px/1.35 -apple-system,BlinkMacSystemFont,'Inter',sans-serif;" +
      "transform:translate(-100%,-50%);box-shadow:0 4px 14px rgba(0,0,0,0.28)";
    const tipMain = document.createElement("div");
    const tipSub = document.createElement("div");
    tipSub.style.cssText = "font-weight:500;opacity:0.85;font-size:10px";
    tip.append(tipMain, tipSub);
    el.appendChild(tip);

    const exList: ExId[] = source === "all" ? EXCHANGES.map((e) => e.id) : [source];
    let books: ExBook[] = [];
    let stopped = false;
    let raf = 0;
    let version = 0;
    let lastKey = "";

    // Latest layout, read by the hover handler.
    let rowsAsk = new Float64Array(0), rowsBid = new Float64Array(0);
    let topAsk = new Float64Array(0), topBid = new Float64Array(0); // biggest level's price per band
    let exAsk: Float64Array[] = [], exBid: Float64Array[] = [];     // per-exchange USD per band
    let layoutMax = 0, layoutMaxLen = 0, layoutRight = 0;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let hookedChart: IChartApi | null = null, crossHandler: ((p: any) => void) | null = null;

    const load = async () => {
      const res = await Promise.allSettled(exList.map((ex) => LOADERS[ex](coin)));
      if (stopped) return;
      const ok = res.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
      // Keep the last good book of an exchange that failed this round.
      const merged = exList
        .map((ex) => ok.find((b) => b.ex === ex) ?? books.find((b) => b.ex === ex))
        .filter((b): b is ExBook => !!b);
      books = merged;
      version++;
    };
    load();
    // Coinbase's book is big: poll a bit slower when it's in the mix.
    const timer = window.setInterval(load, exList.includes("coinbase") ? 15_000 : 10_000);

    const hover = (x: number | undefined, y: number | undefined) => {
      if (x == null || y == null || !layoutMax) { tip.style.display = "none"; return; }
      const i = Math.floor(y / ROW_PX);
      const isAsk = (rowsAsk[i] || 0) >= (rowsBid[i] || 0);
      const v = isAsk ? rowsAsk[i] : rowsBid[i];
      if (!v) { tip.style.display = "none"; return; }
      const len = Math.max(1, (v / layoutMax) * layoutMaxLen);
      if (x < layoutRight - len - 6 || x > layoutRight) { tip.style.display = "none"; return; }
      tipMain.textContent = `${isAsk ? labels.sell : labels.buy} · ${fmtPrice(isAsk ? topAsk[i] : topBid[i])} · ${fmtUsd(v)}`;
      // All exchanges: which venues make up this wall.
      const per = (isAsk ? exAsk : exBid)
        .map((arr, k) => ({ name: EX_NAME[books[k]?.ex], usd: arr[i] || 0 }))
        .filter((e) => e.name && e.usd > 0)
        .sort((a, b) => b.usd - a.usd);
      tipSub.textContent = books.length > 1 ? per.map((e) => `${e.name} ${fmtUsd(e.usd)}`).join(" · ") : (per[0]?.name ?? "");
      tip.style.background = isAsk ? "rgba(220, 38, 38, 0.94)" : "rgba(13, 148, 136, 0.94)";
      tip.style.left = `${layoutRight - len - 8}px`;
      tip.style.top = `${i * ROW_PX + ROW_PX / 2}px`;
      tip.style.display = "block";
    };

    const draw = () => {
      raf = requestAnimationFrame(draw);
      const chart = chartRef.current;
      const series = seriesRef.current;
      // (Re)hook hover whenever the chart instance is new (it's rebuilt on
      // theme / fullscreen changes).
      if (chart && chart !== hookedChart) {
        try { if (hookedChart && crossHandler) hookedChart.unsubscribeCrosshairMove(crossHandler); } catch { /* gone */ }
        crossHandler = (p) => hover(p?.point?.x, p?.point?.y);
        chart.subscribeCrosshairMove(crossHandler);
        hookedChart = chart;
      }
      if (!ctx || !chart || !series) return;
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (!w || !h) return;
      let sw = 0;
      try { sw = chart.priceScale("right").width(); } catch { return; }
      const topPrice = series.coordinateToPrice(0);
      const botPrice = series.coordinateToPrice(h);
      // Only repaint when the view, size or data actually changed.
      const key = `${w}x${h}|${sw}|${topPrice}|${botPrice}|${isDark}|${version}`;
      if (key === lastKey) return;
      lastKey = key;
      setScaleW((cur) => (cur === sw ? cur : sw));

      const dpr = window.devicePixelRatio || 1;
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      layoutMax = 0;
      if (!books.length) return;

      const plotRight = w - sw;
      // Time axis sits at the bottom — keep bars out of it.
      let axisH = 0;
      try { axisH = chart.timeScale().height(); } catch { /* */ }
      const plotBottom = h - axisH;
      const rows = Math.ceil(plotBottom / ROW_PX);
      const bidRows = new Float64Array(rows), askRows = new Float64Array(rows);
      const bidTop = new Float64Array(rows), bidTopSz = new Float64Array(rows);
      const askTop = new Float64Array(rows), askTopSz = new Float64Array(rows);
      const perAsk: Float64Array[] = [], perBid: Float64Array[] = [];
      const bin = (levels: Level[], out: Float64Array, per: Float64Array, top: Float64Array, topSz: Float64Array) => {
        for (const [p, s] of levels) {
          const y = series.priceToCoordinate(p);
          if (y == null || y < 0 || y >= plotBottom) continue;
          const i = Math.floor(y / ROW_PX);
          const usd = p * s;
          out[i] += usd;
          per[i] += usd;
          if (usd > topSz[i]) { topSz[i] = usd; top[i] = p; }
        }
      };
      for (const b of books) {
        const pa = new Float64Array(rows), pb = new Float64Array(rows);
        bin(b.asks, askRows, pa, askTop, askTopSz);
        bin(b.bids, bidRows, pb, bidTop, bidTopSz);
        perAsk.push(pa); perBid.push(pb);
      }

      let max = 0;
      for (let i = 0; i < rows; i++) max = Math.max(max, bidRows[i], askRows[i]);
      if (max <= 0) return;
      const maxLen = plotRight * MAX_LEN;
      rowsAsk = askRows; rowsBid = bidRows; topAsk = askTop; topBid = bidTop;
      exAsk = perAsk; exBid = perBid;
      layoutMax = max; layoutMaxLen = maxLen; layoutRight = plotRight;

      const ask = isDark ? "rgba(239, 68, 68, 0.42)" : "rgba(220, 38, 38, 0.30)";
      const bid = isDark ? "rgba(20, 184, 166, 0.42)" : "rgba(13, 148, 136, 0.30)";
      const paint = (vals: Float64Array, color: string) => {
        ctx.fillStyle = color;
        for (let i = 0; i < rows; i++) {
          const v = vals[i];
          if (!v) continue;
          const len = Math.max(1, (v / max) * maxLen);
          ctx.fillRect(plotRight - len, i * ROW_PX, len, ROW_PX - 0.5);
        }
      };
      paint(askRows, ask);
      paint(bidRows, bid);

      // Size tags on the biggest walls, spaced ≥14px apart so they never pile up.
      ctx.font = "600 10px -apple-system, BlinkMacSystemFont, 'Inter', sans-serif";
      ctx.textBaseline = "middle";
      ctx.textAlign = "right";
      const placed: number[] = [];
      const tag = (vals: Float64Array, color: string) => {
        const idx = Array.from(vals.keys()).filter((i) => vals[i] > 0).sort((a, b) => vals[b] - vals[a]);
        ctx.fillStyle = color;
        let n = 0;
        for (const i of idx) {
          if (n >= LABELS_PER_SIDE) break;
          const len = (vals[i] / max) * maxLen;
          if (len < 24) break;
          const y = i * ROW_PX + ROW_PX / 2;
          if (placed.some((p) => Math.abs(p - y) < 14)) continue;
          placed.push(y);
          n++;
          ctx.fillText(fmtUsd(vals[i]), plotRight - len - 4, y);
        }
      };
      tag(askRows, isDark ? "rgba(252, 165, 165, 0.95)" : "rgba(185, 28, 28, 0.9)");
      tag(bidRows, isDark ? "rgba(94, 234, 212, 0.95)" : "rgba(15, 118, 110, 0.9)");
    };
    raf = requestAnimationFrame(draw);

    return () => {
      stopped = true;
      cancelAnimationFrame(raf);
      window.clearInterval(timer);
      try { if (hookedChart && crossHandler) hookedChart.unsubscribeCrosshairMove(crossHandler); } catch { /* gone */ }
      canvas.remove();
      tip.remove();
    };
  }, [chartRef, seriesRef, hostRef, coin, isDark, labels, source]);

  if (!host) return null;
  // Exchange picker, docked top-right of the plot (left of the price scale).
  return createPortal(
    <label
      className={`chart-depth-src${isDark ? "" : " chart-depth-src--light"}`}
      style={{ right: scaleW + 8 }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <span className="chart-depth-src-dot" aria-hidden="true" />
      <select
        value={source}
        aria-label={t("priceChart.depthSource")}
        onChange={(e) => {
          const v = e.target.value as Source;
          setSource(v);
          try { localStorage.setItem(SOURCE_KEY, v); } catch { /* private mode */ }
        }}
      >
        <option value="all">{t("priceChart.depthAllExchanges")}</option>
        {EXCHANGES.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
      </select>
      <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9" /></svg>
    </label>,
    host,
  );
}
