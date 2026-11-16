// Desktop Markets page: the pinned first card of the stories carousel — a
// live feed that scrolls upward every few seconds, mixing breaking news,
// sudden coin moves and this week's high-impact macro releases. Static in
// place (the carousel rotates beside it); pauses while hovered.
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { BriefItem } from "./DailyBrief";
import { getMacroEvents, type MacroEvent } from "../services/macroEvents";

export type HotCoin = {
  symbol: string; name: string; image: string; market_cap_rank: number;
  current_price: number;
  price_change_percentage_24h: number | null;
  price_change_percentage_1h_in_currency?: number | null;
};

type Kind = "breaking" | "news" | "drop" | "pump" | "macro";
interface Hot { key: string; kind: Kind; title: string; sub: string; img?: string; open?: () => void; pct?: string; thumb?: string }

// Small line icons for items without a coin logo.
const KIND_ICON: Partial<Record<Kind, JSX.Element>> = {
  breaking: <path d="M12 2c1 4 5 5.5 5 10a5 5 0 0 1-10 0c0-2 1-3.5 2-4.5.3 2 1.3 3 2.5 3.5C11 8 11 5 12 2z" />,
  news: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M7 9h10M7 13h6M7 17h4" /></>,
  macro: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18M8 3v4M16 3v4" /></>,
};

// "ASTER +8.82% in 24 hours" → the % part coloured.
function MoveLine({ title, pct, up }: { title: string; pct?: string; up: boolean }) {
  const p = pct ? `${pct}%` : "";
  const i = p ? title.indexOf(p) : -1;
  if (i < 0) return <>{title}</>;
  return <>{title.slice(0, i)}<b className={`hot-pct ${up ? "hot-pct--up" : "hot-pct--down"}`}>{p}</b>{title.slice(i + p.length)}</>;
}

const STEP_MS = 3800;   // one item scrolls up this often
const ROW_H = 74;       // fixed row height so the scroll is exact
const VISIBLE = 5;

const price = (n: number) =>
  `$${n.toLocaleString("en-US", { minimumFractionDigits: n >= 1 ? 2 : 4, maximumFractionDigits: n >= 1 ? 2 : 6 })}`;

