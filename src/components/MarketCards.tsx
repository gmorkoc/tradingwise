// Extra cards for the personalised Markets row (GlobalMarkets renders the
// four originals itself). Each card loads its own real data; nothing is
// made up — a source that doesn't answer shows "Data unavailable".
import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { CoinRow } from "./GlobalMarkets";
import { DEFAULT_IDS } from "./Watchlist";
import { getETFData, type ETFData } from "../services/etf";
import { subscribeWhaleAlerts, type WhaleTx } from "../services/whaleAlerts";
import { getMacroEvents, type MacroEvent } from "../services/macroEvents";
import {
  getAllExchangeFunding, getLongShortBundle, getRecentLargeTrades,
  type LongShortBundle, type LargeTradeItem,
} from "../services/coinglass";
import { fetchPortfolio, type PaperPortfolio } from "../services/paperTrading";
import { loadPriceAlerts, PRICE_ALERTS_EVENT, type PriceAlert } from "../services/priceAlertStore";
import { useAuth } from "../contexts/AuthContext";
import type { MarketCardId } from "../services/marketCards";
import "../styles/MarketCards.css";

type Common = { coins: CoinRow[]; dvol: { btc: number; eth: number } | null; onSelectCoin?: (s: string) => void; onOpenAuth?: () => void };

