import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import i18n from "../i18n";
import { CoinRow, TTL, fmtBig, fmtPrice } from "./GlobalMarkets";
import { signalOf } from "./MarketSignalTable";
import { COINS, coinglass, fetchFundingRate, getPositionData, type Ticker24h } from "../services/coinglass";
import {
  getCoinRow, getGlobal, getCoinDetails, requestSparklines, useSparklines, withSparklines, usePaprikaShown,
  type CoinDetails,
} from "../services/marketData";
import { BottomSheet } from "./BottomSheet";
import { useAuth } from "../contexts/AuthContext";
import { hasAccess, toggleWatchlistSignalCoin } from "../services/supabase";
import { PeerCompare } from "./PeerCompare";
import { LiqPoolsPeek } from "./LiqPoolsPeek";
import "../styles/CoinInfoPanel.css";

// Chart page (desktop) left column — a copy of CoinMarketCap's coin
// sidebar. CMC-only items are swapped for ours: Treasury Holdings →
// Market dominance, Profile Score → Signal score, Boost → Paper trade.
// Data: the live ticker, the coin's row from the cached top-250 list, the
// cached global stats, the coin's details (links, tags) — all via
// services/marketData.ts — and on the Derivatives tab the funding rate +
// long/short ratios we already use.

type MarketRow = CoinRow;

const WATCH_KEY = "watchlistCoins_v1";
const ext = { target: "_blank", rel: "noopener noreferrer" } as const;
const host = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return u; } };
const fmtNum = (n: number | null | undefined) => {
  if (n == null || !isFinite(n)) return "—";
  if (n >= 1e12) return `${(n / 1e12).toFixed(2)}T`;
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return n.toLocaleString(undefined, { maximumFractionDigits: 2 });
};
const fmtUsd = (n: number | null | undefined) => (n == null || !isFinite(n) ? "—" : fmtBig(n));
const dateStr = (s?: string | null) => {
  if (!s) return "";
  const d = new Date(s);
  const yrs = Math.floor((Date.now() - d.getTime()) / (365.25 * 864e5));
  return `${d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "2-digit" })}${yrs > 0 ? ` ${i18n.t("coinInfo.yearsAgo", { n: yrs, count: yrs })}` : ""}`;
};

const Info = ({ tip }: { tip: string }) => (
  <span className="cip-i" title={tip} aria-label={tip}>
    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="10" /><path d="M12 16v-4M12 8h.01" /></svg>
  </span>
);
const Chg = ({ v }: { v: number | null | undefined }) =>
  v == null || !isFinite(v) ? null : (
    <span className={`cip-chg ${v >= 0 ? "cip-up" : "cip-dn"}`}>{v >= 0 ? "▲" : "▼"} {Math.abs(v).toFixed(2)}%</span>
  );
const Cell = ({ label, tip, children, full }: { label: string; tip?: string; children: ReactNode; full?: boolean }) => (
  <div className={`cip-cell${full ? " cip-cell--full" : ""}`}>
    <span className="cip-label">{label}{tip && <Info tip={tip} />}</span>
    <span className="cip-val">{children}</span>
  </div>
);
const Down = () => (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
);

function readWatch(): string[] {
  try { const v = JSON.parse(localStorage.getItem(WATCH_KEY) ?? "null"); return Array.isArray(v) ? v : []; } catch { return []; }
}

