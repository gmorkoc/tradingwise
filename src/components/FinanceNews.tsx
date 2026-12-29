// News page (/news): Yahoo Finance headlines in a newspaper layout — market
// strip, lead story, three section columns, a Crypto column and a sidebar
// (coin lookup, trending, paper portfolio, recently viewed, top gainers).
// Headlines come from our /finance-news route (lib/financeNews.ts); prices from
// the app's own market data.
import { Fragment, memo, useEffect, useMemo, useRef, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { openInApp } from "../utils/externalLinks";
import { useTranslation } from "react-i18next";
import { getMarkets, getTrending, getGlobal, requestSparklines, useSparklines, withSparklines, type MarketCoin, type TrendingCoin, type GlobalStats } from "../services/marketData";
import { fetchPortfolio, type PaperPortfolio } from "../services/paperTrading";
import { useAuth } from "../contexts/AuthContext";
import { fetchProxiedJson } from "../services/externalFetch";
import "../styles/FinanceNews.css";

interface Story { title: string; url: string; source: string; summary: string; time: number; image: string | null }

const BASE = Capacitor.isNativePlatform() ? "https://www.coinhintz.io" : "";
// Sections served by /finance-news (lib/financeNews.ts): Yahoo Finance,
// CNBC, MarketWatch, WSJ, BBC Business and Investing.com, merged.
const FEEDS = { top: 1, economy: 1, tech: 1, crypto: 1 } as const;
type FeedId = keyof typeof FEEDS;

async function loadFeed(id: FeedId): Promise<Story[]> {
  const r = await fetch(`${BASE}/finance-news?section=${id}`);
  if (!r.ok) throw new Error(String(r.status));
  return ((await r.json()).items ?? []) as Story[];
}

const openUrl = (url: string) => {
  if (Capacitor.isNativePlatform()) openInApp(url);
  else window.open(url, "_blank", "noopener,noreferrer");
};
const fmtPrice = (n: number) => `$${n.toLocaleString("en-US", { maximumFractionDigits: n >= 100 ? 2 : n >= 1 ? 3 : 6 })}`;
const fmtBig = (n: number) => n >= 1e12 ? `$${(n / 1e12).toFixed(2)}T` : n >= 1e9 ? `$${(n / 1e9).toFixed(1)}B` : `$${(n / 1e6).toFixed(0)}M`;

// Tickers mentioned in a story → chips. Coins get a live 24h % chip.
const COIN_WORDS: [RegExp, string][] = [[/\bbitcoin\b|\bbtc\b/i, "BTC"], [/\bether(eum)?\b|\beth\b/i, "ETH"], [/\bsolana\b/i, "SOL"], [/\bxrp\b|\bripple\b/i, "XRP"], [/\bdogecoin\b/i, "DOGE"]];
function tickersOf(s: Story): { sym: string; coin: boolean }[] {
  const out: { sym: string; coin: boolean }[] = [];
  const text = `${s.title} ${s.summary}`;
  for (const [re, sym] of COIN_WORDS) if (re.test(text)) out.push({ sym, coin: true });
  for (const m of text.matchAll(/\((?:NASDAQ|NYSE|NYSEARCA|AMEX|NasdaqGS|NasdaqGM):\s?([A-Z][A-Z.]{0,5})\)/g)) {
    if (!out.some((o) => o.sym === m[1])) out.push({ sym: m[1], coin: false });
  }
  return out.slice(0, 2);
}

// US markets on the ticker tape (Yahoo Finance via the /yf-api proxy):
// today's 5-minute line against the previous close.
const INDICES: { sym: string; key: string; dp: number }[] = [
  { sym: "^GSPC", key: "spx", dp: 2 }, { sym: "^DJI", key: "dji", dp: 2 }, { sym: "^IXIC", key: "ixic", dp: 2 },
  { sym: "^RUT", key: "rut", dp: 2 }, { sym: "^TNX", key: "tnx", dp: 2 }, { sym: "^VIX", key: "vix", dp: 2 },
  { sym: "BTC-USD", key: "btc", dp: 2 }, { sym: "GC=F", key: "gold", dp: 2 }, { sym: "CL=F", key: "oil", dp: 2 },
  { sym: "NVDA", key: "nvda", dp: 2 }, { sym: "ANT", key: "ant", dp: 2 },
];
interface IndexQuote { key: string; dp: number; price: number; prev: number; pts: number[] }
type YfChart = { chart: { result?: { meta: { regularMarketPrice: number; chartPreviousClose?: number; previousClose?: number }; indicators: { quote: { close: (number | null)[] }[] } }[] } };
async function loadIndices(): Promise<IndexQuote[]> {
  const got = await Promise.all(INDICES.map(async (ix) => {
    try {
      const j = await fetchProxiedJson<YfChart>(`/yf-api/v8/finance/chart/${encodeURIComponent(ix.sym)}?range=1d&interval=5m`, 15_000);
      const r = j.chart.result?.[0];
      const prev = r?.meta.chartPreviousClose ?? r?.meta.previousClose;
      if (!r || !prev || !r.meta.regularMarketPrice) return null;
      const pts = (r.indicators.quote[0]?.close ?? []).filter((v): v is number => v != null);
      return { key: ix.key, dp: ix.dp, price: r.meta.regularMarketPrice, prev, pts };
    } catch { return null; }
  }));
  return got.filter((q): q is IndexQuote => q != null);
}
const fmtNum = (n: number, dp: number) => n.toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp });

