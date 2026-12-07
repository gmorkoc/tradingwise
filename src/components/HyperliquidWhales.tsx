import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { supabase } from "../services/supabase";
import type { CoinSymbol } from "../services/coinglass";
import "../styles/HyperliquidWhales.css";

/* Hyperliquid Whales (Pro) — the 60 biggest Hyperliquid perp accounts and
 * their open positions, from the hl-whales edge function (which trims
 * Hyperliquid's ~38 MB leaderboard down to a few KB). Shows whale long vs
 * short exposure per coin with a bias gauge, the biggest positions
 * (sortable, filterable), whale liquidation prices closest to the mark,
 * and per-account cards with day / week / month PnL. Refreshes every 60 s. */

interface WhaleAccount {
  address: string;
  displayName: string | null;
  accountValue: number;
  dayPnl: number;
  weekPnl: number;
  monthPnl: number;
  allTimePnl: number;
  positionsOk: boolean;
}
interface WhalePosition {
  address: string;
  coin: string;
  side: "long" | "short";
  size: number;
  sizeUsd: number;
  entry: number;
  mark: number;
  liq: number | null;
  upnl: number;
  leverage: number;
  levType: "cross" | "isolated";
  margin: number;
}
interface Snapshot {
  at: number;
  accounts: WhaleAccount[];
  positions: WhalePosition[];
  marks: Record<string, number>;
  stale?: boolean;
}

interface Props {
  coin?: CoinSymbol;
  onOpenAuth?: (view?: "login" | "signup") => void;
  onOpenUpgrade?: () => void;
}

const REFRESH_MS = 60_000;
const ALL = "ALL";
const PAGE = 25;
const LIQ_PER_SIDE = 6;
const BIAS_COINS = 10;
const ACCOUNTS_SHOWN = 12;

type SortKey = "coin" | "side" | "sizeUsd" | "entry" | "mark" | "liq" | "upnl" | "leverage";
type SideFilter = "all" | "long" | "short";

/* ── Formatting ─────────────────────────────────────────────────────────── */
function fmtUsd(v: number): string {
  if (!Number.isFinite(v)) return "—";
  const a = Math.abs(v);
  const s = a >= 1e9 ? `$${(a / 1e9).toFixed(2)}B`
    : a >= 1e6 ? `$${(a / 1e6).toFixed(a >= 1e8 ? 0 : 1)}M`
    : a >= 1e3 ? `$${(a / 1e3).toFixed(0)}K`
    : `$${a.toFixed(0)}`;
  return v < 0 ? `-${s}` : s;
}
const signedUsd = (v: number) => (v > 0 ? "+" : "") + fmtUsd(v);
function fmtP(p: number | null): string {
  if (p == null || !Number.isFinite(p) || p <= 0) return "—";
  return "$" + p.toLocaleString("en-US", { maximumFractionDigits: p >= 1000 ? 0 : p >= 1 ? 2 : p >= 0.01 ? 4 : 6 });
}
const shortAddr = (a: string) => `${a.slice(0, 4)}…${a.slice(-2)}`;
const pnlCls = (v: number) => (v > 0 ? "wh-up" : v < 0 ? "wh-down" : "");

/* ── Data ───────────────────────────────────────────────────────────────── */
async function loadWhales(): Promise<Snapshot> {
  const { data, error } = await supabase.functions.invoke("hl-whales", { body: {} });
  if (error) throw error;
  const d = data as Partial<Snapshot> & { error?: string } | null;
  if (!d || d.error || !Array.isArray(d.accounts) || !Array.isArray(d.positions)) throw new Error(d?.error || "bad response");
  return { at: d.at ?? Date.now(), accounts: d.accounts, positions: d.positions, marks: d.marks ?? {}, stale: d.stale };
}

interface Exposure { coin: string; long: number; short: number; total: number; longPct: number; holders: number }
function exposureOf(rows: WhalePosition[]): Exposure[] {
  const m = new Map<string, { long: number; short: number; who: Set<string> }>();
  for (const p of rows) {
    const e = m.get(p.coin) ?? { long: 0, short: 0, who: new Set<string>() };
    if (p.side === "long") e.long += p.sizeUsd; else e.short += p.sizeUsd;
    e.who.add(p.address);
    m.set(p.coin, e);
  }
  return [...m.entries()]
    .map(([coin, e]) => ({ coin, long: e.long, short: e.short, total: e.long + e.short, longPct: e.long + e.short > 0 ? (e.long / (e.long + e.short)) * 100 : 50, holders: e.who.size }))
    .sort((a, b) => b.total - a.total);
}

