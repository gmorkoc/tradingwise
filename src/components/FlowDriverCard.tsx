import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useFlowDriver } from "../hooks/useFlowDriver";
import { coinglass } from "../services/coinglass";
import { buildPools, poolZones, type Lev, type PoolZone } from "../utils/liquidationClusters";
import type { DriverVerdict, DriverWindow, FlowDriver } from "../services/flowDriver";
import { HoverTip } from "./HoverTip";
import "../styles/FlowDriver.css";

// "Spot vs perps" — what is driving the move (services/flowDriver.ts).
// FlowDriverCard: the full card (High-Frequency Chart side panel).
// FlowDriverStat: one compact stat for the coin header's stats row.

const WINDOWS: DriverWindow[] = [15, 60, 240];
const winLabel = (w: DriverWindow) => (w === 15 ? "15m" : w === 60 ? "1h" : "4h");
const usd = (n: number) => {
  const a = Math.abs(n), s = n < 0 ? "−" : "+";
  return a >= 1e9 ? `${s}$${(a / 1e9).toFixed(2)}B` : a >= 1e6 ? `${s}$${(a / 1e6).toFixed(1)}M` : a >= 1e3 ? `${s}$${(a / 1e3).toFixed(0)}K` : `${s}$${a.toFixed(0)}`;
};
const pct = (n: number, d = 2) => `${n >= 0 ? "+" : ""}${n.toFixed(d)}%`;
export const verdictTone = (v: DriverVerdict) =>
  v === "spot" ? "spot" : v === "perps" || v.startsWith("build") ? "perps" : v === "squeeze_short" ? "up" : v === "squeeze_long" ? "down" : "neutral";

/** "What it means": one plain-language read of how the flows, open
 *  interest and price fit together — the likely intent and what would
 *  confirm or break it. Returns a `flowDriver.mean.*` key. */
export function takeawayKey(d: FlowDriver): string | null {
  const v = d.verdict;
  if (v === "quiet") return null;
  if (v === "squeeze_short" || v === "squeeze_long" || v.startsWith("build")) return v;
  const dir = Math.sign(d.priceChgPct) || 1, sfx = dir > 0 ? "Up" : "Down";
  const s = dir * d.spot.imb, p = dir * d.perp.imb, o = d.oiChgPct;
  // Perps volume is ~3–10× spot's, so a smaller one-sided share there is
  // already millions of dollars.
  const sWith = s > 0.03, sAgainst = s < -0.03, pWith = p > 0.02, pAgainst = p < -0.02;
  // Spot pushes, perps lean the other way while OI grows: new positions
  // betting against spot demand.
  if (sWith && pAgainst && o > 0.5) return `spotVsLev${sfx}`;
  if (sWith && pWith && o > 0.5) return `crowded${sfx}`;
  if (sWith && o <= 0.5) return `healthy${sfx}`;
  if (pWith && !sWith && o > 0.5) return `levOnly${sfx}`;
  if (sAgainst && pAgainst) return `noFollow${sfx}`;
  return "split";
}

/** Spot vs perps CVD, each on its own scale (their sizes differ ~10×). */
function CvdLines({ d }: { d: FlowDriver }) {
  const W = 260, H = 64, pad = 4;
  const s = d.series;
  if (s.length < 2) return null;
  const line = (vals: number[]) => {
    const lo = Math.min(0, ...vals), hi = Math.max(0, ...vals), span = hi - lo || 1;
    return vals.map((v, i) => `${(pad + (i / (vals.length - 1)) * (W - pad * 2)).toFixed(1)},${(pad + ((hi - v) / span) * (H - pad * 2)).toFixed(1)}`).join(" ");
  };
  return (
    <svg className="fd-lines" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
      <line x1={0} x2={W} y1={H / 2} y2={H / 2} className="fd-lines-mid" />
      <polyline points={line(s.map(p => p.perpCvd))} className="fd-line fd-line--perp" />
      <polyline points={line(s.map(p => p.spotCvd))} className="fd-line fd-line--spot" />
    </svg>
  );
}

/* Squeeze targets: the same liquidation-pool model as Liquidation Pools
 * (1h candles, 10–100×). During a short squeeze the shorts' liquidation
 * pockets ABOVE price are what the move needs to reach (and tends to run
 * to); the longs' pockets BELOW are where a fade would pull back to.
 * Long squeeze: mirrored. Amounts are scaled to USD with open interest. */
