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
const LEAD_MS = STEP_MS * 3; // the lead photo story changes this often
const ROW_H = 68;       // fixed row height so the scroll is exact
const VISIBLE = 3;      // desktop: live tape + lead story + 3 rows
const TAPE_N = 12;      // coins in the live price tape

const price = (n: number) =>
  `$${n.toLocaleString("en-US", { minimumFractionDigits: n >= 1 ? 2 : 4, maximumFractionDigits: n >= 1 ? 2 : 6 })}`;

export function HotNow({ news, coins, onSelectCoin, openLink, phone, card }: {
  news: BriefItem[];
  coins: HotCoin[];
  onSelectCoin: (symbol: string) => void;
  openLink: (url: string) => void;
  /** Phones, under the carousel: "ticker" = one line, one item at a time;
      "block" = a small card showing a few items. */
  phone?: "ticker" | "block";
  /** Desktop: inside a Market Status-row card (replaces Community) —
      live tape + 2 rows, no lead photo story. */
  card?: boolean;
}) {
  const compact = phone === "ticker";
  const block = phone === "block";
  // Card: two columns — the lead photo story on the left, 3 plain text rows
  // ticking upward on the right.
  const visible = compact ? 2 : block ? 4 : card ? 3 : VISIBLE;
  const rowH = compact ? 50 : block ? 62 : card ? 50 : ROW_H;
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

  // Desktop lead story: the newest stories with a working photo take turns
  // as a big photo headline; the list below skips whichever is the lead.
  const [paused, setPaused] = useState(false);
  const pausedRef = useRef(false);
  pausedRef.current = paused;
  const photos = useMemo(
    () => (phone ? []
      // Card: any news story can lead (no photo → a colour by kind); never
      // gainers / losers / macro.
      : card ? items.filter((i) => i.kind === "news" || i.kind === "breaking").slice(0, 6)
      : items.filter((i) => (i.kind === "news" || i.kind === "breaking") && i.thumb && !brokenThumbs.has(i.thumb)).slice(0, 4)),
    [items, phone, card, brokenThumbs],
  );
  const [leadIdx, setLeadIdx] = useState(0);
  useEffect(() => {
    if (photos.length < 2) return;
    const id = window.setInterval(() => {
      if (!pausedRef.current && !document.hidden) setLeadIdx((i) => i + 1);
    }, LEAD_MS);
    return () => window.clearInterval(id);
  }, [photos.length]);
  const lead = photos.length ? photos[leadIdx % photos.length] : undefined;
  const listItems = useMemo(() => (lead ? items.filter((i) => i.key !== lead.key) : items), [items, lead]);

  // Desktop live tape: the biggest coins' prices; a price that changed
  // since the last update flashes green / red.
  const tape = useMemo(
    () => (phone || card ? [] : coins
      .filter((c) => c.market_cap_rank && !/usd|dai/i.test(c.symbol))
      .sort((a, b) => a.market_cap_rank - b.market_cap_rank)
      .slice(0, TAPE_N)),
    [coins, phone, card],
  );
  const prevPx = useRef<Map<string, number>>(new Map());
  const [flash, setFlash] = useState<Record<string, "up" | "down">>({});
  useEffect(() => {
    if (!tape.length) return;
    const next: Record<string, "up" | "down"> = {};
    for (const c of tape) {
      const old = prevPx.current.get(c.symbol);
      if (old != null && old !== c.current_price) next[c.symbol] = c.current_price > old ? "up" : "down";
      prevPx.current.set(c.symbol, c.current_price);
    }
    if (!Object.keys(next).length) return;
    setFlash(next);
    const id = window.setTimeout(() => setFlash({}), 900);
    return () => window.clearTimeout(id);
  }, [tape]);

  // Upward ticker: shift by one row (animated), then rotate the list.
  const [offset, setOffset] = useState(0);
  const [shifting, setShifting] = useState(false);
  useEffect(() => {
    if (listItems.length <= visible) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const id = window.setInterval(() => {
      if (pausedRef.current || document.hidden) return;
      if (reduce) { setOffset((o) => o + 1); return; }
      setShifting(true);
      window.setTimeout(() => { setShifting(false); setOffset((o) => o + 1); }, 520);
    }, STEP_MS);
    return () => window.clearInterval(id);
  }, [listItems.length, visible]);

  const n = listItems.length;
  const rows = n === 0 ? [] : Array.from({ length: Math.min(n, visible + 1) }, (_, k) => listItems[(offset + k) % n]);
  const shownLead = lead;
  const leadHasPhoto = !!(shownLead?.thumb && !brokenThumbs.has(shownLead.thumb));
  const tapeItem = (c: HotCoin, dup: boolean) => {
    const sym = c.symbol.toUpperCase();
    const ch = c.price_change_percentage_24h;
    return (
      <button key={`${dup ? "b" : "a"}:${c.symbol}`} type="button" className="hot-tape-item" tabIndex={dup ? -1 : 0} aria-hidden={dup || undefined}
        onClick={(e) => { e.stopPropagation(); onSelectCoin(sym); }}>
        <span className="hot-tape-sym">{sym}</span>
        <span className={`hot-tape-px${flash[c.symbol] ? ` hot-tape-px--${flash[c.symbol]}` : ""}`}>{price(c.current_price)}</span>
        {ch != null && <span className={ch >= 0 ? "hot-pct--up" : "hot-pct--down"}>{ch >= 0 ? "+" : ""}{ch.toFixed(2)}%</span>}
      </button>
    );
  };

  if (phone && n === 0) return null;


  return (
    <div
      className={`hot${compact ? " hot--compact" : ""}${block ? " hot--block" : ""}${card ? " hot--card" : ""}${paused ? " hot--paused" : ""}`}
      onMouseEnter={phone ? undefined : () => setPaused(true)}
      onMouseLeave={phone ? undefined : () => setPaused(false)}
    >
      <div className="hot-head">
        <span className="hot-pulse" aria-hidden="true" />
        <span className="hot-title">{t("marketStories.hot.title")}</span>
        {!compact && <span className="hot-live"><span className="hot-live-dot" aria-hidden="true" />{t("marketStories.live")}</span>}
      </div>
      {tape.length > 0 && (
        <div className="hot-tape" role="group" aria-label={t("marketStories.hot.tape")}>
          <div className="hot-tape-track">
            {tape.map((c) => tapeItem(c, false))}
            {tape.map((c) => tapeItem(c, true))}
          </div>
        </div>
      )}
      {shownLead && (
        <button key={shownLead.key} type="button"
          className={`hot-lead hot-lead--${shownLead.kind}${leadHasPhoto ? "" : " hot-lead--plain"}${card ? " hot-lead--enter" : ""}`}
          onClick={(e) => { e.stopPropagation(); shownLead.open?.(); }}>
          {leadHasPhoto && <img key={shownLead.thumb} className="hot-lead-img" src={shownLead.thumb} alt="" referrerPolicy="no-referrer" onError={() => markBroken(shownLead.thumb!)} />}
          {!leadHasPhoto && shownLead.img && <img className="hot-lead-coin" src={shownLead.img} alt="" />}
          <span key={shownLead.key} className="hot-lead-text">
            <span className="hot-lead-meta">
              <span className={`hot-tag hot-tag--${shownLead.kind}`}>{t(`marketStories.hot.${shownLead.kind}`)}</span>
              <span>{shownLead.sub}</span>
            </span>
            <span className="hot-lead-title">{shownLead.title}</span>
          </span>
        </button>
      )}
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
