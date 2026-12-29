// News page header search (Yahoo Finance style): a real text field in the
// grey pill with the green search button fused to its end. Focusing it drops
// one rounded panel down around the field: "Trending Tickers" chips (logo,
// symbol, price, 24h change) while empty, matching coins once you type.
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { getMarkets, getTrending, type MarketCoin, type TrendingCoin } from "../services/marketData";
import "../styles/NewsHeaderSearch.css";

const fmtPrice = (p: number) =>
  p >= 1000 ? p.toLocaleString("en-US", { maximumFractionDigits: 2 })
    : p >= 1 ? p.toFixed(2)
      : p >= 0.01 ? p.toFixed(4)
        : p.toPrecision(3);

export function NewsHeaderSearch({ onSelectCoin, onOpenFull }: {
  onSelectCoin: (symbol: string) => void;
  /** Enter with no coin match: hand over to the full site search. */
  onOpenFull: () => void;
}) {
  const { t } = useTranslation();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [trend, setTrend] = useState<TrendingCoin[]>([]);
  const [markets, setMarkets] = useState<MarketCoin[]>([]);
  const wrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Load lazily, on first open (both are cached by marketData).
  useEffect(() => {
    if (!open) return;
    if (!trend.length) getTrending().then(setTrend).catch(() => {});
    if (!markets.length) getMarkets().then(setMarkets).catch(() => {});
  }, [open, trend.length, markets.length]);

  // Close on a click outside or Escape.
  useEffect(() => {
    if (!open) return;
    const off = (e: PointerEvent) => { if (!wrapRef.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); inputRef.current?.blur(); } };
    document.addEventListener("pointerdown", off);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", off); document.removeEventListener("keydown", esc); };
  }, [open]);

  const bySym = useMemo(() => new Map(markets.map((c) => [c.symbol.toUpperCase(), c])), [markets]);
  const term = q.trim().toLowerCase();
  const matches = useMemo(() => {
    if (!term) return [];
    const starts = markets.filter((c) => c.symbol.toLowerCase().startsWith(term));
    const rest = markets.filter((c) => !c.symbol.toLowerCase().startsWith(term) && c.name.toLowerCase().includes(term));
    return [...starts, ...rest].slice(0, 8);
  }, [term, markets]);

  // Trending chips: trending list, priced from the markets list when it lacks one.
  const chips = trend.slice(0, 7).map((c) => {
    const m = bySym.get(c.symbol.toUpperCase());
    return { key: c.id, sym: c.symbol.toUpperCase(), image: c.image || m?.image || "",
      price: c.price ?? m?.current_price ?? null, chg: c.change24h ?? m?.price_change_percentage_24h ?? null };
  });

  const pick = (sym: string) => { setOpen(false); setQ(""); inputRef.current?.blur(); onSelectCoin(sym.toUpperCase()); };

  return (
    <div className={`nhs${open ? " nhs--open" : ""}`} ref={wrapRef}>
      <form
        className="nhs-bar"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          if (matches[0]) pick(matches[0].symbol);
          else { setOpen(false); onOpenFull(); }
        }}
      >
        <input
          ref={inputRef}
          className="nhs-input"
          value={q}
          onChange={(e) => { setQ(e.target.value); setOpen(true); }}
          onFocus={() => setOpen(true)}
          placeholder={t("financeNews.searchPh")}
          aria-label={t("financeNews.searchPh")}
          autoComplete="off"
          spellCheck={false}
        />
        <button type="submit" className="nhs-go" aria-label={t("appShell.topNav.search")}>
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true">
            <circle cx="11" cy="11" r="7" /><line x1="20.5" y1="20.5" x2="16.2" y2="16.2" />
          </svg>
        </button>
      </form>
      {open && (
        <div className="nhs-panel">
          {term ? (
            matches.length ? (
              <div className="nhs-list" role="listbox">
                {matches.map((c) => {
                  const chg = c.price_change_percentage_24h;
                  return (
                    <button key={c.id} type="button" role="option" aria-selected={false} className="nhs-row" onClick={() => pick(c.symbol)}>
                      {c.image ? <img src={c.image} alt="" className="nhs-logo" /> : <span className="nhs-logo" />}
                      <b>{c.symbol.toUpperCase()}</b>
                      <span className="nhs-name">{c.name}</span>
                      <span className="nhs-price">{fmtPrice(c.current_price)}</span>
                      {chg != null && <span className={chg >= 0 ? "nhs-up" : "nhs-down"}>({chg >= 0 ? "+" : ""}{chg.toFixed(2)}%)</span>}
                    </button>
                  );
                })}
              </div>
            ) : <p className="nhs-empty">{markets.length ? t("financeNews.noMatch") : "…"}</p>
          ) : (
            <>
              <h4 className="nhs-h">{t("financeNews.trendingTickers")}</h4>
              <div className="nhs-chips">
                {chips.length === 0
                  ? Array.from({ length: 5 }).map((_, i) => <span key={i} className="nhs-chip nhs-chip--skel" />)
                  : chips.map((c) => (
                    <button key={c.key} type="button" className="nhs-chip" onClick={() => pick(c.sym)}>
                      {c.image ? <img src={c.image} alt="" className="nhs-logo" /> : <span className="nhs-logo" />}
                      <b>{c.sym}</b>
                      {c.price != null && <span>{fmtPrice(c.price)}</span>}
                      {c.chg != null && <span className={c.chg >= 0 ? "nhs-up" : "nhs-down"}>({c.chg >= 0 ? "+" : ""}{c.chg.toFixed(2)}%)</span>}
                    </button>
                  ))}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
