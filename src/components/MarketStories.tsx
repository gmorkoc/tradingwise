// Markets page (desktop): a Coinbase-style horizontal carousel that replaces
// the Daily Brief column. Three kinds of panels:
//   • odds — a live Polymarket prediction (outcome lines + volume), paired
//     with a matching news story (photo + summary)
//   • news — a Daily Brief story with its photo
//   • coin — a top mover: logo, price, 24h change, 7d sparkline, volume
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Capacitor } from "@capacitor/core";
import { openInApp } from "../utils/externalLinks";
import { useTranslation } from "react-i18next";
import { fetchBrief, extractChips, renderChip, type BriefItem } from "./DailyBrief";
import type { Ticker24h } from "../services/coinglass";
import { getMarkets, requestSparklines, useSparklines, withSparklines } from "../services/marketData";
import { HotNow } from "./HotNow";
import { supabase } from "../services/supabase";
import "../styles/MarketStories.css";

// News sources that feed "Hot now" (fast, wire-style headlines). Every
// other source goes to the stories carousel, which leans on photos.
const HOT_SOURCES = new Set(["The Block", "CryptoSlate", "Cryptonews", "Bitcoin Magazine", "CNBC Markets", "Investing.com"]);

type Outcome = { label: string; prob: number; color: string; history: number[] };
type OddsEvent = { eyebrow: string; title: string; url: string; volume: number; outcomes: Outcome[]; match: RegExp };
type CgCoin = {
  id: string; symbol: string; name: string; image: string; market_cap_rank: number;
  current_price: number; price_change_percentage_24h: number | null; total_volume: number;
  sparkline_in_7d?: { price: number[] };
};

// Top-100 coins (no stablecoins), biggest 24h gainer first.
const sortedMovers = (coins: CgCoin[]) =>
  coins
    .filter((c) => c.market_cap_rank && c.market_cap_rank <= 100 && c.price_change_percentage_24h != null && !/usd|dai/i.test(c.symbol))
    .sort((x, y) => (y.price_change_percentage_24h ?? 0) - (x.price_change_percentage_24h ?? 0));

const LINE_COLORS = ["#3dbf84", "#2a4fd6", "#e8742c"];

// Which Polymarket events to show: the biggest macro (Fed) question and the
// biggest crypto one, each with a pattern to find a matching news story.
const ODDS_SOURCES = [
  // eyebrow = translation key under marketStories.eyebrow
  { tag: "fed-rates", eyebrow: "usFed", match: /\b(fed|fomc|powell)\b|\brate (cut|hike)|\binterest rates?\b/i },
  { tag: "crypto", eyebrow: "cryptoOdds", match: /\b(bitcoin|btc)\b/i },
];

const GAMMA = "https://gamma-api.polymarket.com";
const CLOB = "https://clob.polymarket.com";

async function loadOdds(): Promise<OddsEvent[]> {
  const out: OddsEvent[] = [];
  for (const src of ODDS_SOURCES) {
    try {
      const evs = await (await fetch(`${GAMMA}/events?tag_slug=${src.tag}&active=true&closed=false&order=volume24hr&ascending=false&limit=10`)).json();
      // Skip markets that end within 3 days — too little history to chart.
      const ev = (evs ?? []).find((e: { endDate?: string; markets?: unknown[] }) =>
        e.markets?.length && (!e.endDate || Date.parse(e.endDate) - Date.now() > 3 * 86_400_000));
      if (!ev?.markets?.length) continue;
      type M = { groupItemTitle?: string; outcomePrices?: string; clobTokenIds?: string; closed?: boolean; active?: boolean };
      const open = (ev.markets as M[])
        .filter((m) => m.active && !m.closed && m.outcomePrices && m.clobTokenIds)
        .map((m) => ({ label: m.groupItemTitle || "Yes", prob: parseFloat(JSON.parse(m.outcomePrices!)[0]), token: JSON.parse(m.clobTokenIds!)[0] as string }))
        .sort((a, b) => b.prob - a.prob)
        .slice(0, 3);
      if (!open.length) continue;
      const outcomes = await Promise.all(open.map(async (o, i) => {
        let history: number[] = [];
        try {
          const h = await (await fetch(`${CLOB}/prices-history?market=${o.token}&interval=1m&fidelity=60`)).json();
          history = (h?.history ?? []).map((p: { p: number }) => p.p);
        } catch { /* keep the current price only */ }
        if (history.length < 2) history = [o.prob, o.prob];
        history[history.length - 1] = o.prob;
        return { label: o.label, prob: o.prob, color: LINE_COLORS[i], history };
      }));
      out.push({ eyebrow: src.eyebrow, title: ev.title, url: `https://polymarket.com/event/${ev.slug}`, volume: Number(ev.volume) || 0, outcomes, match: src.match });
    } catch { /* skip this source */ }
  }
  return out;
}