// Sparkline: a dotted line at the opening price (or `base`, e.g. the previous
// close), the line + filled area green above it and red below it.
let sparkSeq = 0;
function Spark({ data, base: baseIn }: { data?: number[]; up?: boolean; base?: number }) {
  const [id] = useState(() => `fns${++sparkSeq}`);
  if (!data || data.length < 2) return <span className="fn-spark" />;
  // Last 24 hours of the hourly 7-day series, so the line matches the 24h
  // change shown next to it. A series with its own base is already one day.
  const day = baseIn == null && data.length >= 48 ? data.slice(-25) : data;
  const pts = day;
  const base = baseIn ?? pts[0];
  const min = Math.min(...pts, base), max = Math.max(...pts, base), r = max - min || 1;
  const W = 60, H = 22;
  const x = (i: number) => (i / (pts.length - 1)) * W;
  const y = (v: number) => 1 + (H - 2) - ((v - min) / r) * (H - 2);
  const line = pts.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const by = y(base).toFixed(1);
  const area = `0,${by} ${line} ${W},${by}`;
  return (
    <svg className="fn-spark" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <clipPath id={`${id}a`}><rect x="0" y="0" width={W} height={by} /></clipPath>
        <clipPath id={`${id}b`}><rect x="0" y={by} width={W} height={H} /></clipPath>
      </defs>
      <g clipPath={`url(#${id}a)`}><polygon points={area} fill="var(--fn-up)" opacity=".22" /><polyline points={line} fill="none" stroke="var(--fn-up)" strokeWidth="1.2" /></g>
      <g clipPath={`url(#${id}b)`}><polygon points={area} fill="var(--fn-down)" opacity=".22" /><polyline points={line} fill="none" stroke="var(--fn-down)" strokeWidth="1.2" /></g>
      <line x1="0" x2={W} y1={by} y2={by} stroke="var(--fn-muted)" strokeWidth=".6" strokeDasharray="1.5 1.5" opacity=".7" />
    </svg>
  );
}
const chgAbs = (c: MarketCoin) => {
  const pct = c.price_change_percentage_24h ?? 0;
  const abs = c.current_price - c.current_price / (1 + pct / 100);
  const a = Math.abs(abs), s = abs >= 0 ? "+" : "-";
  // 2 decimals from $1 up; below that 3 significant digits (e.g. +0.0352).
  const v = a >= 1 ? a.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : Number(a.toPrecision(3)).toString();
  return `${s}${v}`;
};

// Real photos only: a story without one (or whose photo fails) shows no
// image box at all. Defined outside FinanceNews (and memoised) so a re-render
// — e.g. each ticker sparkline arriving — keeps the same <img> element:
// an inner component remounted it every time, which flickered on Safari.
const Img = memo(function Img({ s, cls }: { s: Story; cls: string }) {
  return s.image
    ? <img className={cls} src={s.image} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={(e) => { e.currentTarget.style.display = "none"; }} />
    : null;
});