export function HotNow({ news, coins, onSelectCoin, openLink, phone }: {
  news: BriefItem[];
  coins: HotCoin[];
  onSelectCoin: (symbol: string) => void;
  openLink: (url: string) => void;
  /** Phones, under the carousel: "ticker" = one line, one item at a time;
      "block" = a small card showing a few items. */
  phone?: "ticker" | "block";
}) {
  const compact = phone === "ticker";
  const block = phone === "block";
  const visible = compact ? 2 : block ? 4 : VISIBLE;
  const rowH = compact ? 50 : block ? 62 : ROW_H;
  const { t } = useTranslation();
  const [macro, setMacro] = useState<MacroEvent[]>([]);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let alive = true;
    const load = () => getMacroEvents().then((e) => { if (alive) setMacro(e); }).catch(() => {});
    load();
    const a = window.setInterval(load, 30 * 60_000);
    const b = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => { alive = false; window.clearInterval(a); window.clearInterval(b); };
  }, []);

  const items = useMemo<Hot[]>(() => {
    const ago = (ts: number) => {
      const m = Math.max(1, Math.round((now - ts) / 60_000));
      return m < 60 ? t("marketStories.ago.m", { n: m }) : t("marketStories.ago.h", { n: Math.round(m / 60) });
    };
    // Macro: due in the next 24h, or released in the last 2h — soonest first.
    const macroItems: Hot[] = macro
      .filter((e) => e.time > now - 2 * 3600_000 && e.time < now + 24 * 3600_000)
      .sort((a, b) => Math.abs(a.time - now) - Math.abs(b.time - now))
      .slice(0, 3)
      .map((e) => {
        const mins = Math.round((e.time - now) / 60_000);
        const when = mins >= 60 ? t("marketStories.hot.inH", { n: Math.round(mins / 60) })
          : mins > 0 ? t("marketStories.hot.inM", { n: mins })
          : -mins < 60 ? t("marketStories.hot.outM", { n: Math.max(1, -mins) })
          : t("marketStories.hot.outH", { n: Math.round(-mins / 60) });
        return {
          key: `m:${e.title}:${e.time}`,
          kind: "macro" as const,
          title: e.title,
          sub: e.forecast ? `${when} · ${t("marketStories.hot.forecast", { v: e.forecast })}` : when,
        };
      });
    // Sudden moves: top-100 coins moving ≥1.5% in the last hour (or ≥7% in
    // 24h when there's no hourly figure).
    const moves: Hot[] = coins
      .filter((c) => c.market_cap_rank && c.market_cap_rank <= 100 && !/usd|dai/i.test(c.symbol))
      .map((c) => {
        const h1 = c.price_change_percentage_1h_in_currency;
        const d1 = c.price_change_percentage_24h;
        const use1h = h1 != null && Math.abs(h1) >= 1.5;
        const use24 = !use1h && d1 != null && Math.abs(d1) >= 7;
        return { c, pct: use1h ? h1! : use24 ? d1! : null, use1h };
      })
      .filter((x) => x.pct != null)
      .sort((a, b) => Math.abs(b.pct!) - Math.abs(a.pct!))
      .slice(0, 6)
      .map(({ c, pct, use1h }) => {
        const sym = c.symbol.toUpperCase();
        const p = `${pct! > 0 ? "+" : ""}${pct!.toFixed(2)}`;
        return {
          key: `c:${sym}`,
          kind: pct! < 0 ? "drop" as const : "pump" as const,
          title: t(use1h ? "marketStories.hot.move1h" : "marketStories.hot.move24h", { sym, pct: p }),
          sub: t("marketStories.hot.price", { price: price(c.current_price) }),
          img: c.image,
          pct: p,
          open: () => onSelectCoin(sym),
        };
      });
    // News, newest first; under 90 minutes old counts as breaking.
    const newsItems: Hot[] = [...news]
      .sort((a, b) => b.pubDate - a.pubDate)
      .slice(0, 12)
      .map((n) => ({
        key: `n:${n.url}`,
        kind: now - n.pubDate < 90 * 60_000 ? "breaking" as const : "news" as const,
        title: n.title,
        sub: `${n.source} · ${ago(n.pubDate)}`,
        thumb: n.thumbnail || undefined,
        open: () => openLink(n.url),
      }));
    // Interleave so the feed never runs one type for long: macro first,
    // then news / move / news …
    const out: Hot[] = [...macroItems];
    let ni = 0, mi = 0;
    while (ni < newsItems.length || mi < moves.length) {
      if (ni < newsItems.length) out.push(newsItems[ni++]);
      if (ni < newsItems.length && newsItems[ni].kind === "breaking") out.push(newsItems[ni++]);
      if (mi < moves.length) out.push(moves[mi++]);
    }
    return out;
  }, [news, coins, macro, now, t, onSelectCoin, openLink]);

  // Story photos that failed to load show the icon instead.
  const [brokenThumbs, setBrokenThumbs] = useState<Set<string>>(() => new Set());
  const markBroken = (src: string) => setBrokenThumbs((s) => (s.has(src) ? s : new Set(s).add(src)));

  // Upward ticker: shift by one row (animated), then rotate the list.
  const [offset, setOffset] = useState(0);
  const [shifting, setShifting] = useState(false);
  const [paused, setPaused] = useState(false);
  const pausedRef = useRef(false);
  pausedRef.current = paused;
  useEffect(() => {
    if (items.length <= visible) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const id = window.setInterval(() => {
      if (pausedRef.current || document.hidden) return;
      if (reduce) { setOffset((o) => o + 1); return; }
      setShifting(true);
      window.setTimeout(() => { setShifting(false); setOffset((o) => o + 1); }, 520);
    }, STEP_MS);
    return () => window.clearInterval(id);
  }, [items.length, visible]);

  const n = items.length;
  const rows = n === 0 ? [] : Array.from({ length: Math.min(n, visible + 1) }, (_, k) => items[(offset + k) % n]);

  if (phone && n === 0) return null;


  return (
    <div
      className={`hot${compact ? " hot--compact" : ""}${block ? " hot--block" : ""}`}
      onMouseEnter={phone ? undefined : () => setPaused(true)}
      onMouseLeave={phone ? undefined : () => setPaused(false)}
    >
      <div className="hot-head">
        <span className="hot-pulse" aria-hidden="true" />
        <span className="hot-title">{t("marketStories.hot.title")}</span>
        {!compact && <span className="hot-live"><span className="hot-live-dot" aria-hidden="true" />{t("marketStories.live")}</span>}
      </div>
      <div className="hot-window" style={{ height: rowH * visible }}>
        {rows.length === 0 ? (
          <div className="hot-empty">{t("marketStories.hot.empty")}</div>
        ) : (
          <ul
            className={`hot-list${shifting ? " hot-list--shift" : ""}`}
            style={{ ["--hot-row" as string]: `${rowH}px` }}
          >
            {rows.map((it, k) => (
              <li
                key={`${it.key}:${k}`}
                className={`hot-row hot-row--${it.kind}${k === (shifting ? 1 : 0) ? " hot-row--top" : ""}`}
                style={{ height: rowH }}
              >
                <button type="button" className="hot-btn" onClick={(e) => { e.stopPropagation(); it.open?.(); }} disabled={!it.open}>
                  {it.img ? (
                    // Coin logo with a ▲ / ▼ badge for sudden moves.
                    <span className={`hot-coin-wrap hot-coin-wrap--${it.kind}`}>
                      <img className="hot-coin" src={it.img} alt="" loading="lazy" />
                      {!phone && (it.kind === "pump" || it.kind === "drop") && <span className="hot-coin-badge" aria-hidden="true">{it.kind === "pump" ? "▲" : "▼"}</span>}
                    </span>
                  ) : !phone && it.thumb && !brokenThumbs.has(it.thumb) ? (
                    // Desktop: the story's own photo (falls back to the icon if it fails to load).
                    <span className={`hot-thumb hot-thumb--${it.kind}`}>
                      <img src={it.thumb} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => markBroken(it.thumb!)} />
                    </span>
                  ) : (
                    <span className={`hot-ic hot-ic--${it.kind}`} aria-hidden="true">
                      {!phone && KIND_ICON[it.kind] && (
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{KIND_ICON[it.kind]}</svg>
                      )}
                    </span>
                  )}
                  <span className="hot-text">
                    <span className="hot-meta">
                      <span className={`hot-tag hot-tag--${it.kind}`}>{t(`marketStories.hot.${it.kind}`)}</span>
                      <span className="hot-sub">{it.sub}</span>
                    </span>
                    <span className="hot-line">{phone ? it.title : <MoveLine title={it.title} pct={it.pct} up={it.kind === "pump"} />}</span>
                  </span>
                  {!phone && it.open && <span className="hot-go" aria-hidden="true">›</span>}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
