import { useState, useEffect, useRef, useCallback, type CSSProperties } from "react";
import ReactDOM from "react-dom";
import { Capacitor } from "@capacitor/core";
import { useTranslation } from "react-i18next";
import { Browser } from "@capacitor/browser";
import { COINS, CoinSymbol } from "../services/coinglass";
import { fetchBrief, type BriefItem } from "./DailyBrief";
import "../styles/GlobalSearch.css";

/* ── Types ─────────────────────────────────────────────────────────────────── */
// Mirrors App.tsx's own SectionId — kept as a separate literal union since
// App.tsx casts this component's onSectionSelect value with `as SectionId`
// rather than importing this type, so nothing else enforces the two stay
// in sync. If a section is added/renamed in App.tsx's NAV_ITEMS, add it
// here too (and to SECTIONS below) or search for it silently goes nowhere.
export type SectionId =
  | "chart" | "candleai" | "heatmap" | "liqpools" | "macro" | "btcmodels" | "whales" | "hfchart" | "onchain" | "positions" | "htf"
  | "orderflow" | "signals" | "fundingbot" | "riskcalc" | "markets"
  | "marketheatmap" | "altanalysis" | "options" | "strategyalerts" | "news";

interface SearchResult {
  id: string;
  type: "coin" | "section" | "news";
  primary: string;
  secondary: string;
  icon: string;
  action: () => void;
  thumb?: string;
}

const timeAgo = (ms: number) => {
  const m = Math.max(1, Math.round((Date.now() - ms) / 60000));
  return m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
};
const openArticle = (url: string) => {
  if (Capacitor.isNativePlatform()) Browser.open({ url }).catch(() => {});
  else window.open(url, "_blank", "noopener,noreferrer");
};

const COIN_ICONS: Record<string, string> = {
  BTC: "₿", ETH: "Ξ", XRP: "◈", SOL: "◎", BNB: "⬡", SUI: "⬟",
  DOGE: "Ð", ADA: "₳", NEAR: "Ⓝ", RENDER: "⬡", ZEC: "ⓩ",
};