function biasKey(longPct: number): "strongShort" | "short" | "neutral" | "long" | "strongLong" {
  if (longPct < 35) return "strongShort";
  if (longPct < 45) return "short";
  if (longPct <= 55) return "neutral";
  if (longPct <= 65) return "long";
  return "strongLong";
}

/* ── Gauge (semicircle, short ← → long) ─────────────────────────────────── */
const Gauge: React.FC<{ longPct: number; label: string }> = ({ longPct, label }) => {
  const r = 80, cx = 100, cy = 96;
  const ang = Math.PI * (1 - Math.max(0, Math.min(100, longPct)) / 100);
  const nx = cx + (r - 14) * Math.cos(ang), ny = cy - (r - 14) * Math.sin(ang);
  const arc = (from: number, to: number) => {
    const a0 = Math.PI * (1 - from), a1 = Math.PI * (1 - to);
    return `M ${cx + r * Math.cos(a0)} ${cy - r * Math.sin(a0)} A ${r} ${r} 0 0 1 ${cx + r * Math.cos(a1)} ${cy - r * Math.sin(a1)}`;
  };
  return (
    <svg className="wh-gauge" viewBox="0 0 200 112" role="img" aria-label={label}>
      <path d={arc(0, 0.35)} className="wh-g-seg wh-g-s2" />
      <path d={arc(0.355, 0.45)} className="wh-g-seg wh-g-s1" />
      <path d={arc(0.455, 0.545)} className="wh-g-seg wh-g-n" />
      <path d={arc(0.55, 0.645)} className="wh-g-seg wh-g-l1" />
      <path d={arc(0.65, 1)} className="wh-g-seg wh-g-l2" />
      <line x1={cx} y1={cy} x2={nx} y2={ny} className="wh-g-needle" />
      <circle cx={cx} cy={cy} r="6" className="wh-g-hub" />
    </svg>
  );
};

