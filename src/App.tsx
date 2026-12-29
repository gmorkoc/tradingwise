import { Fragment, useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo, lazy, Suspense } from "react";
import { CoinUnavailableSheet } from "./components/CoinUnavailableSheet";
import ReactDOM from "react-dom";
import { useTranslation, Trans } from "react-i18next";
import { Capacitor, registerPlugin } from "@capacitor/core";

// Folded iPhone Duo: menu / notifications state for the native side strip.
const DuoNavStrip = registerPlugin<{ setExtras(o: { menu: boolean; notifications: boolean; unread: number }): Promise<void> }>("DuoNav");
import { App as CapacitorApp } from "@capacitor/app";
import { Keyboard } from "@capacitor/keyboard";
import { Haptics, ImpactStyle } from "@capacitor/haptics";
import { usePullToRefresh } from "./hooks/usePullToRefresh";
import {
  coinglass,
  BTCData,
  CoinSymbol,
  clearCandleCache,
  COINS,
  fetchCoin24hTickers,
  Ticker24h,
  fetchBn,
  getGlobalDerivs,
  type GlobalDerivs,
  type CandleDataPoint,
} from "./services/coinglass";
import { CATALOG } from "./services/coinCatalog";
// Cash is an Asset Calculator-only concept — deliberately NOT added to the
// shared CATALOG, which Watchlist/price-fetching/search all iterate over
// assuming every entry is a real tradeable coin with a Binance pair.
const CASH_ID = "cash";
// Hidden for now (not removed — may come back, or stay alongside the new
// Trading Agent as a separate feature; nothing in CoinChat.tsx/css/service
// was touched). Flip to true to bring it back.
const SHOW_COIN_CHAT = false;
import { fetchBinancePrices } from "./services/binancePrices";
import { consumePendingCoinMention } from "./services/pushNotifications";
import { initWebPushMessageRouting } from "./services/webPush";
import { Drawer } from "./components/Drawer";import { SettingsPopover } from "./components/SettingsPopover";
import { AccountMenu } from "./components/AccountMenu";
import { LearnSection } from "./components/LearnSection";
import { LeveragePopup } from "./components/LeveragePopup";
import { CoinHintzLogo, LogoIcon, BRAND_STEM } from "./components/CoinHintzLogo";
import { BootField } from "./components/BootField";
import { PriceAlerts } from "./components/PriceAlerts";
import { BuySignals } from "./components/BuySignals";
import { useBuySignalRealtime } from "./hooks/useBuySignalRealtime";
import { ProfilePage } from "./components/ProfilePage";
import { TutorialPage } from "./components/TutorialPage";
import { MagazineSheet } from "./components/MagazineSheet";
// OrderBook (full bid/ask ladder) — commented out, not deleted, along with
// its call site below; replaced there by OrderFlowPanel.
// import { OrderBook } from "./components/OrderBook";
import { OrderFlowPanel } from "./components/OrderFlowPanel";
import { PaperTradingCard, PAPER_TRADE_EVENT } from "./components/PaperTradingCard";
import type { ChartEvent } from "./components/ChartEventAnnotations";
import { CoinChat } from "./components/CoinChat";
import { TradingAgent } from "./components/TradingAgent";
import { AgentIntroShowcase } from "./components/AgentIntroShowcase";
import { Avatar } from "./components/Avatar";
import { OnboardingWizard } from "./components/OnboardingWizard";
// import { WhatsNewModal } from "./components/WhatsNewModal"; — paused, see its commented render block below
import { DailyBrief } from "./components/DailyBrief";
import { MarketStories } from "./components/MarketStories";
import { PushToast } from "./components/PushToast";
import AiConsentHost from "./components/AiConsentHost";
import { OfflineBanner } from "./components/OfflineBanner";
import { FloatingNavBar } from "./components/FloatingNavBar";
import { NotificationsCenter } from "./components/NotificationsCenter";
import { AuthModal } from "./components/AuthModal";
import { BlurGate } from "./components/MembershipGate";
import { PaywallPromo } from "./components/PaywallPromo";
import { BottomSheet } from "./components/BottomSheet";
import { ScrollPriceTitle } from "./components/ScrollPriceTitle";
import type { CwLegend, CwMarketStats } from "./components/CandleWatcher";
import { SignupPromoCard } from "./components/SignupPromoCard";
import { UpgradeModal } from "./components/UpgradeModal";
import { EliteUpsellModal } from "./components/EliteUpsellModal";
import { AuthProvider, useAuth } from "./contexts/AuthContext";
import { useAIQuota } from "./hooks/useAIQuota";
import { useProVisionGate } from "./hooks/useProVisionGate";
import { fetchPortfolio } from "./services/paperTrading";
import { CoinPageTabBar, CoinPagePicker, CoinPageSections, CoinPageDesktopSections, DESK_ANCHORS, type CoinPageTab, type DeskTab } from "./components/CoinPageTabs";
import { ProVisionPaywallHost } from "./components/ProVisionPaywall";
import { PriceTickerFullscreen } from "./components/PriceTickerFullscreen";
import { PositionIntelligence } from "./components/PositionIntelligence";
import { ChartBottomPanel } from "./components/ChartBottomPanel";
import { CoinInfoPanel } from "./components/CoinInfoPanel";
import { PeerCompare } from "./components/PeerCompare";
import { AUTH_DISMISSED_EVENT } from "./hooks/useAuthFirst";
import { CoinNews } from "./components/CoinNews";
import { MarketCycles } from "./components/MarketCycles";
import { TradeInsights } from "./components/TradeInsights";
import { PriceChart, formatLivePrice, PV_PROMO_STYLE, COIN_FULL_NAME, COIN_GLYPHS, COIN_COLORS } from "./components/PriceChart";
import { ExtraCoinChart } from "./components/ExtraCoinChart";
import type { ChartDnd } from "./components/chartDnd";
import { MobileSymbolSheet } from "./components/MobileSymbolSheet";
// Static, not lazy, like PriceChart above — "markets" is the default
// landing section now, needed immediately on load, same reasoning as the
// comment on the lazy block below.
import { GlobalMarkets } from "./components/GlobalMarkets";
import { getCoinRow } from "./services/marketData";

// Desktop Focus mode (moon) button — hidden for now; flip to bring it back.
const SHOW_FOCUS_BUTTON = false;

// No-op on web/desktop, where this plugin isn't meaningful (and may not
// be present) — same convention as PriceChart.tsx/TradingAgent.tsx's own
// hapticTap(). Medium rather than Light — Light was hard to feel
// reliably on-device.
function hapticTap() {
  if (Capacitor.isNativePlatform()) {
    Haptics.impact({ style: ImpactStyle.Medium }).catch((e) => {
      // eslint-disable-next-line no-console
      console.error("[hapticTap] Haptics.impact failed:", e);
    });
  }
}

// Native app: flag <html> so CSS can turn off web-style text selection/copy.
if (Capacitor.isNativePlatform() && typeof document !== "undefined") {
  document.documentElement.classList.add("is-native-app");
  // Android app only: lets Android fixes target html.is-android-app without
  // touching iOS (which never gets this class).
  if (Capacitor.getPlatform() === "android") document.documentElement.classList.add("is-android-app");
}

// iOS app running on an iPhone (not iPad): lets CSS keep the floating nav and
// News sheet phone-sized on iPhone Duo's unfolded screen (FloatingNavBar.css,
// DailyBrief.css). Regular iPhones are ≤ 440pt, so those rules never apply.
if (Capacitor.getPlatform() === "ios" && typeof navigator !== "undefined" && /iPhone/.test(navigator.userAgent)) {
  document.documentElement.classList.add("is-ios-iphone-app");
}

// Mobile header pill only — drops the decimal portion for prices >= $1000
// (e.g. "$83,646" instead of "$83,646.00") to keep the pill on one row.
// Desktop keeps formatLivePrice's full precision everywhere else.
function formatHeaderPriceMobile(p: number): string {
  if (p >= 1000) {
    return `$${Math.round(p).toLocaleString("en-US")}`;
  }
  return formatLivePrice(p);
}
import { HoverTip } from "./components/HoverTip";
import { FlowDriverStat } from "./components/FlowDriverCard";
import { GlobalSearch } from "./components/GlobalSearch";
import { BtcMoveToast } from "./components/BtcMoveToast";
import { useBtcMoveAlert } from "./hooks/useBtcMoveAlert";
import { useZecStepSound } from "./hooks/useZecStepSound";
import { useNotificationsEnabled, useWhaleAlertsEnabled } from "./hooks/useNotificationsEnabled";
import { useWhaleToast } from "./hooks/useWhaleToast";
import { usePictureInPictureWindow } from "./hooks/usePictureInPictureWindow";
import { ZoneResult } from "./components/PriceChart.types";
import { Tier, hasAccess, saveTermsAgreement, supabase } from "./services/supabase";
import { setWidgetAgentAccess } from "./services/widgetSync";
import { reportLivePrice } from "./services/liveActivity";
import { ContactForm } from "./components/ContactForm";
import { ChartAnalyzeModal } from "./components/ChartAnalyzeModal";
import { ResolutionBanner } from "./components/ResolutionBanner";
import TermsGateModal from "./components/TermsGateModal";
import UsernameGateModal from "./components/UsernameGateModal";
import { PortfolioValueChart } from "./components/PortfolioValueChart";
import { setPendingPredict } from "./services/pendingPredict";
import { isIAPAvailable, knownProVisionTrialEligible } from "./services/revenuecat";
// iOS: Apple says this Apple ID gets no free ProVision trial (had it before).
const pvNoAppleTrial = () => isIAPAvailable() && knownProVisionTrialEligible() === false;
import "./App.css";

// Coins the chart has candle data for (the app's COINS roster).
const SUPPORTED_CHART_COINS = new Set<string>(COINS.map((c) => c.symbol as string));

// Everything below is behind a section nav tab — only one is ever visible at a
// time, so each ships as its own chunk fetched on first visit instead of
// bloating the initial bundle every user pays for regardless of which
// sections they actually open. PriceChart stays a static import above
// since "chart" is the default section, needed immediately on load.
const LiquidationHeatmap = lazy(() => import("./components/LiquidationHeatmap").then(m => ({ default: m.LiquidationHeatmap })));
const LiquidationPools = lazy(() => import("./components/LiquidationPools").then(m => ({ default: m.LiquidationPools })));
const HighFrequencyChart = lazy(() => import("./components/HighFrequencyChart").then(m => ({ default: m.HighFrequencyChart })));
const MacroLiquidity = lazy(() => import("./components/MacroLiquidity").then(m => ({ default: m.MacroLiquidity })));
const HyperliquidWhales = lazy(() => import("./components/HyperliquidWhales").then(m => ({ default: m.HyperliquidWhales })));
const BitcoinModels = lazy(() => import("./components/BitcoinModels").then(m => ({ default: m.BitcoinModels })));
// Internal trading-bot dashboard — LOCAL DEV ONLY, never on the web or in the
// app: in any production build import.meta.env.DEV is false, so this branch
// (and the whole BotAdmin chunk) is removed at build time.
const BotAdmin = import.meta.env.DEV ? lazy(() => import("./components/BotAdmin").then(m => ({ default: m.BotAdmin }))) : null;
const HTFAnalysis = lazy(() => import("./components/HTFAnalysis").then(m => ({ default: m.HTFAnalysis })));
const OnChainMetrics = lazy(() => import("./components/OnChainMetrics").then(m => ({ default: m.OnChainMetrics })));
const PositionFlows = lazy(() => import("./components/PositionFlows").then(m => ({ default: m.PositionFlows })));
const OrderFlowFramework = lazy(() => import("./components/OrderFlowFramework").then(m => ({ default: m.OrderFlowFramework })));
const PredictionEngine = lazy(() => import("./components/PredictionEngine").then(m => ({ default: m.PredictionEngine })));
const FundingBot = lazy(() => import("./components/FundingBot").then(m => ({ default: m.FundingBot })));
const CandleWatcher = lazy(() => import("./components/CandleWatcher").then(m => ({ default: m.CandleWatcher })));
// Advance Chart (desktop): Candle Insights' indicator pill row, same chunk.
const CwPillStrip = lazy(() => import("./components/CandleWatcher").then(m => ({ default: m.CwPillStrip })));
const TradeManager = lazy(() => import("./components/TradeManager").then(m => ({ default: m.TradeManager })));
const AltAnalysis = lazy(() => import("./components/AltAnalysis").then(m => ({ default: m.AltAnalysis })));
const OptionsAnalytics = lazy(() => import("./components/OptionsAnalytics").then(m => ({ default: m.OptionsAnalytics })));
const StrategyAlerts = lazy(() => import("./components/StrategyAlerts").then(m => ({ default: m.StrategyAlerts })));
const MarketHeatmap = lazy(() => import("./components/MarketHeatmap").then(m => ({ default: m.MarketHeatmap })));
const FinanceNews = lazy(() => import("./components/FinanceNews").then(m => ({ default: m.FinanceNews })));
const NewsHeaderSearch = lazy(() => import("./components/NewsHeaderSearch").then(m => ({ default: m.NewsHeaderSearch })));

// Shown briefly the first time a section's chunk is fetched — negligible
// on subsequent visits since the chunk stays cached.
function SectionLoading() {
  return (
    <div className="section-loading">
      <div className="section-loading-spinner" />
    </div>
  );
}

type SectionId =
  | "chart"
  // Standalone fullscreen chart page — reached only via the chart's own
  // Full Screen button/double-tap, not a NAV_ITEMS entry (no nav icon).
  | "advance-chart"
  | "heatmap"
  | "liqpools"
  | "macro"
  | "botadmin"
  | "btcmodels"
  | "whales"
  | "hfchart"
  | "onchain"
  | "htf"
  | "chat"
  | "positions"
  | "orderflow"
  | "signals"
  | "fundingbot"
  | "candleai"
  | "markets"
  | "altanalysis"
  | "riskcalc"
  | "options"
  | "strategyalerts"
  | "marketheatmap"
  | "news";

// Pages built around one coin: Agent ready starts on (and assumes) that coin.
const AGENT_COIN_PAGES = new Set<string>(["chart", "advance-chart", "candleai", "liqpools", "hfchart", "orderflow", "heatmap"]);

interface Position { id: string; catalogId: string; amount: string; cost: string }

let positionIdSeq = 0;
const makePositionId = () => `pos-${Date.now()}-${positionIdSeq++}`;

type NavCategoryId = "market" | "technical" | "trading";

// Order here is also render order — Chart/Candle AI stay flat above all
// three (used constantly, don't bury them behind a click), everything
// else groups into one of these three collapsible sections.
const NAV_CATEGORIES: { id: NavCategoryId; labelKey: string; d: string | string[] }[] = [
  {
    id: "market",
    labelKey: "nav.catMarketData",
    // Bar chart — market data at a glance.
    d: ["M5 21V13", "M12 21V7", "M19 21V11"],
  },
  {
    id: "technical",
    labelKey: "nav.catTechnical",
    // Activity/pulse line — technical analysis of price action.
    d: "M3 12h4l3 8 4-16 3 8h4",
  },
  {
    id: "trading",
    labelKey: "nav.catTradingTools",
    // Wrench — tools.
    d: "M14.7 6.3a1 1 0 000 1.4l1.6 1.6a1 1 0 001.4 0l3.77-3.77a6 6 0 01-7.94 7.94l-6.91 6.91a2.12 2.12 0 01-3-3l6.91-6.91a6 6 0 017.94-7.94l-3.76 3.76z",
  },
];

// Old #hash links: the chart page used to be #trade (and before that
// #chart); both still map to section "chart".
// A coin-page section anchor in the address the app opened with
// (/chart/bitcoin#seasonals) — read once at startup, before anything
// rewrites the address.
const INITIAL_COIN_ANCHOR = /^\/chart(\/|$)/.test(window.location.pathname) ? window.location.hash.slice(1) : "";
let initialCoinAnchorUsed = false;

function hashToSection(hash: string): SectionId {
  return (hash === "trade" ? "chart" : hash) as SectionId;
}

// ── SEO URLs ──────────────────────────────────────────────────────────────
// Real paths, no "#" (search engines ignore everything after it): Markets
// (home) is "/", the coin chart page is /chart/<coin-name> (e.g.
// /chart/bitcoin, one indexable page per coin), every other page is
// /<section> (e.g. /heatmap). Old #hash links still work and get rewritten.
const coinSlug = (sym: string): string => {
  const name = COINS.find((c) => c.symbol === sym)?.name ?? sym;
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
};
function slugToCoin(slug: string): string | null {
  const s = decodeURIComponent(slug).toLowerCase();
  const hit = COINS.find((c) => coinSlug(c.symbol) === s || c.symbol.toLowerCase() === s);
  return hit ? hit.symbol : null;
}
// Web: a shared predictions link (/chart/<coin>?predict=1) — remember it
// before routing rewrites the URL; PriceChart opens predictions from it.
if (typeof window !== "undefined" && new URLSearchParams(window.location.search).has("predict")) {
  const m = window.location.pathname.match(/^\/chart\/([^/]+)/);
  const sym = m ? slugToCoin(m[1]) : null;
  if (sym) setPendingPredict(sym);
}
const isSection = (s: string): s is SectionId => NAV_ITEMS.some((n) => n.id === s) || s === "advance-chart";
/** Section + coin from the current URL: an old #hash link wins (so it can
 *  be rewritten), then the path. */
function readLocation(): { section: SectionId | null; coin: string | null } {
  const raw = window.location.hash.slice(1);
  // On a coin page, #news / #technicals / #markets … are section anchors
  // there, not old page links (#markets would otherwise open Markets).
  const onCoinPage = /^\/chart(\/|$)/.test(window.location.pathname);
  if (raw && !(onCoinPage && ["cycles", "news", "technicals", "seasonals", "markets", "fundamentals", "traders"].includes(raw))) {
    const hashSec = hashToSection(raw);
    if (isSection(hashSec)) return { section: hashSec, coin: null };
  }
  const path = window.location.pathname.replace(/\/+$/, "");
  const m = path.match(/^\/chart\/([^/]+)$/);
  if (m) return { section: "chart", coin: slugToCoin(m[1]) };
  // Every page with a price chart takes the coin too: /advance-chart/zcash,
  // /high-frequency-chart/bitcoin … (the bare page path still works).
  const two = path.match(/^\/([^/]+)\/([^/]+)$/);
  if (two) {
    const sec = sectionForSeg(two[1]);
    if (sec && COIN_PATH_PAGES.has(sec)) return { section: sec, coin: slugToCoin(two[2]) };
  }
  return { section: sectionForSeg(path.slice(1)), coin: null };
}
// Pages that chart the selected coin, so their address carries it.
const COIN_PATH_PAGES = new Set<string>(["advance-chart", "candleai", "liqpools", "hfchart", "orderflow", "heatmap"]);
function sectionForSeg(seg: string): SectionId | null {
  if (seg === "chart" || seg === "trade") return "chart";
  // Candle Insights lives at /candleinsights (old /candleai still opens it).
  if (seg === "candleinsights") return "candleai";
  // Liquidation Heatmap lives at /liquidationheatmap (old /heatmap still opens it).
  if (seg === "liquidationheatmap") return "heatmap";
  if (seg === "liquidationpools") return "liqpools";
  if (seg === "macro-liquidity") return "macro";
  // Internal bot dashboard: only routable on the local dev server.
  if (import.meta.env.DEV && seg === "bot-admin") return "botadmin";
  if (seg === "bitcoin-models") return "btcmodels";
  if (seg === "hyperliquid-whales") return "whales";
  if (seg === "high-frequency-chart") return "hfchart";
  // Long/Short Ratio lives at /long-short-ratio (old /positions still opens it).
  if (seg === "long-short-ratio") return "positions";
  if (seg && !seg.includes("/") && isSection(seg)) return seg;
  return null;
}
function pathFor(section: SectionId, coin: string): string {
  const base = basePathFor(section, coin);
  return COIN_PATH_PAGES.has(section) ? `${base}/${coinSlug(coin)}` : base;
}
function basePathFor(section: SectionId, coin: string): string {
  if (section === "markets") return "/";
  if (section === "chart") return `/chart/${coinSlug(coin)}`;
  if (section === "candleai") return "/candleinsights";
  if (section === "heatmap") return "/liquidationheatmap";
  if (section === "liqpools") return "/liquidationpools";
  if (section === "macro") return "/macro-liquidity";
  if (import.meta.env.DEV && section === "botadmin") return "/bot-admin";
  if (section === "btcmodels") return "/bitcoin-models";
  if (section === "whales") return "/hyperliquid-whales";
  if (section === "hfchart") return "/high-frequency-chart";
  if (section === "positions") return "/long-short-ratio";
  return `/${section}`;
}
function urlFor(section: SectionId, coin: string): string {
  return `${pathFor(section, coin)}${window.location.search}`;
}

// Pages that are fully paywalled (BlurGate around the whole page). Tapping
// one of these in the menu without access shows its upgrade promo
// (PaywallPromo) instead of navigating; opening the URL directly still
// lands on the page's own full-page paywall.
// "After sign-in" destination ("section:<id>" or "agent"), in sessionStorage
// so it survives the dashboard remount that signing in causes.
const AFTER_AUTH_KEY = "afterAuthTarget";
const setAfterAuth = (v: string) => { try { sessionStorage.setItem(AFTER_AUTH_KEY, v); } catch { /* storage off */ } };
const takeAfterAuth = (): string | null => {
  try {
    const v = sessionStorage.getItem(AFTER_AUTH_KEY);
    if (v) sessionStorage.removeItem(AFTER_AUTH_KEY);
    return v;
  } catch { return null; }
};

const PAYWALLED_PAGES: Partial<Record<SectionId, { tier: Tier; name: string }>> = {
  candleai: { tier: "pro", name: "Candle Insights" },
  liqpools: { tier: "pro", name: "Liquidation Pools" },
  macro: { tier: "pro", name: "Macro & Liquidity" },
  btcmodels: { tier: "pro", name: "Bitcoin Models" },
  whales: { tier: "pro", name: "Hyperliquid Whales" },
  hfchart: { tier: "pro", name: "High-Frequency Chart" },
  altanalysis: { tier: "pro", name: "Alt Analysis" },
  options: { tier: "pro", name: "Options Analytics" },
  strategyalerts: { tier: "pro", name: "Strategy Alerts" },
};

// Pages that always open for everyone (they aren't Pro/Elite pages
// themselves); anything on them that needs sign-in or a plan is locked in
// place (sectional). Every Pro/Elite page instead never opens — menu or URL
// — and shows its upgrade promo, like Candle Insights.
const ALWAYS_OPEN_PAGES = new Set<SectionId>(["heatmap", "onchain", "marketheatmap", "htf"]);

// Mega footer "Popular charts": [symbol, URL slug, name] — the top of
// public/sitemap.xml, so the footer links what the sitemap lists.
const FOOTER_COINS: [string, string, string][] = [
  ["BTC", "bitcoin", "Bitcoin"], ["ETH", "ethereum", "Ethereum"], ["BNB", "bnb", "BNB"],
  ["XRP", "xrp", "XRP"], ["SOL", "solana", "Solana"], ["TRX", "tron", "TRON"],
  ["DOGE", "dogecoin", "Dogecoin"], ["LINK", "chainlink", "Chainlink"], ["ADA", "cardano", "Cardano"],
  ["XLM", "stellar", "Stellar"], ["LTC", "litecoin", "Litecoin"], ["AVAX", "avalanche", "Avalanche"],
];
const NAV_ITEMS: {
  id: SectionId;
  labelKey: string;
  d: string | string[];
  requiredTier?: Tier;
  hidden?: boolean;
  category?: NavCategoryId;
}[] = [
  {
    // Markets is the home page — first in the nav.
    id: "markets",
    labelKey: "nav.markets",
    d: [
      "M3 12a9 9 0 1 0 18 0 9 9 0 0 0 -18 0",
      "M3.6 9h16.8",
      "M3.6 15h16.8",
      "M11.5 3a17 17 0 0 0 0 18",
      "M12.5 3a17 17 0 0 1 0 18",
    ],
  },
  {
    // "Trade" (nav.chart) — not in the nav any more: each coin's chart
    // opens from Markets (/chart/<coin>). Kept here so the page and its
    // URL stay valid.
    id: "chart",
    labelKey: "nav.chart",
    requiredTier: "pro",
    hidden: true,
    d: [
      "M8 3v4", "M6 7h4v9H6z", "M8 16v5",
      "M16 4v5", "M14 9h4v6h-4z", "M16 15v4",
    ],
  },
  {
    id: "candleai",
    labelKey: "nav.candleai",
    requiredTier: "elite",
    d: ["M3 3v18h18", "M7 7h2v10H7z", "M13 11h2v6h-2z", "M10 13h2v4h-2z"],
  },
  {
    // Yahoo Finance headlines (FinanceNews.tsx) — free, top level in the
    // header and the phone side menu.
    id: "news",
    labelKey: "nav.news",
    d: ["M4 4h13a2 2 0 0 1 2 2v12a2 2 0 0 0 2 2H6a2 2 0 0 1-2-2z", "M19 9h2v9a2 2 0 0 1-2 2", "M8 8h7", "M8 12h7", "M8 16h4"],
  },
  {
    id: "heatmap",
    labelKey: "nav.heatmap",
    requiredTier: "pro",
    category: "market",
    d: ["M3 3h7v7H3z", "M14 3h7v7h-7z", "M3 14h7v7H3z", "M14 14h7v7h-7z"],
  },
  {
    // Pro: hard-edged leverage pools, sweeps, stop checker, live liqs.
    id: "liqpools",
    labelKey: "nav.liqpools",
    requiredTier: "pro",
    category: "market",
    d: ["M3 5h12", "M3 10h18", "M3 15h9", "M3 20h15"],
  },
  {
    // Pro: Fed/global net liquidity vs BTC, regime read, 46 macro series.
    id: "macro",
    labelKey: "nav.macro",
    requiredTier: "pro",
    category: "market",
    d: ["M3 3v18h18", "M7 15c2-4 4-6 6-3s4 1 6-5"],
  },
  {
    // Pro: miner cost model, emission, BTC vs gold, treasuries, CME.
    id: "btcmodels",
    labelKey: "nav.btcmodels",
    requiredTier: "pro",
    category: "market",
    d: ["M3 21h18", "M5 17l4-4 3 3 7-8", "M14 8h5v5"],
  },
  {
    // Pro: 1-second candles, CVD and bot-direction detection.
    id: "hfchart",
    labelKey: "nav.hfchart",
    requiredTier: "pro",
    category: "trading",
    d: "M3 12h3l2-6 3 12 3-9 2 5 2-2h3",
  },
  {
    // Pro: top Hyperliquid accounts' live positions and liq levels.
    id: "whales",
    labelKey: "nav.whales",
    requiredTier: "pro",
    category: "trading",
    d: ["M2 13c0 4 4 7 9 7h3c4 0 8-3 8-8 0-2-1-3-2-3-2 0-2 3-5 3H7c-3 0-5 1-5 1z", "M18 9c0-2 1-4 3-5"],
  },
  {
    id: "onchain",
    labelKey: "nav.onchain",
    requiredTier: "pro",
    category: "market",
    d: "M10 13a5 5 0 007.54.54l3-3a5 5 0 00-7.07-7.07l-1.72 1.71M14 11a5 5 0 00-7.54-.54l-3 3a5 5 0 007.07 7.07l1.71-1.71",
  },
  {
    id: "positions",
    labelKey: "nav.positions",
    category: "trading",
    d: [
      "M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2",
      "M23 21v-2a4 4 0 00-3-3.87",
      "M16 3.13a4 4 0 010 7.75",
      "M9 7a4 4 0 100 8 4 4 0 000-8z",
    ],
  },
  {
    id: "htf",
    labelKey: "nav.htf",
    requiredTier: "pro",
    category: "technical",
    d: ["M3 3v18h18", "M7 7l5 5 5-5", "M7 12l5 5 5-5"],
  },
  { id: "orderflow", labelKey: "nav.orderflow", category: "technical", d: ["M2 12h4l3-9 4 18 3-9h6"] },
  {
    id: "signals",
    labelKey: "nav.signals",
    category: "technical",
    d: ["M12 2l2.4 7.4H22l-6.2 4.5 2.4 7.4L12 17l-6.2 3.9 2.4-7.4L2 9.4h7.6z"],
  },
  {
    id: "fundingbot",
    labelKey: "nav.fundingbot",
    category: "trading",
    d: [
      "M19 5L5 19",
      "M6.5 6.5m-2.5 0a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0 -5 0",
      "M17.5 17.5m-2.5 0a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0 -5 0",
    ],
  },
  {
    id: "riskcalc",
    labelKey: "nav.riskcalc",
    category: "trading",
    d: ["M21 4H8", "M3 4h.01", "M21 12H11", "M3 12h.01", "M21 20H8", "M3 20h.01", "M8 2v4", "M11 10v4", "M8 18v4"],
  },
  {
    id: "marketheatmap",
    labelKey: "nav.marketheatmap",
    requiredTier: "pro",
    category: "market",
    // Uneven rectangles suggesting a treemap — distinct from the equal-
    // quadrant liquidation heatmap icon above.
    d: ["M3 3h10v10H3z", "M15 3h6v5h-6z", "M15 10h6v10h-6z", "M3 15h6v6H3z", "M11 15h4v6h-4z"],
  },
  {
    id: "altanalysis",
    labelKey: "nav.altanalysis",
    requiredTier: "elite",
    category: "technical",
    d: [
      "M8 3v3",
      "M6 6h4v6H6z",
      "M8 12v3",
      "M16 5v2",
      "M14 7h4v7h-4z",
      "M16 14v4",
    ],
  },
  {
    id: "options",
    labelKey: "nav.options",
    requiredTier: "pro",
    category: "market",
    d: [
      "M12 21a9 9 0 1 0 0 -18 9 9 0 0 0 0 18",
      "M12 17a5 5 0 1 0 0 -10 5 5 0 0 0 0 10",
      "M12 13a1 1 0 1 0 0 -2 1 1 0 0 0 0 2",
    ],
  },
  {
    id: "strategyalerts",
    labelKey: "nav.strategyalerts",
    requiredTier: "pro",
    category: "trading",
    d: [
      "M4 15s1 -1 4 -1 5 2 8 2 4 -1 4 -1V3s-1 1 -4 1 -5 -2 -8 -2 -4 1 -4 1z",
      "M4 22V15",
    ],
  },
];

function NavIcon({ d, size = 22 }: { d: string | string[]; size?: number }) {
  const paths = Array.isArray(d) ? d : [d];
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.55"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {paths.map((p, i) => (
        <path key={i} d={p} />
      ))}
    </svg>
  );
}




/** Agent ready demo phone (same script as the About page's): the agent
 *  greets, shows coin shortcuts, you pick SOL, a question types into the
 *  input and sends, the agent "types" then answers word by word with a
 *  SOL · 4h signal card, a follow-up sets an alert — then it loops.
 *  Copy: topNavMega.agent.demo (<b>…</b> bold, <up>…</up> green). */
type DemoTok = { w: string; k: "" | "b" | "up" };
function demoTokens(s: string): DemoTok[] {
  const out: DemoTok[] = [];
  for (const part of s.split(/(<b>.*?<\/b>|<up>.*?<\/up>)/)) {
    if (!part) continue;
    const m = part.match(/^<(b|up)>(.*)<\/\1>$/);
    const k = (m ? m[1] : "") as DemoTok["k"];
    for (const w of (m ? m[2] : part).split(/(?<=\s)/)) if (w) out.push({ w, k });
  }
  return out;
}
function DemoText({ toks, n }: { toks: DemoTok[]; n?: number }) {
  return <>{toks.slice(0, n ?? toks.length).map((t, i) => t.k === "b" ? <b key={i}>{t.w}</b> : t.k === "up" ? <span key={i} className="mar-up">{t.w}</span> : <Fragment key={i}>{t.w}</Fragment>)}</>;
}
type DemoMsg = { id: number; who: "you" | "bot"; toks?: DemoTok[]; n?: number; dots?: boolean; card?: boolean; starter?: boolean };
function AgentPhoneDemo() {
  const { t } = useTranslation();
  const d = (k: string) => t(`topNavMega.agent.demo.${k}`);
  const [msgs, setMsgs] = useState<DemoMsg[]>([]);
  const [field, setField] = useState("");
  const [sendGo, setSendGo] = useState(false);
  const [solTap, setSolTap] = useState(false);
  useEffect(() => {
    let dead = false;
    let uid = 0;
    const sleep = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms));
    const push = (m: Omit<DemoMsg, "id">) => { const id = ++uid; setMsgs((a) => [...a, { ...m, id }]); return id; };
    const patch = (id: number, p: Partial<DemoMsg>) => setMsgs((a) => a.map((m) => (m.id === id ? { ...m, ...p } : m)));
    const stream = async (id: number, toks: DemoTok[]) => {
      patch(id, { dots: false, toks, n: 0 });
      for (let i = 1; i <= toks.length && !dead; i++) { patch(id, { n: i }); await sleep(55); }
    };
    const typeIn = async (s: string) => {
      for (let i = 1; i <= s.length && !dead; i++) { setField(s.slice(0, i)); await sleep(38 + Math.random() * 40); }
      await sleep(350); setSendGo(true); await sleep(180); setSendGo(false); setField("");
    };
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const greet = demoTokens(d("greet"));
    const script: { you?: string; bot?: DemoTok[]; card?: boolean }[] = [
      { you: d("you1") },
      { bot: demoTokens(`${d("bot1")} ${d("tail1")}`), card: true },
      { you: d("you2") },
      { bot: demoTokens(d("bot2")) },
    ];
    if (reduce) {
      setMsgs([{ id: 1, who: "bot", toks: greet }, { id: 2, who: "bot", starter: true },
        ...script.map((s, i) => ({ id: i + 3, who: (s.you ? "you" : "bot") as "you" | "bot", toks: s.you ? demoTokens(s.you) : s.bot, card: s.card }))]);
      return;
    }
    (async () => {
      while (!dead) {
        setMsgs([]); setField(""); setSolTap(false);
        await sleep(600); if (dead) return;
        const hi = push({ who: "bot", dots: true });
        await sleep(900); if (dead) return;
        await stream(hi, greet); await sleep(300); if (dead) return;
        push({ who: "bot", starter: true });
        await sleep(2400); if (dead) return;
        setSolTap(true); await sleep(500);
        for (const s of script) {
          if (dead) return;
          if (s.you) { await typeIn(s.you); push({ who: "you", toks: demoTokens(s.you) }); await sleep(450); continue; }
          const id = push({ who: "bot", dots: true });
          await sleep(1300); if (dead) return;
          await stream(id, s.bot!);
          if (s.card) { await sleep(300); patch(id, { card: true }); }
          await sleep(1400);
        }
        await sleep(4000);
      }
    })();
    return () => { dead = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t]);
  const coins: [string, string, string, boolean][] = [["₿", "#f7931a", "BTC", false], ["Ξ", "#627eea", "ETH", true], ["S", "#9945ff", "SOL", true], ["X", "#23292f", "XRP", false]];
  return (
    <span className="mar-phone" aria-hidden="true">
      <span className="mar">
        <span className="mar-top"><span className="mar-name"><i />Agent ready</span><span className="mar-menu">{d("menu")}</span><span className="mar-x">×</span></span>
        <span className="mar-cash"><span>{d("cash")}</span><b>$10,000</b></span>
        <span className="mar-chat">
          {msgs.map((m) => m.starter ? (
            <span key={m.id} className="mar-start">
              <span className="mar-tabs"><b>{d("tabCap")}</b><span>{d("tabGain")}</span></span>
              <span className="mar-hint">{d("hint")}</span>
              <span className="mar-coins">
                {coins.map(([g, bg, sym]) => (
                  <span key={sym} className={sym === "SOL" && solTap ? "tap" : undefined}><i style={{ background: bg }}>{g}</i>{sym}</span>
                ))}
              </span>
            </span>
          ) : (
            <span key={m.id} className={`mar-msg mar-msg--${m.who}${m.dots ? " mar-dots" : ""}`}>
              {m.dots ? (<><i /><i /><i /></>) : m.toks && <DemoText toks={m.toks} n={m.n} />}
              {m.card && (
                <span className="mar-card">
                  <span className="mar-card-top"><span>SOL · 4h</span><span className="mar-buy">{d("buy")}</span></span>
                  <svg viewBox="0 0 200 44" preserveAspectRatio="none"><path className="mar-area" d="M0,34 L18,31 L34,33 L52,27 L70,29 L88,22 L104,24 L122,17 L140,19 L158,12 L176,14 L200,6 L200,44 L0,44 Z" /><path className="mar-inv" d="M0,38 L200,38" /><path className="mar-line" d="M0,34 L18,31 L34,33 L52,27 L70,29 L88,22 L104,24 L122,17 L140,19 L158,12 L176,14 L200,6" /></svg>
                  <span className="mar-card-foot"><span>{d("invalidation")}</span><span className="mar-up">{d("check")}</span></span>
                </span>
              )}
            </span>
          ))}
        </span>
        <span className="mar-input">
          <span className="mar-field">{field ? (<>{field}<span className="mar-caret" /></>) : <span className="mar-ph">{d("placeholder")}</span>}</span>
          <svg className="mar-mic" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="9" y="2" width="6" height="12" rx="3" />
            <path d="M5 10a7 7 0 0 0 14 0" />
            <path d="M12 17v4" />
          </svg>
          <span className={`mar-send${sendGo ? " go" : ""}`}>↑</span>
        </span>
      </span>
    </span>
  );
}

const COIN_ICONS: Record<string, string> = {
  BTC: "₿",
  ETH: "Ξ",
  XRP: "◈",
  SOL: "◎",
  BNB: "⬡",
  SUI: "⬟",
  DOGE: "Ð",
  ADA: "₳",
  NEAR: "Ⓝ",
  RENDER: "⬡",
  ZEC: "ⓩ",
};

// Real brand colors for the coins most people would actually recognize by
// color (BTC's orange, ETH's slate-blue, etc.) — curating all 257 COINS by
// hand isn't practical, so everything else falls through to a deterministic
// hash-to-hue color below instead of the flat single-color circle every
// coin previously shared. Same color every render for a given symbol
// either way, just not necessarily brand-accurate for the long tail.
const COIN_BRAND_COLORS: Record<string, string> = {
  BTC: "#f7931a", ETH: "#627eea", BNB: "#f3ba2f", XRP: "#23292f", SOL: "#14f195",
  ADA: "#0033ad", DOGE: "#c2a633", TRX: "#ff0013", LTC: "#345d9d", BCH: "#8dc351",
  LINK: "#2a5ada", AVAX: "#e84142", DOT: "#e6007a", ATOM: "#2e3148", UNI: "#ff007a",
  XLM: "#000000", SUI: "#4da2ff", NEAR: "#00ec97", SHIB: "#ffa409", PEPE: "#3fa03f",
  AAVE: "#b6509e", ETC: "#328332", TON: "#0098ea", HBAR: "#000000", ICP: "#f15a24",
};
function coinAvatarColor(symbol: string): string {
  if (COIN_BRAND_COLORS[symbol]) return COIN_BRAND_COLORS[symbol];
  let hash = 0;
  for (let i = 0; i < symbol.length; i++) hash = (hash * 31 + symbol.charCodeAt(i)) | 0;
  const hue = Math.abs(hash) % 360;
  return `hsl(${hue}, 62%, 45%)`;
}

