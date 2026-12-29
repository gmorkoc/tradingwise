import { useEffect, useRef, useState } from "react";
import type { CSSProperties, PointerEvent as ReactPointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { fetchBn, CoinSymbol } from "../services/coinglass";
import "../styles/HighFrequencyChart.css";
import { FlowDriverCard } from "./FlowDriverCard";
import { HfCluster } from "./HfCluster";

/* High-Frequency chart (Pro) — 1-second candles from Binance spot, kept live
 * from the aggTrade stream, re-bucketed client-side into 1s / 5s / 15s.
 * Under the price: per-bar buy/sell delta and a running CVD line.
 * "Bot direction" scans the last 60s of live trades for algorithmic
 * footprints: the same size repeated, same-size bursts on a fixed timer
 * (TWAP-like) and one price printed over and over (iceberg refills).
 * Everything is heuristic — it flags automated-looking flow, it can't know
 * who placed the orders. */

const SYMBOLS = [
  "BTC", "ETH", "BNB", "XRP", "SOL", "TRX", "DOGE", "ADA", "LINK", "XLM",
  "BCH", "LTC", "AVAX", "SUI", "HBAR", "SHIB", "DOT", "UNI", "NEAR", "AAVE",
  "ICP", "ETC", "APT", "ARB", "OP", "FIL", "ATOM", "PEPE", "WLD", "ENA",
  "TAO", "INJ", "RENDER", "SEI", "ZEC",
];
// Seconds per bar. 1m / 5m: real 1-minute history from Binance for older
// bars, the recent minutes rebuilt from the live 1s bars (so they update
// live and keep the bot markers).
const TFS = [1, 5, 15, 60, 300] as const;
type Tf = typeof TFS[number];
const MAX_BARS = 3600;          // 1h of 1s bars in memory
const WIN_MS = 60_000;          // bot-detection window
const KEEP_MS = 90_000;         // trades kept for the window
const AXIS_W = 66;
const TIME_H = 20;
const DEFAULT_VIS = 120;
const MIN_VIS = 20;
const MAX_VIS = 900;
const THRESHOLDS = [5e3, 1e4, 2.5e4, 5e4, 1e5, 2.5e5, 5e5, 1e6];
const TAPE_KEEP = 200;
const TAPE_SHOW = 60;
const MIN_CLUSTER_USD = 150;    // ignore dust when looking for repeated sizes
// Canvas palettes — the chart follows the app theme (read on every draw;
// a theme switch triggers a redraw, see the MutationObserver below).
const PALETTES = {
  dark: {
    bg: "#000000", up: "#22c55e", down: "#f43f5e", botBuy: "#22d3ee", botSell: "#fbbf24",
    grid: "rgba(255,255,255,0.1)", sep: "rgba(255,255,255,0.22)", pane: "rgba(255,255,255,0.035)", axis: "rgba(255,255,255,0.45)",
    cross: "rgba(255,255,255,0.3)", tag: "#334155", tagText: "#fff", sym: "rgba(255,255,255,0.85)",
    deltaUp: "rgba(34,197,94,0.75)", deltaDown: "rgba(244,63,94,0.75)", cvd: "#a78bfa", lastText: "#fff",
  },
  light: {
    bg: "#ffffff", up: "#16a34a", down: "#e11d48", botBuy: "#0891b2", botSell: "#d97706",
    grid: "rgba(15,23,42,0.11)", sep: "rgba(15,23,42,0.24)", pane: "rgba(15,23,42,0.035)", axis: "rgba(15,23,42,0.55)",
    cross: "rgba(15,23,42,0.35)", tag: "#0f172a", tagText: "#fff", sym: "rgba(15,23,42,0.85)",
    deltaUp: "rgba(22,163,74,0.7)", deltaDown: "rgba(225,29,72,0.7)", cvd: "#7c3aed", lastText: "#fff",
  },
};
const isLightTheme = () => typeof document !== "undefined" && document.documentElement.getAttribute("data-theme") === "light";

interface Bar { t: number; o: number; h: number; l: number; c: number; buy: number; sell: number; n: number; botB: number; botS: number }
interface Tr { T: number; p: number; q: number; qs: string; ps: string; usd: number; buy: boolean }
interface Big { id: number; T: number; p: number; usd: number; buy: boolean }
type Side = "buy" | "sell";
interface Finding { kind: "size" | "timed" | "iceberg"; side: Side; count: number; usd: number; size: number; price: number; every: number }
interface BotRead { dir: Side | "neutral"; strength: number; share: number; botBuy: number; botSell: number; findings: Finding[]; enough: boolean }
interface Flow { chg: number; buy: number; sell: number; tps: number; largest: Big | null; hist: { buy: number; sell: number }[] }
type Status = "connecting" | "live" | "reconnecting";

interface Props {
  coin: CoinSymbol;
  onOpenAuth?: (view?: "login" | "signup") => void;
  onOpenUpgrade?: () => void;
}

/* ── Formatting ──────────────────────────────────────────────────────────── */
const fmtUsd = (v: number): string => {
  const a = Math.abs(v);
  if (!isFinite(a)) return "—";
  if (a >= 1e9) return `$${(a / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `$${(a / 1e6).toFixed(2)}M`;
  if (a >= 1e3) return `$${(a / 1e3).toFixed(1)}K`;
  return `$${a.toFixed(0)}`;
};
const fmtSigned = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${fmtUsd(v)}`;
const fmtPrice = (p: number): string => {
  if (!isFinite(p)) return "—";
  if (p >= 1000) return p.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (p >= 1) return p.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
  return p.toLocaleString("en-US", { maximumSignificantDigits: 5 });
};
const fmtQty = (q: number) => q.toLocaleString("en-US", { maximumFractionDigits: q >= 100 ? 0 : 6 });
const pad2 = (n: number) => String(n).padStart(2, "0");
const fmtClock = (ms: number) => { const d = new Date(ms); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`; };
const fmtHm = (ms: number) => { const d = new Date(ms); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };
const niceStep = (span: number, n: number) => {
  const raw = span / n, mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const k = raw / mag;
  return (k < 1.5 ? 1 : k < 3 ? 2 : k < 7 ? 5 : 10) * mag;
};
const TIME_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200];

/* ── Bars ────────────────────────────────────────────────────────────────── */
const emptyBar = (t: number, p: number): Bar => ({ t, o: p, h: p, l: p, c: p, buy: 0, sell: 0, n: 0, botB: 0, botS: 0 });

function aggregate(src: Bar[], tf: Tf): Bar[] {
  if (tf === 1) return src;
  const out: Bar[] = [];
  let cur: Bar | null = null;
  for (const b of src) {
    const t = Math.floor(b.t / tf) * tf;
    if (!cur || cur.t !== t) {
      cur = { ...b, t };
      out.push(cur);
    } else {
      if (b.h > cur.h) cur.h = b.h;
      if (b.l < cur.l) cur.l = b.l;
      cur.c = b.c;
      cur.buy += b.buy; cur.sell += b.sell; cur.n += b.n;
      cur.botB += b.botB; cur.botS += b.botS;
    }
  }
  return out;
}

// Bars for a view. Seconds: the 1s bars re-bucketed. Minutes: Binance's
// 1-minute history up to where the 1s bars start, then the 1s bars rolled
// up into minutes (live, with bot flow), then 5m from those if asked.
function barsFor(secs: Bar[], minHist: Bar[], tf: Tf): Bar[] {
  if (tf < 60) return aggregate(secs, tf);
  const from = secs.length ? Math.ceil(secs[0].t / 60) * 60 : Infinity;
  const mins = [...minHist.filter((b) => b.t < from), ...aggregate(secs.filter((b) => b.t >= from), 60)];
  return tf === 60 ? mins : aggregate(mins, tf);
}

/* ── Bot detection (heuristics over the last 60s of trades) ──────────────── */
function detectBots(win: Tr[]): { read: BotRead; perSec: Map<number, { b: number; s: number }> } {
  let total = 0;
  for (const tr of win) total += tr.usd;
  const flagged = new Int8Array(win.length); // +1 bot buying, −1 bot selling
  const findings: Finding[] = [];

  // 1 + 2. The exact same size again and again on one side; if those prints
  // come in bursts on a steady timer it's a scheduled (TWAP-style) bot.
  const groups = new Map<string, number[]>();
  win.forEach((tr, i) => {
    if (tr.usd < MIN_CLUSTER_USD) return;
    const k = (tr.buy ? "b" : "s") + tr.qs;
    const g = groups.get(k);
    if (g) g.push(i); else groups.set(k, [i]);
  });
  for (const idx of groups.values()) {
    if (idx.length < 6) continue;
    const side: Side = win[idx[0]].buy ? "buy" : "sell";
    const starts: number[] = [];
    let last = -Infinity;
    for (const i of idx) { const T = win[i].T; if (T - last > 250) starts.push(T); last = T; }
    let every = 0;
    if (starts.length >= 4) {
      const gaps = starts.slice(1).map((s, j) => s - starts[j]);
      const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length;
      const sd = Math.sqrt(gaps.reduce((a, g) => a + (g - mean) ** 2, 0) / gaps.length);
      if (mean >= 500 && sd / mean < 0.35) every = mean / 1000;
    }
    let usd = 0;
    for (const i of idx) { usd += win[i].usd; if (!flagged[i]) flagged[i] = side === "buy" ? 1 : -1; }
    findings.push({ kind: every ? "timed" : "size", side, count: every ? starts.length : idx.length, usd, size: win[idx[0]].q, price: 0, every });
  }

  // 3. One price printed many times by the same aggressor side across
  // several seconds while price elsewhere moves: a hidden (iceberg) order
  // keeps refilling. The bot is the PASSIVE side, so its direction is the
  // opposite of the takers hitting it. Skipped on coins whose price barely
  // ticks (every trade would sit on 1–2 prices).
  const levels = new Map<string, { idx: number[]; usd: number; secs: Set<number> }>();
  const prices = new Set<string>();
  win.forEach((tr, i) => {
    prices.add(tr.ps);
    const k = `${tr.buy ? "b" : "s"}|${tr.ps}`;
    let l = levels.get(k);
    if (!l) { l = { idx: [], usd: 0, secs: new Set() }; levels.set(k, l); }
    l.idx.push(i); l.usd += tr.usd; l.secs.add(Math.floor(tr.T / 1000));
  });
  if (prices.size >= 8) {
    const sorted = [...levels.values()].map((l) => l.usd).sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)] || 0;
    for (const l of levels.values()) {
      if (l.idx.length < 8 || l.secs.size < 4) continue;
      if (l.usd < Math.max(5000, total * 0.03, median * 4)) continue;
      const aggrBuy = win[l.idx[0]].buy;
      const side: Side = aggrBuy ? "sell" : "buy";
      for (const i of l.idx) if (!flagged[i]) flagged[i] = side === "buy" ? 1 : -1;
      findings.push({ kind: "iceberg", side, count: l.idx.length, usd: l.usd, size: 0, price: win[l.idx[0]].p, every: 0 });
    }
  }

  let botBuy = 0, botSell = 0;
  const perSec = new Map<number, { b: number; s: number }>();
  win.forEach((tr, i) => {
    if (!flagged[i]) return;
    const sec = Math.floor(tr.T / 1000);
    let m = perSec.get(sec);
    if (!m) { m = { b: 0, s: 0 }; perSec.set(sec, m); }
    if (flagged[i] > 0) { botBuy += tr.usd; m.b += tr.usd; } else { botSell += tr.usd; m.s += tr.usd; }
  });
  const bot = botBuy + botSell;
  const share = total > 0 ? bot / total : 0;
  const imb = bot > 0 ? (botBuy - botSell) / bot : 0;
  const strength = Math.round(100 * Math.abs(imb) * Math.min(1, share / 0.15));
  const enough = win.length >= 30;
  const dir: BotRead["dir"] = enough && strength >= 20 ? (imb > 0 ? "buy" : "sell") : "neutral";
  findings.sort((a, b) => b.usd - a.usd);
  return { read: { dir, strength: enough ? strength : 0, share, botBuy, botSell, findings: findings.slice(0, 4), enough }, perSec };
}

/* ── Live read: a second-by-second momentum score + short notes when
 * something happens (breakouts, bursts, wick rejections, absorption,
 * streaks, fading moves, bot flips, whale prints). Pure heuristics over
 * the completed 1s bars and the last 60s of trades. ───────────────────── */
type Tone = "up" | "down" | "flat";
interface Note { id: number; T: number; key: string; tone: Tone; args: Record<string, string | number> }
interface LiveRead { level: -2 | -1 | 0 | 1 | 2; score: number; chg10: number; delta10: number }
interface ReadMem { last: Record<string, number>; botDir: string; level: number; id: number }
const LEVEL_KEY: Record<number, string> = { [-2]: "strongSell", [-1]: "sell", 0: "chop", 1: "buy", 2: "strongBuy" };
const FEED_KEEP = 40;

function analyzeTick(bars: Bar[], win: Tr[], bot: BotRead, mem: ReadMem, now: number): { read: LiveRead | null; notes: Note[] } {
  const done = bars.slice(-61, -1); // completed 1s bars, up to 60
  if (done.length < 20) return { read: null, notes: [] };
  const notes: Note[] = [];
  const push = (key: string, tone: Tone, args: Note["args"], cool = 20_000) => {
    if (now - (mem.last[key] ?? 0) < cool) return;
    mem.last[key] = now;
    notes.push({ id: mem.id++, T: now, key, tone, args });
  };
  const sum = (a: Bar[], f: (b: Bar) => number) => a.reduce((s, b) => s + f(b), 0);
  const last = done[done.length - 1];
  const p = last.c;
  const avgRange = sum(done, (b) => b.h - b.l) / done.length || p * 1e-6;
  const avgVol = sum(done, (b) => b.buy + b.sell) / done.length;

  // Momentum score: last-10s move (scaled by typical bar range) + delta imbalance.
  const r10 = done.slice(-10);
  const chg10 = ((p - r10[0].o) / r10[0].o) * 100;
  const d10 = sum(r10, (b) => b.buy - b.sell);
  const v10 = sum(r10, (b) => b.buy + b.sell);
  const imb10 = v10 > 0 ? d10 / v10 : 0;
  const move10 = (p - r10[0].o) / (avgRange * Math.sqrt(10));
  const score = Math.max(-1, Math.min(1, move10 / 2)) * 0.6 + imb10 * 0.4;
  let level = (score > 0.5 ? 2 : score > 0.2 ? 1 : score < -0.5 ? -2 : score < -0.2 ? -1 : 0) as LiveRead["level"];
  // Size floor: the score is relative to recent volatility, so on a dead
  // tape a 20-cent tick scored as "strong". A real call needs a real move
  // and real trading: under 0.02% in 10s or under 6 trades → no side;
  // "strong" needs at least 0.05%.
  const n10 = sum(r10, (b) => b.n);
  if (Math.abs(chg10) < 0.02 || n10 < 6) level = 0;
  else if (Math.abs(chg10) < 0.05 && Math.abs(level) === 2) level = (level > 0 ? 1 : -1);

  // Breakout / breakdown of the prior minute's range.
  const prior = done.slice(0, -3);
  const hi = Math.max(...prior.map((b) => b.h)), lo = Math.min(...prior.map((b) => b.l));
  if (hi - lo > avgRange * 3) {
    if (last.c > hi) push("breakUp", "up", { price: fmtPrice(hi) }, 30_000);
    else if (last.c < lo) push("breakDown", "down", { price: fmtPrice(lo) }, 30_000);
  }

  // Wick rejection on an outsized bar.
  const rng = last.h - last.l;
  if (rng > avgRange * 2.5 && rng > 0) {
    if (last.h - Math.max(last.o, last.c) > rng * 0.6) push("wickTop", "down", { price: fmtPrice(last.h) }, 15_000);
    else if (Math.min(last.o, last.c) - last.l > rng * 0.6) push("wickBottom", "up", { price: fmtPrice(last.l) }, 15_000);
  }

  // Volume burst over the last 3 seconds.
  const r3 = done.slice(-3);
  const v3 = sum(r3, (b) => b.buy + b.sell);
  if (avgVol > 0 && v3 > avgVol * 3 * 4) {
    const buyShare = sum(r3, (b) => b.buy) / v3;
    if (buyShare >= 0.6) push("burstBuy", "up", { usd: fmtUsd(v3), pct: Math.round(buyShare * 100) }, 12_000);
    else if (buyShare <= 0.4) push("burstSell", "down", { usd: fmtUsd(v3), pct: Math.round((1 - buyShare) * 100) }, 12_000);
    else push("burstMixed", "flat", { usd: fmtUsd(v3) }, 12_000);
  }

  // Absorption: one-sided delta for 20s while price goes nowhere.
  const r20 = done.slice(-20);
  const d20 = sum(r20, (b) => b.buy - b.sell), v20 = sum(r20, (b) => b.buy + b.sell);
  const mv20 = p - r20[0].o;
  if (v20 > avgVol * 20 * 0.8 && v20 > 0) {
    if (d20 / v20 > 0.3 && mv20 <= avgRange * 0.2) push("absorbBuy", "down", { usd: fmtSigned(d20) }, 30_000);
    else if (d20 / v20 < -0.3 && mv20 >= -avgRange * 0.2) push("absorbSell", "up", { usd: fmtSigned(d20) }, 30_000);
  }

  // Streak of same-colour seconds (with real trades).
  let up = 0, dn = 0;
  for (let i = done.length - 1; i >= 0; i--) { const b = done[i]; if (b.n > 0 && b.c > b.o && !dn) up++; else break; }
  for (let i = done.length - 1; i >= 0; i--) { const b = done[i]; if (b.n > 0 && b.c < b.o && !up) dn++; else break; }
  if (up >= 5) push("streakUp", "up", { n: up }, 20_000);
  if (dn >= 5) push("streakDown", "down", { n: dn }, 20_000);

  // Fading move: 30s trend one way, last 10s of flow the other.
  const r30 = done.slice(-30);
  const move30 = (p - r30[0].o) / (avgRange * Math.sqrt(30));
  const chg30 = ((p - r30[0].o) / r30[0].o) * 100;
  if (Math.abs(chg30) >= 0.05 && n10 >= 6) {
    if (move30 > 1.5 && imb10 < -0.25) push("fadeUp", "down", {}, 25_000);
    else if (move30 < -1.5 && imb10 > 0.25) push("fadeDown", "up", {}, 25_000);
  }

  // Bots flipped side.
  if (bot.enough) {
    if (bot.dir !== mem.botDir && bot.dir !== "neutral") push(bot.dir === "buy" ? "botBuy" : "botSell", bot.dir === "buy" ? "up" : "down", { pct: bot.strength }, 15_000);
    mem.botDir = bot.dir;
  }

  // Whale print in the last ~2s.
  if (win.length) {
    const latest = win[win.length - 1].T;
    let vol60 = 0, big: Tr | null = null;
    for (const tr of win) { vol60 += tr.usd; if (tr.T >= latest - 2000 && (!big || tr.usd > big.usd)) big = tr; }
    if (big && big.usd >= Math.max(10_000, vol60 * 0.03)) push(big.buy ? "whaleBuy" : "whaleSell", big.buy ? "up" : "down", { usd: fmtUsd(big.usd), price: fmtPrice(big.p) }, 10_000);
  }

  // Momentum regime changes.
  if (level === 2 && mem.level < 2) push("momUp", "up", { chg: `+${chg10.toFixed(3)}%` }, 20_000);
  else if (level === -2 && mem.level > -2) push("momDown", "down", { chg: `${chg10.toFixed(3)}%` }, 20_000);
  else if (level === 0 && Math.abs(mem.level) === 2) push("calm", "flat", {}, 20_000);
  mem.level = level;

  return { read: { level, score, chg10, delta10: d10 }, notes };
}

/* ── Toolbar icons ───────────────────────────────────────────────────────── */
const Ico = ({ d }: { d: string | string[] }) => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {(Array.isArray(d) ? d : [d]).map((p, i) => <path key={i} d={p} />)}
  </svg>
);
const I = {
  pause: ["M9 5v14", "M15 5v14"],
  play: "M7 4l13 8-13 8z",
  zoomIn: ["M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z", "M21 21l-4.3-4.3", "M11 8v6", "M8 11h6"],
  zoomOut: ["M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z", "M21 21l-4.3-4.3", "M8 11h6"],
  live: ["M5 12h14", "M13 6l6 6-6 6"],
  bot: ["M5 9h14v10H5z", "M12 5v4", "M9 13h.01", "M15 13h.01", "M9 16h6", "M2 13v3", "M22 13v3"],
};

export function HighFrequencyChart({ coin }: Props) {
  const { t } = useTranslation();

  const [base, setBase] = useState<string>(coin);
  const [prevCoin, setPrevCoin] = useState<string>(coin);
  if (coin !== prevCoin) { setPrevCoin(coin); setBase(coin); }
  const sym = `${base}USDT`;
  const symbols = SYMBOLS.includes(base) ? SYMBOLS : [base, ...SYMBOLS];

  const [tf, setTf] = useState<Tf>(1);
  const [paused, setPaused] = useState(false);
  const [markers, setMarkers] = useState(true);
  const [panned, setPanned] = useState(false);
  const [threshold, setThreshold] = useState<number>(() => (coin === "BTC" || coin === "ETH" ? 5e4 : 1e4));
  const [load, setLoad] = useState<"loading" | "ready" | "error">("loading");
  const [status, setStatus] = useState<Status>("connecting");
  const [price, setPrice] = useState(NaN);
  const [tape, setTape] = useState<Big[]>([]);
  const [bot, setBot] = useState<BotRead | null>(null);
  const [flow, setFlow] = useState<Flow | null>(null);
  const [liveRead, setLiveRead] = useState<LiveRead | null>(null);
  const [bot10, setBot10] = useState<{ b: number; s: number } | null>(null);
  const [feed, setFeed] = useState<Note[]>([]);
  // Right column width (wide layouts): drag the edge between chart and
  // column, double-click to reset. Remembered across visits.
  const SIDE_KEY = "hf-side-w";
  const [sideW, setSideW] = useState<number | null>(() => {
    const v = Number(localStorage.getItem(SIDE_KEY));
    return v >= 240 && v <= 900 ? v : null;
  });
  const gridRef = useRef<HTMLDivElement>(null);
  const startSideDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    const grid = gridRef.current;
    if (!grid) return;
    e.preventDefault();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const right = grid.getBoundingClientRect().right;
    const max = Math.min(900, grid.clientWidth * 0.6);
    let w = sideW ?? 0;
    const move = (ev: PointerEvent) => { w = Math.round(Math.max(240, Math.min(max, right - ev.clientX))); setSideW(w); };
    const up = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
      document.body.classList.remove("hf-resizing");
      if (w) localStorage.setItem(SIDE_KEY, String(w));
    };
    document.body.classList.add("hf-resizing");
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  };
  const resetSide = () => { setSideW(null); localStorage.removeItem(SIDE_KEY); };

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const barsRef = useRef<Bar[]>([]);
  const frozenRef = useRef<Bar[] | null>(null);
  // 1-minute history (Binance klines), only for the 1m / 5m views.
  const minHistRef = useRef<Bar[]>([]);
  const tradesRef = useRef<Tr[]>([]);
  const bigPendingRef = useRef<Big[]>([]);
  const lastPriceRef = useRef(NaN);
  const dirtyRef = useRef(true);
  const tfRef = useRef<Tf>(tf);
  tfRef.current = tf;
  const markersRef = useRef(markers);
  markersRef.current = markers;
  const viewRef = useRef<{ vis: number; endT: number | null }>({ vis: DEFAULT_VIS, endT: null });
  const hoverRef = useRef<{ x: number; y: number } | null>(null);
  const frameRef = useRef<{ A: Bar[]; start: number; end: number; cw: number; plotW: number } | null>(null);
  const labelsRef = useRef({ delta: "", cvd: "", o: "", h: "", l: "", c: "", sym: "" });
  labelsRef.current = {
    delta: t("hfChart.chart.delta"), cvd: t("hfChart.chart.cvd"),
    o: t("hfChart.chart.o"), h: t("hfChart.chart.h"), l: t("hfChart.chart.l"), c: t("hfChart.chart.c"),
    sym: t("hfChart.chart.legend", { sym: `${base}/USDT`, tf: t(`hfChart.tf.${tf}`) }),
  };

  /* ── Data: history (2 × 1000 1s klines) + live aggTrade stream ──────────── */
  useEffect(() => {
    let dead = false;
    let histDone = false;
    let counter = 0;
    const buffer: Tr[] = [];
    barsRef.current = [];
    minHistRef.current = [];
    tradesRef.current = [];
    bigPendingRef.current = [];
    frozenRef.current = null;
    lastPriceRef.current = NaN;
    viewRef.current = { vis: viewRef.current.vis, endT: null };
    hoverRef.current = null;
    dirtyRef.current = true;
    setPaused(false); setPanned(false);
    setLoad("loading"); setStatus("connecting");
    setTape([]); setBot(null); setFlow(null); setPrice(NaN);
    setLiveRead(null); setFeed([]); setBot10(null);
    const readMem: ReadMem = { last: {}, botDir: "neutral", level: 0, id: 0 };

    const applyToBars = (tr: Tr) => {
      const bars = barsRef.current;
      const sec = Math.floor(tr.T / 1000);
      let b = bars[bars.length - 1];
      if (!b || sec > b.t) {
        // Quiet seconds become flat bars, like Binance's own 1s klines.
        if (b && sec - b.t <= 300) for (let s = b.t + 1; s < sec; s++) bars.push(emptyBar(s, b.c));
        b = emptyBar(sec, tr.p);
        bars.push(b);
        if (bars.length > MAX_BARS) bars.splice(0, bars.length - MAX_BARS);
      } else if (sec < b.t) {
        let i = bars.length - 2;
        while (i >= 0 && bars[i].t > sec) i--;
        if (i < 0 || bars[i].t !== sec) return;
        b = bars[i];
      } else {
        b.c = tr.p;
      }
      if (tr.p > b.h) b.h = tr.p;
      if (tr.p < b.l) b.l = tr.p;
      if (tr.buy) b.buy += tr.usd; else b.sell += tr.usd;
      b.n++;
    };

    const finishHistory = (hist: Bar[]) => {
      if (dead || histDone) return;
      histDone = true;
      const cut = buffer.length ? Math.floor(buffer[0].T / 1000) : Infinity;
      barsRef.current = hist.filter((b) => b.t < cut).slice(-MAX_BARS);
      for (const tr of buffer) applyToBars(tr);
      buffer.length = 0;
      dirtyRef.current = true;
    };

    (async () => {
      const toBar = (r: (string | number)[]): Bar => {
        const quote = +r[7], takerBuy = +r[10];
        return { t: Math.floor(+r[0] / 1000), o: +r[1], h: +r[2], l: +r[3], c: +r[4], buy: takerBuy, sell: Math.max(0, quote - takerBuy), n: +r[8], botB: 0, botS: 0 };
      };
      try {
        let rows: (string | number)[][] = await fetchBn(`/api/v3/klines?symbol=${sym}&interval=1s&limit=1000`);
        if (dead) return;
        if (Array.isArray(rows) && rows.length) {
          try {
            const older: (string | number)[][] = await fetchBn(`/api/v3/klines?symbol=${sym}&interval=1s&limit=1000&endTime=${+rows[0][0] - 1}`);
            if (Array.isArray(older)) rows = [...older, ...rows];
          } catch { /* the newest page is enough */ }
        }
        if (dead) return;
        finishHistory((Array.isArray(rows) ? rows : []).map(toBar));
        setLoad("ready");
        // Older minutes for the 1m / 5m views (~16 hours). Failing only
        // leaves those views with the minutes rebuilt from 1s bars.
        try {
          const mins: (string | number)[][] = await fetchBn(`/api/v3/klines?symbol=${sym}&interval=1m&limit=1000`);
          if (!dead && Array.isArray(mins)) { minHistRef.current = mins.map(toBar); dirtyRef.current = true; }
        } catch { /* keep the 1s-built minutes */ }
      } catch {
        if (dead) return;
        finishHistory([]);
        setLoad("error");
      }
    })();

    const onTrade = (tr: Tr) => {
      tradesRef.current.push(tr);
      lastPriceRef.current = tr.p;
      if (histDone) applyToBars(tr); else buffer.push(tr);
      if (tr.usd >= THRESHOLDS[0]) bigPendingRef.current.push({ id: counter++, T: tr.T, p: tr.p, usd: tr.usd, buy: tr.buy });
      dirtyRef.current = true;
    };

    // Live trades (public market-data mirror — Binance's main stream refuses
    // US users). Reconnects every 3s; a silent socket is recycled.
    let ws: WebSocket | null = null;
    let retry = 0;
    let lastMsg = Date.now();
    const connect = () => {
      if (dead) return;
      try { ws = new WebSocket(`wss://data-stream.binance.vision/ws/${sym.toLowerCase()}@aggTrade`); }
      catch { retry = window.setTimeout(connect, 3000); return; }
      ws.onopen = () => { lastMsg = Date.now(); setStatus("live"); };
      ws.onmessage = (e) => {
        lastMsg = Date.now();
        let d: { e?: string; p?: string; q?: string; T?: number; m?: boolean } | null = null;
        try { d = JSON.parse(String(e.data)); } catch { return; }
        if (!d || d.e !== "aggTrade" || !d.p || !d.q) return;
        const p = +d.p, q = +d.q;
        if (!(p > 0 && q > 0)) return;
        // m = buyer is the maker → the aggressor sold.
        onTrade({ T: d.T || Date.now(), p, q, qs: d.q, ps: d.p, usd: p * q, buy: !d.m });
      };
      ws.onclose = () => {
        if (dead) return;
        setStatus("reconnecting");
        retry = window.setTimeout(connect, 3000);
      };
      ws.onerror = () => { try { ws?.close(); } catch { /* ignore */ } };
    };
    connect();
    const stale = window.setInterval(() => {
      if (ws && ws.readyState === WebSocket.OPEN && Date.now() - lastMsg > 30_000) {
        lastMsg = Date.now();
        try { ws.close(); } catch { /* ignore */ }
      }
    }, 5000);

    // React gets the tape + price 4×/s …
    const ui = window.setInterval(() => {
      if (bigPendingRef.current.length) {
        const batch = bigPendingRef.current.splice(0).reverse();
        setTape((prev) => [...batch, ...prev].slice(0, TAPE_KEEP));
      }
      if (isFinite(lastPriceRef.current)) setPrice(lastPriceRef.current);
    }, 250);

    // … and the 60s flow + bot read once a second.
    const detect = window.setInterval(() => {
      const all = tradesRef.current;
      if (!all.length) return;
      const latest = all[all.length - 1].T;
      let cut = 0;
      while (cut < all.length && all[cut].T < latest - KEEP_MS) cut++;
      if (cut) all.splice(0, cut);
      let w0 = 0;
      while (w0 < all.length && all[w0].T < latest - WIN_MS) w0++;
      const win = all.slice(w0);
      if (!win.length) return;
      let buy = 0, sell = 0;
      let largest: Tr | null = null;
      for (const tr of win) {
        if (tr.buy) buy += tr.usd; else sell += tr.usd;
        if (!largest || tr.usd > largest.usd) largest = tr;
      }
      const span = Math.max(1, (latest - win[0].T) / 1000);
      // 60s in 12 five-second buckets, oldest first, for the flow histogram.
      const hist = Array.from({ length: 12 }, () => ({ buy: 0, sell: 0 }));
      for (const tr of win) {
        const i = 11 - Math.min(11, Math.floor((latest - tr.T) / 5000));
        if (tr.buy) hist[i].buy += tr.usd; else hist[i].sell += tr.usd;
      }
      setFlow({
        chg: ((win[win.length - 1].p - win[0].p) / win[0].p) * 100,
        buy, sell, tps: win.length / span,
        largest: largest ? { id: -1, T: largest.T, p: largest.p, usd: largest.usd, buy: largest.buy } : null,
        hist,
      });
      const { read, perSec } = detectBots(win);
      setBot(read);
      // Bot flow over the last 10 seconds (cluster grid's 10s cell).
      const from10 = Math.floor(latest / 1000) - 10;
      let b10 = 0, s10 = 0;
      perSec.forEach((v, sec) => { if (sec > from10) { b10 += v.b; s10 += v.s; } });
      setBot10({ b: b10, s: s10 });
      const tick = analyzeTick(barsRef.current, win, read, readMem, Date.now());
      setLiveRead(tick.read);
      if (tick.notes.length) setFeed((prev) => [...tick.notes.reverse(), ...prev].slice(0, FEED_KEEP));
      // Write the flagged flow onto the 1s bars inside the window (markers).
      const winStart = Math.floor(win[0].T / 1000);
      const bars = barsRef.current;
      for (let i = bars.length - 1; i >= 0 && bars[i].t >= winStart; i--) {
        const v = perSec.get(bars[i].t);
        bars[i].botB = v ? v.b : 0;
        bars[i].botS = v ? v.s : 0;
      }
      dirtyRef.current = true;
    }, 1000);

    return () => {
      dead = true;
      clearTimeout(retry);
      clearInterval(stale);
      clearInterval(ui);
      clearInterval(detect);
      if (ws) { ws.onclose = null; ws.onmessage = null; try { ws.close(); } catch { /* ignore */ } }
    };
  }, [sym]);

  // Pause freezes what the chart shows; data keeps recording underneath.
  const togglePause = () => {
    if (paused) { frozenRef.current = null; setPaused(false); }
    else { frozenRef.current = barsRef.current.map((b) => ({ ...b })); setPaused(true); }
    dirtyRef.current = true;
  };
  useEffect(() => { dirtyRef.current = true; }, [tf, markers, paused, t]);
  // Redraw in the new colours when the app theme switches.
  useEffect(() => {
    const mo = new MutationObserver(() => { dirtyRef.current = true; });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => mo.disconnect();
  }, []);

  /* ── Drawing ─────────────────────────────────────────────────────────── */
  const draw = () => {
    const P = isLightTheme() ? PALETTES.light : PALETTES.dark;
    const UP = P.up, DOWN = P.down;
    const cv = canvasRef.current;
    if (!cv) return;
    const rect = cv.getBoundingClientRect();
    const W = rect.width, H = rect.height;
    if (W < 40 || H < 40) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const pw = Math.round(W * dpr), ph = Math.round(H * dpr);
    if (cv.width !== pw || cv.height !== ph) { cv.width = pw; cv.height = ph; }
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = P.bg;
    ctx.fillRect(0, 0, W, H);

    const A = barsFor(frozenRef.current ?? barsRef.current, minHistRef.current, tfRef.current);
    if (!A.length) { frameRef.current = null; return; }
    const cvd = new Float64Array(A.length);
    let acc = 0;
    for (let i = 0; i < A.length; i++) { acc += A[i].buy - A[i].sell; cvd[i] = acc; }

    const v = viewRef.current;
    const vis = Math.max(MIN_VIS, Math.min(MAX_VIS, v.vis));
    let end = A.length - 1;
    if (v.endT != null) { while (end > 0 && A[end].t > v.endT) end--; }
    const rightPad = v.endT == null ? 3 : 0;
    const start = Math.max(0, end - (vis - rightPad) + 1);
    const plotW = W - AXIS_W;
    const cw = plotW / vis;
    frameRef.current = { A, start, end, cw, plotW };
    const X = (i: number) => (i - start + 0.5) * cw;

    const innerH = H - TIME_H;
    const priceH = Math.round(innerH * 0.62);
    const deltaTop = priceH, deltaH = Math.round(innerH * 0.18);
    const cvdTop = deltaTop + deltaH, cvdH = innerH - cvdTop;

    let lo = Infinity, hi = -Infinity, dMax = 0, cMin = Infinity, cMax = -Infinity;
    for (let i = start; i <= end; i++) {
      const b = A[i];
      if (b.l < lo) lo = b.l;
      if (b.h > hi) hi = b.h;
      dMax = Math.max(dMax, Math.abs(b.buy - b.sell));
      if (cvd[i] < cMin) cMin = cvd[i];
      if (cvd[i] > cMax) cMax = cvd[i];
    }
    if (hi - lo < hi * 1e-6) { hi += hi * 5e-5 || 1; lo -= lo * 5e-5 || 1; }
    const padP = (hi - lo) * 0.1;
    hi += padP; lo -= padP;
    const pTop = 26, pBot = priceH - 10;
    const PY = (p: number) => pTop + ((hi - p) / (hi - lo)) * (pBot - pTop);

    // Delta and CVD panes sit on a faint tint so they read as their own panels.
    ctx.fillStyle = P.pane;
    ctx.fillRect(0, deltaTop, W, innerH - deltaTop);

    // Grid + price axis
    ctx.font = "600 10px -apple-system, BlinkMacSystemFont, 'Inter', sans-serif";
    ctx.textBaseline = "middle";
    const step = niceStep(hi - lo, 5);
    ctx.strokeStyle = P.grid;
    ctx.lineWidth = 1;
    ctx.fillStyle = P.axis;
    for (let p = Math.ceil(lo / step) * step; p <= hi; p += step) {
      const y = Math.round(PY(p)) + 0.5;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(plotW, y); ctx.stroke();
      ctx.fillText(fmtPrice(p), plotW + 6, y);
    }

    // Pane separators
    ctx.strokeStyle = P.sep;
    for (const y of [deltaTop, cvdTop, innerH]) {
      ctx.beginPath(); ctx.moveTo(0, y + 0.5); ctx.lineTo(W, y + 0.5); ctx.stroke();
    }
    ctx.beginPath(); ctx.moveTo(plotW + 0.5, 0); ctx.lineTo(plotW + 0.5, innerH); ctx.stroke();

    // Candles
    const bw = Math.max(1, Math.min(14, cw * 0.68));
    for (let i = start; i <= end; i++) {
      const b = A[i], x = X(i);
      const up = b.c >= b.o;
      ctx.strokeStyle = ctx.fillStyle = up ? UP : DOWN;
      const yh = PY(b.h), yl = PY(b.l);
      ctx.beginPath(); ctx.moveTo(Math.round(x) + 0.5, yh); ctx.lineTo(Math.round(x) + 0.5, Math.max(yl, yh + 1)); ctx.stroke();
      if (cw >= 2.5) {
        const yo = PY(b.o), yc = PY(b.c);
        ctx.fillRect(x - bw / 2, Math.min(yo, yc), bw, Math.max(1, Math.abs(yc - yo)));
      }
    }

    // Bot markers: cyan ▲ under the bar = bot buying, amber ▼ over it = bot selling
    if (markersRef.current) {
      const s = Math.max(3, Math.min(5, cw * 0.4));
      for (let i = start; i <= end; i++) {
        const b = A[i], botVol = b.botB + b.botS, vol = b.buy + b.sell;
        if (botVol <= 0 || botVol < vol * 0.15) continue;
        const x = X(i);
        if (b.botB >= b.botS) {
          const y = PY(b.l) + 5;
          ctx.fillStyle = P.botBuy;
          ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x - s, y + s * 1.6); ctx.lineTo(x + s, y + s * 1.6); ctx.closePath(); ctx.fill();
        } else {
          const y = PY(b.h) - 5;
          ctx.fillStyle = P.botSell;
          ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x - s, y - s * 1.6); ctx.lineTo(x + s, y - s * 1.6); ctx.closePath(); ctx.fill();
        }
      }
    }

    // Last price
    const last = A[A.length - 1];
    if (end === A.length - 1) {
      const y = Math.round(PY(last.c)) + 0.5;
      const col = last.c >= last.o ? UP : DOWN;
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = col;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(plotW, y); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = col;
      ctx.fillRect(plotW + 1, y - 9, AXIS_W - 1, 18);
      ctx.fillStyle = P.lastText;
      ctx.font = "700 10px -apple-system, BlinkMacSystemFont, 'Inter', sans-serif";
      ctx.fillText(fmtPrice(last.c), plotW + 5, y);
      ctx.font = "600 10px -apple-system, BlinkMacSystemFont, 'Inter', sans-serif";
    }

    // Delta pane
    const L = labelsRef.current;
    const dMid = deltaTop + deltaH / 2, dAmp = deltaH / 2 - 5;
    for (let i = start; i <= end; i++) {
      const b = A[i], d = b.buy - b.sell;
      if (!dMax || !d) continue;
      const h = (Math.abs(d) / dMax) * dAmp;
      ctx.fillStyle = d > 0 ? P.deltaUp : P.deltaDown;
      ctx.fillRect(X(i) - bw / 2, d > 0 ? dMid - h : dMid, bw, Math.max(1, h));
    }
    ctx.fillStyle = P.axis;
    ctx.fillText(L.delta, 8, deltaTop + 10);
    if (dMax) { ctx.fillText(fmtSigned(dMax), plotW + 6, deltaTop + 9); ctx.fillText(fmtSigned(-dMax), plotW + 6, deltaTop + deltaH - 9); }

    // CVD pane
    const cSpan = cMax - cMin || 1;
    const CY = (c: number) => cvdTop + 8 + ((cMax - c) / cSpan) * (cvdH - 16);
    ctx.beginPath();
    for (let i = start; i <= end; i++) { const x = X(i), y = CY(cvd[i]); if (i === start) ctx.moveTo(x, y); else ctx.lineTo(x, y); }
    ctx.strokeStyle = P.cvd;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.lineWidth = 1;
    ctx.fillStyle = P.axis;
    ctx.fillText(L.cvd, 8, cvdTop + 10);
    ctx.fillText(fmtSigned(cMax), plotW + 6, cvdTop + 9);
    ctx.fillText(fmtSigned(cMin), plotW + 6, cvdTop + cvdH - 9);

    // Time axis
    const tfv = tfRef.current;
    const secStep = TIME_STEPS.find((s) => s % tfv === 0 && (s / tfv) * cw >= 64) ?? 43200;
    const clock = tfv >= 60 ? fmtHm : fmtClock;
    ctx.textBaseline = "middle";
    for (let i = start; i <= end; i++) {
      if (A[i].t % secStep !== 0) continue;
      const x = X(i);
      const label = clock(A[i].t * 1000);
      const tw = ctx.measureText(label).width;
      if (x - tw / 2 < 0 || x + tw / 2 > plotW) continue;
      ctx.fillText(label, x - tw / 2, innerH + TIME_H / 2);
    }

    // Crosshair + legend
    const hv = hoverRef.current;
    let li = end;
    if (hv && hv.x >= 0 && hv.x < plotW && hv.y >= 0 && hv.y < innerH) {
      li = Math.max(start, Math.min(end, start + Math.floor(hv.x / cw)));
      const x = Math.round(X(li)) + 0.5;
      ctx.strokeStyle = P.cross;
      ctx.setLineDash([4, 4]);
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, innerH); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, Math.round(hv.y) + 0.5); ctx.lineTo(plotW, Math.round(hv.y) + 0.5); ctx.stroke();
      ctx.setLineDash([]);
      if (hv.y < priceH) {
        const p = hi - ((hv.y - pTop) / (pBot - pTop)) * (hi - lo);
        ctx.fillStyle = P.tag;
        ctx.fillRect(plotW + 1, hv.y - 9, AXIS_W - 1, 18);
        ctx.fillStyle = P.tagText;
        ctx.fillText(fmtPrice(p), plotW + 5, hv.y);
      }
      const label = clock(A[li].t * 1000);
      const tw = ctx.measureText(label).width + 10;
      const lx = Math.max(0, Math.min(plotW - tw, x - tw / 2));
      ctx.fillStyle = P.tag;
      ctx.fillRect(lx, innerH + 1, tw, TIME_H - 2);
      ctx.fillStyle = P.tagText;
      ctx.fillText(label, lx + 5, innerH + TIME_H / 2);
    }
    const lb = A[li];
    const up = lb.c >= lb.o;
    ctx.textBaseline = "middle";
    ctx.font = "700 11px -apple-system, BlinkMacSystemFont, 'Inter', sans-serif";
    let lx = 8;
    const put = (s: string, col: string) => { ctx.fillStyle = col; ctx.fillText(s, lx, 12); lx += ctx.measureText(s).width + 8; };
    put(L.sym, P.sym);
    ctx.font = "600 11px -apple-system, BlinkMacSystemFont, 'Inter', sans-serif";
    const col = up ? UP : DOWN;
    if (plotW > 420) {
      put(`${L.o} ${fmtPrice(lb.o)}`, col); put(`${L.h} ${fmtPrice(lb.h)}`, col);
      put(`${L.l} ${fmtPrice(lb.l)}`, col); put(`${L.c} ${fmtPrice(lb.c)}`, col);
    } else {
      put(`${L.c} ${fmtPrice(lb.c)}`, col);
    }
    const dd = lb.buy - lb.sell;
    put(`${L.delta} ${fmtSigned(dd)}`, dd >= 0 ? UP : DOWN);
  };
  const drawRef = useRef(draw);
  drawRef.current = draw;

  // One rAF loop, redraws only when something changed (≤ ~30 fps).
  useEffect(() => {
    let raf = 0, lastDraw = 0;
    const loop = (now: number) => {
      if (dirtyRef.current && now - lastDraw >= 33) {
        dirtyRef.current = false;
        lastDraw = now;
        drawRef.current();
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    const wrap = wrapRef.current;
    const ro = wrap ? new ResizeObserver(() => { dirtyRef.current = true; }) : null;
    if (wrap && ro) ro.observe(wrap);
    return () => { cancelAnimationFrame(raf); ro?.disconnect(); };
  }, []);

  /* ── Zoom / pan / crosshair ──────────────────────────────────────────── */
  const setVis = (vis: number) => {
    viewRef.current = { ...viewRef.current, vis: Math.round(Math.max(MIN_VIS, Math.min(MAX_VIS, vis))) };
    dirtyRef.current = true;
  };
  const setEnd = (endIdx: number) => {
    const f = frameRef.current;
    if (!f) return;
    const live = endIdx >= f.A.length - 1;
    const minEnd = Math.min(f.A.length - 1, MIN_VIS - 1);
    viewRef.current = { ...viewRef.current, endT: live ? null : f.A[Math.max(minEnd, Math.round(endIdx))].t };
    setPanned(!live);
    dirtyRef.current = true;
  };
  const goLive = () => { viewRef.current = { ...viewRef.current, endT: null }; setPanned(false); dirtyRef.current = true; };
  const setVisRef = useRef(setVis);
  setVisRef.current = setVis;
  const setEndRef = useRef(setEnd);
  setEndRef.current = setEnd;

  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv) return;
    let drag: { x: number; end: number; moved: boolean } | null = null;
    let pinch: { d: number; vis: number } | null = null;
    const local = (cx: number, cy: number) => { const r = cv.getBoundingClientRect(); return { x: cx - r.left, y: cy - r.top }; };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      setVisRef.current(viewRef.current.vis * (e.deltaY > 0 ? 1.12 : 0.89));
    };
    const onDown = (e: MouseEvent) => { drag = { x: e.clientX, end: frameRef.current?.end ?? 0, moved: false }; };
    const onMove = (e: MouseEvent) => {
      if (drag && (e.buttons & 1)) {
        const dx = e.clientX - drag.x;
        if (Math.abs(dx) > 3) drag.moved = true;
        if (drag.moved && frameRef.current) { cv.style.cursor = "grabbing"; setEndRef.current(drag.end - dx / frameRef.current.cw); }
        return;
      }
      if (e.target === cv) { hoverRef.current = local(e.clientX, e.clientY); dirtyRef.current = true; }
    };
    const onUp = () => { drag = null; cv.style.cursor = ""; };
    const onLeave = () => { hoverRef.current = null; dirtyRef.current = true; };
    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        pinch = { d: Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY), vis: viewRef.current.vis };
        drag = null;
      } else if (e.touches.length === 1) drag = { x: e.touches[0].clientX, end: frameRef.current?.end ?? 0, moved: false };
    };
    const onTouchMove = (e: TouchEvent) => {
      if (pinch && e.touches.length === 2) {
        e.preventDefault();
        const d = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
        setVisRef.current(pinch.vis * (pinch.d / Math.max(1, d)));
      } else if (drag && e.touches.length === 1 && frameRef.current) {
        const dx = e.touches[0].clientX - drag.x;
        if (Math.abs(dx) > 6) { drag.moved = true; e.preventDefault(); }
        if (drag.moved) setEndRef.current(drag.end - dx / frameRef.current.cw);
      }
    };
    const onTouchEnd = (e: TouchEvent) => {
      const tch = e.changedTouches[0];
      if (drag && !drag.moved && tch) {
        // Tap = crosshair on that bar; tap again in the same spot clears it.
        const p = local(tch.clientX, tch.clientY);
        const h = hoverRef.current;
        hoverRef.current = h && Math.abs(h.x - p.x) < 8 && Math.abs(h.y - p.y) < 8 ? null : p;
        dirtyRef.current = true;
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
  }, []);

  /* ── View ────────────────────────────────────────────────────────────── */
  const tool = (on: boolean, label: string, icon: string | string[], onClick: () => void) => (
    <button type="button" className={`hf-tool${on ? " on" : ""}`} aria-pressed={on} title={label} aria-label={label} onClick={onClick}>
      <Ico d={icon} />
    </button>
  );
  const finding = (f: Finding) => {
    if (f.kind === "iceberg") {
      return t(f.side === "buy" ? "hfChart.find.icebergBuy" : "hfChart.find.icebergSell", { count: f.count, price: fmtPrice(f.price), usd: fmtUsd(f.usd) });
    }
    const args = { count: f.count, size: fmtQty(f.size), base, usd: fmtUsd(f.usd), every: f.every.toFixed(1) };
    if (f.kind === "timed") return t(f.side === "buy" ? "hfChart.find.timedBuy" : "hfChart.find.timedSell", args);
    return t(f.side === "buy" ? "hfChart.find.sizeBuy" : "hfChart.find.sizeSell", args);
  };
  const dirKey = bot?.dir ?? "neutral";
  const dirCls = dirKey === "buy" ? "hf-up" : dirKey === "sell" ? "hf-down" : "";
  const flowTotal = flow ? flow.buy + flow.sell : 0;
  const buyPct = flowTotal > 0 ? (flow!.buy / flowTotal) * 100 : 50;
  const shownTape = tape.filter((b) => b.usd >= threshold).slice(0, TAPE_SHOW);
  const tapeMax = Math.max(1, ...shownTape.map((b) => b.usd));
  const loadingOverlay = load === "loading" && barsRef.current.length === 0;
  const errorOverlay = load === "error" && barsRef.current.length === 0 && status !== "live";

  return (
    <div className="hf">
      {/* One piece (same frame as Liquidation Pools): header, chart, side
          panels and how-to all live in a single full-width shell. */}
      <div className="hf-shell">
      {/* ── Header ───────────────────────────────────────────────────────── */}
      <header className="hf-head">
        <div className="hf-id">
          <h2 className="hf-title">{t("hfChart.title")}</h2>
          <span className="hf-pair">{t("hfChart.pair", { coin: base })}</span>
          <span className={`hf-live${status === "live" ? " hf-live--live" : ""}`}>{t(`hfChart.status.${status}`)}</span>
        </div>
        <div className="hf-ticker" aria-live="off">
          <div className="hf-tk"><span>{t("hfChart.tk.price")}</span><b>{isFinite(price) ? `$${fmtPrice(price)}` : "—"}</b></div>
          <div className="hf-tk"><span>{t("hfChart.tk.chg60")}</span>
            <b className={flow ? (flow.chg >= 0 ? "hf-up" : "hf-down") : ""}>{flow ? `${flow.chg >= 0 ? "+" : ""}${flow.chg.toFixed(3)}%` : "—"}</b>
          </div>
          <div className="hf-tk"><span>{t("hfChart.tk.delta60")}</span>
            <b className={flow ? (flow.buy >= flow.sell ? "hf-up" : "hf-down") : ""}>{flow ? fmtSigned(flow.buy - flow.sell) : "—"}</b>
          </div>
          <div className="hf-tk"><span>{t("hfChart.tk.tps")}</span><b>{flow ? flow.tps.toFixed(1) : "—"}</b></div>
          <div className="hf-tk"><span>{t("hfChart.tk.bot")}</span>
            <b className={dirCls}>{bot ? `${t(`hfChart.dir.${dirKey}`)} · ${bot.strength}%` : "—"}</b>
          </div>
        </div>
      </header>

      <div
        className="hf-grid"
        ref={gridRef}
        style={sideW ? ({ "--hf-side-w": `${sideW}px` } as CSSProperties) : undefined}
      >
        <div
          className="hf-resize"
          role="separator"
          aria-orientation="vertical"
          aria-label={t("hfChart.resizeSide")}
          title={t("hfChart.resizeSide")}
          onPointerDown={startSideDrag}
          onDoubleClick={resetSide}
        />
        {/* ── Chart ───────────────────────────────────────────────────────── */}
        <section className="hf-chart-card">
          <div className="hf-toolbar">
            <select className="hf-select" value={base} onChange={(e) => setBase(e.target.value)} aria-label={t("hfChart.symbol")}>
              {symbols.map((s) => <option key={s} value={s}>{s}/USDT</option>)}
            </select>
            <div className="hf-tabs" role="group" aria-label={t("hfChart.timeframe")}>
              {TFS.map((x) => (
                <button key={x} type="button" className={x === tf ? "on" : ""} aria-pressed={x === tf} onClick={() => setTf(x)}>
                  {t(`hfChart.tf.${x}`)}
                </button>
              ))}
            </div>
            <span className="hf-sep" />
            {tool(paused, paused ? t("hfChart.tools.resume") : t("hfChart.tools.pause"), paused ? I.play : I.pause, togglePause)}
            {tool(false, t("hfChart.tools.zoomIn"), I.zoomIn, () => setVis(viewRef.current.vis * 0.75))}
            {tool(false, t("hfChart.tools.zoomOut"), I.zoomOut, () => setVis(viewRef.current.vis * 1.33))}
            {tool(markers, t("hfChart.tools.markers"), I.bot, () => setMarkers((m) => !m))}
            {panned && (
              <button type="button" className="hf-tool hf-tool--text" onClick={goLive}>
                <Ico d={I.live} /> {t("hfChart.tools.live")}
              </button>
            )}
          </div>

          <div className="hf-canvas-wrap" ref={wrapRef}>
            <canvas ref={canvasRef} className="hf-canvas" />
            {paused && <div className="hf-badge">{t("hfChart.pausedBadge")}</div>}
            {loadingOverlay && <div className="hf-overlay">{t("hfChart.loading")}</div>}
            {errorOverlay && <div className="hf-overlay hf-overlay--err">{t("hfChart.error")}</div>}
          </div>

          <div className="hf-foot">
            <span className="hf-key"><i className="hf-key-tri hf-key-tri--buy" />{t("hfChart.legend.botBuy")}</span>
            <span className="hf-key"><i className="hf-key-tri hf-key-tri--sell" />{t("hfChart.legend.botSell")}</span>
            <span className="hf-key"><i className="hf-key-bar" />{t("hfChart.legend.delta")}</span>
            <span className="hf-key"><i className="hf-key-line" />{t("hfChart.legend.cvd")}</span>
            <span className="hf-key hf-key--hint">{t("hfChart.legend.hint")}</span>
          </div>
        </section>

        {/* ── Live read: momentum verdict + running notes, beside the chart ── */}
        <section className="hf-read" aria-live="polite">
          <div className="hf-card-head">
            <h3 className="hf-h"><i className="hf-live-dot" aria-hidden="true" />{t("hfChart.read.title")}</h3>
            <span className="hf-chip">{t("hfChart.read.chip")}</span>
          </div>
          {/* Instrument cluster: 10s gauge, 1h spot / perps / OI, and the
              momentum · flow · leverage · bots grid across 10s … 4h. */}
          <HfCluster
            coin={base}
            read={liveRead}
            flow={flow}
            bot={bot}
            bot10={bot10}
            fmtSigned={fmtSigned}
            fmtUsd={fmtUsd}
            levelLabel={liveRead ? t(`hfChart.read.level.${LEVEL_KEY[liveRead.level]}`) : ""}
          />
          <ul className="hf-feed">
            {feed.length === 0 && <li className="hf-empty">{t("hfChart.read.empty")}</li>}
            {feed.map((n) => (
              <li key={n.id} className={`hf-note hf-note--${n.tone}`}>
                <span className="hf-note-time">{fmtClock(n.T)}</span>
                <span>{t(`hfChart.read.ev.${n.key}`, n.args)}</span>
              </li>
            ))}
          </ul>
        </section>

        {/* ── Side cards ──────────────────────────────────────────────────── */}
        <aside className="hf-side">
          {/* What is driving the move: spot vs perps flow, OI, premium. */}
          <FlowDriverCard coin={base} livePrice={price} />
          <section className="hf-card">
            <div className="hf-card-head">
              <h3 className="hf-h">{t("hfChart.bot.title")}</h3>
              <span className="hf-chip">{t("hfChart.bot.window")}</span>
            </div>
            {!bot || !bot.enough ? (
              <p className="hf-sub">{t("hfChart.bot.collecting")}</p>
            ) : (
              <>
                <div className={`hf-verdict hf-verdict--${dirKey}`}>
                  <b>{t(`hfChart.dir.${dirKey}`)}</b>
                  <span>{t("hfChart.bot.strength", { pct: bot.strength })}</span>
                </div>
                <div className="hf-meter" aria-hidden="true">
                  <i className="hf-meter-buy" style={{ width: `${bot.botBuy + bot.botSell > 0 ? (bot.botBuy / (bot.botBuy + bot.botSell)) * 100 : 50}%` }} />
                </div>
                <div className="hf-meter-lbl">
                  <span className="hf-up">{t("hfChart.bot.botBuys", { usd: fmtUsd(bot.botBuy) })}</span>
                  <span className="hf-down">{t("hfChart.bot.botSells", { usd: fmtUsd(bot.botSell) })}</span>
                </div>
                <p className="hf-sub">
                  {bot.findings.length === 0
                    ? t("hfChart.bot.none")
                    : t(`hfChart.bot.summary.${dirKey}`, { share: (bot.share * 100).toFixed(1) })}
                </p>
                {bot.findings.length > 0 && (
                  <ul className="hf-finds">
                    {bot.findings.map((f, i) => (
                      <li key={i} className={f.side === "buy" ? "hf-find--buy" : "hf-find--sell"}>
                        <span className="hf-find-tag">{t(`hfChart.kind.${f.kind}`)}</span>
                        <span>{finding(f)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </section>

          <section className="hf-card">
            <div className="hf-card-head">
              <h3 className="hf-h">{t("hfChart.flow.title")}</h3>
              <span className="hf-chip">{t("hfChart.bot.window")}</span>
            </div>
            {flow ? (
              <>
                {(() => {
                  const peak = Math.max(1, ...flow.hist.map((h) => h.buy + h.sell));
                  return (
                    <div className="hf-hist" aria-hidden="true">
                      {flow.hist.map((h, i) => {
                        const v = h.buy + h.sell;
                        return (
                          <span
                            key={i}
                            className={v === 0 ? "hf-hist-empty" : h.buy >= h.sell ? "hf-hist-buy" : "hf-hist-sell"}
                            style={{ height: `${v === 0 ? 4 : Math.max(8, (v / peak) * 100)}%` }}
                          />
                        );
                      })}
                    </div>
                  );
                })()}
                <div className="hf-hist-axis" aria-hidden="true"><span>−60s</span><span>{t("hfChart.flow.now")}</span></div>
                <div className="hf-meter hf-meter--flow" aria-hidden="true"><i className="hf-meter-buy" style={{ width: `${buyPct}%` }} /></div>
                <div className="hf-meter-lbl">
                  <span className="hf-up">{t("hfChart.flow.buy", { usd: fmtUsd(flow.buy), pct: buyPct.toFixed(0) })}</span>
                  <span className="hf-down">{t("hfChart.flow.sell", { usd: fmtUsd(flow.sell), pct: (100 - buyPct).toFixed(0) })}</span>
                </div>
                <dl className="hf-facts">
                  <div><dt>{t("hfChart.flow.tps")}</dt><dd>{flow.tps.toFixed(1)}</dd></div>
                  <div><dt>{t("hfChart.flow.largest")}</dt>
                    <dd className={flow.largest ? (flow.largest.buy ? "hf-up" : "hf-down") : ""}>{flow.largest ? fmtUsd(flow.largest.usd) : "—"}</dd>
                  </div>
                </dl>
              </>
            ) : <p className="hf-sub">{t("hfChart.bot.collecting")}</p>}
          </section>

          <section className="hf-card">
            <div className="hf-card-head">
              <h3 className="hf-h">{t("hfChart.tape.title")}</h3>
              <label className="hf-thr">
                <span>{t("hfChart.tape.min")}</span>
                <select value={threshold} onChange={(e) => setThreshold(+e.target.value)} aria-label={t("hfChart.tape.threshold")}>
                  {THRESHOLDS.map((x) => <option key={x} value={x}>{fmtUsd(x)}</option>)}
                </select>
              </label>
            </div>
            <div className="hf-tape-head">
              <span>{t("hfChart.tape.time")}</span><span>{t("hfChart.tape.price")}</span><span>{t("hfChart.tape.size")}</span>
            </div>
            <ul className="hf-tape">
              {shownTape.length === 0 && <li className="hf-empty">{t("hfChart.tape.empty", { usd: fmtUsd(threshold) })}</li>}
              {shownTape.map((b) => (
                <li key={b.id} className={b.buy ? "hf-row--buy" : "hf-row--sell"}>
                  <span className="hf-tape-depth" aria-hidden="true" style={{ width: `${(b.usd / tapeMax) * 100}%` }} />
                  <span className="hf-tape-time">{fmtClock(b.T)}</span>
                  <span>${fmtPrice(b.p)}</span>
                  <b className={b.buy ? "hf-up" : "hf-down"}>{b.buy ? "▲" : "▼"} {fmtUsd(b.usd)}</b>
                </li>
              ))}
            </ul>
          </section>
        </aside>
      </div>

      {/* ── How to read ───────────────────────────────────────────────────── */}
      <div className="hf-how">
        {[1, 2, 3].map((n) => (
          <div key={n} className="hf-how-card">
            <span className="hf-how-n">{n}</span>
            <b>{t(`hfChart.how.t${n}`)}</b>
            <p>{t(`hfChart.how.p${n}`)}</p>
          </div>
        ))}
      </div>
      <p className="hf-disclaimer">{t("hfChart.disclaimer")}</p>
      </div>
    </div>
  );
}
