import React, { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Capacitor } from "@capacitor/core";
import { coinglass, fetchBn, CandleDataPoint, CoinSymbol } from "../services/coinglass";
import { openaiLiq, LiqAIResponse } from "../services/openai";
import { useAIQuota } from "../hooks/useAIQuota";
import { useAuth } from "../contexts/AuthContext";
import { LEVERAGES_ALL, Lev, PoolZone, buildPools, poolZones } from "../utils/liquidationClusters";
import { LiquidityMap } from "./LiquidityMap";
import { fetchProxiedJson } from "../services/externalFetch";
import "../styles/LiquidationPools.css";

/* Liquidation Pools (Pro) — where leveraged positions would be force-closed,
 * as hard-edged pools per leverage that stay until price trades through
 * them. Toolbar: exchange, interval, lookback, size filter, row size,
 * brightness, palette, liquidation profile, order-book walls, volume, VPVR,
 * live liquidations, price lines, screenshot, full screen. Side: magnets,
 * stop checker, sweeps, live liquidations feed, AI read. Pools are
 * estimates from price + volume, not real orders. */

const INTERVALS = ["5m", "15m", "1h", "4h", "1d"] as const;
type Interval = typeof INTERVALS[number];
const IV_SEC: Record<Interval, number> = { "5m": 300, "15m": 900, "1h": 3600, "4h": 14400, "1d": 86400 };
const EXCHANGES = ["all", "binance", "okx", "hyperliquid", "deribit"] as const;
type Exchange = typeof EXCHANGES[number];
const EX_NAME: Record<Exchange, string> = { all: "All exchanges", binance: "Binance", okx: "OKX", hyperliquid: "Hyperliquid", deribit: "Deribit" };
// Deribit lists linear perps for only a few coins.
const DERIBIT_COINS = new Set(["BTC", "ETH"]);

// Other markets (Yahoo Finance via our proxy) — same line-up as theirs:
// 5 forex pairs, gold, 9 stocks, 3 ETFs.
const MARKETS = ["crypto", "forex", "gold", "stocks", "etfs"] as const;
type Market = typeof MARKETS[number];
const YAHOO: Record<Exclude<Market, "crypto">, { sym: string; label: string }[]> = {
  forex: [
    { sym: "EURUSD=X", label: "EUR/USD" }, { sym: "GBPUSD=X", label: "GBP/USD" }, { sym: "USDJPY=X", label: "USD/JPY" },
    { sym: "AUDUSD=X", label: "AUD/USD" }, { sym: "USDCAD=X", label: "USD/CAD" },
  ],
  gold: [{ sym: "GC=F", label: "XAU/USD" }],
  stocks: ["AAPL", "TSLA", "NVDA", "MSFT", "AMZN", "META", "GOOGL", "COIN", "MSTR"].map(s => ({ sym: s, label: s })),
  etfs: ["SPY", "QQQ", "IBIT"].map(s => ({ sym: s, label: s })),
};
const OKX_BASE = Capacitor.isNativePlatform() ? "https://www.okx.com" : "/okx-api";
const LOOKBACKS = [0, 1, 3, 7, 14, 30] as const; // days; 0 = everything loaded
const LIMIT = 1500;
const BASE_ROWS = 300;
const PAD = 0.12;
const AXIS_W = 70;
const TIME_H = 22;
const DEFAULT_VIS = 200;
const MIN_VIS = 30;
const DEFAULT_LEVS: Lev[] = [10, 25, 50, 100];
const AI_COOLDOWN_MS = 15 * 60 * 1000;
const LEV_COLOR: Record<Lev, string> = { 10: "#818cf8", 25: "#22d3ee", 50: "#22c55e", 100: "#facc15", 125: "#fb923c", 200: "#f43f5e" };

type RGB = [number, number, number];
type Stop = [number, RGB];
const PALETTES: { key: string; stops: Stop[] }[] = [
  { key: "classic", stops: [[0, [58, 46, 140]], [0.22, [70, 70, 180]], [0.42, [32, 150, 160]], [0.62, [36, 178, 150]], [0.8, [70, 205, 60]], [1, [250, 236, 30]]] },
  { key: "viridis", stops: [[0, [68, 1, 84]], [0.25, [59, 82, 139]], [0.5, [33, 145, 140]], [0.75, [94, 201, 98]], [1, [253, 231, 37]]] },
  { key: "fire", stops: [[0, [60, 10, 30]], [0.3, [150, 20, 10]], [0.6, [230, 80, 0]], [0.85, [255, 170, 0]], [1, [255, 240, 120]]] },
  { key: "ice", stops: [[0, [20, 30, 90]], [0.4, [0, 90, 200]], [0.75, [0, 190, 235]], [1, [215, 248, 255]]] },
];
// Canvas colours per app theme (the CSS --lp-* tokens mirror these).
const CANVAS_THEME = {
  dark: {
    bg: "#000000", seam: "rgba(0,0,0,0.55)", line: "rgba(255,255,255,0.08)", text: "rgba(255,255,255,0.6)", time: "rgba(255,255,255,0.5)",
    price: "rgba(255,255,255,0.45)", cross: "rgba(255,255,255,0.25)", band: "rgba(255,255,255,0.9)", entry: "rgba(255,255,255,0.75)",
    ring: "rgba(255,255,255,0.78)", ringText: "rgba(255,255,255,0.9)", hoverTag: "#e2e8f0", hoverTagFg: "#0f172a",
  },
  light: {
    bg: "#ffffff", seam: "rgba(255,255,255,0.6)", line: "rgba(15,23,42,0.1)", text: "rgba(15,23,42,0.62)", time: "rgba(15,23,42,0.55)",
    price: "rgba(15,23,42,0.45)", cross: "rgba(15,23,42,0.22)", band: "rgba(15,23,42,0.85)", entry: "rgba(15,23,42,0.7)",
    ring: "rgba(15,23,42,0.7)", ringText: "rgba(15,23,42,0.85)", hoverTag: "#0f172a", hoverTagFg: "#ffffff",
  },
};
const LEVELS = 28;
// Light theme: the classic scale on white — pale lavender → teal → green →
// amber (yellow is unreadable on white). Other palettes fade their quiet end
// toward white instead of dark, so small pools don't paint the page navy.
const CLASSIC_LIGHT: Stop[] = [[0, [224, 228, 255]], [0.25, [165, 180, 252]], [0.45, [94, 214, 200]], [0.65, [20, 184, 166]], [0.82, [101, 190, 40]], [1, [234, 140, 0]]];
const buildColors = (stops: Stop[], brightness: number, light = false, classic = false) => {
  const gamma = 0.62 / brightness;
  const use = light && classic ? CLASSIC_LIGHT : stops;
  return Array.from({ length: LEVELS + 1 }, (_, i) => {
    const v = Math.pow(i / LEVELS, gamma);
    let lo = use.length - 2;
    for (let s = 0; s < use.length - 1; s++) if (v <= use[s + 1][0]) { lo = s; break; }
    const [p0, c0] = use[lo], [p1, c1] = use[lo + 1];
    const tt = (v - p0) / (p1 - p0);
    let rgb = c0.map((c, j) => c + (c1[j] - c) * tt);
    if (light && !classic) { const a = 0.2 + 0.8 * v; rgb = rgb.map(c => c * a + 255 * (1 - a)); }
    return `rgb(${rgb.map(Math.round).join(",")})`;
  });
};
const cssScale = (stops: Stop[]) => `linear-gradient(90deg, ${stops.map(([p, c]) => `rgb(${c.join(",")}) ${p * 100}%`).join(", ")})`;