export function CoinInfoPanel({ coin, ticker, onTrade, stats, onPickCoin, phone, onCompare, onAnalyze, peersShown, noHeader, onOpenPools }: {
  coin: string;
  /** Desktop: the Liquidation Pools peek under the buttons opens the full
   *  Liquidation Pools page for this coin. */
  onOpenPools?: () => void;
  /** Desktop: the panel's main button becomes "Analyze {coin} in Candle
   *  Insights" — takes priority over onCompare. */
  onAnalyze?: () => void;
  /** Leave out the name/star/share row and the price row (the chart header
   *  right above already shows them — iPad 13" "Statistics" section). */
  noHeader?: boolean;
  /** Desktop: the panel's main button becomes "Compare {coin}" (toggles the
   *  Peers for comparison section) instead of Paper trade. */
  onCompare?: () => void;
  peersShown?: boolean;
  /** Phones: shown under the chart — skips the name/price rows (the chart
   *  header already has them) and lays the cards out full width. */
  phone?: boolean;
  ticker?: Ticker24h;
  onTrade?: () => void;
  /** Coin name block → the coin picker (anchored to it). */
  onPickCoin?: (anchor: HTMLElement) => void;
  /** Market stats (liquidations, OI, funding, RSI, MACD, L/S) — shown in the
   *  chart header's exact compact row style, scrolling sideways. */
  stats?: ReactNode;
}) {
  const name = COINS.find((c) => c.symbol === coin)?.name ?? coin;
  const { t } = useTranslation();
  const [compareOpen, setCompareOpen] = useState(false);
  // "Watch signals": adds/removes this coin on the Buy & Sell Signals
  // watchlist (same list as the ☆ in the Signals panel). Signals are Pro+:
  // anyone else goes through the panel's own gate (upgrade / sign-in).
  const { user, profile, tier, refreshProfile } = useAuth();
  const watchingSignals = (profile?.signal_watchlist_coins ?? []).includes(coin);
  const [sigBusy, setSigBusy] = useState(false);
  const toggleSignalWatch = async () => {
    if (!user || !hasAccess(tier, "pro")) {
      window.dispatchEvent(new CustomEvent("open-buy-signals", { detail: { coin } }));
      return;
    }
    if (sigBusy) return;
    setSigBusy(true);
    try {
      await toggleWatchlistSignalCoin(user.id, coin, profile?.signal_watchlist_coins ?? []);
      await refreshProfile();
    } catch (err) {
      console.error("Failed to update the signals watchlist:", err);
    } finally {
      setSigBusy(false);
    }
  };

  // Top-250 list (shared cache with Markets) + global stats (dominance).
  const [rows, setRows] = useState<MarketRow[] | null>(null);
  const [globalCap, setGlobalCap] = useState<number | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => {
      getCoinRow(coin).then((r) => {
        if (!alive) return;
        setRows(r ? [r] : []);
        if (r) requestSparklines([r]); // 7-day hourly prices (7d range + signal)
      }).catch(() => {});
      getGlobal()
        .then((g) => { if (alive) setGlobalCap(g.total_market_cap?.usd ?? null); }).catch(() => {});
    };
    load();
    const id = window.setInterval(load, TTL.coins);
    return () => { alive = false; window.clearInterval(id); };
  }, [coin]);
  useSparklines();
  const paprikaShown = usePaprikaShown(["markets", "global", `details:${coin}`, `row:${coin}`, `pairs:${coin}`, `chart:${coin}:`]);

  // Links + tags.
  const [details, setDetails] = useState<CoinDetails | null>(null);
  const [allTags, setAllTags] = useState(false);
  const [explorersOpen, setExplorersOpen] = useState(false);
  useEffect(() => {
    let alive = true;
    setDetails(null); setAllTags(false); setExplorersOpen(false);
    getCoinDetails(coin)
      .then((d) => { if (alive) setDetails(d); })
      .catch(() => {});
    return () => { alive = false; };
  }, [coin]);

  // Spot | Derivatives.
  const [mode, setMode] = useState<"spot" | "deriv">("spot");
  const [deriv, setDeriv] = useState<{ funding: number | null; retail: number | null; top: number | null } | null>(null);
  useEffect(() => {
    if (mode !== "deriv") return;
    let alive = true;
    setDeriv(null);
    Promise.all([
      fetchFundingRate(coin).catch(() => null),
      getPositionData(coin, "1h", 2).catch(() => null),
    ]).then(([funding, pos]) => {
      if (!alive) return;
      const last = <T,>(a?: T[]) => (a && a.length ? a[a.length - 1] : undefined);
      const r = last(pos?.retail), t = last(pos?.smartMoney);
      setDeriv({
        funding,
        retail: r ? r.longRatio * 100 : null,
        top: t ? t.longRatio * 100 : null,
      });
    });
    return () => { alive = false; };
  }, [mode, coin]);

  // Price performance range: 24h (ticker) or 7d (the list's hourly prices).
  const [perf, setPerf] = useState<"24h" | "7d">("24h");
  const [perfOpen, setPerfOpen] = useState(false);
  const perfRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!perfOpen) return;
    const off = (e: MouseEvent) => { if (perfRef.current && !perfRef.current.contains(e.target as Node)) setPerfOpen(false); };
    window.addEventListener("mousedown", off);
    return () => window.removeEventListener("mousedown", off);
  }, [perfOpen]);

  // Watchlist star + share.
  const [watch, setWatch] = useState<string[]>(readWatch);
  const [shared, setShared] = useState(false);

  // Converter.
  const [amt, setAmt] = useState("1");
  const [usd, setUsd] = useState("");

  const rowHit = rows?.find((x) => x.symbol.toUpperCase() === coin) ?? null;
  const r = rowHit ? withSparklines([rowHit])[0] : null;
  const price = ticker?.price ?? r?.current_price ?? null;
  const chg = ticker?.change ?? r?.price_change_percentage_24h ?? null;
  const spark = r?.sparkline_in_7d?.price ?? [];
  // Binance daily candles fill the 7d range and ATH/ATL when the CoinGecko
  // row is missing (its quota runs out). Binance history starts at the
  // coin's listing there, so these are only used as a fallback.
  // Wait for the list to load first, so this doesn't fire for every coin.
  const needDaily = !!rows && (!r?.ath || !r?.atl || !spark.length);
  const [daily, setDaily] = useState<{ coin: string; c: { time: number; high: number; low: number }[] } | null>(null);
  useEffect(() => {
    if (!needDaily || daily?.coin === coin) return;
    let alive = true;
    coinglass.getHistoricalCandles("all", coin)
      .then((c) => { if (alive && c.length) setDaily({ coin, c }); })
      .catch(() => { /* keep "—" */ });
    return () => { alive = false; };
  }, [needDaily, coin, daily?.coin]);
  const dc = daily?.coin === coin ? daily.c : [];
  const last7 = dc.slice(-7);
  const dHi = dc.length ? dc.reduce((a, b) => (b.high > a.high ? b : a)) : null;
  const dLo = dc.length ? dc.reduce((a, b) => (b.low < a.low ? b : a)) : null;
  const ath = r?.ath || dHi?.high || null;
  const athDate = r?.ath ? r.ath_date : dHi ? new Date(dHi.time * 1000).toISOString() : null;
  const atl = r?.atl || dLo?.low || null;
  const atlDate = r?.atl ? r.atl_date : dLo ? new Date(dLo.time * 1000).toISOString() : null;
  const athPct = r?.ath ? r.ath_change_percentage ?? null : ath && (ticker?.price ?? r?.current_price) ? (((ticker?.price ?? r!.current_price) as number) / ath - 1) * 100 : null;
  const atlPct = r?.atl ? r.atl_change_percentage ?? null : atl && (ticker?.price ?? r?.current_price) ? (((ticker?.price ?? r!.current_price) as number) / atl - 1) * 100 : null;
  const lo7 = spark.length ? Math.min(...spark) : last7.length ? Math.min(...last7.map((c) => c.low)) : null;
  const hi7 = spark.length ? Math.max(...spark) : last7.length ? Math.max(...last7.map((c) => c.high)) : null;
  const lo = perf === "24h" ? ticker?.low ?? r?.low_24h ?? null : lo7;
  const hi = perf === "24h" ? ticker?.high ?? r?.high_24h ?? null : hi7;
  const rangePos = price != null && lo != null && hi != null && hi > lo ? Math.min(100, Math.max(0, ((price - lo) / (hi - lo)) * 100)) : null;
  const volMcap = r?.total_volume && r?.market_cap ? (r.total_volume / r.market_cap) * 100 : null;
  const circPct = r?.circulating_supply && r?.max_supply ? Math.min(100, (r.circulating_supply / r.max_supply) * 100) : null;
  const dominance = r?.market_cap && globalCap ? (r.market_cap / globalCap) * 100 : null;
  const sig = r ? signalOf(r) : null;
  const watched = !!r && watch.includes(r.id);

  useEffect(() => { setAmt("1"); }, [coin]);
  useEffect(() => {
    const a = parseFloat(amt);
    if (price != null && isFinite(a)) setUsd(String(+(a * price).toFixed(2)));
    // Re-derive on price/coin changes only, not while the USD box is typed in.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [price, coin]);

  const toggleWatch = () => {
    if (!r) return;
    const next = watched ? watch.filter((x) => x !== r.id) : [...watch, r.id];
    setWatch(next);
    try { localStorage.setItem(WATCH_KEY, JSON.stringify(next)); } catch { /* ignore */ }
    window.dispatchEvent(new Event("watchlist-add"));
  };
  const share = async () => {
    const url = window.location.href;
    try {
      if (navigator.share) await navigator.share({ title: t("coinInfo.shareTitle", { name, coin }), url });
      else { await navigator.clipboard.writeText(url); setShared(true); window.setTimeout(() => setShared(false), 1600); }
    } catch { /* cancelled */ }
  };

  const L = details?.links;
  const site = L?.website[0];
  const explorers = L?.explorer ?? [];
  const github = L?.source_code.find((u) => /github\.com/.test(u)) ?? L?.source_code[0];
  const tags = details?.tags ?? [];
  const twitter = L?.twitter ? L.twitter.replace(/^https?:\/\/(www\.)?twitter\.com\//, "https://x.com/") : null;
  const reddit = L?.reddit.find((u) => /reddit\.com\/r\//.test(u)) ?? null;

  return (
    <aside id={phone ? "coin-sec-stats" : undefined} className={`cip${phone ? " cip--phone" : ""}`} aria-label={t("coinInfo.overviewAria", { name })}>
      {phone && <h2 className="cip-phone-h">{t("coinInfo.statsTitle", { name })}</h2>}
      {/* Name row + star / share (left out when the chart header right
          above already shows them — the iPad "Statistics" section). */}
      {!noHeader && (<>
      <div className="cip-top">
        {/* Coin name block: opens the coin picker. */}
        <button
          type="button"
          className="cip-head"
          onClick={(e) => onPickCoin?.(e.currentTarget)}
          disabled={!onPickCoin}
          aria-label={t("coinInfo.switchCoinAria", { name })}
          title={t("coinInfo.switchCoin")}
        >
          <img
            className="cip-logo"
            src={r?.image ?? `https://assets.coincap.io/assets/icons/${coin.toLowerCase()}@2x.png`}
            alt=""
            onError={(e) => { e.currentTarget.style.visibility = "hidden"; }}
          />
          <h1 className="cip-name">{name}</h1>
          <span className="cip-sym">{coin}</span>
          {r?.market_cap_rank ? <span className="cip-rank">#{r.market_cap_rank}</span> : null}
          {onPickCoin && <span className="cip-head-chev" aria-hidden="true"><Down /></span>}
        </button>
        <div className="cip-actions">
          <button type="button" className={`cip-act${watched ? " cip-act--on" : ""}`} onClick={toggleWatch} aria-pressed={watched} title={watched ? t("coinInfo.unwatch") : t("coinInfo.watch")}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill={watched ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true"><path d="M12 2l3 6.6 7 .7-5.3 4.7 1.6 7L12 17.3 5.7 21l1.6-7L2 9.3l7-.7z" /></svg>
          </button>
          <button type="button" className="cip-act" onClick={share} title={shared ? t("coinInfo.linkCopied") : t("coinInfo.share")}>
            {shared ? (
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>
            ) : (
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="18" cy="5" r="3" /><circle cx="6" cy="12" r="3" /><circle cx="18" cy="19" r="3" /><path d="m8.6 13.5 6.8 4M15.4 6.5l-6.8 4" /></svg>
            )}
          </button>
        </div>
      </div>

      <div className="cip-price">
        <strong>{price != null ? fmtPrice(price) : "—"}</strong>
        {chg != null && <span className={`cip-chg ${chg >= 0 ? "cip-up" : "cip-dn"}`}>{chg >= 0 ? "▲" : "▼"} {Math.abs(chg).toFixed(2)}% (24h)</span>}
      </div>
      </>)}

      {/* Market stats: the chart header's own row (.chart-bar-stats), so
          size and spacing match it exactly; scrolls sideways. */}
      {stats && (
        <div className="cip-xstats">
          <div className="chart-bar-stats">
            {stats}
            {/* One exchange's spot volume (the live ticker) — the stats card
                below has the all-exchange total. */}
            {ticker?.quoteVolume != null && (
              <div className="chart-bar-stat" title={t("coinInfo.binanceVolTip", { coin })}>
                <span className="chart-bar-stat-label">{t("coinInfo.binanceVol")}</span>
                <span className="chart-bar-stat-value">{fmtUsd(ticker.quoteVolume)}</span>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Stats card: Spot | Derivatives */}
      <div className="cip-card">
        <div className="cip-seg" role="tablist">
          <button type="button" role="tab" aria-selected={mode === "spot"} className={`cip-seg-btn${mode === "spot" ? " cip-seg-btn--on" : ""}`} onClick={() => setMode("spot")}>{t("coinInfo.spot")}</button>
          <button type="button" role="tab" aria-selected={mode === "deriv"} className={`cip-seg-btn${mode === "deriv" ? " cip-seg-btn--on" : ""}`} onClick={() => setMode("deriv")}>{t("coinInfo.derivatives")}</button>
        </div>
        {mode === "spot" ? (
          <div className="cip-grid">
            <Cell full label={t("coinInfo.marketCap")} tip={t("coinInfo.marketCapTip")}>
              {fmtUsd(r?.market_cap)} <Chg v={r?.market_cap_change_percentage_24h} />
            </Cell>
            <Cell label={t("coinInfo.volume24")} tip={t("coinInfo.volume24Tip")}>
              {fmtUsd(r?.total_volume ?? ticker?.quoteVolume)}
            </Cell>
            <Cell label={t("coinInfo.volMcap")} tip={t("coinInfo.volMcapTip")}>
              {volMcap != null ? `${volMcap.toFixed(2)}%` : "—"}
            </Cell>
            <Cell full label="FDV" tip={t("coinInfo.fdvTip")}>
              {fmtUsd(r?.fully_diluted_valuation)}
            </Cell>
            <Cell label={t("coinInfo.totalSupply")} tip={t("coinInfo.totalSupplyTip")}>
              {r?.total_supply ? `${fmtNum(r.total_supply)} ${coin}` : "—"}
            </Cell>
            <Cell label={t("coinInfo.maxSupply")} tip={t("coinInfo.maxSupplyTip")}>
              {r?.max_supply ? `${fmtNum(r.max_supply)} ${coin}` : "∞"}
            </Cell>
            <Cell label={t("coinInfo.circSupply")} tip={t("coinInfo.circSupplyTip")}>
              {r?.circulating_supply ? `${fmtNum(r.circulating_supply)} ${coin}` : "—"}
              {circPct != null && (
                <svg className="cip-ring" width="14" height="14" viewBox="0 0 16 16" aria-label={t("coinInfo.ofMaxSupply", { pct: circPct.toFixed(1) })}>
                  <circle cx="8" cy="8" r="6" className="cip-ring-t" />
                  <circle cx="8" cy="8" r="6" className="cip-ring-f" strokeDasharray={`${((circPct / 100) * 37.7).toFixed(1)} 37.7`} transform="rotate(-90 8 8)" />
                </svg>
              )}
            </Cell>
            <Cell label={t("coinInfo.dominance")} tip={t("coinInfo.dominanceTip")}>
              {dominance != null ? `${dominance.toFixed(2)}%` : "—"}
            </Cell>
          </div>
        ) : (
          <div className="cip-grid">
            <Cell full label={t("coinInfo.funding")} tip={t("coinInfo.fundingTip")}>
              {deriv ? (deriv.funding != null ? <span className={deriv.funding >= 0 ? "cip-up" : "cip-dn"}>{deriv.funding.toFixed(4)}%</span> : "—") : <span className="cip-skel" />}
            </Cell>
            <Cell label={t("coinInfo.accountsLong")} tip={t("coinInfo.accountsLongTip")}>
              {deriv ? (deriv.retail != null ? `${deriv.retail.toFixed(1)}%` : "—") : <span className="cip-skel" />}
            </Cell>
            <Cell label={t("coinInfo.topLong")} tip={t("coinInfo.topLongTip")}>
              {deriv ? (deriv.top != null ? `${deriv.top.toFixed(1)}%` : "—") : <span className="cip-skel" />}
            </Cell>
            <Cell full label={t("coinInfo.volume24")} tip={t("coinInfo.spotVolTip")}>
              {fmtUsd(r?.total_volume ?? ticker?.quoteVolume)}
            </Cell>
          </div>
        )}
      </div>

      {/* Phones: "Compare BTC" → peers comparison in a bottom sheet (same
          look as the chart's green "Trade BTC" button). */}
      {phone && (
        <>
          {onAnalyze ? (
            // iOS / Android app: "Analyze {coin} in Candle Insights" here;
            // Compare moves to the bottom of the panel (same as desktop).
            <button type="button" className="chart-trade-cta cmch-cta cip-compare cip-analyze" onClick={onAnalyze}>
              {t("coinInfo.analyzeCandle", { coin })}
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M3 3v18h18" /><path d="M7 7h2v10H7z" /><path d="M13 11h2v6h-2z" /><path d="M10 13h2v4h-2z" />
              </svg>
            </button>
          ) : (
            <button type="button" className="chart-trade-cta cmch-cta cip-compare" onClick={() => setCompareOpen(true)}>
              {t("peerCompare.compareCoin", { coin })}
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M7 4 3 8l4 4" /><path d="M3 8h13" /><path d="m17 20 4-4-4-4" /><path d="M21 16H8" />
              </svg>
            </button>
          )}
          <BottomSheet open={compareOpen} onClose={() => setCompareOpen(false)} title={t("peerCompare.title")} ariaLabel={t("peerCompare.title")} className="pc-sheet">
            <PeerCompare coin={coin} theme={document.documentElement.dataset.theme === "light" ? "light" : "dark"} variant="sheet" />
          </BottomSheet>
        </>
      )}

      {/* Signal score (in place of CMC's Profile Score) */}
      <div className={`cip-score cip-score--${sig?.tone ?? "none"}`}>
        <span className="cip-score-k">{t("coinInfo.signalScore")} <Info tip={t("coinInfo.signalScoreTip")} /></span>
        <span className="cip-score-v">
          <span className="cip-score-bar" aria-hidden="true"><i style={{ width: `${sig?.score ?? 0}%` }} /></span>
          <b>{sig ? `${t(`coinInfo.sigWord.${sig.tone}`)} ${sig.score}` : "—"}</b>
        </span>
      </div>

      {/* Desktop: "Compare {coin}" (in place of CMC's Boost) — shows/hides
          Peers for comparison under the chart. Falls back to Paper trade
          where no compare handler is given. */}
      {phone ? null : onAnalyze ? (
        // Desktop: open this coin on the Candle Insights page (replaces Compare).
        // (Phones show their own Analyze button above the Signal score.)
        <button type="button" className="cip-cta" onClick={onAnalyze}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3 3v18h18" /><path d="M7 7h2v10H7z" /><path d="M13 11h2v6h-2z" /><path d="M10 13h2v4h-2z" />
          </svg>
          {t("coinInfo.analyzeCandle", { coin })}
        </button>
      ) : onCompare ? (
        <button type="button" className={`cip-cta${peersShown ? " cip-cta--on" : ""}`} onClick={onCompare} aria-expanded={!!peersShown}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M7 4 3 8l4 4" /><path d="M3 8h13" /><path d="m17 20 4-4-4-4" /><path d="M21 16H8" />
          </svg>
          {peersShown ? t("peerCompare.hidePeers") : t("peerCompare.compareCoin", { coin })}
        </button>
      ) : onTrade && (
        <button type="button" className="cip-cta" onClick={onTrade}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 17l6-6 4 4 8-8" /><path d="M15 7h6v6" /></svg>
          {t("coinInfo.paperTrade", { coin })}
        </button>
      )}
      {/* Desktop: put this coin on the Buy & Sell Signals watchlist. */}
      {!phone && onAnalyze && (
        <button
          type="button"
          className={`cip-cta cip-cta--watch${watchingSignals ? " cip-cta--watching" : ""}`}
          onClick={toggleSignalWatch}
          disabled={sigBusy}
          aria-pressed={watchingSignals}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill={watchingSignals ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M17.8 21 12 17.3 6.2 21 7.8 14.1 2.5 9.5 9.5 8.9 12 2.5l2.5 6.4 7 .6-5.3 4.6z" />
          </svg>
          {watchingSignals ? t("coinInfo.watchingSignals", { coin }) : t("coinInfo.watchSignals", { coin })}
        </button>
      )}
      {/* A peek at this coin's liquidation pools (desktop, and on mobile
          under the Signal score). */}
      {onOpenPools && <LiqPoolsPeek coin={coin} onOpen={onOpenPools} />}

      {/* Links */}
      {(site || L?.whitepaper || twitter || reddit || github || explorers.length > 0) && (
        <div className="cip-rows">
          {(site || L?.whitepaper) && (
            <div className="cip-row">
              <span className="cip-row-k">{t("coinInfo.website")}</span>
              <span className="cip-row-v">
                {site && (
                  <a className="cip-chip" href={site} {...ext}>
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="12" cy="12" r="10" /><path d="M2 12h20M12 2a15 15 0 0 1 0 20M12 2a15 15 0 0 0 0 20" /></svg>
                    {t("coinInfo.website")}
                  </a>
                )}
                {L?.whitepaper && (
                  <a className="cip-chip" href={L.whitepaper} {...ext}>
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><path d="M14 2v6h6M8 13h8M8 17h5" /></svg>
                    {t("coinInfo.whitepaper")}
                  </a>
                )}
              </span>
            </div>
          )}
          {(twitter || reddit || github) && (
            <div className="cip-row">
              <span className="cip-row-k">{t("coinInfo.socials")}</span>
              <span className="cip-row-v">
                {twitter && (
                  <a className="cip-soc" href={twitter} {...ext} aria-label="X">
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M18.9 2H22l-7.6 8.7L23 22h-6.8l-5.3-6.9L4.8 22H1.7l8.1-9.3L1 2h7l4.8 6.3zm-1.2 18h1.9L6.4 3.9h-2z" /></svg>
                  </a>
                )}
                {reddit && (
                  <a className="cip-soc cip-soc--reddit" href={reddit} {...ext} aria-label="Reddit">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M22 12.1a2.2 2.2 0 0 0-3.7-1.6 10.8 10.8 0 0 0-5.8-1.8l1-4.6 3.2.7a1.6 1.6 0 1 0 .2-1l-3.6-.8a.5.5 0 0 0-.6.4l-1.1 5.3a10.8 10.8 0 0 0-5.9 1.8 2.2 2.2 0 1 0-2.4 3.6 4.3 4.3 0 0 0 0 .7c0 3.6 4.2 6.6 9.3 6.6s9.3-3 9.3-6.6a4.3 4.3 0 0 0 0-.7 2.2 2.2 0 0 0 1.1-2zM7.5 13.6a1.6 1.6 0 1 1 1.6 1.6 1.6 1.6 0 0 1-1.6-1.6zm9 4.3a5.9 5.9 0 0 1-4.5 1.4 5.9 5.9 0 0 1-4.5-1.4.4.4 0 0 1 .6-.6 5 5 0 0 0 3.9 1.1 5 5 0 0 0 3.9-1.1.4.4 0 1 1 .6.6zm-.3-2.7a1.6 1.6 0 1 1 1.6-1.6 1.6 1.6 0 0 1-1.6 1.6z" /></svg>
                  </a>
                )}
                {github && (
                  <a className="cip-soc" href={github} {...ext} aria-label="GitHub">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 .5a12 12 0 0 0-3.8 23.4c.6.1.8-.3.8-.6v-2.1c-3.3.7-4-1.6-4-1.6-.6-1.4-1.4-1.8-1.4-1.8-1-.7.1-.7.1-.7 1.2.1 1.8 1.2 1.8 1.2 1 1.8 2.8 1.3 3.5 1 .1-.8.4-1.3.7-1.6-2.7-.3-5.5-1.3-5.5-6a4.7 4.7 0 0 1 1.3-3.2 4.3 4.3 0 0 1 .1-3.2s1-.3 3.3 1.2a11.5 11.5 0 0 1 6 0c2.3-1.5 3.3-1.2 3.3-1.2a4.3 4.3 0 0 1 .1 3.2 4.7 4.7 0 0 1 1.3 3.2c0 4.6-2.8 5.6-5.5 6 .4.4.8 1.1.8 2.2v3.3c0 .3.2.7.8.6A12 12 0 0 0 12 .5z" /></svg>
                  </a>
                )}
              </span>
            </div>
          )}
          {explorers.length > 0 && (
            <div className="cip-row cip-row--top">
              <span className="cip-row-k">{t("coinInfo.explorers")}</span>
              <span className="cip-row-v cip-row-v--col">
                <span className="cip-row-v">
                  <a className="cip-chip" href={explorers[0]} {...ext}>{host(explorers[0])}</a>
                  {explorers.length > 1 && (
                    <button type="button" className={`cip-more-btn${explorersOpen ? " cip-more-btn--open" : ""}`} onClick={() => setExplorersOpen((v) => !v)} aria-expanded={explorersOpen} aria-label={t("coinInfo.moreExplorers")}>
                      <Down />
                    </button>
                  )}
                </span>
                {explorersOpen && explorers.slice(1, 8).map((u) => (
                  <a key={u} className="cip-chip" href={u} {...ext}>{host(u)}</a>
                ))}
              </span>
            </div>
          )}
        </div>
      )}

      {/* Converter */}
      <section className="cip-sec">
        <h3>{t("coinInfo.converter", { coin })}</h3>
        <div className="cip-conv">
          <label className="cip-conv-row">
            <span>{coin}</span>
            <input
              inputMode="decimal"
              value={amt}
              onChange={(e) => {
                setAmt(e.target.value);
                const a = parseFloat(e.target.value);
                setUsd(price != null && isFinite(a) ? String(+(a * price).toFixed(2)) : "");
              }}
              aria-label={t("coinInfo.amountAria", { coin })}
            />
          </label>
          <label className="cip-conv-row">
            <span>USD</span>
            <input
              inputMode="decimal"
              value={usd}
              onChange={(e) => {
                setUsd(e.target.value);
                const u = parseFloat(e.target.value);
                setAmt(price && isFinite(u) ? String(+(u / price).toPrecision(8)) : "");
              }}
              aria-label={t("coinInfo.amountAria", { coin: "USD" })}
            />
          </label>
        </div>
      </section>

      {/* Price performance */}
      <section className="cip-sec">
        <h3>
          {t("coinInfo.pricePerf")}
          <div className="cip-dd" ref={perfRef}>
            <button type="button" className="cip-dd-btn" onClick={() => setPerfOpen((v) => !v)} aria-expanded={perfOpen}>
              {perf} <Down />
            </button>
            {perfOpen && (
              <div className="cip-dd-menu" role="listbox">
                {(["24h", "7d"] as const).map((p) => (
                  <button key={p} type="button" role="option" aria-selected={perf === p} className={`cip-dd-item${perf === p ? " cip-dd-item--on" : ""}`} onClick={() => { setPerf(p); setPerfOpen(false); }}>
                    {p}
                  </button>
                ))}
              </div>
            )}
          </div>
        </h3>
        <div className="cip-range">
          <div><span className="cip-k">{t("coinInfo.low")}</span><strong>{lo != null ? fmtPrice(lo) : "—"}</strong></div>
          <div className="cip-range-r"><span className="cip-k">{t("coinInfo.high")}</span><strong>{hi != null ? fmtPrice(hi) : "—"}</strong></div>
        </div>
        <span className="cip-range-bar" aria-hidden="true">{rangePos != null && <i style={{ left: `${rangePos}%` }} />}</span>
        <div className="cip-rec">
          <div>
            <span className="cip-rec-t">{t("coinInfo.ath")}</span>
            <span className="cip-rec-d">{dateStr(athDate)}</span>
          </div>
          <div className="cip-rec-r">
            <strong>{ath ? fmtPrice(ath) : "—"}</strong>
            {athPct != null && <span className="cip-dn">{athPct.toFixed(2)}%</span>}
          </div>
        </div>
        <div className="cip-rec">
          <div>
            <span className="cip-rec-t">{t("coinInfo.atl")}</span>
            <span className="cip-rec-d">{dateStr(atlDate)}</span>
          </div>
          <div className="cip-rec-r">
            <strong>{atl ? fmtPrice(atl) : "—"}</strong>
            {atlPct != null && <span className="cip-up">+{atlPct.toLocaleString(undefined, { maximumFractionDigits: 1 })}%</span>}
          </div>
        </div>
      </section>

      {/* Tags */}
      {tags.length > 0 && (
        <section className="cip-sec">
          <h3>{t("coinInfo.tags")}</h3>
          <div className="cip-tags">
            {(allTags ? tags : tags.slice(0, 3)).map((t) => <span key={t} className="cip-tag">{t}</span>)}
          </div>
          {tags.length > 3 && (
            <button type="button" className="cip-link" onClick={() => setAllTags((v) => !v)}>
              {allTags ? t("coinInfo.showLess") : t("coinInfo.showAll")}
            </button>
          )}
        </section>
      )}
      {/* Desktop: "Compare {coin}" moved down here once the main button
          became "Analyze in Candle Insights" — shows/hides Peers. */}
      {/* Phones (iOS / Android app): Compare, moved down here, still opens its sheet. */}
      {phone && onAnalyze && (
        <button type="button" className="chart-trade-cta cmch-cta cip-compare cip-compare--bottom" onClick={() => setCompareOpen(true)}>
          {t("peerCompare.compareCoin", { coin })}
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M7 4 3 8l4 4" /><path d="M3 8h13" /><path d="m17 20 4-4-4-4" /><path d="M21 16H8" />
          </svg>
        </button>
      )}
      {!phone && onAnalyze && onCompare && (
        <button type="button" className={`cip-cta cip-cta--bottom${peersShown ? " cip-cta--on" : ""}`} onClick={onCompare} aria-expanded={!!peersShown}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M7 4 3 8l4 4" /><path d="M3 8h13" /><path d="m17 20 4-4-4-4" /><path d="M21 16H8" />
          </svg>
          {peersShown ? t("peerCompare.hidePeers") : t("peerCompare.compareCoin", { coin })}
        </button>
      )}
      {/* CoinPaprika's free tier requires a credit — only while its data is shown. */}
      {paprikaShown && <div className="cip-source-note">{t("globalMarkets.dataCoinPaprika")}</div>}
    </aside>
  );
}