const openLink = (url: string) => {
  if (Capacitor.isNativePlatform()) openInApp(url);
  else window.open(url, "_blank", "noopener,noreferrer");
};
const usd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
// Time on each card before auto-play moves on — long enough to read.
const AUTO_MS = 10000;
const ago = (ts: number, t: (key: string, opts?: Record<string, unknown>) => string) => {
  const m = Math.max(1, Math.round((Date.now() - ts) / 60_000));
  return m < 60 ? t("marketStories.ago.m", { n: m }) : m < 1440 ? t("marketStories.ago.h", { n: Math.round(m / 60) }) : t("marketStories.ago.d", { n: Math.round(m / 1440) });
};const price = (n: number) =>
  `$${n.toLocaleString("en-US", { minimumFractionDigits: n >= 1 ? 2 : 4, maximumFractionDigits: n >= 1 ? 3 : 6 })}`;

// ── Pieces ────────────────────────────────────────────────────────────────────
// Covers for stories with no photo: the headline is matched to a subject
// (first match wins, most specific first) and drawn as that subject's
// icon on its own colours. Unmatched stories fall back to their category.
type CoverTopic = { re: RegExp; colors: [string, string]; icon: React.ReactNode };
const ic = (...d: string[]) => d.map((p, i) => <path key={i} d={p} />);
const ICON = {
  globe: <><circle cx="12" cy="12" r="10" />{ic("M2 12h20", "M12 2a15 15 0 0 1 0 20a15 15 0 0 1 0-20")}</>,
  landmark: ic("M3 22h18", "M6 18v-7", "M10 18v-7", "M14 18v-7", "M18 18v-7", "M12 2l9 5H3z"),
  percent: <>{ic("M19 5L5 19")}<circle cx="6.5" cy="6.5" r="2.5" /><circle cx="17.5" cy="17.5" r="2.5" /></>,
  gold: ic("M3 20h8l-1.6-5H4.6z", "M13 20h8l-1.6-5h-4.8z", "M8 13h8l-1.6-5H9.6z"),
  oil: ic("M12 2.7c3.5 4 6 7.3 6 10.3a6 6 0 0 1-12 0c0-3 2.5-6.3 6-10.3z"),
  shield: ic("M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z", "M12 8v4", "M12 16h.01"),
  bars: ic("M3 3v18h18", "M7 16v-4", "M12 16V8", "M17 16V5"),
  up: ic("M22 7l-8.5 8.5-5-5L2 17", "M16 7h6v6"),
  down: ic("M22 17l-8.5-8.5-5 5L2 7", "M16 17h6v-6"),
  chip: <><rect x="6" y="6" width="12" height="12" rx="2" />{ic("M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4")}</>,
  coin: <><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="5.5" /></>,
};
const RING = <circle cx="12" cy="12" r="9" />;
const glyph = (g: string) => <text x="12" y="17.5" textAnchor="middle" fontSize="16" fontWeight="700" fill="currentColor" stroke="none">{g}</text>;
const COVER_TOPICS: CoverTopic[] = [
  { re: /\b(hack|hacked|exploit|stolen|drain|breach|scam|phishing|attack)/i, colors: ["#f87171", "#450a0a"], icon: ICON.shield },
  { re: /\b(fed|fomc|powell|rate (cut|hike)s?|interest rate|cpi|inflation|pce|jobs report|payrolls|treasury|yields?|ecb|boj)\b/i, colors: ["#34d399", "#064e3b"], icon: ICON.percent },
  { re: /\bgold\b|\bsilver\b/i, colors: ["#fbbf24", "#78350f"], icon: ICON.gold },
  { re: /\b(oil|crude|brent|wti|opec|gas prices?)\b/i, colors: ["#94a3b8", "#0f172a"], icon: ICON.oil },
  { re: /\betfs?\b|\binflows?\b|\boutflows?\b|blackrock|grayscale/i, colors: ["#60a5fa", "#1e3a8a"], icon: ICON.bars },
  { re: /\b(sec|cftc|regulat\w*|lawsuit|court|judge|bill|senate|congress|law|ban|policy|tax)\b/i, colors: ["#a78bfa", "#2e1065"], icon: ICON.landmark },
  { re: /\b(g20|g7|summit|trump|xi|china|russia|ukraine|iran|israel|war|tariffs?|sanctions?|election|nato)\b/i, colors: ["#818cf8", "#1e1b4b"], icon: ICON.globe },
  { re: /\b(ai|nvidia|openai|chips?|semiconductor)\b/i, colors: ["#22d3ee", "#083344"], icon: ICON.chip },
  { re: /\b(bitcoin|btc)\b/i, colors: ["#f7931a", "#431407"], icon: <>{RING}{glyph("₿")}</> },
  { re: /\b(ethereum|ether|eth)\b/i, colors: ["#8c9eff", "#1e1b4b"], icon: <>{RING}{glyph("Ξ")}</> },
  { re: /\b(solana|sol)\b/i, colors: ["#14f195", "#3b0764"], icon: <>{RING}{glyph("S")}</> },
  { re: /\b(xrp|ripple)\b/i, colors: ["#64748b", "#0f172a"], icon: <>{RING}{glyph("X")}</> },
  { re: /\b(surge|soar|rall(y|ies)|jumps?|climbs?|record high|all-time high|gains?|rebound)/i, colors: ["#4ade80", "#052e16"], icon: ICON.up },
  { re: /\b(crash|plunge|tumble|slump|drops?|falls?|sell-?off|liquidat\w*|losses?|sinks?)/i, colors: ["#fb7185", "#4c0519"], icon: ICON.down },
  { re: /\b(stocks?|nasdaq|s&p|dow|equities|wall street)\b/i, colors: ["#38bdf8", "#0c4a6e"], icon: ICON.up },
];
const CATEGORY_COVER: Record<BriefItem["category"], Omit<CoverTopic, "re">> = {
  crypto: { colors: ["#f59e0b", "#431407"], icon: ICON.coin },
  markets: { colors: ["#38bdf8", "#0c4a6e"], icon: ICON.bars },
  geopolitics: { colors: ["#818cf8", "#1e1b4b"], icon: ICON.globe },
};
const hash = (s: string) => { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return Math.abs(h); };
export function GenericCover({ item }: { item: BriefItem }) {
  const topic = COVER_TOPICS.find((x) => x.re.test(item.title)) ?? CATEGORY_COVER[item.category] ?? CATEGORY_COVER.crypto;
  const [a, b] = topic.colors;
  // Small per-story variation so two covers on one topic still differ.
  const angle = 120 + (hash(item.url) % 50);
  const tilt = (hash(item.title) % 24) - 12;
  return (
    <span className="mkst-cover" style={{ background: `radial-gradient(90% 80% at 78% 22%, ${a}d9, transparent 62%), linear-gradient(${angle}deg, ${b}, color-mix(in srgb, ${a} 55%, ${b}))` }}>
      <span className="mkst-cover-glow" style={{ background: a }} />
      <svg className="mkst-cover-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ transform: `rotate(${tilt}deg)` }}>
        {topic.icon}
      </svg>
    </span>
  );
}

