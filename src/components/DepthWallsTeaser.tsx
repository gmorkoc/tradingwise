/* Signed-out teaser for the Advance Chart's order-book walls (DepthWalls,
 * signed-in only). Faint blurred sell (red, above) and buy (teal, below)
 * bars hang off the price scale where the real walls would be drawn, with a
 * small card to sign up or log in. Purely decorative bars: no order-book
 * data is loaded or shown to guests. Light nudge — it can be closed for the
 * rest of the session. */
import { useEffect, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import type { IChartApi } from "lightweight-charts";

const DISMISS_KEY = "depthTeaserClosed";
// Bar lengths (share of the strip) and heights (% of the plot), sells first.
const SELLS = [[0.55, 16], [0.9, 23], [0.4, 30], [0.7, 37]] as const;
const BUYS = [[0.65, 62], [0.35, 69], [1, 76], [0.5, 83]] as const;

export function DepthWallsTeaser({ chartRef, hostRef, isDark }: {
  chartRef: RefObject<IChartApi | null>;
  hostRef: RefObject<HTMLDivElement | null>;
  isDark: boolean;
}) {
  const { t } = useTranslation();
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [scaleW, setScaleW] = useState(64);
  const [axisH, setAxisH] = useState(28);
  const [closed, setClosed] = useState(() => {
    try { return sessionStorage.getItem(DISMISS_KEY) === "1"; } catch { return false; }
  });

  // Track the price scale's width and the time axis' height so the bars sit
  // right against the scale, inside the plot.
  useEffect(() => {
    setHost(hostRef.current);
    const read = () => {
      const chart = chartRef.current;
      if (!chart) return;
      try { setScaleW(chart.priceScale("right").width() || 64); } catch { /* not ready */ }
      try { setAxisH(chart.timeScale().height() || 28); } catch { /* not ready */ }
    };
    read();
    const id = window.setInterval(read, 1000);
    return () => window.clearInterval(id);
  }, [chartRef, hostRef]);

  if (!host || closed) return null;
  const open = (view: "signup" | "login") =>
    window.dispatchEvent(new CustomEvent("open-auth", { detail: { view } }));
  const close = () => {
    setClosed(true);
    try { sessionStorage.setItem(DISMISS_KEY, "1"); } catch { /* private mode */ }
  };

  return createPortal(
    <div
      className={`dwt${isDark ? "" : " dwt--light"}`}
      style={{ right: scaleW, bottom: axisH }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="dwt-bars" aria-hidden="true">
        {SELLS.map(([len, top], i) => <i key={`s${i}`} className="dwt-bar dwt-bar--sell" style={{ top: `${top}%`, width: `${len * 100}%` }} />)}
        {BUYS.map(([len, top], i) => <i key={`b${i}`} className="dwt-bar dwt-bar--buy" style={{ top: `${top}%`, width: `${len * 100}%` }} />)}
      </div>
      <div className="dwt-card" role="group" aria-label={t("priceChart.wallsTeaser.title")}>
        <button type="button" className="dwt-close" onClick={close} aria-label={t("priceChart.wallsTeaser.close")}>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
        </button>
        <span className="dwt-ic" aria-hidden="true">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><rect x="4" y="11" width="16" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></svg>
        </span>
        <b className="dwt-title">{t("priceChart.wallsTeaser.title")}</b>
        <span className="dwt-body">{t("priceChart.wallsTeaser.body")}</span>
        <button type="button" className="dwt-cta" onClick={() => open("signup")}>{t("priceChart.wallsTeaser.signup")}</button>
        <span className="dwt-or" aria-hidden="true">{t("priceChart.wallsTeaser.or")}</span>
        <button type="button" className="dwt-login" onClick={() => open("login")}>{t("priceChart.wallsTeaser.login")}</button>
      </div>
    </div>,
    host,
  );
}