interface Target { price: number; pct: number; usd: number }
interface SqueezeTargets { next: Target | null; big: Target | null; back: Target | null; at: number }
const TARGET_REFRESH_MS = 20_000;
const POOL_LEVS: Lev[] = [10, 25, 50, 100];
function useSqueezeTargets(coin: string, side: "short" | "long" | null) {
  const [targets, setTargets] = useState<SqueezeTargets | null>(null);
  useEffect(() => {
    setTargets(null);
    if (!side) return;
    let dead = false;
    const run = async () => {
      try {
        const candles = await coinglass.getCandles(coin, "1h", 1500);
        if (dead || candles.length < 50) return;
        const mark = candles[candles.length - 1].close;
        const pd = buildPools(candles, POOL_LEVS, 300, 0.12);
        const col = pd.cols - 1;
        let lastSum = 0;
        for (let r = 0, b = col * pd.rows; r < pd.rows; r++) lastSum += pd.total[b + r];
        const oi = await coinglass.getOpenInterestUSD(coin, mark).catch(() => NaN);
        if (dead) return;
        const k = lastSum > 0 && isFinite(oi) ? (2 * oi) / lastSum : NaN;
        const zones = poolZones(pd, col, 0.12);
        const toT = (z: PoolZone | null): Target | null =>
          z ? { price: z.center, pct: ((z.center - mark) / mark) * 100, usd: isFinite(k) ? z.amount * k : NaN } : null;
        const near = (z: PoolZone) => Math.abs(z.center - mark) / mark <= 0.2;
        const up = zones.filter(z => z.lo > mark && near(z)).sort((a, b) => a.center - b.center);
        const down = zones.filter(z => z.hi < mark && near(z)).sort((a, b) => b.center - a.center);
        const ahead = side === "short" ? up : down, behind = side === "short" ? down : up;
        const biggest = (xs: PoolZone[]) => xs.reduce<PoolZone | null>((m, z) => (!m || z.amount > m.amount ? z : m), null);
        const bigAhead = biggest(ahead);
        // Next stop: the closest pocket that's at least a quarter of the biggest one.
        const next = bigAhead ? ahead.find(z => z.amount >= bigAhead.amount * 0.25) ?? bigAhead : null;
        const back = biggest(behind.slice(0, 3));
        setTargets({ next: toT(next), big: bigAhead && bigAhead !== next ? toT(bigAhead) : null, back: toT(back), at: Date.now() });
      } catch { /* keep whatever we had */ }
    };
    run();
    // Re-run while the squeeze lasts: the current hour's candle keeps
    // changing and a pocket that price trades through is gone.
    const id = window.setInterval(() => { if (document.visibilityState !== "hidden") run(); }, TARGET_REFRESH_MS);
    const onVis = () => { if (document.visibilityState === "visible") run(); };
    document.addEventListener("visibilitychange", onVis);
    return () => { dead = true; window.clearInterval(id); document.removeEventListener("visibilitychange", onVis); };
  }, [coin, side]);
  return targets;
}
const fmtPx = (p: number) => p >= 1000 ? p.toLocaleString("en-US", { maximumFractionDigits: 0 }) : p >= 1 ? p.toLocaleString("en-US", { maximumFractionDigits: 2 }) : p.toPrecision(4);
const fmtPctMove = (n: number) => `${n >= 0 ? "+" : "−"}${Math.abs(n).toFixed(1)}%`;

/** `livePrice`: the page's live trade price (High-Frequency Chart's stream).
 *  Distances to the squeeze targets are measured from it on every tick. */