export function FinanceNews({ onSelectCoin, onOpenAuth, onOpenUpgrade, onOpenWatchlist, recentCoins = [] }: {
  onSelectCoin: (sym: string) => void;
  onOpenAuth: () => void;
  onOpenUpgrade?: () => void;
  onOpenWatchlist?: () => void;
  recentCoins?: string[];
}) {
  const { t } = useTranslation();
  const { user, tier } = useAuth();
  // Desktop sub-nav: jump to a section of this page.
  const jumpTo = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  const [feeds, setFeeds] = useState<Partial<Record<FeedId, Story[]>>>({});
  const [failed, setFailed] = useState(false);
  const [coins, setCoins] = useState<MarketCoin[]>([]);
  const [trend, setTrend] = useState<TrendingCoin[]>([]);
  const [glob, setGlob] = useState<GlobalStats | null>(null);
  const [pf, setPf] = useState<PaperPortfolio | null>(null);
  const [q, setQ] = useState("");
  const [tick, setTick] = useState(0);
  const [indices, setIndices] = useState<IndexQuote[]>([]);
  // Ticker group: US markets (default) or crypto, remembered on this device.
  const [group, setGroup] = useState<"us" | "crypto">(() => { try { return localStorage.getItem("fn-tape-group") === "crypto" ? "crypto" : "us"; } catch { return "us"; } });
  const [grpOpen, setGrpOpen] = useState(false);
  const grpRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!grpOpen) return;
    const off = (e: PointerEvent) => { if (!grpRef.current?.contains(e.target as Node)) setGrpOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setGrpOpen(false); };
    document.addEventListener("pointerdown", off);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", off); document.removeEventListener("keydown", esc); };
  }, [grpOpen]);
  // US markets: every minute (Yahoo quotes; the proxy caches 60s).
  useEffect(() => {
    let alive = true;
    const load = () => { if (!document.hidden) loadIndices().then((r) => { if (alive && r.length) setIndices(r); }).catch(() => {}); };
    load();
    const id = window.setInterval(load, 60_000);
    return () => { alive = false; window.clearInterval(id); };
  }, []);

  useEffect(() => {
    let alive = true;
    const load = () => {
      (Object.keys(FEEDS) as FeedId[]).forEach((id) => loadFeed(id)
        .then((items) => { if (alive) { setFeeds((f) => ({ ...f, [id]: items })); setFailed(false); } })
        .catch(() => { if (alive && id === "top") setFailed(true); }));
    };
    load();
    getMarkets().then((c) => alive && setCoins(c)).catch(() => {});
    getTrending().then((c) => alive && setTrend(c)).catch(() => {});
    getGlobal().then((g) => alive && setGlob(g)).catch(() => {});
    const id = window.setInterval(load, 5 * 60_000);
    return () => { alive = false; window.clearInterval(id); };
  }, [tick]);
  useEffect(() => { if (user) fetchPortfolio(user.id).then(setPf).catch(() => {}); }, [user]);

  // 7-day sparklines for every coin shown (strip + sidebar), loaded on demand.
  // Ticker tape motion: moved only by the viewer (arrows ease, still with
  // reduced motion); the arrows nudge it by most of its visible width. The
  // track holds two copies, so the offset wraps at half its width seamlessly.
  const tapeRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const tape = useRef({ x: 0, nudge: 0, paused: false, wait: 0 });
  useEffect(() => {
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let raf = 0, last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(64, now - last); last = now;
      const s = tape.current, track = trackRef.current;
      if (track) {
        const half = track.scrollWidth / 2;
        // No auto-advance: the tape moves only when the viewer uses the
        // arrows, swipes/drags it or scrolls sideways (the nudge easing
        // below does the arrow slide; reduced motion jumps).
        void dt;
        if (s.nudge) { const step = still || Math.abs(s.nudge) < 1 ? s.nudge : s.nudge * 0.14; s.x += step; s.nudge -= step; }
        if (half > 0) s.x = ((s.x % half) + half) % half;
        track.style.transform = `translate3d(${-s.x}px,0,0)`;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);
  const pickGroup = (g: "us" | "crypto") => {
    setGroup(g); setGrpOpen(false);
    tape.current.x = 0; tape.current.nudge = 0;
    try { localStorage.setItem("fn-tape-group", g); } catch { /* ignore */ }
  };
  const nudgeTape = (d: 1 | -1) => { tape.current.wait = 0; tape.current.nudge += d * (tapeRef.current?.clientWidth ?? 600) * 0.8; };
  // Manual moves: sideways wheel/trackpad and a finger or mouse drag shift
  // the tape directly. A drag longer than a few px swallows the click, so
  // letting go doesn't open the coin under the pointer.
  const drag = useRef<{ x: number; moved: number } | null>(null);
  useEffect(() => {
    const el = tapeRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
      e.preventDefault();
      tape.current.nudge = 0;
      tape.current.x += e.deltaX;
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);
  const onTapeDown = (e: React.PointerEvent) => { drag.current = { x: e.clientX, moved: 0 }; tape.current.nudge = 0; };
  const onTapeMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    d.x = e.clientX; d.moved += Math.abs(dx);
    tape.current.x -= dx;
    if (d.moved > 6 && !e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onTapeUp = () => { const d = drag.current; drag.current = null; if (d && d.moved > 6) tape.current.wait = -1; };
  const onTapeClickCapture = (e: React.MouseEvent) => { if (tape.current.wait === -1) { tape.current.wait = 0; e.stopPropagation(); e.preventDefault(); } };
  const sparkV = useSparklines();
  const coinsS = useMemo(() => withSparklines(coins), [coins, sparkV]);
  const bySym = useMemo(() => new Map(coinsS.map((c) => [c.symbol.toUpperCase(), c])), [coinsS]);
  useEffect(() => {
    if (!coins.length) return;
    const want = new Set([...trend.map((x) => x.symbol.toUpperCase()), ...recentCoins]);
    // The ticker tape: the top 10 coins by market cap.
    coins.filter((c) => c.market_cap_rank && c.market_cap_rank <= 10).forEach((c) => want.add(c.symbol.toUpperCase()));
    const top = [...coins].filter((c) => c.market_cap_rank && c.market_cap_rank <= 100).sort((a, b) => (b.price_change_percentage_24h ?? 0) - (a.price_change_percentage_24h ?? 0)).slice(0, 5);
    top.forEach((c) => want.add(c.symbol.toUpperCase()));
    requestSparklines(coins.filter((c) => want.has(c.symbol.toUpperCase())));
  }, [coins, trend, recentCoins]);
  // Hot now rotation: one step every 4s (not while hovered, hidden or with
  // reduced motion).
  const [hotStep, setHotStep] = useState(0);
  const [hotPaused, setHotPaused] = useState(false);
  useEffect(() => {
    if (hotPaused || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const id = window.setInterval(() => { if (!document.hidden) setHotStep((n) => n + 1); }, 6000);
    return () => window.clearInterval(id);
  }, [hotPaused]);
  const ago = (ms: number) => {
    const m = Math.max(1, Math.round((Date.now() - ms) / 60000));
    return m < 60 ? t("financeNews.ago.m", { n: m }) : m < 1440 ? t("financeNews.ago.h", { n: Math.round(m / 60) }) : t("financeNews.ago.d", { n: Math.round(m / 1440) });
  };

  const top = feeds.top ?? [];
  const lead = top.find((s) => s.image) ?? top[0];
  const rest = top.filter((s) => s !== lead);
  const HOT_SHOW = 4;
  // Rotating hero: a queue of the newest photo stories, starting with the
  // lead. Every few seconds the next one takes over the hero (photo +
  // headline) and Hot now lists the 4 coming up after it, wrapping round.
  const heroQ = lead?.image ? [lead, ...rest.filter((s) => s.image)].slice(0, 12) : [];
  // Text-only fallback (no lead photo): Hot now slides down the newest stories.
  const hotPool = heroQ.length ? heroQ : rest.slice(0, 16);
  const hotSpan = Math.max(1, hotPool.length - HOT_SHOW + 1);
  const hotAt = heroQ.length ? hotStep % heroQ.length : hotStep % hotSpan;
  const hero = heroQ.length ? heroQ[hotAt] : lead;
  const hotVisible = heroQ.length
    ? Array.from({ length: Math.min(HOT_SHOW, heroQ.length - 1) }, (_, k) => heroQ[(hotAt + 1 + k) % heroQ.length])
    : hotPool.slice(hotAt, hotAt + HOT_SHOW);
  const used = new Set<string>([lead?.url ?? "", ...hotPool.map((s) => s.url)]);
  // Each section: up to 4 photo cards (newest stories with a real photo)
  // plus a list of the next ones, skipping stories already shown above.
  const SEC_CARDS = 4;
  const SEC_LIST = 8;
  const take = (list: Story[]) => {
    const pool = list.filter((s) => !used.has(s.url));
    const cards = pool.filter((s) => s.image).slice(0, SEC_CARDS);
    const items = pool.filter((s) => !cards.includes(s)).slice(0, SEC_LIST);
    [...cards, ...items].forEach((s) => used.add(s.url));
    return { cards, items };
  };
  const topSec = take(rest);
  const cryptoSec = take(feeds.crypto ?? []);
  const econSec = take(feeds.economy ?? []);
  const techSec = take(feeds.tech ?? []);

  const Chips = ({ s }: { s: Story }) => (
    <>{tickersOf(s).map(({ sym, coin }) => {
      const c = coin ? bySym.get(sym) : undefined;
      const ch = c?.price_change_percentage_24h;
      return (
        <button key={sym} type="button" className={`fn-chip${ch == null ? "" : ch >= 0 ? " up" : " down"}`}
          onClick={(e) => { e.stopPropagation(); if (coin) onSelectCoin(sym); }} disabled={!coin}>
          {sym}{ch != null && <span>{ch >= 0 ? "+" : ""}{ch.toFixed(2)}%</span>}
        </button>
      );
    })}</>
  );
  const Meta = ({ s }: { s: Story }) => <span className="fn-meta"><span>{s.source}</span><span>·</span><span>{ago(s.time)}</span><Chips s={s} /></span>;
  const Item = ({ s }: { s: Story }) => (
    <a className="fn-item" href={s.url} onClick={(e) => { e.preventDefault(); openUrl(s.url); }}>
      <b>{s.title}</b><Meta s={s} />
    </a>
  );
  const Skel = ({ n }: { n: number }) => <>{Array.from({ length: n }).map((_, i) => <div key={i} className="fn-skel" />)}</>;
  // A full-width section: a row of photo cards, then a two-column list.
  const Section = ({ id, title, sec }: { id: string; title: string; sec: { cards: Story[]; items: Story[] } }) => (
    <section className="fn-sec" id={id}>
      <h2 className="fn-h">{title} <span aria-hidden="true">›</span></h2>
      {sec.cards.length + sec.items.length === 0 ? (
        // Loading: placeholders shaped like the real cards and list rows.
        <>
          <div className="fn-sec-cards">{Array.from({ length: SEC_CARDS }).map((_, i) => <div key={i} className="fn-skel fn-skel--card" />)}</div>
          <div className="fn-sec-list fn-sec-list--skel"><Skel n={4} /></div>
        </>
      ) : (
        <>
          {sec.cards.length > 0 && (
            <div className="fn-sec-cards">
              {sec.cards.map((s) => (
                <a key={s.url} className="fn-card" href={s.url} onClick={(e) => { e.preventDefault(); openUrl(s.url); }}>
                  <Img s={s} cls="fn-colimg" />
                  <b>{s.title}</b><Meta s={s} />
                </a>
              ))}
            </div>
          )}
          {sec.items.length > 0 && <div className="fn-sec-list">{sec.items.map((s) => <Item key={s.url} s={s} />)}</div>}
        </>
      )}
    </section>
  );

  // Ticker tape: US markets, then the top 10 coins by market cap, in rank order.
  const strip = coinsS.filter((c) => c.market_cap_rank && c.market_cap_rank <= 10).sort((a, b) => (a.market_cap_rank ?? 0) - (b.market_cap_rank ?? 0));
  const matches = q.trim() ? coinsS.filter((c) => c.symbol.toLowerCase().startsWith(q.toLowerCase()) || c.name.toLowerCase().includes(q.toLowerCase())).slice(0, 6) : [];
  const gainers = [...coinsS].filter((c) => c.market_cap_rank && c.market_cap_rank <= 100 && !/usd|dai/i.test(c.symbol))
    .sort((a, b) => (b.price_change_percentage_24h ?? 0) - (a.price_change_percentage_24h ?? 0)).slice(0, 5);
  const Row = ({ c }: { c: MarketCoin }) => {
    const ch = c.price_change_percentage_24h ?? 0;
    return (
      <button type="button" className="fn-row" onClick={() => onSelectCoin(c.symbol.toUpperCase())}>
        <span className="fn-row-id"><b>{c.symbol.toUpperCase()}</b><span>{c.name}</span></span>
        <Spark data={c.sparkline_in_7d?.price} up={ch >= 0} />
        <span className="fn-row-px"><b>{fmtPrice(c.current_price)}</b><span className={ch >= 0 ? "up" : "down"}>{chgAbs(c)} ({ch >= 0 ? "+" : ""}{ch.toFixed(2)}%)</span></span>
      </button>
    );
  };

  // Hot now: rotating timeline — every few seconds the next of the newest
  // stories slides in at the top; pauses on hover. Sits beside the hero
  // headline (or under the headline when the lead has no photo).
  const hotFeed = (
    <div className="fn-hot">
      <div className="fn-hot-head">
        <i className="fn-hot-pulse" aria-hidden="true" /><b>{t("financeNews.hotNow")}</b><span className="fn-hot-live">LIVE</span>
        {(heroQ.length > 1 || hotPool.length > HOT_SHOW) && (
          <span className="fn-hot-count">
            {heroQ.length ? `${hotAt + 1} / ${heroQ.length}` : `${hotAt + 1}–${Math.min(hotAt + HOT_SHOW, hotPool.length)} / ${hotPool.length}`}
            {/* Small ring filling up to the next rotation (holds while paused). */}
            <svg key={hotStep} className={`fn-hot-ring${hotPaused ? " paused" : ""}`} viewBox="0 0 16 16" aria-hidden="true">
              <circle cx="8" cy="8" r="6" className="bg" /><circle cx="8" cy="8" r="6" className="fg" />
            </svg>
          </span>
        )}
      </div>
      <ol className="fn-tl" onMouseEnter={() => setHotPaused(true)} onMouseLeave={() => setHotPaused(false)}>
        {hotVisible.map((s, i, a) => (
          <li key={s.url} className={`fn-tl-item${i === a.length - 1 ? " fn-tl-item--last" : ""}${hotStep > 0 && (heroQ.length ? i === a.length - 1 : hotAt === 0 || i === a.length - 1) ? " fn-tl-item--new" : ""}${i === 0 ? " fn-tl-item--hot" : ""}`}>
            <i className="fn-tl-dot" aria-hidden="true" />
            <a className={`fn-tl-link${s.image ? " fn-tl-link--pic" : ""}`} href={s.url} onClick={(e) => { e.preventDefault(); openUrl(s.url); }}>
              <span className="fn-tl-txt">
                <span className="fn-tl-time"><em className="fn-tl-new">{heroQ.length ? t("financeNews.nextTag") : t("financeNews.newTag")}</em>{ago(s.time)} · {s.source}</span>
                <span className="fn-tl-title">{s.title}</span>
              </span>
              <Img s={s} cls="fn-tl-thumb" />
            </a>
          </li>
        ))}
      </ol>
    </div>
  );

  return (
    <div className="fn">
      {/* Desktop web only: the header's second row — page sections on the
          left, Agent ready and Get Pro pills on the right. */}
      {!Capacitor.isNativePlatform() && (
        <nav className="fn-subnav" aria-label={t("financeNews.sections")}>
          <div className="fn-subnav-links">
            <button type="button" onClick={() => jumpTo("fn-top")}>{t("financeNews.topStories")}</button>
            <button type="button" onClick={() => jumpTo("fn-economy")}>{t("financeNews.economy")}</button>
            <button type="button" onClick={() => jumpTo("fn-tech")}>{t("financeNews.tech")}</button>
            {onOpenWatchlist && <button type="button" onClick={onOpenWatchlist}>{t("financeNews.watchlist")}</button>}
            <span className="fn-subnav-sep" aria-hidden="true" />
            <button type="button" className="fn-subnav-ic" onClick={() => jumpTo("fn-crypto")}>
              <span className="fn-subnav-coin" aria-hidden="true" />{t("financeNews.crypto")}
            </button>
            {/* Promote the blog and the Learn guides (static pages: full loads). */}
            <a className="fn-subnav-ic" href="/blog">
              <span className="fn-subnav-glyph fn-subnav-glyph--blog" aria-hidden="true">
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round"><path d="M5 7h14M5 12h14M5 17h9" /></svg>
              </span>{t("financeNews.blog")}
            </a>
            <a className="fn-subnav-ic" href="/learn">
              <span className="fn-subnav-glyph fn-subnav-glyph--learn" aria-hidden="true">
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round"><path d="M2 9l10-5 10 5-10 5z" /><path d="M6 11v5c2 2 10 2 12 0v-5" /></svg>
              </span>{t("financeNews.learn")}
            </a>
            <button type="button" className="fn-subnav-more" onClick={() => jumpTo("fn-side")} aria-label={t("financeNews.more")}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="2.2" /><circle cx="12" cy="12" r="2.2" /><circle cx="19" cy="12" r="2.2" /></svg>
            </button>
          </div>
          <div className="fn-subnav-pills">
            <button type="button" className="fn-pill fn-pill--agent" onClick={() => window.dispatchEvent(new CustomEvent("open-trading-agent"))}>
              <span className="ta-trigger-orb fn-pill-orb" aria-hidden="true" />Agent ready
            </button>
            {tier === "free" && onOpenUpgrade && (
              <button type="button" className="fn-pill fn-pill--pro" onClick={onOpenUpgrade}>
                <span className="fn-pill-pro-ic" aria-hidden="true">
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round"><path d="M4 17l6-6 4 4 6-8" /><path d="M15 7h5v5" /></svg>
                </span>
                {t("financeNews.getPro")}
              </button>
            )}
          </div>
        </nav>
      )}
      <div className="fn-stripwrap">
      {/* Group switch: US markets or crypto (remembered on this device). */}
      <div className="fn-grp" ref={grpRef}>
        <button type="button" className="fn-grp-btn" aria-haspopup="listbox" aria-expanded={grpOpen} onClick={() => setGrpOpen((v) => !v)}>
          <svg className="fn-grp-ic" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <circle cx="12" cy="12" r="2" fill="currentColor" stroke="none" />
            <path d="M8.1 8.1a5.5 5.5 0 0 0 0 7.8M15.9 8.1a5.5 5.5 0 0 1 0 7.8M5.2 5.2a9.6 9.6 0 0 0 0 13.6M18.8 5.2a9.6 9.6 0 0 1 0 13.6" />
          </svg>
          <span>{group === "us" ? t("financeNews.usMarkets") : t("financeNews.cryptoMarkets")}</span>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
        </button>
        {grpOpen && (
          <ul className="fn-grp-menu" role="listbox">
            {(["us", "crypto"] as const).map((g) => (
              <li key={g}>
                <button type="button" role="option" aria-selected={group === g} className={group === g ? "on" : ""} onClick={() => pickGroup(g)}>
                  {g === "us" ? t("financeNews.usMarkets") : t("financeNews.cryptoMarkets")}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {/* Ticker tape for the chosen group. It stays put; the viewer moves it
          (arrows, swipe/drag, sideways scroll). Two copies back to back make
          it loop seamlessly. */}
      <div className="fn-strip" ref={tapeRef}
        onPointerDown={onTapeDown} onPointerMove={onTapeMove} onPointerUp={onTapeUp} onPointerCancel={onTapeUp}
        onClickCapture={onTapeClickCapture}>
        <div className="fn-strip-track" ref={trackRef}>
          {[0, 1].map((copy) => (
            <Fragment key={copy}>
              {group === "us" && indices.map((ix) => {
                const d = ix.price - ix.prev, pct = (d / ix.prev) * 100, up = d >= 0;
                return (
                  <div key={`${copy}-${ix.key}`} className="fn-q fn-q--idx" aria-hidden={copy === 1 || undefined}>
                    <span className="fn-q-n">{t(`financeNews.idx.${ix.key}`)}</span>
                    <span className="fn-q-v"><span className="fn-q-txt"><b>{fmtNum(ix.price, ix.dp)}</b><span className={up ? "up" : "down"}>{up ? "+" : "-"}{fmtNum(Math.abs(d), ix.dp)} {up ? "+" : "-"}{Math.abs(pct).toFixed(2)}%</span></span><Spark data={ix.pts} base={ix.prev} /></span>
                  </div>
                );
              })}
              {group === "crypto" && glob && (
                <div className="fn-q fn-q--glob" aria-hidden={copy === 1 || undefined}>
                  <span className="fn-q-n">{t("financeNews.mcap")}</span>
                  <b>{fmtBig(glob.total_market_cap.usd)}</b>
                  <span className={glob.market_cap_change_percentage_24h_usd >= 0 ? "up" : "down"}>{glob.market_cap_change_percentage_24h_usd >= 0 ? "+" : ""}{glob.market_cap_change_percentage_24h_usd.toFixed(2)}%</span>
                </div>
              )}
              {group === "crypto" && strip.map((c) => {
                const ch = c.price_change_percentage_24h ?? 0;
                return (
                  <button key={`${copy}-${c.id}`} type="button" className="fn-q" onClick={() => onSelectCoin(c.symbol.toUpperCase())}
                    aria-hidden={copy === 1 || undefined} tabIndex={copy === 1 ? -1 : undefined}>
                    <span className="fn-q-n">{c.name}</span>
                    <span className="fn-q-v"><span className="fn-q-txt"><b>{fmtPrice(c.current_price).slice(1)}</b><span className={ch >= 0 ? "up" : "down"}>{chgAbs(c)} {ch >= 0 ? "+" : ""}{ch.toFixed(2)}%</span></span><Spark data={c.sparkline_in_7d?.price} /></span>
                  </button>
                );
              })}
            </Fragment>
          ))}
        </div>
      </div>
      <span className="fn-strip-nav">
        <button type="button" className="fn-strip-arr" onClick={() => nudgeTape(-1)} aria-label={t("financeNews.prev")}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>
        </button>
        <button type="button" className="fn-strip-arr" onClick={() => nudgeTape(1)} aria-label={t("financeNews.next")}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6" /></svg>
        </button>
      </span>
      </div>

      <div className="fn-body">
        {/* Hero across the full page width: the headline sits on the photo
            (dark fade behind it). */}
        {hero?.image && (
          <div className="fn-hero">
            {/* Keyed by story so each rotation fades the next photo + headline in. */}
            <a key={`img-${hero.url}`} className="fn-hero-img" href={hero.url} onClick={(e) => { e.preventDefault(); openUrl(hero.url); }} tabIndex={-1} aria-hidden="true"><Img s={hero} cls="fn-leadimg" /></a>
            <div key={`txt-${hero.url}`} className="fn-hero-txt">
              <a className="fn-lead-link" href={hero.url} onClick={(e) => { e.preventDefault(); openUrl(hero.url); }}><h1>{hero.title}</h1></a>
              <Meta s={hero} />
            </div>
            {/* Hot now on the side of the headline, in a frosted panel. */}
            <div className="fn-hero-side">{hotFeed}</div>
          </div>
        )}
        <div className="fn-main">
          <div className="fn-leadwrap">
            {failed && !lead ? (
              <div className="fn-fail"><p>{t("financeNews.loadFailed")}</p><button type="button" onClick={() => setTick((n) => n + 1)}>{t("financeNews.retry")}</button></div>
            ) : !lead ? <div className="fn-lead fn-skel fn-skel--lead" /> : (
              lead.image ? null : (
              <div className="fn-lead fn-lead--text">
                <div className="fn-leadtxt">
                  <a className="fn-lead-link" href={lead.url} onClick={(e) => { e.preventDefault(); openUrl(lead.url); }}><h1>{lead.title}</h1></a>
                  <Meta s={lead} />
                  {hotFeed}
                </div>
              </div>
              )
            )}
            {/* Called as functions, not <Section/>: an inner component type is
                new on every render, so React would remount (and Safari
                re-flash) every card photo whenever the page re-renders. */}
            {Section({ id: "fn-top", title: t("financeNews.topStories"), sec: topSec })}
            {Section({ id: "fn-crypto", title: t("financeNews.crypto"), sec: cryptoSec })}
            {Section({ id: "fn-economy", title: t("financeNews.economy"), sec: econSec })}
            {Section({ id: "fn-tech", title: t("financeNews.tech"), sec: techSec })}
          </div>
        </div>

        <aside className="fn-side" id="fn-side">
          <div className="fn-box">
            <label className="fn-look">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
              <input id="fn-lookup" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("financeNews.lookupPh")} aria-label={t("financeNews.lookup")} autoComplete="off" />
            </label>
            {matches.length > 0 && <div className="fn-sugg">{matches.map((c) => <Row key={c.id} c={c} />)}</div>}
          </div>
          <div className="fn-box">
            <h3 className="fn-h3">{t("financeNews.trending")}</h3>
            {trend.length === 0 ? <Skel n={4} /> : trend.slice(0, 5).map((tc) => {
              const c = bySym.get(tc.symbol.toUpperCase());
              return c ? <Row key={tc.id} c={c} /> : (
                <button key={tc.id} type="button" className="fn-row" onClick={() => onSelectCoin(tc.symbol.toUpperCase())}>
                  <span className="fn-row-id"><b>{tc.symbol.toUpperCase()}</b><span>{tc.name}</span></span>
                  <span className="fn-spark" />
                  <span className="fn-row-px">{tc.price != null && <b>{fmtPrice(tc.price)}</b>}{tc.change24h != null && <span className={tc.change24h >= 0 ? "up" : "down"}>{tc.change24h >= 0 ? "+" : ""}{tc.change24h.toFixed(2)}%</span>}</span>
                </button>
              );
            })}
          </div>
          <div className="fn-box fn-box--pf">
            <h3 className="fn-h3">{t("financeNews.portfolio")}</h3>
            {!user ? (
              <><p>{t("financeNews.signInPortfolio")}</p><button type="button" className="fn-btn" onClick={onOpenAuth}>{t("financeNews.signIn")}</button></>
            ) : (
              <>
                <div className="fn-pf"><span>{t("financeNews.cash")}</span><b>{pf ? fmtPrice(pf.cashBalance) : "—"}</b></div>
                <div className="fn-pf"><span>{t("financeNews.positions")}</span><b>{pf ? pf.positions.length : "—"}</b></div>
                <button type="button" className="fn-btn" onClick={() => window.dispatchEvent(new CustomEvent("open-trading-agent"))}>{t("financeNews.openPaper")}</button>
              </>
            )}
          </div>
          <div className="fn-box">
            <h3 className="fn-h3">{t("financeNews.recent")}</h3>
            {recentCoins.length === 0 ? <p className="fn-muted">{t("financeNews.noRecent")}</p>
              : recentCoins.slice(0, 4).map((s) => bySym.get(s)).filter((c): c is MarketCoin => !!c).map((c) => <Row key={c.id} c={c} />)}
          </div>
          <div className="fn-box">
            <h3 className="fn-h3">{t("financeNews.gainers")}</h3>
            {gainers.length === 0 ? <Skel n={5} /> : gainers.map((c) => <Row key={c.id} c={c} />)}
          </div>
          <p className="fn-via">{t("financeNews.via")}</p>
        </aside>
      </div>
    </div>
  );
}