// The whole panel is the click target (see `open` in the panel list). A
// story paired with an odds chart opens its own article instead (`own`).
function NewsBlock({ item, own, tickers }: { item: BriefItem; own?: boolean; tickers?: Map<string, Ticker24h> }) {
  // Same chips as the Daily Brief: a live price for coins it mentions,
  // topic tags (CPI, FED, ETF…) for the rest.
  const { t } = useTranslation();
  const chips = extractChips(item.title);
  const [broken, setBroken] = useState(false);
  return (
    <div className="mkst-news" onClick={own ? (e) => { e.stopPropagation(); openLink(item.url); } : undefined}>
      <span className="mkst-news-img">
        {item.thumbnail && !broken
          ? <img src={item.thumbnail} alt="" loading="lazy" onError={() => setBroken(true)} />
          : <GenericCover item={item} />}
      </span>
      <div className="mkst-news-meta">
        <i className={`mkst-cat mkst-cat--${item.category}`} />
        {item.source}<span>·</span>{ago(item.pubDate, t)}
      </div>
      <p className="mkst-news-text">{item.title}</p>
      {chips.length > 0 && (
        <div className="mkst-chips">{chips.map((c) => renderChip(c, item.category, tickers))}</div>
      )}
      <span className="mkst-more">
        {t("marketStories.readMore")}
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
      </span>
    </div>
  );
}

// coinhintz Magazine: the latest article, on a cover in the Magazine's own
// editorial look (masthead, issue number, news-ticker bar).
type MagPost = { slug: string; title: string; description: string; published_at: string; coins?: string[] | null };
const MAG_SITE = "https://www.coinhintz.io";
const openMagPost = (slug: string) => {
  if (Capacitor.isNativePlatform()) openInApp(`${MAG_SITE}/magazine/${slug}`);
  else window.location.href = `/magazine/${slug}`;
};
const isoWeek = (d: Date) => {
  const x = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  x.setUTCDate(x.getUTCDate() + 4 - (x.getUTCDay() || 7));
  return Math.ceil(((x.getTime() - Date.UTC(x.getUTCFullYear(), 0, 1)) / 86400000 + 1) / 7);
};