const RECENT_COINS_KEY = "recentCoinSearches";
const MAX_RECENT_COINS = 6;

function loadRecentCoins(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_COINS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch { return []; }
}

function addRecentCoin(symbol: string): string[] {
  try {
    const next = [symbol, ...loadRecentCoins().filter((s) => s !== symbol)].slice(0, MAX_RECENT_COINS);
    localStorage.setItem(RECENT_COINS_KEY, JSON.stringify(next));
    return next;
  } catch {
    return loadRecentCoins();
  }
}

// Desktop coin-picker's star column (coinPickerTableContent below) — no
// cap on count, unlike recentCoins' MAX_RECENT_COINS, since this is a
// deliberate user choice to pin a coin, not an auto-tracked history.
const STARRED_COINS_KEY = "starredCoinPicks";

function loadStarredCoins(): string[] {
  try {
    const raw = localStorage.getItem(STARRED_COINS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function toggleStarredCoin(symbol: string): string[] {
  try {
    const cur = loadStarredCoins();
    const next = cur.includes(symbol) ? cur.filter((s) => s !== symbol) : [symbol, ...cur];
    localStorage.setItem(STARRED_COINS_KEY, JSON.stringify(next));
    return next;
  } catch {
    return loadStarredCoins();
  }
}

/* ── Authenticated dashboard — only mounts when user is logged in ── */
interface DashboardProps {
  /** Opens the sign-in window; "login" / "signup" pick its first screen. */
  onOpenAuth: (view?: "login" | "signup") => void;
  onOpenUpgrade: () => void;
  theme: "dark" | "light";
  setTheme: (t: "dark" | "light" | "system") => void;
}

/** Widths that use the phone menu (hamburger drawer, no side rail): phones,
 *  plus touch screens up to 960px (iPhone Duo unfolded sideways). Same query
 *  as the phone-menu block in App.css. */
const PHONE_MENU_MQ = "(max-width: 640px), (max-width: 960px) and (hover: none) and (pointer: coarse)";

function AppDashboard({
  onOpenAuth,
  onOpenUpgrade,
  theme,
  setTheme,
}: DashboardProps) {
  const { t, i18n } = useTranslation();
  const [activeSection, setActiveSection] = useState<SectionId>(() => {
    // /chart/<coin> or a #hash ("advance-chart" has no NAV_ITEMS entry but
    // is still reachable). Default landing is Markets (the home page).
    return readLocation().section ?? "markets";
  });
  // Tapping Agent Ready while locked (non-elite) opens this instead of the
  // generic onOpenUpgrade — see the render block below, near TradingAgent.
  const [showEliteUpsell, setShowEliteUpsell] = useState(false);
  // Agent Ready gate (floating trigger, mobile nav button, any
  // "open-trading-agent" dispatch): signed out → sign in / sign up;
  // signed in without Elite → Elite upsell. Elite users never hit this.
  // Signed out → sign in first, then (once the plan has loaded) open Agent
  // ready for Elite, or the Elite plan screen for everyone else.
  const agentGate = () => {
    if (!user) { setAfterAuth("agent"); onOpenAuth(); }
    else setShowEliteUpsell(true);
  };
  // (The "after sign-in" follow-up lives below, after useAuth().)
  // Badge count shown on FloatingNavBar's Notifications icon — kept in
  // sync by NotificationsCenter itself (mount-time fetch, and again
  // whenever something there changes it) via onUnreadCountChange, rather
  // than this component owning its own fetch too.
  const [notificationsCenterOpen, setNotificationsCenterOpen] = useState(false);
  // Desktop: where the notifications dropdown hangs (under its bell icon).
  const [notifAnchor, setNotifAnchor] = useState<{ top: number; right: number; arrow?: number } | null>(null);
  const [unreadNotifCount, setUnreadNotifCount] = useState(0);
  // Mirrors TradingAgent's own internal `unread` state (dispatched via a
  // plain event, same convention as the rest of this cross-component
  // signaling) so FloatingNavBar's raised Agent button can show the same
  // dot its desktop trigger does, without lifting that state up here.
  const [agentUnread, setAgentUnread] = useState(false);
  useEffect(() => {
    const onUnreadChange = (e: Event) => {
      setAgentUnread(!!(e as CustomEvent<{ unread: boolean }>).detail?.unread);
    };
    window.addEventListener("trading-agent-unread-change", onUnreadChange);
    return () => window.removeEventListener("trading-agent-unread-change", onUnreadChange);
  }, []);
  // Mirrors BuySignals' own internal `open` state, same reason/convention
  // as agentUnread above — lets FloatingNavBar's Signals icon drop its
  // active state the moment the panel actually closes.
  const [signalsOpen, setSignalsOpen] = useState(false);
  useEffect(() => {
    const onOpenChange = (e: Event) => {
      setSignalsOpen(!!(e as CustomEvent<{ open: boolean }>).detail?.open);
    };
    window.addEventListener("buy-signals-open-change", onOpenChange);
    return () => window.removeEventListener("buy-signals-open-change", onOpenChange);
  }, []);
  // CandleWatcher stays mounted (display:none, not unmounted) once first
  // opened so its chart state/zoom/drawings survive switching away and
  // back — but deferring that first mount until actually visited (instead
  // of unconditionally, as before) means its ~4000-line chunk isn't
  // fetched on every app load for users who never open this section.
  const [candleAIVisited, setCandleAIVisited] = useState(() => activeSection === "candleai");
  // Markets coins table → "Analyze": the coin whose Candle Insights runs in
  // a sheet over the page (Elite), or null when closed.
  const [analyzeSheetCoin, setAnalyzeSheetCoin] = useState<string | null>(null);
  // That sheet's chart legend (O/H/L/C), shown under its title on scroll.
  const [analyzeLegend, setAnalyzeLegend] = useState<CwLegend | null>(null);
  useEffect(() => { setAnalyzeLegend(null); }, [analyzeSheetCoin]);
  useEffect(() => {
    if (activeSection === "candleai") setCandleAIVisited(true);
  }, [activeSection]);
  // Nav accordion — which of the three collapsible categories is open.
  // Defaults to whichever one contains the current section (so landing on
  // e.g. #onchain opens Market Data automatically); all closed
  // otherwise (e.g. landing on Chart/Candle AI) — manually toggling a
  // category (see the nav item's onClick below) still behaves as a
  // single-category accordion regardless of this default.
  const [openNavCategory, setOpenNavCategory] = useState<NavCategoryId | null>(
    () => NAV_ITEMS.find((n) => n.id === activeSection)?.category ?? null,
  );
  // That initializer only ever ran once, on mount — a LATER activeSection
  // change (e.g. the trading agent's navigateTo jumping straight to
  // "heatmap") left whichever category was open at mount untouched, so
  // the newly-active item's highlight landed inside a still-collapsed
  // accordion panel the user couldn't see at all. Re-applies the same
  // "open the category this section lives in" rule on every real section
  // change instead of just the first one; a manual category toggle click
  // doesn't go through this (it sets openNavCategory directly, not
  // activeSection), so it isn't fought by this effect.
  useEffect(() => {
    const category = NAV_ITEMS.find((n) => n.id === activeSection)?.category;
    if (category) setOpenNavCategory(category);
  }, [activeSection]);
  // Same convention as CoinChat.tsx's own useIsDesktop — desktop web
  // relocates the account menu into .top-nav-bar instead of the nav drawer.
  // Touch screens up to 960px (e.g. iPhone Duo unfolded sideways) also get
  // the phone menu — same query as the phone-menu block in App.css.
  const [isDesktopWidth, setIsDesktopWidth] = useState(() => !window.matchMedia(PHONE_MENU_MQ).matches);
  useEffect(() => {
    const mql = window.matchMedia(PHONE_MENU_MQ);
    const handler = (e: MediaQueryListEvent) => setIsDesktopWidth(!e.matches);
    mql.addEventListener("change", handler);
    return () => mql.removeEventListener("change", handler);
  }, []);
  // Wider than the tablet tier (641-960px, still the two-panel stacked
  // chart+order-book layout) — full desktop gets Chart/Order Book tabs
  // just like phones, freeing up the right side for an always-visible
  // Daily Brief sidebar (.db-page, DailyBrief.css) instead of a floating
  // sheet. See the matching `min-width: 961px` block in App.css.
  const [isWideDesktop, setIsWideDesktop] = useState(() => window.matchMedia("(min-width: 961px)").matches);
  useEffect(() => {
    const mql = window.matchMedia("(min-width: 961px)");
    const handler = (e: MediaQueryListEvent) => setIsWideDesktop(e.matches);
    mql.addEventListener("change", handler);
    return () => mql.removeEventListener("change", handler);
  }, []);
  // 961–1149px (iPad 13" portrait, narrow desktop windows): too narrow for
  // the chart page's three columns — the chart ran under the Paper Trading
  // column. There the left coin-info column becomes a "Statistics" tab /
  // section under the chart, and its price + stats show in the chart
  // header. Wider and narrower layouts are unchanged.
  const MID_WIDE = "(min-width: 961px) and (max-width: 1149px)";
  const [isMidWide, setIsMidWide] = useState(() => window.matchMedia(MID_WIDE).matches);
  // Wider than a phone (iPad mini / Duo unfolded): the phone menu stays,
  // but the coin page shows its full tab row instead of just "More ▾"
  // (the chart there has no Chart / Order Book / Trades row to sit in).
  const [isTabletWide, setIsTabletWide] = useState(() => window.matchMedia("(min-width: 641px)").matches);
  useEffect(() => {
    const mql = window.matchMedia("(min-width: 641px)");
    const handler = (e: MediaQueryListEvent) => setIsTabletWide(e.matches);
    mql.addEventListener("change", handler);
    return () => mql.removeEventListener("change", handler);
  }, []);
  useEffect(() => {
    const mql = window.matchMedia(MID_WIDE);
    const handler = (e: MediaQueryListEvent) => setIsMidWide(e.matches);
    mql.addEventListener("change", handler);
    return () => mql.removeEventListener("change", handler);
  }, []);
  // Coin page, large desktops (website): extra coin charts beside the main
  // one — 1 extra from 1600px, 2 from 1900px. Saved coins persist; ones
  // that don't fit the current width just aren't shown.
  const [maxExtraCharts, setMaxExtraCharts] = useState(() =>
    Capacitor.isNativePlatform() ? 0 : window.matchMedia("(min-width: 1900px)").matches ? 2 : window.matchMedia("(min-width: 1600px)").matches ? 1 : 0);
  useEffect(() => {
    if (Capacitor.isNativePlatform()) return;
    const a = window.matchMedia("(min-width: 1600px)");
    const b = window.matchMedia("(min-width: 1900px)");
    const upd = () => setMaxExtraCharts(b.matches ? 2 : a.matches ? 1 : 0);
    a.addEventListener("change", upd); b.addEventListener("change", upd);
    return () => { a.removeEventListener("change", upd); b.removeEventListener("change", upd); };
  }, []);
  const [extraChartCoins, setExtraChartCoins] = useState<string[]>(() => {
    try { const v = JSON.parse(localStorage.getItem("extraChartCoins") ?? "[]"); return Array.isArray(v) ? v.filter((s) => typeof s === "string").slice(0, 5) : []; } catch { return []; }
  });
  useEffect(() => {
    try { localStorage.setItem("extraChartCoins", JSON.stringify(extraChartCoins)); } catch { /* ignore */ }
  }, [extraChartCoins]);
  // Advance Chart (desktop website): 1, 2 or 4 charts. The main chart keeps
  // all its tools; the others are light ExtraCoinCharts (own coin/interval).
  const [advLayout, setAdvLayout] = useState<1 | 2 | 4>(() => {
    try { const v = Number(localStorage.getItem("advChartLayout")); return v === 2 || v === 4 ? v : 1; } catch { return 1; }
  });
  const [advCoins, setAdvCoins] = useState<string[]>(() => {
    try {
      const v = JSON.parse(localStorage.getItem("advChartCoins") ?? "null");
      if (Array.isArray(v) && v.length === 3 && v.every((s) => typeof s === "string")) return v;
    } catch { /* ignore */ }
    return ["ETH", "SOL", "BNB"];
  });
  useEffect(() => {
    try { localStorage.setItem("advChartLayout", String(advLayout)); localStorage.setItem("advChartCoins", JSON.stringify(advCoins)); } catch { /* ignore */ }
  }, [advLayout, advCoins]);
  // Coin picker opened from an extra chart: where the picked coin goes
  // (instead of switching the page's coin).
  const pickerTargetRef = useRef<((symbol: string) => void) | null>(null);
  // Drag-to-reorder in the multi-chart view: -1 = the main chart, 0.. =
  // extra chart slots. Dropping one on another swaps them.
  const [chartDrag, setChartDrag] = useState<{ from: number; over: number | null } | null>(null);
  // Each extra chart's own interval + indicators are saved per slot — swap
  // those too so they travel with the chart.
  const swapSlotPrefs = (a: number, b: number) => {
    for (const key of [(i: number) => `extraChartInterval:${i}`, (i: number) => `chartIndicatorsV1:extra-chart:${i}`]) {
      try {
        const va = localStorage.getItem(key(a)), vb = localStorage.getItem(key(b));
        if (vb == null) localStorage.removeItem(key(a)); else localStorage.setItem(key(a), vb);
        if (va == null) localStorage.removeItem(key(b)); else localStorage.setItem(key(b), va);
      } catch { /* ignore */ }
    }
  };
  // Signed-out "+ Add chart" click: a small "log in first" warning, which
  // hides itself after a few seconds.
  const [addChartWarn, setAddChartWarn] = useState<null | "login" | "upgrade">(null);
  useEffect(() => {
    if (!addChartWarn) return;
    const id = window.setTimeout(() => setAddChartWarn(null), 5000);
    return () => window.clearTimeout(id);
  }, [addChartWarn]);
  const [notificationsEnabled, setNotificationsEnabled] = useNotificationsEnabled();
  // The only switch that mutes alerts is the (hidden) Focus button, so a
  // "muted" left over from when it was visible would silence price toasts,
  // whale and price alerts for good with no way back. Unmute while hidden.
  useEffect(() => {
    if (!SHOW_FOCUS_BUTTON && !notificationsEnabled) setNotificationsEnabled(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [showOnboarding, setShowOnboarding] = useState(false);
  // showWhatsNew (the read) dropped — only its setter is still called below
  // (the 3s-delay trigger), since the card itself is commented out/paused.
  const [, setShowWhatsNew] = useState(false);
  const onboardingCheckedRef = useRef(false);
  // Defaults closed — a brand-new visitor with no stored preference yet
  // was getting the chat panel open on their very first load, since this
  // used to default to open unless explicitly told "false".
  const [showCoinChat, setShowCoinChat] = useState(
    () => localStorage.getItem("coinchat-visible") === "true",
  );
  useEffect(() => {
    localStorage.setItem("coinchat-visible", String(showCoinChat));
  }, [showCoinChat]);
  // Hides Watchlist/Top Movers/Daily Brief so the chart is the only thing
  // on screen. Persisted the same way as every other rail preference here.
  // Controlled by the header's own Focus button (mch-focus-btn below) —
  // the old separate sidebar rail button for this was removed as a
  // redundant second entry point once that button did everything it did.
  // Focus button is hidden for now (SHOW_FOCUS_BUTTON) — while it is,
  // Focus mode always starts off so nobody gets stuck with alerts muted
  // and no way to turn it back on.
  const [distractionFree, setDistractionFree] = useState(
    () => SHOW_FOCUS_BUTTON && localStorage.getItem("distraction-free") === "true",
  );
  useEffect(() => {
    localStorage.setItem("distraction-free", String(distractionFree));
  }, [distractionFree]);
  // Self-dismissing confirmation — the button itself has no label
  // anymore (icon-only), so turning Focus ON needs some other feedback
  // that it actually did something, same as any mute toggle with no
  // persistent visible state nearby. Only shown turning ON, not off —
  // off is "back to normal," nothing worth announcing.
  const [focusToast, setFocusToast] = useState(false);
  const focusToastTimerRef = useRef<number | null>(null);
  // Single combined control — mutes all alerts AND hides the
  // distraction-free panels together, not just one or the other.
  const toggleFocusMode = useCallback(() => {
    setDistractionFree((v) => {
      const next = !v;
      setNotificationsEnabled(!next);
      if (next) {
        setFocusToast(true);
        if (focusToastTimerRef.current) window.clearTimeout(focusToastTimerRef.current);
        focusToastTimerRef.current = window.setTimeout(() => setFocusToast(false), 2500);
      } else {
        setFocusToast(false);
      }
      return next;
    });
  }, []);
  // Desktop-only: stretches the floating dock to near full viewport height
  // instead of its usual capped 640px. Not persisted — always starts
  // collapsed, same as every other transient UI toggle in this file.
  const [chatExpanded, setChatExpanded] = useState(false);

  // A /chart/<coin> URL picks the coin; otherwise the last one used.
  const [coin, setCoin] = useState<CoinSymbol>(
    () => (readLocation().coin as CoinSymbol) || (localStorage.getItem("coin") as CoinSymbol) || "BTC",
  );

  useEffect(() => {
    localStorage.setItem("coin", coin);
  }, [coin]);

  // Every coin tap in the app (Markets, movers, search, notifications…)
  // goes through here. Coins the chart has no data for show the "coming
  // soon" sheet instead of opening an empty chart. Returns true if opened.
  const [unavailableCoin, setUnavailableCoin] = useState<string | null>(null);
  const openChartCoin = (symbol: string, opts: { recent?: boolean; navigate?: boolean } = {}): boolean => {
    const sym = String(symbol || "").toUpperCase();
    if (!SUPPORTED_CHART_COINS.has(sym)) {
      setUnavailableCoin(sym || t("appShell.thisCoin"));
      return false;
    }
    setCoin(sym as CoinSymbol);
    clearCandleCache();
    if (opts.recent) setRecentCoins(addRecentCoin(sym));
    if (opts.navigate) setActiveSection("chart");
    return true;
  };
  // Stable version for the Markets stories carousel (its panel list is
  // memoized on this callback).
  const openChartCoinRef = useRef(openChartCoin);
  openChartCoinRef.current = openChartCoin;
  const openStoryCoin = useCallback((s: string) => { openChartCoinRef.current(s, { recent: true, navigate: true }); }, []);
  // Set once openMobileSearch is defined (further down); used by the widget link.
  const openMobileSearchRef = useRef<() => void>(() => {});
  // iOS app: a shared coinhintz.io/chart/<coin> link (Universal Link — see
  // public/.well-known/apple-app-site-association) opens the app here; go
  // straight to that coin's chart.
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    const sub = CapacitorApp.addListener("appUrlOpen", ({ url }) => {
      let u: URL;
      try { u = new URL(url); } catch { return; }
      // Home Screen widget's search bar: io.coinhintz.app://search. (Wait a
      // beat on a cold start so the header the search opens from exists.)
      if (u.protocol === "io.coinhintz.app:" && u.hostname === "search") {
        window.setTimeout(() => openMobileSearchRef.current(), 350);
        return;
      }
      // Agent ready widget: io.coinhintz.app://agent[?q=<question>]. Kept
      // in sessionStorage until auth + plan have loaded (cold start), then
      // handled by the "widget-agent-request" effect below.
      if (u.protocol === "io.coinhintz.app:" && u.hostname === "agent") {
        const q = (u.searchParams.get("q") ?? "").trim().slice(0, 500);
        try { sessionStorage.setItem("coinhintz.widgetAgent", JSON.stringify({ q, t: Date.now() })); } catch { /* private mode */ }
        window.dispatchEvent(new CustomEvent("widget-agent-request"));
        return;
      }
      // Home Screen widget tap: io.coinhintz.app://chart/<coin id>.
      if (u.protocol === "io.coinhintz.app:" && u.hostname === "chart") {
        const id = decodeURIComponent(u.pathname.replace(/^\/+|\/+$/g, ""));
        const sym = CATALOG.find((c) => c.id === id)?.symbol ?? (id ? id.toUpperCase() : "");
        if (sym) openChartCoinRef.current(sym, { recent: true, navigate: true });
        return;
      }
      if (!/(^|\.)coinhintz\.io$/i.test(u.hostname)) return;
      const m = u.pathname.replace(/\/+$/, "").match(/^\/chart\/([^/]+)$/);
      const sym = m ? slugToCoin(m[1]) : null;
      if (sym && u.searchParams.has("predict")) setPendingPredict(sym);
      if (sym) openChartCoinRef.current(sym, { recent: true, navigate: true });
    });
    return () => { sub.then((s) => s.remove()); };
  }, []);

  // Follows the selected coin (not hardcoded to BTC) so the toast is
  // relevant to whatever chart is actually open.
  const { alert: btcMoveAlert, dismiss: dismissBtcAlert } = useBtcMoveAlert(coin);
  useZecStepSound();
  // Whale transfers share the price toast (Whale Activity switch in
  // Notification Settings). A price move shows first; whales wait behind it.
  const [whaleAlertsOn] = useWhaleAlertsEnabled();
  // Signed-in users only — whale alerts never pop up for signed-out visitors.
  const { user: whaleUser } = useAuth();
  // Logs whale transfers for Notifications → Whale alerts (no toast).
  useWhaleToast(!!whaleUser && notificationsEnabled && whaleAlertsOn);

  // Tapping a coin-mention push (pushNotifications.ts) jumps straight to
  // that comment: switch to its coin, open the chart + chat dock, and
  // hand the comment id down to CoinChat so it can scroll to/flash it.
  // Cleared via CoinChat's onHighlightDone callback once it's actually
  // been shown (or definitively can't be) rather than a fixed timer — the
  // target comment can need an extra network round-trip that a guessed
  // timeout would race against, especially on a cold app launch.
  const [highlightCommentId, setHighlightCommentId] = useState<number | null>(null);
  useEffect(() => {
    const applyCoinMention = (detail: { coin: string; commentId: number }) => {
      if (!openChartCoin(detail.coin, { navigate: true })) return;
      setShowCoinChat(true);
      setHighlightCommentId(detail.commentId);
    };
    // A notification tap on a fully-killed app fires pushNotifications.ts's
    // listener (and thus this event) as soon as auth resolves — which is
    // before AppGate's boot screen (auth resolve + a hard-coded minimum 1s
    // delay, see AppGate below) finishes and mounts this component. A plain
    // dispatchEvent with nobody listening yet is just lost, so check for
    // one that already arrived before this listener existed too.
    const pending = consumePendingCoinMention();
    if (pending) applyCoinMention(pending);
    const onOpenCoinMention = (e: Event) => {
      const detail = (e as CustomEvent<{ coin: string; commentId: number }>).detail;
      if (detail) applyCoinMention(detail);
    };
    window.addEventListener("open-coin-mention", onOpenCoinMention);
    return () => window.removeEventListener("open-coin-mention", onOpenCoinMention);
  }, []);
  useEffect(() => {
    // StrategyAlerts.tsx has its own listener for the same event to switch
    // to its "My Strategies" tab — this one just navigates to the section.
    const onOpenStrategyAlert = () => setActiveSection("strategyalerts");
    window.addEventListener("open-strategy-alert", onOpenStrategyAlert);
    return () => window.removeEventListener("open-strategy-alert", onOpenStrategyAlert);
  }, []);
  useEffect(() => {
    // Tapping a price-alert push/notification jumps to that coin's chart —
    // there's no dedicated price-alert page, the chart itself is "the
    // subject." Dispatched by routeNotificationTap (src/utils/
    // notificationRouting.ts) for type "price_alert".
    const onOpenPriceAlert = (e: Event) => {
      const detail = (e as CustomEvent<{ coin?: string }>).detail;
      if (!detail?.coin) return;
      openChartCoin(detail.coin, { navigate: true });
    };
    window.addEventListener("open-price-alert", onOpenPriceAlert);
    return () => window.removeEventListener("open-price-alert", onOpenPriceAlert);
  }, []);
  useEffect(() => {
    // No-op on native (isWebPushAvailable() gates the actual subscription),
    // but safe/cheap to register unconditionally — just a message listener.
    initWebPushMessageRouting();
  }, []);
  useEffect(() => {
    // Optimistic +1 the instant a push lands in the foreground (same event
    // PushToast.tsx reacts to) — the edge function logs the real row around
    // the same time, so this just avoids the badge lagging a full refetch.
    // NotificationsCenter resyncs to the true count whenever it's opened.
    const onPushToast = () => setUnreadNotifCount((n) => n + 1);
    window.addEventListener("push-toast", onPushToast);
    return () => window.removeEventListener("push-toast", onPushToast);
  }, []);
  useEffect(() => {
    window.scrollTo(0, 0);
  }, []);

  const [btcData, setBtcData] = useState<Partial<BTCData> | null>(() => {
    try {
      const storedCoin = (localStorage.getItem("coin") as CoinSymbol) || "BTC";
      const raw = localStorage.getItem(`btcData_${storedCoin}`);
      return raw ? (JSON.parse(raw) as Partial<BTCData>) : null;
    } catch {
      return null;
    }
  });
  // Global (all-exchange) stats for the selected coin: open interest,
  // funding, long/short (Coinalyze) and 24h volume (CoinPaprika). Refreshed
  // every minute; the stats row falls back to single-venue values until loaded.
  const [globalDerivs, setGlobalDerivs] = useState<GlobalDerivs | null>(null);
  const [globalVol, setGlobalVol] = useState<number | null>(null);
  useEffect(() => {
    let alive = true;
    setGlobalDerivs(null);
    setGlobalVol(null);
    const load = () => {
      getGlobalDerivs(coin).then((v) => { if (alive) setGlobalDerivs(v); }).catch(() => {});
      getCoinRow(coin)
        .then((r) => { if (alive) setGlobalVol(r?.total_volume ?? null); })
        .catch(() => {});
    };
    load();
    const id = window.setInterval(load, 60_000);
    return () => { alive = false; window.clearInterval(id); };
  }, [coin]);
  const [loading, setLoading] = useState(() => {
    try {
      const storedCoin = (localStorage.getItem("coin") as CoinSymbol) || "BTC";
      return !localStorage.getItem(`btcData_${storedCoin}`);
    } catch {
      return true;
    }
  });
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [refreshTrigger, setRefreshTrigger] = useState(0);
  const [positions, setPositions] = useState<Position[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("portfolioPositions_v1") ?? "null");
      if (Array.isArray(saved) && saved.length > 0) return saved;
    } catch { /* ignore malformed data */ }

    // Migrate the old single-coin (BTC-only) amount/cost fields, if present.
    const legacyAmount = localStorage.getItem("btcAmount");
    if (legacyAmount && Number(legacyAmount) > 0) {
      const legacySymbol = localStorage.getItem("coin") || "BTC";
      const meta = CATALOG.find(c => c.symbol === legacySymbol);
      return [{
        id: makePositionId(),
        catalogId: meta?.id ?? "bitcoin",
        amount: legacyAmount,
        cost: localStorage.getItem("btcCost") || "0",
      }];
    }
    return [{ id: makePositionId(), catalogId: "bitcoin", amount: "0", cost: "0" }];
  });
  const btcDataRef = useRef<Partial<BTCData> | null>(null);
  const [livePrice, setLivePrice] = useState<number | null>(null);
  const [priceTicker, setPriceTicker] = useState(false);
  const [tickerFlash, setTickerFlash] = useState<"up" | "down" | null>(null);
  const [tickerMuted, setTickerMuted] = useState(true);
  const [rockets, setRockets] = useState<
    { id: number; dir: "up" | "down"; x: number }[]
  >([]);
  const prevTickerPrice = useRef<number | null>(null);
  const coinBtnClickTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tickerOpenPrice = useRef<number | null>(null);
  const tickerLastMilestone = useRef<number | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const { pipWindow, isSupported: pipSupported, requestPip, closePip } = usePictureInPictureWindow();

  useEffect(() => {
    btcDataRef.current = btcData;
  }, [btcData]);

  // 1-second live price from Binance public ticker
  useEffect(() => {
    const BINANCE_SYM: Record<string, string> = {
      BTC: "BTCUSDT",
      ETH: "ETHUSDT",
      XRP: "XRPUSDT",
      SOL: "SOLUSDT",
      DOGE: "DOGEUSDT",
      ADA: "ADAUSDT",
      SUI: "SUIUSDT",
      BNB: "BNBUSDT",
      NEAR: "NEARUSDT",
      RENDER: "RENDERUSDT",
      ZEC: "ZECUSDT",
    };
    const sym = BINANCE_SYM[coin] ?? `${coin}USDT`;
    let cancelled = false;
    const poll = async () => {
      try {
        const d = await fetchBn(`/api/v3/ticker/price?symbol=${sym}`);
        const parsed = parseFloat(d.price);
        // Never store NaN — {livePrice && <JSX/>} below treats NaN as
        // falsy like any other falsy value, but unlike null/false/undefined,
        // React renders a bare NaN as the literal text "NaN" instead of
        // skipping it, so a malformed response would show broken text
        // instead of just leaving the last good price on screen.
        if (!cancelled && Number.isFinite(parsed)) setLivePrice(parsed);
      } catch {
        /* ignore — includes an active Binance ban, handled by the circuit
           breaker in fetchBn, which skips the network call entirely */
      }
    };
    poll();
    // Dev runs this same effect through hot-reloads/StrictMode remounts on
    // top of every other chart/watchlist poll hitting the same rate limit —
    // a slower cadence locally meaningfully cuts total request volume
    // without changing the real-time feel users get in production.
    const id = setInterval(poll, import.meta.env.DEV ? 5000 : 1000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [coin]);
  useEffect(() => {
    if (!priceTicker || livePrice === null) return;
    const prev = prevTickerPrice.current;
    if (prev !== null && prev !== livePrice) {
      setTickerFlash(livePrice > prev ? "up" : "down");
      const t = setTimeout(() => setTickerFlash(null), 600);
      return () => clearTimeout(t);
    }
    prevTickerPrice.current = livePrice;
  }, [livePrice, priceTicker]);

  useEffect(() => {
    if (!priceTicker || livePrice === null) return;

    // Rockets every $10
    const milestone10 = Math.floor(livePrice / 10) * 10;
    const last10 = tickerLastMilestone.current;
    if (last10 === null) {
      tickerLastMilestone.current = milestone10;
      return;
    }
    if (milestone10 !== last10) {
      const up10 = milestone10 > last10;
      tickerLastMilestone.current = milestone10;
      const id = Date.now();
      const x = 10 + Math.random() * 80;
      setRockets((prev) => [...prev, { id, dir: up10 ? "up" : "down", x }]);
      setTimeout(
        () => setRockets((prev) => prev.filter((r) => r.id !== id)),
        1400,
      );
    }

    // Sound every $100
    const milestone100 = Math.floor(livePrice / 100) * 100;
    const last100 = Math.floor((last10 ?? livePrice) / 100) * 100;
    const up = milestone100 > last100;
    if (milestone100 === last100) return;

    if (tickerMuted) return;
    try {
      if (!audioCtxRef.current) audioCtxRef.current = new AudioContext();
      const ctx = audioCtxRef.current;
      const play = (
        freq: number,
        type: OscillatorType,
        start: number,
        dur: number,
        gainVal: number,
      ) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.type = type;
        osc.frequency.setValueAtTime(freq, ctx.currentTime + start);
        gain.gain.setValueAtTime(0, ctx.currentTime + start);
        gain.gain.linearRampToValueAtTime(
          gainVal,
          ctx.currentTime + start + 0.02,
        );
        gain.gain.exponentialRampToValueAtTime(
          0.001,
          ctx.currentTime + start + dur,
        );
        osc.start(ctx.currentTime + start);
        osc.stop(ctx.currentTime + start + dur);
      };
      if (up) {
        play(523, "sine", 0, 0.18, 0.18);
        play(659, "sine", 0.1, 0.18, 0.18);
        play(784, "sine", 0.2, 0.25, 0.22);
      } else {
        play(523, "sine", 0, 0.18, 0.18);
        play(415, "sine", 0.1, 0.18, 0.18);
        play(311, "triangle", 0.2, 0.3, 0.2);
      }
    } catch {
      /* AudioContext blocked — ignore */
    }
  }, [livePrice, priceTicker, tickerMuted]);

  useEffect(() => {
    localStorage.setItem("portfolioPositions_v1", JSON.stringify(positions));
  }, [positions]);

  const positionSymbols = useMemo(
    () => Array.from(new Set(
      positions.map(p => CATALOG.find(c => c.id === p.catalogId)?.symbol).filter(Boolean),
    )) as string[],
    [positions],
  );
  const positionSymbolsKey = positionSymbols.join(",");

  const [positionPrices, setPositionPrices] = useState<Map<string, number>>(new Map());
  useEffect(() => {
    if (positionSymbols.length === 0) { setPositionPrices(new Map()); return; }
    let cancelled = false;
    const refresh = async () => {
      const data = await fetchBinancePrices(positionSymbols);
      if (!cancelled) setPositionPrices(new Map(Array.from(data, ([sym, e]) => [sym, e.price])));
    };
    refresh();
    const id = setInterval(refresh, 5_000);
    return () => { cancelled = true; clearInterval(id); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [positionSymbolsKey]);

  const portfolioTotals = useMemo(() => {
    let totalAssetValue = 0;
    let totalCostBasis = 0;
    for (const p of positions) {
      // Cash isn't in the shared CATALOG (that array backs Watchlist/price
      // fetching/search too — a "coin" with no real market would break all
      // of those) — it's a local sentinel just for this calculator, always
      // worth $1/unit, no price fetch needed.
      const isCash = p.catalogId === CASH_ID;
      const symbol = isCash ? "USD" : CATALOG.find(c => c.id === p.catalogId)?.symbol;
      const price = isCash ? 1 : (symbol ? positionPrices.get(symbol) : undefined);
      const amount = Number(p.amount) || 0;
      const cost = isCash ? 0 : (Number(p.cost) || 0);
      totalAssetValue += price ? amount * price : 0;
      totalCostBasis += isCash ? amount : amount * cost;
    }
    return { totalAssetValue, totalCostBasis, profitLoss: totalAssetValue - totalCostBasis };
  }, [positions, positionPrices]);
  const { totalAssetValue, totalCostBasis, profitLoss } = portfolioTotals;

  const portfolioHoldings = useMemo(
    () => positions.map(p => ({
      symbol: CATALOG.find(c => c.id === p.catalogId)?.symbol ?? "",
      amount: Number(p.amount) || 0,
    })).filter(h => h.symbol),
    [positions],
  );

  const updatePosition = useCallback((id: string, patch: Partial<Position>) => {
    setPositions(prev => prev.map(p => (p.id === id ? { ...p, ...patch } : p)));
  }, []);
  const addPosition = useCallback(() => {
    const usedIds = new Set(positions.map(p => p.catalogId));
    const nextCoin = CATALOG.find(c => !usedIds.has(c.id)) ?? CATALOG[0];
    setPositions(prev => [...prev, { id: makePositionId(), catalogId: nextCoin.id, amount: "0", cost: "0" }]);
  }, [positions]);
  const removePosition = useCallback((id: string) => {
    setPositions(prev => (prev.length > 1 ? prev.filter(p => p.id !== id) : prev));
  }, []);

  const [exportStatus, setExportStatus] = useState<"idle" | "done" | "error">("idle");
  const [importStatus, setImportStatus] = useState<"idle" | "done" | "error">("idle");
  const importFileInputRef = useRef<HTMLInputElement>(null);

  const exportPositions = useCallback(() => {
    try {
      const payload = positions.map(p => ({
        symbol: CATALOG.find(c => c.id === p.catalogId)?.symbol ?? "",
        amount: p.amount,
        cost: p.cost,
      }));
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "coinhintz-portfolio.json";
      a.click();
      URL.revokeObjectURL(url);
      setExportStatus("done");
    } catch {
      setExportStatus("error");
    }
    setTimeout(() => setExportStatus("idle"), 1800);
  }, [positions]);

  const importPositionsFromFile = useCallback(async (file: File) => {
    try {
      const text = await file.text();
      const parsed: unknown = JSON.parse(text);
      if (!Array.isArray(parsed)) throw new Error("not an array");

      const next: Position[] = [];
      for (const item of parsed as Array<{ symbol?: unknown; amount?: unknown; cost?: unknown }>) {
        const symbol = typeof item?.symbol === "string" ? item.symbol.toUpperCase() : "";
        const meta = CATALOG.find(c => c.symbol === symbol);
        if (!meta) continue;
        next.push({
          id: makePositionId(),
          catalogId: meta.id,
          amount: String(item.amount ?? "0"),
          cost: String(item.cost ?? "0"),
        });
      }
      if (next.length === 0) throw new Error("nothing recognizable in file");

      setPositions(next);
      setImportStatus("done");
    } catch {
      setImportStatus("error");
    }
    setTimeout(() => setImportStatus("idle"), 1800);
  }, []);

  const { tier, user, profile, signOut, loading: authLoading } = useAuth();
  // Agent ready Home Screen widget (iOS): tell it whether this user can
  // chat (Elite), needs to upgrade, or sign in — once auth + plan loaded.
  const authReady = !authLoading && (!user || profile?.id === user.id);
  useEffect(() => {
    if (!authReady) return;
    setWidgetAgentAccess(!user ? "signin" : hasAccess(tier, "elite") ? "ok" : "upgrade");
  }, [authReady, user, tier]);
  // A tap on that widget (see the appUrlOpen handler): once auth + plan
  // have loaded, open Agent ready — sending the tapped question, or just
  // opening it (message box not focused) — or the sign-in / Elite gate.
  useEffect(() => {
    if (!authReady) return;
    const run = () => {
      let req: { q?: string; t?: number } | null = null;
      try {
        req = JSON.parse(sessionStorage.getItem("coinhintz.widgetAgent") ?? "null");
        sessionStorage.removeItem("coinhintz.widgetAgent");
      } catch { /* ignore */ }
      if (!req || Date.now() - (req.t ?? 0) > 2 * 60_000) return;
      if (!user || !hasAccess(tier, "elite")) { agentGate(); return; }
      const q = req.q;
      // A beat so the Agent ready panel has mounted on a cold start.
      window.setTimeout(() => {
        window.dispatchEvent(q
          ? new CustomEvent("open-trading-agent-with-prompt", { detail: { prompt: q } })
          : new CustomEvent("open-trading-agent"));
      }, 400);
    };
    run();
    window.addEventListener("widget-agent-request", run);
    return () => window.removeEventListener("widget-agent-request", run);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authReady, user, tier]);
  const { used: aiUsed, limit: aiLimit } = useAIQuota();
  // Where to go after signing in (a locked page, or Agent ready) — kept in
  // sessionStorage because signing in shows the boot screen while the
  // profile loads, which remounts this whole dashboard (in-memory state
  // like promoSection is gone by then). Once signed in and the plan has
  // loaded: plan covers it → go there; otherwise → its tier/plan screen.
  useEffect(() => {
    if (!user || authLoading || profile?.id !== user.id) return;
    const target = takeAfterAuth();
    if (!target) return;
    if (target === "agent") {
      if (hasAccess(tier, "elite")) window.dispatchEvent(new CustomEvent("open-trading-agent"));
      else setShowEliteUpsell(true);
      return;
    }
    const id = target.slice("section:".length) as SectionId;
    const gate = gateFor(id);
    if (!gate || hasAccess(tier, gate.tier)) { setActiveSection(id); setPromoSection(null); }
    else setPromoSection(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, profile, tier, authLoading]);
  // Sign-in window closed without signing in → forget it. Checked against
  // the real session a moment later: the window can close a beat before the
  // new session reaches React state, and that must not count as "cancel".
  useEffect(() => {
    const h = () => {
      window.setTimeout(() => {
        supabase.auth.getSession().then(({ data }) => { if (!data.session) takeAfterAuth(); }).catch(() => {});
      }, 2500);
    };
    window.addEventListener(AUTH_DISMISSED_EVENT, h);
    return () => window.removeEventListener(AUTH_DISMISSED_EVENT, h);
  }, []);
  // Extra coin charts: one row beside the main chart (maxExtraCharts =
  // 1 at 1600px+, 2 at 1900px+); Pro / Elite also get a second row of the
  // same width — up to 4 charts (1600px+) or 6 (1900px+) in all.
  // Advance Chart layout (desktop website only; signed in for 2 / 4).
  const advLayoutOk = isDesktopWidth && !Capacitor.isNativePlatform();
  const advMulti = advLayoutOk && !!user && advLayout > 1;
  const advLayoutPicker = advLayoutOk ? (
    <span className="adv-layout" role="radiogroup" aria-label={t("extraChart.layout")}>
      <span className="adv-layout-label" aria-hidden="true">{t("extraChart.multichart")}</span>
      {([1, 2, 4] as const).map((n) => (
        <button
          key={n}
          type="button"
          role="radio"
          aria-checked={(advMulti ? advLayout : 1) === n}
          className={`adv-layout-btn${(advMulti ? advLayout : 1) === n ? " adv-layout-btn--on" : ""}`}
          title={t("extraChart.layoutN", { count: n })}
          data-tooltip={t("extraChart.layoutN", { count: n })}
          aria-label={t("extraChart.layoutN", { count: n })}
          onClick={() => { if (n > 1 && !user) { onOpenAuth("login"); return; } setAdvLayout(n); }}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
            <rect x="3" y="4" width="18" height="16" rx="2" />
            {n >= 2 && <path d="M12 4v16" />}
            {n === 4 && <path d="M3 12h18" />}
          </svg>
        </button>
      ))}
    </span>
  ) : undefined;
  const chartsPerRow = maxExtraCharts + 1;
  const extraChartsCap = maxExtraCharts === 0 ? 0
    : tier === "pro" || tier === "elite" ? chartsPerRow * 2 - 1 : maxExtraCharts;
  // ProVision: switch position + who may use it on which coin (plan /
  // trial / Pro's 3 coins a day). `proVision` = actually running here.
  const pvGate = useProVisionGate();
  const proVision = pvGate.activeFor(coin);
  // (ProVision now draws on the chart page itself — turning it on there no
  // longer jumps to Advance Chart.)
  // Desktop callout under the top-bar ProVision switch (signed-out / free).
  // Closing it snoozes it for 2 hours (remembered across reloads); it comes
  // back after that until the user has ProVision (trial / plan / Elite).
  const PV_CALLOUT_SNOOZE_MS = 2 * 3600 * 1000;
  const readCalloutSnoozed = () => {
    try {
      const at = Number(localStorage.getItem("pvCalloutSnoozedAt") || 0);
      return at > 0 && Date.now() - at < PV_CALLOUT_SNOOZE_MS;
    } catch { return false; }
  };
  const [pvCalloutDismissed, setPvCalloutDismissedState] = useState(readCalloutSnoozed);
  const setPvCalloutDismissed = (v: boolean) => {
    if (v) { try { localStorage.setItem("pvCalloutSnoozedAt", String(Date.now())); } catch { /* ignore */ } }
    setPvCalloutDismissedState(v);
  };
  useEffect(() => {
    if (!pvCalloutDismissed) return;
    const id = window.setInterval(() => { if (!readCalloutSnoozed()) setPvCalloutDismissedState(false); }, 60_000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pvCalloutDismissed]);
  // AI Usage card — same used/limit useAIQuota computes for ProfilePage's
  // own AI Usage section, so they never drift. Desktop sidebar only.
  const aiUsageCardEl = (
    <div className="icon-strip-usage-card">
      <div className="icon-strip-usage-head">
        <span className={`icon-strip-usage-icon${tier === "elite" ? " icon-strip-usage-icon--elite" : tier === "pro" ? " icon-strip-usage-icon--pro" : ""}`}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 2l2.4 7.2L22 12l-7.6 2.8L12 22l-2.4-7.2L2 12l7.6-2.8z" />
          </svg>
        </span>
        <span className="icon-strip-usage-title">{t("appShell.usage.title")}</span>
        {tier !== "elite" && (
          <button type="button" className="icon-strip-usage-upgrade" onClick={onOpenUpgrade}>
            {t("appShell.usage.upgrade")}
          </button>
        )}
      </div>
      {/* Always the bar, whatever the tier; amber/red near the limit. */}
      <div className="icon-strip-usage-track">
        <div
          className={`icon-strip-usage-fill${tier === "elite" ? " icon-strip-usage-fill--elite" : tier === "pro" ? " icon-strip-usage-fill--pro" : ""}${tier === "elite" ? "" : aiLimit > 0 && aiUsed / aiLimit >= 0.9 ? " icon-strip-usage-fill--red" : aiLimit > 0 && aiUsed / aiLimit >= 0.6 ? " icon-strip-usage-fill--amber" : ""}`}
          style={{ width: tier === "elite" ? "100%" : aiLimit > 0 ? `${Math.min(100, (aiUsed / aiLimit) * 100)}%` : "100%" }}
        />
      </div>
      <div className="icon-strip-usage-caption">
        {tier === "elite"
          ? t("profile.aiUsage.unlimited", "Unlimited")
          : aiLimit > 0
            ? t("appShell.usage.ofLimit", { used: aiUsed, limit: aiLimit })
            : t("appShell.usage.locked")}
      </div>
    </div>
  );
  // Shows the in-app buy-signal toast anywhere in the app, the instant it
  // fires — independent of whether a push notification actually made it
  // through (browser push subscriptions can go stale; this doesn't rely
  // on one at all).
  useBuySignalRealtime(tier, profile);
  useEffect(() => {
    if (profile && !onboardingCheckedRef.current) {
      onboardingCheckedRef.current = true;
      if (!profile.trader_level && !localStorage.getItem("onb_never_show")) {
        setShowOnboarding(true);
      } else if (
        !localStorage.getItem("whats_new_seen_v1") &&
        isWideDesktop &&
        !Capacitor.isNativePlatform()
      ) {
        // Desktop web only — corner-docked feature announcements don't
        // translate to iOS/mobile web's narrower layout. Skipped when the
        // onboarding wizard is about to show instead — stacking two
        // full-screen intro modals on the same load is a lot to dump on
        // someone; a brand-new user sees this on their next visit once
        // onboarding's own flag is set. Delayed so it doesn't fight for
        // attention the instant the page finishes loading.
        window.setTimeout(() => setShowWhatsNew(true), 3000);
      }
    }
  }, [profile]);

  const [assetPanelOpen, setAssetPanelOpen] = useState(false);
  // One-time flashy "try Agent Ready" showcase, anchored to whichever
  // trigger is actually on screen (TradingAgent's own .ta-trigger on wide
  // desktop, FloatingNavBar's .fnb-agent-item on mobile) — both receive
  // this prop and no-op if their own trigger isn't rendered. Marked seen
  // here (the single owner of the flag) the moment it's scheduled, not on
  // dismissal, so it can never re-fire from an interrupted animation.
  const [showAgentShowcase, setShowAgentShowcase] = useState(false);
  useEffect(() => {
    if (activeSection !== "chart") return;
    if (localStorage.getItem("agentReadyShowcaseSeen")) return;
    // No ref-based "already scheduled" guard — StrictMode's dev-only
    // double-invoke (effect → cleanup → effect again) was setting a ref
    // true on the first pass, which persisted through the synthetic
    // cleanup (which cancelled that pass's timer) and then blocked the
    // second pass from ever scheduling a replacement, so the timer never
    // actually survived to fire. A plain per-invocation `cancelled` flag
    // lets each pass clean up after only itself; the final (real) pass's
    // timer is the one left standing.
    let cancelled = false;
    const id = window.setTimeout(() => {
      if (cancelled) return;
      localStorage.setItem("agentReadyShowcaseSeen", "true");
      setShowAgentShowcase(true);
    }, 1800);
    return () => { cancelled = true; window.clearTimeout(id); };
  }, [activeSection]);
  // Daily Brief's mobile floating-nav slot (replacing Calculator there,
  // which moved into the mobile side menu instead) — icon-triggered full
  // screen, same mutual-exclusion treatment as the other floating panels
  // below.
  const [dailyBriefPanelOpen, setDailyBriefPanelOpen] = useState(false);
  // Markets page "Top News" pill opens the News panel.
  useEffect(() => {
    const onOpenBrief = () => setDailyBriefPanelOpen(true);
    window.addEventListener("open-daily-brief", onOpenBrief);
    return () => window.removeEventListener("open-daily-brief", onOpenBrief);
  }, []);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [settingsPopOpen, setSettingsPopOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  // Notifications ⚙ opens the profile straight on its Notifications tab.
  const [profileInitialTab, setProfileInitialTab] = useState<"notifications" | undefined>(undefined);
  const [contactOpen, setContactOpen] = useState(false);
  const [chartAnalyzeOpen, setChartAnalyzeOpen] = useState(false);
  // Locked page whose upgrade promo is showing (menu tap without access).
  const [promoSection, setPromoSection] = useState<SectionId | null>(null);
  const [coinPickerOpen, setCoinPickerOpen] = useState(false);
  const [coinSearch, setCoinSearch] = useState("");
  const [recentCoins, setRecentCoins] = useState<string[]>(loadRecentCoins);
  const [starredCoins, setStarredCoins] = useState<string[]>(loadStarredCoins);
  // Desktop coin-picker table's column sort (coinPickerTableContent below)
  // — defaults to Volume desc, the same "most-liquid-first" ordering a
  // real exchange's own market list defaults to.
  const [coinSort, setCoinSort] = useState<{ key: "market" | "price" | "change" | "volume"; dir: "asc" | "desc" }>(
    { key: "volume", dir: "desc" },
  );
  const [globalSearch, setGlobalSearch] = useState(false);

  // Buy/Sell Signals, the Asset Calculator, Search, and Profile are all
  // independent floating panels (FloatingNavBar's raised-z-index fix made
  // all four visible above the nav bar at once) — mutually exclusive, so
  // opening one closes whichever of the other three happened to be open,
  // instead of letting them stack. One effect per panel (reacting to ITS
  // OWN flag turning true) rather than a single combined effect, so this
  // works no matter which entry point opened it (FloatingNavBar, the
  // desktop header, a push notification, etc.) — not just taps routed
  // through one shared handler. signalsOpen itself is only ever SET by
  // BuySignals' own broadcast (see the listener below it), so closing it
  // from here has to go back through the same event channel rather than
  // a setter.
  // Desktop web's access point for Paper Trading / Order Flow Pressure on
  // every page except Chart (which already shows chartRightColEl inline,
  // as part of its own layout). Renders as a real column
  // (activatedPanelsRailEl, declared further down near where it's used)
  // instead of a dropdown anchored to the icon — added when activated,
  // removed when toggled off, joining the same mutually-exclusive group
  // as signalsOpen/assetPanelOpen/profileOpen/globalSearch/
  // dailyBriefPanelOpen right below (only one of the five ever showing
  // at once — Paper Trading and Buy Signals included). Declared up here,
  // not next to activatedPanelsRailEl further down, specifically so
  // those effects (which reference it) aren't reading a variable that
  // hasn't been declared yet in this component's hook order.
  // Persisted (same localStorage pattern as chartLayoutMode/rightColTab
  // elsewhere in this file) — once enabled it should survive a browser
  // refresh too, not just in-app navigation.
  const [paperTradingFlyoutOpen, setPaperTradingFlyoutOpen] = useState(() => {
    return localStorage.getItem("paperTradingFlyoutOpen") === "true";
  });
  useEffect(() => {
    localStorage.setItem("paperTradingFlyoutOpen", String(paperTradingFlyoutOpen));
  }, [paperTradingFlyoutOpen]);
  // The chart's Sell / Buy boxes open the Paper Trading panel (the card
  // presets the side itself).
  useEffect(() => {
    const open = () => setPaperTradingFlyoutOpen(true);
    window.addEventListener(PAPER_TRADE_EVENT, open);
    return () => window.removeEventListener(PAPER_TRADE_EVENT, open);
  }, []);
  useEffect(() => {
    if (!signalsOpen) return;
    if (assetPanelOpen) setAssetPanelOpen(false);
    if (profileOpen) setProfileOpen(false);
    if (globalSearch) setGlobalSearch(false);
    if (dailyBriefPanelOpen) setDailyBriefPanelOpen(false);
    if (paperTradingFlyoutOpen) setPaperTradingFlyoutOpen(false);
  }, [signalsOpen]);
  useEffect(() => {
    if (!assetPanelOpen) return;
    if (signalsOpen) window.dispatchEvent(new CustomEvent("close-buy-signals"));
    if (profileOpen) setProfileOpen(false);
    if (globalSearch) setGlobalSearch(false);
    if (dailyBriefPanelOpen) setDailyBriefPanelOpen(false);
    if (paperTradingFlyoutOpen) setPaperTradingFlyoutOpen(false);
  }, [assetPanelOpen]);
  useEffect(() => {
    if (!profileOpen) return;
    if (signalsOpen) window.dispatchEvent(new CustomEvent("close-buy-signals"));
    if (assetPanelOpen) setAssetPanelOpen(false);
    if (globalSearch) setGlobalSearch(false);
    if (dailyBriefPanelOpen) setDailyBriefPanelOpen(false);
    if (paperTradingFlyoutOpen) setPaperTradingFlyoutOpen(false);
  }, [profileOpen]);
  useEffect(() => {
    if (!globalSearch) return;
    if (signalsOpen) window.dispatchEvent(new CustomEvent("close-buy-signals"));
    if (assetPanelOpen) setAssetPanelOpen(false);
    if (profileOpen) setProfileOpen(false);
    if (dailyBriefPanelOpen) setDailyBriefPanelOpen(false);
    if (paperTradingFlyoutOpen) setPaperTradingFlyoutOpen(false);
  }, [globalSearch]);
  useEffect(() => {
    if (!dailyBriefPanelOpen) return;
    if (signalsOpen) window.dispatchEvent(new CustomEvent("close-buy-signals"));
    if (assetPanelOpen) setAssetPanelOpen(false);
    if (profileOpen) setProfileOpen(false);
    if (globalSearch) setGlobalSearch(false);
    if (paperTradingFlyoutOpen) setPaperTradingFlyoutOpen(false);
  }, [dailyBriefPanelOpen]);
  useEffect(() => {
    if (!paperTradingFlyoutOpen) return;
    if (signalsOpen) window.dispatchEvent(new CustomEvent("close-buy-signals"));
    if (assetPanelOpen) setAssetPanelOpen(false);
    if (profileOpen) setProfileOpen(false);
    if (globalSearch) setGlobalSearch(false);
    if (dailyBriefPanelOpen) setDailyBriefPanelOpen(false);
  }, [paperTradingFlyoutOpen]);

  // Desktop's search opens as a dropdown attached directly under
  // .top-nav-search (YouTube's own search-bar-with-suggestions pattern),
  // not a centered modal — this is that button's measured position/width,
  // fed to GlobalSearch's "anchored" variant below.
  const topNavSearchRef = useRef<HTMLButtonElement>(null);
  const [searchAnchor, setSearchAnchor] = useState<{ top: number; left: number; width: number; rowH?: number; mobile?: boolean } | null>(null);
  // Phones: same as desktop — the field appears in the header row, growing
  // right → left from the bell, results dropping down under the header.
  const openMobileSearch = () => {
    const header = document.querySelector<HTMLElement>(".main-panel > .main-coin-header");
    const bell = header?.querySelector<HTMLElement>(".mch-right");
    const h = header?.getBoundingClientRect();
    const b = bell?.getBoundingClientRect();
    if (h && b) {
      // The button row under any status-bar padding: centred on the bell.
      const rowH = 64;
      const top = b.top + b.height / 2 - rowH / 2;
      setSearchAnchor({ top, left: h.left + 16, width: h.width - 32, rowH, mobile: true });
    } else {
      setSearchAnchor(null);
    }
    setGlobalSearch(true);
  };
  openMobileSearchRef.current = openMobileSearch;
  const openGlobalSearch = () => {
    // Coinbase-style: the panel's search field sits where the round search
    // button is and grows right → left to a wide bar (to the header's right
    // edge), results dropping down below it (see .gs-anchored in CSS).
    const btn = topNavSearchRef.current;
    const rect = btn?.getBoundingClientRect();
    const barEl = btn?.closest(".top-nav-bar");
    const bar = barEl?.getBoundingClientRect();
    if (rect && bar) {
      // Field sits in the header row (over the icons, out to the header's
      // right padding); results drop right under the header (Coinbase).
      // Uses the bar's real right padding so the centred News header
      // (.top-nav-bar--centered) gets a field inside its column too.
      const padR = barEl ? parseFloat(getComputedStyle(barEl).paddingRight) || 0 : 0;
      const right = bar.right - Math.max(32, padR);
      const width = Math.min(680, Math.max(360, right - bar.left - 240));
      setSearchAnchor({ top: bar.top, left: right - width, width, rowH: bar.height });
    } else if (rect) {
      setSearchAnchor({ top: rect.bottom + 6, left: rect.left, width: rect.width });
    }
    setGlobalSearch(true);
  };
  const [coinTickers, setCoinTickers] = useState<Map<string, Ticker24h>>(
    new Map(),
  );
  // Was a single fetch-on-mount only, refreshed again just incidentally
  // whenever the coin picker happened to reopen — every consumer that
  // reads live price off this map (Agent Ready's position P&L and its
  // LiquidationGauge, DailyBrief's ticker chips, the mobile coin-chip
  // change indicators) was actually showing a stale, one-time snapshot in
  // between those reopens, not a real live feed. Polling on an interval
  // matching the same cadence already used for position prices elsewhere
  // in this file (see positionPrices below) makes it genuinely live.
  useEffect(() => {
    let cancelled = false;
    const refresh = () => {
      fetchCoin24hTickers(COINS)
        .then((m) => { if (!cancelled) setCoinTickers(m); })
        .catch(() => {});
    };
    // fetchCoin24hTickers has its own 60s in-memory cache/TTL (see
    // coinglass.ts), so a real network fetch only ever happens roughly
    // once a minute regardless of how often this fires — 15s just means a
    // freshly-expired cache gets picked up within 15s of becoming
    // available instead of waiting on some other, unrelated trigger
    // (reopening the coin picker) to happen to refetch it.
    refresh();
    const id = setInterval(refresh, 15_000);
    return () => { cancelled = true; clearInterval(id); };
  }, []);
  // Dynamic Island live price (iOS): follow the coin on screen.
  useEffect(() => {
    const tk = coinTickers.get(coin);
    const sym = String(coin).replace(/USDT$/i, "");
    const name = CATALOG.find((c) => c.symbol.toUpperCase() === sym.toUpperCase())?.name ?? sym;
    reportLivePrice(sym, name, tk?.price, tk?.change, { high: tk?.high, low: tk?.low, volume: tk?.quoteVolume });
  }, [coin, coinTickers]);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  // iPhone Duo (folded): ☰ menu and notifications also live in the native
  // side strip (MainViewController.swift), above the nav. Taps arrive as
  // "duo-nav"; open state + unread count go back to the strip.
  const duoExtrasRef = useRef<Record<string, () => void>>({});
  duoExtrasRef.current = {
    // Only one of the two open at a time: opening one closes the other.
    menu: () => {
      setNotificationsCenterOpen(false);
      setMobileNavOpen((v) => !v);
    },
    notifications: () => {
      setMobileNavOpen(false);
      if (user) setNotificationsCenterOpen((v) => !v);
      else onOpenAuth();
    },
  };
  useEffect(() => {
    const onDuoNav = (e: Event) => duoExtrasRef.current[(e as CustomEvent<string>).detail]?.();
    window.addEventListener("duo-nav", onDuoNav);
    return () => window.removeEventListener("duo-nav", onDuoNav);
  }, []);
  useEffect(() => {
    if (Capacitor.getPlatform() !== "ios") return;
    DuoNavStrip.setExtras({ menu: mobileNavOpen, notifications: notificationsCenterOpen, unread: unreadNotifCount }).catch(() => {});
  }, [mobileNavOpen, notificationsCenterOpen, unreadNotifCount]);
  // The phone "Analyze a Chart" paywall is a full page (BlurGate) rather
  // than a dismissable popup, so leave it whenever the user moves on:
  // opening the menu or switching page closes it.
  useEffect(() => {
    if (mobileNavOpen) setChartAnalyzeOpen(false);
  }, [mobileNavOpen]);
  useEffect(() => {
    setChartAnalyzeOpen(false);
  }, [activeSection]);
  // Desktop-only collapse to a narrow icon-only rail (persisted — a
  // layout choice, not per-session state). Collapsed mode drops labels/
  // category grouping entirely and falls back to the flyout panel for a
  // category's items (same mechanism already in place for the 641-960px
  // tablet range), rather than trying to show an inline indented list
  // with no room for it.
  const [navCollapsed, setNavCollapsed] = useState(() => localStorage.getItem("navCollapsed") === "1");
  const [navPeek, setNavPeek] = useState(false);
  const navPeekTimer = useRef<number | undefined>(undefined);
  useEffect(() => { if (!navCollapsed) setNavPeek(false); }, [navCollapsed]);
  // Smaller desktops (MacBook-size, up to 1512px wide): always start with
  // the side nav collapsed, and collapse it again whenever the window is
  // resized down into that range. The user can still expand it by hand.
  const SMALL_DESKTOP_MQ = "(min-width: 641px) and (max-width: 1512px)";
  useEffect(() => {
    const mql = window.matchMedia(SMALL_DESKTOP_MQ);
    const apply = () => { if (mql.matches) setNavCollapsed(true); };
    apply();
    mql.addEventListener("change", apply);
    return () => mql.removeEventListener("change", apply);
  }, []);
  useEffect(() => {
    // The forced collapse on small desktops isn't saved as the user's
    // preference, so wide screens keep whatever they chose.
    if (window.matchMedia(SMALL_DESKTOP_MQ).matches && navCollapsed) return;
    localStorage.setItem("navCollapsed", navCollapsed ? "1" : "0");
  }, [navCollapsed]);
  // Drag-to-collapse handle on the rail's own right edge instead of a
  // dedicated button — the rail only ever has the two built widths
  // (88px/280px, CSS above), so this is a snap, not a continuous
  // resize: dragging left past the threshold collapses it, dragging
  // back right past the threshold re-expands it. startX resets after
  // each snap so the next toggle needs a fresh drag, not flapping back
  // immediately from the same pointer position.
  const navResizeDragState = useRef({ active: false, startX: 0, wasCollapsed: false, snapped: false });
  const onNavResizeDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.currentTarget.setPointerCapture(e.pointerId);
      navResizeDragState.current = { active: true, startX: e.clientX, wasCollapsed: navCollapsed, snapped: false };
    },
    [navCollapsed],
  );
  const onNavResizeMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const d = navResizeDragState.current;
    if (!d.active) return;
    const delta = e.clientX - d.startX;
    const threshold = 60;
    if (!d.wasCollapsed && delta < -threshold) {
      setNavCollapsed(true);
      navResizeDragState.current = { active: true, startX: e.clientX, wasCollapsed: true, snapped: true };
    } else if (d.wasCollapsed && delta > threshold) {
      setNavCollapsed(false);
      navResizeDragState.current = { active: true, startX: e.clientX, wasCollapsed: false, snapped: true };
    }
  }, []);
  const onNavResizeUp = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.releasePointerCapture(e.pointerId);
    const d = navResizeDragState.current;
    // A plain click (barely any movement, no drag threshold crossed) also
    // toggles — the handle doubles as a click target, not drag-only.
    if (d.active && !d.snapped && Math.abs(e.clientX - d.startX) < 4) {
      setNavCollapsed((v) => !v);
    }
    d.active = false;
  }, []);
  // Desktop-web-only bottom section (Settings/Support/Invite/Profile) —
  // dismissible invite card, not persisted (reappears each session, same
  // as most promo-card conventions). Sent server-side (send-invite edge
  // function, Resend — same provider/pattern notify-admin already uses),
  // not a mailto: link — the whole point was not needing the user's own
  // mail client to open at all.
  const [inviteCardOpen, setInviteCardOpen] = useState(true);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteStatus, setInviteStatus] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const sendInvite = async () => {
    const email = inviteEmail.trim();
    if (!email || !email.includes("@") || inviteStatus === "sending") return;
    setInviteStatus("sending");
    try {
      const { error } = await supabase.functions.invoke("send-invite", {
        // Inviter name is taken server-side from the sender's profile.
        body: { email },
      });
      if (error) throw error;
      setInviteStatus("sent");
      setInviteEmail("");
      window.setTimeout(() => setInviteStatus("idle"), 2500);
    } catch {
      setInviteStatus("error");
      window.setTimeout(() => setInviteStatus("idle"), 2500);
    }
  };
  // Segmented "current page" / Paper Trading+Order Flow tabs — real
  // phones (<=640px) and full desktop (>=961px, see App.css); the
  // in-between tablet range ignores this entirely and keeps showing both
  // side by side, resizable. Originally chart-page-only (hence the
  // "chart"/"orderbook" naming and the legacy "Order Book" title/icon —
  // it actually always toggled the WHOLE chart-right-col, Paper Trading
  // Card + Order Flow Panel together, never a literal order book), now
  // reused as-is for every page: "chart" means "show this page's own
  // content", "orderbook" means "show chart-right-col instead", entirely
  // in place — no navigation, on every page including Chart/Markets.
  const [mobileChartTab, setMobileChartTab] = useState<"chart" | "orderbook">("chart");
  // Green "new" dot on the header's Paper Trade icon until it's opened once.
  const [paperTabSeen, setPaperTabSeen] = useState(() => {
    try { return localStorage.getItem("paperTabSeen") === "1"; } catch { return false; }
  });
  useEffect(() => {
    if (mobileChartTab !== "orderbook" || paperTabSeen) return;
    setPaperTabSeen(true);
    try { localStorage.setItem("paperTabSeen", "1"); } catch { /* ignore */ }
  }, [mobileChartTab, paperTabSeen]);
  // Any real navigation (menu, coin button, etc.) backs out of a
  // mid-page chart-right-col swap, same as it would reset any other
  // page-local UI state.
  useEffect(() => {
    setMobileChartTab("chart");
  }, [activeSection]);
  // Bumped on every tap of the first icon while it's showing the chart
  // logo — used as a `key` so the spin keyframe (.chart-tab-logo-spin)
  // remounts and replays each time, instead of only firing once on mount.
  const [chartTabSpinKey, setChartTabSpinKey] = useState(0);
  const [paperTabSpinKey, setPaperTabSpinKey] = useState(0);
  // Trade page section tab (Overview · News · Community · …). Always opens on
  // Overview (the chart); kept while you browse within the visit.
  const [coinTab, setCoinTab] = useState<DeskTab>("overview");
  // Desktop: other parts of the page (the Consensus meter) can switch the
  // Trade page's section tab. Phones handle the same event in their sheet.
  // Desktop: every section is on the page; a tab scrolls to it and puts its
  // anchor in the address (/chart/bitcoin#technicals). "Chart" goes back up
  // and clears the anchor. While that smooth scroll runs, the scroll-follow
  // below holds off so the highlight doesn't flick through each section.
  const coinSpyLockRef = useRef(0);
  const goCoinSection = useCallback((tab: DeskTab) => {
    setCoinTab(tab);
    coinSpyLockRef.current = Date.now() + 1000;
    const base = `${window.location.pathname}${window.location.search}`;
    if (tab === "overview") {
      window.history.replaceState(window.history.state, "", base);
      document.querySelector(".price-chart-container")?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    window.history.replaceState(window.history.state, "", `${base}#${tab}`);
    document.getElementById(`coin-sec-${tab}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, []);
  useEffect(() => {
    const onOpen = (e: Event) => {
      if (window.matchMedia(PHONE_MENU_MQ).matches) return;
      const tab =(e as CustomEvent<{ tab?: CoinPageTab }>).detail?.tab;
      if (!tab) return;
      goCoinSection(tab);
    };
    window.addEventListener("open-coin-section", onOpen);
    return () => window.removeEventListener("open-coin-section", onOpen);
  }, [goCoinSection]);
  // Header mode menu + the paper balance it shows (loaded when it opens).
  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const [paperSummary, setPaperSummary] = useState<{ cash: number; open: number } | null>(null);
  // Kept fresh for the header's paper-wallet chip: on load, whenever you
  // switch between market and paper, when the menu opens, and every minute.
  useEffect(() => {
    if (!user) { setPaperSummary(null); return; }
    let alive = true;
    const load = () => fetchPortfolio(user.id)
      .then((p) => { if (alive) setPaperSummary({ cash: p.cashBalance, open: p.positions.length }); })
      .catch(() => { /* chip falls back to "Practice $50K" */ });
    load();
    const id = window.setInterval(load, 60_000);
    return () => { alive = false; clearInterval(id); };
  }, [modeMenuOpen, user, mobileChartTab]);
  useEffect(() => { setModeMenuOpen(false); }, [activeSection]);
  // Coinbase-Advanced-style switch: a short full-screen splash with the
  // destination's big logo + wordmark; the view swaps behind it.
  const [modeSplash, setModeSplash] = useState<"chart" | "orderbook" | null>(null);
  const modeSplashTimers = useRef<number[]>([]);
  const switchMode = (target: "chart" | "orderbook") => {
    setModeMenuOpen(false);
    if (target === mobileChartTab) return;
    modeSplashTimers.current.forEach((id) => clearTimeout(id));
    setModeSplash(target);
    modeSplashTimers.current = [
      window.setTimeout(() => {
        setMobileChartTab(target);
        if (target === "chart") setChartTabSpinKey((k) => k + 1); else setPaperTabSpinKey((k) => k + 1);
      }, 380),
      window.setTimeout(() => setModeSplash(null), 1150),
    ];
  };
  useEffect(() => () => modeSplashTimers.current.forEach((id) => clearTimeout(id)), []);
  // Simple two-icon segmented switch, mounted once in the top bar
  // (.mch-right) at every width. First icon always represents — and
  // returns to — whatever page is actually active (its own NAV_ITEMS
  // icon; the branded logo + spin only for "chart" itself, same special
  // treatment it always had).
  const onChartPage = activeSection === "chart";
  // Mobile header "account switcher" (sketch #1, Revolut/Robinhood style):
  // one pill saying where you are — "Live market" (C) or "Paper trading"
  // (P) — that opens a small menu explaining both, with the paper balance.
  // Markets (home) and the coin chart both read "Live market".
  const liveLabel = onChartPage || activeSection === "markets"
    ? t("appShell.mode.liveMarket")
    : t(NAV_ITEMS.find((n) => n.id === activeSection)?.labelKey ?? "chart.tabLabel", activeSection);
  const inPaper = mobileChartTab === "orderbook";
  // Sketch #3 (TradingView / Webull): no toggle — a paper-wallet chip that
  // says what Paper is (your practice money), how it's doing, and opens it.
  // In Paper it turns into a "Back to market" chip.
  const paperWalletChip = inPaper ? (
    <button
      type="button"
      className="wallet-chip wallet-chip--back"
      onClick={() => { hapticTap(); switchMode("chart"); }}
      aria-label={t("appShell.mode.backToAria", { label: liveLabel })}
    >
      <span key={chartTabSpinKey} className={`mode-switch-badge mode-switch-badge--c wallet-chip-badge${chartTabSpinKey > 0 ? " chart-tab-logo-spin" : ""}`} aria-hidden="true">
        <LogoIcon size={16} />
      </span>
      <span className="wallet-chip-text">
        <span className="wallet-chip-title">{t("appShell.mode.backToMarket")}</span>
        <span className="wallet-chip-sub">{t("appShell.mode.leavePaper")}</span>
      </span>
    </button>
  ) : (
    <button
      type="button"
      className="wallet-chip"
      onClick={() => { hapticTap(); switchMode("orderbook"); }}
      aria-label={paperSummary ? t("appShell.mode.paperChipAria", { cash: Math.round(paperSummary.cash).toLocaleString(), open: paperSummary.open }) : t("appShell.mode.openPaperAria")}
    >
      <span key={paperTabSpinKey} className={`wallet-chip-icon${paperTabSpinKey > 0 ? " chart-tab-logo-spin" : ""}`} aria-hidden="true">
        {paperSummary ? (
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#ffffff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M9 3h6M10 3v6L4 19a2 2 0 0 0 1.7 3h12.6A2 2 0 0 0 20 19l-6-10V3" /></svg>
        ) : (
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#ffffff" strokeWidth="2.6" strokeLinecap="round"><path d="M12 5v14M5 12h14" /></svg>
        )}
      </span>
      <span className="wallet-chip-text">
        {paperSummary ? (
          <>
            <span className="wallet-chip-title">${paperSummary.cash >= 1000 ? `${(paperSummary.cash / 1000).toFixed(1)}K` : Math.round(paperSummary.cash)}</span>
            <span className="wallet-chip-sub">{t("appShell.mode.paperShort")}{paperSummary.open ? ` · ${t("appShell.mode.openCount", { n: paperSummary.open })}` : ""}</span>
          </>
        ) : (
          <>
            <span className="wallet-chip-title">{t("appShell.mode.practice50k")}</span>
            <span className="wallet-chip-sub">{t("appShell.mode.paperTradingCaps")}</span>
          </>
        )}
      </span>
      {!paperTabSeen && <span className="chart-mobile-tab-dot" aria-hidden="true" />}
    </button>
  );
  // Phones, chart page: once the page's price row scrolls under the top bar,
  // the toggle's "Tap to switch" line shows the live price + change instead,
  // until the row is back in view (PriceChart sends "coin-header-price").
  const [hdrPrice, setHdrPrice] = useState<{ coin: string; price: string; chg: number | null } | null>(null);
  useEffect(() => {
    const on = (e: Event) => setHdrPrice((e as CustomEvent).detail ?? null);
    window.addEventListener("coin-header-price", on);
    return () => window.removeEventListener("coin-header-price", on);
  }, []);
  const showHdrPrice = !!hdrPrice && activeSection === "chart" && !inPaper && !isDesktopWidth;
  // Advance Chart and Candle Insights (phones): same price line once the
  // page is scrolled down, from the live 24h tickers.
  const [pageScrolled, setPageScrolled] = useState(false);
  const scrollPriceSection = (activeSection === "advance-chart" || activeSection === "candleai") && !inPaper && !isDesktopWidth;
  useEffect(() => {
    setPageScrolled(false);
    const el = mainContentRef.current;
    if (!el || !scrollPriceSection) return;
    // Capture: the page may scroll inside its own container, not .main-content.
    const onScroll = (e: Event) => {
      const t = e.target as HTMLElement | Document;
      const top = t instanceof HTMLElement ? t.scrollTop : 0;
      setPageScrolled(top > 120);
    };
    el.addEventListener("scroll", onScroll, { passive: true, capture: true });
    return () => el.removeEventListener("scroll", onScroll, { capture: true });
  }, [scrollPriceSection, activeSection]);
  const scrollTicker = scrollPriceSection && pageScrolled ? coinTickers.get(coin) : undefined;
  const hdrPriceShown: { price: string; chg: number | null } | null = showHdrPrice
    ? hdrPrice
    : scrollTicker && scrollTicker.price > 0
      ? {
          price: `$${scrollTicker.price.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: scrollTicker.price >= 1 ? 2 : 6 })}`,
          chg: Number.isFinite(scrollTicker.change) ? scrollTicker.change : null,
        }
      : null;
  // "Live market" green sweep: on every logo spin (tap) and each refresh.
  const [titleSweepKey, setTitleSweepKey] = useState(0);
  useEffect(() => { if (refreshing) setTitleSweepKey((k) => k + 1); }, [refreshing]);
  // "account-switcher" (sketch #1) or "wallet-chip" (sketch #3).
  const HEADER_MODE_STYLE = "account-switcher" as string;
  const accountSwitcher = (
    <div className="mode-switch">
      <button
        type="button"
        className={`mode-switch-pill${inPaper ? " mode-switch-pill--paper" : " mode-switch-pill--glint"}`}
        aria-haspopup="menu"
        aria-expanded={modeMenuOpen}
        onClick={() => {
          hapticTap();
          setModeMenuOpen((v) => !v);
          if (inPaper) setPaperTabSpinKey((k) => k + 1); else { setChartTabSpinKey((k) => k + 1); setTitleSweepKey((k) => k + 1); }
        }}
      >
        {inPaper ? (
          <span key={paperTabSpinKey} className={`mode-switch-badge mode-switch-badge--p${paperTabSpinKey > 0 ? " chart-tab-logo-spin" : ""}`} aria-hidden="true">P</span>
        ) : loading || refreshing ? (
          <span className="ptr-logo-wrap chart-tab-logo-loading mode-switch-badge mode-switch-badge--c" aria-hidden="true">
            <span className="ptr-logo-glow" />
            <span className="ptr-logo-ring" />
            <LogoIcon size={18} animated />
          </span>
        ) : (
          <span key={chartTabSpinKey} className={`mode-switch-badge mode-switch-badge--c${chartTabSpinKey > 0 ? " chart-tab-logo-spin" : ""}`} aria-hidden="true">
            <LogoIcon size={18} />
          </span>
        )}
        <span className="mode-switch-text">
          <span
            key={titleSweepKey}
            className={`mode-switch-title${titleSweepKey > 0 ? " mode-switch-title--sweep" : ""}`}
          >{inPaper ? t("appShell.mode.paperTrading") : liveLabel}</span>
          {hdrPriceShown ? (
            <span className="mode-switch-sub mode-switch-sub--price">
              <b>{hdrPriceShown.price}</b>
              {hdrPriceShown.chg !== null && (
                <i className={hdrPriceShown.chg >= 0 ? "hdr-price-up" : "hdr-price-dn"}>
                  {hdrPriceShown.chg >= 0 ? "▲" : "▼"}{Math.abs(hdrPriceShown.chg).toFixed(2)}%
                </i>
              )}
            </span>
          ) : (
            <span className="mode-switch-sub">{t("appShell.mode.tapToSwitch")}</span>
          )}
        </span>
        <svg className="mode-switch-chev" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
      </button>
      {modeMenuOpen && (
        <>
          <div className="mode-switch-scrim" onClick={() => setModeMenuOpen(false)} />
          <div className="mode-switch-menu" role="menu">
            <button
              type="button"
              role="menuitemradio"
              aria-checked={!inPaper}
              className={`mode-switch-item${!inPaper ? " mode-switch-item--on" : ""}`}
              onClick={() => { hapticTap(); switchMode("chart"); }}
            >
              <span className="mode-switch-badge mode-switch-badge--c mode-switch-badge--lg" aria-hidden="true"><LogoIcon size={20} /></span>
              <span className="mode-switch-item-text">
                <span className="mode-switch-item-title">{liveLabel}</span>
                <span className="mode-switch-item-sub">{t("appShell.mode.liveSub")}</span>
              </span>
              {!inPaper && (
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#22c55e" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12l5 5L20 7" /></svg>
              )}
            </button>
            <button
              type="button"
              role="menuitemradio"
              aria-checked={inPaper}
              className={`mode-switch-item${inPaper ? " mode-switch-item--on" : ""}`}
              onClick={() => { hapticTap(); switchMode("orderbook"); }}
            >
              <span className="mode-switch-badge mode-switch-badge--p mode-switch-badge--lg" aria-hidden="true">P</span>
              <span className="mode-switch-item-text">
                <span className="mode-switch-item-title">{t("appShell.mode.paperTrading")}</span>
                <span className="mode-switch-item-sub">
                  {paperSummary
                    ? `${t("appShell.mode.practiceMoney", { cash: Math.round(paperSummary.cash).toLocaleString() })}${paperSummary.open ? ` · ${t("appShell.mode.openCountLower", { n: paperSummary.open })}` : ""}`
                    : t("appShell.mode.paperSub")}
                </span>
              </span>
              {inPaper ? (
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#22c55e" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12l5 5L20 7" /></svg>
              ) : !paperTabSeen ? (
                <span className="mode-switch-new">{t("appShell.mode.new")}</span>
              ) : null}
            </button>
          </div>
        </>
      )}
    </div>
  );
  // Which header control is live (sketch #3 now; flip to compare with #1).
  const modeSplashEl = modeSplash && ReactDOM.createPortal(
    <div className={`mode-splash mode-splash--${modeSplash === "orderbook" ? "paper" : "market"}`} role="status" aria-label={modeSplash === "orderbook" ? t("appShell.mode.switchingToPaper") : t("appShell.mode.switchingToLive")}>
      <span className="mode-splash-logo" aria-hidden="true">
        {modeSplash === "orderbook" ? <span className="mode-splash-p">P</span> : <LogoIcon size={96} />}
      </span>
      <span className="mode-splash-word" aria-hidden="true">
        <span className="mode-splash-brand">{BRAND_STEM}<span className="mode-splash-z">z</span></span>
        <span className="mode-splash-mode">{modeSplash === "orderbook" ? t("appShell.mode.splashPaper") : t("appShell.mode.splashMarket")}</span>
      </span>
    </div>,
    document.body,
  );
  // Advance Chart page ONLY (phones / the app): the header's middle slot is
  // a coin picker (same pill
  // as the Advance Chart's "Bitcoin / U.S. Dollar"). Paper Trading keeps
  // its mode switch so there's a way back to the chart.
  // Same look as the "Live market / Tap to switch" switcher.
  const headerCoinPicker = (
    <div className="mode-switch">
      <button
        type="button"
        className="mode-switch-pill"
        aria-label={t("priceChart.switchCoin")}
        onClick={(e) => { hapticTap(); openCoinPicker(e.currentTarget); }}
      >
        <span className="mode-switch-badge" style={{ background: COIN_COLORS[coin] ?? "var(--color-primary)", color: "#fff" }} aria-hidden="true">
          {COIN_GLYPHS[coin] ?? coin[0]}
        </span>
        <span className="mode-switch-text">
          <span className="mode-switch-title">{COIN_FULL_NAME[coin] ?? coin}</span>
          <span className="mode-switch-sub">{t("appShell.mode.tapToSwitch")}</span>
        </span>
        <svg className="mode-switch-chev" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
      </button>
    </div>
  );
  const chartModeToggle = (
    <>
      {!inPaper && activeSection === "advance-chart" ? headerCoinPicker : (HEADER_MODE_STYLE === "wallet-chip" ? paperWalletChip : accountSwitcher)}
      {modeSplashEl}
    </>
  );
  const [obSize, setObSize] = useState({ h: 380, w: 135 });
  const [obResizeIntro, setObResizeIntro] = useState(false);
  const chartWrapRef = useRef<HTMLDivElement>(null);
  const dragState = useRef({
    active: false,
    axis: "col" as "col" | "row",
    startPos: 0,
    startSize: 0,
  });
  const mobileNavOpenRef = useRef(false);
  mobileNavOpenRef.current = mobileNavOpen;
  const coinPickerBtnRef = useRef<HTMLButtonElement>(null);
  const [coinPickerPos, setCoinPickerPos] = useState({ top: 0, left: 0 });
  const mainContentRef = useRef<HTMLDivElement>(null);
  // Signed-out header menu: which group's dropdown is open.
  const [guestMenu, setGuestMenu] = useState<NavCategoryId | "more" | null>(null);
  const megaCloseRef = useRef<number | undefined>(undefined);
  // Signed-out header on smaller desktops: the ☰ menu.
  const [guestBurger, setGuestBurger] = useState(false);
  // Sign-up banner: stays until closed; ✕ hides it for 24 hours, then it
  // comes back — until they sign up (signed-in users never see it).
  const PROMO_SNOOZE_MS = 24 * 60 * 60 * 1000;
  const [promoHidden, setPromoHidden] = useState(() => {
    try {
      const at = Number(localStorage.getItem("ch:signupPromoClosedAt"));
      return Number.isFinite(at) && at > 0 && Date.now() - at < PROMO_SNOOZE_MS;
    } catch { return false; }
  });
  // Desktop: the strip above the top bar. Phones: the same banner sits on
  // the Markets page, between the carousel and Market Status.
  // Never on the Advance Chart page (it shows only the ProVision bar).
  const showPromo = !Capacitor.isNativePlatform() && !user && !promoHidden
    && activeSection !== "advance-chart" && !/^\/advance-chart(\/[^/]*)?\/?$/.test(window.location.pathname)
    && (isDesktopWidth || activeSection === "markets");
  // Not closed within a minute → it hides itself for this visit (comes back
  // next visit; ✕ is still the 24-hour snooze).
  useEffect(() => {
    if (!showPromo) return;
    const id = window.setTimeout(() => setPromoHidden(true), 60_000);
    return () => window.clearTimeout(id);
  }, [showPromo]);
  const promoStripEl = showPromo ? (
    <div className={`top-nav-promo${isDesktopWidth ? "" : " top-nav-promo--phone"}`}>
      <button type="button" className="top-nav-promo-link" onClick={() => onOpenAuth("signup")}>
        {isDesktopWidth
          ? <Trans i18nKey="promoStrip.desktop" defaults="Sign up free and get <b>$100k</b> in paper trading cash + <b>$1k</b> to predict prices" components={{ b: <b /> }} />
          : <Trans i18nKey="promoStrip.phone" defaults="Sign up free: <b>$100k</b> paper cash + <b>$1k</b> to predict" components={{ b: <b /> }} />}
      </button>
      <button
        type="button"
        className="top-nav-promo-x"
        aria-label={t("promoStrip.dismiss", "Dismiss")}
        onClick={() => { setPromoHidden(true); try { localStorage.setItem("ch:signupPromoClosedAt", String(Date.now())); } catch { /* ignore */ } }}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" /></svg>
      </button>
    </div>
  ) : null;
  const [guestBurgerCat, setGuestBurgerCat] = useState<NavCategoryId | null>(null);
  // Phones: the page and its scrolling area must never sit shifted
  // sideways (iOS could pan .main-content horizontally despite
  // overflow-x: hidden) — snap any horizontal offset straight back to 0.
  useEffect(() => {
    if (isDesktopWidth) return;
    const el = mainContentRef.current;
    const fixEl = () => { if (el && el.scrollLeft !== 0) el.scrollLeft = 0; };
    const fixWin = () => { if (window.scrollX !== 0) window.scrollTo(0, window.scrollY); };
    el?.addEventListener("scroll", fixEl, { passive: true });
    window.addEventListener("scroll", fixWin, { passive: true });
    fixEl(); fixWin();
    return () => { el?.removeEventListener("scroll", fixEl); window.removeEventListener("scroll", fixWin); };
  }, [isDesktopWidth]);

  const onResizePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.currentTarget.setPointerCapture(e.pointerId);
      const wrap = chartWrapRef.current;
      const axis =
        wrap && getComputedStyle(wrap).flexDirection === "row" ? "row" : "col";
      dragState.current = {
        active: true,
        axis,
        startPos: axis === "row" ? e.clientX : e.clientY,
        startSize: axis === "row" ? obSize.w : obSize.h,
      };
    },
    [obSize],
  );

  const onResizePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!dragState.current.active) return;
      const { axis, startPos, startSize } = dragState.current;
      const delta = (axis === "row" ? e.clientX : e.clientY) - startPos;
      const minSize = axis === "row" ? 4 : 80;
      const newSize = Math.max(minSize, Math.min(600, startSize - delta));
      setObSize((prev) =>
        axis === "row" ? { ...prev, w: newSize } : { ...prev, h: newSize },
      );
    },
    [],
  );

  const onResizePointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.currentTarget.releasePointerCapture(e.pointerId);
      dragState.current.active = false;
    },
    [],
  );


  // Resize-affordance hint — mobile/tablet only (desktop's order book is a
  // fixed width, not resizable, so there's nothing to hint at there). Opens
  // at a 70/30 chart/order-book split, then eases to 85/15 shortly after, so
  // the order book visibly shrinks and draws the eye to the drag handle.
  useEffect(() => {
    if (activeSection !== "chart") return;
    const wrap = chartWrapRef.current;
    if (!wrap) return;
    if (window.innerWidth > 960) return; // desktop — order book isn't resizable there

    let cancelled = false;
    const raf = requestAnimationFrame(() => {
      if (cancelled) return;
      const wrap2 = chartWrapRef.current;
      if (!wrap2) return;
      const axis = getComputedStyle(wrap2).flexDirection === "row" ? "row" : "col";
      const handlePx = axis === "row" ? 24 : 32;
      const total = (axis === "row" ? wrap2.clientWidth : wrap2.clientHeight) - handlePx;
      if (total <= 0) return;

      const startSize = Math.round(total * 0.30); // 70/30 split
      const endSize   = Math.round(total * 0.15); // 85/15 split
      setObSize(prev => (axis === "row" ? { ...prev, w: startSize } : { ...prev, h: startSize }));

      const t1 = setTimeout(() => {
        if (cancelled) return;
        setObResizeIntro(true);
        setObSize(prev => (axis === "row" ? { ...prev, w: endSize } : { ...prev, h: endSize }));
        const t2 = setTimeout(() => { if (!cancelled) setObResizeIntro(false); }, 700);
        return () => clearTimeout(t2);
      }, 500);
      return () => clearTimeout(t1);
    });

    return () => { cancelled = true; cancelAnimationFrame(raf); };
  }, [activeSection]);

  const openCoinPicker = (anchor?: HTMLElement | null) => {
    pickerTargetRef.current = null;
    const anchorEl = anchor ?? coinPickerBtnRef.current;
    if (anchorEl) {
      const rect = anchorEl.getBoundingClientRect();
      setCoinPickerPos({ top: rect.bottom + 8, left: rect.left });
    }
    setCoinPickerOpen((v) => {
      if (v) setCoinSearch("");
      return !v;
    });
    fetchCoin24hTickers(COINS)
      .then(setCoinTickers)
      .catch(() => {});
  };

  const closeCoinPicker = () => {
    // The search input has autoFocus, which pops the iOS keyboard. In the
    // native WKWebView app, dismissing it doesn't always fully revert the
    // viewport shift the keyboard caused, leaving the page stuck scrolled
    // down with a blank gap at the top. Blurring before the input unmounts
    // gives iOS a cleaner dismiss, and the scroll reset (after the keyboard
    // dismiss animation finishes) corrects it if that alone isn't enough.
    (document.activeElement as HTMLElement | null)?.blur?.();
    pickerTargetRef.current = null;
    setCoinPickerOpen(false);
    setCoinSearch("");
    setTimeout(() => {
      window.scrollTo(0, 0);
      document.body.scrollTop = 0;
      document.documentElement.scrollTop = 0;
    }, 300);
  };

  // Keyboard-aware sizing for the mobile/iOS bottom sheet variant — the
  // search input autoFocuses, so the keyboard pops immediately. The sheet
  // is `bottom: 0` (pinned to the screen's actual bottom edge), so
  // shrinking `height` ALONE only moved its top edge down — the bottom
  // portion stayed exactly where it was, still sitting underneath the
  // keyboard the whole time. Setting `bottom` to the keyboard's height
  // lifts the sheet's bottom edge to sit right above the keyboard instead,
  // and shrinking `height` by that same amount keeps the top edge fixed
  // in place rather than drifting as bottom moves. KEYBOARD_OVERLAP_PX
  // intentionally undershoots that by a bit — landing the sheet's bottom
  // edge/rounded corner exactly flush against the keyboard showed as a
  // visible seam; tucking it slightly behind instead hides that edge
  // under the keyboard's own opaque surface.
  const KEYBOARD_OVERLAP_PX = 32;
  // The sheet is the shared BottomSheet (position:relative inside its
  // bottom-aligned backdrop, so `bottom` lifts it), found by its class.
  const coinPickerSheetRef = {
    get current() { return document.querySelector<HTMLElement>(".bs-sheet.coin-picker-bs"); },
  };
  useEffect(() => {
    if (!coinPickerOpen) return;
    const showSub = Keyboard.addListener("keyboardWillShow", (info) => {
      if (coinPickerSheetRef.current) {
        coinPickerSheetRef.current.style.bottom = `${info.keyboardHeight - KEYBOARD_OVERLAP_PX}px`;
        // max(...) floors it at 300px — on a device/situation where
        // keyboardHeight ever comes back unexpectedly large relative to
        // the screen (a small phone, a floating/split iPad keyboard,
        // etc.), 88vh minus that could otherwise shrink the sheet to
        // something unusably small instead of just a shorter list. The
        // +KEYBOARD_OVERLAP_PX here balances the -KEYBOARD_OVERLAP_PX
        // above so the sheet's TOP edge doesn't also shift when the
        // bottom tucks in behind the keyboard.
        coinPickerSheetRef.current.style.height = `max(300px, calc(88vh - ${info.keyboardHeight}px + ${KEYBOARD_OVERLAP_PX}px))`;
      }
    });
    const hideSub = Keyboard.addListener("keyboardWillHide", () => {
      if (coinPickerSheetRef.current) {
        coinPickerSheetRef.current.style.bottom = "";
        coinPickerSheetRef.current.style.height = "";
      }
    });
    return () => {
      showSub.then((s) => s.remove());
      hideSub.then((s) => s.remove());
    };
  }, [coinPickerOpen]);

  const [leverageOpen, setLeverageOpen] = useState(false);
  const [learnOpen, setLearnOpen] = useState(false);
  const [tutorialOpen, setTutorialOpen] = useState(false);
  const [chartZone, setChartZone] = useState<ZoneResult | null>(null);
  const [chartPrice, setChartPrice] = useState(0);
  // OrderFlowPanel's "Today's Story" feed — same events PriceChart.tsx's
  // own ChartEventAnnotations already computes for its on-chart dots.
  const [chartEvents, setChartEvents] = useState<ChartEvent[]>([]);
  // Lifted out of the chart/markets-only layout block below so it's the
  // exact same element (never remounted, never double-mounted) whichever
  // page renders it — Paper Trading/Order Flow Pressure now also show on
  // every OTHER page's mobile view (see the post-Suspense block further
  // down), not just Chart/Markets.
  const chartRightColEl = (
    <div className="chart-right-col">
      <PaperTradingCard coin={coin} onOpen={() => setActiveSection("riskcalc")} onOpenAuth={onOpenAuth} />
      {/* <OrderBook coin={coin} onOpenUpgrade={onOpenUpgrade} /> */}
      <OrderFlowPanel coin={coin} events={chartEvents} />
    </div>
  );
  // Chart-page layout picker (wide desktop only, >=961px — same threshold
  // Daily Brief itself already requires). Three user-selectable arrangements
  // of the same three blocks (chart / chart-right-col / Daily Brief), see
  // the top-nav-bar's .top-nav-layout-* dropdown and .chart-layout-- rules in App.css:
  //   "2col" — col1 chart, col2 stacks chart-right-col above Daily Brief.
  //   "3col" — three side-by-side columns, one block each.
  // Persisted so the choice survives a reload (an old saved "2row" falls
  // back to 2col).
  // Layout pickers removed (top-bar icons gone): the chart page always uses
  // the CoinMarketCap layout ("2col" branch); Markets is one column with
  // the stories carousel on top.
  const chartLayoutMode = "2col" as "2col" | "3col";
  // Shared mount point for both Paper Trading's column (rendered directly
  // below) and Buy Signals' own portaled column (BuySignals.tsx's
  // columnTarget prop) — :empty in CSS collapses this to nothing when
  // neither is active, so nothing has to separately track "is anything
  // in here" for layout purposes. State, not a plain ref — passing
  // columnTarget={someRef.current} as a prop would hand BuySignals
  // whatever that ref held during the PREVIOUS commit (refs update after
  // commit, not during render), so the very first render always sees
  // null/stale regardless of whether the node already exists; a callback
  // ref into state re-renders once the real node is there instead.
  const [activatedPanelsRailEl, setActivatedPanelsRailEl] = useState<HTMLElement | null>(null);
  // "2col" mode only: Paper Trading / Order Flow Pressure / Order Book
  // shown one at a time as tabs instead of stacked (3col/2row keep the
  // original stacked chartRightColEl, unaffected — scoped to this one
  // layout per explicit request). Persisted (same localStorage pattern as
  // chartLayoutMode just above) so whichever tab was selected survives a
  // refresh or navigating away and back instead of resetting every time.
  const [rightColTab, setRightColTab] = useState<"paper" | "flow" | "orderbook" | "posintel">(() => {
    const saved = localStorage.getItem("rightColTab");
    return saved === "flow" || saved === "orderbook" || saved === "posintel" ? saved : "paper";
  });
  // Mobile tabs: Paper Trading / Position Intelligence / Order Flow
  // Pressure (Order Book has its own tab above the chart there). Desktop
  // keeps Paper Trading / Order Flow Pressure / Order Book. A saved tab
  // the current set doesn't have falls back to Paper Trading.
  const rightColTabEff = !isWideDesktop
    ? (rightColTab === "orderbook" ? "paper" : rightColTab)
    : (rightColTab === "posintel" ? "paper" : rightColTab);
  useEffect(() => {
    localStorage.setItem("rightColTab", rightColTab);
  }, [rightColTab]);
  // Measured sliding glow-underline position (fancy-tabs sketch option A)
  // — same measure-and-position approach as CandleWatcher's interval
  // pills, since the three labels are different widths.
  const crcTabRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [crcHighlight, setCrcHighlight] = useState<{ left: number; width: number } | null>(null);
  useLayoutEffect(() => {
    const el = crcTabRefs.current[rightColTabEff];
    if (el) setCrcHighlight({ left: el.offsetLeft, width: el.offsetWidth });
  }, [rightColTabEff]);
  // Hoisted to component scope (same reasoning as chartRightColEl just
  // above) so every other page's desktop "Paper Trading" flyout
  // (.activated-panels-rail further down) can reuse the exact same
  // tabbed Paper Trading / Order Flow Pressure / Order Book interface
  // the Chart page's own 2col layout uses, instead of a bare stacked
  // column with no tabs at all.
  const chartRightColTabbedEl = (
    <div className="chart-right-col chart-right-col--tabbed">
      {/* Glow underline (fancy-tabs sketch option A) — a thin
          gradient bar that shimmers continuously and glows
          under the active tab, sliding/resizing between them;
          the icon pops with a little overshoot on switch. */}
      <div className="crc-tabs" role="tablist" aria-label={t("appShell.tabs.tradeToolsAria")}>
        {([
          {
            key: "paper" as const,
            label: t("appShell.tabs.paperTrading"),
            icon: (
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="2" y="6" width="20" height="13" rx="3" />
                <path d="M2 10.5h20" />
                <circle cx="16.5" cy="14.5" r="1.4" fill="currentColor" stroke="none" />
              </svg>
            ),
          },
          {
            key: "flow" as const,
            label: t("appShell.tabs.orderFlowPressure"),
            icon: (
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M3 17l5-6 4 3 5-8 4 5" />
              </svg>
            ),
          },
          {
            key: "orderbook" as const,
            label: t("appShell.tabs.orderBook"),
            icon: (
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <line x1="4" y1="7" x2="20" y2="7" />
                <line x1="4" y1="12" x2="20" y2="12" />
                <line x1="4" y1="17" x2="14" y2="17" />
              </svg>
            ),
          },
          {
            key: "posintel" as const,
            label: t("appShell.tabs.positionIntelligence"),
            icon: (
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="9" />
                <circle cx="12" cy="12" r="5" />
                <circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none" />
              </svg>
            ),
          },
        ] as const)
          .filter((tb) => (!isWideDesktop ? tb.key !== "orderbook" : tb.key !== "posintel"))
          .sort((a, b) => {
            const order = !isWideDesktop ? ["paper", "posintel", "flow"] : ["paper", "flow", "orderbook"];
            return order.indexOf(a.key) - order.indexOf(b.key);
          })
          .map(({ key, label, icon }) => (
          <button
            key={key}
            ref={(el) => { crcTabRefs.current[key] = el; }}
            type="button"
            role="tab"
            aria-selected={rightColTabEff === key}
            className={`crc-tab${rightColTabEff === key ? " active" : ""}`}
            onClick={() => setRightColTab(key)}
          >
            <span className="crc-tab-icon">{icon}</span>
            {label}
          </button>
        ))}
        {crcHighlight && (
          <div
            className="crc-tab-highlight"
            style={{ transform: `translateX(${crcHighlight.left}px)`, width: crcHighlight.width }}
          />
        )}
      </div>
      {/* No `key` on either panel — both PaperTradingCard and
          OrderFlowPanel must stay the exact same mounted
          instance across tab switches (live polling/state),
          so the per-switch entrance animation below comes
          from .crc-tab-panel-enter's CSS animation
          restarting on its own whenever a display:none panel
          toggles back to display:flex — no remount needed. */}
      <div className="crc-tab-panel crc-tab-panel-enter" style={{ display: rightColTabEff === "paper" ? "flex" : "none" }}>
        <PaperTradingCard coin={coin} onOpen={() => setActiveSection("riskcalc")} onOpenAuth={onOpenAuth} />
      </div>
      <div className="crc-tab-panel crc-tab-panel-enter" style={{ display: rightColTabEff === "flow" || rightColTabEff === "orderbook" ? "flex" : "none" }}>
        <OrderFlowPanel coin={coin} events={chartEvents} view={rightColTabEff === "orderbook" ? "orderbook" : "flow"} />
      </div>
      {!isWideDesktop && (
        <div className="crc-tab-panel crc-tab-panel-enter" style={{ display: rightColTabEff === "posintel" ? "flex" : "none" }}>
          <PositionIntelligence coin={coin} onOpenAuth={onOpenAuth} onOpenUpgrade={onOpenUpgrade} showHeader={false} />
        </div>
      )}
    </div>
  );
  // Chart page (desktop, CoinMarketCap layout): right column with two
  // tabs — Paper Trading | Order Book (CMC's "Community | Trade" look).
  // Both panels stay mounted so each keeps its live state across switches.
  type TradeColTab = "paper" | "posintel" | "orderbook" | "flow";
  // Desktop chart page: "Peers for comparison" shows only after the coin
  // panel's "Compare {coin}" button is clicked.
  const [peersOpen, setPeersOpen] = useState(false);
  const peersRef = useRef<HTMLDivElement>(null);
  const [tradeColTab, setTradeColTab] = useState<TradeColTab>(() => {
    const v = localStorage.getItem("tradeColTab");
    return v === "posintel" || v === "orderbook" || v === "flow" ? v : "paper";
  });
  useEffect(() => { localStorage.setItem("tradeColTab", tradeColTab); }, [tradeColTab]);
  const chartTradeColEl = (
    <div className="cmc-rcol">
      <div className="cmc-rtabs" role="tablist" aria-label={t("appShell.tabs.tradeToolsAria")}>
        {([
          {
            key: "paper" as const,
            label: t("appShell.tabs.paperTrading"),
            icon: (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="2" y="6" width="20" height="13" rx="3" />
                <path d="M2 10.5h20" />
                <circle cx="16.5" cy="14.5" r="1.4" fill="currentColor" stroke="none" />
              </svg>
            ),
          },
          {
            key: "orderbook" as const,
            label: t("appShell.tabs.orderBook"),
            icon: (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <line x1="4" y1="7" x2="20" y2="7" />
                <line x1="4" y1="12" x2="20" y2="12" />
                <line x1="4" y1="17" x2="14" y2="17" />
              </svg>
            ),
          },
          {
            key: "posintel" as const,
            label: t("appShell.tabs.positionIntelligence"),
            icon: (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="9" />
                <circle cx="12" cy="12" r="5" />
                <circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none" />
              </svg>
            ),
          },
          {
            key: "flow" as const,
            label: t("appShell.tabs.orderFlowPressure"),
            icon: (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M3 17l5-6 4 3 5-8 4 5" />
              </svg>
            ),
          },
        ]).map(({ key, label, icon }) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tradeColTab === key}
            className={`cmc-rtab${tradeColTab === key ? " cmc-rtab--on" : ""}`}
            onClick={() => setTradeColTab(key)}
            title={label}
            aria-label={label}
          >
            {icon}
            {/* Only the open tab shows its name; the rest collapse to icons. */}
            <span className="cmc-rtab-label">{label}</span>
          </button>
        ))}
      </div>
      <div className="cmc-rbody" style={{ display: tradeColTab === "paper" ? "flex" : "none" }}>
        <PaperTradingCard
          coin={coin}
          onOpen={() => setActiveSection("riskcalc")}
          onOpenAuth={onOpenAuth}
          inTabRow
          onViewClosed={() => window.dispatchEvent(new CustomEvent("chart-bottom-tab", { detail: { tab: "history" } }))}
        />
        {/* CMC-style "<COIN> Insights" (Show/Hide), below the ticket. */}
        <TradeInsights
          coin={coin}
          onAsk={(prompt) => window.dispatchEvent(new CustomEvent("open-trading-agent-with-prompt", { detail: { prompt } }))}
        />
      </div>
      <div className="cmc-rbody" style={{ display: tradeColTab === "posintel" ? "flex" : "none" }}>
        <PositionIntelligence coin={coin} onOpenAuth={onOpenAuth} onOpenUpgrade={onOpenUpgrade} showHeader={false} />
      </div>
      <div className="cmc-rbody cmc-rbody--ob" style={{ display: tradeColTab === "orderbook" || tradeColTab === "flow" ? "flex" : "none" }}>
        <OrderFlowPanel coin={coin} events={chartEvents} view={tradeColTab === "flow" ? "flow" : "orderbook"} hideLiveBadge />
      </div>
    </div>
  );
  // Paper Trading column: same tab-row header as chartFlowColEl above —
  // Paper Trading / Position Intelligence, LIVE on the right. Both panels
  // stay mounted (display toggle, not conditional render) so Paper
  // Trading keeps its live state across tab switches.
  const [paperColTab, setPaperColTab] = useState<"paper" | "posintel">(() => {
    return localStorage.getItem("paperColTab") === "posintel" ? "posintel" : "paper";
  });
  useEffect(() => {
    localStorage.setItem("paperColTab", paperColTab);
  }, [paperColTab]);
  const chartPaperColEl = (
    <div className="chart-right-col chart-right-col--tabbed chart-right-col--paper">
      <div className="crc-tabs" role="tablist" aria-label={t("appShell.tabs.tradeToolsAria")}>
        {([
          {
            key: "paper" as const,
            label: t("appShell.tabs.paperTrading"),
            icon: (
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="2" y="6" width="20" height="13" rx="3" />
                <path d="M2 10.5h20" />
                <circle cx="16.5" cy="14.5" r="1.4" fill="currentColor" stroke="none" />
              </svg>
            ),
          },
          {
            key: "posintel" as const,
            label: t("appShell.tabs.positionIntelligence"),
            icon: (
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="9" />
                <circle cx="12" cy="12" r="5" />
                <circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none" />
              </svg>
            ),
          },
        ]).map(({ key, label, icon }) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={paperColTab === key}
            className={`crc-tab${paperColTab === key ? " active" : ""}`}
            onClick={() => setPaperColTab(key)}
          >
            <span className="crc-tab-icon">{icon}</span>
            {label}
            {paperColTab === key && <span className="crc-tab-underline" />}
          </button>
        ))}
      </div>
      <div className="crc-tab-panel crc-tab-panel-enter" style={{ display: paperColTab === "paper" ? "flex" : "none" }}>
        <PaperTradingCard
          coin={coin}
          onOpen={() => setActiveSection("riskcalc")}
          onOpenAuth={onOpenAuth}
          inTabRow
          // Chart page's own bottom panel has the full trade History tab;
          // everywhere else (this same column is the desktop flyout on
          // other pages) it falls back to the Trade Manager page.
          // From other pages (desktop): go to the Trade (#chart) page and
          // open History there — the panel picks the request up on mount
          // (ChartBottomPanel: chartBottomTab + chartBottomScroll).
          onViewClosed={!isWideDesktop ? undefined : activeSection === "chart"
            ? () => window.dispatchEvent(new CustomEvent("chart-bottom-tab", { detail: { tab: "history" } }))
            : () => {
                try {
                  localStorage.setItem("chartBottomTab", "history");
                  sessionStorage.setItem("chartBottomScroll", "1");
                } catch { /* ignore */ }
                setActiveSection("chart");
              }}
        />
      </div>
      <div className="crc-tab-panel crc-tab-panel-enter" style={{ display: paperColTab === "posintel" ? "flex" : "none" }}>
        <PositionIntelligence coin={coin} onOpenAuth={onOpenAuth} onOpenUpgrade={onOpenUpgrade} showHeader={false} />
      </div>
    </div>
  );
  const [chartFullscreen, setChartFullscreen] = useState(false);
  // true once we've pushed a history entry for the Advance Price Chart
  // page this session — guards onNavigateBack below from calling
  // history.back() into whatever was open before the app loaded if the
  // user somehow lands directly on #advance-chart without having
  // navigated there via the chart's own Full Screen button.
  const advanceChartPushedRef = useRef(false);
  // Mobile only — tapping Full Screen on the compact chart opens the real
  // Advance Chart page (<PriceChart pageMode>) as a draggable bottom sheet
  // over the current screen instead of a hard section navigation (which is
  // what still happens on desktop, unchanged, via advanceChartPushedRef
  // above). No history/hash wiring on purpose — this is a local overlay,
  // not a real route change, so back/forward navigation is untouched.
  const [mobileAdvanceChartOpen, setMobileAdvanceChartOpen] = useState(false);

  // Value intentionally unread — the bullish/bearish banner render is
  // disabled below, but the computation stays wired up so it's a one-line
  // re-add (destructure priceAlert back in + restore the JSX) to bring back.
  const [, setPriceAlert] = useState<{
    message: string;
    type: "bullish" | "bearish";
    key: number;
  } | null>(null);
  const prevPriceStatusRef = useRef<"bullish" | "bearish" | null>(null);

  const zoneStatus = (zone: typeof chartZone): "bullish" | "bearish" | null => {
    if (!zone) return null;
    const s = zone.signal;
    if (s === "strong-buy" || s === "buy" || s === "oversold") return "bullish";
    if (s === "strong-sell" || s === "sell" || s === "overbought")
      return "bearish";
    return null;
  };

  useEffect(() => {
    if (btcData) setError("");
  }, [btcData]);

  // Sync URL hash to the active section — pushState, not replaceState.
  // replaceState overwrites the *current* entry instead of adding a new
  // one, so the browser's history stack never actually accumulated a
  // step per section visited: Back would skip straight past every page
  // you'd navigated through and leave the app entirely. Two guards keep
  // this from also breaking Back/Forward itself:
  //   - skip the very first run (mount) — otherwise the initial section
  //     pushes a duplicate entry on top of the one already at that same
  //     hash from the page's own initial load, and Back would need two
  //     presses to actually go anywhere.
  //   - skip when the change came FROM the hashchange handler below (a
  //     real Back/Forward) — otherwise handling that event by calling
  //     setActiveSection would loop back through this effect and push
  //     yet another entry, turning one Back press into "go back, then
  //     silently get a new Forward entry appended right after it".
  const isFirstHistorySyncRef = useRef(true);
  const skipNextHistoryPushRef = useRef(false);
  // Position in the app's own page history (0 = the page the app opened
  // on) — lets the edge swipe know whether there's anything to go back to.
  const historyIdxRef = useRef(0);
  // iOS-style page transitions on every page change (not the first render):
  //  • going back (header chevron or browser/system back) → "pop": the page
  //    you return to slides in from the left;
  //  • opening a page → "push": it slides in from the right.
  const navBackRef = useRef(false);
  const firstPageAnimRef = useRef(true);
  useEffect(() => {
    if (firstPageAnimRef.current) { firstPageAnimRef.current = false; return; }
    const back = navBackRef.current;
    navBackRef.current = false;
    const el = mainContentRef.current;
    if (!el) return;
    el.classList.remove("page-pop", "page-push");
    void el.offsetWidth; // restart the animation
    el.classList.add(back ? "page-pop" : "page-push");
    const id = window.setTimeout(() => el.classList.remove("page-pop", "page-push"), 450);
    return () => window.clearTimeout(id);
  }, [activeSection]);
  // The chart page's URL is /chart/<coin> (see urlFor), so it follows the
  // coin too: switching coins on the chart page replaces the entry (no
  // extra Back step per coin); changing page pushes a new one.
  const lastHistorySectionRef = useRef(activeSection);
  useEffect(() => {
    const want = urlFor(activeSection, coin);
    const here = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (isFirstHistorySyncRef.current) {
      isFirstHistorySyncRef.current = false;
      // Normalize the landing URL in place (no extra history entry): a bare
      // URL, or an old #trade / #chart link, gets its canonical address.
      historyIdxRef.current = 0;
      lastHistorySectionRef.current = activeSection;
      // Leave sign-in callbacks alone (Supabase reads its tokens from the
      // #fragment itself and cleans the URL afterwards).
      if (/access_token|refresh_token|error_description|type=/.test(window.location.hash)) return;
      // Keep a coin-page section anchor (/chart/bitcoin#technicals).
      const anchor = window.location.hash.slice(1);
      const keep = activeSection === "chart" && (DESK_ANCHORS as readonly string[]).includes(anchor) ? `#${anchor}` : "";
      if (here !== want + keep) window.history.replaceState({ appIdx: 0 }, "", want + keep);
      return;
    }
    const sectionChanged = lastHistorySectionRef.current !== activeSection;
    lastHistorySectionRef.current = activeSection;
    if (skipNextHistoryPushRef.current) {
      skipNextHistoryPushRef.current = false;
      return;
    }
    // Same address as the current entry — don't stack a duplicate, or
    // Back/swipe-back would need an extra press to actually go anywhere.
    if (here === want) return;
    if (!sectionChanged) {
      window.history.replaceState(window.history.state, "", want);
      return;
    }
    historyIdxRef.current += 1;
    window.history.pushState({ appIdx: historyIdxRef.current }, "", want);
  }, [activeSection, coin]);

  // Phones / apps: remember how far down each history entry was scrolled,
  // so going Back lands where the user left that page (not at the top).
  // Each entry remembers WHICH scroller it was (the content area or the
  // window) and only that one is ever restored. Scrolling the window when
  // the content area is the real scroller shifted the iOS WKWebView's touch
  // layout away from what's drawn — every tap after Back hit empty <html>.
  const scrollByIdxRef = useRef<Record<number, { y: number; win: boolean }>>({});
  const restoreYRef = useRef<number | null>(null);
  const isDesktopWidthRef = useRef(isDesktopWidth);
  isDesktopWidthRef.current = isDesktopWidth;
  useEffect(() => {
    const el = mainContentRef.current;
    const onEl = () => {
      if (restoreYRef.current !== null || !el) return; // mid-restore: keep the target
      scrollByIdxRef.current[historyIdxRef.current] = { y: el.scrollTop, win: false };
    };
    const onWin = () => {
      if (restoreYRef.current !== null) return;
      // Only counts when the content area itself isn't the one scrolled.
      if (el && el.scrollTop > 0) return;
      scrollByIdxRef.current[historyIdxRef.current] = { y: window.scrollY, win: true };
    };
    el?.addEventListener("scroll", onEl, { passive: true });
    window.addEventListener("scroll", onWin, { passive: true });
    return () => { el?.removeEventListener("scroll", onEl); window.removeEventListener("scroll", onWin); };
  }, []);
  const restoreScroll = (y: number, win: boolean, maxMs = 2500) => {
    restoreYRef.current = y;
    const started = performance.now();
    let stop = false;
    const cancel = () => { stop = true; };
    window.addEventListener("touchstart", cancel, { once: true, passive: true });
    window.addEventListener("wheel", cancel, { once: true, passive: true });
    // The page's content loads in after the switch — keep nudging until the
    // page is tall enough to reach the saved spot (or ~2.5s passes).
    const tick = () => {
      const el = mainContentRef.current;
      if (!stop) {
        if (win) window.scrollTo(0, y);
        else if (el && el.scrollHeight > el.clientHeight + 1) el.scrollTop = y;
      }
      const cur = win ? window.scrollY : el?.scrollTop ?? 0;
      if (stop || Math.abs(cur - y) < 2 || performance.now() - started > maxMs) {
        restoreYRef.current = null;
        window.removeEventListener("touchstart", cancel);
        window.removeEventListener("wheel", cancel);
        return;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  };

  // Coming back from a static page (the /learn guides) is a full page load,
  // so the app starts at the top. Remember where we were when the page is
  // left, and put it back when we return — by browser Back or by the guide's
  // breadcrumb/logo link — so the visitor lands where they clicked.
  useEffect(() => {
    if (Capacitor.isNativePlatform()) return;
    const KEY = "coinhintz.returnScroll";
    const save = () => {
      const el = mainContentRef.current;
      const elY = el?.scrollTop ?? 0;
      try {
        sessionStorage.setItem(KEY, JSON.stringify({
          path: window.location.pathname, y: elY > 0 ? elY : window.scrollY, win: !(elY > 0), t: Date.now(),
        }));
      } catch { /* storage blocked */ }
    };
    window.addEventListener("pagehide", save);
    try {
      const raw = sessionStorage.getItem(KEY);
      const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
      let fromLearn = false;
      try { const r = new URL(document.referrer); fromLearn = r.origin === location.origin && r.pathname.startsWith("/learn"); } catch { /* no referrer */ }
      if (raw && (nav?.type === "back_forward" || fromLearn)) {
        const s = JSON.parse(raw) as { path: string; y: number; win: boolean; t: number };
        if (s.path === window.location.pathname && s.y > 0 && Date.now() - s.t < 30 * 60_000) {
          // Markets fills in as data arrives — allow a few seconds to reach it.
          restoreScroll(s.y, s.win, 6000);
        }
      }
    } catch { /* bad entry */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Handle browser back/forward (path and #hash changes both fire popstate).
  useEffect(() => {
    const onPop = () => {
      const idx = (window.history.state as { appIdx?: number } | null)?.appIdx;
      historyIdxRef.current = typeof idx === "number" ? idx : 0;
      const saved = scrollByIdxRef.current[historyIdxRef.current];
      // Native app: the window never scrolls there (the content area does) —
      // never restore a window offset in it.
      const winOk = !Capacitor.isNativePlatform();
      if (!isDesktopWidthRef.current && saved && saved.y > 0 && (!saved.win || winOk)) restoreScroll(saved.y, saved.win);
      const loc = readLocation();
      const sec = loc.section ?? "markets";
      skipNextHistoryPushRef.current = true;
      // Browser/system back (and forward) → animate as "back" (from the left).
      navBackRef.current = true;
      setActiveSection(sec);
      if (loc.coin) {
        setCoin(loc.coin as CoinSymbol);
        clearCandleCache();
      }
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  // Every page switch starts at the top — the scroll area is shared, so
  // without this, opening a coin from halfway down Markets landed halfway
  // down the chart page. (A coin-page #anchor still jumps afterwards.)
  const firstSectionRef = useRef(true);
  useLayoutEffect(() => {
    if (firstSectionRef.current) { firstSectionRef.current = false; return; }
    if (restoreYRef.current !== null) return; // Back: restoring the saved spot
    mainContentRef.current?.scrollTo({ top: 0 });
    window.scrollTo({ top: 0 });
  }, [activeSection]);

  // Desktop coin page: the tab highlight (and the #anchor) follow whichever
  // section is in the middle of the screen; back above them → "Chart".
  // Opening a link with an anchor (e.g. #seasonals) lands on that section.
  useEffect(() => {
    if (activeSection !== "chart" || !isDesktopWidth) return;
    const ids = ["overview", ...DESK_ANCHORS] as DeskTab[];
    const els = ids
      .map((id) => (id === "overview" ? document.querySelector(".price-chart-container") : document.getElementById(`coin-sec-${id}`)))
      .filter(Boolean) as Element[];
    if (!els.length) return;
    const io = new IntersectionObserver((entries) => {
      if (Date.now() < coinSpyLockRef.current) return;
      const hit = entries.find((e) => e.isIntersecting);
      if (!hit) return;
      const id = hit.target.classList.contains("price-chart-container")
        ? "overview"
        : (hit.target.id.replace("coin-sec-", "") as DeskTab);
      setCoinTab(id);
      const base = `${window.location.pathname}${window.location.search}`;
      const want = id === "overview" ? base : `${base}#${id}`;
      if (`${window.location.pathname}${window.location.search}${window.location.hash}` !== want) {
        window.history.replaceState(window.history.state, "", want);
      }
    }, { rootMargin: "-45% 0px -50% 0px" });
    els.forEach((el) => io.observe(el));
    // Landing with an anchor: jump to it once the sections have laid out
    // (held so the scroll-follow doesn't reset it to Chart meanwhile).
    const anchor = (initialCoinAnchorUsed ? "" : INITIAL_COIN_ANCHOR) as DeskTab;
    let t = 0;
    let t2 = 0;
    if ((DESK_ANCHORS as readonly string[]).includes(anchor)) {
      coinSpyLockRef.current = Date.now() + 3500;
      setCoinTab(anchor);
      // Marked used only once it actually runs (a re-run of this effect
      // cancels the timer and tries again). Sections above keep loading and
      // growing, so it re-aligns once more a moment later.
      t = window.setTimeout(() => { initialCoinAnchorUsed = true; goCoinSection(anchor); }, 900);
      t2 = window.setTimeout(() => {
        coinSpyLockRef.current = Date.now() + 800;
        document.getElementById(`coin-sec-${anchor}`)?.scrollIntoView({ block: "start" });
      }, 2600);
    }
    return () => { io.disconnect(); window.clearTimeout(t); window.clearTimeout(t2); };
  }, [activeSection, isDesktopWidth, coin, goCoinSection]);

  // Per-page title + description, so each coin's chart page reads well in
  // search results and browser tabs.
  useEffect(() => {
    const name = COINS.find((c) => c.symbol === coin)?.name ?? coin;
    // Tool pages: "<page name> | Coinhintz" (same as the prerendered HTML,
    // scripts/prerender-seo.mjs) instead of resetting to the generic title.
    // English: the same searchable titles as the prerendered pages
    // (scripts/prerender-seo.mjs PAGE_TITLE); other languages use the
    // translated nav label.
    const SEO_TITLE_EN: Record<string, string> = {
      news: "Crypto News Today", heatmap: "Liquidation Heatmap", onchain: "On-Chain Crypto Data",
      positions: "Long/Short Ratio", htf: "Higher-Timeframe Crypto Analysis", orderflow: "Order Flow & Smart Money",
      signals: "Crypto Trading Signals", fundingbot: "Crypto Funding Rates", riskcalc: "Crypto Position Size Calculator",
      marketheatmap: "Crypto Market Heatmap",
    };
    const navLabel = activeSection !== "markets" && NAV_ITEMS.some((n) => n.id === activeSection)
      ? ((i18n.language || "en").startsWith("en") && SEO_TITLE_EN[activeSection]) || t(`nav.${activeSection}`, { defaultValue: "" })
      : "";
    const title = activeSection === "chart"
      ? t("appShell.meta.chartTitle", { name, coin })
      : navLabel
        ? `${navLabel} | Coinhintz`
        : t("appShell.meta.defaultTitle");
    const desc = activeSection === "chart"
      ? t("appShell.meta.chartDesc", { name, coin })
      : t("appShell.meta.defaultDesc");
    document.title = title;
    let meta = document.querySelector<HTMLMetaElement>('meta[name="description"]');
    if (!meta) {
      meta = document.createElement("meta");
      meta.name = "description";
      document.head.appendChild(meta);
    }
    meta.content = desc;
    let canon = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    if (!canon) {
      canon = document.createElement("link");
      canon.rel = "canonical";
      document.head.appendChild(canon);
    }
    canon.href = `${window.location.origin}${pathFor(activeSection, coin)}`;
  }, [activeSection, coin, t]);

  // Global search keyboard shortcut (Cmd+K / Ctrl+K) — routed through the
  // same openGlobalSearch() the nav button uses (not a bare setGlobalSearch
  // toggle) so the anchored dropdown still knows where .top-nav-search
  // actually sits even when opened from the keyboard, not a click on it.
  // globalSearch is a real dependency here (not read via a functional
  // updater) specifically so openGlobalSearch — itself a plain top-level
  // call, not nested inside setState — only ever runs once per real
  // keypress, not twice under StrictMode's dev double-invoke of updaters.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        if (globalSearch) setGlobalSearch(false);
        else openGlobalSearch();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [globalSearch]);

  // Close mobile nav when section changes
  useEffect(() => {
    setMobileNavOpen(false);
  }, [activeSection]);

  // Close the other top-bar flyout panels on page navigation — none of
  // them were wired to activeSection at all (only to each other, to stay
  // mutually exclusive). Paper Trading is deliberately excluded: once
  // enabled it should stay visible on every page until the user closes
  // it themselves, not reset on every navigation like these transient
  // overlays do.
  useEffect(() => {
    // Same "tell it to clean up" dispatch the mutual-exclusion effects
    // above already use for this one specifically, not a direct
    // setSignalsOpen(false) — its own listener owns closing it.
    if (signalsOpen) window.dispatchEvent(new CustomEvent("close-buy-signals"));
    setAssetPanelOpen(false);
    setProfileOpen(false);
    setGlobalSearch(false);
    setDailyBriefPanelOpen(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSection]);

  // Left-edge swipe right = Back (like a browser / iOS), with a round ←
  // indicator that follows the finger. On the first page (nothing to go
  // back to) it opens the side menu instead. Swipe left closes the menu.
  const backSwipeRef = useRef<HTMLDivElement>(null);
  // Publishes where the mobile header ends (--mch-bottom) so full-screen
  // paywalls (BlurGate's .bg-overlay on mobile) start below it — the
  // header, and its menu button, stay visible and tappable on every gated
  // page instead of being covered with no way out but a swipe.
  const mchCleanupRef = useRef<(() => void) | null>(null);
  const mchRef = useCallback((el: HTMLDivElement | null) => {
    mchCleanupRef.current?.();
    mchCleanupRef.current = null;
    const root = document.documentElement;
    if (!el) { root.style.setProperty("--mch-bottom", "0px"); root.style.setProperty("--mch-h", "0px"); return; }
    const update = () => {
      root.style.setProperty("--mch-bottom", `${Math.max(0, Math.round(el.getBoundingClientRect().bottom))}px`);
      // The header's own height (no safe-area / promo offset above it) — the
      // page's top padding under the floating header on phones.
      root.style.setProperty("--mch-h", `${Math.round(el.offsetHeight)}px`);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    const mo = new MutationObserver(() => requestAnimationFrame(update));
    mo.observe(el, { childList: true, subtree: true });
    const flagMo = new MutationObserver(update);
    flagMo.observe(root, { attributes: true, attributeFilter: ["class"] });
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, { passive: true, capture: true });
    mchCleanupRef.current = () => {
      ro.disconnect();
      mo.disconnect();
      flagMo.disconnect();
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, { capture: true });
    };
  }, []);
  const inHorizontalScroller = (el: Element | null) => {
    for (let n = el; n && n !== document.body; n = n.parentElement) {
      if (n.scrollWidth > n.clientWidth + 2) {
        const ox = getComputedStyle(n).overflowX;
        if (ox === "auto" || ox === "scroll") return true;
      }
    }
    return false;
  };
  useEffect(() => {
    const EDGE = 30;
    const THRESHOLD = 70;
    let startX = 0,
      startY = 0,
      fromEdge = false,
      tracking = false;
    // Any overlay with its own horizontal swipe gesture (currently just
    // Agent Ready's .ta-panel — its history rows swipe left/right for
    // delete/pin) needs to opt out of this one entirely, not just win on
    // preventDefault — this is a SEPARATE document-level listener, so it
    // fires regardless of what the touch target's own handlers already did
    // with the same gesture. A touch starting anywhere inside such an
    // overlay is ignored for its whole start-to-end sequence.
    let ignoreThisGesture = false;
    const canGoBack = () => historyIdxRef.current > 0;
    const setIndicator = (dx: number | null) => {
      const el = backSwipeRef.current;
      if (!el) return;
      if (dx == null) { el.style.opacity = "0"; el.style.transform = "translate(-60px, -50%)"; el.classList.remove("back-swipe--ready"); return; }
      const d = Math.min(dx, 110);
      el.style.opacity = String(Math.min(1, d / 40));
      el.style.transform = `translate(${-60 + d * 0.75}px, -50%)`;
      el.classList.toggle("back-swipe--ready", dx > THRESHOLD);
    };
    const onTouchStart = (e: TouchEvent) => {
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      fromEdge = startX < EDGE;
      tracking = false;
      ignoreThisGesture = !!(e.target as Element)?.closest?.(".ta-panel")
        // Advance chart page: it handles its own left-edge "back".
        || !!document.querySelector(".price-chart-container--page")
        // A sheet/modal is open — its own gestures win.
        || !!document.querySelector(".bs-backdrop, .mss-backdrop")
        // Started on something that scrolls sideways (carousels, chip
        // rows) — that swipe belongs to it, not to Back.
        || inHorizontalScroller(e.target as Element | null);
    };
    const onTouchMove = (e: TouchEvent) => {
      if (ignoreThisGesture || !fromEdge || mobileNavOpenRef.current || !canGoBack()) return;
      const dx = e.touches[0].clientX - startX;
      const dy = Math.abs(e.touches[0].clientY - startY);
      if (!tracking && dy > 24 && dy > dx) { fromEdge = false; setIndicator(null); return; }
      if (dx > 8) { tracking = true; setIndicator(dx); }
    };
    const onTouchEnd = (e: TouchEvent) => {
      const wasTracking = tracking;
      tracking = false;
      setIndicator(null);
      if (ignoreThisGesture) return;
      const dx = e.changedTouches[0].clientX - startX;
      const dy = Math.abs(e.changedTouches[0].clientY - startY);
      if (dy > 80) return; // vertical scroll, ignore
      if (!mobileNavOpenRef.current && fromEdge && dx > THRESHOLD) {
        if (canGoBack()) window.history.back();
        else if (!wasTracking) setMobileNavOpen(true);
      } else if (mobileNavOpenRef.current && dx < -50) {
        setMobileNavOpen(false);
      }
    };
    const onTouchCancel = () => { tracking = false; setIndicator(null); };
    document.addEventListener("touchstart", onTouchStart, { passive: true });
    document.addEventListener("touchmove", onTouchMove, { passive: true });
    document.addEventListener("touchend", onTouchEnd, { passive: true });
    document.addEventListener("touchcancel", onTouchCancel, { passive: true });
    return () => {
      document.removeEventListener("touchstart", onTouchStart);
      document.removeEventListener("touchmove", onTouchMove);
      document.removeEventListener("touchend", onTouchEnd);
      document.removeEventListener("touchcancel", onTouchCancel);
    };
  }, []);

  useEffect(() => {
    const current = zoneStatus(chartZone);
    if (current === null) return;
    const prev = prevPriceStatusRef.current;
    if (prev !== current) {
      setPriceAlert({
        message:
          prev === null
            ? current === "bullish"
              ? t("alert.currentlyBullish")
              : t("alert.currentlyBearish")
            : current === "bullish"
              ? t("alert.turnedBullish")
              : t("alert.turnedBearish"),
        type: current,
        key: Date.now(),
      });
      prevPriceStatusRef.current = current;
    }
  }, [chartZone]);

  const formatCurrency = (value: number) =>
    value.toLocaleString("en-US", {
      style: "currency",
      currency: "USD",
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });

  const fetchBTCData = async () => {
    const isInitialLoad = !btcDataRef.current;
    if (isInitialLoad) {
      setLoading(true);
    } else {
      clearCandleCache();
      setRefreshing(true);
    }
    setError("");
    const data = await coinglass.getAllBTCData(coin);
    if (data) {
      setBtcData(data);
      try {
        localStorage.setItem(`btcData_${coin}`, JSON.stringify(data));
      } catch {
        /* quota */
      }
      setRefreshTrigger((prev) => prev + 1);
      setError("");
    } else if (!btcDataRef.current) {
      setError(t("appShell.fetchError"));
    }
    setLoading(false);
    setRefreshing(false);
  };

  const [ptrKey, setPtrKey] = useState(0);
  // Native-only: iOS has no built-in pull-to-refresh for a WKWebView the
  // way a browser tab does, so this reimplements the gesture — reuses the
  // same refresh path as the header logo's manual refresh button.
  const {
    pullDistance: ptrPullDistance,
    progress: ptrProgress,
    refreshing: ptrRefreshing,
    dragging: ptrDragging,
  } = usePullToRefresh(
    mainContentRef,
    // Rebuild the current page in place (no loading screen): bumping
    // ptrKey remounts the page's sections so each fetches its data again,
    // plus the coin's own stats.
    async () => {
      setPtrKey((k) => k + 1);
      await Promise.all([fetchBTCData(), new Promise((r) => setTimeout(r, 600))]);
    },
    { enabled: Capacitor.isNativePlatform() },
  );

  useEffect(() => {
    let cached: Partial<BTCData> | null = null;
    try {
      const raw = localStorage.getItem(`btcData_${coin}`);
      if (raw) cached = JSON.parse(raw) as Partial<BTCData>;
    } catch {
      /* ignore */
    }
    btcDataRef.current = cached;
    setBtcData(cached);
    setLoading(!cached);
    fetchBTCData();
    if (autoRefresh) {
      const interval = setInterval(fetchBTCData, 30000);
      return () => clearInterval(interval);
    }
  }, [autoRefresh, coin]);

  // In-app navigation to a page (menu, search). A paywalled page the user
  // can't open shows its upgrade promo where they are instead of
  // navigating; returns whether it actually navigated.
  // Every Pro/Elite page is gated this way: the explicit list above, plus
  // any nav item with a requiredTier (the chart page stays open — it's
  // reached from Markets for everyone) — EXCEPT the Analysis pages in
  // ALWAYS_OPEN_PAGES, which always open and lock only the parts that need
  // sign-in or a plan, in place on the page.
  const gateFor = (id: SectionId): { tier: Tier; name: string } | undefined => {
    if (ALWAYS_OPEN_PAGES.has(id)) return undefined;
    const paywalled = PAYWALLED_PAGES[id];
    if (paywalled) return { tier: paywalled.tier, name: t(`appShell.features.${id}`, paywalled.name) };
    const item = NAV_ITEMS.find((n) => n.id === id);
    if (!item?.requiredTier || id === "chart") return undefined;
    return { tier: item.requiredTier, name: t(item.labelKey) };
  };
  const openSection = (id: SectionId): boolean => {
    const gate = gateFor(id);
    if (gate && !(user && hasAccess(tier, gate.tier))) {
      // Signed out: remember it — after sign-in we go there if the plan covers it.
      if (!user) setAfterAuth(`section:${id}`);
      setPromoSection(id);
      setMobileNavOpen(false);
      return false;
    }
    setActiveSection(id);
    return true;
  };
  // Same rule for links / typed URLs / back-forward / signing out on a
  // Pro page: a Pro/Elite page never shows without access — go to Markets
  // and show its upgrade promo (sign-in first when signed out). Waits until
  // this account's plan has loaded so paying users aren't bounced.
  useEffect(() => {
    const gate = gateFor(activeSection);
    if (!gate || authLoading) return;
    if (user && profile?.id !== user.id) return;     // plan still loading
    if (user && hasAccess(tier, gate.tier)) return;
    if (!user) setAfterAuth(`section:${activeSection}`);
    setPromoSection(activeSection);
    setActiveSection("markets");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSection, user, profile, tier, authLoading]);
  // The page someone wanted while signed out (promoSection) — once they've
  // signed in and their plan has loaded: if the plan covers it, take them
  // straight there instead of the upgrade screen; if not, the upgrade
  // screen (PaywallPromo) stays up as before.
  useEffect(() => {
    if (!promoSection || !user || authLoading) return;
    if (profile?.id !== user.id) return; // plan still loading
    const gate = gateFor(promoSection);
    if (gate && !hasAccess(tier, gate.tier)) return;
    setActiveSection(promoSection);
    setPromoSection(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [promoSection, user, profile, tier, authLoading]);
  const renderNavItem = (item: (typeof NAV_ITEMS)[number]) => (
    <button
      key={item.id}
      className={`icon-strip-btn${activeSection === item.id ? " active" : ""}`}
      onClick={() => {
        if (!openSection(item.id)) return;
        // Desktop-only: a flat item (never true for a category's own
        // sub-items) closes an open flyout panel instead of leaving it
        // open over a section it no longer matches. Guarded to desktop so
        // mobile's inline accordion state (which this same item.category
        // check would otherwise also touch) is never affected.
        if (isDesktopWidth && !item.category) setOpenNavCategory(null);
      }}
      title={t(item.labelKey)}
    >
      <span className="nav-icon-wrap">
        <NavIcon d={item.d} />
      </span>
      <span className="icon-strip-label">{t(item.labelKey)}</span>
    </button>
  );

  // Market-table layout for the coin picker — sortable Market/Last price/
  // 24h %/Volume columns plus a star-to-pin column, matching a real
  // exchange's own market-selector table. Shared between the desktop
  // positioned-dropdown and the mobile/iOS bottom sheet (coinPickerOpen
  // below) — same content either way, just a different wrapper around it
  // (the old card-list-style version this replaced, coinPickerListContent,
  // is gone — both platforms get the same table now).
  const toggleCoinSort = (key: typeof coinSort.key) => {
    setCoinSort((prev) => prev.key === key ? { key, dir: prev.dir === "desc" ? "asc" : "desc" } : { key, dir: "desc" });
  };
  const coinSortIndicator = (key: typeof coinSort.key) =>
    coinSort.key !== key ? "⇅" : coinSort.dir === "desc" ? "▾" : "▴";
  const fmtTablePrice = (n: number) =>
    n >= 1 ? `$${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}` : `$${n.toFixed(6)}`;
  const fmtTableVolume = (n: number) =>
    n >= 1e9 ? `$${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `$${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `$${(n / 1e3).toFixed(1)}K` : `$${n.toFixed(0)}`;

  const coinPickerTableContent = (
    <>
      <div className="coin-picker-search-wrap">
        <svg
          className="coin-picker-search-icon"
          width="13"
          height="13"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
        >
          <circle cx="11" cy="11" r="8" />
          <line x1="21" y1="21" x2="16.65" y2="16.65" />
        </svg>
        <input
          className="coin-picker-search-input"
          placeholder={t("appShell.coinPicker.search")}
          // Not on iOS native — autoFocus pops the keyboard the instant
          // the sheet opens, before the user's even looked at the list,
          // which ate screen space and felt like it hijacked the sheet on
          // first load. Desktop/web keep it (no on-screen keyboard to pop,
          // so it's just a normal "ready to type" convenience there).
          autoFocus={!Capacitor.isNativePlatform()}
          value={coinSearch}
          onChange={(e) => setCoinSearch(e.target.value)}
          onClick={(e) => e.stopPropagation()}
        />
        {coinSearch && (
          <button className="coin-picker-search-clear" onClick={() => setCoinSearch("")}>✕</button>
        )}
      </div>
      <div className="coin-picker-table">
        <div className="coin-picker-table-row coin-picker-table-header">
          <span className="coin-picker-table-star" aria-hidden="true" />
          <button type="button" className="coin-picker-table-th coin-picker-table-th--market" onClick={() => toggleCoinSort("market")}>
            {t("appShell.coinPicker.market")} <span className="coin-picker-table-sort">{coinSortIndicator("market")}</span>
          </button>
          <button type="button" className="coin-picker-table-th" onClick={() => toggleCoinSort("price")}>
            {t("appShell.coinPicker.lastPrice")} <span className="coin-picker-table-sort">{coinSortIndicator("price")}</span>
          </button>
          <button type="button" className="coin-picker-table-th" onClick={() => toggleCoinSort("change")}>
            {t("appShell.coinPicker.change24h")} <span className="coin-picker-table-sort">{coinSortIndicator("change")}</span>
          </button>
          <button type="button" className="coin-picker-table-th" onClick={() => toggleCoinSort("volume")}>
            {t("appShell.coinPicker.volume")} <span className="coin-picker-table-sort">{coinSortIndicator("volume")}</span>
          </button>
        </div>
        <div className="coin-picker-table-body">
          {COINS.filter((c) => {
            if (!coinSearch) return true;
            const q = coinSearch.toLowerCase();
            return c.symbol.toLowerCase().includes(q) || c.name.toLowerCase().includes(q);
          }).sort((a, b) => {
            // Three tiers, in this exact order: starred, then recently
            // searched/picked (not starred), then everything else — but
            // the ACTIVE COLUMN SORT applies consistently within every
            // tier (including starred/recent), not just the third one.
            // An earlier version sorted the recent tier by raw recency
            // instead, which made clicking "Volume" look broken for any
            // coin that happened to also be recent — the tier boundary is
            // the only thing that's fixed; "which sort order" is still a
            // single answer for the whole table.
            const tierOf = (symbol: string): 0 | 1 | 2 =>
              starredCoins.includes(symbol) ? 0 : recentCoins.includes(symbol) ? 1 : 2;
            const aTier = tierOf(a.symbol);
            const bTier = tierOf(b.symbol);
            if (aTier !== bTier) return aTier - bTier;
            const ta = coinTickers.get(a.symbol);
            const tb = coinTickers.get(b.symbol);
            const dir = coinSort.dir === "desc" ? -1 : 1;
            if (coinSort.key === "market") return dir * a.symbol.localeCompare(b.symbol);
            // A FINITE sentinel, not -Infinity — when both coins are
            // missing ticker data (common before the async fetch resolves,
            // or for any coin a chunk failed to return), -Infinity - -Infinity
            // is NaN, and Array.sort's behavior on a NaN comparator result
            // is implementation-defined. V8 (desktop Chrome) tends to leave
            // things in a still-reasonable order despite this; JavaScriptCore
            // (Safari/iOS WKWebView) visibly does not, which is exactly why
            // this read as "ordering doesn't work" specifically on Frans.
            const MISSING = -1e18;
            const av = coinSort.key === "price" ? ta?.price ?? MISSING : coinSort.key === "change" ? ta?.change ?? MISSING : ta?.quoteVolume ?? MISSING;
            const bv = coinSort.key === "price" ? tb?.price ?? MISSING : coinSort.key === "change" ? tb?.change ?? MISSING : tb?.quoteVolume ?? MISSING;
            return dir * (av - bv);
          }).map((c) => {
            const tk = coinTickers.get(c.symbol);
            const starred = starredCoins.includes(c.symbol);
            return (
              <div
                key={c.symbol}
                className={`coin-picker-table-row coin-picker-table-data${c.symbol === coin ? " active" : ""}`}
                onClick={() => {
                  // Opened from an extra chart: only that chart changes coin.
                  const target = pickerTargetRef.current;
                  if (target) { target(c.symbol); closeCoinPicker(); return; }
                  setCoin(c.symbol);
                  clearCandleCache();
                  setRecentCoins(addRecentCoin(c.symbol));
                  closeCoinPicker();
                }}
              >
                <button
                  type="button"
                  className={`coin-picker-table-star${starred ? " coin-picker-table-star--active" : ""}`}
                  onClick={(e) => { e.stopPropagation(); setStarredCoins(toggleStarredCoin(c.symbol)); }}
                  aria-label={starred ? t("appShell.coinPicker.unstar", { coin: c.symbol }) : t("appShell.coinPicker.star", { coin: c.symbol })}
                >
                  {starred ? "★" : "☆"}
                </button>
                <span className="coin-picker-table-market">
                  <span className="coin-picker-table-icon" style={{ background: coinAvatarColor(c.symbol) }}>
                    {COIN_ICONS[c.symbol] ?? c.symbol[0]}
                  </span>
                  {c.symbol}-USD
                </span>
                <span className="coin-picker-table-price">{tk ? fmtTablePrice(tk.price) : "—"}</span>
                <span className={`coin-picker-table-change${tk ? (tk.change >= 0 ? " up" : " down") : ""}`}>
                  {tk ? `${tk.change >= 0 ? "+" : ""}${tk.change.toFixed(2)}%` : "—"}
                </span>
                <span className="coin-picker-table-volume">{tk?.quoteVolume != null ? fmtTableVolume(tk.quoteVolume) : "—"}</span>
              </div>
            );
          })}
        </div>
      </div>
    </>
  );

  // Liq Above / Liq Below / Open Interest / Funding for Candle Insights'
  // indicator strip and the Advance Chart's copy of it (App's coin only).
  const cwMarketStats: CwMarketStats | undefined = btcData ? {
    liqAbove: btcData.liquidationAbove || undefined,
    liqBelow: btcData.liquidationBelow || undefined,
    oiUsd: (globalDerivs?.oiUsd ?? btcData.openInterest) || undefined,
    funding: globalDerivs?.funding != null
      ? globalDerivs.funding
      : btcData.fundingAvailable !== false && Number.isFinite(btcData.fundingRate) ? btcData.fundingRate! : null,
  } : undefined;
  // Advance Chart (desktop): the same pill row as Candle Insights, from that
  // chart's own candles, under its OHLC readout.
  const advStats = (candles: CandleDataPoint[]) => (
    <Suspense fallback={null}>
      <CwPillStrip candles={candles} marketStats={cwMarketStats} />
    </Suspense>
  );

  const mchBodyEl = (
            <div className="mch-body">
            {/* The old .mch-mobile-summary card (coin/zone-signal/price/
                change/high-low/vol) lived here, mobile-only — fully
                redundant now that PriceChart.tsx's own compact-view
                header shows the exact same data, mobile and desktop
                both (chart-hero-id-row/cpv-price-row/chart-fs-stat-row),
                and removed so mobile stops showing information desktop
                never did. .mch-stats below (liquidation/OI/funding/RSI/
                MACD/long-short — genuinely different, market-wide data)
                is unrelated and still shown on both as before. */}
            <div className="mch-stats">
              {btcData &&
                (() => {
                  // ?? only falls back on null/undefined — NaN slips through
                  // and, unlike other falsy values, React renders a bare NaN
                  // as the literal text "NaN" instead of just being falsy.
                  // Funding / L/S / OI: global (all exchanges) when loaded,
                  // else the single-venue value from btcData.
                  const fr = globalDerivs?.funding ?? (Number.isFinite(btcData.fundingRate) ? btcData.fundingRate! : 0);
                  // No source answered → "—", never a fake 0.0000% / 1.00.
                  const frKnown = globalDerivs?.funding != null || btcData.fundingAvailable !== false;
                  const lsKnown = globalDerivs?.lsRatio != null || btcData.longShortAvailable !== false;
                  const rsi = Number.isFinite(btcData.rsi) ? btcData.rsi! : 50;
                  const macd = Number.isFinite(btcData.macd) ? btcData.macd! : 0;
                  const ls = globalDerivs?.lsRatio ?? (Number.isFinite(btcData.longShortRatio) ? btcData.longShortRatio! : 1);
                  const oiAll = globalDerivs?.oiUsd ?? btcData.openInterest;
                  const frSignal =
                    fr > 0.0005 ? "bear" : fr < -0.0001 ? "bull" : "neutral";
                  const rsiSignal =
                    rsi > 70
                      ? "bear"
                      : rsi < 30
                        ? "bull"
                        : rsi < 50
                          ? "bear"
                          : "bull";
                  const macdSignal = macd > 0 ? "bull" : "bear";
                  const lsSignal = ls >= 1 ? "bull" : "bear";
                  return (
                    <>
                      <HoverTip className="mch-stat" text={t("stats.liqAboveDesc")}>
                        <span className="mch-stat-label">
                          {t("stats.liqAbove")}
                        </span>
                        <span className="mch-stat-value negative">
                          {btcData.liquidationAbove
                            ? `$${btcData.liquidationAbove.toLocaleString()}`
                            : "—"}
                        </span>
                        <span className="mch-stat-signal mch-stat-signal--bear">
                          {t("stats.sigRisk")}
                        </span>
                      </HoverTip>
                      <HoverTip className="mch-stat" text={t("stats.liqBelowDesc")}>
                        <span className="mch-stat-label">
                          {t("stats.liqBelow")}
                        </span>
                        <span className="mch-stat-value positive">
                          {btcData.liquidationBelow
                            ? `$${btcData.liquidationBelow.toLocaleString()}`
                            : "—"}
                        </span>
                        <span className="mch-stat-signal mch-stat-signal--bull">
                          {t("stats.sigSupport")}
                        </span>
                      </HoverTip>
                      <HoverTip className="mch-stat" text={t("stats.openInterestDesc")}>
                        <span className="mch-stat-label">
                          {t("stats.openInterest")}
                        </span>
                        <span className="mch-stat-value">
                          {oiAll
                            ? `$${(oiAll / 1e9).toFixed(2)}B`
                            : "—"}
                        </span>
                        <span className="mch-stat-signal mch-stat-signal--neutral">
                          {t("stats.sigNeutral")}
                        </span>
                      </HoverTip>
                      <HoverTip className="mch-stat" text={t("stats.fundingRateDesc")}>
                        <span className="mch-stat-label">
                          {t("stats.fundingRate")}
                        </span>
                        <span
                          className={`mch-stat-value${fr < 0 ? " negative" : ""}`}
                        >
                          {frKnown ? `${fr >= 0 ? "+" : ""}${(fr * 100).toFixed(4)}%` : "—"}
                        </span>
                        {frKnown && (
                          <span
                            className={`mch-stat-signal mch-stat-signal--${frSignal}`}
                          >
                            {frSignal === "bull"
                              ? t("stats.sigBullish")
                              : frSignal === "bear"
                                ? t("stats.sigCrowded")
                                : t("stats.sigNeutral")}
                          </span>
                        )}
                      </HoverTip>
                      {/* Spot-led / perps-led / squeeze over the last hour. */}
                      <FlowDriverStat coin={coin} />
                      <HoverTip className="mch-stat" text={t("stats.rsi14Desc")}>
                        <span className="mch-stat-label">
                          {t("stats.rsi14")}
                        </span>
                        <span
                          className={`mch-stat-value${rsi > 70 ? " negative" : rsi < 30 ? " positive" : ""}`}
                        >
                          {rsi.toFixed(1)}
                        </span>
                        <span
                          className={`mch-stat-signal mch-stat-signal--${rsiSignal}`}
                        >
                          {rsi > 70
                            ? t("stats.sigOverbought")
                            : rsi < 30
                              ? t("stats.sigOversold")
                              : rsi < 50
                                ? t("stats.sigWeak")
                                : t("stats.sigNeutral")}
                        </span>
                      </HoverTip>
                      <HoverTip className="mch-stat" text={t("stats.macdDesc")}>
                        <span className="mch-stat-label">
                          {t("stats.macd")}
                        </span>
                        <span
                          className={`mch-stat-value${macd < 0 ? " negative" : ""}`}
                        >
                          {macd.toFixed(2)}
                        </span>
                        <span
                          className={`mch-stat-signal mch-stat-signal--${macdSignal}`}
                        >
                          {macd > 0
                            ? t("stats.sigBullish")
                            : t("stats.sigBearish")}
                        </span>
                      </HoverTip>
                      <HoverTip className="mch-stat" text={t("stats.lsRatioDesc")}>
                        <span className="mch-stat-label">
                          {t("stats.lsRatio")}
                        </span>
                        <span
                          className={`mch-stat-value${!lsKnown ? "" : ls >= 1 ? " positive" : " negative"}`}
                        >
                          {lsKnown ? ls.toFixed(2) : "—"}
                        </span>
                        {lsKnown && (
                          <span
                            className={`mch-stat-signal mch-stat-signal--${lsSignal}`}
                          >
                            {ls >= 1
                              ? t("stats.sigLongsLead")
                              : t("stats.sigShortsLead")}
                          </span>
                        )}
                      </HoverTip>
                      {/* CME gaps removed — they no longer exist. */}
                    </>
                  );
                })()}
            </div>
            </div>
  );

  return (
    <>
    <div className={`app-shell${navCollapsed ? " nav-collapsed" : ""}`}>
      {showOnboarding && (
        <OnboardingWizard
          onComplete={() => setShowOnboarding(false)}
          onSkip={() => setShowOnboarding(false)}
        />
      )}
      {/* What's New card paused/hidden for now (user request) — component
          and its trigger logic (showWhatsNew etc.) left intact below,
          just not rendered. Re-enable by uncommenting this block. */}
      {/* {showWhatsNew && isWideDesktop && !Capacitor.isNativePlatform() && activeSection === "chart" && (
        <WhatsNewModal
          onClose={() => setShowWhatsNew(false)}
          onNavigate={(section) => {
            if (section === "analyze-chart") setChartAnalyzeOpen(true);
            else setActiveSection(section as SectionId);
          }}
        />
      )} */}
      {/* ProVision sales sheet — any ProVision switch or the chart opens it. */}
      <ProVisionPaywallHost onOpenAuth={onOpenAuth} onOpenUpgrade={onOpenUpgrade} />
      <ProfilePage
        isOpen={profileOpen}
        initialTab={profileInitialTab}
        onClose={() => { setProfileOpen(false); setProfileInitialTab(undefined); }}
        onOpenUpgrade={() => {
          setProfileOpen(false);
          onOpenUpgrade();
        }}
      />
      <div
        className={`app-shell-body${mobileNavOpen ? " mobile-nav-open" : ""}`}
      >
        <Drawer
          isOpen={drawerOpen}
          onClose={() => setDrawerOpen(false)}
          accountExtras={!Capacitor.isNativePlatform() && isDesktopWidth ? (
            <>
              {user && inviteCardOpen && (
                <div className="icon-strip-invite-card">
                  <button type="button" className="icon-strip-invite-close" onClick={() => setInviteCardOpen(false)} aria-label={t("appShell.dismiss")}>
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round">
                      <line x1="18" y1="6" x2="6" y2="18" />
                      <line x1="6" y1="6" x2="18" y2="18" />
                    </svg>
                  </button>
                  <div className="icon-strip-invite-title">{t("appShell.invite.title")}</div>
                  <p className="icon-strip-invite-sub">
                    {t("appShell.invite.sub")}
                  </p>
                  <input
                    type="email"
                    className="icon-strip-invite-input"
                    placeholder={t("appShell.invite.placeholder")}
                    value={inviteEmail}
                    onChange={(e) => setInviteEmail(e.target.value)}
                    onKeyDown={(e) => { if (e.key === "Enter") sendInvite(); }}
                    disabled={inviteStatus === "sending"}
                  />
                  <button
                    type="button"
                    className={`icon-strip-invite-send${inviteStatus === "sent" ? " icon-strip-invite-send--sent" : ""}${inviteStatus === "error" ? " icon-strip-invite-send--error" : ""}`}
                    onClick={sendInvite}
                    disabled={!inviteEmail.trim() || inviteStatus === "sending"}
                  >
                    {inviteStatus === "sending"
                      ? t("appShell.invite.sending")
                      : inviteStatus === "sent"
                        ? t("appShell.invite.sent")
                        : inviteStatus === "error"
                          ? t("appShell.invite.error")
                          : t("appShell.invite.send")}
                  </button>
                </div>
              )}
              {user && aiUsageCardEl}
              <button
                type="button"
                className="icon-strip-profile-row"
                onClick={() => { setDrawerOpen(false); if (user) setProfileOpen(true); else onOpenAuth(); }}
              >
                <Avatar
                  url={profile?.avatar_url}
                  fallback={
                    !user ? (
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <circle cx="12" cy="8" r="4" />
                        <path d="M4 21v-1a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v1" />
                      </svg>
                    ) : profile?.full_name
                      ? profile.full_name.trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase()
                      : (user?.email?.[0] ?? "?").toUpperCase()
                  }
                  className="icon-strip-profile-avatar"
                />
                <span className="icon-strip-profile-info">
                  <span className="icon-strip-profile-name">{profile?.full_name || t("appShell.sidebar.guest")}</span>
                  <span className="icon-strip-profile-email">{user?.email ?? t("appShell.sidebar.signInPrompt")}</span>
                </span>
              </button>
            </>
          ) : undefined}
          theme={theme}
          setTheme={setTheme}
          autoRefresh={autoRefresh}
          setAutoRefresh={setAutoRefresh}
          onOpenLeverage={() => setLeverageOpen(true)}
          onOpenLearn={() => setLearnOpen(true)}
          onOpenTutorials={() => setTutorialOpen(true)}
          onOpenAssetCalc={() => setAssetPanelOpen(true)}
          onOpenProfile={() => {
            setDrawerOpen(false);
            setProfileOpen(true);
          }}
          onOpenWizard={() => setShowOnboarding(true)}
          onOpenContact={() => {
            setDrawerOpen(false);
            setContactOpen(true);
          }}
          traderLevel={profile?.trader_level ?? null}
        />
        <ContactForm
          isOpen={contactOpen}
          onClose={() => setContactOpen(false)}
        />
        {(() => {
          const gate = promoSection ? gateFor(promoSection) : undefined;
          // Signed in: hold the promo while the plan loads, and never show it
          // when the plan already covers the page (the effect above goes there).
          const holdPromo = !!user && !!gate && (profile?.id !== user.id || hasAccess(tier, gate.tier));
          return (
            <PaywallPromo
              open={!!gate && !holdPromo}
              onClose={() => setPromoSection(null)}
              requiredTier={gate?.tier ?? "pro"}
              featureName={gate?.name ?? ""}
              onOpenAuth={onOpenAuth}
              onOpenUpgrade={onOpenUpgrade ?? (() => {})}
            />
          );
        })()}
        <ChartAnalyzeModal
          isOpen={chartAnalyzeOpen}
          onClose={() => setChartAnalyzeOpen(false)}
          onOpenUpgrade={onOpenUpgrade}
          onOpenAuth={onOpenAuth}
          coin={coin}
        />
        <LearnSection isOpen={learnOpen} onClose={() => setLearnOpen(false)} />
        {tutorialOpen && (
          <TutorialPage onClose={() => setTutorialOpen(false)} />
        )}
        <LeveragePopup
          isOpen={leverageOpen}
          onClose={() => setLeverageOpen(false)}
          zone={chartZone}
          currentPrice={chartPrice}
          coin={coin}
        />

        {mobileNavOpen && (
          <div
            className="mobile-nav-backdrop"
            onClick={() => setMobileNavOpen(false)}
          />
        )}
        <nav
          className={`icon-strip${mobileNavOpen ? " mobile-open" : ""}${navCollapsed && !navPeek ? " nav-collapsed" : ""}${navCollapsed && navPeek ? " nav-peek" : ""}${!Capacitor.isNativePlatform() ? " icon-strip--guest" : ""}`}
          // Mobile: closed menu is out of the tap/focus order entirely.
          {...(!isDesktopWidth && !mobileNavOpen ? { inert: "" } : {})}
          // Collapsed (icon-only) rail: hovering opens the full labeled
          // sidebar over the page (nav-peek), leaving collapses it again.
          onMouseEnter={() => {
            if (!navCollapsed || !isDesktopWidth) return;
            window.clearTimeout(navPeekTimer.current);
            navPeekTimer.current = window.setTimeout(() => setNavPeek(true), 120);
          }}
          onMouseLeave={() => {
            window.clearTimeout(navPeekTimer.current);
            navPeekTimer.current = window.setTimeout(() => setNavPeek(false), 150);
          }}
        >
          <button
            className="icon-strip-logo"
            onClick={fetchBTCData}
            title={t("header.clickToRefresh")}
          >
            <CoinHintzLogo loading={loading || refreshing} />
          </button>

          {/* Desktop only (>=961px, App.css) — drag to snap the wide
              labeled rail to a narrow icon-only one and back. */}
          <div
            className="icon-strip-resize-handle"
            onPointerDown={onNavResizeDown}
            onPointerMove={onNavResizeMove}
            onPointerUp={onNavResizeUp}
            title={navCollapsed ? t("appShell.sidebar.dragExpand") : t("appShell.sidebar.dragCollapse")}
          />

          {/* Mobile-only profile header */}
          <button
            type="button"
            className="mob-nav-profile mob-nav-profile--clickable"
            onClick={() => {
              setMobileNavOpen(false);
              if (user) setProfileOpen(true);
              else onOpenAuth();
            }}
          >
            <Avatar
              url={profile?.avatar_url}
              fallback={
                profile?.full_name
                  ? profile.full_name
                      .trim()
                      .split(/\s+/)
                      .map((w) => w[0])
                      .slice(0, 2)
                      .join("")
                      .toUpperCase()
                  : (user?.email?.[0] ?? "?").toUpperCase()
              }
              className="mob-nav-avatar"
            />
            <div className="mob-nav-userinfo">
              <span className="mob-nav-name">
                {profile?.full_name || user?.email?.split("@")[0] || t("appShell.sidebar.account")}
              </span>
              <span className={`mob-nav-tier mob-nav-tier--${tier}`}>{tier.toUpperCase()}</span>
            </div>
            <span className="mob-nav-profile-arrow">›</span>
          </button>

          <div className="icon-strip-nav">
            {NAV_ITEMS.filter((item) => !item.hidden && !item.category).map(renderNavItem)}

            {NAV_CATEGORIES.map((cat) => {
              const items = NAV_ITEMS.filter((item) => !item.hidden && item.category === cat.id);
              const isOpen = openNavCategory === cat.id;
              // Desktop-only: highlight the category itself when the
              // current section is one of its items, even once its flyout
              // is closed again — separate from `isOpen` (which mobile's
              // own inline accordion still keys off unchanged) via its own
              // "current" class.
              const isCurrent = items.some((item) => item.id === activeSection);
              return (
                <div className="icon-strip-cat" key={cat.id}>
                  <button
                    type="button"
                    className={`icon-strip-cat-head${isOpen ? " open" : ""}${isCurrent ? " current" : ""}`}
                    onClick={() => setOpenNavCategory((prev) => (prev === cat.id ? null : cat.id))}
                  >
                    <span className="icon-strip-cat-icon nav-icon-wrap">
                      <NavIcon d={cat.d} />
                    </span>
                    <span className="icon-strip-cat-label">{t(cat.labelKey)}</span>
                    <svg className="icon-strip-cat-chev" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M9 6l6 6-6 6" />
                    </svg>
                  </button>
                  <div className={`icon-strip-cat-items${isOpen ? "" : " collapsed"}`}>
                    {items.map(renderNavItem)}
                  </div>
                </div>
              );
            })}

            {/* Opens ChartAnalyzeModal directly rather than switching
                activeSection like every other item here — placed last,
                after every section/category, rather than among them.
                Every other item closes the mobile nav via the
                activeSection-change effect above; this one doesn't touch
                activeSection at all, so it has to close it explicitly. */}
            <button
              className="icon-strip-btn"
              onClick={() => {
                setChartAnalyzeOpen(true);
                setMobileNavOpen(false);
                if (isDesktopWidth) setOpenNavCategory(null);
              }}
              title={t("nav.analyzeChart")}
            >
              <span className="nav-icon-wrap">
                <NavIcon
                  d={[
                    "M23 19a2 2 0 01-2 2H3a2 2 0 01-2-2V8a2 2 0 012-2h4l2-3h6l2 3h4a2 2 0 012 2z",
                    "M16 13a4 4 0 11-8 0 4 4 0 018 0z",
                  ]}
                />
              </span>
              <span className="icon-strip-label">{t("nav.analyzeChart")}</span>
            </button>
          </div>

          {/* Desktop web relocates this whole block into .top-nav-bar
              (below, .main-panel) instead — mobile web and native iOS have
              no top bar, so they keep it here in the nav drawer as their
              only path to settings/sign-out. */}
          {!(!Capacitor.isNativePlatform() && isDesktopWidth) && (
            <div className="icon-strip-bottom">
              <div className="icon-strip-acct">
                <AccountMenu
                  onOpenAuth={onOpenAuth}
                  onOpenUpgrade={onOpenUpgrade}
                  onOpenProfile={() => setProfileOpen(true)}
                />
              </div>

              {/* ProVision switch removed from the menu — on phones it's the
                  sparkle button next to Indicators under the chart. */}

              <button
                type="button"
                className="icon-strip-btn icon-strip-support"
                onClick={() => {
                  setContactOpen(true);
                  setMobileNavOpen(false);
                }}
                title={t("appShell.sidebar.support")}
              >
                <span className="nav-icon-wrap">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <circle cx="12" cy="12" r="10" />
                    <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
                    <line x1="12" y1="17" x2="12.01" y2="17" />
                  </svg>
                </span>
                <span className="icon-strip-label">{t("appShell.sidebar.support")}</span>
                <span className="icon-strip-support-badge">
                  <span className="icon-strip-support-dot" />
                  {t("appShell.sidebar.online")}
                </span>
              </button>

              <button
                className="icon-strip-btn"
                onClick={() => {
                  setDrawerOpen(true);
                  setMobileNavOpen(false);
                }}
                title={t("drawer.settings")}
              >
                <span className="nav-icon-wrap">
                  <NavIcon
                    d={[
                      "M12 15a3 3 0 100-6 3 3 0 000 6z",
                      "M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 010 2.83 2 2 0 01-2.83 0l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-4 0v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 01-2.83-2.83l.06-.06A1.65 1.65 0 004.68 15a1.65 1.65 0 00-1.51-1H3a2 2 0 010-4h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 012.83-2.83l.06.06A1.65 1.65 0 009 4.68a1.65 1.65 0 001-1.51V3a2 2 0 014 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 012.83 2.83l-.06.06A1.65 1.65 0 0019.4 9a1.65 1.65 0 001.51 1H21a2 2 0 010 4h-.09a1.65 1.65 0 00-1.51 1z",
                    ]}
                  />
                </span>
                <span className="icon-strip-label">{t("nav.settings")}</span>
              </button>

              {/* Signed in: Sign out. Signed out: Sign in / Register
                  (opens the auth sheet) — never "Sign out" without an
                  account. */}
              {user ? (
                <button
                  className="icon-strip-btn"
                  onClick={() => {
                    signOut();
                    setMobileNavOpen(false);
                  }}
                  title={t("nav.signOut")}
                >
                  <span className="nav-icon-wrap">
                    <NavIcon d="M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4M16 17l5-5-5-5M21 12H9" />
                  </span>
                  <span className="icon-strip-label">{t("nav.signOut")}</span>
                </button>
              ) : (
                <button
                  className="icon-strip-btn"
                  onClick={() => {
                    setMobileNavOpen(false);
                    onOpenAuth();
                  }}
                  title={t("appShell.sidebar.signIn")}
                >
                  <span className="nav-icon-wrap">
                    <NavIcon d="M15 3h4a2 2 0 012 2v14a2 2 0 01-2 2h-4M10 17l5-5-5-5M15 12H3" />
                  </span>
                  <span className="icon-strip-label">{t("appShell.sidebar.signIn")}</span>
                </button>
              )}
            </div>
          )}

          {/* Desktop web: the sidebar is hidden for everyone (top header
              nav instead); its old bottom cards — invite, AI usage,
              account row — live in the Settings drawer (accountExtras). */}

        </nav>


        <div className="main-panel">
          {/* Desktop top bar, CoinMarketCap style: global stats strip, then
              logo · section links · Portfolio · Watchlist · search · icons. */}
          {/* Signed-out promo strip above the header (Coinbase style). */}
          {/* Website only (never the iOS app): desktop on every page,
              mobile web on the Markets page only. */}
          {/* Desktop: above the top bar. Phones: first thing inside the
              scrolling page (below), so it scrolls under the glass header. */}
          {/* Advance Chart (desktop website): only the ProVision bar, above
              the header — PriceChart portals it into this slot. */}
          {isDesktopWidth && !Capacitor.isNativePlatform() && activeSection === "advance-chart"
            ? <div id="adv-pvbar-slot" />
            : isDesktopWidth && promoStripEl}
          {/* News page "side curtains": two soft panels slide in from the screen
              edges to frame the centred News column, and back out on leaving.
              They only ever cover the empty side gutters (pointer-events: none). */}
          {!Capacitor.isNativePlatform() && isDesktopWidth && (
            <div className={`news-curtains${activeSection === "news" ? " news-curtains--on" : ""}`} aria-hidden="true">
              <i className="news-curtain news-curtain--l" /><i className="news-curtain news-curtain--r" />
            </div>
          )}
          {!Capacitor.isNativePlatform() && isDesktopWidth && (
            <div className={`top-nav-bar top-nav-bar--guest${user ? " top-nav-bar--signed" : ""}${activeSection === "news" ? " top-nav-bar--centered" : ""}`}>
              {/* Logo beside the search bar while the side menu is collapsed
                  (the expanded menu shows its own logo). Click → Markets. */}
              {(
                <button
                  type="button"
                  className="top-nav-logo"
                  onClick={() => setActiveSection("markets")}
                  aria-label={t("appShell.topNav.logoAria")}
                  title={t("appShell.topNav.home")}
                >
                  {/* Just the C: spins on load and on every data refresh
                      (re-keyed so the spin replays), and nonstop on hover. */}
                  <span key={`logo-spin:${refreshTrigger}`} className="top-nav-logo-ic chart-tab-logo-spin" aria-hidden="true">
                    <span className="top-nav-logo-hover"><LogoIcon size={38} /></span>
                  </span>
                  {/* News page: Yahoo-style wordmark next to the C. */}
                  {activeSection === "news" && (
                    <span className="top-nav-logo-word" aria-hidden="true"><em>coinhintz</em><i>!</i><b>news</b></span>
                  )}
                </button>
              )}
              {/* Signed out (Coinbase style): the side menu lives in the
                  header — its items, the three groups as dropdowns, and
                  Analyze a Chart. */}
              {/* Smaller desktops: the same menu behind a ☰ button. */}
              {(
                <div className="top-nav-burger-wrap">
                  <button
                    type="button"
                    className="top-nav-burger"
                    aria-label={t("appShell.topNav.menu")}
                    aria-expanded={guestBurger}
                    onClick={() => setGuestBurger((v) => !v)}
                  >
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
                      {guestBurger ? <path d="M6 6l12 12M18 6 6 18" /> : <path d="M4 7h16M4 12h16M4 17h16" />}
                    </svg>
                  </button>
                  {/* Coinbase-style: a full-width panel sliding down under the
                      header — big items; groups expand in place (›). */}
                  {guestBurger && (
                    <div
                      className="top-nav-sheet"
                      role="menu"
                      style={{ top: document.querySelector(".top-nav-bar")?.getBoundingClientRect().bottom ?? 72 }}
                    >
                      {NAV_ITEMS.filter((i) => !i.hidden && !i.category).map((i) => (
                        <button key={i.id} type="button" role="menuitem" className={`top-nav-sheet-item${activeSection === i.id ? " top-nav-sheet-item--on" : ""}`} onClick={() => { setGuestBurger(false); openSection(i.id); }}>
                          <span>{t(i.labelKey)}</span>
                        </button>
                      ))}
                      {NAV_CATEGORIES.map((cat) => {
                        const open = guestBurgerCat === cat.id;
                        return (
                          <div key={cat.id} className="top-nav-sheet-group">
                            <button
                              type="button"
                              className={`top-nav-sheet-item${open ? " top-nav-sheet-item--open" : ""}`}
                              aria-expanded={open}
                              onClick={() => setGuestBurgerCat((c) => (c === cat.id ? null : cat.id))}
                            >
                              {t(cat.labelKey)}
                              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
                            </button>
                            {open && (
                              <div className="top-nav-sheet-sub">
                                {NAV_ITEMS.filter((i) => !i.hidden && i.category === cat.id).map((i) => (
                                  <button key={i.id} type="button" role="menuitem" className={`top-nav-sheet-subitem${activeSection === i.id ? " top-nav-sheet-item--on" : ""}`} onClick={() => { setGuestBurger(false); openSection(i.id); }}>
                                    <span>{t(i.labelKey)}</span>
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                        );
                      })}
                      <button type="button" role="menuitem" className="top-nav-sheet-item" onClick={() => { setGuestBurger(false); setChartAnalyzeOpen(true); }}>
                        {t("nav.analyzeChart")}
                      </button>
                    </div>
                  )}
                </div>
              )}
              {(
                <nav className="top-nav-guest" aria-label={t("appShell.topNav.mainMenu")}>
                  {NAV_ITEMS.filter((i) => !i.hidden && !i.category).map((i) => (
                    <button
                      key={i.id}
                      type="button"
                      className={`top-nav-gl${activeSection === i.id ? " top-nav-gl--on" : ""}`}
                      onClick={() => openSection(i.id)}
                    >
                      {t(i.labelKey)}{i.id === "candleai" && <span className="top-nav-gl-ai">ai</span>}
                    </button>
                  ))}
                  {/* News page: only the first menu (Data) here; the rest sit under "More". */}
                  {NAV_CATEGORIES.filter((_, idx) => activeSection !== "news" || idx === 0).map((cat) => {
                    const items = NAV_ITEMS.filter((i) => !i.hidden && i.category === cat.id);
                    const open = guestMenu === cat.id;
                    return (
                      <div
                        key={cat.id}
                        className="top-nav-gdd"
                        onMouseEnter={(e) => {
                          // Mega menu is fixed full-width: start it at the bar's bottom edge.
                          const bar = e.currentTarget.closest(".top-nav-bar");
                          if (bar) document.documentElement.style.setProperty("--tnm-top", `${Math.round(bar.getBoundingClientRect().bottom)}px`);
                          window.clearTimeout(megaCloseRef.current);
                          setGuestMenu(cat.id);
                        }}
                        // Close a beat later: sliding across the small gap to the
                        // next menu label must not close (and flash) the panel.
                        onMouseLeave={() => {
                          window.clearTimeout(megaCloseRef.current);
                          megaCloseRef.current = window.setTimeout(() => setGuestMenu((m) => (m === cat.id ? null : m)), 120);
                        }}
                      >
                        <button
                          type="button"
                          className={`top-nav-gl${items.some((i) => i.id === activeSection) ? " top-nav-gl--on" : ""}`}
                          aria-expanded={open}
                          onClick={() => setGuestMenu((m) => (m === cat.id ? null : cat.id))}
                        >
                          {t(cat.labelKey)}
                          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
                        </button>
                        {open && (
                          // Mega menu: full-width panel under the bar, tinted in
                          // the menu's own colour — the category's pages (icon
                          // tile, name, one-line description) in two columns.
                          <div className={`top-nav-mega top-nav-mega--${cat.id}`} role="menu">
                            <div className="top-nav-mega-inner">
                              <div className="top-nav-mega-col">
                                <div className="top-nav-mega-head">
                                  {t(cat.labelKey)}
                                  <span>{t(`topNavMega.cat.${cat.id}`, { defaultValue: "" })}</span>
                                </div>
                                <div className="top-nav-mega-grid">
                                  {items.map((i) => (
                                    <button
                                      key={i.id}
                                      type="button"
                                      role="menuitem"
                                      className={`top-nav-mega-item${activeSection === i.id ? " top-nav-mega-item--on" : ""}`}
                                      onClick={() => { setGuestMenu(null); openSection(i.id); }}
                                    >
                                      <span className="top-nav-mega-ic" aria-hidden="true"><NavIcon d={i.d} size={18} /></span>
                                      <span className="top-nav-mega-txt">
                                        <b>
                                          {t(i.labelKey)}
                                        </b>
                                        <span>{t(`topNavMega.d.${i.id}`, { defaultValue: "" })}</span>
                                      </span>
                                    </button>
                                  ))}
                                </div>
                              </div>
                              {/* Right (first menu only): Agent ready banner —
                                  big two-line headline, one line, dark pill,
                                  the looping chat as its visual. */}
                              {cat.id === NAV_CATEGORIES[0].id && (
                                  <div className="top-nav-mega-side">
                                    <button
                                      type="button"
                                      className="mega-banner mega-banner--agent"
                                      onClick={() => { setGuestMenu(null); window.dispatchEvent(new CustomEvent("open-trading-agent")); }}
                                    >
                                      {/* Left: dark name over a large grey line, underlined "Try it". */}
                                      <span className="mega-banner-copy agent-min">
                                        <b>{t("topNavMega.agent.promo.hlA")} <span className="agent-grad">{t("topNavMega.agent.promo.hlB")}</span></b>
                                        <span>{t("topNavMega.agent.promo.desc")}</span>
                                        <span className="agent-points">
                                          {(["b1", "b2", "b3"] as const).map((k) => (
                                            <span key={k}>
                                              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12l5 5L20 7" /></svg>
                                              {t(`topNavMega.agent.promo.${k}`)}
                                            </span>
                                          ))}
                                        </span>
                                        <u>{t("topNavMega.agent.promo.cta")} →</u>
                                      </span>
                                      {/* Right: the Agent ready demo phone (About page's). */}
                                      <AgentPhoneDemo />
                                    </button>
                                  </div>
                              )}
                              {/* Other menus: Coinbase-style feature — a solid
                                  blue square image tile, dark title over a large
                                  grey line, underlined "Learn more". */}
                              {cat.id !== NAV_CATEGORIES[0].id && (
                                <div className="top-nav-mega-side">
                                  <button
                                    type="button"
                                    className="mega-feature"
                                    onClick={() => {
                                      setGuestMenu(null);
                                      if (cat.id === "technical") openSection("candleai");
                                      else setChartAnalyzeOpen(true);
                                    }}
                                  >
                                    <span className={`mega-feature-tile mega-feature-tile--${cat.id}`} aria-hidden="true">
                                      <svg viewBox="0 0 64 64" width="64" height="64" fill="none" stroke="#fff" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round">
                                        {cat.id === "technical" ? (
                                          <path d="M16 14v36M11 22h10v18H11zM32 8v40M27 16h10v22H27zM48 18v34M43 26h10v16H43z" />
                                        ) : (
                                          <path d="M10 20V10h10M44 10h10v10M54 44v10H44M20 54H10V44M18 42l10-11 8 7 12-15" />
                                        )}
                                      </svg>
                                    </span>
                                    <span className="mega-feature-txt">
                                      <b>{t(`topNavMega.feature.${cat.id}.title`)}</b>
                                      <span>{t(`topNavMega.feature.${cat.id}.line`)}</span>
                                      <u>{t("topNavMega.feature.more")}</u>
                                    </span>
                                  </button>
                                </div>
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {activeSection !== "news" && (
                    <button type="button" className="top-nav-gl" onClick={() => setChartAnalyzeOpen(true)}>
                      {t("nav.analyzeChart")}<span className="top-nav-gl-ai">ai</span>
                    </button>
                  )}
                  {/* News page: "More" — hover shows the whole menu (every
                      group in its own column, plus Chart Analyzer) as one mega menu. */}
                  {activeSection === "news" && (
                    <div
                      className="top-nav-gdd"
                      onMouseEnter={(e) => {
                        const bar = e.currentTarget.closest(".top-nav-bar");
                        if (bar) document.documentElement.style.setProperty("--tnm-top", `${Math.round(bar.getBoundingClientRect().bottom)}px`);
                        window.clearTimeout(megaCloseRef.current);
                        setGuestMenu("more");
                      }}
                      onMouseLeave={() => {
                        window.clearTimeout(megaCloseRef.current);
                        megaCloseRef.current = window.setTimeout(() => setGuestMenu((m) => (m === "more" ? null : m)), 120);
                      }}
                    >
                      <button
                        type="button"
                        className="top-nav-gl"
                        aria-expanded={guestMenu === "more"}
                        onClick={() => setGuestMenu((m) => (m === "more" ? null : "more"))}
                      >
                        {t("appShell.topNav.more")}
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
                      </button>
                      {guestMenu === "more" && (
                        <div className="top-nav-mega top-nav-mega--more" role="menu">
                          <div className="top-nav-mega-inner top-nav-mega-cols">
                            {NAV_CATEGORIES.map((cat, ci) => (
                              <div key={cat.id} className="top-nav-mega-col">
                                <div className="top-nav-mega-head">{t(cat.labelKey)}</div>
                                <div className="top-nav-mega-list">
                                  {NAV_ITEMS.filter((i) => !i.hidden && i.category === cat.id).map((i) => (
                                    <button
                                      key={i.id}
                                      type="button"
                                      role="menuitem"
                                      className={`top-nav-mega-item${activeSection === i.id ? " top-nav-mega-item--on" : ""}`}
                                      onClick={() => { setGuestMenu(null); openSection(i.id); }}
                                    >
                                      <span className="top-nav-mega-ic" aria-hidden="true"><NavIcon d={i.d} size={18} /></span>
                                      <span className="top-nav-mega-txt"><b>{t(i.labelKey)}</b></span>
                                    </button>
                                  ))}
                                  {ci === NAV_CATEGORIES.length - 1 && (
                                    <button
                                      type="button"
                                      role="menuitem"
                                      className="top-nav-mega-item"
                                      onClick={() => { setGuestMenu(null); setChartAnalyzeOpen(true); }}
                                    >
                                      <span className="top-nav-mega-ic" aria-hidden="true"><NavIcon d={["M4 9V4h5", "M15 4h5v5", "M20 15v5h-5", "M9 20H4v-5", "M8 15l3-4 3 2 3-4"]} size={18} /></span>
                                      <span className="top-nav-mega-txt"><b>{t("nav.analyzeChart")}<span className="top-nav-gl-ai">ai</span></b></span>
                                    </button>
                                  )}
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </nav>
              )}
              {/* Portfolio → the asset calculator (CMC's "Portfolio" link). */}
              <button
                type="button"
                className={`top-nav-link${assetPanelOpen ? " top-nav-link--on" : ""}`}
                // Sign-in required (account feature).
                onClick={() => { if (!user) { onOpenAuth(); return; } setAssetPanelOpen(true); }}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M11 2.05A10 10 0 1 0 21.95 13H11z" opacity="0.55" />
                  <path d="M13 2.05V11h8.95A10 10 0 0 0 13 2.05z" />
                </svg>
                {t("appShell.topNav.portfolio")}
              </button>
              {/* Watchlist (icon + label) → Markets on its Watchlist tab. */}
              <button
                type="button"
                className="top-nav-link top-nav-link--watch"
                onClick={() => {
                  // Sign-in required (account feature).
                  if (!user) { onOpenAuth(); return; }
                  try { localStorage.setItem("mstTab", "watchlist"); } catch { /* ignore */ }
                  window.dispatchEvent(new CustomEvent("markets-tab", { detail: { tab: "watchlist" } }));
                  setActiveSection("markets");
                  window.setTimeout(() => document.querySelector(".mst")?.scrollIntoView({ behavior: "smooth", block: "start" }), 120);
                }}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2l3 6.6 7 .7-5.3 4.7 1.6 7L12 17.3 5.7 21l1.6-7L2 9.3l7-.7z" /></svg>
                {t("appShell.topNav.watchlist")}
              </button>
              {activeSection === "news" ? (
                // News page: Yahoo-style inline search with trending tickers.
                <Suspense fallback={<div className="nhs" />}>
                  <NewsHeaderSearch
                    onSelectCoin={(symbol) => { openChartCoin(symbol, { recent: true, navigate: true }); }}
                    onOpenFull={openGlobalSearch}
                  />
                </Suspense>
              ) : (
              <button
                ref={topNavSearchRef}
                className="top-nav-search"
                onClick={openGlobalSearch}
                title={t("appShell.topNav.searchTitle")}
              >
                {/* Modern search field: icon · placeholder · ⌘K chip. */}
                <span className="top-nav-search-ic" aria-hidden="true">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
                    <circle cx="11" cy="11" r="7.5" />
                    <line x1="20.5" y1="20.5" x2="16.4" y2="16.4" />
                  </svg>
                </span>
                <span className="top-nav-search-text">
                  {t("appShell.topNav.search")}
                </span>
                <kbd className="top-nav-search-kbd" aria-hidden="true">⌘K</kbd>
              </button>
              )}
              <div className="top-nav-icons">
                {/* Every icon-button moved up here from .mch-right (the
                    ticker-strip row below) — this row (.top-nav-bar) only
                    ever renders on desktop web (!Capacitor.isNativePlatform()
                    && isDesktopWidth), so that's already an implicit guard;
                    .mch-right's own copies of these same four are only
                    rendered in the opposite case (mobile/native), so
                    PriceAlerts/BuySignals (which need to stay mounted
                    somewhere at every width for their own background price-
                    watching/toast effects) are never mounted twice at once. */}
                {SHOW_FOCUS_BUTTON && isWideDesktop && (
                  <HoverTip
                    className="top-nav-icon-tip"
                    placement="left"
                    text={distractionFree ? t("appShell.focus.onTip") : t("appShell.focus.offTip")}
                  >
                    <button
                      type="button"
                      className={`mch-search-btn mch-focus-btn${distractionFree ? " mch-focus-btn--on" : ""}`}
                      onClick={toggleFocusMode}
                      role="switch"
                      aria-checked={distractionFree}
                      aria-label={t("appShell.focus.aria")}
                    >
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
                      </svg>
                    </button>
                  </HoverTip>
                )}
                {/* Pro Vision — switches the Trade chart into its signal mode
                    (trend-colored candles, signals + invalidation zone,
                    Signal check). Pro/Elite only; others get the plan picker. */}
                {/* ProVision switch in the header: Advance Chart only. The
                    chart page uses the floating "Analyze this chart with
                    ProVision" prompt instead (turning it on opens Advance
                    Chart — see the effect next to `proVision`). */}
                {activeSection === "advance-chart" && (
                  <span className="pv-callout-anchor">
                  {/* Signed-out / free: a glowing callout pointing at the
                      switch (dismissible for the session). */}
                  {PV_PROMO_STYLE === "callout" && !proVision && !pvCalloutDismissed && (() => {
                    const r = pvGate.access.lockReason(coin);
                    if (r !== "signin" && r !== "trial-available") return null;
                    return (
                      <div className="pv-callout" role="complementary" aria-label={t("appShell.pv.tryAria")}>
                        <span className="pv-callout-arrow" aria-hidden="true" />
                        <span className="pv-float-border" aria-hidden="true" />
                        <button
                          type="button"
                          className="pv-float-close"
                          aria-label={t("appShell.dismiss")}
                          onClick={() => setPvCalloutDismissed(true)}
                        >
                          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
                        </button>
                        <button type="button" className="pv-callout-body" onClick={() => pvGate.toggle(coin)}>
                          <span className="pv-callout-head">
                            <svg className="pv-float-spark" width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2l2.4 7.2L22 12l-7.6 2.8L12 22l-2.4-7.2L2 12l7.6-2.8z" /></svg>
                            <span className="pv-float-title">{t("appShell.pv.turnMeOn")}</span>
                            <span className="pv-callout-free">{t(pvNoAppleTrial() ? "appShell.pv.daysFreeNoTrial" : "appShell.pv.daysFree")}</span>
                          </span>
                          <span className="pv-float-preview pv-callout-preview" aria-hidden="true">
                            <svg viewBox="0 0 120 64" preserveAspectRatio="none">
                              <defs>
                                <linearGradient id="pvc-band" x1="0" x2="1" y1="0" y2="0">
                                  <stop offset="0%" stopColor="#fb7185" />
                                  <stop offset="45%" stopColor="#facc15" />
                                  <stop offset="60%" stopColor="#4ade80" />
                                  <stop offset="100%" stopColor="#4ade80" />
                                </linearGradient>
                              </defs>
                              <path className="pv-float-ribbon pv-float-ribbon--3" stroke="url(#pvc-band)" d="M0 46 C25 50 40 52 58 40 S95 16 120 10" />
                              <path className="pv-float-ribbon pv-float-ribbon--2" stroke="url(#pvc-band)" d="M0 50 C25 54 40 56 58 44 S95 20 120 14" />
                              <path className="pv-float-ribbon pv-float-ribbon--1" stroke="url(#pvc-band)" d="M0 54 C25 58 40 60 58 48 S95 24 120 18" />
                            </svg>
                            <span className="pv-float-buy">▲ {t("appShell.pv.buy")}</span>
                          </span>
                          <span className="pv-float-sub">{t(pvNoAppleTrial() ? "appShell.pv.subNoTrial" : isIAPAvailable() ? "appShell.pv.subApple" : "appShell.pv.sub")}</span>
                          <span className="pv-float-cta pv-callout-cta">{t(pvNoAppleTrial() ? "appShell.pv.ctaNoTrial" : "appShell.pv.cta")}</span>
                        </button>
                      </div>
                    );
                  })()}
                  <HoverTip
                    className="top-nav-icon-tip"
                    placement="left"
                    text={proVision ? t("appShell.pv.onTip") : t("appShell.pv.offTip")}
                  >
                    <button
                      type="button"
                      className={`pv-toggle${proVision ? " pv-toggle--on" : ""}`}
                      role="switch"
                      aria-checked={proVision}
                      aria-label="ProVision"
                      onClick={() => pvGate.toggle(coin)}
                    >
                      <span className="pv-toggle-label">Pro<span className="pv-toggle-label-accent">Vision</span></span>
                      <span className="pv-toggle-track" aria-hidden="true">
                        <span className="pv-toggle-knob">
                          <svg width="9" height="9" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2l2.4 7.2L22 12l-7.6 2.8L12 22l-2.4-7.2L2 12l7.6-2.8z" /></svg>
                        </span>
                      </span>
                    </button>
                  </HoverTip>
                  </span>
                )}
                {/* No Market/Paper switch on desktop: the chart and Paper
                    Trading are already side by side on this screen. */}
                {activeSection !== "chart" && activeSection !== "advance-chart" && (
                  <HoverTip className="top-nav-icon-tip" placement="left" text={t("appShell.tabs.paperTrading")}>
                    <button
                      type="button"
                      className={`mch-search-btn top-nav-layout-btn${paperTradingFlyoutOpen ? " top-nav-layout-btn--open" : ""}`}
                      onClick={() => setPaperTradingFlyoutOpen((v) => !v)}
                      aria-pressed={paperTradingFlyoutOpen}
                    >
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" />
                      </svg>
                    </button>
                  </HoverTip>
                )}
                <PriceAlerts coin={coin} currentPrice={btcData?.price ?? 0} coinChatOpen={activeSection === "chart" && showCoinChat} />
                <BuySignals onOpenUpgrade={onOpenUpgrade} hideTrigger={!isWideDesktop} columnTarget={activatedPanelsRailEl} />
                <HoverTip className="top-nav-icon-tip" placement="left" text={t("appShell.topNav.notifications")}>
                  <button
                    className="mch-search-btn mch-notif-feed-btn"
                    onClick={(e) => {
                      if (!user) { onOpenAuth(); return; }
                      // Desktop: drop the feed down under this bell.
                      const r = e.currentTarget.getBoundingClientRect();
                      // Centred under the bell (400px panel), kept 8px inside the window;
                      // `arrow` = distance from the panel's right edge to the bell's centre.
                      const vw = window.innerWidth, panelW = Math.min(400, vw - 16), cx = r.left + r.width / 2;
                      const right = Math.min(Math.max(8, Math.round(vw - cx - panelW / 2)), Math.max(8, vw - panelW - 8));
                      setNotifAnchor({ top: Math.round(r.bottom + 10), right, arrow: Math.round(vw - cx - right) });
                      setNotificationsCenterOpen((v) => !v);
                    }}
                  >
                    <svg
                      width="16"
                      height="16"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
                      <path d="M13.73 21a2 2 0 0 1-3.46 0" />
                    </svg>
                    {unreadNotifCount > 0 && (
                      <span className="mch-notif-feed-count">{unreadNotifCount > 9 ? "9+" : unreadNotifCount}</span>
                    )}
                  </button>
                </HoverTip>
                {/* Sign out lives inside the avatar's own dropdown now
                    (AccountMenu's `dropdown` prop) — Settings stays its own
                    visible icon here too, restyled as a filled dark square
                    (3x3 grid glyph) to match the reference look. */}
                <span className="top-nav-settings-anchor">
                  <button
                    className="top-nav-icon-btn top-nav-icon-btn--settings"
                    aria-label={t("drawer.settings")}
                    aria-expanded={!user ? settingsPopOpen : undefined}
                    onClick={() => (user ? setDrawerOpen(true) : setSettingsPopOpen((v) => !v))}
                  >
                    {/* Gear — same outline weight as the search glyph. */}
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <circle cx="12" cy="12" r="3" />
                      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
                    </svg>
                  </button>
                {/* Signed out: a dropdown card instead of the side drawer. */}
                {!user && (
                  <SettingsPopover
                    open={settingsPopOpen}
                    onClose={() => setSettingsPopOpen(false)}
                    theme={theme}
                    setTheme={setTheme}
                    autoRefresh={autoRefresh}
                    setAutoRefresh={setAutoRefresh}
                    onOpenContact={() => setContactOpen(true)}
                    onOpenAssetCalc={() => setAssetPanelOpen(true)}
                    onOpenLeverage={() => setLeverageOpen(true)}
                    onOpenLearn={() => setLearnOpen(true)}
                    onOpenTutorials={() => setTutorialOpen(true)}
                    onOpenGuide={() => setDrawerOpen(true)}
                  />
                )}
                </span>
                {user ? (
                  <AccountMenu
                    onOpenAuth={onOpenAuth}
                    onOpenUpgrade={onOpenUpgrade}
                    onOpenProfile={() => setProfileOpen(true)}
                    onOpenSettings={() => setDrawerOpen(true)}
                    onSetTheme={setTheme}
                    iconFallback
                    dropdown
                  />
                ) : (
                  /* Signed out: Log in + Sign up pills (Coinbase / Kraken). */
                  <span className="top-nav-auth">
                    <button type="button" className="top-nav-login" onClick={() => onOpenAuth("login")}>{t("appShell.topNav.signIn")}</button>
                    <button type="button" className="top-nav-signup" onClick={() => onOpenAuth("signup")}>{t("appShell.topNav.signUp")}</button>
                  </span>
                )}
              </div>
            </div>
          )}
          {/* Skipped entirely on desktop web, for every page, not just
              Chart/Advance Chart — everything it would show there is
              already gone or moved: the hamburger (desktop has the
              persistent .icon-strip sidebar, never needs a mobile-nav
              toggle), the logo (already isDesktopWidth-hidden), the coin
              button (chart-hero-id-row is the selector on chart pages;
              other pages never had one worth duplicating here), and
              mch-right (already moved up into .top-nav-bar's own
              .top-nav-icons for desktop web). Mobile/native still get the
              real thing: the hamburger, mch-right's fallback icons, and
              the coin button are all still needed there. */}
          {!(isDesktopWidth && !Capacitor.isNativePlatform()) && (
          <div ref={mchRef} className="main-coin-header">
            <div className="mch-left">
              {/* One button, iOS pattern: ☰ menu on the top-level page
                  (Markets); ‹ back on pages opened from it. Its three lines
                  morph between the two (top/bottom rotate into the chevron,
                  middle fades). Back goes to the previous page in the app's
                  own history, or Markets; that page slides in from the left. */}
              {(() => {
                const isBack = activeSection !== "markets";
                return (
                  <button
                    type="button"
                    className={`mch-menu-btn mch-nav-btn${isBack ? " mch-nav-btn--back" : ""}`}
                    onClick={() => {
                      hapticTap();
                      if (isBack) {
                        navBackRef.current = true;
                        if (historyIdxRef.current > 0) window.history.back();
                        else setActiveSection("markets");
                      } else {
                        setMobileNavOpen((v) => !v);
                      }
                    }}
                    aria-label={isBack ? t("appShell.topNav.backToMarkets") : t("appShell.topNav.openMenu")}
                  >
                    <svg className="mch-nav-ic" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                      <line className="mch-nav-l1" x1="4" y1="6" x2="20" y2="6" />
                      <line className="mch-nav-l2" x1="4" y1="12" x2="20" y2="12" />
                      <line className="mch-nav-l3" x1="4" y1="18" x2="20" y2="18" />
                    </svg>
                  </button>
                );
              })()}
              {/* Chart/Advance Chart pages: PriceChart.tsx's own
                  chart-hero-id-row is now the coin selector there too
                  (desktop included, not just mobile) — this button would
                  just be a second, redundant coin switcher right next to
                  it. Every other page still has no such hero, so this
                  stays the only one there. */}
              {activeSection !== "chart" && activeSection !== "advance-chart" && (
              <button
                className={`mch-coin-btn${
                  coinTickers.get(coin)?.change !== undefined
                    ? (coinTickers.get(coin)!.change >= 0 ? " mch-coin-btn--up" : " mch-coin-btn--down")
                    : " mch-coin-btn--pending"
                }`}
                ref={coinPickerBtnRef}
                onClick={() => {
                  if (coinBtnClickTimer.current) {
                    clearTimeout(coinBtnClickTimer.current);
                    coinBtnClickTimer.current = null;
                    prevTickerPrice.current = livePrice;
                    tickerOpenPrice.current = livePrice;
                    tickerLastMilestone.current =
                      livePrice !== null
                        ? Math.floor(livePrice / 100) * 100
                        : null;
                    setPriceTicker(true);
                  } else {
                    coinBtnClickTimer.current = setTimeout(() => {
                      coinBtnClickTimer.current = null;
                      openCoinPicker();
                    }, 250);
                  }
                }}
              >
                <span className="mch-coin-icon">
                  {COIN_ICONS[coin] ?? coin[0]}
                </span>
                <div className="mch-coin-info">
                  <span className="mch-coin-pair">
                    {coin}
                    <span className="mch-coin-quote">/USD</span>
                  </span>
                  {Number.isFinite(livePrice ?? btcData?.price) && (
                    <>
                      <span className="mch-coin-price mch-coin-price--full">
                        {formatLivePrice(livePrice ?? btcData!.price!)}
                      </span>
                      <span className="mch-coin-price mch-coin-price--short">
                        {formatHeaderPriceMobile(livePrice ?? btcData!.price!)}
                      </span>
                    </>
                  )}
                  <span className="price-source">
                    <span className="price-source-fs-hint">
                      ⛶ {t("appShell.fullscreenHint")}
                    </span>
                  </span>
                </div>
                {coinTickers.get(coin)?.change !== undefined && (
                  <span className={`mch-coin-chg${coinTickers.get(coin)!.change >= 0 ? " mch-coin-chg--up" : " mch-coin-chg--down"}`}>
                    {coinTickers.get(coin)!.change >= 0 ? "▲" : "▼"} {Math.abs(coinTickers.get(coin)!.change).toFixed(1)}%
                  </span>
                )}
                <span className="mch-coin-chevron">▾</span>
              </button>
              )}
            </div>

            <div className="mch-right">
              {/* Only rendered on real phones/native now — the desktop-web
                  copy of this exact same set of controls lives in
                  .top-nav-icons instead (moved up there per instruction).
                  Never both at once: this is the mobile/native fallback for
                  PriceAlerts/BuySignals, which still need to stay mounted
                  somewhere at every width for their own background price-
                  watching/toast effects, and for the notifications bell,
                  which is still the only way to reach the feed on mobile
                  (FloatingNavBar's own Notifications icon was removed as a
                  duplicate entry point). */}
              {!(isDesktopWidth && !Capacitor.isNativePlatform()) && (
                <>
                  {chartModeToggle}
                  <PriceAlerts coin={coin} currentPrice={btcData?.price ?? 0} coinChatOpen={activeSection === "chart" && showCoinChat} />
                  <BuySignals onOpenUpgrade={onOpenUpgrade} hideTrigger={!isWideDesktop} />
                  <button
                    className="mch-search-btn mch-notif-feed-btn"
                    onClick={() => (user ? setNotificationsCenterOpen(true) : onOpenAuth())}
                    title={t("appShell.topNav.notifications")}
                  >
                    <svg
                      width="16"
                      height="16"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
                      <path d="M13.73 21a2 2 0 0 1-3.46 0" />
                    </svg>
                    <span className="mch-btn-label">{t("appShell.topNav.notifications")}</span>
                    {unreadNotifCount > 0 && (
                      <span className="mch-notif-feed-count">{unreadNotifCount > 9 ? "9+" : unreadNotifCount}</span>
                    )}
                  </button>
                </>
              )}
            </div>
          </div>
          )}

          <div className="main-content-row">
          <div
            ref={mainContentRef}
            className={`main-content${activeSection === "chart" || activeSection === "advance-chart" || activeSection === "markets" ? " chart-active" : ""}`}
          >
            <div
              className={`ptr-indicator${!ptrDragging ? " ptr-indicator--settling" : ""}`}
              style={{ height: ptrPullDistance }}
            >
              {(ptrPullDistance > 0 || ptrRefreshing) && (
                <span
                  className="ptr-logo-wrap"
                  style={!ptrRefreshing ? { transform: `rotate(${ptrProgress * 360}deg)` } : undefined}
                >
                  {ptrRefreshing && <span className="ptr-logo-glow" />}
                  {ptrRefreshing && <span className="ptr-logo-ring" />}
                  <LogoIcon size={26} animated={ptrRefreshing} />
                </span>
              )}
            </div>
            {/* Pull-to-refresh rebuilds everything below (new key), so each
                section loads its data again — no full app reload. */}
            <Fragment key={ptrKey}>
            {profile?.subscription_status === "past_due" && (
              <div className="pastdue-banner">
                <span>⚠️ {t("billing.pastDue.message")}</span>
                <button className="pastdue-banner-btn" onClick={onOpenUpgrade}>
                  {t("billing.pastDue.cta")}
                </button>
              </div>
            )}
            {error && (
              <div className="error-banner">
                <strong>⚠️ {t("main.error")}:</strong> {error}
              </div>
            )}

            {(activeSection === "chart" || activeSection === "markets") && (() => {
              // chartRightColEl itself is now declared once at component
              // scope (see its own comment above) so it's shared with the
              // every-other-page mobile block further down — rendered in
              // exactly ONE spot at a time regardless of which page, so
              // PaperTradingCard/OrderFlowPanel (which poll live data in
              // the background) are never double-mounted. At every width
              // narrower than 961px this renders exactly where it always
              // has (beside the chart, inside .chart-section-wrap,
              // preserving the existing tablet/mobile tab-switching
              // behavior untouched); only >=961px moves it into the new
              // experimental second column below.
              // chartRightColTabbedEl (Paper Trading / Order Flow Pressure /
              // Order Book as one flat tab row, "2col" layout only) is now
              // ALSO hoisted to component scope, same place/reasoning as
              // chartRightColEl right above it — reused here unchanged.
              // Markets keeps the exact same right-column sidebar (Paper
              // Trading/Order Flow/Daily Brief) and layout-mode machinery
              // below as the Chart page — just a much simpler left column
              // (GlobalMarkets itself has no order-book/resize-handle/
              // mobile-tab concept to wire up, unlike PriceChart's own). At
              // narrow widths chartRightColEl moves inside this column
              // (same fallback PriceChart's own chart-section-wrap does
              // via `{!isWideDesktop && chartRightColEl}` below) since the
              // page-row fallback further down only ever renders this one
              // column on its own.
              const chartColumnEl = activeSection === "markets" ? (
                <div className={`chart-column${isWideDesktop ? " chart-two-col-left" : ""}`}>
                  {/* Hidden (not unmounted), same display:none/contents
                      swap as every other page uses below for the same
                      mobileChartTab state — keeps GlobalMarkets' own
                      scroll position/live polling intact across toggles
                      instead of refetching every time. */}
                  <div style={!isWideDesktop ? { display: mobileChartTab === "orderbook" ? "none" : "contents" } : undefined}>
                    {/* Every platform: desktop arrows, phones swipe. */}
                    <MarketStories onSelectCoin={openStoryCoin} coinTickers={coinTickers} />
                    {/* Phones: sign-up banner right above Market Status. */}
                    {!isDesktopWidth && promoStripEl}

                    <GlobalMarkets
                      onOpenAuth={onOpenAuth}
                      onSelectCoin={(symbol) => { openChartCoin(symbol, { recent: true, navigate: true }); }}
                      // Coins table "Analyze" → that coin on Candle Insights
                      // (Elite; others get its promo, like the menu).
                      onAnalyzeCoin={(symbol) => {
                        // Desktop: go to the Candle Insights page for this coin.
                        // Phones / apps (Elite): the full Candle Insights opens
                        // right here in a sheet — no page change, the app's coin
                        // stays as it is. Non-Elite: the Candle Insights promo.
                        if (isWideDesktop) {
                          if (openChartCoin(symbol, { recent: true }) && openSection("candleai")) window.scrollTo({ top: 0 });
                          return;
                        }
                        if (user && hasAccess(tier, "elite")) { setAnalyzeSheetCoin(symbol.toUpperCase()); return; }
                        openSection("candleai");
                      }}
                      // "Trade" → that coin's paper ticket: phones switch to
                      // Paper trading; desktop scrolls the card beside the chart
                      // into view.
                      onTradeCoin={(symbol) => {
                        openChartCoin(symbol, { recent: true, navigate: true });
                        if (!isWideDesktop) switchMode("orderbook");
                        else window.setTimeout(() => document.querySelector(".ptc-card")?.scrollIntoView({ behavior: "smooth", block: "center" }), 450);
                      }}
                      // "Pools" → Liquidation Pools on that coin (Pro; others
                      // get its promo, same as the menu).
                      onPoolsCoin={(symbol) => {
                        if (openChartCoin(symbol, { recent: true }) && openSection("liqpools")) window.scrollTo({ top: 0 });
                      }}
                    />
                    {/* Site footer — desktop website only (not phones, not
                        the iOS app, whose bundle lacks those pages). Also
                        gives search engines a link from the homepage to /about. */}
                    {/* Mega footer: every page as a real <a href> (crawlable),
                        grouped like the menu, plus popular coin charts.
                        Plain clicks stay in the app (no reload). */}
                    {/* Website only (desktop + mobile web); never in the native apps. */}
                    {!Capacitor.isNativePlatform() && (() => {
                      const legal = ["es", "it", "tr"].includes(i18n.language) ? `.${i18n.language}` : "";
                      const inApp = (e: React.MouseEvent, go: () => void) => {
                        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                        e.preventDefault();
                        go();
                      };
                      const pages = NAV_ITEMS.filter((n) => !n.hidden && n.id !== "botadmin" && n.id !== "markets");
                      // Line icons: the menu's own paths where a page has one.
                      const fic = (d: string | string[], cls = "smf-ic") => (
                        <svg className={cls} width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          {(Array.isArray(d) ? d : [d]).map((p, i) => <path key={i} d={p} />)}
                        </svg>
                      );
                      const navD = (id: SectionId) => NAV_ITEMS.find((n) => n.id === id)?.d ?? "M4 12h16";
                      const FD = {
                        charts: ["M3 3v18h18", "M7 14l4-4 3 3 5-6"],
                        product: ["M12 2l9 5-9 5-9-5z", "M3 12l9 5 9-5", "M3 17l9 5 9-5"],
                        company: ["M3 21h18", "M5 21V7l7-4 7 4v14", "M9 21v-6h6v6"],
                        legal: ["M12 3v18", "M5 7h14", "M5 7l-3 7a4 4 0 0 0 6 0z", "M19 7l-3 7a4 4 0 0 0 6 0z", "M8 21h8"],
                        advance: ["M3 3h7v7H3z", "M14 3h7v7h-7z", "M3 14h7v7H3z", "M14 17h7", "M17.5 14v7"],
                        about: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z", "M12 16v-4", "M12 8h.01"],
                        support: ["M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"],
                        doc: ["M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z", "M14 2v6h6", "M8 13h8", "M8 17h5"],
                        lock: ["M5 11h14v10H5z", "M8 11V7a4 4 0 0 1 8 0v4"],
                      };
                      return (
                        <footer className="site-mega-footer">
                          <div className="smf-top">
                            <div className="smf-cta">
                              <h2>{t("siteFooter.ctaTitle")}</h2>
                              <p>{t("siteFooter.ctaBody")}</p>
                              <div className="smf-cta-btns">
                                {!user && <button type="button" className="smf-cta-primary" onClick={() => onOpenAuth("signup")}>{t("siteFooter.signUpFree")}</button>}
                                <button type="button" className="smf-cta-ghost" onClick={() => window.dispatchEvent(new CustomEvent("open-trading-agent"))}>{t("globalMarkets.tryAgent")}</button>
                              </div>
                              <span className="smf-cta-note">{t("siteFooter.alsoOnMobile")}</span>
                            </div>
                            <nav className="smf-col" aria-label={t("siteFooter.popularCharts")}>
                              <h2 className="smf-head">{fic(FD.charts, "smf-head-ic")}{t("siteFooter.popularCharts")}</h2>
                              <ul>
                                {FOOTER_COINS.slice(0, 8).map(([sym, slug, name]) => (
                                  <li key={slug}>
                                    <a href={`/chart/${slug}`} onClick={(e) => inApp(e, () => openChartCoin(sym, { recent: true, navigate: true }))}>
                                      <span className="smf-coin" style={{ background: (COIN_COLORS as Record<string, string>)[sym] ?? "#64748b" }} aria-hidden="true">{(COIN_GLYPHS as Record<string, string>)[sym] ?? sym[0]}</span>
                                      {t("siteFooter.coinChart", { name })}
                                    </a>
                                  </li>
                                ))}
                              </ul>
                            </nav>
                            {NAV_CATEGORIES.map((cat) => {
                              const items = pages.filter((n) => n.category === cat.id);
                              if (!items.length) return null;
                              return (
                                <nav key={cat.id} className="smf-col" aria-label={t(cat.labelKey)}>
                                  <h2 className="smf-head">{fic(cat.d, "smf-head-ic")}{t(cat.labelKey)}</h2>
                                  <ul>
                                    {items.map((n) => (
                                      <li key={n.id}>
                                        <a href={pathFor(n.id, coin)} onClick={(e) => inApp(e, () => { openSection(n.id); })}>{fic(n.d)}{t(n.labelKey)}</a>
                                      </li>
                                    ))}
                                  </ul>
                                </nav>
                              );
                            })}
                          </div>
                          <div className="smf-mid">
                            <div className="smf-brand">
                              <span className="smf-logo st-logo-wordmark"><span className="st-logo-simply">{BRAND_STEM}</span><span className="st-logo-ai">z</span></span>
                              <p>{t("siteFooter.tagline")}</p>
                              <a className="smf-social" href="https://x.com/coinhintz" target="_blank" rel="noopener noreferrer" aria-label="X (@coinhintz)">
                                <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M18.9 2H22l-6.8 7.8L23 22h-6.2l-4.8-6.3L6.4 22H3.3l7.3-8.3L1 2h6.3l4.4 5.8zM17.8 20.1h1.7L6.3 3.8H4.5z" /></svg>
                              </a>
                            </div>
                            <nav className="smf-col" aria-label={t("siteFooter.product")}>
                              <h2 className="smf-head">{fic(FD.product, "smf-head-ic")}{t("siteFooter.product")}</h2>
                              <ul>
                                <li><a href="/" onClick={(e) => inApp(e, () => { openSection("markets"); })}>{fic(navD("markets"))}{t("nav.markets")}</a></li>
                                <li><a href="/news" onClick={(e) => inApp(e, () => { openSection("news"); })}>{fic(navD("news"))}{t("nav.news")}</a></li>
                                <li><a href="/advance-chart" onClick={(e) => inApp(e, () => { openSection("advance-chart"); })}>{fic(FD.advance)}{t("siteFooter.advanceChart")}</a></li>
                                <li><a href="/candleinsights" onClick={(e) => inApp(e, () => { openSection("candleai"); })}>{fic(navD("candleai"))}{t("nav.candleai")}</a></li>
                              </ul>
                            </nav>
                            <nav className="smf-col" aria-label={t("siteFooter.company")}>
                              <h2 className="smf-head">{fic(FD.company, "smf-head-ic")}{t("siteFooter.company")}</h2>
                              <ul>
                                <li><a href="/about">{fic(FD.about)}{t("siteFooter.about")}</a></li>
                                <li><a href="/support">{fic(FD.support)}{t("siteFooter.support")}</a></li>
                              </ul>
                            </nav>
                            <nav className="smf-col" aria-label={t("siteFooter.legal")}>
                              <h2 className="smf-head">{fic(FD.legal, "smf-head-ic")}{t("siteFooter.legal")}</h2>
                              <ul>
                                <li><a href={`/terms${legal}.html`}>{fic(FD.doc)}{t("siteFooter.terms")}</a></li>
                                <li><a href={`/privacy${legal}.html`}>{fic(FD.lock)}{t("siteFooter.privacy")}</a></li>
                              </ul>
                            </nav>
                            {/* Popular searches: keyword-rich anchor text, each
                                pointing at the page that actually answers it. */}
                            <nav className="smf-col smf-col--wide" aria-label={t("siteFooter.popularSearches")}>
                              <h2 className="smf-head">{fic(["M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16z", "M21 21l-4.3-4.3"], "smf-head-ic")}{t("siteFooter.popularSearches")}</h2>
                              <ul>
                                {/* High-volume terms first (cryptocurrency prices,
                                    best crypto to buy, crypto trading), then the
                                    niche ones we rank for. Only terms a page here
                                    really answers — no wallets/exchanges/mining. */}
                                {(([
                                  ["markets", "cryptoPrices"], ["signals", "bestToBuy"], ["advance-chart", "tradingCharts"],
                                  ["heatmap", "btcLiqHeatmap"], ["liqpools", "liqLevels"], ["positions", "longShort"],
                                  ["candleai", "aiChartAnalysis"], ["marketheatmap", "marketHeatmap"], ["whales", "whaleTracker"],
                                  ["news", "cryptoNews"],
                                ]) as [SectionId, string][]).map(([id, key]) => (
                                  <li key={key}>
                                    <a href={pathFor(id, coin)} onClick={(e) => inApp(e, () => { openSection(id); })}>{fic(id === "advance-chart" ? FD.advance : navD(id))}{t(`siteFooter.search.${key}`)}</a>
                                  </li>
                                ))}
                              </ul>
                            </nav>
                            {/* Learn guides: static pages from scripts/build-learn.mjs,
                                so plain links (full page load, not the SPA). */}
                            <nav className="smf-col smf-col--wide" aria-label={t("siteFooter.learn")}>
                              <h2 className="smf-head">{fic(["M2 6l10-4 10 4-10 4z", "M6 8v6c0 2 3 4 6 4s6-2 6-4V8"], "smf-head-ic")}<a href="/learn" className="smf-head-link">{t("siteFooter.learn")}</a></h2>
                              <ul>
                                <li><a href="/blog">{fic(FD.doc)}{t("siteFooter.magazine")}</a></li>
                                {[
                                  ["liquidation-heatmap", "liqHeatmap"], ["long-short-ratio", "longShort"], ["funding-rate", "funding"],
                                  ["open-interest", "openInterest"], ["crypto-liquidations", "liquidations"],
                                  ["how-to-read-candlestick-charts", "candles"], ["rsi-indicator", "rsi"], ["position-size-risk-reward", "riskReward"],
                                ].map(([slug, key]) => (
                                  <li key={slug}><a href={`/learn/${slug}`}>{fic(FD.doc)}{t(`siteFooter.guides.${key}`)}</a></li>
                                ))}
                              </ul>
                            </nav>
                          </div>
                          <div className="smf-bottom">
                            <span>© {new Date().getFullYear()} Coinhintz ·{t("siteFooter.rights")}</span>
                            <p>{t("siteFooter.disclaimer")}</p>
                          </div>
                        </footer>
                      );
                    })()}
                  </div>
                  {/* Mobile Paper Trading/Order Flow for "orderbook" no
                      longer mounts here — moved to the same generic slot
                      every other non-chart page uses (further down,
                      activeSection !== "chart"), since this nested-inside
                      -.chart-column mount point gave Markets different
                      spacing/layout than every other page's identical
                      chartRightColEl despite being the exact same
                      component. One mount point, one layout context. */}
                </div>
              ) : (
                    <div className={`chart-column${isWideDesktop ? " chart-two-col-left" : ""}`}>
                    <div
                      className={`chart-section-wrap${obResizeIntro ? " chart-section-wrap--resize-intro" : ""} chart-section-wrap--tab-${mobileChartTab}`}
                      ref={chartWrapRef}
                      style={
                        {
                          "--ob-h": `${obSize.h}px`,
                          "--ob-w": `${obSize.w}px`,
                        } as React.CSSProperties
                      }
                    >
                      <PriceChart
                        refreshTrigger={refreshTrigger}
                        theme={theme}
                        coin={coin}
                        // Chart page "2col" (wide desktop): the Order Book /
                        // Order Flow column lives inside the price chart's
                        // own container, beside the chart, instead of as a
                        // separate page column.
                        // CoinMarketCap layout ("2col"): the Order Book is a tab
                        // in the right column now, not beside the chart.
                        sideColumn={undefined}
                        // 24h Vol: all exchanges (CoinPaprika), Binance until loaded.
                        quoteVolume24h={globalVol ?? coinTickers.get(coin)?.quoteVolume}
                        onZoneChange={(zone, price) => {
                          setChartZone(zone);
                          setChartPrice(price);
                        }}
                        onChartEventsChange={setChartEvents}
                        onOpenAuth={onOpenAuth}
                        onOpenUpgrade={onOpenUpgrade}
                        onOpenCoinPicker={openCoinPicker}
                        onSelectCoin={(symbol) => { openChartCoin(symbol, { recent: true }); }}
                        onFullscreenChange={setChartFullscreen}
                        coinChatOpen={SHOW_COIN_CHAT && showCoinChat}
                        onToggleCoinChat={SHOW_COIN_CHAT ? () => setShowCoinChat((v) => !v) : undefined}
                        // Desktop CMC layout: these stats sit in the left info
                        // column (same compact row) instead of the chart header.
                        headerStats={isWideDesktop && !distractionFree && chartLayoutMode === "2col" && !isMidWide ? undefined : mchBodyEl}
                        // "+ Add chart" shows for everyone until the absolute
                        // limit: signed-out → "log in" note; a free account
                        // with its row full → "upgrade to Pro" note.
                        headerExtra={activeSection === "chart" && maxExtraCharts > 0 && (!user || extraChartCoins.length < chartsPerRow * 2 - 1) ? (() => {
                          const isPaidTier = tier === "pro" || tier === "elite";
                          const needsUpgrade = !!user && !isPaidTier && extraChartCoins.length >= extraChartsCap;
                          return (
                          <span className="chart-add-wrap">
                            {/* Same segmented look as the line | TradingView switch. */}
                            <span className="cmct-seg">
                            <button
                              type="button"
                              className="cmct-btn chart-add-btn"
                              onClick={() => !user ? setAddChartWarn((v) => (v === "login" ? null : "login"))
                                : needsUpgrade ? setAddChartWarn((v) => (v === "upgrade" ? null : "upgrade"))
                                : setExtraChartCoins((arr) => {
                                  const used = new Set([coin, ...arr]);
                                  const next = ["ETH", "SOL", "BNB", "XRP", "BTC", "DOGE", "ADA", "AVAX"].find((s) => !used.has(s)) ?? "ETH";
                                  return [...arr.slice(0, extraChartsCap - 1), next];
                                })}
                            >
                              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
                              {t("extraChart.add")}
                            </button>
                            </span>
                            {!user && addChartWarn === "login" && (
                              <span className="chart-add-warn" role="alert">
                                <span className="chart-add-warn-text">{t("extraChart.loginWarn")}</span>
                                <button type="button" className="chart-add-warn-btn" onClick={() => { setAddChartWarn(null); onOpenAuth("login"); }}>
                                  {t("extraChart.login")}
                                </button>
                              </span>
                            )}
                            {needsUpgrade && addChartWarn === "upgrade" && (
                              <span className="chart-add-warn" role="alert">
                                <span className="chart-add-warn-text">{t("extraChart.upgradeWarn", { n: chartsPerRow * 2 })}</span>
                                <button type="button" className="chart-add-warn-btn" onClick={() => { setAddChartWarn(null); onOpenUpgrade(); }}>
                                  {t("extraChart.upgrade")}
                                </button>
                              </span>
                            )}
                          </span>
                          );
                        })() : undefined}
                        sideHeadIcon={{ glyph: COIN_ICONS[coin], color: coinAvatarColor(coin) }}
                        {...(() => {
                          // Row 1: beside the main chart. Row 2 (Pro / Elite):
                          // the rest, under it, same number per row.
                          if (activeSection !== "chart" || !user || maxExtraCharts === 0 || extraChartCoins.length === 0) return {};
                          const shown = extraChartCoins.slice(0, extraChartsCap);
                          // Swap two charts (-1 = main). Main ↔ extra: that
                          // coin becomes the page's coin, the old one takes
                          // its slot.
                          const swapCharts = (a: number, b: number) => {
                            if (a === b) return;
                            if (a >= 0 && b >= 0) {
                              swapSlotPrefs(a, b);
                              setExtraChartCoins((arr) => { const n = [...arr]; [n[a], n[b]] = [n[b], n[a]]; return n; });
                              return;
                            }
                            const k = a === -1 ? b : a;
                            const sym = extraChartCoins[k];
                            if (!sym) return;
                            const mainCoin = coin;
                            setExtraChartCoins((arr) => arr.map((x, i) => (i === k ? mainCoin : x)));
                            setCoin(sym as CoinSymbol);
                            clearCandleCache();
                          };
                          const dndFor = (pos: number): ChartDnd => ({
                            onDragStart: () => setChartDrag({ from: pos, over: null }),
                            onDragEnter: () => setChartDrag((d) => (d && d.over !== pos ? { ...d, over: pos } : d)),
                            onDrop: () => { if (chartDrag) swapCharts(chartDrag.from, pos); setChartDrag(null); },
                            onDragEnd: () => setChartDrag(null),
                            over: !!chartDrag && chartDrag.over === pos && chartDrag.from !== pos,
                            dragging: chartDrag?.from === pos,
                          });
                          const el = (sym: string, idx: number) => (
                            <ExtraCoinChart
                              key={`${idx}:${sym}`}
                              slot={idx}
                              dnd={dndFor(idx)}
                              coin={sym}
                              theme={theme}
                              icon={COIN_ICONS[sym]}
                              iconColor={coinAvatarColor(sym)}
                              onPickCoin={(anchor) => {
                                openCoinPicker(anchor);
                                pickerTargetRef.current = (s) => setExtraChartCoins((arr) => arr.map((x, i) => (i === idx ? s : x)));
                              }}
                              onClose={() => setExtraChartCoins((arr) => arr.filter((_, i) => i !== idx))}
                              onOpenUpgrade={() => onOpenUpgrade()}
                              // Double-click: this coin on the Advance Chart. The
                              // charts don't move — going back restores the main
                              // coin from the /chart/<coin> address.
                              onOpenAdvance={() => {
                                setCoin(sym as CoinSymbol);
                                clearCandleCache();
                                advanceChartPushedRef.current = true;
                                setActiveSection("advance-chart");
                              }}
                            />
                          );
                          const row2 = shown.slice(maxExtraCharts);
                          return {
                            sideCharts: <>{shown.slice(0, maxExtraCharts).map((s, i) => el(s, i))}</>,
                            sideChartsRow2: row2.length ? <>{row2.map((s, i) => el(s, i + maxExtraCharts))}</> : undefined,
                            sideChartsPerRow: chartsPerRow,
                            sideDnd: dndFor(-1),
                          };
                        })()}
                        pageTabBar={activeSection !== "chart" ? undefined : (isDesktopWidth || isTabletWide)
                          ? <CoinPageTabBar
                              tab={coinTab}
                              onChange={goCoinSection}
                              hasCycles={coin === "BTC"}
                              hasStats={isMidWide}
                              // ProVision on / off right here on the chart
                              // (on also switches to the Chart tab + candles).
                              proVisionOn={pvGate.on}
                              // ProVision's toggle moved into the chart's
                              // interval bar (next to Predict), like phones.
                            />
                          : <CoinPagePicker coin={coin} />}
                        onOpenDrawingTools={() => {
                          advanceChartPushedRef.current = true;
                          setActiveSection("advance-chart");
                        }}
                        onOpenPaperTrade={() => {
                          setMobileChartTab("orderbook");
                          mainContentRef.current?.scrollTo({ top: 0 });
                          window.scrollTo({ top: 0 });
                        }}
                        onNavigateToPage={() => {
                          if (!isDesktopWidth) {
                            setMobileAdvanceChartOpen(true);
                            return;
                          }
                          advanceChartPushedRef.current = true;
                          setActiveSection("advance-chart");
                        }}
                      >
                        {/* Rendered inside .price-chart-container itself
                            (PriceChart.tsx's own `children` slot), below
                            the chart, instead of as separate full-width
                            blocks after .chart-page-row. */}
                        {/* Wide desktop: Top Cryptocurrencies (same table as
                            the Markets page) full width, with a filter
                            dropdown (All / Watchlist / Winners / Losers /
                            Trending). Narrower widths keep the plain stacked
                            Watchlist + Trending as before. */}
                        {/* Every screen size now (mobile included) — the
                            old Watchlist + Trending lists are replaced by the
                            same panel; Watchlist lives in its filter. */}
                        {/* Phones: CoinMarketCap-style coin stats, above the
                            coin table (desktop has them in the left column). */}
                        {/* Peers for comparison: tick coins to overlay them
                            on a % comparison chart against this one. */}
                        {/* Desktop: hidden until "Compare {coin}" in the coin
                            panel is clicked. (Phones use the Compare sheet.) */}
                        {activeSection === "chart" && peersOpen && (
                          <div ref={peersRef}>
                            <PeerCompare coin={coin} theme={theme} />
                          </div>
                        )}
                        {activeSection === "chart" && !isDesktopWidth && (
                          <>
                            <CoinInfoPanel
                              phone
                              coin={coin}
                              ticker={coinTickers.get(coin)}
                              // iOS / Android app only: "Analyze in Candle
                              // Insights" up top, Compare at the bottom.
                              // Mobile web keeps Compare up top.
                              onAnalyze={Capacitor.isNativePlatform() ? () => { openSection("candleai"); window.scrollTo({ top: 0 }); } : undefined}
                              // Mobile (iOS, Android, mobile web): Liquidation Pools peek
                              // (Pro; locked preview otherwise).
                              onOpenPools={() => { if (openSection("liqpools")) window.scrollTo({ top: 0 }); }}
                            />
                            {/* Bitcoin only: Puell Multiple, Pi Cycle Top, Rainbow. */}
                            <MarketCycles coin={coin} theme={theme} />
                            {/* "Bitcoin News" (CMC app layout). */}
                            <CoinNews coin={coin} />
                            {/* Technicals, Seasonals, Markets, Fundamentals —
                                on the page; "More ▾" scrolls to them. */}
                            <CoinPageSections coin={coin} />
                          </>
                        )}
                        {/* Desktop: News · Technicals · Seasonals · Markets ·
                            Fundamentals on the page; the tabs scroll here. */}
                        {activeSection === "chart" && isDesktopWidth && (
                          <>
                            {/* iPad 13" portrait width: the left coin-info
                                column lives here, as the "Statistics" tab. */}
                            {isMidWide && (
                              <section id="coin-sec-stats" className="cps-desk-sec">
                                {/* Same title style as "Bitcoin Market Cycles". */}
                                <h2 className="mcyc-h">{t("coinInfo.statsTitle", { name: COINS.find((c) => c.symbol === coin)?.name ?? coin })}</h2>
                                <CoinInfoPanel
                                  coin={coin}
                                  ticker={coinTickers.get(coin)}
                                  noHeader
                                  onTrade={() => setTradeColTab("paper")}
                                  onAnalyze={() => { openSection("candleai"); window.scrollTo({ top: 0 }); }}
                                  onOpenPools={() => { if (openSection("liqpools")) window.scrollTo({ top: 0 }); }}
                                  peersShown={peersOpen}
                                  onCompare={() => {
                                    setPeersOpen((o) => {
                                      if (!o) setTimeout(() => peersRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 60);
                                      return !o;
                                    });
                                  }}
                                />
                              </section>
                            )}
                            {/* Bitcoin only (renders nothing otherwise). */}
                            <MarketCycles coin={coin} theme={theme} />
                            <CoinPageDesktopSections coin={coin} />
                          </>
                        )}
                        {!distractionFree ? (
                          <div className="chart-below-full" id={activeSection === "chart" ? "coin-sec-traders" : undefined}>
                            {/* Phones: titled like every other section on the page. */}
                            {activeSection === "chart" && !isDesktopWidth && (
                              <h2 className="cbp-sec-h">{t("appShell.topTraders", { name: COINS.find((c) => c.symbol === coin)?.name ?? coin })}</h2>
                            )}
                            <ChartBottomPanel
                              coin={coin}
                              onSelectCoin={(symbol) => {
                                openChartCoin(symbol);
                                // Glide back up to the chart for the picked coin.
                                requestAnimationFrame(() => {
                                  document.querySelector(".price-chart-container")?.scrollIntoView({ behavior: "smooth", block: "start" });
                                });
                              }}
                              onOpenAuth={onOpenAuth}
                              onOpenPaperTrading={() => setActiveSection("riskcalc")}
                            />
                          </div>
                        ) : null}
                      </PriceChart>
                      <div
                        className="chart-resize-handle"
                        onPointerDown={onResizePointerDown}
                        onPointerMove={onResizePointerMove}
                        onPointerUp={onResizePointerUp}
                      >
                        <svg
                          className="chart-resize-icon"
                          width="42"
                          height="42"
                          viewBox="0 0 64 64"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2.5"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                        >
                          {/* Hand / pointer finger */}
                          <path d="M28 30V14a3 3 0 0 1 6 0v16" />
                          <path d="M34 20a3 3 0 0 1 6 0v10" />
                          <path d="M40 23a3 3 0 0 1 6 0v10" />
                          <path d="M22 32a3 3 0 0 1 6 0v-2" />
                          <path d="M22 32v6c0 6.627 4.477 12 10 12h4c5.523 0 10-5.373 10-12v-9" />
                          {/* Left arrow */}
                          <line x1="12" y1="24" x2="2" y2="24" />
                          <polyline points="6,20 2,24 6,28" />
                          {/* Right arrow */}
                          <line x1="52" y1="24" x2="62" y2="24" />
                          <polyline points="58,20 62,24 58,28" />
                        </svg>
                      </div>
                      {!isWideDesktop && chartRightColTabbedEl}
                    </div>
                  </div>
              );
              return (
              <>
                {isWideDesktop && !distractionFree ? (
                  activeSection === "markets" ? (
                    // Markets desktop: always just chart + Daily Brief (no
                    // Paper Trading/Order Flow column, no expand toggle —
                    // the three chartLayoutMode choices below are a Chart-
                    // page-specific preference between three blocks;
                    // Markets only ever has two, so it ignores that picker
                    // entirely), or Daily Brief closed outright via the
                    // single-column toggle (marketsSingleColumn, its own
                    // icon next to where that picker would be).
                    // Daily Brief's column is replaced by the stories
                    // carousel at the top of the page (MarketStories).
                    <div className="chart-page-row">{chartColumnEl}</div>
                  ) : chartLayoutMode === "3col" ? (
                    <div className="chart-layout chart-layout--3col">
                      {chartColumnEl}
                      <div className="chart-three-col-mid">{chartRightColEl}</div>
                    </div>
                  ) : (
                    // CoinMarketCap-style: coin info column (left), chart +
                    // tabs (middle), Paper Trading | Order Book (right).
                    <div className="chart-layout chart-layout--cmc">
                      {/* 961–1149px: shown as the "Statistics" section under
                          the chart instead (isMidWide). */}
                      {!isMidWide && (
                      <div className="chart-cmc-left">
                        <CoinInfoPanel
                          coin={coin}
                          ticker={coinTickers.get(coin)}
                          stats={mchBodyEl}
                          onPickCoin={(el) => openCoinPicker(el)}
                          // "Paper trade" button → open the Paper Trading tab on the right.
                          onTrade={() => setTradeColTab("paper")}
                          // Desktop: the panel's button opens this coin on
                          // Candle Insights (Elite — others get its promo).
                          onAnalyze={() => { openSection("candleai"); window.scrollTo({ top: 0 }); }}
                          onOpenPools={() => { if (openSection("liqpools")) window.scrollTo({ top: 0 }); }}
                          peersShown={peersOpen}
                          onCompare={() => {
                            setPeersOpen((o) => {
                              if (!o) setTimeout(() => peersRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 60);
                              return !o;
                            });
                          }}
                        />
                      </div>
                      )}
                      {chartColumnEl}
                      {/* Desktop: Buy & Sell Signals takes this column's
                          place while it's open (hidden, not unmounted, so
                          the ticket keeps its state); back when it closes. */}
                      <div style={{ display: signalsOpen && isWideDesktop ? "none" : "contents" }}>
                        {chartTradeColEl}
                      </div>
                    </div>
                  )
                ) : (
                  <div className="chart-page-row">{chartColumnEl}</div>
                )}
              </>
              );
            })()}
            {activeSection === "advance-chart" && advMulti && (() => {
              // 2 or 4 charts: the page's coin first, then the saved extras.
              // Each is a light chart with its own coin + interval;
              // double-click one to open it alone with the full toolbar.
              const coins = [coin as string, ...advCoins.slice(0, advLayout - 1)];
              return (
                <div className={`adv-multi adv-multi--${advLayout}`}>
                  <div className="adv-multi-bar">
                    <button type="button" className="chart-tv-save-btn adv-multi-back" onClick={() => setAdvLayout(1)}>
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6" /></svg>
                      {t("extraChart.fullChart")}
                    </button>
                    {advLayoutPicker}
                  </div>
                  <div className="adv-multi-grid">
                    {coins.map((sym, idx) => (
                      <ExtraCoinChart
                        key={`adv${idx}:${sym}`}
                        slot={20 + idx}
                        showAskAgent
                        coin={sym}
                        theme={theme}
                        icon={COIN_ICONS[sym]}
                        iconColor={coinAvatarColor(sym)}
                        onPickCoin={(anchor) => {
                          openCoinPicker(anchor);
                          if (idx > 0) pickerTargetRef.current = (s) => setAdvCoins((arr) => arr.map((x, i) => (i === idx - 1 ? s : x)));
                        }}
                        onClose={() => {
                          // Closing a chart steps the layout down (4 → 2 → 1),
                          // keeping the charts that are left in order.
                          if (idx > 0) setAdvCoins((arr) => [...arr.filter((_, i) => i !== idx - 1), arr[idx - 1]]);
                          else if (advLayout === 2) { setCoin(advCoins[0] as CoinSymbol); clearCandleCache(); }
                          else { setCoin(advCoins[0] as CoinSymbol); clearCandleCache(); setAdvCoins((arr) => [...arr.slice(1), coin]); }
                          setAdvLayout(advLayout === 4 ? 2 : 1);
                        }}
                        onOpenUpgrade={() => onOpenUpgrade()}
                        onOpenAdvance={() => {
                          if (idx > 0) {
                            const prev = coin;
                            setCoin(sym as CoinSymbol);
                            clearCandleCache();
                            setAdvCoins((arr) => arr.map((x, i) => (i === idx - 1 ? prev : x)));
                          }
                          setAdvLayout(1);
                        }}
                      />
                    ))}
                  </div>
                </div>
              );
            })()}
            {activeSection === "advance-chart" && !advMulti && (
              <PriceChart
                toolbarExtra={advLayoutPicker}
                refreshTrigger={refreshTrigger}
                theme={theme}
                coin={coin}
                quoteVolume24h={coinTickers.get(coin)?.quoteVolume}
                onZoneChange={(zone, price) => {
                  setChartZone(zone);
                  setChartPrice(price);
                }}
                onOpenAuth={onOpenAuth}
                onOpenUpgrade={onOpenUpgrade}
                onOpenCoinPicker={openCoinPicker}
                onSelectCoin={(symbol) => { openChartCoin(symbol, { recent: true }); }}
                onFullscreenChange={setChartFullscreen}
                overlayStats={isDesktopWidth ? advStats : undefined}
                pageMode
                onNavigateBack={() => {
                  if (advanceChartPushedRef.current) {
                    advanceChartPushedRef.current = false;
                    window.history.back();
                  } else {
                    setActiveSection("chart");
                  }
                }}
              />
            )}
            {/* Signed-out visitors on the Chart or Advance Chart: sign-up
                card once per visit, at a random moment. */}
            {!user && (activeSection === "chart" || activeSection === "advance-chart" || (mobileAdvanceChartOpen && !isDesktopWidth)) && (
              <SignupPromoCard onSignUp={() => onOpenAuth("signup")} />
            )}
            {mobileAdvanceChartOpen && !isDesktopWidth && (
              <MobileSymbolSheet
                coin={coin}
                theme={theme}
                quoteVolume24h={coinTickers.get(coin)?.quoteVolume}
                ticker={coinTickers.get(coin)}
                onOpenAuth={onOpenAuth}
                onOpenUpgrade={onOpenUpgrade}
                onOpenCoinPicker={openCoinPicker}
                onClose={() => setMobileAdvanceChartOpen(false)}
                onOpenFullChart={() => {
                  setMobileAdvanceChartOpen(false);
                  advanceChartPushedRef.current = true;
                  setActiveSection("advance-chart");
                }}
              />
            )}
            {/* Hidden (not unmounted) rather than swapped out entirely
                while mobileChartTab is "orderbook" — same reasoning as
                candleAIVisited's own display:none/contents toggle just
                inside here: the page underneath (incl. CandleWatcher's
                already-persisted instance) keeps its scroll position/
                live polling/local state instead of refetching every time
                chart-right-col is flipped on and back off. */}
            <div style={{ display: mobileChartTab === "orderbook" ? "none" : "contents" }}>
            <Suspense fallback={<SectionLoading />}>
              {activeSection === "heatmap" && (
                <LiquidationHeatmap
                  coin={coin}
                  theme={theme}
                  onOpenAuth={onOpenAuth}
                  onOpenUpgrade={onOpenUpgrade}
                />
              )}
              {activeSection === "liqpools" && (
                <BlurGate
                  requiredTier="pro"
                  featureName={t("appShell.features.liqpools")}
                  onOpenAuth={onOpenAuth}
                  onOpenUpgrade={onOpenUpgrade}
                  className="bg-root--top"
                >
                  <LiquidationPools coin={coin} onOpenAuth={onOpenAuth} onOpenUpgrade={onOpenUpgrade} onOpenCoinPicker={openCoinPicker} />
                </BlurGate>
              )}
              {BotAdmin && activeSection === "botadmin" && <BotAdmin onOpenAuth={() => onOpenAuth()} />}
              {(activeSection === "macro" || activeSection === "btcmodels" || activeSection === "whales" || activeSection === "hfchart") && (
                <BlurGate
                  requiredTier="pro"
                  featureName={t(`appShell.features.${activeSection}`)}
                  onOpenAuth={onOpenAuth}
                  onOpenUpgrade={onOpenUpgrade}
                  className="bg-root--top"
                >
                  {activeSection === "macro" && <MacroLiquidity onOpenAuth={onOpenAuth} onOpenUpgrade={onOpenUpgrade} />}
                  {activeSection === "btcmodels" && <BitcoinModels onOpenAuth={onOpenAuth} onOpenUpgrade={onOpenUpgrade} />}
                  {activeSection === "whales" && <HyperliquidWhales coin={coin} onOpenAuth={onOpenAuth} onOpenUpgrade={onOpenUpgrade} />}
                  {activeSection === "hfchart" && <HighFrequencyChart coin={coin} onOpenAuth={onOpenAuth} onOpenUpgrade={onOpenUpgrade} />}
                </BlurGate>
              )}
              {activeSection === "onchain" && (
                <OnChainMetrics
                  onOpenAuth={onOpenAuth}
                  onOpenUpgrade={onOpenUpgrade}
                />
              )}
              {activeSection === "htf" && (
                <HTFAnalysis
                  coin={coin}
                  currentPrice={btcData?.price}
                  onOpenAuth={onOpenAuth}
                  onOpenUpgrade={onOpenUpgrade}
                />
              )}
              {activeSection === "positions" && <PositionFlows coin={coin} onOpenAuth={onOpenAuth} />}
              {activeSection === "orderflow" && (
                <OrderFlowFramework coin={coin} onOpenAuth={onOpenAuth} />
              )}
              {activeSection === "signals" && (
                <PredictionEngine
                  btcData={btcData}
                  coin={coin}
                  livePrice={livePrice}
                  onOpenAuth={onOpenAuth}
                  onOpenUpgrade={onOpenUpgrade}
                />
              )}
              {activeSection === "fundingbot" && (
                <FundingBot
                  coin={coin}
                  theme={theme}
                  onOpenAuth={onOpenAuth}
                  onOpenUpgrade={onOpenUpgrade}
                />
              )}
              {activeSection === "riskcalc" && (
                <TradeManager onOpenAuth={onOpenAuth} onOpenUpgrade={onOpenUpgrade} />
              )}
              {activeSection === "marketheatmap" && <MarketHeatmap />}
              {activeSection === "news" && (
                <FinanceNews
                  onSelectCoin={(symbol) => { openChartCoin(symbol, { recent: true, navigate: true }); }}
                  onOpenAuth={() => onOpenAuth()}
                  onOpenUpgrade={onOpenUpgrade}
                  onOpenWatchlist={() => {
                    setActiveSection("markets");
                    window.setTimeout(() => document.querySelector(".mst")?.scrollIntoView({ behavior: "smooth", block: "start" }), 120);
                  }}
                  recentCoins={recentCoins}
                />
              )}
              {activeSection === "altanalysis" && (
                <BlurGate
                  requiredTier="pro"
                  featureName={t("appShell.features.altanalysis")}
                  onOpenAuth={onOpenAuth}
                  onOpenUpgrade={onOpenUpgrade}
                  className="bg-root--top"
                >
                  <AltAnalysis
                    onOpenUpgrade={onOpenUpgrade ?? (() => {})}
                    onOpenAuth={onOpenAuth ?? (() => {})}
                  />
                </BlurGate>
              )}
              {activeSection === "options" && (
                <BlurGate
                  requiredTier="pro"
                  featureName={t("appShell.features.options")}
                  onOpenAuth={onOpenAuth}
                  onOpenUpgrade={onOpenUpgrade}
                  className="bg-root--top"
                >
                  <OptionsAnalytics />
                </BlurGate>
              )}
              {activeSection === "strategyalerts" && (
                <BlurGate
                  autoAuth
                  requiredTier="pro"
                  featureName={t("appShell.features.strategyalerts")}
                  onOpenAuth={onOpenAuth}
                  onOpenUpgrade={onOpenUpgrade}
                  className="bg-root--top"
                >
                  <StrategyAlerts />
                </BlurGate>
              )}
            </Suspense>
            {candleAIVisited && (
              <div style={{ display: activeSection === "candleai" ? "contents" : "none" }}>
                <Suspense fallback={activeSection === "candleai" ? <SectionLoading /> : null}>
                  <CandleWatcher
                    coin={coin}
                    theme={theme}
                    visible={activeSection === "candleai"}
                    onOpenAuth={onOpenAuth}
                    onOpenUpgrade={onOpenUpgrade}
                    ticker={coinTickers.get(coin)}
                    onOpenCoinPicker={openCoinPicker}
                    marketStats={cwMarketStats}
                  />
                </Suspense>
              </div>
            )}
            </div>
            {/* Paper Trading / Order Flow Pressure / Order Book — shown
                only while mobileChartTab is "orderbook", replacing the
                page above instead of stacking below it. Tabbed
                (chartRightColTabbedEl), same component the desktop
                top-bar flyout uses, not the plain stacked chartRightColEl
                — mobile had no tab switcher here at all before, unlike
                every desktop entry point into Paper Trading. Chart never
                hits this (it already renders the exact same
                chartRightColTabbedEl as part of its own layout, driven by
                the same mobileChartTab state — never both at once).
                Markets used to have its own separate nested mount point
                too, giving it different spacing from every other page
                despite being the identical component — now uses this
                same one, like everything else does. Advance Chart has no
                equivalent slot at all, so it's excluded rather than
                silently broken. Hidden via CSS (not unmounted) once
                activeSection allows it at all — mounting
                PaperTradingCard/OrderFlowPanel fresh on every tap was
                doing real synchronous work on the main thread right as the
                tap fired, which is why taps sometimes needed repeating. */}
            {!isWideDesktop && activeSection !== "chart" && activeSection !== "advance-chart" && (
              <div style={{ display: mobileChartTab === "orderbook" ? "contents" : "none" }}>
                {chartRightColTabbedEl}
              </div>
            )}
            </Fragment>
          </div>
          {/* Paper Trading / Buy Signals, added as a real column here
              when activated from their top-bar icons (desktop only —
              nothing ever renders into this on mobile/native, so it
              stays :empty/collapsed there), removed again the moment
              they're toggled off. BuySignals portals its own column
              content into this same element via columnTarget; Paper
              Trading's is simple enough to just render directly. */}
          <aside className="activated-panels-rail" ref={setActivatedPanelsRailEl}>
            {/* Chart (only — Markets never embeds one, "always just chart
                + Daily Brief" per chartColumnEl's own comment above)
                already embeds its own Paper Trading column directly in
                its "2col"/"2row"/"3col" layouts — showing the flyout too
                on that page would duplicate it side by side. */}
            {paperTradingFlyoutOpen && activeSection !== "chart" && (
              // Hidden (kept mounted) while Buy & Sell Signals has the column.
              <div className="activated-panel" style={signalsOpen ? { display: "none" } : undefined}>
                <div className="activated-panel-head">
                  <button
                    type="button"
                    className="activated-panel-close"
                    onClick={() => setPaperTradingFlyoutOpen(false)}
                    aria-label={t("common.close", "Close")}
                  >
                    ✕
                  </button>
                </div>
                {/* Same column as the #chart page (Paper Trading /
                    Position Intelligence tabs). */}
                {chartPaperColEl}
              </div>
            )}
          </aside>
          </div>
        </div>

        {SHOW_COIN_CHAT && activeSection === "chart" && (
          <aside
            className={`coin-chat-dock${showCoinChat ? " coin-chat-dock--open" : ""}${chatExpanded ? " coin-chat-dock--expanded" : ""}`}
          >
            <CoinChat
              coin={coin}
              onOpenAuth={onOpenAuth}
              onOpenUpgrade={onOpenUpgrade}
              onCloseDesktop={() => { setShowCoinChat(false); setChatExpanded(false); }}
              expanded={chatExpanded}
              onToggleExpand={() => setChatExpanded((v) => !v)}
              isOpen={showCoinChat}
              highlightCommentId={highlightCommentId}
              onHighlightDone={() => setHighlightCommentId(null)}
            />
            <button
              type="button"
              className="coin-chat-dock-bar"
              onClick={() => {
                // Also drop expanded mode when hiding — .coin-chat-card
                // switches to height:auto while expanded (CoinChat.css),
                // and collapsing straight from an auto-computed height to
                // 0 doesn't animate reliably (some engines just snap, some
                // visibly glitch mid-transition instead of collapsing),
                // which read as the panel "freezing" open on a long thread
                // tall enough for the difference to be obvious. Collapsing
                // from expanded's fixed 588px first avoids that entirely.
                setShowCoinChat((v) => !v);
                setChatExpanded(false);
              }}
              aria-label={showCoinChat ? t("coinChat.hide") : t("coinChat.triggerLabel")}
            >
              <span className="coin-chat-dock-bar-dot" />
              <span className="coin-chat-dock-bar-label">{t("coinChat.triggerLabel")}</span>
              <span className="coin-chat-dock-bar-right">
                {showCoinChat && (
                  <span className="coin-chat-dock-bar-action">{t("coinChat.hide")}</span>
                )}
                <span className={`coin-chat-dock-bar-chev${showCoinChat ? " coin-chat-dock-bar-chev--up" : ""}`}>
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M18 15l-6-6-6 6" />
                  </svg>
                </span>
              </span>
            </button>
          </aside>
        )}

        {coinPickerOpen && isDesktopWidth &&
          ReactDOM.createPortal(
            <>
              <div className="coin-picker-backdrop" onClick={closeCoinPicker} />
              <div
                className="coin-picker-menu coin-picker-menu--table"
                style={{ top: coinPickerPos.top, left: coinPickerPos.left }}
              >
                {coinPickerTableContent}
              </div>
            </>,
            document.body,
          )}
        {/* Phones / iOS: the shared BottomSheet. */}
        {!isDesktopWidth && (
          <BottomSheet
            open={coinPickerOpen}
            onClose={closeCoinPicker}
            title={t("appShell.coinPicker.title")}
            className="coin-picker-sheet coin-picker-bs"
            bodyClassName="coin-picker-bs-body"
            ariaLabel={t("appShell.coinPicker.title")}
          >
            {coinPickerTableContent}
          </BottomSheet>
        )}

        <CoinUnavailableSheet
          symbol={unavailableCoin}
          onClose={() => setUnavailableCoin(null)}
          onBrowse={() => openCoinPicker()}
        />
        <GlobalSearch
          open={globalSearch}
          onClose={() => setGlobalSearch(false)}
          onCoinSelect={(c) => { openChartCoin(c, { navigate: true, recent: true }); }}
          recentCoins={recentCoins}
          onClearRecent={() => { setRecentCoins([]); try { localStorage.removeItem(RECENT_COINS_KEY); } catch { /* ignore */ } }}
          coinTickers={coinTickers}
          onSectionSelect={(s) => { openSection(s as SectionId); }}
          // Mobile's only remaining path to this is FloatingNavBar's
          // Search icon (the old mobile header search button was moved
          // there) — "docked" attaches it directly above the nav bar.
          // Desktop used to be a centered ⌘K-style modal; now "anchored"
          // drops it directly under .top-nav-search instead (YouTube's own
          // search-bar-with-suggestions layout, not a page-dimming modal).
          variant={isWideDesktop || searchAnchor?.mobile ? "anchored" : "docked"}
          anchorRect={searchAnchor}
        />

        {/* Asset Calculator: shared bottom sheet (full height on phones,
            centred popup on desktop); Import / Export sit under the title. */}
        <BottomSheet
          open={assetPanelOpen}
          onClose={() => setAssetPanelOpen(false)}
          title={t("assetCalc.title")}
          className="asset-sheet"
          bodyClassName="bs-body--pad"
          desktopModal
          startFull
          headerExtra={
                <div className="asset-panel-header-actions asset-panel-header-actions--sheet">
                  <input
                    ref={importFileInputRef}
                    type="file"
                    accept="application/json,.json"
                    style={{ display: "none" }}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) importPositionsFromFile(file);
                      e.target.value = "";
                    }}
                  />
                  <button
                    className={`asset-icon-btn${importStatus === "done" ? " success" : importStatus === "error" ? " error" : ""}`}
                    onClick={() => importFileInputRef.current?.click()}
                    title={t("assetCalc.importHint")}
                  >
                    <span className="asset-icon-btn-glyph">↑</span> {t("assetCalc.import")}
                  </button>
                  <button
                    className={`asset-icon-btn${exportStatus === "done" ? " success" : exportStatus === "error" ? " error" : ""}`}
                    onClick={exportPositions}
                    title={t("assetCalc.exportHint")}
                  >
                    <span className="asset-icon-btn-glyph">↓</span> {t("assetCalc.export")}
                  </button>
                </div>
          }
        >
              <div className="asset-modal-content asset-modal-content--sheet">
                <PortfolioValueChart holdings={portfolioHoldings} formatCurrency={formatCurrency} />

                <div className="asset-value-card">
                  <span>{t("assetCalc.totalLabel")}</span>
                  <strong>{formatCurrency(totalAssetValue)}</strong>
                  <p className="asset-cost">
                    {t("assetCalc.costBasis", {
                      amount: formatCurrency(totalCostBasis),
                    })}
                  </p>
                  <p
                    className={`asset-pnl ${profitLoss >= 0 ? "positive" : "negative"}`}
                  >
                    {profitLoss >= 0 ? "+" : ""}
                    {formatCurrency(profitLoss)}
                  </p>
                </div>

                <div className="asset-positions-list">
                  {positions.map((pos) => {
                    const isCash = pos.catalogId === CASH_ID;
                    const meta = CATALOG.find((c) => c.id === pos.catalogId);
                    const symbol = isCash ? "USD" : (meta?.symbol ?? "");
                    const price = isCash ? 1 : positionPrices.get(symbol);
                    const amount = Number(pos.amount) || 0;
                    const cost = isCash ? 0 : (Number(pos.cost) || 0);
                    const value = price ? amount * price : 0;
                    const pnl = value - amount * cost;
                    return (
                      <div className="asset-position-row" key={pos.id}>
                        <select
                          className="coin-select asset-position-coin"
                          value={pos.catalogId}
                          onChange={(e) =>
                            updatePosition(pos.id, { catalogId: e.target.value })
                          }
                        >
                          <option value={CASH_ID}>💵 {t("appShell.portfolio.cashOption")}</option>
                          {CATALOG.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.symbol} — {c.name}
                            </option>
                          ))}
                        </select>

                        <input
                          type="number"
                          min="0"
                          step="0.0001"
                          className="asset-position-input"
                          value={pos.amount}
                          onFocus={() =>
                            pos.amount === "0" && updatePosition(pos.id, { amount: "" })
                          }
                          onChange={(e) =>
                            updatePosition(pos.id, { amount: e.target.value })
                          }
                          placeholder={isCash ? t("assetCalc.cashLabel") : t("assetCalc.amountLabel", { coin: symbol })}
                        />

                        {/* Cost basis doesn't mean anything for cash — a dollar
                            is always worth a dollar, no P&L to track. Kept as
                            a real (disabled) <input>, not a swapped-out <div>
                            — the mobile grid layout positions these fields by
                            :nth-of-type(input), which a differently-tagged
                            element would silently fall out of. */}
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          className="asset-position-input"
                          disabled={isCash}
                          value={isCash ? "" : pos.cost}
                          onFocus={() =>
                            pos.cost === "0" && updatePosition(pos.id, { cost: "" })
                          }
                          onChange={(e) =>
                            updatePosition(pos.id, { cost: e.target.value })
                          }
                          placeholder={isCash ? "—" : t("assetCalc.costLabel", { coin: symbol })}
                        />

                        <div className="asset-position-result">
                          {isCash ? (
                            <span className="asset-position-live-price">{t("assetCalc.cashNote")}</span>
                          ) : (
                            <>
                              <span className="asset-position-live-price">
                                {price ? t("assetCalc.priceAt", { price: formatCurrency(price) }) : "—"}
                              </span>
                              <span
                                className={`asset-position-pnl${pnl >= 0 ? " positive" : " negative"}`}
                              >
                                {amount > 0 ? `${pnl >= 0 ? "+" : ""}${formatCurrency(pnl)}` : "—"}
                              </span>
                            </>
                          )}
                        </div>

                        <button
                          className="asset-position-remove"
                          onClick={() => removePosition(pos.id)}
                          disabled={positions.length === 1}
                          title={t("assetCalc.removePosition")}
                        >
                          ✕
                        </button>
                      </div>
                    );
                  })}
                </div>

                <button className="asset-add-btn" onClick={addPosition}>
                  {t("assetCalc.addPosition")}
                </button>
              </div>
        </BottomSheet>

        {/* Price signal banner (bullish/bearish) hidden for now — see
            priceAlert state above, logic left intact to re-enable easily. */}

        {/* Whale alerts now show in the price toast (BtcMoveToast below). */}

        <div ref={backSwipeRef} className="back-swipe" aria-hidden="true">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><line x1="19" y1="12" x2="5" y2="12" /><polyline points="12 19 5 12 12 5" /></svg>
        </div>
      </div>
      {/* end app-shell-body */}

      <PushToast />
      {/* "Allow AI features?" — asked before anything is sent to OpenAI. */}
      <AiConsentHost />
      <TradingAgent
        selectedCoin={coin}
        // No floating trigger on the Advance Chart (desktop) — it sat over
        // the chart's own banners there; the agent is still reachable from
        // the top bar / everywhere else.
        hideTrigger={!isWideDesktop || activeSection === "advance-chart"}
        isMobile={!isWideDesktop}
        viewingCoin={AGENT_COIN_PAGES.has(activeSection) ? coin : null}
        viewingPage={AGENT_COIN_PAGES.has(activeSection) ? activeSection : null}
        coinTickers={coinTickers}
        onNavigateToSection={(section) => setActiveSection(section as SectionId)}
        onAgentLocked={agentGate}
        onReportIssue={() => setContactOpen(true)}
        showIntroShowcase={showAgentShowcase}
        // Advance Chart page — the floating trigger asks for (and
        // attaches) a chart screenshot instead of opening blank; see
        // TradingAgent.tsx's own Props comments for the event handoff.
        triggerLabel={activeSection === "advance-chart" ? t("appShell.askAgent") : undefined}
        triggerCapturesChart={activeSection === "advance-chart"}
      />
      {showAgentShowcase && <AgentIntroShowcase />}
      <NotificationsCenter
        open={notificationsCenterOpen}
        onClose={() => setNotificationsCenterOpen(false)}
        anchor={isDesktopWidth && !Capacitor.isNativePlatform() ? notifAnchor : null}
        onUnreadCountChange={setUnreadNotifCount}
        onOpenSettings={() => {
          setNotificationsCenterOpen(false);
          setProfileInitialTab("notifications");
          setProfileOpen(true);
        }}
      />
      {/* News (Daily Brief) — the original draggable bottom sheet, same as
          before, but mounted fresh on each tap starting at "expanded"
          (not the small docked pill) since there's no more auto-open
          instance keeping it around collapsed in the background. Its own
          "full"/"expanded" states already render their own .db-backdrop
          (DailyBrief.tsx), and dragging down to "minimized" fires
          onDismiss, which unmounts this the same way the old auto-open
          instance did. Explicit !isWideDesktop guard here too, not just
          reliance on dailyBriefPanelOpen never being set true on desktop
          (its only trigger, FloatingNavBar's News icon, is itself
          desktop-gated) — belt and suspenders against any future code
          path, or a stale true value surviving a mobile→desktop resize,
          ever showing this bottom-sheet UI on desktop. */}
      {/* The native app is never "desktop": the unfolded iPhone Duo is
          ≥961px wide but still uses the phone UI and its News button. */}
      {dailyBriefPanelOpen && (!isWideDesktop || Capacitor.isNativePlatform()) && (
        <DailyBrief
          coinTickers={coinTickers}
          initialState="expanded"
          onDismiss={() => setDailyBriefPanelOpen(false)}
        />
      )}
      {/* Markets coins table → "Analyze" (Elite, phones / apps): the real
          Candle Insights for that coin, in a sheet over the page. Desktop
          goes to the Candle Insights page instead. Mounted only while open. */}
      <BottomSheet
        open={!!analyzeSheetCoin}
        onClose={() => setAnalyzeSheetCoin(null)}
        // Scrolled: the chart's O/H/L/C line appears under the title.
        title={analyzeSheetCoin ? (
          <ScrollPriceTitle
            title={t("marketSignals.analyzeCoin", { sym: analyzeSheetCoin })}
            legend={analyzeLegend}
          />
        ) : ""}
        ariaLabel={analyzeSheetCoin ? t("marketSignals.analyzeCoin", { sym: analyzeSheetCoin }) : undefined}
        className="cw-sheet"
        bodyClassName="cw-sheet-body"
        hideClose
      >
        {analyzeSheetCoin && (
          <Suspense fallback={<SectionLoading />}>
            <CandleWatcher
              key={analyzeSheetCoin}
              coin={analyzeSheetCoin}
              theme={theme}
              visible
              onOpenAuth={onOpenAuth}
              onOpenUpgrade={onOpenUpgrade}
              ticker={coinTickers.get(analyzeSheetCoin as CoinSymbol)}
              onLegend={setAnalyzeLegend}
              marketStats={analyzeSheetCoin === coin ? cwMarketStats : undefined}
            />
          </Suspense>
        )}
      </BottomSheet>
      {/* Mobile/iOS only by design, not just CSS — FloatingNavBar.css also
          hides it at desktop widths, but gating the mount itself here too
          means none of its click handlers or active-pill state exist on
          desktop at all. */}
      {!isWideDesktop && !distractionFree && !chartFullscreen && (
        <FloatingNavBar
          signalsOpen={signalsOpen}
          onSearch={openMobileSearch}
          searchOpen={globalSearch}
          profileOpen={profileOpen}
          agentUnread={agentUnread}
          onOpenDailyBrief={() => setDailyBriefPanelOpen((v) => !v)}
          dailyBriefOpen={dailyBriefPanelOpen}
          agentLocked={!hasAccess(tier, "elite")}
          onAgentLocked={agentGate}
          onGoHome={() => {
            // Closes whichever of the four mutually-exclusive panels is
            // currently open (each a no-op if it's already closed) and
            // drops back to the Trade page (#trade) — Home's own "you're at
            // rest" state, not a fifth panel of its own. Matches the app's
            // default landing section (see activeSection's initializer).
            if (signalsOpen) window.dispatchEvent(new CustomEvent("close-buy-signals"));
            setAssetPanelOpen(false);
            setProfileOpen(false);
            setGlobalSearch(false);
            setDailyBriefPanelOpen(false);
            setChartAnalyzeOpen(false);
            // Home = the Markets page.
            setActiveSection("markets");
            // Always back to Live market (from Paper trading too) — with
            // the same switch splash as the header switcher.
            switchMode("chart");
          }}
          homeActive={activeSection === "markets" && mobileChartTab === "chart" && !signalsOpen && !assetPanelOpen && !globalSearch && !profileOpen && !dailyBriefPanelOpen}
          showAgentShowcase={showAgentShowcase}
          // Long-press Home → open the app menu (same as ☰ on Markets).
          onHomeLongPress={() => setMobileNavOpen(true)}
        />
      )}
      {/* Agent Ready is elite-only (see hasAccess(tier, "elite") above) —
          tapping it while locked shows this dedicated single-plan Elite
          card instead of the generic 3-tier UpgradeModal, so the promo
          stays scoped to the one tier that's actually relevant. */}
      {showEliteUpsell && (
        <EliteUpsellModal
          onClose={() => setShowEliteUpsell(false)}
          onOpenAuth={onOpenAuth}
        />
      )}

      {priceTicker &&
        (pipWindow
          ? ReactDOM.createPortal(
              <PriceTickerFullscreen
                coin={coin}
                theme={theme}
                livePrice={livePrice}
                btcPrice={btcData?.price}
                openPrice={tickerOpenPrice.current}
                tickerFlash={tickerFlash}
                tickerMuted={tickerMuted}
                onToggleMute={() => setTickerMuted((v) => !v)}
                rockets={rockets}
                onExit={() => {
                  closePip();
                  setPriceTicker(false);
                }}
                isPopped
              />,
              pipWindow.document.body,
            )
          : (
            <PriceTickerFullscreen
              coin={coin}
              theme={theme}
              livePrice={livePrice}
              btcPrice={btcData?.price}
              openPrice={tickerOpenPrice.current}
              tickerFlash={tickerFlash}
              tickerMuted={tickerMuted}
              onToggleMute={() => setTickerMuted((v) => !v)}
              rockets={rockets}
              onExit={() => setPriceTicker(false)}
              onPopOut={pipSupported ? () => requestPip() : undefined}
            />
          ))}
    </div>
    <BtcMoveToast
      // Price moves only — whale transfers are listed in Notifications →
      // Whale alerts instead of popping up here.
      alert={notificationsEnabled && !chartFullscreen ? btcMoveAlert : null}
      onDismiss={dismissBtcAlert}
    />
    {focusToast && ReactDOM.createPortal(
      <div className="focus-toast" role="status">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
        </svg>
        {t("appShell.focus.activated")}
      </div>,
      document.body,
    )}
    </>
  );
}

/* ── Auth gate — decides what to render based on auth state ── */
function AppGate() {
  const { user, profile, profileLoading, loading: authLoading, refreshProfile } = useAuth();
  const [minTimeElapsed, setMinTimeElapsed] = useState(false);
  useEffect(() => {
    // Long enough for the "Ink first" logo animation (C written, coin pops
    // in, rim draws round — ~1.6s) to finish before the screen fades away.
    const t = setTimeout(() => setMinTimeElapsed(true), 1650);
    return () => clearTimeout(t);
  }, []);

  // Only the *first* profile fetch after sign-in should blank the screen to
  // the boot splash. refreshProfile() (e.g. saving an alert sound, the
  // post-Stripe-checkout poll) also flips profileLoading, but that's a
  // background refresh — showing the boot screen for it unmounts the whole
  // app tree and wipes any open modal's local state (profileOpen etc).
  const initialLoadDoneFor = useRef<string | null>(null);
  const isInitialLoad = user ? initialLoadDoneFor.current !== user.id : false;
  useEffect(() => {
    if (user && !profileLoading) initialLoadDoneFor.current = user.id;
    if (!user) initialLoadDoneFor.current = null;
  }, [user, profileLoading]);
  const [showAuth, setShowAuth] = useState(false);
  // Which screen the sign-in window opens on (null = its welcome screen).
  const [authView, setAuthView] = useState<"login" | "signup" | null>(null);
  const [showUpgrade, setShowUpgrade] = useState(false);
  // The plan picker ("Choose your plan") is only for signed-in users —
  // anyone not signed in gets the sign in / sign up screen instead, from
  // every entry point (buttons, upgrade-reminder push taps, etc.).
  const userRef = useRef(user);
  userRef.current = user;
  // Signed out → sign in / sign up first, then come back to the plan picker.
  const upgradeAfterAuthRef = useRef(false);
  const openUpgrade = useCallback(() => {
    if (userRef.current) setShowUpgrade(true);
    else { upgradeAfterAuthRef.current = true; setShowAuth(true); }
  }, []);
  useEffect(() => {
    if (user && upgradeAfterAuthRef.current) {
      upgradeAfterAuthRef.current = false;
      setShowUpgrade(true);
    }
  }, [user]);

  // Native Google sign-in opens an in-app browser and returns immediately —
  // the real session lands later, asynchronously, via a deep-link listener
  // (see AuthContext's appUrlOpen handler), decoupled from AuthModal itself.
  // AuthModal has no way to close on that completion, so close it here
  // instead: once authenticated, the sign-in modal should never still be up.
  useEffect(() => {
    if (user) setShowAuth(false);
  }, [user]);

  // Any component can open the sign-in window: dispatch "open-auth" with
  // detail { view: "signup" | "login" } (e.g. the coin page's stop-level gate).
  useEffect(() => {
    const onOpenAuth = (e: Event) => {
      if (userRef.current) return;
      const view = (e as CustomEvent<{ view?: "login" | "signup" }>).detail?.view ?? null;
      setAuthView(view);
      setShowAuth(true);
    };
    window.addEventListener("open-auth", onOpenAuth);
    return () => window.removeEventListener("open-auth", onOpenAuth);
  }, []);

  // Tapping an upgrade-reminder-push notification (pushNotifications.ts)
  // dispatches this instead of calling setShowUpgrade directly — that
  // service module sits well below App.tsx and has no access to this state.
  useEffect(() => {
    const onOpenUpgradeEvent = () => openUpgrade();
    window.addEventListener("open-upgrade-modal", onOpenUpgradeEvent);
    return () => window.removeEventListener("open-upgrade-modal", onOpenUpgradeEvent);
  }, [openUpgrade]);

  // Theme, everywhere (desktop, mobile web, iOS app): "System" (nothing
  // saved) follows the device live; picking Light or Dark is saved and kept
  // — across refreshes and app restarts — until they choose again.
  const [theme, setThemeState] = useState<"dark" | "light">(() => {
    let t: "dark" | "light" = window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    try {
      const saved = localStorage.getItem("theme");
      if (saved === "dark" || saved === "light") t = saved;
    } catch { /* ignore */ }
    // Set right away (not in the effect below) so the launch screen's first
    // frame already has the right theme.
    document.documentElement.setAttribute("data-theme", t);
    return t;
  });

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    // Mobile Safari tints its top/bottom bars with this — match the app bg.
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "dark" ? "#000000" : "#ffffff");
  }, [theme]);

  // Follow the OS theme live — switching the phone's appearance switches
  // the app right away. Also re-checks when the app comes back to the
  // foreground, in case the change happened while it was in the background.
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    // A saved Light/Dark pick wins over the system.
    const hasChoice = () => {
      try { return !!localStorage.getItem("theme"); } catch { return false; }
    };
    const sync = () => { if (!hasChoice()) setThemeState(mq.matches ? "dark" : "light"); };
    const handleChange = (e: MediaQueryListEvent) => { if (!hasChoice()) setThemeState(e.matches ? "dark" : "light"); };
    const onVisible = () => { if (document.visibilityState === "visible") sync(); };
    mq.addEventListener("change", handleChange);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      mq.removeEventListener("change", handleChange);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  // "system": forget the saved pick and follow the device again.
  const setTheme = (t: "dark" | "light" | "system") => {
    if (t === "system") {
      try { localStorage.removeItem("theme"); } catch { /* ignore */ }
      setThemeState(window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light");
      return;
    }
    setThemeState(t);
    // Remember the pick (survives refresh / app restart, overrides the system).
    try { localStorage.setItem("theme", t); } catch { /* ignore */ }
  };

  // Sync pending terms agreement to DB once user is authenticated
  useEffect(() => {
    if (!user) return;
    const pending = localStorage.getItem("terms_agreed_at");
    if (!pending) return;
    saveTermsAgreement(user.id, pending).then(({ error }) => {
      // Keep the pending flag on failure — the fallback TermsGateModal gate
      // still requires real agreement, and clearing this would silently
      // lose it. This effect retries next time `user` changes identity.
      if (error) return;
      localStorage.removeItem("terms_agreed_at");
      refreshProfile();
    });
  }, [user]);

  // Handle Stripe return — poll until tier changes (webhook is async)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("payment") === "cancelled") {
      window.history.replaceState({}, "", "/");
      return;
    }
    if (params.get("payment") !== "success" || !user) return;
    window.history.replaceState({}, "", "/");

    let attempts = 0;
    const poll = async () => {
      await refreshProfile();
      attempts++;
      if (attempts < 10) setTimeout(poll, 2000); // retry every 2s for up to 20s
    };
    poll();
  }, [user]);

  // Blank screen while Supabase resolves the session — prevents any flicker
  // The launch screen holds for at least 1.5s for everyone (signed in or
  // not) — long enough to see the logo whirl, stop and the name fade in.
  const booting = !!(authLoading || (user && profileLoading && isInitialLoad) || !minTimeElapsed);
  // Coinbase-style hand-off: when the boot screen goes, a copy of it is laid
  // over the app and faded out, so the app cross-fades in under the logo.
  const wasBootingRef = useRef(booting);
  const bootHtmlRef = useRef<string | null>(null);
  // Layout effect: the copy must be in place before the first app frame
  // paints, or the app flashes for a frame between the two.
  useLayoutEffect(() => {
    if (booting) { wasBootingRef.current = true; return; }
    if (!wasBootingRef.current) return;
    wasBootingRef.current = false;
    if (!bootHtmlRef.current) return;
    const wrap = document.createElement("div");
    wrap.innerHTML = bootHtmlRef.current;
    const el = wrap.firstElementChild as HTMLElement | null;
    if (!el) return;
    el.classList.add("app-boot-screen--leaving");
    // No dots in the fade-out copy — they'd linger over the app's cards.
    el.querySelector("canvas.boot-field")?.remove();
    el.removeAttribute("role");
    el.setAttribute("aria-hidden", "true");
    document.body.appendChild(el);
    const id = window.setTimeout(() => el.remove(), 600);
    return () => { window.clearTimeout(id); el.remove(); };
  }, [booting]);

  if (booting) {
    return (
      // Coinbase's launch sequence with our look: the app background and
      // our logo (with its loading spinner) dead centre — the same spot and
      // size as the iOS launch screen (Splash.imageset), so start-up flows
      // straight on — then only the name fades in at the bottom.
      <div
        ref={(el) => { if (el) bootHtmlRef.current = el.outerHTML; }}
        className="app-boot-screen app-boot-screen--brand"
        role="status"
        aria-label="Coinhintz"
      >
        {/* Harnessing chaos: dots from the whole screen fly in and build
            the logo, then the real logo fades in over them. */}
        <BootField />
        <span className="boot-logo-wrap boot-line">
          <svg width="66" height="66" viewBox="0 0 36 36" aria-hidden="true" overflow="visible">
            <defs>
              <linearGradient id="bootLineG" x1="0" y1="0" x2="36" y2="36" gradientUnits="userSpaceOnUse">
                <stop offset="0" stopColor="#4f46e5" />
                <stop offset="1" stopColor="#2563eb" />
              </linearGradient>
            </defs>
            <circle className="bl-disc" cx="18" cy="18" r="16" fill="url(#bootLineG)" />
            <path className="bl-a1" d="M 23.3 12.7 A 7.5 7.5 0 0 0 10.5 18" pathLength={1} stroke="#4ade80" strokeWidth="4" strokeLinecap="round" fill="none" />
            <path className="bl-a2" d="M 10.5 18 A 7.5 7.5 0 0 0 23.3 23.3" pathLength={1} stroke="#ffffff" strokeWidth="4" strokeLinecap="round" fill="none" />
            <circle className="bl-rim" cx="18" cy="18" r="16" stroke="#818cf8" strokeWidth="2" fill="none" />
          </svg>
        </span>
        {/* The name types itself in once the logo has formed. */}
        <span className="boot-spin-word" aria-hidden="true">
          {"coinhintz".split("").map((ch, i) => (
            <span key={i} className={i === 8 ? "z" : undefined} style={{ animationDelay: `${1.25 + i * 0.07}s` }}>{ch}</span>
          ))}
        </span>
      </div>
    );
  }

  // Gate: signed in but hasn't agreed to terms yet (covers first-time OAuth users).
  // Skip if a pending local agreement is still being flushed to the DB (the
  // effect above) — otherwise anyone who just checked the box in AuthModal
  // right before signing in briefly sees this same prompt again.
  const pendingTermsFlush = !!localStorage.getItem("terms_agreed_at");
  if (user && profile && !profile.terms_agreed_at && !pendingTermsFlush) {
    return <TermsGateModal userId={user.id} onAgreed={refreshProfile} />;
  }

  // Gate: signed in but has no username — the only way to land here is
  // Google/Apple sign-in (a redirect straight to the provider, with no
  // form of ours to add a username field to) or a pre-existing account
  // from before this field existed. AuthModal's own signup form already
  // makes it mandatory for anyone who goes through that.
  if (user && profile && !profile.username) {
    return <UsernameGateModal userId={user.id} onSaved={refreshProfile} />;
  }

  // No more blanket "signed out = LandingPage instead of the whole app"
  // wall — none of the real pages require signing in to view/use anymore
  // (pro/elite tier gates are unaffected, and Paper Trading's own sign-up
  // requirement is enforced inside PaperTradingCard itself, not here).
  // AuthModal is still reachable via onOpenAuth wherever something
  // actually needs an account.
  return (
    <>
      <AppDashboard
        onOpenAuth={(view) => { setAuthView(view ?? null); setShowAuth(true); }}
        onOpenUpgrade={openUpgrade}
        theme={theme}
        setTheme={setTheme}
      />
      <MagazineSheet />
      {showAuth && <AuthModal initialView={authView ?? undefined} onClose={() => {
        setShowAuth(false); setAuthView(null);
        // Closed without signing in → don't pop the plan picker later, and
        // tell any upgrade screen waiting on sign-in to close (useAuthFirst).
        if (!userRef.current) {
          upgradeAfterAuthRef.current = false;
          window.dispatchEvent(new Event(AUTH_DISMISSED_EVENT));
        }
      }} />}
      {showUpgrade && user && (
        <UpgradeModal
          onClose={() => setShowUpgrade(false)}
          onOpenAuth={() => {
            setShowUpgrade(false);
            upgradeAfterAuthRef.current = true;
            setShowAuth(true);
          }}
        />
      )}
      <ResolutionBanner />
    </>
  );
}

function App() {
  return (
    <>
      {/* Outside AuthProvider/AppGate entirely, deliberately — AppGate has
          several early returns (boot screen, auth gate, terms gate) before
          it ever reaches the dashboard; mounting this inside any one of
          those branches would miss the others. This way it's guaranteed
          to show regardless of auth/loading state — a connectivity notice
          is exactly the kind of thing you still need to see while stuck
          on, say, the boot screen because the network request behind it
          never came back. */}
      <OfflineBanner />
      <AuthProvider>
        <AppGate />
      </AuthProvider>
    </>
  );
}

export default App;