export const HyperliquidWhales: React.FC<Props> = ({ coin }) => {
  const { t, i18n } = useTranslation();
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [coinFilter, setCoinFilter] = useState<string>(ALL);
  const [sideFilter, setSideFilter] = useState<SideFilter>("all");
  const [addrFilter, setAddrFilter] = useState<string | null>(null);
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "sizeUsd", dir: -1 });
  const [shown, setShown] = useState(PAGE);
  const [allAccounts, setAllAccounts] = useState(false);

  const alive = useRef(true);
  const busy = useRef(false);
  const load = useCallback(async (manual: boolean) => {
    if (busy.current) return;
    busy.current = true;
    if (manual) setRefreshing(true);
    try {
      const s = await loadWhales();
      if (!alive.current) return;
      setSnap(s);
      setError(false);
    } catch {
      if (alive.current) setError(true);
    } finally {
      busy.current = false;
      if (alive.current) { setLoading(false); setRefreshing(false); }
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    load(false);
    const id = window.setInterval(() => { if (!document.hidden) load(false); }, REFRESH_MS);
    return () => { alive.current = false; window.clearInterval(id); };
  }, [load]);

  const retry = () => { setLoading(true); setError(false); load(true); };

  const positions = useMemo(() => snap?.positions ?? [], [snap]);
  const accounts = useMemo(() => snap?.accounts ?? [], [snap]);
  const exposure = useMemo(() => exposureOf(positions), [positions]);
  const totals = useMemo(() => {
    let long = 0, short = 0, upnl = 0;
    for (const p of positions) { if (p.side === "long") long += p.sizeUsd; else short += p.sizeUsd; upnl += p.upnl; }
    return { long, short, upnl, longPct: long + short > 0 ? (long / (long + short)) * 100 : 50 };
  }, [positions]);

  // Coins whales hold, biggest first; the page's coin is preferred for the
  // liquidation-levels card when the table isn't filtered.
  const coins = useMemo(() => exposure.map(e => e.coin), [exposure]);
  const liqCoin = coinFilter !== ALL ? coinFilter : coin && coins.includes(coin) ? coin : coins[0] ?? "BTC";
  const gaugeExp = coinFilter !== ALL ? exposure.find(e => e.coin === coinFilter) : undefined;
  const gaugePct = gaugeExp ? gaugeExp.longPct : totals.longPct;
  const gaugeBias = biasKey(gaugePct);

  const names = useMemo(() => {
    const m = new Map<string, string>();
    for (const a of accounts) m.set(a.address, a.displayName || shortAddr(a.address));
    return m;
  }, [accounts]);

  const filtered = useMemo(() => {
    const rows = positions.filter(p =>
      (coinFilter === ALL || p.coin === coinFilter) &&
      (sideFilter === "all" || p.side === sideFilter) &&
      (!addrFilter || p.address === addrFilter));
    const { key, dir } = sort;
    return [...rows].sort((a, b) => {
      const va = a[key], vb = b[key];
      if (va == null && vb == null) return 0;
      if (va == null) return 1;
      if (vb == null) return -1;
      if (typeof va === "string" || typeof vb === "string") return String(va).localeCompare(String(vb)) * dir;
      return ((va as number) - (vb as number)) * dir;
    });
  }, [positions, coinFilter, sideFilter, addrFilter, sort]);

  useEffect(() => { setShown(PAGE); }, [coinFilter, sideFilter, addrFilter, sort]);

  const liqLevels = useMemo(() => {
    const mark = snap?.marks[liqCoin] ?? positions.find(p => p.coin === liqCoin)?.mark ?? NaN;
    const rows = positions.filter(p => p.coin === liqCoin && p.liq != null && Number.isFinite(mark) && mark > 0)
      .map(p => ({ ...p, dist: ((p.liq as number) - mark) / mark * 100 }));
    const above = rows.filter(r => r.dist > 0).sort((a, b) => a.dist - b.dist).slice(0, LIQ_PER_SIDE).reverse();
    const below = rows.filter(r => r.dist <= 0).sort((a, b) => b.dist - a.dist).slice(0, LIQ_PER_SIDE);
    const maxUsd = Math.max(1, ...above.map(r => r.sizeUsd), ...below.map(r => r.sizeUsd));
    return { mark, above, below, maxUsd };
  }, [positions, snap, liqCoin]);

  const accountCards = useMemo(() => {
    const byAddr = new Map<string, { n: number; net: number }>();
    for (const p of positions) {
      const e = byAddr.get(p.address) ?? { n: 0, net: 0 };
      e.n += 1; e.net += p.side === "long" ? p.sizeUsd : -p.sizeUsd;
      byAddr.set(p.address, e);
    }
    return [...accounts].sort((a, b) => b.accountValue - a.accountValue)
      .map((a, i) => ({ ...a, rank: i + 1, n: byAddr.get(a.address)?.n ?? 0, net: byAddr.get(a.address)?.net ?? 0 }));
  }, [accounts, positions]);

  const toggleSort = (key: SortKey) =>
    setSort(s => (s.key === key ? { key, dir: s.dir === -1 ? 1 : -1 } : { key, dir: key === "coin" || key === "side" ? 1 : -1 }));
  const pickCoin = (c: string) => { setCoinFilter(prev => (prev === c ? ALL : c)); };
  const updated = snap ? new Date(snap.at).toLocaleTimeString(i18n.language, { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "";

  const cols: { key: SortKey; label: string }[] = [
    { key: "coin", label: t("whales.col.coin") },
    { key: "side", label: t("whales.col.side") },
    { key: "sizeUsd", label: t("whales.col.size") },
    { key: "entry", label: t("whales.col.entry") },
    { key: "mark", label: t("whales.col.mark") },
    { key: "liq", label: t("whales.col.liq") },
    { key: "upnl", label: t("whales.col.upnl") },
    { key: "leverage", label: t("whales.col.lev") },
  ];

  /* ── Render ───────────────────────────────────────────────────────────── */
  const header = (
    <header className="wh-head">
      <div className="wh-id">
        <h2 className="wh-title">{t("whales.title")}</h2>
        <span className="wh-pair">{t("whales.pair", { n: accounts.length || 60 })}</span>
      </div>
      <div className="wh-ticker" aria-live="polite">
        <div className="wh-tk"><span>{t("whales.whaleLongs")}</span><b className="wh-up">{snap ? fmtUsd(totals.long) : "—"}</b></div>
        <div className="wh-tk"><span>{t("whales.whaleShorts")}</span><b className="wh-down">{snap ? fmtUsd(totals.short) : "—"}</b></div>
        <div className="wh-tk"><span>{t("whales.netBias")}</span>
          <b className={totals.longPct > 55 ? "wh-up" : totals.longPct < 45 ? "wh-down" : ""}>
            {snap ? t(`whales.bias.${biasKey(totals.longPct)}`) : "—"}{snap && <em>{t("whales.longPctShort", { pct: totals.longPct.toFixed(0) })}</em>}
          </b>
        </div>
        <div className="wh-tk"><span>{t("whales.totalUpnl")}</span><b className={pnlCls(totals.upnl)}>{snap ? signedUsd(totals.upnl) : "—"}</b></div>
      </div>
    </header>
  );

  if (!snap) {
    return (
      <div className="wh">
        {header}
        <div className="wh-card wh-state">
          {loading && !error ? (
            <><span className="wh-spin" aria-hidden="true" /><p>{t("whales.loading")}</p></>
          ) : (
            <>
              <b>{t("whales.errorTitle")}</b>
              <p>{t("whales.errorBody")}</p>
              <button type="button" className="wh-btn" onClick={retry}>{t("whales.retry")}</button>
            </>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="wh">
      {header}

      <div className="wh-bar">
        <span className="wh-updated">
          {t("whales.updated", { time: updated })}
          {(error || snap.stale) && <em className="wh-warn"> · {t("whales.staleNote")}</em>}
        </span>
        <button type="button" className="wh-refresh" onClick={() => load(true)} disabled={refreshing} aria-label={t("whales.refresh")}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={refreshing ? "wh-rot" : ""}>
            <path d="M23 4v6h-6" /><path d="M1 20v-6h6" /><path d="M3.5 9a9 9 0 0 1 14.9-3.4L23 10" /><path d="M1 14l4.6 4.4A9 9 0 0 0 20.5 15" />
          </svg>
          <span>{t("whales.refresh")}</span>
        </button>
      </div>

      {/* Bias: gauge + per-coin long/short split */}
      <div className="wh-grid">
        <section className="wh-card wh-gauge-card">
          <div className="wh-card-head"><h3 className="wh-h">{t("whales.biasTitle")}</h3>
            <span className="wh-tag">{coinFilter === ALL ? t("whales.allCoins") : coinFilter}</span></div>
          <Gauge longPct={gaugePct} label={t("whales.gaugeAria", { pct: gaugePct.toFixed(0) })} />
          <div className="wh-gauge-read">
            <b className={gaugePct > 55 ? "wh-up" : gaugePct < 45 ? "wh-down" : ""}>{t(`whales.bias.${gaugeBias}`)}</b>
            <span>{t("whales.longShortPct", { long: gaugePct.toFixed(0), short: (100 - gaugePct).toFixed(0) })}</span>
          </div>
          <div className="wh-gauge-scale"><span>{t("whales.shortSide")}</span><span>{t("whales.longSide")}</span></div>
          <p className="wh-sub">{t("whales.biasSub")}</p>
        </section>

        <section className="wh-card">
          <div className="wh-card-head"><h3 className="wh-h">{t("whales.exposureTitle")}</h3></div>
          <p className="wh-sub">{t("whales.exposureSub")}</p>
          <ul className="wh-exp">
            {exposure.slice(0, BIAS_COINS).map(e => (
              <li key={e.coin}>
                <button type="button" className={`wh-exp-row${coinFilter === e.coin ? " on" : ""}`} onClick={() => pickCoin(e.coin)} aria-pressed={coinFilter === e.coin}>
                  <span className="wh-exp-coin">{e.coin}<em>{t("whales.holders", { count: e.holders })}</em></span>
                  <span className="wh-exp-bar" aria-hidden="true">
                    <i className="wh-exp-l" style={{ width: `${e.longPct}%` }} />
                    <i className="wh-exp-s" style={{ width: `${100 - e.longPct}%` }} />
                  </span>
                  <span className="wh-exp-nums">
                    <b className="wh-up">{fmtUsd(e.long)}</b><b className="wh-down">{fmtUsd(e.short)}</b>
                  </span>
                </button>
              </li>
            ))}
            {!exposure.length && <li className="wh-empty">{t("whales.noPositions")}</li>}
          </ul>
        </section>
      </div>

      {/* Positions + liquidation levels */}
      <div className="wh-grid wh-grid--main">
        <section className="wh-card wh-table-card">
          <div className="wh-card-head"><h3 className="wh-h">{t("whales.positionsTitle")}</h3>
            <span className="wh-tag">{t("whales.positionsCount", { count: filtered.length })}</span></div>

          <div className="wh-filters">
            <div className="wh-chips" role="group" aria-label={t("whales.filterCoin")}>
              <button type="button" className={coinFilter === ALL ? "on" : ""} onClick={() => setCoinFilter(ALL)}>{t("whales.all")}</button>
              {coins.slice(0, 12).map(c => (
                <button type="button" key={c} className={coinFilter === c ? "on" : ""} onClick={() => pickCoin(c)}>{c}</button>
              ))}
              {coins.length > 12 && (
                <select className="wh-select" value={coins.slice(0, 12).includes(coinFilter) || coinFilter === ALL ? "" : coinFilter}
                  onChange={e => setCoinFilter(e.target.value || ALL)} aria-label={t("whales.moreCoins")}>
                  <option value="">{t("whales.moreCoins")}</option>
                  {coins.slice(12).map(c => <option key={c} value={c}>{c}</option>)}
                </select>
              )}
            </div>
            <div className="wh-seg" role="group" aria-label={t("whales.filterSide")}>
              {(["all", "long", "short"] as SideFilter[]).map(s => (
                <button type="button" key={s} className={`${sideFilter === s ? "on" : ""} wh-seg-${s}`} onClick={() => setSideFilter(s)}>{t(`whales.side.${s}`)}</button>
              ))}
            </div>
            {addrFilter && (
              <button type="button" className="wh-addr-chip" onClick={() => setAddrFilter(null)}>
                {t("whales.accountFilter", { name: names.get(addrFilter) ?? shortAddr(addrFilter) })} <span aria-hidden="true">×</span>
              </button>
            )}
          </div>

          <div className="wh-table" role="table" aria-label={t("whales.positionsTitle")}>
            <div className="wh-tr wh-th" role="row">
              <span role="columnheader" className="wh-c-addr">{t("whales.col.address")}</span>
              {cols.map(c => (
                <button type="button" role="columnheader" key={c.key} className={`wh-c-${c.key}${sort.key === c.key ? " on" : ""}`}
                  onClick={() => toggleSort(c.key)} aria-sort={sort.key === c.key ? (sort.dir === 1 ? "ascending" : "descending") : "none"}>
                  {c.label}{sort.key === c.key && <i aria-hidden="true">{sort.dir === 1 ? "▲" : "▼"}</i>}
                </button>
              ))}
            </div>
            {filtered.slice(0, shown).map((p, i) => (
              <div className="wh-tr" role="row" key={`${p.address}-${p.coin}-${i}`}>
                <span role="cell" className="wh-c-addr">
                  <button type="button" className="wh-addr" onClick={() => setAddrFilter(a => (a === p.address ? null : p.address))} title={p.address}>
                    {names.get(p.address) ?? shortAddr(p.address)}
                  </button>
                </span>
                <span role="cell" className="wh-c-coin"><b>{p.coin}</b></span>
                <span role="cell" className="wh-c-side"><span className={`wh-side wh-side--${p.side}`}>{t(`whales.side.${p.side}`)}</span></span>
                <span role="cell" className="wh-c-sizeUsd"><b>{fmtUsd(p.sizeUsd)}</b></span>
                <span role="cell" className="wh-c-entry" data-l={t("whales.col.entry")}>{fmtP(p.entry)}</span>
                <span role="cell" className="wh-c-mark" data-l={t("whales.col.mark")}>{fmtP(p.mark)}</span>
                <span role="cell" className="wh-c-liq" data-l={t("whales.col.liq")}>{fmtP(p.liq)}</span>
                <span role="cell" className={`wh-c-upnl ${pnlCls(p.upnl)}`}><b>{signedUsd(p.upnl)}</b></span>
                <span role="cell" className="wh-c-leverage" title={t(`whales.levType.${p.levType}`)}>{p.leverage ? `${p.leverage}×` : "—"}</span>
              </div>
            ))}
            {!filtered.length && <div className="wh-empty wh-empty--table">{t("whales.noMatch")}</div>}
          </div>
          {filtered.length > shown && (
            <button type="button" className="wh-more" onClick={() => setShown(n => n + PAGE)}>
              {t("whales.showMore", { count: Math.min(PAGE, filtered.length - shown) })}
            </button>
          )}
        </section>

        <section className="wh-card wh-liq-card">
          <div className="wh-card-head"><h3 className="wh-h">{t("whales.liqTitle")}</h3>
            <span className="wh-tag">{liqCoin}</span></div>
          <p className="wh-sub">{t("whales.liqSub")}</p>
          {!liqLevels.above.length && !liqLevels.below.length ? (
            <p className="wh-empty">{t("whales.liqNone", { coin: liqCoin })}</p>
          ) : (
            <>
              <div className="wh-liq-label wh-up">{t("whales.liqAbove")}</div>
              <ul className="wh-liqs">
                {liqLevels.above.map((r, i) => (
                  <li key={`a${i}`} className="wh-liq wh-liq--above">
                    <i className="wh-liq-depth" style={{ width: `${(r.sizeUsd / liqLevels.maxUsd) * 100}%` }} />
                    <span className="wh-liq-px">{fmtP(r.liq)}</span>
                    <span className="wh-liq-who">{names.get(r.address) ?? shortAddr(r.address)} · {r.leverage}×</span>
                    <span className="wh-liq-usd">{fmtUsd(r.sizeUsd)}</span>
                    <span className="wh-liq-dist">+{r.dist.toFixed(1)}%</span>
                  </li>
                ))}
                {!liqLevels.above.length && <li className="wh-empty">{t("whales.liqNoneSide")}</li>}
              </ul>
              <div className="wh-liq-mark">{t("whales.markLine", { coin: liqCoin, price: fmtP(liqLevels.mark) })}</div>
              <ul className="wh-liqs">
                {liqLevels.below.map((r, i) => (
                  <li key={`b${i}`} className="wh-liq wh-liq--below">
                    <i className="wh-liq-depth" style={{ width: `${(r.sizeUsd / liqLevels.maxUsd) * 100}%` }} />
                    <span className="wh-liq-px">{fmtP(r.liq)}</span>
                    <span className="wh-liq-who">{names.get(r.address) ?? shortAddr(r.address)} · {r.leverage}×</span>
                    <span className="wh-liq-usd">{fmtUsd(r.sizeUsd)}</span>
                    <span className="wh-liq-dist">{r.dist.toFixed(1)}%</span>
                  </li>
                ))}
                {!liqLevels.below.length && <li className="wh-empty">{t("whales.liqNoneSide")}</li>}
              </ul>
              <div className="wh-liq-label wh-down">{t("whales.liqBelow")}</div>
            </>
          )}
        </section>
      </div>

      {/* Accounts */}
      <section className="wh-accounts">
        <div className="wh-card-head"><h3 className="wh-h">{t("whales.accountsTitle")}</h3>
          <span className="wh-tag">{t("whales.accountsSub")}</span></div>
        <div className="wh-acc-grid">
          {accountCards.slice(0, allAccounts ? undefined : ACCOUNTS_SHOWN).map(a => (
            <button type="button" key={a.address} className={`wh-acc${addrFilter === a.address ? " on" : ""}`}
              onClick={() => setAddrFilter(x => (x === a.address ? null : a.address))} aria-pressed={addrFilter === a.address} title={a.address}>
              <span className="wh-acc-top">
                <span className="wh-acc-rank">#{a.rank}</span>
                <span className="wh-acc-name">{a.displayName || shortAddr(a.address)}</span>
                {a.displayName && <span className="wh-acc-addr">{shortAddr(a.address)}</span>}
              </span>
              <span className="wh-acc-val">{fmtUsd(a.accountValue)}<em>{t("whales.accountValue")}</em></span>
              <span className="wh-acc-pnl">
                <span><em>{t("whales.pnl.day")}</em><b className={pnlCls(a.dayPnl)}>{signedUsd(a.dayPnl)}</b></span>
                <span><em>{t("whales.pnl.week")}</em><b className={pnlCls(a.weekPnl)}>{signedUsd(a.weekPnl)}</b></span>
                <span><em>{t("whales.pnl.month")}</em><b className={pnlCls(a.monthPnl)}>{signedUsd(a.monthPnl)}</b></span>
              </span>
              <span className="wh-acc-foot">
                {!a.positionsOk ? t("whales.positionsUnavailable")
                  : a.n === 0 ? t("whales.noOpen")
                  : <>{t("whales.openCount", { count: a.n })} · <b className={a.net >= 0 ? "wh-up" : "wh-down"}>{t(a.net >= 0 ? "whales.netLong" : "whales.netShort", { usd: fmtUsd(Math.abs(a.net)) })}</b></>}
              </span>
            </button>
          ))}
        </div>
        {accountCards.length > ACCOUNTS_SHOWN && (
          <button type="button" className="wh-more" onClick={() => setAllAccounts(v => !v)}>
            {allAccounts ? t("whales.showFewer") : t("whales.showAll", { count: accountCards.length })}
          </button>
        )}
      </section>

      <p className="wh-disclaimer">{t("whales.disclaimer")}</p>
    </div>
  );
};

export default HyperliquidWhales;