// `keywords` catches the natural-language way someone would actually type
// a query — not just the page's own title — so e.g. "monthly returns"
// finds HTF Analysis and "heatmap" doesn't only find the (differently
// named) Liquidation Heatmap. Sourced from each page's own
// sectionBanner.<id>.tags in en.json plus common phrasing on top.
const SECTIONS: { id: SectionId; label: string; desc: string; icon: string; keywords: string[] }[] = [
  { id: "chart", label: "Price Chart", desc: "Live candlestick chart with indicators", icon: "📈",
    keywords: ["candles", "candlestick", "live chart", "technical chart", "price action", "tradingview"] },
  { id: "candleai", label: "Candle Insights", desc: "AI pattern analysis, smart money, forecasts", icon: "✦",
    keywords: ["pattern recognition", "market maker", "smart money", "candle reading", "ai candle", "order blocks", "fair value gap", "wyckoff", "elliott wave"] },
  { id: "heatmap", label: "Liquidation Heatmap", desc: "Futures liquidation zones and stop-hunt levels", icon: "🔥",
    keywords: ["liquidation map", "liquidity zones", "stop hunt", "liq levels", "long liquidations", "short liquidations", "leverage liquidations", "liquidation clusters"] },
  { id: "liqpools", label: "Liquidation Pools", desc: "Leverage pools by price, sweeps, stop checker and live liquidations", icon: "🧲",
    keywords: ["liquidation pools", "leverage pools", "liquidity pools", "stop hunt", "sweeps", "liquidation sweep", "stop loss placement", "live liquidations", "liquidation profile"] },
  { id: "macro", label: "Macro & Liquidity", desc: "Fed net liquidity vs BTC, liquidity regime and 46 macro series", icon: "🏦",
    keywords: ["macro", "liquidity", "net liquidity", "fed balance sheet", "m2", "global liquidity", "rates", "yields", "dxy", "cpi", "inflation", "reverse repo", "tga"] },
  { id: "btcmodels", label: "Bitcoin Models", desc: "Mining cost model, emission, BTC vs gold, treasuries and CME", icon: "⛏",
    keywords: ["production cost", "mining cost", "supplier model", "hashrate", "halving", "emission rate", "btc vs gold", "treasury companies", "cme futures", "basis"] },
  { id: "hfchart", label: "High-Frequency Chart", desc: "1-second candles, CVD and bot buying/selling detection", icon: "⚡",
    keywords: ["high frequency", "1 second chart", "tick chart", "bot direction", "algo trading", "cvd", "scalping", "big trades"] },
  { id: "whales", label: "Hyperliquid Whales", desc: "Top Hyperliquid traders' live positions and liquidation levels", icon: "🐋",
    keywords: ["whales", "hyperliquid", "whale positions", "top traders", "whale liquidations", "smart money positions"] },
  { id: "onchain", label: "On-Chain Metrics", desc: "Network data, exchange flows and whale activity", icon: "⛓",
    keywords: ["whale activity", "whale movements", "exchange flows", "blockchain data", "wallet tracking", "miner data", "network activity", "hash rate"] },
  { id: "positions", label: "Positions & Flows", desc: "Long/short ratios and taker buy/sell volume", icon: "⚖",
    keywords: ["long short ratio", "crowd positioning", "taker volume", "traders", "squeeze risk"] },
  { id: "htf", label: "HTF Analysis", desc: "Higher timeframe structure, macro trend and bias", icon: "🔭",
    keywords: ["higher timeframe", "monthly returns", "weekly returns", "monthly performance", "weekly performance", "multi-timeframe", "macro trend", "monthly chart", "weekly chart", "structure levels", "returns"] },
  { id: "orderflow", label: "Order Flow", desc: "Footprint chart, delta and large-order tape", icon: "📊",
    keywords: ["footprint chart", "delta analysis", "tape reading", "large orders", "institutional orders", "smart money flow"] },
  { id: "signals", label: "Signals", desc: "AI-generated, multi-exchange confluence trade signals", icon: "⚡",
    keywords: ["trade signals", "buy sell signals", "confluence", "momentum signals", "ai signals"] },
  { id: "fundingbot", label: "Funding Bot", desc: "Perpetual funding rates across exchanges", icon: "%",
    keywords: ["funding rate", "perp funding", "carry trade", "leverage extremes"] },
  { id: "riskcalc", label: "Position Size Calc", desc: "Position sizing, dollar risk and R:R calculator", icon: "🧮",
    keywords: ["position size", "risk calculator", "position sizing", "stop loss calculator", "lot size", "risk management", "trade size"] },
  { id: "markets", label: "Markets", desc: "Market cap, dominance, top coins overview", icon: "🌐",
    keywords: ["global markets", "market overview", "market cap", "dominance", "top coins", "volume leaders", "sector performance"] },
  { id: "news", label: "News", desc: "Markets, crypto and tech headlines from Yahoo Finance", icon: "📰",
    keywords: ["headlines", "yahoo finance", "stock news", "market news", "economy", "tech news", "nvidia", "earnings"] },
  { id: "marketheatmap", label: "Market Heatmap", desc: "Top coins by market cap, sized by cap, colored by 24h change", icon: "▦",
    keywords: ["treemap", "coin map", "market cap map", "visual market overview", "coinmarketcap heatmap"] },
  { id: "altanalysis", label: "Alt Analysis", desc: "AI-powered analysis for alternative cryptocurrencies", icon: "◈",
    keywords: ["altcoin analysis", "alt prediction", "altcoin ai", "alt coin", "altseason"] },
  { id: "options", label: "Options", desc: "BTC/ETH options data — open interest, max pain, IV", icon: "◎",
    keywords: ["options data", "deribit", "max pain", "open interest", "implied volatility", "put call ratio"] },
  { id: "strategyalerts", label: "Strategy Alerts", desc: "Custom rules engine — indicator and price alerts", icon: "🔔",
    keywords: ["custom alerts", "rules engine", "strategy builder", "price condition alerts", "if this then alert"] },
];

