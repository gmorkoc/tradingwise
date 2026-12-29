import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { CoinRow, fmtBig, fmtPrice, Sparkline } from "./GlobalMarkets";
import { getTrending, requestSparklines, useSparklines, withSparklines } from "../services/marketData";
import { DEFAULT_IDS } from "./Watchlist";
import { technicalsLean } from "./CoinPageTabs";
import { useAuth } from "../contexts/AuthContext";
import { useProVisionGate, openProVisionPaywall } from "../hooks/useProVisionGate";
import { COINS } from "../services/coinglass";
import { BottomSheet } from "./BottomSheet";
import { hapticTap } from "../utils/haptics";
import { isRealTap } from "../utils/tapGuard";
import "../styles/MarketSignalTable.css";

// Markets (home) coin table with a per-coin signal column. The signal is
// the same technicals read the coin page uses (oscillators + moving
// averages), run on each coin's 7-day hourly prices (Binance klines, loaded
// for the rows on screen — services/marketData.ts requestSparklines).
//
// Desktop: toolbar (tabs left; Market Cap / Volume quick filters, Filters
// and Columns right), sortable headers, column picker. Phones: tabs plus a
// compact Coin · Price/24h · Signal list.

const WATCH_KEY = "watchlistCoins_v1";
const COLS_KEY = "mstCols_v1";
const PAGE = 25;

type Tab = "all" | "watchlist" | "gainers" | "losers" | "trending";
const TABS: { key: Tab; label: string }[] = [
  { key: "all", label: "All" },
  { key: "watchlist", label: "Watchlist" },
  { key: "gainers", label: "Gainers" },
  { key: "losers", label: "Losers" },
  { key: "trending", label: "Trending" },
];

export type Sig = { score: number; word: "Long" | "Short" | "Neutral"; tone: "bull" | "bear" | "neutral" };

// Stablecoins have no direction — no signal for them.
const STABLES = new Set(["usdt", "usdc", "dai", "fdusd", "tusd", "usde", "pyusd", "usds", "busd", "usdd", "frax", "usd1", "rlusd", "usdp", "gusd", "lusd", "susd", "eurc", "usdy", "usd0", "susde", "bsc-usd", "usdt0", "usdf"]);
const sigCache = new Map<string, { key: number; sig: Sig | null }>();
export function signalOf(c: CoinRow): Sig | null {
  const px = c.sparkline_in_7d?.price;
  if (!px || px.length < 30) return null;
  if (STABLES.has(c.symbol.toLowerCase())) return null;
  // Pegged assets that slip past the list: under 1% range over 7 days.
  const lo = Math.min(...px), hi = Math.max(...px);
  if (lo > 0 && (hi - lo) / lo < 0.01) return null;
  const key = px.length * 1e6 + px[px.length - 1];
  const hit = sigCache.get(c.id);
  if (hit && hit.key === key) return hit.sig;
  const candles = px.map((p, i) => ({ time: i * 3600, open: px[i - 1] ?? p, high: Math.max(p, px[i - 1] ?? p), low: Math.min(p, px[i - 1] ?? p), close: p }));
  const lean = technicalsLean(candles);
  const sig: Sig | null = lean
    ? {
        score: Math.round(((lean.score + 1) / 2) * 100),
        tone: lean.tone,
        word: lean.tone === "bull" ? "Long" : lean.tone === "bear" ? "Short" : "Neutral",
      }
    : null;
  sigCache.set(c.id, { key, sig });
  return sig;
}

function readWatchlist(): string[] {
  try {
    const saved = JSON.parse(localStorage.getItem(WATCH_KEY) ?? "null");
    return Array.isArray(saved) && saved.length > 0 ? saved : DEFAULT_IDS;
  } catch { return DEFAULT_IDS; }
}

// ── Columns (desktop) ─────────────────────────────────────────────────────
type ColKey = "h1" | "h24" | "d7" | "cap" | "vol" | "supply" | "sig" | "chart";
const COLS: { key: ColKey; label: string; w: string; info?: string }[] = [
  { key: "h1", label: "1h %", w: "72px" },
  { key: "h24", label: "24h %", w: "76px" },
  { key: "d7", label: "7d %", w: "76px" },
  { key: "cap", label: "Market Cap", w: "112px", info: "Price × circulating supply." },
  { key: "vol", label: "Volume(24h)", w: "112px", info: "Total traded value across exchanges in the last 24 hours." },
  { key: "supply", label: "Circulating Supply", w: "150px", info: "Coins in public hands right now." },
  { key: "sig", label: "Signal", w: "148px", info: "Technicals read (moving averages + oscillators) on 7 days of hourly prices. 0 = strong sell, 100 = strong buy." },
  { key: "chart", label: "Last 7 Days", w: "116px" },
];
const ALL_COLS = COLS.map((c) => c.key);
function readCols(): ColKey[] {
  try {
    const v = JSON.parse(localStorage.getItem(COLS_KEY) ?? "null");
    if (Array.isArray(v)) return ALL_COLS.filter((k) => v.includes(k));
  } catch { /* ignore */ }
  return ALL_COLS;
}

type SortKey = "rank" | "name" | "price" | ColKey;
const sortVal = (c: CoinRow, k: SortKey): number | string | null => {
  switch (k) {
    // Rank = market cap order. The backup data sources (used when CoinGecko
    // is out of quota) can lack a rank (0) or rank differently.
    case "rank": return c.market_cap ? -c.market_cap : null;
    case "name": return c.name.toLowerCase();
    case "price": return c.current_price;
    case "h1": return c.price_change_percentage_1h_in_currency ?? null;
    case "h24": return c.price_change_percentage_24h ?? null;
    case "d7": return c.price_change_percentage_7d_in_currency ?? null;
    case "cap": return c.market_cap;
    case "vol": return c.total_volume;
    case "supply": return c.circulating_supply ?? null;
    case "sig": return signalOf(c)?.score ?? null;
    case "chart": return c.price_change_percentage_7d_in_currency ?? null;
  }
};