function fmtUsd(v: number): string {
  if (!isFinite(v)) return "—";
  if (v >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `$${(v / 1e6).toFixed(v >= 1e8 ? 0 : 1)}M`;
  if (v >= 1e3) return `$${(v / 1e3).toFixed(0)}K`;
  return `$${v.toFixed(0)}`;
}
const numP = (p: number) => p.toLocaleString("en-US", { maximumFractionDigits: p >= 1000 ? 0 : p >= 50 ? 2 : p >= 1 ? 4 : 5 });
const fmtP = (p: number) => "$" + numP(p);
const niceStep = (span: number) => {
  const raw = span / 7, mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const n = raw / mag;
  return (n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10) * mag;
};

/* ── Data sources ────────────────────────────────────────────────────────── */
const OKX_BAR: Record<Interval, string> = { "5m": "5m", "15m": "15m", "1h": "1H", "4h": "4H", "1d": "1Dutc" };
async function loadOkx(coin: string, iv: Interval): Promise<CandleDataPoint[]> {
  // history-candles gives 100 per call, newest first — page back with `after`.
  const out: CandleDataPoint[] = [];
  let after = "";
  for (let i = 0; i < 10; i++) {
    const res = await fetch(`${OKX_BASE}/api/v5/market/history-candles?instId=${coin}-USDT-SWAP&bar=${OKX_BAR[iv]}&limit=100${after ? `&after=${after}` : ""}`);
    if (!res.ok) break;
    const rows = ((await res.json()).data ?? []) as string[][];
    if (!rows.length) break;
    for (const r of rows) out.push({ time: Math.floor(+r[0] / 1000), open: +r[1], high: +r[2], low: +r[3], close: +r[4], volume: +r[6] });
    after = rows[rows.length - 1][0];
    if (rows.length < 100) break;
  }
  return out.sort((a, b) => a.time - b.time);
}
const DERIBIT_RES: Record<Interval, string> = { "5m": "5", "15m": "15", "1h": "60", "4h": "240", "1d": "1D" };
async function loadDeribit(coin: string, iv: Interval): Promise<CandleDataPoint[]> {
  if (!DERIBIT_COINS.has(coin)) return [];
  const end = Date.now(), start = end - LIMIT * IV_SEC[iv] * 1000;
  // Web via our proxy, native app direct (externalFetch.ts).
  const r = (await fetchProxiedJson<{ result?: unknown }>(`/deribit-api/api/v2/public/get_tradingview_chart_data?instrument_name=${coin}-PERPETUAL&resolution=${DERIBIT_RES[iv]}&start_timestamp=${start}&end_timestamp=${end}`)).result as { ticks: number[]; open: number[]; high: number[]; low: number[]; close: number[]; volume: number[] } | undefined;
  if (!r?.ticks) return [];
  return r.ticks.map((tk, i) => ({ time: Math.floor(tk / 1000), open: r.open[i], high: r.high[i], low: r.low[i], close: r.close[i], volume: r.volume[i] }));
}
/** All exchanges: Binance prices, with every venue's volume added up per candle. */
async function loadAll(coin: string, iv: Interval): Promise<CandleDataPoint[]> {
  const [bn, ...others] = await Promise.all([
    coinglass.getCandles(coin, iv, LIMIT),
    loadOkx(coin, iv).catch(() => []),
    loadCandles("hyperliquid", coin, iv).catch(() => []),
    loadDeribit(coin, iv).catch(() => []),
  ]);
  if (!bn.length) return bn;
  const extra = new Map<number, number>();
  for (const venue of others) for (const c of venue) extra.set(c.time, (extra.get(c.time) ?? 0) + (c.volume ?? 0));
  return bn.map(c => ({ ...c, volume: (c.volume ?? 0) + (extra.get(c.time) ?? 0) }));
}
/** Forex / gold / stocks / ETFs (Yahoo). 4h is built from 1h bars. */
async function loadYahoo(sym: string, iv: Interval): Promise<CandleDataPoint[]> {
  const q = iv === "5m" ? { i: "5m", r: "1mo" } : iv === "15m" ? { i: "15m", r: "1mo" } : iv === "1d" ? { i: "1d", r: "5y" } : { i: "60m", r: iv === "4h" ? "2y" : "6mo" };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const r = (await fetchProxiedJson<any>(`/yf-api/v8/finance/chart/${encodeURIComponent(sym)}?interval=${q.i}&range=${q.r}`))?.chart?.result?.[0];
  const ts: number[] = r?.timestamp ?? [];
  const qt = r?.indicators?.quote?.[0] ?? {};
  let bars: CandleDataPoint[] = [];
  ts.forEach((tm, i) => {
    const o = qt.open?.[i], h = qt.high?.[i], l = qt.low?.[i], c = qt.close?.[i];
    if (o == null || h == null || l == null || c == null) return;
    bars.push({ time: tm, open: o, high: h, low: l, close: c, volume: qt.volume?.[i] ?? 0 });
  });
  if (iv === "4h") {
    const m = new Map<number, CandleDataPoint>();
    for (const b of bars) {
      const k = Math.floor(b.time / 14400) * 14400, cur = m.get(k);
      if (!cur) m.set(k, { ...b, time: k });
      else { cur.high = Math.max(cur.high, b.high); cur.low = Math.min(cur.low, b.low); cur.close = b.close; cur.volume = (cur.volume ?? 0) + (b.volume ?? 0); }
    }
    bars = [...m.values()];
  }
  return bars.slice(-LIMIT);
}

async function loadCandles(ex: Exchange, coin: string, iv: Interval): Promise<CandleDataPoint[]> {
  if (ex === "binance") return coinglass.getCandles(coin, iv, LIMIT);
  if (ex === "okx") return loadOkx(coin, iv);
  if (ex === "deribit") return loadDeribit(coin, iv);
  if (ex === "all") return loadAll(coin, iv);
  // Hyperliquid perps (public API, CORS-open).
  const end = Date.now(), start = end - LIMIT * IV_SEC[iv] * 1000;
  const res = await fetch("https://api.hyperliquid.xyz/info", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ type: "candleSnapshot", req: { coin, interval: iv, startTime: start, endTime: end } }),
  });
  if (!res.ok) throw new Error(`Hyperliquid ${res.status}`);
  const rows = (await res.json()) as { t: number; o: string; h: string; l: string; c: string; v: string }[];
  return (Array.isArray(rows) ? rows : []).map(r => ({
    time: Math.floor(r.t / 1000), open: +r.o, high: +r.h, low: +r.l, close: +r.c, volume: +r.v,
  }));
}

interface Wall { price: number; usd: number; side: "bid" | "ask" }
/** Biggest resting order-book walls (Binance), grouped into 0.05% buckets. */
async function loadWalls(coin: string): Promise<Wall[]> {
  const d = await fetchBn(`/api/v3/depth?symbol=${coin}USDT&limit=1000`);
  // Skip the levels hugging the spread — depth always piles up there, so
  // they'd just paint a thick bar over the price instead of showing walls.
  const mid = (+(d.bids?.[0]?.[0] ?? 0) + +(d.asks?.[0]?.[0] ?? 0)) / 2;
  const group = (levels: [string, string][], side: Wall["side"]) => {
    const m = new Map<number, { usd: number; pw: number }>();
    for (const [ps, qs] of levels) {
      const p = +ps, q = +qs;
      if (mid > 0 && Math.abs(p - mid) / mid < 0.002) continue;
      const b = Math.round(Math.log(p) / 0.0005);
      const cur = m.get(b) ?? { usd: 0, pw: 0 };
      cur.usd += p * q; cur.pw += p * p * q;
      m.set(b, cur);
    }
    return [...m.values()].map(v => ({ price: v.pw / v.usd, usd: v.usd, side })).sort((a, b) => b.usd - a.usd).slice(0, 5);
  };
  return [...group(d.bids ?? [], "bid"), ...group(d.asks ?? [], "ask")];
}

interface LiqEvent { id: number; time: number; side: "long" | "short"; price: number; usd: number }

interface Props {
  coin: CoinSymbol;
  onOpenAuth?: (view?: "login" | "signup") => void;
  onOpenUpgrade?: () => void;
  /** Opens the app's coin picker (switches the app coin = this page's coin). */
  onOpenCoinPicker?: (anchor: HTMLElement) => void;
}

interface Hover { col: number; row: number; x: number; y: number; price: number }
interface StopCheck { inside: PoolZone | null; between: PoolZone[]; safer: number | null; target: PoolZone | null; riskPct: number }

const readJson = <T,>(key: string, fallback: T): T => {
  try { const raw = localStorage.getItem(key); return raw ? (JSON.parse(raw) as T) : fallback; } catch { return fallback; }
};
const writeJson = (key: string, v: unknown) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* ignore */ } };

/* ── Small icon set (toolbar) ───────────────────────────────────────────── */
const Ico = ({ d }: { d: string | string[] }) => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {(Array.isArray(d) ? d : [d]).map((p, i) => <path key={i} d={p} />)}
  </svg>
);
const I = {
  refresh: ["M23 4v6h-6", "M1 20v-6h6", "M3.5 9a9 9 0 0 1 14.9-3.4L23 10", "M1 14l4.6 4.4A9 9 0 0 0 20.5 15"],
  eye: ["M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z", "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z"],
  eyeOff: ["M17.9 17.9A10.1 10.1 0 0 1 12 20c-7 0-11-8-11-8a18.4 18.4 0 0 1 5.1-5.9", "M9.9 4.2A9.1 9.1 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.2 3.2", "M1 1l22 22"],
  profile: ["M21 4H9", "M21 9H5", "M21 14H11", "M21 19H7"],
  book: ["M3 6h8", "M3 12h13", "M3 18h6", "M21 3v18"],
  volume: ["M5 21V14", "M10 21V9", "M15 21V12", "M20 21V6"],
  vpvr: ["M3 5h10", "M3 10h16", "M3 15h7", "M3 20h12"],
  bolt: "M13 2L3 14h9l-1 8 10-12h-9l1-8z",
  line: ["M3 12h18", "M7 8l-4 4 4 4", "M17 8l4 4-4 4"],
  camera: ["M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z", "M12 10a3 3 0 1 0 0 6 3 3 0 0 0 0-6z"],
  full: ["M8 3H5a2 2 0 0 0-2 2v3", "M21 8V5a2 2 0 0 0-2-2h-3", "M3 16v3a2 2 0 0 0 2 2h3", "M16 21h3a2 2 0 0 0 2-2v-3"],
  exitFull: ["M8 3v3a2 2 0 0 1-2 2H3", "M21 8h-3a2 2 0 0 1-2-2V3", "M3 16h3a2 2 0 0 1 2 2v3", "M16 21v-3a2 2 0 0 1 2-2h3"],
  gear: ["M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z", "M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"],
};