// Not a NAV_ITEMS page/SectionId — the Agent Ready panel is a floating
// overlay (TradingAgent.tsx), opened the same way push-notification
// routing already does (see notificationRouting.ts), via a plain
// "open-trading-agent" window CustomEvent TradingAgent listens for
// itself. Matched/rendered the same as a SECTIONS entry below (same
// label/desc/icon shape, same "every query word somewhere in the
// haystack" matching) so it shows up in results identically; only its
// action differs — no onSectionSelect, just dispatch-and-close.
const AGENT_READY = {
  label: "Agent ready", desc: "Chat with the AI trading agent — ask about any coin, get trade ideas", icon: "🤖",
  keywords: ["ai agent", "trading agent", "trading assistant", "ai assistant", "ai chat", "paper trading", "trade ideas", "ask ai", "chatbot", "assistant"],
};

/* ── Props ─────────────────────────────────────────────────────────────────── */
interface Props {
  open: boolean;
  onClose: () => void;
  onCoinSelect: (coin: CoinSymbol) => void;
  onSectionSelect: (section: SectionId) => void;
  // "docked": renders as a card directly above FloatingNavBar — no dark
  // backdrop, positioned to read as physically attached to the nav bar.
  // "anchored": desktop's own dropdown-under-the-search-bar layout
  // (YouTube's own search pattern), positioned via anchorRect below —
  // same "no page-dimming backdrop" idea as docked, just anchored to a
  // different element. There used to also be a "modal" variant (a
  // centered, backdrop-dimmed ⌘K-style overlay) desktop used before this;
  // removed outright, not kept as dead code, once anchored replaced it
  // everywhere it was used.
  variant?: "docked" | "anchored";
  // Required for "anchored" — .top-nav-search's own measured position/
  // width (App.tsx), so the dropdown lines up under it exactly instead of
  // floating at some guessed position.
  // rowH: the header's height — the field sits centred in that row and
  // the results card starts right under it.
  anchorRect?: { top: number; left: number; width: number; rowH?: number; mobile?: boolean } | null;
  /** Recently opened coins (newest first), shown as chips when the field is empty. */
  recentCoins?: string[];
  onClearRecent?: () => void;
  /** Live 24h tickers, for the % change on the chips. */
  coinTickers?: Map<string, { change: number }>;
}