// ── Quick filters ─────────────────────────────────────────────────────────
type Range = { label: string; min: number; max: number };
const CAP_RANGES: Range[] = [
  { label: "Any", min: 0, max: Infinity },
  { label: "$10B+", min: 1e10, max: Infinity },
  { label: "$1B – $10B", min: 1e9, max: 1e10 },
  { label: "$100M – $1B", min: 1e8, max: 1e9 },
  { label: "Under $100M", min: 0, max: 1e8 },
];
const VOL_RANGES: Range[] = [
  { label: "Any", min: 0, max: Infinity },
  { label: "$1B+", min: 1e9, max: Infinity },
  { label: "$100M – $1B", min: 1e8, max: 1e9 },
  { label: "$10M – $100M", min: 1e7, max: 1e8 },
  { label: "Under $10M", min: 0, max: 1e7 },
];
type SigFilter = "any" | "long" | "short" | "neutral";
type ChgFilter = "any" | "up" | "down";

const fmtSupply = (n: number | null | undefined, sym: string) => {
  if (n == null || !isFinite(n)) return "—";
  const s = n >= 1e12 ? `${(n / 1e12).toFixed(2)}T` : n >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : n.toFixed(0);
  return `${s} ${sym}`;
};
const pctCell = (v: number | null | undefined) => {
  if (v == null || !isFinite(v)) return <span className="mst-muted">—</span>;
  return <span className={v >= 0 ? "mst-up" : "mst-dn"}>{v >= 0 ? "▲" : "▼"} {Math.abs(v).toFixed(2)}%</span>;
};

const FunnelIcon = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M22 3H2l8 9.46V19l4 2v-8.54z" /></svg>
);
const InfoIcon = () => (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="10" /><path d="M12 16v-4M12 8h.01" /></svg>
);
const SortIcon = ({ dir }: { dir: "asc" | "desc" | null }) => (
  <svg className={`mst-sort-ic${dir ? ` mst-sort-ic--${dir}` : ""}`} width="8" height="12" viewBox="0 0 8 12" aria-hidden="true">
    <path d="M4 1 7 5H1z" className="up" />
    <path d="M4 11 1 7h6z" className="down" />
  </svg>
);