const fmtUsd = (n: number, digits = 1) => {
  const a = Math.abs(n), s = n < 0 ? "-" : "";
  if (a >= 1e9) return `${s}$${(a / 1e9).toFixed(digits)}B`;
  if (a >= 1e6) return `${s}$${(a / 1e6).toFixed(digits)}M`;
  if (a >= 1e3) return `${s}$${(a / 1e3).toFixed(0)}K`;
  return `${s}$${a.toFixed(0)}`;
};
const fmtPrice = (n: number) => `$${n.toLocaleString("en-US", { maximumFractionDigits: n >= 100 ? 0 : n >= 1 ? 2 : 5 })}`;
const ago = (ms: number) => { const m = Math.max(1, Math.round((Date.now() - ms) / 60000)); return m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`; };

// Kalshi-style card header: icon tile + title + (optional) LIVE dot.
const ICONS: Record<MarketCardId, JSX.Element> = {
  status: <path d="M3 12h4l3-8 4 16 3-8h4" />,
  trending: <path d="M3 17l6-6 4 4 8-8M15 7h6v6" />,
  derivs: <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />,
  hot: <path d="M12 2c1 4 5 5.5 5 10a5 5 0 0 1-10 0c0-2 1-3.5 2-4.5.3 2 1.3 3 2.5 3.5C11 8 11 5 12 2z" />,
  movers: <path d="M7 4v16M7 4l-3 3M7 4l3 3M17 20V4M17 20l-3-3M17 20l3-3" />,
  etf: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M7 15l3-3 3 2 4-5" /></>,
  whales: <path d="M2 14c3 4 9 5 14 2 2-1 3-3 5-3-1 3-2 4-4 5M6 13c0-4 4-7 9-6M18 8l2-3" />,
  volatility: <path d="M2 12c2-6 4-6 6 0s4 6 6 0 4-6 6 0 2 3 2 3" />,
  macro: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18M8 3v4M16 3v4" /></>,
  funding: <><circle cx="12" cy="12" r="9" /><path d="M14.5 9a2.5 2.5 0 0 0-2.5-1.5c-1.7 0-2.5 1-2.5 2s1 1.6 2.5 2 2.5 1 2.5 2-1 2-2.5 2A2.5 2.5 0 0 1 9.5 15M12 6v1.5M12 16.5V18" /></>,
  longshort: <path d="M4 17V7M4 7l-2 2M4 7l2 2M20 7v10M20 17l-2-2M20 17l2-2M9 12h6" />,
  taker: <path d="M3 7h13l-3-3M21 17H8l3 3" />,
  trades: <><rect x="3" y="6" width="18" height="12" rx="2" /><path d="M7 12h10M12 9v6" /></>,
  watchlist: <path d="M12 3l2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.3 6.4 20.2l1.1-6.2L3 9.6l6.2-.9z" />,
  portfolio: <><rect x="3" y="7" width="18" height="13" rx="2" /><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 13h18" /></>,
  alerts: <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0" />,
};
const LIVE = new Set<MarketCardId>(["status", "trending", "derivs", "hot", "movers", "whales", "volatility", "funding", "longshort", "taker", "trades", "watchlist"]);

export function CardHead({ id, extra }: { id: MarketCardId; extra?: React.ReactNode }) {
  const { t } = useTranslation();
  return (
    <div className="gmh-head kc-head">
      <span className="kc-ic" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{ICONS[id]}</svg>
      </span>
      <span className="kc-ttl">
        <b>{t(`marketCards.names.${id}`)}</b>
        {LIVE.has(id) && <i className="kc-live">LIVE</i>}
      </span>
      {extra}
    </div>
  );
}

// Each card's position in the row (CSS order), set by ExtraMarketCard.
const OrderCtx = createContext(0);

function Card({ id, children, extra }: { id: MarketCardId; children: React.ReactNode; extra?: React.ReactNode }) {
  const order = useContext(OrderCtx);
  return (
    <section className={`gmh-card mkc mkc--${id}`} data-card={id} style={{ order }}>
      <CardHead id={id} extra={extra} />
      {children}
    </section>
  );
}
const Skel = ({ n = 4 }: { n?: number }) => <>{Array.from({ length: n }).map((_, i) => <span key={i} className="gm-skel gmh-trend-skel" />)}</>;
const Empty = ({ text }: { text: string }) => <p className="mkc-empty">{text}</p>;

// Shared long/short bundle (Long/short + Taker cards), refreshed every 2 min.
let lsCache: { at: number; p: Promise<LongShortBundle | null> } | null = null;
function useLongShort() {
  const [b, setB] = useState<LongShortBundle | null | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    const load = () => {
      if (!lsCache || Date.now() - lsCache.at > 120_000) lsCache = { at: Date.now(), p: getLongShortBundle("BTC", 4, "4h", 1).catch(() => null) };
      lsCache.p.then((x) => { if (alive) setB(x); });
    };
    load();
    const id = window.setInterval(load, 120_000);
    return () => { alive = false; window.clearInterval(id); };
  }, []);
  return b;
}

function Movers({ coins, onSelectCoin }: Common) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<"up" | "down">("up");
  const rows = useMemo(() => {
    const top = coins.filter((c) => c.market_cap_rank && c.market_cap_rank <= 100 && Number.isFinite(c.price_change_percentage_24h) && !/usd|dai/i.test(c.symbol));
    return [...top].sort((a, b) => (mode === "up" ? b.price_change_percentage_24h - a.price_change_percentage_24h : a.price_change_percentage_24h - b.price_change_percentage_24h)).slice(0, 5);
  }, [coins, mode]);
  return (
    <Card id="movers" extra={
      <span className="mkc-seg">
        <button type="button" className={mode === "up" ? "on" : ""} onClick={() => setMode("up")}>{t("marketCards.gainers")}</button>
        <button type="button" className={mode === "down" ? "on" : ""} onClick={() => setMode("down")}>{t("marketCards.losers")}</button>
      </span>}>
      <div className="gmh-trend">
        {rows.length === 0 && <Skel n={5} />}
        {rows.map((c, i) => (
          <button key={c.id} type="button" className="gmh-trend-row" onClick={() => onSelectCoin?.(c.symbol.toUpperCase())}>
            <span className="gmh-trend-rank">{i + 1}</span>
            <img src={c.image} alt="" loading="lazy" />
            <span className="gmh-trend-sym">{c.symbol.toUpperCase()}</span>
            <span className="gmh-trend-name">{fmtPrice(c.current_price)}</span>
            <span className={`gmh-trend-chg ${c.price_change_percentage_24h >= 0 ? "up" : "down"}`}>{c.price_change_percentage_24h >= 0 ? "+" : ""}{c.price_change_percentage_24h.toFixed(1)}%</span>
          </button>
        ))}
      </div>
    </Card>
  );
}

function Etf() {
  const { t } = useTranslation();
  const [d, setD] = useState<ETFData | null | undefined>(undefined);
  useEffect(() => { let a = true; getETFData().then((x) => a && setD(x)).catch(() => a && setD(null)); return () => { a = false; }; }, []);
  const hist = d?.history.slice(-10) ?? [];
  const last = hist[hist.length - 1];
  const max = Math.max(1, ...hist.map((h) => Math.abs(h.flowUsd)));
  const aum = d?.rows.reduce((s, r) => s + (r.aumUsd || 0), 0) ?? 0;
  return (
    <Card id="etf">
      {d === undefined ? <Skel /> : !d || !last ? <Empty text={t("marketCards.unavailable")} /> : (
        <>
          <div className="mkc-kv">
            <div><span className="gmh-label">{t("marketCards.netFlow")} · {last.date}</span><strong className={last.flowUsd >= 0 ? "up" : "down"}>{last.flowUsd >= 0 ? "+" : ""}{fmtUsd(last.flowUsd)}</strong></div>
            <div><span className="gmh-label">{t("marketCards.aum")}</span><strong>{fmtUsd(aum, 0)}</strong></div>
          </div>
          <div className="mkc-flow">
            {hist.map((h) => <span key={h.date} title={`${h.date}: ${fmtUsd(h.flowUsd)}`} className={h.flowUsd >= 0 ? "up" : "down"} style={{ height: `${Math.max(6, (Math.abs(h.flowUsd) / max) * 100)}%` }} />)}
          </div>
          <span className="mkc-note">{t("marketCards.lastDays", { n: hist.length })}</span>
        </>
      )}
    </Card>
  );
}

function Whales() {
  const { t } = useTranslation();
  const [txs, setTxs] = useState<WhaleTx[]>([]);
  const [, tick] = useState(0);
  useEffect(() => {
    const un = subscribeWhaleAlerts((tx) => setTxs((p) => [tx, ...p.filter((x) => x.id !== tx.id)].slice(0, 5)));
    const id = window.setInterval(() => tick((n) => n + 1), 30_000);
    return () => { un(); window.clearInterval(id); };
  }, []);
  return (
    <Card id="whales">
      {txs.length === 0 ? <Empty text={t("marketCards.noWhales")} /> : (
        <div className="mkc-list">
          {txs.map((x) => (
            <a key={x.id} className="mkc-row" href={`https://www.blockchain.com/explorer/transactions/btc/${x.hash}`} target="_blank" rel="noopener noreferrer">
              <span className={`mkc-dot mkc-dot--${x.sentiment}`} />
              <strong>{x.amount.toLocaleString("en-US", { maximumFractionDigits: 0 })} BTC</strong>
              <span className="mkc-sub">{(x.from || t("marketCards.unknown"))} → {(x.to || t("marketCards.unknown"))}</span>
              <span className="mkc-time">{ago(x.time)}</span>
            </a>
          ))}
        </div>
      )}
    </Card>
  );
}