/* ── Component ─────────────────────────────────────────────────────────────── */
export function GlobalSearch({ open, onClose, onCoinSelect, onSectionSelect, variant = "docked", anchorRect, recentCoins = [], onClearRecent, coinTickers }: Props) {
  const { t } = useTranslation();
  // Display text in the current language; the English label/desc stay in
  // the search haystack too, so English queries still match.
  const secLabel = (id: string, fallback: string) => t(`globalSearch.sections.${id}.label`, fallback);
  const secDesc = (id: string, fallback: string) => t(`globalSearch.sections.${id}.desc`, fallback);
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef  = useRef<HTMLInputElement>(null);
  const listRef   = useRef<HTMLUListElement>(null);
  const dockedRef = useRef<HTMLDivElement>(null);

  // Latest headlines (the same cached feed the Markets page uses), loaded
  // when the search opens so typing can match them.
  const [news, setNews] = useState<BriefItem[]>([]);
  useEffect(() => {
    if (!open) return;
    let alive = true;
    fetchBrief().then((n) => { if (alive) setNews(n); }).catch(() => {});
    return () => { alive = false; };
  }, [open]);

  /* Reset on open */
  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIdx(0);
      // Not on native — popping the keyboard the instant the panel opens,
      // before the user's even looked at the results, ate screen space and
      // felt like it hijacked the panel on first open (same reasoning as
      // App.tsx's own coin-picker search input).
      if (!Capacitor.isNativePlatform()) {
        setTimeout(() => inputRef.current?.focus(), 30);
      }
    }
  }, [open]);

  /* Build results */
  const results: SearchResult[] = [];
  if (query.trim()) {
    const q = query.toLowerCase();

    /* Coin matches */
    COINS.forEach(c => {
      if (c.symbol.toLowerCase().includes(q) || c.name.toLowerCase().includes(q)) {
        results.push({
          id:        `coin-${c.symbol}`,
          type:      "coin",
          primary:   c.name,
          secondary: c.symbol,
          icon:      COIN_ICONS[c.symbol] ?? c.symbol[0],
          action:    () => { onCoinSelect(c.symbol); onClose(); },
        });
      }
    });

    /* Section matches — every word in the query has to show up somewhere
       in the section's label/desc/id/keywords (in any order), not just as
       one literal substring of the label. Catches phrasing like "monthly
       returns" (an HTF keyword) or "heatmap market" typed out of order. */
    const qWords = q.split(/\s+/).filter(Boolean);
    SECTIONS.forEach(s => {
      const haystack = `${s.label} ${s.desc} ${secLabel(s.id, s.label)} ${secDesc(s.id, s.desc)} ${s.id} ${s.keywords.join(" ")}`.toLowerCase();
      if (qWords.every(w => haystack.includes(w))) {
        results.push({
          id:        `section-${s.id}`,
          type:      "section",
          primary:   secLabel(s.id, s.label),
          secondary: secDesc(s.id, s.desc),
          icon:      s.icon,
          action:    () => { onSectionSelect(s.id); onClose(); },
        });
      }
    });

    /* Headline matches: every query word in the title or source, newest
       first, up to 8. */
    news
      .filter(n => { const h = `${n.title} ${n.source}`.toLowerCase(); return qWords.every(w => h.includes(w)); })
      .sort((a, b) => b.pubDate - a.pubDate)
      .slice(0, 8)
      .forEach(n => results.push({
        id:        `news-${n.url}`,
        type:      "news",
        primary:   n.title,
        secondary: `${n.source} · ${timeAgo(n.pubDate)}`,
        icon:      "📰",
        thumb:     n.thumbnail || undefined,
        action:    () => { openArticle(n.url); onClose(); },
      }));

    const agentHaystack = `${AGENT_READY.label} ${AGENT_READY.desc} ${secDesc("agentReady", AGENT_READY.desc)} ${AGENT_READY.keywords.join(" ")}`.toLowerCase();
    if (qWords.every(w => agentHaystack.includes(w))) {
      results.push({
        id:        "agent-ready",
        type:      "section",
        primary:   AGENT_READY.label,
        secondary: secDesc("agentReady", AGENT_READY.desc),
        icon:      AGENT_READY.icon,
        action:    () => { window.dispatchEvent(new CustomEvent("open-trading-agent")); onClose(); },
      });
    }
  } else {
    /* No query — show all sections, Agent Ready included */
    SECTIONS.forEach(s => results.push({
      id: `section-${s.id}`, type: "section",
      primary: secLabel(s.id, s.label), secondary: secDesc(s.id, s.desc), icon: s.icon,
      action: () => { onSectionSelect(s.id); onClose(); },
    }));
    results.push({
      id: "agent-ready", type: "section",
      primary: AGENT_READY.label, secondary: secDesc("agentReady", AGENT_READY.desc), icon: AGENT_READY.icon,
      action: () => { window.dispatchEvent(new CustomEvent("open-trading-agent")); onClose(); },
    });
  }

  const clampedIdx = Math.min(activeIdx, Math.max(0, results.length - 1));

  /* Keyboard nav */
  const handleKey = useCallback((e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIdx(i => Math.min(i + 1, results.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIdx(i => Math.max(i - 1, 0));
    } else if (e.key === "Enter") {
      results[clampedIdx]?.action();
    } else if (e.key === "Escape") {
      onClose();
    }
  }, [results, clampedIdx, onClose]);

  /* Scroll active item into view */
  useEffect(() => {
    const li = listRef.current?.children[clampedIdx] as HTMLElement | undefined;
    li?.scrollIntoView({ block: "nearest" });
  }, [clampedIdx]);

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  if (!open) return null;

  const coinResults    = results.filter(r => r.type === "coin");
  const sectionResults = results.filter(r => r.type === "section");
  const newsResults    = results.filter(r => r.type === "news");
  const docked = variant === "docked";

  // Direct one-tap access to the agent, same spot/idea as YouTube's own
  // "Ask YouTube" pill living right in its search bar — not something you
  // have to type a query to discover as a result further down. Short
  // "Ask" label (not "Ask Agent ready") specifically so this fits inline
  // in the input row on mobile too, not just desktop — the full label
  // was what forced it onto its own row below in the first place.
  const agentPillBtn = (
    <button
      type="button"
      className="gs-agent-pill"
      onClick={() => { window.dispatchEvent(new CustomEvent("open-trading-agent")); onClose(); }}
      title={t("globalSearch.askAgentTitle")}
    >
      {/* The identical floating-trigger orb (TradingAgent.css's
          .ta-trigger-orb — global class, not scoped to .ta-trigger, so it
          renders pixel-identical here: same gradient sphere, rotation,
          and pulsing glow), just shrunk down to pill size. */}
      <span className="ta-trigger-orb gs-agent-pill-orb" aria-hidden="true" />
      {t("globalSearch.ask")}
    </button>
  );

  const content = (
    <>
      {/* Search input */}
      <div className="gs-input-row">
      <div className="gs-input-wrap">
        <svg className="gs-input-icon" width="16" height="16" viewBox="0 0 24 24"
          fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
          <circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>
        </svg>
        <input
          ref={inputRef}
          className="gs-input"
          placeholder={t("globalSearch.placeholder")}
          value={query}
          onChange={e => setQuery(e.target.value)}
          onKeyDown={handleKey}
        />
        {query && (
          <button className="gs-clear" onClick={() => setQuery("")} aria-label={t("globalSearch.clear")}>✕</button>
        )}
        {agentPillBtn}
      </div>
      {/* Full-screen (mobile, web + native) has no "outside" left to
          tap-dismiss (the catcher behind it is fully covered) — this is
          its only close affordance, a native app's own standard "search
          field + Cancel" layout. */}
      {docked && (
        <button type="button" className="gs-cancel-btn" onClick={onClose}>{t("globalSearch.cancel")}</button>
      )}
      {/* Phones (header search): a round glass ✕ beside the field. */}
      {anchorRect?.mobile && (
        <button type="button" className="gs-close-circle" onClick={onClose} aria-label={t("common.close")}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" /></svg>
        </button>
      )}
      </div>

      {/* Empty field: recent coins, then the top 10 by market cap. Outside
          the results list so they stay put while the page list scrolls. */}
      {!query.trim() && (() => {
          const known = new Set(COINS.map(c => c.symbol as string));
          const recent = recentCoins.filter(s => known.has(s)).slice(0, 9);
          const top = COINS.slice(0, 10).map(c => c.symbol as string);
          const chip = (sym: string) => {
            const chg = coinTickers?.get(sym)?.change;
            return (
              <button key={sym} type="button" className="gs-chip" onClick={() => { onCoinSelect(sym as CoinSymbol); onClose(); }}>
                <span className="gs-chip-icon">{COIN_ICONS[sym] ?? sym[0]}</span>
                <span className="gs-chip-sym">{sym}</span>
                {chg != null && Number.isFinite(chg) && (
                  <span className={`gs-chip-chg ${chg >= 0 ? "gs-chip-chg--up" : "gs-chip-chg--down"}`}>
                    {chg >= 0 ? "↗" : "↘"} {Math.abs(chg).toFixed(2)}%
                  </span>
                )}
              </button>
            );
          };
          return (
            <div className="gs-chips-block">
              {recent.length > 0 && (
                <>
                  <div className="gs-chips-head">
                    <span className="gs-group-label gs-group-label--inline">{t("globalSearch.recent")}</span>
                    {onClearRecent && (
                      <button type="button" className="gs-chips-clear" onClick={onClearRecent}>{t("globalSearch.clearRecent")}</button>
                    )}
                  </div>
                  <div className="gs-chips">{recent.map(chip)}</div>
                </>
              )}
              <div className="gs-chips-head">
                <span className="gs-group-label gs-group-label--inline">{t("globalSearch.topCoins")}</span>
              </div>
              <div className="gs-chips">{top.map(chip)}</div>
            </div>
          );
        })()}

      {/* Results */}
      <ul className="gs-list" ref={listRef}>
        {results.length === 0 && (
          <li className="gs-empty">{t("globalSearch.noResults", { query })}</li>
        )}

        {coinResults.length > 0 && (
          <>
            <li className="gs-group-label">{t("globalSearch.coins")}</li>
            {coinResults.map(r => {
              const idx = results.indexOf(r);
              return (
                <li key={r.id}
                  className={`gs-item${idx === clampedIdx ? " gs-item--active" : ""}`}
                  onMouseEnter={() => setActiveIdx(idx)}
                  onClick={r.action}
                >
                  <span className="gs-item-icon gs-item-icon--coin">{r.icon}</span>
                  <span className="gs-item-body">
                    <span className="gs-item-primary">{r.primary}</span>
                    <span className="gs-item-secondary">{r.secondary}</span>
                  </span>
                </li>
              );
            })}
          </>
        )}

        {newsResults.length > 0 && (
          <>
            <li className="gs-group-label">{t("globalSearch.headlines")}</li>
            {newsResults.map(r => {
              const idx = results.indexOf(r);
              return (
                <li key={r.id}
                  className={`gs-item gs-item--news${idx === clampedIdx ? " gs-item--active" : ""}`}
                  onMouseEnter={() => setActiveIdx(idx)}
                  onClick={r.action}
                >
                  {r.thumb
                    ? <img className="gs-item-thumb" src={r.thumb} alt="" loading="lazy" referrerPolicy="no-referrer" onError={(e) => { e.currentTarget.style.visibility = "hidden"; }} />
                    : <span className="gs-item-icon">{r.icon}</span>}
                  <span className="gs-item-body">
                    <span className="gs-item-primary gs-item-primary--wrap">{r.primary}</span>
                    <span className="gs-item-secondary">{r.secondary}</span>
                  </span>
                </li>
              );
            })}
          </>
        )}

        {sectionResults.length > 0 && (
          <>
            <li className="gs-group-label">{query ? t("globalSearch.pages") : t("globalSearch.allPages")}</li>
            {sectionResults.map(r => {
              const idx = results.indexOf(r);
              return (
                <li key={r.id}
                  className={`gs-item${idx === clampedIdx ? " gs-item--active" : ""}`}
                  onMouseEnter={() => setActiveIdx(idx)}
                  onClick={r.action}
                >
                  <span className="gs-item-icon">{r.icon}</span>
                  <span className="gs-item-body">
                    <span className="gs-item-primary">{r.primary}</span>
                    <span className="gs-item-secondary">{r.secondary}</span>
                  </span>
                </li>
              );
            })}
          </>
        )}
      </ul>

      {!docked && (
        <div className="gs-footer">
          <span><kbd>↑↓</kbd> {t("globalSearch.kbdNavigate")}</span>
          <span><kbd>↵</kbd> {t("globalSearch.kbdOpen")}</span>
          <span><kbd>esc</kbd> {t("globalSearch.kbdClose")}</span>
        </div>
      )}
    </>
  );

  if (docked) {
    return ReactDOM.createPortal(
      <>
        <div className="gs-docked-catcher" onMouseDown={onClose} />
        <div className="gs-docked gs-docked--fullscreen" ref={dockedRef}>{content}</div>
      </>,
      document.body
    );
  }

  // "anchored" — desktop's dropdown-under-the-search-bar layout, not a
  // centered/backdrop-dimmed modal. The catcher here is genuinely
  // transparent (no dark fill, unlike .gs-docked-catcher above) — the rest
  // of the page stays fully visible and interactive-looking, exactly like
  // YouTube's own suggestions dropdown never dims the page behind it.
  return ReactDOM.createPortal(
    <>
      <div className="gs-anchored-catcher" onMouseDown={onClose} />
      <div
        className={`gs-anchored${anchorRect?.mobile ? " gs-anchored--mobile" : ""}`}
        style={anchorRect ? (anchorRect.mobile
          // Phones: full screen; the field row lines up with the header's
          // button row (anchorRect.top), results fill everything below.
          ? ({ top: 0, left: 0, right: 0, bottom: 0, paddingTop: anchorRect.top, "--gs-row-h": `${anchorRect.rowH ?? 64}px` } as CSSProperties)
          : ({ top: anchorRect.top, left: anchorRect.left, width: Math.max(anchorRect.width, 360), ...(anchorRect.rowH ? { "--gs-row-h": `${anchorRect.rowH}px` } : null) } as CSSProperties)) : undefined}
      >
        {content}
      </div>
    </>,
    document.body
  );
}
