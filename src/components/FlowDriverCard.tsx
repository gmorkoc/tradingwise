import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useFlowDriver } from "../hooks/useFlowDriver";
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
  v === "spot" ? "spot" : v === "perps" ? "perps" : v === "squeeze_short" ? "up" : v === "squeeze_long" ? "down" : "neutral";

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

export function FlowDriverCard({ coin }: { coin: string }) {
  const { t } = useTranslation();
  const [win, setWin] = useState<DriverWindow>(60);
  const { data: d, error } = useFlowDriver(coin, win);
  const spotPct = d ? Math.round(d.spotShare * 100) : 50;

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
          <div className={`fd-verdict fd-verdict--${verdictTone(d.verdict)}`}>
            <b>{t(`flowDriver.verdict.${d.verdict}`)}</b>
            {d.verdict !== "quiet" && <span>{t("flowDriver.confidence", { pct: d.confidence })}</span>}
          </div>
          <p className="fd-explain">{t(`flowDriver.explain.${d.verdict}`)}</p>
          {d.verdict !== "quiet" && (
            <>
              <div className="fd-share" aria-hidden="true"><i style={{ width: `${spotPct}%` }} /></div>
              <div className="fd-share-lbl">
                <span className="fd-c-spot">{t("flowDriver.spot")} {spotPct}%</span>
                <span className="fd-c-perp">{t("flowDriver.perps")} {100 - spotPct}%</span>
              </div>
            </>
          )}
          <div className="fd-chart">
            <CvdLines d={d} />
            <div className="fd-legend">
              <span><i className="fd-key fd-key--spot" />{t("flowDriver.spotCvd")}</span>
              <span><i className="fd-key fd-key--perp" />{t("flowDriver.perpCvd")}</span>
            </div>
          </div>
          <dl className="fd-facts">
            <div><dt>{t("flowDriver.f.price")}</dt><dd className={d.priceChgPct >= 0 ? "hf-up" : "hf-down"}>{pct(d.priceChgPct)}</dd></div>
            <div><dt>{t("flowDriver.f.oi")}</dt><dd className={d.oiChgPct >= 0 ? "hf-up" : "hf-down"}>{pct(d.oiChgPct)}</dd></div>
            <div><dt>{t("flowDriver.f.spotCvd")}</dt><dd className={d.spot.cvd >= 0 ? "hf-up" : "hf-down"}>{usd(d.spot.cvd)}</dd></div>
            <div><dt>{t("flowDriver.f.perpCvd")}</dt><dd className={d.perp.cvd >= 0 ? "hf-up" : "hf-down"}>{usd(d.perp.cvd)}</dd></div>
            <div><dt>{t("flowDriver.f.funding")}</dt><dd>{d.funding != null ? `${(d.funding * 100).toFixed(4)}%` : "—"}</dd></div>
            <div><dt>{t("flowDriver.f.premium")}</dt><dd>{d.premiumPct != null ? pct(d.premiumPct, 3) : "—"}</dd></div>
          </dl>
          <ul className="fd-why">
            {d.reasons.map((r, i) => <li key={i}>{t(`flowDriver.why.${r.key}`, r.vars ?? {})}</li>)}
          </ul>
          <p className="fd-note">{t("flowDriver.note", { win: winLabel(win) })}</p>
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