export const LiquidationPools: React.FC<Props> = ({ coin, onOpenAuth = () => {}, onOpenUpgrade = () => {}, onOpenCoinPicker }) => {
  const { t } = useTranslation();
  const { user } = useAuth();
  const { exceeded, used, limit, consume } = useAIQuota();

  // Chart settings are remembered per device.
  const saved = useMemo(() => readJson<Record<string, unknown>>("lpSettings", {}), []);
  const [market, setMarket] = useState<Market>((saved.market as Market) ?? "crypto");
  const [ySym, setYSym] = useState<string>((saved.ySym as string) ?? "EURUSD=X");
  const crypto = market === "crypto";
  const activeCoin: string | null = coin;
  // Keep the Yahoo symbol inside the chosen market's list.
  useEffect(() => {
    if (crypto) return;
    const list = YAHOO[market as Exclude<Market, "crypto">];
    if (!list.some(s => s.sym === ySym)) setYSym(list[0].sym);
  }, [market, crypto, ySym]);
  const symKey = crypto ? activeCoin ?? "" : ySym;
  const symLabel = crypto ? `${activeCoin ?? ""}USDT` : (YAHOO[market as Exclude<Market, "crypto">]?.find(s => s.sym === ySym)?.label ?? ySym);

  const [exchange, setExchange] = useState<Exchange>((saved.exchange as Exchange) ?? "binance");
  const [interval, setIntervalKey] = useState<Interval>((saved.interval as Interval) ?? "1h");
  const [lookback, setLookback] = useState<number>((saved.lookback as number) ?? 0);
  const [levs, setLevs] = useState<Lev[]>((saved.levs as Lev[]) ?? DEFAULT_LEVS);
  const [minSize, setMinSize] = useState<number>((saved.minSize as number) ?? 6);      // % of the top pool size
  const [rowSize, setRowSize] = useState<number>((saved.rowSize as number) ?? 1);
  const [brightness, setBrightness] = useState<number>((saved.brightness as number) ?? 1);
  const [palette, setPalette] = useState<number>((saved.palette as number) ?? 0);
  const [showPools, setShowPools] = useState<boolean>((saved.showPools as boolean) ?? true);
  const [showProfile, setShowProfile] = useState<boolean>((saved.showProfile as boolean) ?? true);
  const [showBook, setShowBook] = useState<boolean>((saved.showBook as boolean) ?? false);
  const [showVolume, setShowVolume] = useState<boolean>((saved.showVolume as boolean) ?? false);
  const [showVpvr, setShowVpvr] = useState<boolean>((saved.showVpvr as boolean) ?? false);
  // Header "Biggest pool above/below" clicked: highlight that side's pool
  // pockets on the chart (click again to clear).
  const [focus, setFocus] = useState<"above" | "below" | null>(null);
  const [showLiqs, setShowLiqs] = useState<boolean>((saved.showLiqs as boolean) ?? true);
  // Heatmap over time, or the Liquidity Map (open pools now, as bars by price).
  const [mode, setMode] = useState<"heatmap" | "map">((saved.mode as "heatmap" | "map") ?? "heatmap");
  useEffect(() => {
    writeJson("lpSettings", { market, ySym, exchange, interval, lookback, levs, minSize, rowSize, brightness, palette, showPools, showProfile, showBook, showVolume, showVpvr, showLiqs, mode });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [market, ySym, exchange, interval, lookback, levs, minSize, rowSize, brightness, palette, showPools, showProfile, showBook, showVolume, showVpvr, showLiqs, mode]);

  const [candles, setCandles] = useState<CandleDataPoint[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [oiUsd, setOiUsd] = useState(NaN);
  const [hover, setHover] = useState<Hover | null>(null);
  const [view, setView] = useState({ vis: DEFAULT_VIS, off: 0 });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [full, setFull] = useState(false);
  const [lineTool, setLineTool] = useState(false);
  const [lines, setLines] = useState<number[]>([]);
  const [walls, setWalls] = useState<Wall[]>([]);
  const [liqs, setLiqs] = useState<LiqEvent[]>([]);
  const [liqStatus, setLiqStatus] = useState<"off" | "connecting" | "live" | "unavailable">("off");
  const [side, setSide] = useState<"long" | "short">("long");
  const [entryStr, setEntryStr] = useState("");
  const [stopStr, setStopStr] = useState("");
  const [ai, setAi] = useState<LiqAIResponse | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState("");

  // The chart canvas is always dark (both app themes, by request); the
  // toolbar, panels and header around it follow the theme.
  const light = false;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef(view);
  viewRef.current = view;

  /* ── Candles (refreshed every minute) ────────────────────────────────── */
  useEffect(() => {
    let dead = false;
    setLoading(true); setError(""); setHover(null);
    setView({ vis: DEFAULT_VIS, off: 0 });
    if (crypto && !activeCoin) return () => { dead = true; }; // On Fire pick still loading
    const fetcher = () => (crypto ? loadCandles(exchange, activeCoin!, interval) : loadYahoo(ySym, interval));
    const load = (first: boolean) =>
      fetcher().then(d => {
        if (dead) return;
        if (!d.length) { if (first) { setCandles([]); setError(t("liqPools.noData")); } }
        else setCandles(d);
        if (first) setLoading(false);
      }).catch(() => { if (!dead && first) { setCandles([]); setError(t("liqPools.loadError")); setLoading(false); } });
    load(true);
    const id = window.setInterval(() => load(false), 60_000);
    return () => { dead = true; window.clearInterval(id); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeCoin, interval, exchange, reload, market, ySym]);

  // Live: Binance kline stream for the current candle (Binance / All
  // exchanges, crypto). Ticks are folded in at most once a second, so the
  // last candle, its volume, the price and every pool number stay live.
  const [live, setLive] = useState(false);
  const tickDirRef = useRef<1 | -1 | 0>(0);
  useEffect(() => {
    setLive(false);
    tickDirRef.current = 0;
    if (!crypto || !activeCoin || (exchange !== "binance" && exchange !== "all")) return;
    let ws: WebSocket | null = null, dead = false;
    let retry: number | undefined, flushT: number | undefined;
    let pending: { t: number; o: string; h: string; l: string; c: string; v: string } | null = null;
    let prevBin: { t: number; v: number } | null = null; // Binance-only volume, for "All" deltas
    const flush = () => {
      flushT = undefined;
      const k = pending; pending = null;
      if (!k || dead) return;
      const tm = Math.floor(k.t / 1000), o = +k.o, h = +k.h, l = +k.l, c = +k.c, v = +k.v;
      // "All": add only Binance's new volume on top of the other venues' share.
      const dv = prevBin && prevBin.t === tm ? Math.max(0, v - prevBin.v) : 0;
      prevBin = { t: tm, v };
      setCandles(prev => {
        if (!prev.length) return prev;
        const last = prev[prev.length - 1];
        if (tm === last.time) {
          tickDirRef.current = c > last.close ? 1 : c < last.close ? -1 : tickDirRef.current;
          const volume = exchange === "binance" ? v : (last.volume ?? 0) + dv;
          return [...prev.slice(0, -1), { ...last, high: Math.max(last.high, h), low: Math.min(last.low, l), close: c, volume }];
        }
        if (tm > last.time) {
          tickDirRef.current = c >= last.close ? 1 : -1;
          return [...prev.slice(-(LIMIT - 1)), { time: tm, open: o, high: h, low: l, close: c, volume: v }];
        }
        return prev;
      });
    };
    const connect = () => {
      if (dead) return;
      ws = new WebSocket(`wss://data-stream.binance.vision/ws/${activeCoin.toLowerCase()}usdt@kline_${interval}`);
      ws.onopen = () => { if (!dead) setLive(true); };
      ws.onmessage = ev => {
        try {
          const k = JSON.parse(ev.data as string).k;
          if (!k) return;
          pending = k;
          if (flushT === undefined) flushT = window.setTimeout(flush, 1000);
        } catch { /* ignore */ }
      };
      ws.onclose = () => { if (dead) return; setLive(false); retry = window.setTimeout(connect, 3000); };
      ws.onerror = () => ws?.close();
    };
    connect();
    return () => { dead = true; window.clearTimeout(retry); window.clearTimeout(flushT); ws?.close(); };
  }, [crypto, activeCoin, exchange, interval]);

  const mark = candles.length ? candles[candles.length - 1].close : NaN;

  // Open interest calibrates the $ sizes (all open pools ≙ 2 × OI). Crypto only.
  const hasMark = isFinite(mark);
  useEffect(() => {
    setOiUsd(NaN);
    if (!hasMark || !crypto || !activeCoin) return;
    let dead = false;
    coinglass.getOpenInterestUSD(activeCoin, mark).then(v => { if (!dead && isFinite(v)) setOiUsd(v); }).catch(() => {});
    return () => { dead = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeCoin, hasMark, crypto]);

  // Price lines, per symbol.
  useEffect(() => { setLines(readJson<number[]>(`lpLines_${symKey}`, [])); }, [symKey]);
  const saveLines = (xs: number[]) => { setLines(xs); writeJson(`lpLines_${symKey}`, xs); };

  // Order-book walls (Binance crypto), every 15 s while shown.
  const bookOk = crypto && (exchange === "binance" || exchange === "all");
  useEffect(() => {
    if (!showBook || !bookOk || !activeCoin) { setWalls([]); return; }
    let dead = false;
    const go = () => loadWalls(activeCoin).then(w => { if (!dead) setWalls(w); }).catch(() => { if (!dead) setWalls([]); });
    go();
    const id = window.setInterval(go, 15_000);
    return () => { dead = true; window.clearInterval(id); };
  }, [showBook, bookOk, activeCoin]);

  // Live liquidations — Binance futures force-order stream (crypto only).
  useEffect(() => {
    setLiqs([]);
    if (!showLiqs || !crypto || !activeCoin) { setLiqStatus("off"); return; }
    let ws: WebSocket | null = null, opened = false, dead = false, seq = 0;
    setLiqStatus("connecting");
    try {
      ws = new WebSocket(`wss://fstream.binance.com/ws/${activeCoin.toLowerCase()}usdt@forceOrder`);
      ws.onopen = () => { opened = true; if (!dead) setLiqStatus("live"); };
      ws.onmessage = ev => {
        try {
          const o = JSON.parse(ev.data as string).o;
          if (!o) return;
          const price = +(o.ap || o.p), qty = +(o.z || o.q);
          const e: LiqEvent = { id: ++seq, time: Math.floor((o.T ?? Date.now()) / 1000), side: o.S === "SELL" ? "long" : "short", price, usd: price * qty };
          setLiqs(prev => [e, ...prev].slice(0, 40));
        } catch { /* ignore */ }
      };
      ws.onerror = () => { if (!opened && !dead) setLiqStatus("unavailable"); };
      ws.onclose = () => { if (!dead) setLiqStatus(opened ? "connecting" : "unavailable"); };
    } catch { setLiqStatus("unavailable"); }
    return () => { dead = true; ws?.close(); };
  }, [showLiqs, activeCoin, crypto]);

  /* ── Pools ───────────────────────────────────────────────────────────── */
  const rows = Math.round(BASE_ROWS / rowSize);
  const startCol = useMemo(() => {
    if (!lookback || !candles.length) return 0;
    const n = Math.round((lookback * 86400) / IV_SEC[interval]);
    return Math.max(0, candles.length - Math.max(10, n));
  }, [lookback, candles.length, interval]);
  const pd = useMemo(() => (candles.length > 2 ? buildPools(candles, levs, rows, PAD, startCol) : null), [candles, levs, rows, startCol]);
  // Map view: its own fine price grid (hundreds of thin bars), built only
  // while the map is showing.
  const MAP_ROWS = 800;
  const pdMap = useMemo(
    () => (mode === "map" && candles.length > 2 ? buildPools(candles, levs, MAP_ROWS, PAD, startCol) : null),
    [mode, candles, levs, startCol],
  );

  const scale = useMemo(() => {
    if (!pd) return { maxVal: 0, lastSum: 0 };
    const nz: number[] = [];
    for (let i = 0; i < pd.total.length; i += 3) if (pd.total[i] > 0) nz.push(pd.total[i]);
    nz.sort((a, b) => a - b);
    const maxVal = nz.length ? Math.max(nz[Math.floor(nz.length * 0.99)], nz[nz.length - 1] * 0.05) : 0;
    let lastSum = 0;
    for (let r = 0, b = (pd.cols - 1) * pd.rows; r < pd.rows; r++) lastSum += pd.total[b + r];
    return { maxVal, lastSum };
  }, [pd]);
  // Crypto: $ (calibrated to open interest). Other markets have no public
  // open interest, so sizes read as % of all open pools instead.
  const pct = !crypto;
  const k = scale.lastSum > 0 ? (pct ? 100 / scale.lastSum : isFinite(oiUsd) ? (2 * oiUsd) / scale.lastSum : NaN) : NaN;
  const fmtAmt = (v: number) => (pct ? (isFinite(v) ? `${v < 10 ? v.toFixed(1) : v.toFixed(0)}%` : "—") : fmtUsd(v));
  // The map's grid holds the same open pools spread over more rows: scale it
  // so its rows add up to the same total as the heatmap's.
  const kMap = useMemo(() => {
    if (!pdMap || !isFinite(k)) return k;
    let s = 0;
    for (let r = 0, b = (pdMap.cols - 1) * pdMap.rows; r < pdMap.rows; r++) s += pdMap.total[b + r];
    return s > 0 ? k * (scale.lastSum / s) : k;
  }, [pdMap, k, scale.lastSum]);
  const colors = useMemo(() => buildColors(PALETTES[palette].stops, brightness), [palette, brightness]);
  // Legend bars show exactly what the chart paints (theme + brightness).
  const legendBg = `linear-gradient(90deg, ${colors.slice(1).join(", ")})`;

  /* ── Magnets, sweeps ─────────────────────────────────────────────────── */
  const zones = useMemo(() => (pd ? poolZones(pd, pd.cols - 1, 0.12) : []), [pd]);
  const magnets = useMemo(() => {
    if (!isFinite(mark)) return { above: [] as PoolZone[], below: [] as PoolZone[], max: 1 };
    const pick = (xs: PoolZone[]) => [...xs].sort((a, b) => b.amount - a.amount).slice(0, 3);
    const above = pick(zones.filter(z => z.lo > mark)).sort((a, b) => b.center - a.center);
    const below = pick(zones.filter(z => z.hi < mark)).sort((a, b) => b.center - a.center);
    return { above, below, max: Math.max(1e-9, ...above.map(z => z.amount), ...below.map(z => z.amount)) };
  }, [zones, mark]);
  const bigSweeps = useMemo(() => {
    if (!pd || !pd.sweeps.length) return [];
    const amts = pd.sweeps.map(s => s.amount).sort((a, b) => a - b);
    const cut = amts[Math.floor(amts.length * 0.88)];
    return pd.sweeps.filter(s => s.amount >= cut);
  }, [pd]);
  const sweepMax = useMemo(() => Math.max(1e-9, ...bigSweeps.map(s => s.amount)), [bigSweeps]);
  const openTotal = pd ? scale.lastSum * k : NaN;
  const biggestAbove = magnets.above.reduce<PoolZone | null>((m, z) => (!m || z.amount > m.amount ? z : m), null);
  const biggestBelow = magnets.below.reduce<PoolZone | null>((m, z) => (!m || z.amount > m.amount ? z : m), null);
  const focusMain = focus === "above" ? biggestAbove : focus === "below" ? biggestBelow : null;
  const focusZones = focus ? magnets[focus] : [];

  /* ── Stop checker ────────────────────────────────────────────────────── */
  const entry = entryStr.trim() ? parseFloat(entryStr.replace(/,/g, "")) : mark;
  const stop = parseFloat(stopStr.replace(/,/g, ""));
  const check: StopCheck | null = useMemo(() => {
    if (!isFinite(entry) || !isFinite(stop) || entry <= 0 || stop <= 0) return null;
    if (side === "long" ? stop >= entry : stop <= entry) return null;
    const tol = entry * 0.001;
    const inZone = (p: number) => zones.find(z => p >= z.lo - tol && p <= z.hi + tol) ?? null;
    const inside = inZone(stop);
    const between = zones.filter(z => side === "long" ? z.lo > stop && z.hi < entry : z.hi < stop && z.lo > entry);
    let safer: number | null = null;
    if (inside) {
      let s = stop, z: PoolZone | null = inside;
      for (let i = 0; i < 4 && z; i++) { s = side === "long" ? z.lo * (1 - 0.0015) : z.hi * (1 + 0.0015); z = inZone(s); }
      safer = s;
    }
    const ahead = zones.filter(z => side === "long" ? z.lo > entry : z.hi < entry)
      .sort((a, b) => Math.abs(a.center - entry) - Math.abs(b.center - entry)).slice(0, 2);
    const target = ahead.reduce<PoolZone | null>((m, z) => (!m || z.amount > m.amount ? z : m), null);
    return { inside, between, safer, target, riskPct: (Math.abs(entry - stop) / entry) * 100 };
  }, [entry, stop, side, zones]);

  /* ── Geometry shared by drawing + pointer ────────────────────────────── */
  const frame = (w: number, h: number) => {
    if (!pd || !candles.length) return null;
    const W = w - AXIS_W, H = h - TIME_H;
    const { vis, off } = viewRef.current;
    const end = pd.cols - off, start = Math.max(0, end - vis), n = end - start;
    if (n < 2) return null;
    let lo = Infinity, hi = -Infinity;
    for (let i = start; i < end; i++) { if (candles[i].low < lo) lo = candles[i].low; if (candles[i].high > hi) hi = candles[i].high; }
    // A focused pool pocket always fits in view.
    for (const z of focusZones) { lo = Math.min(lo, z.lo); hi = Math.max(hi, z.hi); }
    const span = hi - lo || hi * 0.01;
    const vMin = lo - span * 0.32, vMax = hi + span * 0.32;
    const pToY = (p: number) => H - ((p - vMin) / (vMax - vMin)) * H;
    const yToP = (y: number) => vMin + ((H - y) / H) * (vMax - vMin);
    return { W, H, start, end, n, vMin, vMax, pToY, yToP, cw: W / n, step: (pd.pMax - pd.pMin) / pd.rows };
  };

  /* ── Drawing ─────────────────────────────────────────────────────────── */
  const drawRef = useRef<() => void>(() => {});
  drawRef.current = () => {
    const cv = canvasRef.current, wrap = wrapRef.current;
    if (!cv || !wrap) return;
    const w = wrap.clientWidth, h = wrap.clientHeight;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const C = light ? CANVAS_THEME.light : CANVAS_THEME.dark;
    ctx.fillStyle = C.bg;
    ctx.fillRect(0, 0, w, h);
    const f = frame(w, h);
    if (!f || !pd) return;
    const { W, H, start, end, n, vMin, vMax, pToY, cw, step } = f;
    const minFrac = minSize / 100;

    // Pools — equal neighbours along a row merge into one block.
    if (showPools && scale.maxVal > 0) {
      for (let r = 0; r < pd.rows; r++) {
        const pLo = pd.pMin + r * step, pHi = pLo + step;
        if (pHi < vMin || pLo > vMax) continue;
        const y0 = Math.floor(pToY(pHi)), y1 = Math.floor(pToY(pLo));
        const rh = Math.max(1, y1 - y0 - (y1 - y0 >= 4 ? 1 : 0));
        let runQ = 0, runX = 0;
        for (let c = start; c <= end; c++) {
          let q = 0;
          if (c < end) {
            const raw = pd.total[c * pd.rows + r] / scale.maxVal;
            if (raw > 0 && raw >= minFrac) q = Math.max(1, Math.min(LEVELS, Math.round(((raw - minFrac) / Math.max(0.01, 1 - minFrac)) * LEVELS)));
          }
          if (q !== runQ) {
            const x = Math.floor((c - start) * cw);
            if (runQ > 0) { ctx.fillStyle = colors[runQ]; ctx.fillRect(runX, y0, x - runX, rh); }
            runQ = q; runX = x;
          }
        }
      }
      if (cw >= 5) {
        ctx.fillStyle = C.seam;
        for (let i = 1; i < n; i++) ctx.fillRect(Math.floor(i * cw) - 0.5, 0, 1, H);
      }
    }

    // VPVR — volume at price over the visible candles (24 rows, left edge).
    if (showVpvr) {
      const N = 24, up = new Float64Array(N), dn = new Float64Array(N);
      const rowOf = (p: number) => Math.max(0, Math.min(N - 1, Math.floor(((p - vMin) / (vMax - vMin)) * N)));
      for (let i = start; i < end; i++) {
        const c = candles[i], v = c.volume ?? 0;
        if (!v) continue;
        const a = rowOf(c.low), b = rowOf(c.high), share = v / (b - a + 1);
        for (let r = a; r <= b; r++) (c.close >= c.open ? up : dn)[r] += share;
      }
      let mx = 0;
      for (let r = 0; r < N; r++) mx = Math.max(mx, up[r] + dn[r]);
      if (mx > 0) {
        const maxW = W * 0.2, rh = H / N;
        for (let r = 0; r < N; r++) {
          const y = H - (r + 1) * rh + 1, wu = (up[r] / mx) * maxW, wd = (dn[r] / mx) * maxW;
          ctx.fillStyle = "rgba(38,166,154,0.42)"; ctx.fillRect(0, y, wu, rh - 2);
          ctx.fillStyle = "rgba(239,83,80,0.42)"; ctx.fillRect(wu, y, wd, rh - 2);
        }
      }
    }

    // Stop checker box (right side).
    if (check && isFinite(entry) && isFinite(stop)) {
      const bx = W - Math.min(W * 0.24, 180);
      const yE = pToY(entry), yS = pToY(stop), danger = !!check.inside;
      ctx.fillStyle = danger ? "rgba(225,29,72,0.26)" : "rgba(20,184,166,0.24)";
      ctx.fillRect(bx, Math.min(yE, yS), W - bx, Math.abs(yS - yE));
      if (check.target) {
        const yT = pToY(check.target.center);
        ctx.fillStyle = "rgba(34,197,94,0.16)";
        ctx.fillRect(bx, Math.min(yE, yT), W - bx, Math.abs(yT - yE));
      }
      ctx.setLineDash([4, 3]); ctx.lineWidth = 1;
      ctx.strokeStyle = C.entry; ctx.beginPath(); ctx.moveTo(bx, yE); ctx.lineTo(W, yE); ctx.stroke();
      ctx.strokeStyle = danger ? "#f43f5e" : "#2dd4bf"; ctx.beginPath(); ctx.moveTo(bx, yS); ctx.lineTo(W, yS); ctx.stroke();
      if (check.safer) { const yF = pToY(check.safer); ctx.strokeStyle = "#2dd4bf"; ctx.beginPath(); ctx.moveTo(bx, yF); ctx.lineTo(W, yF); ctx.stroke(); }
      ctx.setLineDash([]);
    }

    // Volume (+ SMA 9) along the bottom.
    if (showVolume) {
      let mx = 0;
      for (let i = start; i < end; i++) mx = Math.max(mx, candles[i].volume ?? 0);
      if (mx > 0) {
        const vh = H * 0.16;
        for (let i = start; i < end; i++) {
          const c = candles[i], bh = ((c.volume ?? 0) / mx) * vh;
          ctx.fillStyle = c.close >= c.open ? "rgba(38,166,154,0.45)" : "rgba(239,83,80,0.45)";
          ctx.fillRect(Math.floor((i - start) * cw + cw * 0.15), H - bh, Math.max(1, cw * 0.7), bh);
        }
        ctx.strokeStyle = "#f59e0b"; ctx.lineWidth = 1.2; ctx.beginPath();
        let first = true;
        for (let i = Math.max(start, 8); i < end; i++) {
          let s = 0;
          for (let j = i - 8; j <= i; j++) s += candles[j].volume ?? 0;
          const x = (i - start + 0.5) * cw, y = H - (s / 9 / mx) * vh;
          if (first) { ctx.moveTo(x, y); first = false; } else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
    }

    // Candles
    const bodyW = Math.max(1, Math.min(9, cw * 0.62));
    for (let i = start; i < end; i++) {
      const c = candles[i], x = (i - start + 0.5) * cw, upC = c.close >= c.open;
      ctx.strokeStyle = ctx.fillStyle = upC ? "#26a69a" : "#ef5350";
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(Math.round(x) + 0.5, pToY(c.high)); ctx.lineTo(Math.round(x) + 0.5, pToY(c.low)); ctx.stroke();
      const yo = pToY(c.open), yc = pToY(c.close);
      ctx.fillRect(Math.round(x - bodyW / 2), Math.min(yo, yc), Math.max(1, Math.round(bodyW)), Math.max(1, Math.abs(yc - yo)));
    }

    // Sweeps — circled where a big pool got wiped.
    ctx.font = "600 10px -apple-system,system-ui,sans-serif";
    ctx.textAlign = "center";
    for (const s of bigSweeps) {
      if (s.col < start || s.col >= end) continue;
      const x = (s.col - start + 0.5) * cw, y = pToY(s.price), rad = 7 + 9 * Math.sqrt(s.amount / sweepMax);
      ctx.fillStyle = s.side === "long" ? "rgba(244,63,94,0.16)" : "rgba(45,212,191,0.16)";
      ctx.strokeStyle = C.ring; ctx.lineWidth = 1.4;
      ctx.beginPath(); ctx.arc(x, y, rad, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      if (isFinite(k) && rad > 11) {
        ctx.fillStyle = C.ringText;
        ctx.fillText(fmtAmt(s.amount * k), x, s.side === "long" ? y + rad + 11 : y - rad - 4);
      }
    }
    ctx.textAlign = "left";

    // Live liquidations — diamonds at the candle they happened in.
    if (crypto && showLiqs && liqs.length) {
      const t0 = candles[start].time, span = IV_SEC[interval];
      const mxU = Math.max(...liqs.map(l => l.usd));
      for (const l of liqs) {
        const col = Math.floor((l.time - t0) / span);
        if (col < 0 || col >= n) continue;
        const x = (col + 0.5) * cw, y = pToY(l.price), r = 3 + 5 * Math.sqrt(l.usd / mxU);
        ctx.fillStyle = l.side === "long" ? "#f43f5e" : "#22c55e";
        ctx.beginPath(); ctx.moveTo(x, y - r); ctx.lineTo(x + r, y); ctx.lineTo(x, y + r); ctx.lineTo(x - r, y); ctx.closePath(); ctx.fill();
      }
    }

    // Order-book walls.
    if (showBook && walls.length) {
      const mxW = Math.max(...walls.map(x => x.usd));
      ctx.font = "600 10px -apple-system,system-ui,sans-serif";
      ctx.textAlign = "right";
      for (const wl of walls) {
        const y = pToY(wl.price);
        if (y < 0 || y > H) continue;
        ctx.strokeStyle = wl.side === "bid" ? "rgba(34,197,94,0.85)" : "rgba(244,63,94,0.85)";
        ctx.lineWidth = 1 + 2.5 * (wl.usd / mxW);
        ctx.beginPath(); ctx.moveTo(W * 0.55, y); ctx.lineTo(W, y); ctx.stroke();
        ctx.fillStyle = ctx.strokeStyle;
        ctx.fillText(`${wl.side === "bid" ? t("liqPools.book.bid") : t("liqPools.book.ask")} ${fmtUsd(wl.usd)}`, W - 4, y - 4);
      }
      ctx.textAlign = "left";
    }

    // Liquidation profile — open pools per leverage at each price (right edge).
    if (showProfile && showPools) {
      const pc = hover ? hover.col : end - 1;
      const maxW = Math.min(W * 0.18, 150);
      let mx = 0;
      for (let r = 0; r < pd.rows; r++) mx = Math.max(mx, pd.total[pc * pd.rows + r]);
      if (mx > 0) {
        for (let r = 0; r < pd.rows; r++) {
          const pLo = pd.pMin + r * step;
          if (pLo + step < vMin || pLo > vMax) continue;
          const tot = pd.total[pc * pd.rows + r];
          if (tot <= 0) continue;
          const y0 = Math.floor(pToY(pLo + step)), y1 = Math.floor(pToY(pLo));
          const rh = Math.max(1, y1 - y0 - (y1 - y0 >= 4 ? 1 : 0));
          let x = W;
          for (const lev of [...levs].sort((a, b) => a - b)) {
            const v = pd.perLev[lev]?.[pc * pd.rows + r] ?? 0;
            if (v <= 0) continue;
            const bw = (v / mx) * maxW;
            x -= bw;
            ctx.fillStyle = LEV_COLOR[lev];
            ctx.globalAlpha = 0.85;
            ctx.fillRect(x, y0, bw, rh);
          }
        }
        ctx.globalAlpha = 1;
      }
    }

    // Focused pool pockets (header click): the side's top pools as bands,
    // the biggest one bold with its size and distance.
    if (focus && focusZones.length) {
      const rgb = focus === "above" ? "34,197,94" : "244,63,94";
      ctx.font = "700 11px -apple-system,system-ui,sans-serif";
      for (const z of focusZones) {
        const main = z === focusMain;
        const yA = pToY(z.hi), yB = pToY(z.lo), bh = Math.max(3, yB - yA), yT = (yA + yB) / 2 - bh / 2;
        ctx.fillStyle = `rgba(${rgb},${main ? 0.2 : 0.1})`;
        ctx.fillRect(0, yT, W, bh);
        ctx.strokeStyle = `rgba(${rgb},${main ? 0.95 : 0.55})`;
        ctx.lineWidth = main ? 1.6 : 1;
        ctx.setLineDash(main ? [] : [5, 4]);
        ctx.strokeRect(0.5, Math.round(yT) + 0.5, W - 1, Math.max(1, Math.round(bh)));
        ctx.setLineDash([]);
        // Label pill at the pocket's left edge.
        const d = ((z.center - candles[end - 1].close) / candles[end - 1].close) * 100;
        const txt = `${isFinite(k) ? t("liqPools.pocketLiq", { amt: fmtAmt(z.amount * k) }) + " · " : ""}${numP(z.center)} (${d >= 0 ? "+" : ""}${d.toFixed(2)}%)`;
        const tw = ctx.measureText(txt).width + 14, ly = Math.max(10, Math.min(H - 10, (yA + yB) / 2));
        ctx.fillStyle = main ? `rgb(${rgb})` : `rgba(${rgb},0.8)`;
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(8, ly - 9, tw, 18, 9); else ctx.rect(8, ly - 9, tw, 18);
        ctx.fill();
        ctx.fillStyle = "#ffffff";
        ctx.fillText(txt, 15, ly + 4);
      }
    }

    // Price lines (user drawn).
    ctx.setLineDash([6, 4]); ctx.strokeStyle = "#fbbf24"; ctx.lineWidth = 1;
    for (const p of lines) { const y = pToY(p); if (y < 0 || y > H) continue; ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }
    ctx.setLineDash([]);

    // Current price
    const last = candles[end - 1].close, yL = pToY(last);
    ctx.setLineDash([3, 3]); ctx.strokeStyle = C.price; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(0, yL); ctx.lineTo(W, yL); ctx.stroke(); ctx.setLineDash([]);

    // Hovered band + crosshair
    if (hover) {
      const pLo = pd.pMin + hover.row * step, yA = pToY(pLo + step), yB = pToY(pLo);
      ctx.strokeStyle = C.band; ctx.lineWidth = 1;
      ctx.strokeRect(0.5, Math.round(yA) + 0.5, W - 1, Math.max(1, Math.round(yB - yA)));
      ctx.strokeStyle = C.cross;
      ctx.beginPath(); ctx.moveTo(Math.round(hover.x) + 0.5, 0); ctx.lineTo(Math.round(hover.x) + 0.5, H); ctx.stroke();
    }

    // Price axis
    ctx.fillStyle = C.bg; ctx.fillRect(W, 0, AXIS_W, h);
    ctx.fillStyle = C.line; ctx.fillRect(W, 0, 1, H);
    ctx.font = "11px -apple-system,system-ui,sans-serif";
    ctx.fillStyle = C.text;
    const ps = niceStep(vMax - vMin);
    for (let p = Math.ceil(vMin / ps) * ps; p <= vMax; p += ps) {
      const y = pToY(p);
      if (y < 8 || y > H - 4) continue;
      ctx.fillText(numP(p), W + 6, y + 4);
    }
    const tag = (p: number, bg: string, fg: string) => {
      const y = Math.max(9, Math.min(H - 9, pToY(p)));
      ctx.fillStyle = bg; ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(W + 2, y - 9, AXIS_W - 4, 18, 4); else ctx.rect(W + 2, y - 9, AXIS_W - 4, 18);
      ctx.fill();
      ctx.fillStyle = fg; ctx.font = "700 10.5px -apple-system,system-ui,sans-serif";
      ctx.fillText(numP(p), W + 7, y + 4);
    };
    for (const p of lines) if (p >= vMin && p <= vMax) tag(p, "#fbbf24", "#1c1917");
    if (focusMain) tag(focusMain.center, focus === "above" ? "#22c55e" : "#f43f5e", "#ffffff");
    if (hover) tag(hover.price, C.hoverTag, C.hoverTagFg);
    // Live: the price tag flashes with the last tick's direction.
    if (tickDirRef.current < 0) tag(last, "#f43f5e", "#ffffff");
    else tag(last, "#4ade80", "#052e16");

    // Time axis
    ctx.fillStyle = C.time;
    ctx.font = "10px -apple-system,system-ui,sans-serif";
    const intraday = IV_SEC[interval] < 86400;
    for (let fr = 0.08; fr < 1; fr += 0.2) {
      const i = start + Math.floor(fr * n), d = new Date(candles[i].time * 1000);
      const label = intraday
        ? `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`
        : `${d.getMonth() + 1}/${d.getDate()}/${String(d.getFullYear()).slice(2)}`;
      ctx.fillText(label, Math.max(2, (i - start) * cw - 24), H + 15);
    }
  };

  useEffect(() => { drawRef.current(); });
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const ro = new ResizeObserver(() => drawRef.current());
    ro.observe(wrap);
    return () => ro.disconnect();
  }, []);

  /* ── Pointer: hover, drag-pan, wheel/pinch zoom, price lines ─────────── */
  const colsRef = useRef(0);
  colsRef.current = pd?.cols ?? 0;
  const lineToolRef = useRef(lineTool);
  lineToolRef.current = lineTool;
  const linesRef = useRef(lines);
  linesRef.current = lines;
  const setViewClamped = (vis: number, off: number) => {
    const cols = colsRef.current;
    const v = Math.max(MIN_VIS, Math.min(cols || MIN_VIS, Math.round(vis)));
    const o = Math.max(0, Math.min(Math.max(0, cols - v), Math.round(off)));
    if (v !== viewRef.current.vis || o !== viewRef.current.off) setView({ vis: v, off: o });
  };
  const pointAt = (clientX: number, clientY: number) => {
    const cv = canvasRef.current;
    if (!cv || !pd) return null;
    const rect = cv.getBoundingClientRect();
    const f = frame(rect.width, rect.height);
    if (!f) return null;
    const x = clientX - rect.left, y = clientY - rect.top;
    if (x < 0 || x >= f.W || y < 0 || y >= f.H) return null;
    const price = f.yToP(y);
    const row = Math.floor((price - pd.pMin) / f.step);
    if (row < 0 || row >= pd.rows) return null;
    return { col: f.start + Math.min(f.n - 1, Math.floor((x / f.W) * f.n)), row, x, y, price };
  };
  const pointAtRef = useRef(pointAt);
  pointAtRef.current = pointAt;
  const placeLine = (clientX: number, clientY: number) => {
    const p = pointAtRef.current(clientX, clientY);
    if (!p) return;
    const v = +numP(p.price).replace(/,/g, "");
    saveLines([...linesRef.current, v].slice(-12));
    setLineTool(false);
  };
  const placeLineRef = useRef(placeLine);
  placeLineRef.current = placeLine;

  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv) return;
    let drag: { x: number; off: number; moved: boolean } | null = null;
    let pinch: { d: number; vis: number } | null = null;
    const pxPerCol = () => (cv.getBoundingClientRect().width - AXIS_W) / viewRef.current.vis;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = cv.getBoundingClientRect();
      const fx = Math.max(0, Math.min(1, (e.clientX - rect.left) / (rect.width - AXIS_W)));
      const { vis, off } = viewRef.current, nv = vis * (e.deltaY > 0 ? 1.12 : 0.89);
      setViewClamped(nv, off + (vis - nv) * (1 - fx));
    };
    const onDown = (e: MouseEvent) => { drag = { x: e.clientX, off: viewRef.current.off, moved: false }; };
    const onMove = (e: MouseEvent) => {
      if (drag && (e.buttons & 1)) {
        const dx = e.clientX - drag.x;
        if (Math.abs(dx) > 3) drag.moved = true;
        if (drag.moved) { cv.style.cursor = "grabbing"; setViewClamped(viewRef.current.vis, drag.off + dx / pxPerCol()); }
        return;
      }
      if (e.target === cv) setHover(pointAtRef.current(e.clientX, e.clientY));
    };
    const onUp = (e: MouseEvent) => {
      if (drag && !drag.moved && lineToolRef.current && e.target === cv) placeLineRef.current(e.clientX, e.clientY);
      drag = null; cv.style.cursor = "";
    };
    const onLeave = () => setHover(null);
    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        pinch = { d: Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY), vis: viewRef.current.vis };
        drag = null;
      } else if (e.touches.length === 1) drag = { x: e.touches[0].clientX, off: viewRef.current.off, moved: false };
    };
    const onTouchMove = (e: TouchEvent) => {
      if (pinch && e.touches.length === 2) {
        e.preventDefault();
        const d = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
        setViewClamped(pinch.vis * (pinch.d / Math.max(1, d)), viewRef.current.off);
      } else if (drag && e.touches.length === 1) {
        const dx = e.touches[0].clientX - drag.x;
        if (Math.abs(dx) > 6) { drag.moved = true; e.preventDefault(); }
        if (drag.moved) setViewClamped(viewRef.current.vis, drag.off + dx / pxPerCol());
      }
    };
    const onTouchEnd = (e: TouchEvent) => {
      const tch = e.changedTouches[0];
      if (drag && !drag.moved && tch) {
        if (lineToolRef.current) placeLineRef.current(tch.clientX, tch.clientY);
        else setHover(pointAtRef.current(tch.clientX, tch.clientY)); // tap = read the pool
      }
      drag = null;
      if (e.touches.length < 2) pinch = null;
    };
    cv.addEventListener("wheel", onWheel, { passive: false });
    cv.addEventListener("mousedown", onDown);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    cv.addEventListener("mouseleave", onLeave);
    cv.addEventListener("touchstart", onTouchStart, { passive: true });
    cv.addEventListener("touchmove", onTouchMove, { passive: false });
    cv.addEventListener("touchend", onTouchEnd);
    return () => {
      cv.removeEventListener("wheel", onWheel);
      cv.removeEventListener("mousedown", onDown);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      cv.removeEventListener("mouseleave", onLeave);
      cv.removeEventListener("touchstart", onTouchStart);
      cv.removeEventListener("touchmove", onTouchMove);
      cv.removeEventListener("touchend", onTouchEnd);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Full screen: Esc leaves; the page behind can't scroll.
  useEffect(() => {
    if (!full) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setFull(false); };
    window.addEventListener("keydown", onKey);
    document.documentElement.classList.add("lp-noscroll");
    return () => { window.removeEventListener("keydown", onKey); document.documentElement.classList.remove("lp-noscroll"); };
  }, [full]);

  /* ── Pools bar + OHLC read-outs ──────────────────────────────────────── */
  const bar = useMemo(() => {
    if (!pd) return null;
    const col = hover ? hover.col : pd.cols - 1;
    const byLev: Partial<Record<Lev, number>> = {};
    let total = 0;
    for (const lev of levs) {
      const a = pd.perLev[lev];
      if (!a) continue;
      let v = 0;
      if (hover) v = a[col * pd.rows + hover.row];
      else for (let r = 0; r < pd.rows; r++) v += a[col * pd.rows + r];
      byLev[lev] = v * k; total += v * k;
    }
    const step = (pd.pMax - pd.pMin) / pd.rows;
    return { byLev, total, band: hover ? { lo: pd.pMin + hover.row * step, hi: pd.pMin + (hover.row + 1) * step } : null };
  }, [pd, hover, levs, k]);
  const ohlc = candles.length ? candles[hover ? hover.col : candles.length - 1 - view.off] ?? candles[candles.length - 1] : null;
  const toggleLev = (lev: Lev) =>
    setLevs(prev => (prev.includes(lev) ? (prev.length > 1 ? prev.filter(l => l !== lev) : prev) : [...prev, lev].sort((a, b) => a - b)));

  // Settings popover: opens right under the gear (fixed, so the scrolling
  // toolbar can't clip it); closes on scroll/resize, outside tap or Esc.
  const popWrapRef = useRef<HTMLDivElement>(null);
  const [popPos, setPopPos] = useState<{ top: number; right: number } | null>(null);
  const toggleSettings = () => {
    if (settingsOpen) { setSettingsOpen(false); return; }
    const r = popWrapRef.current?.getBoundingClientRect();
    if (!r) return;
    setPopPos({ top: r.bottom + 6, right: Math.max(12, window.innerWidth - r.right) });
    setSettingsOpen(true);
  };
  useEffect(() => {
    if (!settingsOpen) return;
    const close = () => setSettingsOpen(false);
    const onDown = (e: PointerEvent) => { if (!popWrapRef.current?.contains(e.target as Node)) close(); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [settingsOpen]);

  const screenshot = () => {
    const cv = canvasRef.current;
    if (!cv) return;
    try {
      const a = document.createElement("a");
      a.href = cv.toDataURL("image/png");
      a.download = `coinhintz-liquidation-pools-${symLabel.replace(/[^A-Za-z0-9]/g, "")}-${interval}.png`;
      a.click();
    } catch { /* blocked */ }
  };

  /* ── AI read (cooldown per coin, kept across reloads) ────────────────── */
  const aiKey = `liqPoolsAI_${symKey}`;
  useEffect(() => {
    setAi(null); setAiError("");
    const s = readJson<{ at: number; res: LiqAIResponse } | null>(aiKey, null);
    if (s && Date.now() - s.at < AI_COOLDOWN_MS) setAi(s.res);
  }, [aiKey]);
  const aiSaved = readJson<{ at: number } | null>(aiKey, null);
  const aiCooling = !!aiSaved && Date.now() - aiSaved.at < AI_COOLDOWN_MS;
  const runAI = async () => {
    if (!user) { onOpenAuth(); return; }
    if (!isFinite(mark) || aiLoading || aiCooling || exceeded) return;
    if (!consume()) return;
    setAiLoading(true); setAiError("");
    const toC = (z: PoolZone) => {
      const s = z.amount / magnets.max;
      return { priceCenter: z.center, strength: s, label: s >= 0.65 ? "extreme" : s >= 0.38 ? "high" : "moderate", distancePct: ((z.center - mark) / mark) * 100 };
    };
    const la = magnets.below.reduce((s, z) => s + z.amount, 0), sa = magnets.above.reduce((s, z) => s + z.amount, 0);
    const res = await openaiLiq.getLiquidationAnalysis({
      coin: symLabel, range: `${interval} candles, liquidation pools (${crypto ? EX_NAME[exchange] : "Yahoo Finance"})`,
      currentPrice: mark,
      dominantSide: sa > la * 1.25 ? "short" : la > sa * 1.25 ? "long" : "balanced",
      longClusters: magnets.below.map(toC),
      shortClusters: magnets.above.map(toC),
    });
    if (res.success) { setAi(res); writeJson(aiKey, { at: Date.now(), res }); }
    else setAiError(res.error ?? t("liqPools.loadError"));
    setAiLoading(false);
  };

  /* ── UI helpers ───────────────────────────────────────────────────────── */
  const dist = (p: number) => (isFinite(mark) ? ((p - mark) / mark) * 100 : 0);
  const band = (z: PoolZone) => (numP(z.lo) === numP(z.hi) ? fmtP(z.center) : `${fmtP(z.lo)} – ${fmtP(z.hi)}`);
  const agoSec = (s: number) => {
    if (s < 60) return t("liqPools.ago.s", { n: Math.max(1, Math.round(s)) });
    if (s < 3600) return t("liqPools.ago.m", { n: Math.round(s / 60) });
    if (s < 86400) return t("liqPools.ago.h", { n: Math.round(s / 3600) });
    return t("liqPools.ago.d", { n: Math.round(s / 86400) });
  };
  const recentSweeps = [...bigSweeps].sort((a, b) => b.col - a.col).slice(0, 6);
  const magnetRow = (z: PoolZone, kind: "above" | "below") => (
    <li key={`${kind}-${z.center}`} className={`lp-mag lp-mag--${kind}`}>
      <i className="lp-mag-depth" style={{ width: `${Math.max(4, Math.round((z.amount / magnets.max) * 100))}%` }} />
      <span className="lp-mag-band">{band(z)}</span>
      <span className="lp-mag-usd">{fmtAmt(z.amount * k)}</span>
      <span className="lp-mag-dist">{dist(z.center) > 0 ? "+" : ""}{dist(z.center).toFixed(2)}%</span>
    </li>
  );
  const tool = (on: boolean, label: string, icon: string | string[], onClick: () => void, extra = "") => (
    <button type="button" className={`lp-tool${on ? " on" : ""}${extra}`} aria-pressed={on} title={label} aria-label={label} onClick={onClick}>
      <Ico d={icon} />
    </button>
  );
  const nowSec = Date.now() / 1000;
  const chg = ohlc ? ((ohlc.close - ohlc.open) / ohlc.open) * 100 : 0;
  const exName = (x: Exchange) => (x === "all" ? t("liqPools.allExchanges") : EX_NAME[x]);

  return (
    <div className="lp">
      {/* One terminal card: header → toolbar/chart (+ side panels) → how-to. */}
      <div className="lp-shell">
      {/* ── Header ───────────────────────────────────────────────────────── */}
      <header className="lp-head">
        <div className="lp-id">
          <div className="lp-id-row">
            <h2 className="lp-title">{t("liqPools.title")}</h2>
            <span className="lp-pair">{t("liqPools.pair", { sym: symLabel, ex: crypto ? exName(exchange) : t(`liqPools.markets.${market}`) })}</span>
          </div>
        </div>
        <div className="lp-ticker" aria-live="polite">
          <div className="lp-tk"><span>{t("liqPools.mark")}</span><b>{isFinite(mark) ? fmtP(mark) : "—"}</b></div>
          <div className="lp-tk"><span>{t("liqPools.openPools")}</span><b>{pct ? "100%" : fmtUsd(openTotal)}</b></div>
          <button type="button" className={`lp-tk lp-tk--btn lp-tk--up${focus === "above" ? " on" : ""}`} disabled={!biggestAbove}
            aria-pressed={focus === "above"} onClick={() => setFocus(f => (f === "above" ? null : "above"))}>
            <span>{t("liqPools.magnetAbove")}</span>
            {biggestAbove ? <b className="lp-up">{fmtP(biggestAbove.center)} <em>+{dist(biggestAbove.center).toFixed(2)}%</em></b> : <b>—</b>}
            {biggestAbove && isFinite(k) && <small className="lp-tk-liq">{t("liqPools.pocketLiq", { amt: fmtAmt(biggestAbove.amount * k) })}</small>}
          </button>
          <button type="button" className={`lp-tk lp-tk--btn lp-tk--down${focus === "below" ? " on" : ""}`} disabled={!biggestBelow}
            aria-pressed={focus === "below"} onClick={() => setFocus(f => (f === "below" ? null : "below"))}>
            <span>{t("liqPools.magnetBelow")}</span>
            {biggestBelow ? <b className="lp-down">{fmtP(biggestBelow.center)} <em>{dist(biggestBelow.center).toFixed(2)}%</em></b> : <b>—</b>}
            {biggestBelow && isFinite(k) && <small className="lp-tk-liq">{t("liqPools.pocketLiq", { amt: fmtAmt(biggestBelow.amount * k) })}</small>}
          </button>
        </div>
      </header>

      <div className="lp-grid">
        {/* ── Chart ───────────────────────────────────────────────────────── */}
        <section className={`lp-chart-card${full ? " lp-chart-card--full" : ""}`}>
          {/* Toolbar */}
          <div className="lp-toolbar">
            <div className="lp-view" role="tablist" aria-label={t("liqPools.map.view")}>
              <button type="button" role="tab" aria-selected={mode === "heatmap"} className={mode === "heatmap" ? "on" : ""} onClick={() => setMode("heatmap")}>{t("liqPools.map.heatmap")}</button>
              <button type="button" role="tab" aria-selected={mode === "map"} className={mode === "map" ? "on" : ""} onClick={() => setMode("map")}>{t("liqPools.map.map")}</button>
            </div>
            <select className="lp-select" value={market} onChange={e => setMarket(e.target.value as Market)} aria-label={t("liqPools.market")}>
              {MARKETS.map(m => <option key={m} value={m}>{t(`liqPools.markets.${m}`)}</option>)}
            </select>
            {/* Coin: opens the app's coin picker (same list/search as everywhere). */}
            {crypto && onOpenCoinPicker && (
              <button type="button" className="lp-select lp-coin-btn" aria-label={t("liqPools.pickCoin")} title={t("liqPools.pickCoin")}
                onClick={e => onOpenCoinPicker(e.currentTarget)}>
                {activeCoin}
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
              </button>
            )}
            {crypto ? (
              <select className="lp-select" value={exchange} onChange={e => setExchange(e.target.value as Exchange)} aria-label={t("liqPools.exchange")}>
                {EXCHANGES.map(x => (
                  <option key={x} value={x} disabled={x === "deribit" && !DERIBIT_COINS.has(activeCoin ?? "")}>{exName(x)}</option>
                ))}
              </select>
            ) : (
              <select className="lp-select" value={ySym} onChange={e => setYSym(e.target.value)} aria-label={t("liqPools.symbol")}>
                {YAHOO[market as Exclude<Market, "crypto">].map(s => <option key={s.sym} value={s.sym}>{s.label}</option>)}
              </select>
            )}
            <div className="lp-tabs" role="group" aria-label={t("liqPools.interval")}>
              {INTERVALS.map(iv => (
                <button key={iv} type="button" className={iv === interval ? "on" : ""} aria-pressed={iv === interval} onClick={() => setIntervalKey(iv)}>
                  {t(`liqPools.iv.${iv}`)}
                </button>
              ))}
            </div>
            <span className="lp-sep" />
            <label className="lp-mini" title={t("liqPools.lookbackTitle")}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 2h12M6 22h12M7 2c0 5 10 5 10 10S7 17 7 22M17 2c0 5-10 5-10 10s10 5 10 10"/></svg>
              <select value={lookback} onChange={e => setLookback(+e.target.value)} aria-label={t("liqPools.lookback")}>
                {LOOKBACKS.map(d => <option key={d} value={d}>{d ? t("liqPools.lookbackDays", { n: d }) : t("liqPools.lookbackAll")}</option>)}
              </select>
            </label>
            <label className="lp-mini lp-mini--range" title={t("liqPools.minSizeTitle")}>
              <i className="lp-mini-scale" style={{ background: legendBg }} aria-hidden="true" />
              <input type="range" min={0} max={60} step={1} value={minSize} onChange={e => setMinSize(+e.target.value)} aria-label={t("liqPools.minSize")} />
              <input type="number" min={0} max={60} value={minSize} onChange={e => setMinSize(Math.max(0, Math.min(60, +e.target.value || 0)))} aria-label={t("liqPools.minSize")} />
            </label>
            <label className="lp-mini" title={t("liqPools.rowSizeTitle")}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5"/></svg>
              <input type="number" min={1} max={6} value={rowSize} onChange={e => setRowSize(Math.max(1, Math.min(6, Math.round(+e.target.value) || 1)))} aria-label={t("liqPools.rowSize")} />
            </label>
            <span className="lp-sep" />
            {tool(showPools, showPools ? t("liqPools.tools.hide") : t("liqPools.tools.show"), showPools ? I.eye : I.eyeOff, () => setShowPools(v => !v))}
            {tool(showProfile, t("liqPools.tools.profile"), I.profile, () => setShowProfile(v => !v))}
            {crypto && tool(showBook && bookOk, t("liqPools.tools.book"), I.book, () => setShowBook(v => !v), !bookOk ? " lp-tool--na" : "")}
            {tool(showVolume, t("liqPools.tools.volume"), I.volume, () => setShowVolume(v => !v))}
            {tool(showVpvr, t("liqPools.tools.vpvr"), I.vpvr, () => setShowVpvr(v => !v))}
            {crypto && tool(showLiqs, t("liqPools.tools.liqs"), I.bolt, () => setShowLiqs(v => !v))}
            {tool(lineTool, t("liqPools.tools.line"), I.line, () => setLineTool(v => !v))}
            {lines.length > 0 && (
              <button type="button" className="lp-tool lp-tool--text" onClick={() => saveLines([])}>{t("liqPools.tools.clearLines", { n: lines.length })}</button>
            )}
            <span className="lp-sep" />
            {tool(false, t("liqPools.refresh"), I.refresh, () => setReload(n => n + 1))}
            {tool(false, t("liqPools.tools.screenshot"), I.camera, screenshot)}
            <div className="lp-pop-wrap" ref={popWrapRef}>
              {tool(settingsOpen, t("liqPools.settings.title"), I.gear, toggleSettings)}
              {settingsOpen && popPos && (
                <div className="lp-pop" role="dialog" aria-label={t("liqPools.settings.title")} style={{ top: popPos.top, right: popPos.right }}>
                  <div className="lp-pop-h">{t("liqPools.settings.palette")}</div>
                  <div className="lp-pals">
                    {PALETTES.map((p, i) => (
                      <button key={p.key} type="button" className={palette === i ? "on" : ""} aria-pressed={palette === i} onClick={() => setPalette(i)}
                        aria-label={t(`liqPools.settings.pal.${p.key}`)} title={t(`liqPools.settings.pal.${p.key}`)}>
                        <i style={{ background: cssScale(p.stops) }} />
                      </button>
                    ))}
                  </div>
                  <div className="lp-pop-h">{t("liqPools.settings.brightness")} <b>{Math.round(brightness * 100)}%</b></div>
                  <input type="range" min={0.5} max={2} step={0.05} value={brightness} onChange={e => setBrightness(+e.target.value)} aria-label={t("liqPools.settings.brightness")} />
                  <button type="button" className="lp-pop-reset" onClick={() => { setBrightness(1); setPalette(0); setMinSize(6); setRowSize(1); setLookback(0); setLevs(DEFAULT_LEVS); }}>
                    {t("liqPools.settings.reset")}
                  </button>
                </div>
              )}
            </div>
            {tool(full, full ? t("liqPools.tools.exitFull") : t("liqPools.tools.full"), full ? I.exitFull : I.full, () => setFull(v => !v))}
          </div>

          {/* Pools: leverage tick-boxes with $ — hovered band, or all open pools */}
          <div className="lp-bar" aria-live="polite">
            <span className="lp-bar-h">{t("liqPools.barTitle")}</span>
            {LEVERAGES_ALL.map(lev => {
              const on = levs.includes(lev);
              return (
                <button key={lev} type="button" className={`lp-chip${on ? " on" : ""}`} aria-pressed={on} onClick={() => toggleLev(lev)}
                  style={{ "--lev": LEV_COLOR[lev] } as React.CSSProperties}>
                  <i aria-hidden="true">{on && <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12l5 5L20 7"/></svg>}</i>
                  {lev}×<b>{on && bar ? fmtAmt(bar.byLev[lev] ?? 0) : "—"}</b>
                </button>
              );
            })}
            <span className="lp-total">{t("liqPools.total")} <b>{bar ? fmtAmt(bar.total) : "—"}</b></span>
            <span className="lp-where">{bar?.band ? `${numP(bar.band.lo)} ${t("liqPools.to")} ${numP(bar.band.hi)}` : t("liqPools.allOpen")}</span>
          </div>

          <div ref={wrapRef} className={`lp-canvas-wrap${lineTool ? " lp-canvas-wrap--line" : ""}`}>
            <canvas ref={canvasRef} className="lp-canvas" />
            {/* Map view: drawn over the heatmap (which stays mounted underneath). */}
            {mode === "map" && pdMap && (
              <LiquidityMap
                pd={pdMap}
                levs={levs}
                k={kMap}
                mark={mark}
                title={t("liqPools.map.title", { sym: crypto ? `${activeCoin ?? ""}USD` : symLabel })}
                fmtAmt={fmtAmt}
                numP={numP}
              />
            )}
            {ohlc && (
              <div className="lp-legend-ohlc">
                {live && <span className="lp-live-pill"><i aria-hidden="true" />{t("liqPools.live.live")}</span>}
                <span className="lp-legend-sym">{symLabel} · {t(`liqPools.iv.${interval}`)} · {crypto ? exName(exchange) : t(`liqPools.markets.${market}`)}</span>
                <span className={chg >= 0 ? "lp-up" : "lp-down"}>
                  O {numP(ohlc.open)} H {numP(ohlc.high)} L {numP(ohlc.low)} C {numP(ohlc.close)} {chg >= 0 ? "+" : ""}{chg.toFixed(2)}%
                </span>
                {(ohlc.volume ?? 0) > 0 && (
                  <span className="lp-legend-vol">
                    {t("liqPools.vol")} {crypto ? fmtUsd((ohlc.volume ?? 0) * ohlc.close) : Math.round(ohlc.volume ?? 0).toLocaleString("en-US")}
                  </span>
                )}
              </div>
            )}
            {lineTool && <div className="lp-hint">{t("liqPools.tools.lineHint")}</div>}
            {loading && <div className="lp-overlay">{t("liqPools.loading")}</div>}
            {!loading && error && <div className="lp-overlay lp-overlay--err">{error}</div>}
            <div className="lp-zoom">
              <button type="button" aria-label={t("liqPools.zoomIn")} onClick={() => setViewClamped(view.vis * 0.75, view.off)}>+</button>
              <button type="button" aria-label={t("liqPools.zoomOut")} onClick={() => setViewClamped(view.vis * 1.33, view.off)}>−</button>
              {(view.vis !== DEFAULT_VIS || view.off !== 0) && (
                <button type="button" aria-label={t("liqPools.resetView")} onClick={() => setViewClamped(DEFAULT_VIS, 0)}>↺</button>
              )}
            </div>
          </div>

          <div className="lp-foot">
            <div className="lp-legend">
              <span>{t("liqPools.small")}</span>
              <i style={{ background: legendBg }} />
              <span>{t("liqPools.large")}</span>
            </div>
            <span className="lp-key"><i className="lp-key-sweep" aria-hidden="true" />{t("liqPools.sweepKey")}</span>
            {crypto && showLiqs && <span className="lp-key"><i className="lp-key-liq" aria-hidden="true" />{t("liqPools.liqKey")}</span>}
            {showProfile && <span className="lp-key">{t("liqPools.profileKey")}</span>}
            {crypto && showBook && !bookOk && <span className="lp-key">{t("liqPools.book.binanceOnly")}</span>}
            {pct && <span className="lp-key">{t("liqPools.pctNote")}</span>}
          </div>
        </section>

        {/* ── Side ───────────────────────────────────────────────────────── */}
        <aside className="lp-side">
          <section className="lp-card">
            <h3 className="lp-h">{t("liqPools.magnets.title")}</h3>
            <p className="lp-sub">{t("liqPools.magnets.sub")}</p>
            <div className="lp-mag-label lp-up">{t("liqPools.magnets.above")}</div>
            <ul className="lp-mags">{magnets.above.length ? magnets.above.map(z => magnetRow(z, "above")) : <li className="lp-empty">—</li>}</ul>
            <div className="lp-mag-mark">{t("liqPools.mark")} {isFinite(mark) ? fmtP(mark) : "—"}</div>
            <ul className="lp-mags">{magnets.below.length ? magnets.below.map(z => magnetRow(z, "below")) : <li className="lp-empty">—</li>}</ul>
            <div className="lp-mag-label lp-down">{t("liqPools.magnets.below")}</div>
          </section>

          <section className="lp-card">
            <h3 className="lp-h">{t("liqPools.stop.title")}</h3>
            <p className="lp-sub">{t("liqPools.stop.sub")}</p>
            <div className="lp-seg" role="group" aria-label={t("liqPools.stop.side")}>
              <button type="button" className={side === "long" ? "on lp-seg-long" : ""} onClick={() => setSide("long")}>{t("liqPools.stop.long")}</button>
              <button type="button" className={side === "short" ? "on lp-seg-short" : ""} onClick={() => setSide("short")}>{t("liqPools.stop.short")}</button>
            </div>
            <div className="lp-inputs">
              <label><span>{t("liqPools.stop.entry")}</span>
                <input inputMode="decimal" value={entryStr} placeholder={isFinite(mark) ? numP(mark) : ""} onChange={e => setEntryStr(e.target.value)} />
              </label>
              <label><span>{t("liqPools.stop.stop")}</span>
                <input inputMode="decimal" value={stopStr} placeholder={isFinite(mark) ? numP(side === "long" ? mark * 0.98 : mark * 1.02) : ""} onChange={e => setStopStr(e.target.value)} />
              </label>
            </div>
            {!check && stopStr.trim() !== "" && isFinite(stop) && (
              <p className="lp-verdict lp-verdict--muted">{side === "long" ? t("liqPools.stop.belowEntry") : t("liqPools.stop.aboveEntry")}</p>
            )}
            {check && (
              <div className={`lp-verdict ${check.inside ? "lp-verdict--bad" : "lp-verdict--ok"}`}>
                <b>{check.inside ? t("liqPools.stop.insideTitle") : t("liqPools.stop.clearTitle")}</b>
                <p>{check.inside ? t("liqPools.stop.inside", { usd: fmtAmt(check.inside.amount * k), band: band(check.inside) }) : t("liqPools.stop.clear")}</p>
                {check.between.length > 0 && (
                  <p className="lp-warn">{t("liqPools.stop.between", { usd: fmtAmt(check.between.reduce((s, z) => s + z.amount, 0) * k) })}</p>
                )}
                <dl className="lp-facts">
                  <div><dt>{t("liqPools.stop.risk")}</dt><dd>{check.riskPct.toFixed(2)}%</dd></div>
                  {check.target && <div><dt>{t("liqPools.stop.target")}</dt><dd>{fmtP(check.target.center)} <em>{fmtAmt(check.target.amount * k)}</em></dd></div>}
                </dl>
                {check.safer && (
                  <button type="button" className="lp-btn" onClick={() => setStopStr(numP(check.safer!).replace(/,/g, ""))}>
                    {t("liqPools.stop.useSafer", { price: fmtP(check.safer) })}
                  </button>
                )}
              </div>
            )}
          </section>

          {crypto && <section className="lp-card">
            <div className="lp-card-head">
              <h3 className="lp-h">{t("liqPools.live.title")}</h3>
              <span className={`lp-live lp-live--${liqStatus}`}>{t(`liqPools.live.${liqStatus}`)}</span>
            </div>
            <p className="lp-sub">{t("liqPools.live.sub")}</p>
            <ul className="lp-sweeps">
              {!showLiqs ? <li className="lp-empty"><button type="button" className="lp-link" onClick={() => setShowLiqs(true)}>{t("liqPools.live.turnOn")}</button></li>
                : liqs.length ? liqs.slice(0, 8).map(l => (
                  <li key={l.id}>
                    <span className={l.side === "long" ? "lp-down" : "lp-up"}>{l.side === "long" ? t("liqPools.live.long") : t("liqPools.live.short")}</span>
                    <span className="lp-sw-px">{fmtP(l.price)}</span>
                    <b>{fmtUsd(l.usd)}</b>
                    <em>{agoSec(nowSec - l.time)}</em>
                  </li>
                )) : <li className="lp-empty">{liqStatus === "unavailable" ? t("liqPools.live.unavailableNote") : t("liqPools.live.waiting")}</li>}
            </ul>
          </section>}

          <section className="lp-card">
            <h3 className="lp-h">{t("liqPools.sweeps.title")}</h3>
            <p className="lp-sub">{t("liqPools.sweeps.sub")}</p>
            <ul className="lp-sweeps">
              {recentSweeps.length ? recentSweeps.map(s => (
                <li key={`${s.col}-${s.side}`}>
                  <span className={s.side === "long" ? "lp-down" : "lp-up"}>{s.side === "long" ? t("liqPools.sweeps.longs") : t("liqPools.sweeps.shorts")}</span>
                  <span className="lp-sw-px">{fmtP(s.price)}</span>
                  <b>{fmtAmt(s.amount * k)}</b>
                  <em>{agoSec(candles.length ? candles[candles.length - 1].time - candles[s.col].time + IV_SEC[interval] : 0)}</em>
                </li>
              )) : <li className="lp-empty">—</li>}
            </ul>
          </section>

          <section className="lp-card">
            <div className="lp-card-head">
              <h3 className="lp-h">{t("liqPools.ai.title")}</h3>
              {!(exceeded && user) && (
                <button type="button" className="lp-btn lp-btn--ai" disabled={aiLoading || aiCooling || !isFinite(mark)} onClick={runAI}>
                  {aiLoading ? t("liqPools.ai.loading") : aiCooling ? t("liqPools.ai.fresh") : t("liqPools.ai.run")}
                </button>
              )}
            </div>
            {exceeded && user ? (
              <div className="lp-ai-lock">
                <p>{limit > 0 ? t("liqPools.ai.usedUp", { used, limit }) : t("liqPools.ai.paid")}</p>
                <button type="button" className="lp-btn" onClick={onOpenUpgrade}>{t("liqPools.ai.seePlans")}</button>
              </div>
            ) : ai ? (
              <div className="lp-ai">
                {ai.analysis && <p>{ai.analysis}</p>}
                {ai.ourTake && <p className="lp-ai-take"><b>{t("liqPools.ai.take")}</b> {ai.ourTake}</p>}
              </div>
            ) : (
              <p className="lp-sub">{aiError || t("liqPools.ai.hint")}</p>
            )}
          </section>
        </aside>
      </div>

      {/* ── How to read it ──────────────────────────────────────────────── */}
      <section className="lp-how">
        {(["1", "2", "3"] as const).map(n => (
          <div key={n} className="lp-how-card">
            <span className="lp-how-n">0{n}</span>
            <b>{t(`liqPools.how.t${n}`)}</b>
            <p>{t(`liqPools.how.d${n}`)}</p>
          </div>
        ))}
      </section>
      <p className="lp-disclaimer">{t("liqPools.disclaimer")}</p>
      </div>
    </div>
  );
};

export default LiquidationPools;