function MagazineBlock({ post }: { post: MagPost }) {
  const { t } = useTranslation();
  const coin = (post.coins?.[0] ?? "BTC").toUpperCase();
  const when = new Date(post.published_at);
  return (
    <div className="mkst-news mkst-mag">
      <span className="mkst-news-img">
        <span className="mkst-mag-cover" aria-hidden="true">
          <span className="mkst-mag-coin">{coin}</span>
          <span className="mkst-mag-top">
            <b>coinhintz magazine</b>
            <i>{isoWeek(when)}/{when.getFullYear()}</i>
          </span>
          <span className="mkst-mag-mast">Bitcoin Daily</span>
        </span>
      </span>
      <div className="mkst-news-meta">
        <i className="mkst-cat mkst-cat--mag" />
        {t("magazine.title")}<span>·</span>{ago(when.getTime(), t)}
      </div>
      <p className="mkst-news-text">{post.title}</p>
      <span className="mkst-more">
        {t("marketStories.readArticle")}
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
      </span>
    </div>
  );
}

function OddsBlock({ ev }: { ev: OddsEvent }) {
  const { t } = useTranslation();
  // Lines on a 0–100% scale, stretched to the box; end dots placed in % so
  // they stay round.
  const W = 100, H = 100;
  const lines = ev.outcomes.map((o) => {
    const n = o.history.length;
    const pts = o.history.map((p, i) => `${((i / (n - 1)) * W).toFixed(2)},${((1 - p) * H).toFixed(2)}`);
    return { ...o, d: `M${pts.join("L")}` };
  });
  return (
    <div className="mkst-odds">
      <div className="mkst-eyebrow">{t(`marketStories.eyebrow.${ev.eyebrow}`, ev.eyebrow)}<span className="mkst-live"><i />{t("marketStories.live")}</span></div>
      <div className="mkst-title">{ev.title}</div>
      <div className="mkst-legend">
        {ev.outcomes.map((o) => (
          <span key={o.label} className="mkst-legend-item">
            <i style={{ background: o.color }} />
            {o.label === "Yes" ? t("marketStories.yes") : o.label} <b>{Math.round(o.prob * 100)}%</b>
          </span>
        ))}
      </div>
      <div className="mkst-chart">
        <div className="mkst-plot">
          <span className="mkst-grid" style={{ top: "0%" }} />
          <span className="mkst-grid" style={{ top: "50%" }} />
          <span className="mkst-grid" style={{ top: "100%" }} />
          <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
            {lines.map((l) => (
              <path key={l.label} className="mkst-draw" pathLength={1} d={l.d} fill="none" stroke={l.color} strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
            ))}
          </svg>
          {lines.map((l) => (
            <span key={l.label} className="mkst-enddot" style={{ top: `${(1 - l.prob) * 100}%`, color: l.color }} />
          ))}
        </div>
        <div className="mkst-axis"><span>100%</span><span>50%</span><span>0%</span></div>
      </div>
      <div className="mkst-foot">{t("marketStories.volume", { value: usd(ev.volume) })}</div>
    </div>
  );
}