// Small anchored popover: a toolbar button + its panel, closes on outside tap.
function Pop({ label, icon, active, children, align = "right", wide }: { label: ReactNode; icon?: ReactNode; active?: boolean; children: (close: () => void) => ReactNode; align?: "left" | "right"; wide?: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("mousedown", onDown); window.removeEventListener("keydown", onKey); };
  }, [open]);
  return (
    <div className="mst-pop" ref={ref}>
      <button
        type="button"
        className={`mst-tool${active ? " mst-tool--on" : ""}${open ? " mst-tool--open" : ""}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((o) => !o)}
      >
        {icon}
        {label}
      </button>
      {open && (
        <div className={`mst-pop-panel mst-pop-panel--${align}${wide ? " mst-pop-panel--wide" : ""}`} role="dialog">
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

interface Props {
  coins: CoinRow[];
  onSelectCoin?: (symbol: string) => void;
  onOpenAuth?: () => void;
  /** Actions column "Trade": this coin's paper-trading ticket. */
  onTradeCoin?: (symbol: string) => void;
  /** Actions column "Analyze": open this coin on the Candle Insights page. */
  onAnalyzeCoin?: (symbol: string) => void;
  /** Actions column "Pools": this coin on the Liquidation Pools page. */
  onPoolsCoin?: (symbol: string) => void;
}

// Logged out: signals on the first few rows only, the rest invite sign-up.
const FREE_ROWS = 3;
// Signed in without a ProVision plan: a "ProVision ›" link on the top rows
// whose coin the chart supports (where ProVision actually runs).
const PV_ROWS = 10;
const PV_COINS = new Set(COINS.map((c) => c.symbol.toUpperCase()));
// Status words the Analyze button steps through, each fading in (keys
// under marketSignals.analyzeSteps), ANALYZE_STEP_MS apiece.
const ANALYZE_STEPS = ["reading", "analyzing"] as const;
const ANALYZE_STEP_MS = 600;

export function MarketSignalTable({ coins: coinsProp, onSelectCoin, onOpenAuth, onTradeCoin, onAnalyzeCoin, onPoolsCoin }: Props) {
  const { t } = useTranslation();
  // 7-day hourly prices (sparkline + signal) arrive separately, per coin
  // shown — see the requestSparklines effect below.
  const sparkVersion = useSparklines();
  const coins = useMemo(() => withSparklines(coinsProp), [coinsProp, sparkVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  // Translated labels — keys/values in the constants above stay English.
  const colLabel = (k: ColKey, fallback: string) => t(`marketSignals.cols.${k}`, fallback);
  const colInfo = (k: ColKey, fallback?: string) => (fallback ? t(`marketSignals.info.${k}`, fallback) : undefined);
  const rangeLabel = (r: Range) =>
    r.label === "Any" ? t("marketSignals.any")
      : r.label.startsWith("Under ") ? t("marketSignals.under", { value: r.label.slice(6) })
      : r.label;
  const sigWord = (s: Sig) => t(`marketSignals.words.${s.tone}`, s.word);
  const { user } = useAuth();
  // "Analyze": the button animates first (spinning ✦ + shimmer) and shows
  // what's happening — "Reading…" then "Analyzing…", each fading in — while
  // the Candle Insights code loads, then the analysis opens (≈1.2s; longer
  // only if the chunk is still downloading).
  // "⋯" beside Analyze: a small menu (Trade · Liquidation Pools) for one coin,
  // fixed-positioned under the button (portal, so the table's sideways
  // scroller can't clip it). Closes on outside tap, scroll or Escape.
  const [moreMenu, setMoreMenu] = useState<{ sym: string; top: number; left: number } | null>(null);
  // Desktop: the menu opens on hover and closes shortly after the pointer
  // leaves both the pill and the menu (the delay lets it cross the gap).
  const hoverTimer = useRef<number | undefined>(undefined);
  const canHover = typeof window !== "undefined" && window.matchMedia("(hover: hover) and (pointer: fine)").matches;
  const openMenuAt = (sym: string, el: HTMLElement) => {
    window.clearTimeout(hoverTimer.current);
    const r = el.getBoundingClientRect();
    // ~160px tall: open upward when there's no room below.
    const MENU_H = 160;
    const top = r.bottom + 6 + MENU_H > window.innerHeight ? r.top - 6 - MENU_H : r.bottom + 6;
    // Keep the 240px menu on screen horizontally (it's centred via translate).
    const left = Math.min(Math.max(r.left + r.width / 2, 128), window.innerWidth - 128);
    setMoreMenu({ sym, top, left });
  };
  const keepMenu = () => window.clearTimeout(hoverTimer.current);
  const leaveMenu = () => {
    window.clearTimeout(hoverTimer.current);
    hoverTimer.current = window.setTimeout(() => setMoreMenu(null), 180);
  };
  useEffect(() => () => window.clearTimeout(hoverTimer.current), []);
  useEffect(() => {
    if (!moreMenu) return;
    const close = () => setMoreMenu(null);
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    const onDown = (e: PointerEvent) => { if (!(e.target as Element)?.closest?.(".mst-dots-menu, .mst-dots")) close(); };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [moreMenu]);
  const [analyzing, setAnalyzing] = useState<string | null>(null);
  const [analyzeStep, setAnalyzeStep] = useState(0);
  const analyze = (sym: string) => {
    if (analyzing) return;
    setAnalyzing(sym);
    setAnalyzeStep(0);
    const tick = window.setInterval(() => setAnalyzeStep((s) => Math.min(s + 1, ANALYZE_STEPS.length - 1)), ANALYZE_STEP_MS);
    const minWait = new Promise((r) => setTimeout(r, ANALYZE_STEP_MS * ANALYZE_STEPS.length));
    const chunk = import("./CandleWatcher").catch(() => undefined);
    Promise.all([minWait, chunk]).then(() => {
      window.clearInterval(tick);
      setAnalyzing(null);
      onAnalyzeCoin?.(sym);
    });
  };
  const pv = useProVisionGate();
  const pvUpsell = !!user && pv.access.mode !== "unlimited";
  const openPv = (sym: string) => {
    onSelectCoin?.(sym);
    const reason = pv.access.lockReason(sym);
    if (reason) openProVisionPaywall({ reason, coin: sym });
    else pv.setOn(true);
  };

  // Opens on All, by market cap: the last tab is no longer restored (a
  // remembered Trending tab looked like a table out of market-cap order).
  // "mstTab" is now only a one-time hand-off — the top bar's Watchlist icon
  // (App.tsx) sets it to open Markets on Watchlist — cleared once read.
  const [tab, setTab] = useState<Tab>(() => {
    try {
      const v = localStorage.getItem("mstTab");
      localStorage.removeItem("mstTab");
      return (v === "watchlist" ? "watchlist" : "all") as Tab;
    } catch { return "all"; }
  });
  // Signed out on a saved Watchlist tab → back to All (watchlist needs an account).
  useEffect(() => { if (!user && tab === "watchlist") setTab("all"); }, [user, tab]);
  const [shown, setShown] = useState(PAGE);
  const [watched, setWatched] = useState<string[]>(readWatchlist);
  const [trendingIds, setTrendingIds] = useState<string[] | null>(null);
  const [cols, setCols] = useState<ColKey[]>(readCols);
  const [sort, setSort] = useState<{ key: SortKey; dir: "asc" | "desc" }>({ key: "rank", dir: "asc" });
  const [capIdx, setCapIdx] = useState(0);
  const [volIdx, setVolIdx] = useState(0);
  const [sigF, setSigF] = useState<SigFilter>("any");
  const [chgF, setChgF] = useState<ChgFilter>("any");
  const [hideStables, setHideStables] = useState(false);
  // Search box: filters the current tab by coin name or ticker.
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  // Phones: Filters / Columns open as bottom sheets.
  const [sheet, setSheet] = useState<null | "filters" | "columns">(null);
  const setSheetOpen = (open: boolean) => setSheet(open ? "filters" : null);

  useEffect(() => {
    setShown(PAGE);
    // A new tab starts in its own order (All: by market cap, biggest first).
    setSort({ key: "rank", dir: "asc" });
  }, [tab]);
  // Top bar's Watchlist icon (while already on Markets) switches the tab.
  useEffect(() => {
    const on = (e: Event) => {
      const t = (e as CustomEvent<{ tab?: Tab }>).detail?.tab;
      if (t && TABS.some((x) => x.key === t)) setTab(t);
    };
    window.addEventListener("markets-tab", on);
    return () => window.removeEventListener("markets-tab", on);
  }, []);
  useEffect(() => { setShown(PAGE); }, [capIdx, volIdx, sigF, chgF, hideStables, sort.key, sort.dir, query]);
  useEffect(() => {
    try { localStorage.setItem(COLS_KEY, JSON.stringify(cols)); } catch { /* ignore */ }
  }, [cols]);
  useEffect(() => {
    const sync = () => setWatched(readWatchlist());
    window.addEventListener("watchlist-add", sync);
    window.addEventListener("storage", sync);
    return () => { window.removeEventListener("watchlist-add", sync); window.removeEventListener("storage", sync); };
  }, []);
  useEffect(() => {
    if (tab !== "trending" || trendingIds) return;
    getTrending()
      .then((r) => setTrendingIds(r.map((c) => c.id)))
      .catch(() => setTrendingIds([]));
  }, [tab, trendingIds]);

  // Signal filter/sort would reveal locked rows' reads when logged out.
  const sigOpen = !!user;

  const list = useMemo(() => {
    let out: CoinRow[];
    if (tab === "all") out = coins;
    else if (tab === "watchlist") out = coins.filter((c) => watched.includes(c.id));
    else if (tab === "trending") {
      out = trendingIds ? trendingIds.map((id) => coins.find((c) => c.id === id)).filter((c): c is CoinRow => !!c) : [];
    } else {
      const withChg = coins.filter((c) => c.price_change_percentage_24h != null);
      out = tab === "gainers"
        ? withChg.filter((c) => c.price_change_percentage_24h! > 0).sort((a, b) => b.price_change_percentage_24h! - a.price_change_percentage_24h!)
        : withChg.filter((c) => c.price_change_percentage_24h! < 0).sort((a, b) => a.price_change_percentage_24h! - b.price_change_percentage_24h!);
    }
    const cap = CAP_RANGES[capIdx], vol = VOL_RANGES[volIdx];
    const q = query.trim().toLowerCase();
    out = out.filter((c) => {
      if (q && !c.symbol.toLowerCase().includes(q) && !c.name.toLowerCase().includes(q)) return false;
      if (c.market_cap < cap.min || c.market_cap >= cap.max) return false;
      if (c.total_volume < vol.min || c.total_volume >= vol.max) return false;
      const chg = c.price_change_percentage_24h ?? 0;
      if (chgF === "up" && chg <= 0) return false;
      if (chgF === "down" && chg >= 0) return false;
      if (hideStables && STABLES.has(c.symbol.toLowerCase())) return false;
      if (sigOpen && sigF !== "any") {
        const s = signalOf(c);
        if (!s) return false;
        if (sigF === "long" && s.tone !== "bull") return false;
        if (sigF === "short" && s.tone !== "bear") return false;
        if (sigF === "neutral" && s.tone !== "neutral") return false;
      }
      return true;
    });
    // Gainers/Losers/Trending keep their own order until a header is tapped.
    const tabOrder = tab === "gainers" || tab === "losers" || tab === "trending";
    if (tabOrder && sort.key === "rank" && sort.dir === "asc") return out;
    const mul = sort.dir === "asc" ? 1 : -1;
    const sorted = [...out].sort((a, b) => {
      const va = sortVal(a, sort.key), vb = sortVal(b, sort.key);
      if (va == null && vb == null) return 0;
      if (va == null) return 1;
      if (vb == null) return -1;
      return (va < vb ? -1 : va > vb ? 1 : 0) * mul;
    });
    // "All": starred (watchlist) coins pinned to the top, each group keeping
    // the chosen sort. Ranked tabs (gainers/losers/trending) aren't pinned.
    if (tab === "all" && user && watched.length) {
      const star = new Set(watched);
      return [...sorted.filter((c) => star.has(c.id)), ...sorted.filter((c) => !star.has(c.id))];
    }
    return sorted;
  }, [coins, tab, watched, trendingIds, capIdx, volIdx, chgF, hideStables, sigF, sigOpen, sort, query, user]);

  const toggleWatch = (id: string) => {
    // Watchlist needs an account.
    if (!user) { onOpenAuth?.(); return; }
    setWatched((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
      try { localStorage.setItem(WATCH_KEY, JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
  };
  const onSort = (key: SortKey) => {
    if (key === "sig" && !sigOpen) return;
    setSort((s) => s.key === key
      ? { key, dir: s.dir === "asc" ? "desc" : "asc" }
      : { key, dir: key === "rank" || key === "name" ? "asc" : "desc" });
  };

  const visible = COLS.filter((c) => cols.includes(c.key));
  // Rank, name and Trade are fixed (Trade sits right beside the name); the
  // number columns share whatever width is left. Below the summed minimum
  // the table scrolls sideways instead of clipping the last column.
  // # · Name · Trade · Price · …  Name gets 1.6 shares, Trade a fixed 72px.
  // # · Name · Analyze (92px, → Candle Insights) · Price · … (Trade column removed).
  // Actions column: one "Analyze ▾" pill (menu: Analyze · Trade · Liquidation Pools).
  const fixed = [72, 100];
  const flex = [{ w: "200px", fr: 1.6 }, { w: "100px", fr: 1 }, ...visible.map((c) => ({ w: c.w, fr: 1 }))];
  // Spare width (wide screens) is shared: Name takes 5 shares, each number
  // column 1 — the number columns stay fairly close together, Name grows a
  // bit more, and there's no empty space at the end.
  // Price sits close to Trade (88px, not the flex 112px).
  const gridCols = ["72px", "minmax(200px, 5fr)", "100px", "88px", ...flex.slice(2).map((c) => `minmax(${parseInt(c.w, 10) + 12}px, 1fr)`)].join(" ");
  const GAP = 16;
  const minW = fixed.reduce((a, n) => a + n, 0) + flex.reduce((a, c) => a + parseInt(c.w, 10), 0) + GAP * (fixed.length + flex.length - 1) + 24;
  // Phones: same table, tighter fixed columns; it scrolls sideways with
  // star · # · Name pinned on the left (CoinMarketCap's mobile table).
  const gridColsM = ["58px", "128px", "96px", "70px", ...visible.map((c) => c.w)].join(" ");
  const has = (k: ColKey) => cols.includes(k);
  const extraFilters = (sigF !== "any" ? 1 : 0) + (chgF !== "any" ? 1 : 0) + (hideStables ? 1 : 0);
  const anyFilter = capIdx > 0 || volIdx > 0 || extraFilters > 0;
  const resetFilters = () => { setCapIdx(0); setVolIdx(0); setSigF("any"); setChgF("any"); setHideStables(false); };

  const rows = list.slice(0, shown);
  // # = the coin's position by market cap (the backup data sources' own
  // rank numbers can be missing or jumbled).
  const capRank = useMemo(() => {
    const m = new Map<string, number>();
    [...coins].sort((a, b) => (b.market_cap ?? 0) - (a.market_cap ?? 0)).forEach((c, i) => m.set(c.id, i + 1));
    return m;
  }, [coins]);
  // Sparklines/signals for the rows on screen; filtering or sorting by
  // signal needs them for every coin.
  const needAllSparks = sigOpen && (sigF !== "any" || sort.key === "sig");
  const sparkKey = needAllSparks ? `all:${coinsProp.length}` : rows.map((c) => c.symbol).join(",");
  useEffect(() => {
    requestSparklines(needAllSparks ? coinsProp : rows);
  }, [sparkKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Signal / 24h change / stablecoins — shared by the desktop Filters
  // popover and the phone sheet (which also gets the ranges + sort).
  const filtersBody = (inSheet: boolean) => (
    <div className={`mst-filters${inSheet ? " mst-filters--sheet" : ""}`}>
      <div className="mst-f-row">
        <span className="mst-f-label">{t("marketSignals.signal")}</span>
        {sigOpen
          ? seg<SigFilter>(sigF, setSigF, [{ v: "any", label: t("marketSignals.any") }, { v: "long", label: t("marketSignals.words.bull") }, { v: "neutral", label: t("marketSignals.words.neutral") }, { v: "short", label: t("marketSignals.words.bear") }])
          : (
            <button type="button" className="mst-f-signup" onClick={() => { setSheetOpen(false); onOpenAuth?.(); }}>
              {t("marketSignals.signUpFilter")}
            </button>
          )}
      </div>
      <div className="mst-f-row">
        <span className="mst-f-label">{t("marketSignals.chg24")}</span>
        {seg<ChgFilter>(chgF, setChgF, [{ v: "any", label: t("marketSignals.any") }, { v: "up", label: t("marketSignals.up") }, { v: "down", label: t("marketSignals.down") }])}
      </div>
      <label className="mst-f-check">
        <input type="checkbox" checked={hideStables} onChange={(e) => setHideStables(e.target.checked)} />
        {t("marketSignals.hideStables")}
      </label>
      {!inSheet && (
        <div className="mst-f-foot">
          <button type="button" className="mst-f-reset" onClick={resetFilters} disabled={!anyFilter}>{t("marketSignals.resetAll")}</button>
        </div>
      )}
    </div>
  );
  const SORTS: { key: SortKey; label: string }[] = [
    { key: "rank", label: t("marketSignals.sorts.rank") },
    { key: "price", label: t("marketSignals.sorts.price") },
    { key: "h24", label: t("marketSignals.chg24") },
    { key: "cap", label: t("marketSignals.sorts.cap") },
    { key: "vol", label: t("marketSignals.sorts.vol") },
    ...(sigOpen ? [{ key: "sig" as SortKey, label: t("marketSignals.signal") }] : []),
  ];
  const chips = (ranges: Range[], idx: number, set: (i: number) => void) => (
    <div className="mst-chips">
      {ranges.map((r, i) => (
        <button key={r.label} type="button" className={`mst-chip${i === idx ? " mst-chip--on" : ""}`} onClick={() => set(i)}>
          {rangeLabel(r)}
        </button>
      ))}
    </div>
  );
  // A function (not a const element): it uses `seg`, defined further down.
  const phoneSheet = () => (
    <>
    <BottomSheet open={sheet === "columns"} onClose={() => setSheet(null)} title={t("marketSignals.columns")} ariaLabel={t("marketSignals.columns")}>
      <div className="mst-sheet">
        <div className="mst-sheet-checks">
          {COLS.map((c) => (
            <label key={c.key} className="mst-sheet-check">
              <span>{colLabel(c.key, c.label)}</span>
              <input
                type="checkbox"
                checked={has(c.key)}
                onChange={() => setCols((prev) => prev.includes(c.key) ? prev.filter((k) => k !== c.key) : ALL_COLS.filter((k) => k === c.key || prev.includes(k)))}
              />
            </label>
          ))}
        </div>
        <div className="mst-sheet-foot">
          <button type="button" className="mst-sheet-reset" onClick={() => setCols(ALL_COLS)} disabled={cols.length === ALL_COLS.length}>{t("marketSignals.showAll")}</button>
          <button type="button" className="mst-sheet-done" onClick={() => setSheet(null)}>{t("marketSignals.done")}</button>
        </div>
      </div>
    </BottomSheet>
    <BottomSheet open={sheet === "filters"} onClose={() => setSheet(null)} title={t("marketSignals.filtersSort")} ariaLabel={t("marketSignals.filtersSortAria")}>
      <div className="mst-sheet">
        <div className="mst-f-row">
          <span className="mst-f-label">{t("marketSignals.sortBy")}</span>
          <div className="mst-chips">
            {SORTS.map((s) => {
              const on = sort.key === s.key;
              return (
                <button
                  key={s.key}
                  type="button"
                  className={`mst-chip${on ? " mst-chip--on" : ""}`}
                  onClick={() => onSort(s.key)}
                >
                  {s.label}{on ? (sort.dir === "asc" ? " ↑" : " ↓") : ""}
                </button>
              );
            })}
          </div>
        </div>
        <div className="mst-f-row">
          <span className="mst-f-label">{t("marketSignals.sorts.cap")}</span>
          {chips(CAP_RANGES, capIdx, setCapIdx)}
        </div>
        <div className="mst-f-row">
          <span className="mst-f-label">{t("marketSignals.volume24h")}</span>
          {chips(VOL_RANGES, volIdx, setVolIdx)}
        </div>
        {filtersBody(true)}
        <div className="mst-sheet-foot">
          <button
            type="button"
            className="mst-sheet-reset"
            onClick={() => { resetFilters(); setSort({ key: "rank", dir: "asc" }); }}
            disabled={!anyFilter && sort.key === "rank" && sort.dir === "asc"}
          >
            {t("marketSignals.reset")}
          </button>
          <button type="button" className="mst-sheet-done" onClick={() => setSheetOpen(false)}>
            {t("marketSignals.showCoins", { n: list.length.toLocaleString() })}
          </button>
        </div>
      </div>
    </BottomSheet>
    </>
  );
  const loading = coins.length === 0;

  const head = (key: SortKey, label: string, opts?: { info?: string; left?: boolean }) => {
    const dir = sort.key === key ? sort.dir : null;
    const disabled = key === "sig" && !sigOpen;
    return (
      <button
        type="button"
        className={`mst-h${opts?.left ? " mst-h--left" : ""}${dir ? " mst-h--on" : ""}`}
        onClick={() => onSort(key)}
        disabled={disabled}
        aria-label={t("marketSignals.sortByAria", { label })}
      >
        {opts?.info && <span className="mst-info" title={opts.info}><InfoIcon /></span>}
        <span>{label}</span>
        {!disabled && <SortIcon dir={dir} />}
      </button>
    );
  };

  const rangeMenu = (ranges: Range[], idx: number, set: (i: number) => void) => (close: () => void) => (
    <div className="mst-menu" role="listbox">
      {ranges.map((r, i) => (
        <button
          key={r.label}
          type="button"
          role="option"
          aria-selected={i === idx}
          className={`mst-menu-item${i === idx ? " mst-menu-item--on" : ""}`}
          onClick={() => { set(i); close(); }}
        >
          {rangeLabel(r)}
          {i === idx && <span aria-hidden="true">✓</span>}
        </button>
      ))}
    </div>
  );
  const seg = <T extends string>(value: T, set: (v: T) => void, opts: { v: T; label: string }[]) => (
    <div className="mst-seg">
      {opts.map((o) => (
        <button key={o.v} type="button" className={`mst-seg-btn${value === o.v ? " mst-seg-btn--on" : ""}`} onClick={() => set(o.v)}>
          {o.label}
        </button>
      ))}
    </div>
  );

  // Desktop: "Search" (icon + label) until clicked, then it widens into the
  // input; folds back on blur while empty, or on Escape.
  const searchOpenD = searchOpen || !!query;
  const searchEl = (variant: "d" | "m") => (
    <label
      className={`mst-search mst-search--${variant}${variant === "d" ? (searchOpenD ? " mst-search--open" : " mst-search--closed") : ""}`}
      onMouseDown={variant === "d" && !searchOpenD ? (e) => {
        e.preventDefault();
        setSearchOpen(true);
        const input = e.currentTarget.querySelector("input");
        requestAnimationFrame(() => input?.focus());
      } : undefined}
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
      {variant === "d" && <span className="mst-search-label" aria-hidden="true">{t("marketSignals.searchBtn")}</span>}
      <input
        type="search"
        value={query}
        tabIndex={variant === "d" && !searchOpenD ? -1 : undefined}
        onBlur={variant === "d" ? () => { if (!query.trim()) setSearchOpen(false); } : undefined}
        onKeyDown={variant === "d" ? (e) => { if (e.key === "Escape") { setQuery(""); setSearchOpen(false); e.currentTarget.blur(); } } : undefined}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={t("marketSignals.searchPh")}
        aria-label={t("marketSignals.searchPh")}
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
      />
      {query && (
        <button type="button" className="mst-search-clear" aria-label={t("marketSignals.searchClear")} onClick={() => setQuery("")}>
          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
        </button>
      )}
    </label>
  );

  return (
    <section className="mst" aria-label={t("marketSignals.ariaMarkets")} style={{ ["--mst-cols" as string]: gridCols, ["--mst-cols-m" as string]: gridColsM, ["--mst-min" as string]: `${minW}px` }}>
      <div className="mst-head">
        <div className="mst-title">
          <h3>{t("marketSignals.title")}</h3>
          <span>{loading ? t("marketSignals.loading") : t("marketSignals.coinsCount", { n: list.length.toLocaleString() })}</span>
        </div>
        <div className="mst-bar">
          <nav className="mst-tabs" aria-label={t("marketSignals.ariaFilters")}>
            {TABS.map((tb) => (
              <button
                key={tb.key}
                type="button"
                className={`mst-tab${tab === tb.key ? " mst-tab--on" : ""}`}
                aria-pressed={tab === tb.key}
                onClick={() => {
                  // Watchlist needs an account.
                  if (tb.key === "watchlist" && !user) { onOpenAuth?.(); return; }
                  setTab(tb.key);
                }}
              >
                {t(`marketSignals.tabs.${tb.key}`, tb.label)}
              </button>
            ))}
          </nav>
          <div className="mst-tools">
            <Pop label={capIdx ? t("marketSignals.capWith", { range: rangeLabel(CAP_RANGES[capIdx]) }) : t("marketSignals.capLabel")} icon={<FunnelIcon />} active={capIdx > 0}>
              {rangeMenu(CAP_RANGES, capIdx, setCapIdx)}
            </Pop>
            <Pop label={volIdx ? t("marketSignals.volWith", { range: rangeLabel(VOL_RANGES[volIdx]) }) : t("marketSignals.volLabel")} icon={<FunnelIcon />} active={volIdx > 0}>
              {rangeMenu(VOL_RANGES, volIdx, setVolIdx)}
            </Pop>
            <Pop
              label={<>{t("marketSignals.filters")}{extraFilters > 0 && <span className="mst-badge">{extraFilters}</span>}</>}
              icon={<FunnelIcon />}
              active={extraFilters > 0}
              wide
            >
              {() => filtersBody(false)}
            </Pop>
            <Pop
              label={t("marketSignals.columns")}
              icon={<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M9 4v16M15 4v16" /></svg>}
              active={cols.length < ALL_COLS.length}
            >
              {() => (
                <div className="mst-menu">
                  {COLS.map((c) => (
                    <label key={c.key} className="mst-menu-item mst-menu-check">
                      <input
                        type="checkbox"
                        checked={has(c.key)}
                        onChange={() => setCols((prev) => prev.includes(c.key) ? prev.filter((k) => k !== c.key) : ALL_COLS.filter((k) => k === c.key || prev.includes(k)))}
                      />
                      {colLabel(c.key, c.label)}
                    </label>
                  ))}
                  <button type="button" className="mst-menu-reset" onClick={() => setCols(ALL_COLS)}>{t("marketSignals.showAll")}</button>
                </div>
              )}
            </Pop>
            {searchEl("d")}
          </div>
        </div>
      </div>

      {/* Phones: search above the Filters / Columns buttons. */}
      {searchEl("m")}
      {/* Phones: two full-width buttons under the tabs (CoinMarketCap style). */}
      <div className="mst-mtools">
        <button type="button" className={`mst-mtool${anyFilter || sort.key !== "rank" ? " mst-mtool--on" : ""}`} onClick={() => setSheet("filters")}>
          <FunnelIcon />
          {t("marketSignals.filters")}
          {(capIdx > 0 ? 1 : 0) + (volIdx > 0 ? 1 : 0) + extraFilters > 0 && (
            <span className="mst-badge">{(capIdx > 0 ? 1 : 0) + (volIdx > 0 ? 1 : 0) + extraFilters}</span>
          )}
        </button>
        <button type="button" className={`mst-mtool${cols.length < ALL_COLS.length ? " mst-mtool--on" : ""}`} onClick={() => setSheet("columns")}>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M9 4v16M15 4v16" /></svg>
          {t("marketSignals.columns")}
        </button>
      </div>

      <div className="mst-scroll">
        <div className="mst-th" role="row">
          <span className="mst-c-rank">{head("rank", "#")}</span>
          <span className="mst-c-coin">{head("name", t("marketSignals.name"), { left: true })}</span>
          <span className="mst-c-trade mst-c-analyze"><span className="mst-h mst-h--static mst-h--center">{t("marketSignals.actionsHead")}</span></span>
          <span className="mst-c-px">
            {head("price", t("marketSignals.sorts.price"))}
          </span>
          {visible.map((c) => (
            <span key={c.key} className={`mst-c-${c.key}`}>
              {c.key === "chart" ? <span className="mst-h mst-h--static">{colLabel(c.key, c.label)}</span> : head(c.key, colLabel(c.key, c.label), { info: colInfo(c.key, c.info) })}
            </span>
          ))}
        </div>

        {loading && Array.from({ length: 8 }, (_, i) => <div key={i} className="mst-skel" style={{ animationDelay: `${i * 60}ms` }} />)}
        {!loading && rows.length === 0 && (
          <div className="mst-empty">
            {query.trim() ? t("marketSignals.searchNone", { q: query.trim() }) : tab === "watchlist" && !anyFilter ? t("marketSignals.emptyWatchlist") : t("marketSignals.noMatch")}
            {anyFilter && <button type="button" className="mst-f-reset" onClick={resetFilters}>{t("marketSignals.resetFilters")}</button>}
          </div>
        )}

        {rows.map((c, i) => {
          const chg = c.price_change_percentage_24h ?? 0;
          const chg7 = c.price_change_percentage_7d_in_currency ?? 0;
          const locked = !user && i >= FREE_ROWS;
          const s = locked ? null : signalOf(c);
          const sym = c.symbol.toUpperCase();
          const pvLink = pvUpsell && i < PV_ROWS && PV_COINS.has(sym) && !!s;
          const on = watched.includes(c.id);
          return (
            <div
              key={c.id}
              role="button"
              tabIndex={0}
              className="mst-row"
              onClick={() => { if (!isRealTap()) return; hapticTap(); onSelectCoin?.(sym); }}
              onKeyDown={(e) => { if (e.key === "Enter") onSelectCoin?.(sym); }}
            >
              <span className="mst-c-rank">
                <button
                  type="button"
                  className={`mst-star${on ? " on" : ""}`}
                  aria-label={on ? t("marketSignals.removeWatch", { name: c.name }) : t("marketSignals.addWatch", { name: c.name })}
                  onClick={(e) => { e.stopPropagation(); if (!isRealTap()) return; hapticTap(); toggleWatch(c.id); }}
                >
                  {on ? "★" : "☆"}
                </button>
                <span className="mst-rank-n">{capRank.get(c.id) ?? c.market_cap_rank ?? "—"}</span>
              </span>
              <span className="mst-c-coin">
                <img src={c.image} alt="" className="mst-logo" loading="lazy" />
                <span className="mst-names">
                  <span className="mst-name">{c.name}</span>
                  <span className="mst-sym">
                    {sym}
                    <span className="mst-sym-spark">
                      <Sparkline data={c.sparkline_in_7d?.price?.slice(-48)} color={chg >= 0 ? "#22c55e" : "#fb7185"} width={44} height={14} />
                    </span>
                  </span>
                </span>
              </span>
              {/* Actions: Trade (paper ticket) · Analyze (Candle Insights) · Pools (Liquidation Pools). */}
              <span className={`mst-c-trade mst-c-analyze${PV_COINS.has(sym) ? " mst-actions" : ""}`}>
                {PV_COINS.has(sym) ? (<>
                  {/* One pill; hover (desktop) or tap opens Analyze · Trade · Liquidation Pools. */}
                  <button
                    type="button"
                    className={`mst-trade mst-analyze mst-dots${analyzing === sym ? " mst-analyze--busy" : ""}${moreMenu?.sym === sym ? " on" : ""}`}
                    aria-label={t("marketSignals.moreActions", { sym })}
                    aria-haspopup="menu"
                    aria-expanded={moreMenu?.sym === sym}
                    aria-busy={analyzing === sym}
                    onMouseEnter={canHover ? (e) => openMenuAt(sym, e.currentTarget) : undefined}
                    onMouseLeave={canHover ? leaveMenu : undefined}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (!isRealTap()) return;
                      hapticTap();
                      if (moreMenu?.sym === sym && !canHover) { setMoreMenu(null); return; }
                      openMenuAt(sym, e.currentTarget);
                    }}
                  >
                    {analyzing === sym ? (
                      // aria-live: screen readers hear each step too.
                      <span key={analyzeStep} className="mst-analyze-step" aria-live="polite">
                        {t(`marketSignals.analyzeSteps.${ANALYZE_STEPS[analyzeStep]}`)}
                      </span>
                    ) : (<>
                      {t("marketSignals.analyze")}
                      <svg className="mst-dots-caret" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
                    </>)}
                  </button>
                </>) : (
                  <span className="mst-muted">—</span>
                )}
              </span>
              <span className="mst-c-px">
                <b>{fmtPrice(c.current_price)}</b>
              </span>
              {has("h1") && <span className="mst-c-h1 mst-num">{pctCell(c.price_change_percentage_1h_in_currency)}</span>}
              {has("h24") && <span className="mst-c-h24 mst-num">{pctCell(c.price_change_percentage_24h)}</span>}
              {has("d7") && <span className="mst-c-d7 mst-num">{pctCell(c.price_change_percentage_7d_in_currency)}</span>}
              {has("cap") && <span className="mst-c-cap mst-num">{fmtBig(c.market_cap)}</span>}
              {has("vol") && <span className="mst-c-vol mst-num">{fmtBig(c.total_volume)}</span>}
              {has("supply") && (
                <span className="mst-c-supply mst-num">
                  {fmtSupply(c.circulating_supply, sym)}
                  {c.max_supply && c.circulating_supply ? (
                    <span className="mst-supply-bar" aria-hidden="true"><i style={{ width: `${Math.min(100, (c.circulating_supply / c.max_supply) * 100)}%` }} /></span>
                  ) : null}
                </span>
              )}
              {has("sig") && (
                <span className={`mst-c-sig mst-sig--${s?.tone ?? "none"}`}>
                  {locked ? (
                    <button
                      type="button"
                      className="mst-lock"
                      onClick={(e) => { e.stopPropagation(); hapticTap(); onOpenAuth?.(); }}
                    >
                      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></svg>
                      {t("marketSignals.signUp")}
                    </button>
                  ) : s ? (
                    <>
                      <span className="mst-sig-word">{sigWord(s)} <b>{s.score}</b></span>                      <span className="mst-sig-bar" aria-hidden="true"><i style={{ left: `${s.score}%` }} /></span>
                      {pvLink && (
                        <button
                          type="button"
                          className="mst-pv"
                          onClick={(e) => { e.stopPropagation(); hapticTap(); openPv(sym); }}
                        >
                          ProVision ›
                        </button>
                      )}
                    </>
                  ) : (
                    <span className="mst-sig-word">—</span>
                  )}
                </span>
              )}
              {has("chart") && (
                <span className="mst-c-chart">
                  <Sparkline data={c.sparkline_in_7d?.price} color={chg7 >= 0 ? "#16c784" : "#ea3943"} width={84} height={30} />
                </span>
              )}
            </div>
          );
        })}
      </div>

      {phoneSheet()}
      {list.length > shown && (
        <button type="button" className="mst-more" onClick={() => setShown((n) => n + PAGE)}>
          {t("marketSignals.showMore")}
        </button>
      )}
      {moreMenu && createPortal(
        <div className="mst-dots-menu" role="menu" style={{ top: moreMenu.top, left: moreMenu.left }}
          onMouseEnter={canHover ? keepMenu : undefined} onMouseLeave={canHover ? leaveMenu : undefined}>
          <button type="button" role="menuitem" className="mst-dots-item"
            onClick={() => { const s = moreMenu.sym; setMoreMenu(null); hapticTap(); analyze(s); }}>
            <span className="mst-dots-ic mst-dots-ic--analyze" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2l1.9 5.6a3 3 0 0 0 1.9 1.9L21.5 11.4l-5.7 1.9a3 3 0 0 0-1.9 1.9L12 20.8l-1.9-5.6a3 3 0 0 0-1.9-1.9L2.5 11.4l5.7-1.9a3 3 0 0 0 1.9-1.9z" /></svg>
            </span>
            <span className="mst-dots-txt">
              <b>{t("marketSignals.analyze")}</b>
              <small>{t("marketSignals.analyzeCoin", { sym: moreMenu.sym })}</small>
            </span>
          </button>
          <button type="button" role="menuitem" className="mst-dots-item"
            onClick={() => { const s = moreMenu.sym; setMoreMenu(null); hapticTap(); onPoolsCoin?.(s); }}>
            <span className="mst-dots-ic mst-dots-ic--pools" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2.5c-.3 0-.6.2-.8.4C9 6 5.5 10.6 5.5 14.5a6.5 6.5 0 0 0 13 0c0-3.9-3.5-8.5-5.7-11.6a1 1 0 0 0-.8-.4z" /></svg>
            </span>
            <span className="mst-dots-txt">
              <b>{t("marketSignals.poolsName")}</b>
              <small>{t("marketSignals.poolsCoin", { sym: moreMenu.sym })}</small>
            </span>
          </button>
          <button type="button" role="menuitem" className="mst-dots-item"
            onClick={() => { const s = moreMenu.sym; setMoreMenu(null); hapticTap(); onTradeCoin?.(s); }}>
            <span className="mst-dots-ic mst-dots-ic--trade" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M7 4v16M3 8l4-4 4 4M17 20V4M13 16l4 4 4-4" /></svg>
            </span>
            <span className="mst-dots-txt">
              <b>{t("marketSignals.trade")}</b>
              <small>{t("marketSignals.tradeCoin", { sym: moreMenu.sym })}</small>
            </span>
          </button>
        </div>,
        document.body,
      )}
    </section>
  );
}