export function FlowDriverCard({ coin, livePrice }: { coin: string; livePrice?: number }) {
  const { t } = useTranslation();
  const [win, setWin] = useState<DriverWindow>(60);
  const { data: d, error } = useFlowDriver(coin, win, 30_000);
  const sqSide = d?.verdict === "squeeze_short" ? "short" : d?.verdict === "squeeze_long" ? "long" : null;
  const rawTargets = useSqueezeTargets(coin, sqSide);
  // 1s clock for the "checked Xs ago" line.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!sqSide) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [sqSide]);
  // Live distances: re-measure each target from the latest trade price. A
  // target price has already traded through is dropped until the next recheck.
  const live = livePrice != null && isFinite(livePrice) && livePrice > 0 ? livePrice : d?.price ?? NaN;
  const targets: SqueezeTargets | null = rawTargets && isFinite(live) ? (() => {
    const re = (x: Target | null, ahead: boolean): Target | null => {
      if (!x) return null;
      const pct = ((x.price - live) / live) * 100;
      const passed = ahead ? (sqSide === "short" ? pct <= 0 : pct >= 0) : (sqSide === "short" ? pct >= 0 : pct <= 0);
      return passed ? null : { ...x, pct };
    };
    return { next: re(rawTargets.next, true), big: re(rawTargets.big, true), back: re(rawTargets.back, false), at: rawTargets.at };
  })() : rawTargets;
  const reached = !!rawTargets?.next && !targets?.next;
  const checkedAgo = Math.max(0, Math.round((now - Math.max(d?.at ?? 0, rawTargets?.at ?? 0)) / 1000));

  return (
    <section className="hf-card fd-card">
      <div className="hf-card-head">
        <h3 className="hf-h">{t("flowDriver.title")}</h3>
        <div className="fd-tabs" role="tablist" aria-label={t("flowDriver.window")}>
          {WINDOWS.map(w => (
            <button key={w} type="button" role="tab" aria-selected={win === w} className={win === w ? "on" : undefined} onClick={() => setWin(w)}>{winLabel(w)}</button>
          ))}
        </div>
      </div>
      {error ? (
        <p className="hf-sub">{t("flowDriver.unavailable", { coin })}</p>
      ) : !d ? (
        <p className="hf-sub">{t("flowDriver.loading")}</p>
      ) : (
        <>
          {/* Verdict: confidence ring + verdict, its one-line explanation under it. */}
          <div className={`fd-head2 fd-head2--${verdictTone(d.verdict)}`}>
            {d.verdict !== "quiet" && (
              <svg className="fd-ring" width="52" height="52" viewBox="0 0 52 52" role="img" aria-label={t("flowDriver.confidence", { pct: d.confidence })}>
                <circle cx="26" cy="26" r="21" fill="none" className="fd-ring-track" strokeWidth="5" />
                <circle cx="26" cy="26" r="21" fill="none" className="fd-ring-fill" strokeWidth="5" strokeLinecap="round"
                  strokeDasharray={`${(Math.max(0, Math.min(100, d.confidence)) / 100) * 131.9} 132`} transform="rotate(-90 26 26)" />
                <text x="26" y="30" textAnchor="middle">{d.confidence}</text>
              </svg>
            )}
            <div className="fd-head2-txt">
              <b>{t(`flowDriver.verdict.${d.verdict}`)}</b>
              <p className="fd-explain">{t(`flowDriver.explain.${d.verdict}`)}</p>
            </div>
          </div>
          {(() => {
            const k = takeawayKey(d);
            return k ? <p className="fd-mean">{t(`flowDriver.mean.${k}`)}</p> : null;
          })()}
          {sqSide && (d.squeeze || targets) && (() => {
            const sq = d.squeeze;
            const flushed = sq ? Math.round(sq.pct * 100) : null;
            const lvl = flushed == null ? "some" : flushed < 40 ? "lots" : flushed < 70 ? "some" : "little";
            const shortSide = sqSide === "short";
            // Fuel = the trapped side outnumbering the other.
            const crowded = sq?.ls != null && (shortSide ? sq.ls < 1 : sq.ls > 1);
            const abs = (n: number) => usd(n).replace(/^[+−]/, "");
            const tgt = (x: Target) => ({ price: fmtPx(x.price), pct: fmtPctMove(x.pct), usd: isFinite(x.usd) ? abs(x.usd) : "—" });
            // Prediction: run to the next pocket while there's fuel; once
            // it's mostly spent, the likelier path is a pullback.
            const spent = lvl === "little";
            const nx = targets?.next, bk = targets?.back;
            return (
              <div className={`fd-fuel fd-fuel--${lvl}`}>
                <div className="fd-fuel-head">
                  <span>{t("flowDriver.fuel.title")}</span>
                  {flushed != null && <b>{t(`flowDriver.fuel.level.${lvl}`)}</b>}
                </div>
                {sq && flushed != null && (
                  <>
                    <div className="fd-fuel-bar" aria-hidden="true"><i style={{ width: `${flushed}%` }} /></div>
                    <div className="fd-fuel-lbl">
                      <span>{t("flowDriver.fuel.flushed", { pct: flushed })}</span>
                      <span>{t("flowDriver.fuel.left", { pct: 100 - flushed })}</span>
                    </div>
                    <p className="fd-fuel-txt">{t("flowDriver.fuel.text", { hours: sq.hours, left: abs(sq.leftUsd) })}</p>
                    {sq.ls != null && (
                      <p className="fd-fuel-txt">
                        {t(`flowDriver.fuel.${shortSide ? "short" : "long"}${crowded ? "Crowded" : "Thin"}`, { ls: sq.ls.toFixed(2) })}
                      </p>
                    )}
                  </>
                )}
                {reached && rawTargets?.next && (
                  <p className="fd-target-hit">{t(`flowDriver.target.reached.${sqSide}`, { price: fmtPx(rawTargets.next.price) })}</p>
                )}
                {targets && (nx || bk) && (
                  <div className="fd-target">
                    {nx && (
                      <div className="fd-target-row">
                        <span>{t(`flowDriver.target.need.${sqSide}`)}</span>
                        <b className={shortSide ? "hf-up" : "hf-down"}>{fmtPctMove(nx.pct)} → ${fmtPx(nx.price)}</b>
                      </div>
                    )}
                    <p className="fd-target-call">
                      <span className="fd-target-tag">{t("flowDriver.target.headed")}</span>
                      {spent && bk
                        ? t(`flowDriver.target.fade.${sqSide}`, tgt(bk))
                        : nx
                          ? t(`flowDriver.target.run.${sqSide}`, tgt(nx))
                          : t(`flowDriver.target.clear.${sqSide}`)}
                    </p>
                    {!spent && targets.big && (
                      <p className="fd-fuel-txt">{t(`flowDriver.target.bigger.${sqSide}`, tgt(targets.big))}</p>
                    )}
                    {!spent && bk && (
                      <p className="fd-fuel-txt">{t(`flowDriver.target.fail.${sqSide}`, tgt(bk))}</p>
                    )}
                  </div>
                )}
                <p className="fd-fuel-live">
                  <i aria-hidden="true" />
                  {t("flowDriver.target.live", { s: checkedAgo })}
                </p>
                <p className="fd-fuel-note">{t("flowDriver.target.note")}</p>
              </div>
            );
          })()}
          <div className="fd-chart">
            <CvdLines d={d} />
            <div className="fd-legend">
              <span><i className="fd-key fd-key--spot" />{t("flowDriver.spotCvd")}</span>
              <span><i className="fd-key fd-key--perp" />{t("flowDriver.perpCvd")}</span>
            </div>
          </div>
          <dl className="fd-facts">
            <div><dt>{t("flowDriver.f.spotCvd")}</dt><dd className={d.spot.cvd >= 0 ? "fd-t-spot" : "hf-down"}>{usd(d.spot.cvd)}</dd></div>
            <div><dt>{t("flowDriver.f.perpCvd")}</dt><dd className={d.perp.cvd >= 0 ? "hf-up" : "hf-down"}>{usd(d.perp.cvd)}</dd></div>
            <div><dt>{t("flowDriver.f.oi")}</dt><dd>{pct(d.oiChgPct)}</dd></div>
            <div><dt>{t("flowDriver.f.price")}</dt><dd className={d.priceChgPct >= 0 ? "hf-up" : "hf-down"}>{pct(d.priceChgPct)}</dd></div>
            <div><dt>{t("flowDriver.f.funding")}</dt><dd>{d.funding != null ? `${(d.funding * 100).toFixed(4)}%` : "—"}</dd></div>
            <div><dt>{t("flowDriver.f.premium")}</dt><dd>{d.premiumPct != null ? pct(d.premiumPct, 3) : "—"}</dd></div>
          </dl>
          <details className="fd-whybox">
            <summary>{t("flowDriver.whyTitle", { count: d.reasons.length })}</summary>
            <ul className="fd-why">
              {d.reasons.map((r, i) => <li key={i}>{t(`flowDriver.why.${r.key}`, r.vars ?? {})}</li>)}
            </ul>
          </details>
          <p className="fd-note">{d.sources
            ? t("flowDriver.sourcesNote", { spot: d.sources.spot.join(" + "), perp: d.sources.perp.join(" + "), win: winLabel(win) })
            : t("flowDriver.note", { win: winLabel(win) })}</p>
        </>
      )}
    </section>
  );
}

/** Coin header stats row: "Move driver · Spot-led · 1h". */
export function FlowDriverStat({ coin }: { coin: string }) {
  const { t } = useTranslation();
  const { data: d, error } = useFlowDriver(coin, 60);
  if (error) return null;
  const tone = d ? verdictTone(d.verdict) : "neutral";
  const sig = tone === "spot" || tone === "up" ? "bull" : tone === "perps" || tone === "down" ? "bear" : "neutral";
  return (
    <HoverTip className="mch-stat fd-stat" text={d ? `${t(`flowDriver.explain.${d.verdict}`)} ${t("flowDriver.statTip")}` : t("flowDriver.statTip")}>
      <span className="mch-stat-label">{t("flowDriver.stat")}</span>
      <span className={`mch-stat-value fd-stat-v fd-stat-v--${tone}`}>{d ? t(`flowDriver.short.${d.verdict}`) : "—"}</span>
      {d && d.verdict !== "quiet" && (
        <span className={`mch-stat-signal mch-stat-signal--${sig}`}>{t("flowDriver.confShort", { pct: d.confidence })}</span>
      )}
    </HoverTip>
  );
}