// eyebrow = translation key under marketStories.movers
function CoinBlock({ coin, eyebrow }: { coin: CgCoin; eyebrow: string }) {
  const { t } = useTranslation();
  const pct = coin.price_change_percentage_24h ?? 0;
  const up = pct >= 0;
  const series = coin.sparkline_in_7d?.price ?? [];
  const { d, area, lastY } = useMemo(() => {
    if (series.length < 2) return { d: "", area: "", lastY: null as number | null };
    const lo = Math.min(...series), hi = Math.max(...series), span = hi - lo || 1;
    const y = (p: number) => 8 + (1 - (p - lo) / span) * 84;
    const pts = series.map((p, i) => `${((i / (series.length - 1)) * 100).toFixed(2)},${y(p).toFixed(2)}`);
    const line = `M${pts.join("L")}`;
    return { d: line, area: `${line}L100,100L0,100Z`, lastY: y(series[series.length - 1]) };
  }, [series]);
  const color = up ? "#16a34a" : "#e5484d";
  return (
    <div className={`mkst-coin mkst-coin--${up ? "up" : "down"}`}>
      <div className="mkst-eyebrow">{t(`marketStories.movers.${eyebrow}`, eyebrow)}</div>
      <div className="mkst-coin-head">
        <img src={coin.image} alt="" />
        <span className="mkst-coin-sym">{coin.symbol.toUpperCase()}</span>
        <span className="mkst-coin-name">{coin.name}</span>
        <span className="mkst-coin-rank">#{coin.market_cap_rank}</span>
      </div>
      <div className="mkst-coin-price">
        {price(coin.current_price)}
        <span style={{ color }}>{up ? "+" : ""}{pct.toFixed(2)}% 1D</span>
      </div>
      {/* No price history anywhere (rare): leave the chart out rather than
          showing an empty dotted grid. */}
      {d && <div className="mkst-chart mkst-chart--coin">
        <div className="mkst-plot">
          <span className="mkst-grid" style={{ top: "0%" }} />
          <span className="mkst-grid" style={{ top: "50%" }} />
          <span className="mkst-grid" style={{ top: "100%" }} />
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            <defs>
              <linearGradient id={`mkst-g-${coin.id}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={color} stopOpacity="0.18" />
                <stop offset="100%" stopColor={color} stopOpacity="0" />
              </linearGradient>
            </defs>
            <path className="mkst-area" d={area} fill={`url(#mkst-g-${coin.id})`} />
            <path className="mkst-draw" pathLength={1} d={d} fill="none" stroke={color} strokeWidth="1.8" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
          </svg>
          {lastY != null && <span className="mkst-enddot" style={{ top: `${lastY}%`, color }} />}
        </div>
      </div>}
      <div className="mkst-foot">{t("marketStories.volume24h", { value: usd(coin.total_volume) })}</div>
    </div>
  );
}

// ── Carousel ──────────────────────────────────────────────────────────────────
export function MarketStories({ onSelectCoin, coinTickers }: { onSelectCoin: (symbol: string) => void; coinTickers?: Map<string, Ticker24h> }) {
  const { t } = useTranslation();
  const [news, setNews] = useState<BriefItem[]>([]);
  // The first news fetch has finished (or timed out) — until then the
  // placeholders stay, so cards don't arrive in two waves.
  const [newsDone, setNewsDone] = useState(false);
  const [odds, setOdds] = useState<OddsEvent[]>([]);
  const [coins, setCoins] = useState<CgCoin[]>([]);
  // Latest Magazine article (one card near the front of the carousel).
  const [magPost, setMagPost] = useState<MagPost | null>(null);
  useEffect(() => {
    let alive = true;
    supabase
      .from("magazine_posts")
      .select("slug,title,description,published_at,coins")
      .order("published_at", { ascending: false })
      .limit(1)
      .then(({ data }) => { if (alive && data?.[0]) setMagPost(data[0] as MagPost); });
    return () => { alive = false; };
  }, []);
  const sparkVersion = useSparklines();
  const trackRef = useRef<HTMLDivElement>(null);
  // Phones (≤960px): swipe, one card at a time, odds and story split.
  const [isPhone, setIsPhone] = useState(() => window.matchMedia("(max-width: 960px)").matches);
  // Desktop: the Market Status row's "Hot now" card (GlobalMarkets renders
  // the empty #gmh-hot-slot; it can mount after us or come and go on
  // resize, so look for it periodically).
  const [hotSlot, setHotSlot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const find = () => { const el = document.getElementById("gmh-hot-slot"); setHotSlot((s) => (s === el ? s : el)); };
    find();
    const id = window.setInterval(find, 1000);
    return () => window.clearInterval(id);
  }, []);
  // Phones pick their few mover cards at random — once per visit, so the
  // carousel doesn't reshuffle every time prices refresh.
  const phoneSeed = useRef(Math.floor(Math.random() * 2 ** 31) + 1).current;
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 960px)");
    const on = () => setIsPhone(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);

  useEffect(() => {
    let alive = true;
    // Every Daily Brief story (newest first), refreshed like the brief.
    const loadNews = () => fetchBrief()
      .then((b) => { if (alive && b.length) setNews(b); })
      .catch(() => {})
      .finally(() => { if (alive) setNewsDone(true); });
    // Never hold the placeholders forever if the news is slow.
    const giveUp = window.setTimeout(() => { if (alive) setNewsDone(true); }, 8000);
    // No Polymarket odds in the iOS app: they link to real-money betting
    // markets, which App Review treats as gambling (guideline 5.3).
    const loadOddsNow = () => {
      if (Capacitor.isNativePlatform()) return;
      loadOdds().then((o) => { if (alive && o.length) setOdds(o); }).catch(() => {});
    };
    const loadCoins = () => getMarkets().then((c) => {
      if (!alive || !Array.isArray(c)) return;
      setCoins(c);
      // 7-day sparklines for the movers these panels can show.
      const s = sortedMovers(c);
      requestSparklines([...s.slice(0, 21), ...s.slice(-21)]);
    }).catch(() => {});
    loadNews(); loadOddsNow(); loadCoins();
    const a = window.setInterval(loadNews, 10 * 60_000);
    const b = window.setInterval(loadOddsNow, 5 * 60_000);
    const c = window.setInterval(loadCoins, 2 * 60_000);
    return () => { alive = false; window.clearInterval(a); window.clearInterval(b); window.clearInterval(c); window.clearTimeout(giveUp); };
  }, []);

  // Hot now and the carousel read different sources, so a headline never
  // shows up in both: Hot now gets the fast wire-style feeds, the carousel
  // the photo-led ones. If the Hot now sources come back empty, it falls
  // back to the whole feed rather than showing nothing.
  const { hotNews, storyNews } = useMemo(() => {
    const hot = news.filter((n) => HOT_SOURCES.has(n.source));
    const story = news.filter((n) => !HOT_SOURCES.has(n.source));
    return { hotNews: hot.length ? hot : news, storyNews: story.length ? story : news };
  }, [news]);

  // Build the panel order: news · odds+story · gainer · news · odds+story · loser · rest of the news.
  const panels = useMemo(() => {
    const news = storyNews;
    const used = new Set<string>();
    // Stories with no photo of their own show the generic category cover.
    const generic = (n: BriefItem) => !n.thumbnail;
    const take = (re?: RegExp) => {
      // A matching story only — an odds panel with no related news stands alone.
      // The opening stories prefer ones with real photos.
      const hit = news.find((n) => !used.has(n.url) && (!re || re.test(n.title)) && (re || !generic(n)))
        ?? news.find((n) => !used.has(n.url) && (!re || re.test(n.title)));
      if (hit) used.add(hit.url);
      return hit;
    };
    const sorted = withSparklines(sortedMovers(coins));
    const gainer = sorted[0], loser = sorted[sorted.length - 1];
    // More movers to sprinkle between the remaining stories:
    // 2nd gainer, 2nd loser, 3rd gainer, 3rd loser…
    const extraMovers: { coin: CgCoin; label: string }[] = [];
    for (let i = 1; i < 21; i++) {
      const g = sorted[i], l = sorted[sorted.length - 1 - i];
      if (g && (g.price_change_percentage_24h ?? 0) > 0) extraMovers.push({ coin: g, label: "gainer" });
      if (l && l !== g && (l.price_change_percentage_24h ?? 0) < 0) extraMovers.push({ coin: l, label: "loser" });
    }
    // `open` = what clicking anywhere on the panel does.
    const list: { key: string; el: React.ReactNode; size?: "wide" | "odds"; open: () => void }[] = [];
    const pushNews = (n: BriefItem) => list.push({ key: `n:${n.url}`, el: <NewsBlock item={n} tickers={coinTickers} />, open: () => openLink(n.url) });
    // Odds stories pick their matching news first so the generic ones don't take it.
    const oddsStories = odds.map((ev) => ({ ev, story: take(ev.match) }));
    const lead = take();
    if (lead) pushNews(lead);
    // Magazine: the latest article, second card on every screen size.
    if (magPost) list.push({ key: `m:${magPost.slug}`, el: <MagazineBlock post={magPost} />, open: () => openMagPost(magPost.slug) });
    const pushOdds = (i: number) => {
      const o = oddsStories[i];
      if (!o) return;
      // Every card is the same width (so the centred card leaves equal
      // peeks on both sides): the odds card, then its matching story as
      // the next card.
      list.push({
        key: `o:${o.ev.url}`,
        el: <OddsBlock ev={o.ev} />,
        open: () => openLink(o.ev.url),
      });
      if (o.story) pushNews(o.story);
    };
    // Phones: mostly news. Gainer/loser cards only rarely — 1 or 2 per
    // visit, picked at random from the bigger movers and dropped in at
    // random spots (never first, never next to each other).
    if (isPhone) {
      let s = phoneSeed;
      const rnd = () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; };
      oddsStories.forEach((_, i) => pushOdds(i));
      for (const n of news) if (!used.has(n.url)) { used.add(n.url); pushNews(n); }
      const pool: { coin: CgCoin; label: string }[] = [];
      if (gainer && (gainer.price_change_percentage_24h ?? 0) > 0) pool.push({ coin: gainer, label: "topGainer" });
      if (loser && loser !== gainer && (loser.price_change_percentage_24h ?? 0) < 0) pool.push({ coin: loser, label: "topLoser" });
      pool.push(...extraMovers.slice(0, 10));
      const want = Math.min(pool.length, rnd() < 0.5 ? 1 : 2);
      const picks: { coin: CgCoin; label: string }[] = [];
      while (picks.length < want) picks.push(pool.splice(Math.floor(rnd() * pool.length), 1)[0]);
      // Spread the picks: each one lands somewhere inside its own slice
      // of the carousel (after the opening cards).
      const start = Math.min(2, list.length);
      const span = list.length - start;
      const spots = picks.map((_, i) => start + Math.floor(((i + rnd()) / picks.length) * span));
      for (let i = picks.length - 1; i >= 0; i--) {
        const { coin: c, label } = picks[i];
        list.splice(spots[i], 0, { key: `c:${c.id}`, el: <CoinBlock coin={c} eyebrow={label} />, open: () => onSelectCoin(c.symbol.toUpperCase()) });
      }
      return list;
    }
    // Desktop: news and odds only — no gainer/loser cards.
    pushOdds(0);
    const second = take();
    if (second) pushNews(second);
    pushOdds(1);
    // Then every remaining story. Generic-cover stories are spread evenly
    // between the ones with photos; any extra covers go at the end.
    const rest = news.filter((x) => !used.has(x.url));
    const photos = rest.filter((x) => !generic(x));
    const covers = rest.filter(generic);
    let ci = 0;
    photos.forEach((p, i) => {
      pushNews(p);
      if (ci < covers.length && i + 1 >= Math.round(((ci + 1) * photos.length) / (covers.length + 1))) pushNews(covers[ci++]);
    });
    for (const n of covers.slice(ci)) pushNews(n);
    return list;
  }, [storyNews, odds, coins, onSelectCoin, isPhone, coinTickers, sparkVersion, phoneSeed, magPost]);

  // Endless loop: the panels are rendered three times and the track sits on
  // the middle copy; once scrolling settles in an outer copy it jumps back
  // by exactly one copy's width (identical content, so it's invisible).
  // One copy's exact width = distance between the first card of copy 1
  // and the first card of copy 2 (gaps included, padding excluded).
  const setWidth = () => {
    const el = trackRef.current;
    const a = el?.children[0] as HTMLElement | undefined;
    const b = el?.children[panels.length] as HTMLElement | undefined;
    return a && b ? b.offsetLeft - a.offsetLeft : 0;
  };
  // How far the "current" card sits from the track's left edge: it's
  // centred (desktop and phones), so the neighbours peek in equally.
  const edgeOffset = () => {
    const el = trackRef.current;
    if (!el) return 0;
    // Desktop with "Hot now" pinned on the left: cards line up starting
    // right at its edge (no half card peeking beside it).
    if (!isPhone) {
      const hot = el.parentElement?.querySelector<HTMLElement>(".hot");
      if (hot) return hot.offsetWidth;
    }
    const cw = (el.children[0] as HTMLElement | undefined)?.offsetWidth ?? 0;
    return Math.max(0, (el.clientWidth - cw) / 2);
  };
  useLayoutEffect(() => {
    const el = trackRef.current;
    // Desktop: the last item of the previous copy peeks in (faded); phones:
    // the first card centred with both neighbours peeking.
    if (el && panels.length) el.scrollLeft = setWidth() - edgeOffset();
  }, [panels.length, isPhone]);
  const settleTimer = useRef<number>();
  const onScroll = () => {
    if (auto) updateDot();
    window.clearTimeout(settleTimer.current);
    settleTimer.current = window.setTimeout(() => {
      const el = trackRef.current;
      const w = setWidth();
      if (!el || !w) return;
      if (el.scrollLeft < w * 0.5) el.scrollLeft += w;
      else if (el.scrollLeft > w * 1.5) el.scrollLeft -= w;
    }, 140);
  };
  // Phones: one card (+ gap) per step; desktop: ¾ of the visible width.
  const pageW = () => {
    const el = trackRef.current;
    if (!el) return 0;
    if (isPhone) return ((el.children[0] as HTMLElement | undefined)?.offsetWidth ?? 0) + 10;
    return el.clientWidth * 0.75;
  };
  const scroll = (dir: 1 | -1) => {
    const el = trackRef.current;
    if (el) el.scrollBy({ left: dir * pageW(), behavior: "smooth" });
  };

  // Auto-play toggle (remembered on this device). On by default; only an
  // explicit switch-off ("0") is remembered as off. On: advances one step
  // every AUTO_MS, paused while hovered, with position dots underneath.
  const [autoPick, setAuto] = useState(() => { try { return localStorage.getItem("mkst-auto") !== "0"; } catch { return true; } });
  // Phones: always auto-playing (no switch). Desktop: the viewer's choice.
  const auto = isPhone || autoPick;
  const [hovered, setHovered] = useState(false);
  const [dot, setDot] = useState({ i: 0, n: 0 });
  const toggleAuto = () => setAuto((v) => {
    try { localStorage.setItem("mkst-auto", v ? "0" : "1"); } catch { /* ignore */ }
    return !v;
  });
  // Which "page" of one copy is showing (copies repeat, so modulo a copy).
  const updateDot = () => {
    const el = trackRef.current;
    const w = setWidth(), pw = pageW();
    const first = (el?.children[0] as HTMLElement | undefined)?.offsetLeft ?? 0;
    if (!el || !w || !pw) return;
    const n = Math.max(1, Math.ceil(w / pw));
    // + the desktop peek (the previous card shows 140px on the left).
    const pos = (((el.scrollLeft + edgeOffset() - first - w) % w) + w) % w;
    const i = Math.round(pos / pw) % n;
    setDot((d) => (d.i === i && d.n === n ? d : { i, n }));
  };
  const goDot = (i: number) => {
    const el = trackRef.current;
    const first = (el?.children[0] as HTMLElement | undefined)?.offsetLeft ?? 0;
    if (el) el.scrollTo({ left: first + setWidth() + i * pageW() - edgeOffset(), behavior: "smooth" });
  };
  useEffect(() => {
    // Hover-pause is desktop only (a tap on a phone counts as "hover" and
    // would never clear).
    if (!auto || (hovered && !isPhone)) return;
    const id = window.setInterval(() => { if (!document.hidden) scroll(1); }, AUTO_MS);
    return () => window.clearInterval(id);
  }, [auto, hovered, isPhone]);
  useEffect(() => { if (auto) requestAnimationFrame(updateDot); }, [auto, panels.length, isPhone]);

  if (!panels.length || !newsDone) {
    return (
      <section className="mkst mkst--loading" aria-busy="true">
        <div className="mkst-track">
          {[0, 1, 2].map((i) => <div key={i} className="mkst-panel"><div className="mkst-skel" /></div>)}
        </div>
      </section>
    );
  }

  return (
    <div className="mkst-wrap">
    <section
      className="mkst"
      aria-label={t("marketStories.ariaStories")}
      // Hover-pause is desktop only; on phones a tap fires these too and
      // would re-render the whole carousel for nothing.
      onMouseEnter={isPhone ? undefined : () => setHovered(true)}
      onMouseLeave={isPhone ? undefined : () => setHovered(false)}
    >
      <div className="mkst-track" ref={trackRef} onScroll={onScroll}>
        {[0, 1, 2].flatMap((copy) => panels.map((p, i) => (
          <div
            key={`${copy}:${p.key}`}
            className={`mkst-panel${p.size ? ` mkst-panel--${p.size}` : ""}`}
            style={{ animationDelay: `${Math.min(i, 6) * 70}ms` }}
            aria-hidden={copy !== 1 || undefined}
            role="link"
            tabIndex={copy === 1 ? 0 : -1}
            onClick={p.open}
            onKeyDown={(e) => { if (e.key === "Enter") p.open(); }}
          >
            {p.el}
          </div>
        )))}
      </div>
      <button type="button" className="mkst-arrow mkst-arrow--prev" onClick={() => scroll(-1)} aria-label={t("marketStories.previous")}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>
      </button>
      <button type="button" className="mkst-arrow mkst-arrow--next" onClick={() => scroll(1)} aria-label={t("marketStories.next")}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6" /></svg>
      </button>
    </section>
    {/* Desktop and phones: "Hot now" lives in the Market Status row
        (GlobalMarkets leaves a #gmh-hot-slot card where Community used to
        be); the carousel above runs full width. */}
    {hotSlot && createPortal(<HotNow card news={hotNews} coins={coins} onSelectCoin={onSelectCoin} openLink={openLink} />, hotSlot)}
    {/* Under the carousel: position dots (auto-play on) · Auto-play switch. */}
    <div className={`mkst-ctrl${isPhone ? " mkst-ctrl--phone" : ""}`}>
      {auto && dot.n > 1 ? (
        <div className="mkst-dots" role="tablist" aria-label={t("marketStories.carouselPosition")}>
          {/* At most 7 dots: a window that follows the current position
              (it loops, so it wraps); the outer ones shrink. */}
          {Array.from({ length: Math.min(7, dot.n) }, (_, k) => {
            const span = Math.min(7, dot.n);
            const off = k - Math.floor(span / 2);
            const i = (((dot.i + off) % dot.n) + dot.n) % dot.n;
            const edge = span >= 7 ? Math.abs(off) : 0;
            return (
              <button
                key={`${k}:${i}`}
                type="button"
                role="tab"
                aria-selected={i === dot.i}
                aria-label={t("marketStories.goTo", { n: i + 1, total: dot.n })}
                className={`mkst-dot${i === dot.i ? " mkst-dot--on" : ""}${i === dot.i && (!hovered || isPhone) ? " mkst-dot--run" : ""}${edge === 3 ? " mkst-dot--xs" : edge === 2 ? " mkst-dot--sm" : ""}`}
                style={{ ["--mkst-auto" as string]: `${AUTO_MS}ms` }}
                onClick={() => goDot(i)}
              />
            );
          })}
        </div>
      ) : <span />}
      {/* Desktop only — phones always auto-play. */}
      {!isPhone && (
        <button type="button" className={`mkst-auto${auto ? " mkst-auto--on" : ""}`} role="switch" aria-checked={auto} onClick={toggleAuto}>
          {t("marketStories.autoPlay")}
          <span className="mkst-auto-sw" aria-hidden="true"><i /></span>
        </button>
      )}
    </div>
    </div>
  );
}