function Volatility({ dvol }: Common) {
  const { t } = useTranslation();
  const level = (v: number) => (v < 45 ? "calm" : v < 70 ? "normal" : "elevated");
  return (
    <Card id="volatility">
      {!dvol ? <Skel n={2} /> : (
        <>
          {(["btc", "eth"] as const).map((k) => (
            <div key={k} className="mkc-vol">
              <span className="mkc-vol-sym">{k.toUpperCase()}</span>
              <strong>{dvol[k].toFixed(1)}</strong>
              <span className={`mkc-badge mkc-badge--${level(dvol[k])}`}>{t(`marketCards.${level(dvol[k])}`)}</span>
              <span className="mkc-vol-bar"><i style={{ width: `${Math.min(100, (dvol[k] / 120) * 100)}%` }} /></span>
            </div>
          ))}
          <span className="mkc-note">{t("marketCards.implied")}</span>
        </>
      )}
    </Card>
  );
}

function Macro() {
  const { t } = useTranslation();
  const [ev, setEv] = useState<MacroEvent[] | null>(null);
  useEffect(() => { let a = true; getMacroEvents().then((x) => a && setEv(x)).catch(() => a && setEv([])); return () => { a = false; }; }, []);
  const now = Date.now();
  const rows = (ev ?? []).filter((e) => e.time > now - 2 * 3600_000).sort((a, b) => a.time - b.time).slice(0, 4);
  const when = (ms: number) => {
    const m = Math.round((ms - now) / 60000), a = Math.abs(m);
    const s = a < 60 ? `${a}m` : a < 1440 ? `${Math.round(a / 60)}h` : `${Math.round(a / 1440)}d`;
    return m >= 0 ? t("marketCards.in", { t: s }) : t("marketCards.out", { t: s });
  };
  return (
    <Card id="macro">
      {ev === null ? <Skel /> : rows.length === 0 ? <Empty text={t("marketCards.noMacro")} /> : (
        <div className="mkc-list">
          {rows.map((e) => (
            <div key={e.title + e.time} className="mkc-row">
              <span className="mkc-dot mkc-dot--macro" />
              <strong className="mkc-grow">{e.title}</strong>
              <span className="mkc-time">{when(e.time)}</span>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

function Funding() {
  const { t } = useTranslation();
  const [f, setF] = useState<Awaited<ReturnType<typeof getAllExchangeFunding>> | null>(null);
  useEffect(() => {
    let a = true;
    const load = () => getAllExchangeFunding().then((x) => a && setF(x)).catch(() => a && setF({}));
    load(); const id = window.setInterval(load, 60_000);
    return () => { a = false; window.clearInterval(id); };
  }, []);
  const ex = ["Binance", "Bybit", "Bitget", "Coinbase"] as const;
  const has = f && (f.BTC || f.ETH);
  return (
    <Card id="funding">
      {f === null ? <Skel /> : !has ? <Empty text={t("marketCards.unavailable")} /> : (
        <>
          <div className="mkc-table">
            <span /><span className="mkc-th">BTC</span><span className="mkc-th">ETH</span>
            {ex.filter((e) => f.BTC?.[e] != null || f.ETH?.[e] != null).map((e) => (
              <FundingRow key={e} name={e} btc={f.BTC?.[e]} eth={f.ETH?.[e]} />
            ))}
          </div>
          <span className="mkc-note">{t("marketCards.fundingNote")}</span>
        </>
      )}
    </Card>
  );
}
function FundingRow({ name, btc, eth }: { name: string; btc?: number; eth?: number }) {
  const cell = (r?: number) => r == null ? <span className="mkc-td">—</span> : <span className={`mkc-td ${r >= 0 ? "up" : "down"}`}>{(r * 100).toFixed(4)}%</span>;
  return <><span className="mkc-ex">{name}</span>{cell(btc)}{cell(eth)}</>;
}

function LongShort() {
  const { t } = useTranslation();
  const b = useLongShort();
  const rows = b ? Object.entries(b.ratios).map(([ex, r]) => ({ ex, r: r.retail })).filter((x) => x.r).slice(0, 4) : [];
  const avg = rows.length ? rows.reduce((s, x) => s + x.r!.longPct, 0) / rows.length : 0;
  return (
    <Card id="longshort">
      {b === undefined ? <Skel /> : rows.length === 0 ? <Empty text={t("marketCards.unavailable")} /> : (
        <>
          <div className="mkc-split">
            <span className="up">{t("marketCards.longs")} {avg.toFixed(1)}%</span>
            <span className="down">{(100 - avg).toFixed(1)}% {t("marketCards.shorts")}</span>
          </div>
          <div className="mkc-splitbar"><i style={{ width: `${avg}%` }} /></div>
          <div className="mkc-list mkc-list--tight">
            {rows.map(({ ex, r }) => (
              <div key={ex} className="mkc-row">
                <span className="mkc-ex">{ex}</span>
                <span className="mkc-mini"><i style={{ width: `${r!.longPct}%` }} /></span>
                <span className="mkc-time">{t("marketCards.ratio")} {r!.ratio.toFixed(2)}</span>
              </div>
            ))}
          </div>
        </>
      )}
    </Card>
  );
}

function Taker() {
  const { t } = useTranslation();
  const b = useLongShort();
  const rows = b?.taker ?? [];
  const buy = rows.reduce((s, x) => s + x.buyUsd, 0), sell = rows.reduce((s, x) => s + x.sellUsd, 0);
  const pct = buy + sell > 0 ? (buy / (buy + sell)) * 100 : 50;
  return (
    <Card id="taker">
      {b === undefined ? <Skel /> : rows.length === 0 ? <Empty text={t("marketCards.unavailable")} /> : (
        <>
          <div className="mkc-split">
            <span className="up">{t("marketCards.buyers")} {fmtUsd(buy)}</span>
            <span className="down">{fmtUsd(sell)} {t("marketCards.sellers")}</span>
          </div>
          <div className="mkc-splitbar"><i style={{ width: `${pct}%` }} /></div>
          <div className="mkc-list mkc-list--tight">
            {rows.slice(0, 3).map((x) => {
              const p = x.buyUsd + x.sellUsd > 0 ? (x.buyUsd / (x.buyUsd + x.sellUsd)) * 100 : 50;
              return (
                <div key={x.exchange} className="mkc-row">
                  <span className="mkc-ex">{x.exchange}</span>
                  <span className="mkc-mini"><i style={{ width: `${p}%` }} /></span>
                  <span className={`mkc-time ${p >= 50 ? "up" : "down"}`}>{p.toFixed(0)}%</span>
                </div>
              );
            })}
          </div>
          <span className="mkc-note">{t("marketCards.takerNote")}</span>
        </>
      )}
    </Card>
  );
}

function Trades() {
  const { t } = useTranslation();
  const [tr, setTr] = useState<LargeTradeItem[] | null>(null);
  useEffect(() => {
    let a = true;
    const load = () => getRecentLargeTrades("BTC", 100_000).then((x) => a && setTr(x.sort((p, q) => q.time - p.time).slice(0, 5))).catch(() => a && setTr([]));
    load(); const id = window.setInterval(load, 30_000);
    return () => { a = false; window.clearInterval(id); };
  }, []);
  return (
    <Card id="trades">
      {tr === null ? <Skel /> : tr.length === 0 ? <Empty text={t("marketCards.noTrades")} /> : (
        <div className="mkc-list">
          {tr.map((x, i) => (
            <div key={x.time + "-" + i} className="mkc-row">
              <span className={`mkc-tag ${x.isBuy ? "up" : "down"}`}>{x.isBuy ? t("marketCards.buy") : t("marketCards.sell")}</span>
              <strong>{fmtUsd(x.valueUsd)}</strong>
              <span className="mkc-sub">@ {fmtPrice(x.price)}</span>
              <span className="mkc-time">{ago(x.time)}</span>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

function Watchlist({ coins, onSelectCoin }: Common) {
  const { t } = useTranslation();
  const [ids, setIds] = useState<string[]>(() => {
    try { const s = JSON.parse(localStorage.getItem("watchlistCoins_v1") ?? "null"); return Array.isArray(s) && s.length ? s : DEFAULT_IDS; } catch { return DEFAULT_IDS; }
  });
  useEffect(() => {
    const on = (e: StorageEvent) => { if (e.key === "watchlistCoins_v1" && e.newValue) { try { setIds(JSON.parse(e.newValue)); } catch { /* ignore */ } } };
    window.addEventListener("storage", on);
    return () => window.removeEventListener("storage", on);
  }, []);
  const rows = ids.map((id) => coins.find((c) => c.id === id)).filter((c): c is CoinRow => !!c).slice(0, 5);
  return (
    <Card id="watchlist">
      {coins.length === 0 ? <Skel n={5} /> : rows.length === 0 ? <Empty text={t("marketCards.emptyWatch")} /> : (
        <div className="gmh-trend">
          {rows.map((c) => (
            <button key={c.id} type="button" className="gmh-trend-row" onClick={() => onSelectCoin?.(c.symbol.toUpperCase())}>
              <span className="gmh-trend-rank">★</span>
              <img src={c.image} alt="" loading="lazy" />
              <span className="gmh-trend-sym">{c.symbol.toUpperCase()}</span>
              <span className="gmh-trend-name">{fmtPrice(c.current_price)}</span>
              <span className={`gmh-trend-chg ${c.price_change_percentage_24h >= 0 ? "up" : "down"}`}>{c.price_change_percentage_24h >= 0 ? "+" : ""}{c.price_change_percentage_24h.toFixed(1)}%</span>
            </button>
          ))}
        </div>
      )}
    </Card>
  );
}

function Portfolio({ coins, onOpenAuth }: Common) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const [p, setP] = useState<PaperPortfolio | null | undefined>(undefined);
  useEffect(() => {
    if (!user) return;
    let a = true;
    fetchPortfolio(user.id).then((x) => a && setP(x)).catch(() => a && setP(null));
    return () => { a = false; };
  }, [user]);
  const pnl = useMemo(() => (p?.positions ?? []).reduce((s, pos) => {
    const px = coins.find((c) => c.symbol.toUpperCase() === pos.coin.toUpperCase())?.current_price;
    if (!px) return s;
    return s + (pos.side === "long" ? px - pos.avgEntryPrice : pos.avgEntryPrice - px) * pos.qty;
  }, 0), [p, coins]);
  return (
    <Card id="portfolio">
      {!user ? (
        <button type="button" className="mkc-cta" onClick={onOpenAuth}>{t("marketCards.signInPortfolio")}</button>
      ) : p === undefined ? <Skel n={3} /> : !p ? <Empty text={t("marketCards.unavailable")} /> : (
        <>
          <div className="mkc-kv">
            <div><span className="gmh-label">{t("marketCards.cash")}</span><strong>{fmtPrice(p.cashBalance)}</strong></div>
            <div><span className="gmh-label">{t("marketCards.positions")}</span><strong>{p.positions.length}</strong></div>
          </div>
          {p.positions.length > 0 && (
            <div className="mkc-pnl"><span className="gmh-label">P&amp;L</span><strong className={pnl >= 0 ? "up" : "down"}>{pnl >= 0 ? "+" : ""}{fmtPrice(pnl)}</strong></div>
          )}
          <button type="button" className="mkc-cta" onClick={() => window.dispatchEvent(new CustomEvent("open-trading-agent"))}>{t("marketCards.openPaper")} ›</button>
        </>
      )}
    </Card>
  );
}

function Alerts({ coins }: Common) {
  const { t } = useTranslation();
  const [list, setList] = useState<PriceAlert[]>(() => loadPriceAlerts());
  useEffect(() => {
    const on = () => setList(loadPriceAlerts());
    window.addEventListener(PRICE_ALERTS_EVENT, on);
    return () => window.removeEventListener(PRICE_ALERTS_EVENT, on);
  }, []);
  const rows = list.filter((a) => !a.triggered).slice(0, 4);
  return (
    <Card id="alerts">
      {rows.length === 0 ? (
        <>
          <Empty text={t("marketCards.noAlerts")} />
          <button type="button" className="mkc-cta" onClick={() => window.dispatchEvent(new CustomEvent("open-price-alert"))}>+ {t("marketCards.names.alerts")}</button>
        </>
      ) : (
        <div className="mkc-list">
          {rows.map((a) => {
            const px = coins.find((c) => c.symbol.toUpperCase() === String(a.coin).toUpperCase())?.current_price;
            const away = px ? Math.abs((a.targetPrice - px) / px) * 100 : null;
            return (
              <div key={a.id} className="mkc-row">
                <span className="mkc-dot mkc-dot--alert" />
                <strong>{String(a.coin).toUpperCase()}</strong>
                <span className="mkc-sub">{t(`marketCards.${a.direction}`)} {fmtPrice(a.targetPrice)}</span>
                {away !== null && <span className="mkc-time">{t("marketCards.away", { pct: away.toFixed(1) })}</span>}
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}

const CARDS: Partial<Record<MarketCardId, (p: Common) => JSX.Element>> = {
  movers: Movers, etf: Etf, whales: Whales, volatility: Volatility, macro: Macro,
  funding: Funding, longshort: LongShort, taker: Taker, trades: Trades,
  watchlist: Watchlist, portfolio: Portfolio, alerts: Alerts,
};

export function ExtraMarketCard({ id, order, ...p }: Common & { id: MarketCardId; order: number }) {
  const C = CARDS[id];
  return C ? <OrderCtx.Provider value={order}><C {...p} /></OrderCtx.Provider> : null;
}
