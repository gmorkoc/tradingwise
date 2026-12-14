import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { coinglass, type CandleDataPoint } from "../services/coinglass";
import { buildPools, poolZones, type Lev, type PoolData, type PoolZone } from "../utils/liquidationClusters";
import { useAuth } from "../contexts/AuthContext";
import { hasAccess } from "../services/supabase";

// Coin sidebar peek of Liquidation Pools (desktop): a mini version of the
// full page's chart — the same pool math (Binance 1h, 10–100× leverage,
// $ calibrated to open interest), the last few days of candles over the
// pool heatmap, with the biggest pocket above and below tagged.
// Liquidation Pools is a Pro page: signed-out / Free users see a blurred
// stand-in (no data is fetched) with a lock; tapping goes through the
// page's own gate (sign-in or upgrade promo) via onOpen.

const LEVS: Lev[] = [10, 25, 50, 100];
const ROWS = 300;
const PAD = 0.12;
const VIS = 96;    // candles shown (4 days of 1h)
const H = 190;     // canvas height (px)
const AXIS_W = 52;
const LEVELS = 24;
const STOPS: [number, [number, number, number]][] = [
  [0, [38, 22, 92]], [0.3, [49, 90, 214]], [0.55, [20, 184, 166]], [0.78, [132, 204, 22]], [1, [250, 204, 21]],
];
const RAMP = Array.from({ length: LEVELS + 1 }, (_, i) => {
  const f = i / LEVELS;
  let j = 0;
  while (j < STOPS.length - 2 && f > STOPS[j + 1][0]) j++;
  const [p0, c0] = STOPS[j], [p1, c1] = STOPS[j + 1];
  const u = Math.min(1, Math.max(0, (f - p0) / (p1 - p0)));
  const c = c0.map((v, k) => Math.round(v + (c1[k] - v) * u));
  return `rgba(${c[0]},${c[1]},${c[2]},${0.35 + 0.65 * f})`;
});

const fmtUsd = (v: number) => {
  if (!isFinite(v)) return "—";
  if (v >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `$${(v / 1e6).toFixed(v >= 1e8 ? 0 : 1)}M`;
  if (v >= 1e3) return `$${(v / 1e3).toFixed(0)}K`;
  return `$${v.toFixed(0)}`;
};
const numP = (p: number) => p.toLocaleString("en-US", { maximumFractionDigits: p >= 1000 ? 0 : p >= 50 ? 2 : p >= 1 ? 4 : 5 });

interface View { pd: PoolData; above: PoolZone | null; below: PoolZone | null; lastSum: number; maxVal: number }

export function LiqPoolsPeek({ coin, onOpen }: { coin: string; onOpen?: () => void }) {
  const { t } = useTranslation();
  const { user, tier } = useAuth();
  const unlocked = !!user && hasAccess(tier, "pro");
  const [candles, setCandles] = useState<CandleDataPoint[] | null>(null);
  const [oi, setOi] = useState(NaN);

  useEffect(() => {
    setCandles(null); setOi(NaN);
    if (!unlocked) return;
    let dead = false;
    const load = () => coinglass.getCandles(coin, "1h", 1500)
      .then(d => { if (!dead) setCandles(d); })
      .catch(() => { if (!dead) setCandles(prev => prev ?? []); });
    load();
    const id = window.setInterval(load, 60_000);
    return () => { dead = true; window.clearInterval(id); };
  }, [coin, unlocked]);

  const mark = candles && candles.length ? candles[candles.length - 1].close : NaN;
  const hasMark = isFinite(mark);
  useEffect(() => {
    if (!hasMark || !unlocked) return;
    let dead = false;
    coinglass.getOpenInterestUSD(coin, mark).then(v => { if (!dead && isFinite(v)) setOi(v); }).catch(() => {});
    return () => { dead = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coin, hasMark, unlocked]);

  const view: View | null = useMemo(() => {
    if (!candles || candles.length < 3 || !isFinite(mark)) return null;
    const pd = buildPools(candles, LEVS, ROWS, PAD);
    let lastSum = 0;
    for (let r = 0, b = (pd.cols - 1) * pd.rows; r < pd.rows; r++) lastSum += pd.total[b + r];
    const nz: number[] = [];
    for (let i = Math.max(0, (pd.cols - VIS) * pd.rows); i < pd.total.length; i += 3) if (pd.total[i] > 0) nz.push(pd.total[i]);
    nz.sort((a, b) => a - b);
    const maxVal = nz.length ? Math.max(nz[Math.floor(nz.length * 0.99)], nz[nz.length - 1] * 0.05) : 0;
    const zones = poolZones(pd, pd.cols - 1, 0.12);
    const big = (xs: PoolZone[]) => xs.reduce<PoolZone | null>((m, z) => (!m || z.amount > m.amount ? z : m), null);
    return { pd, lastSum, maxVal, above: big(zones.filter(z => z.lo > mark)), below: big(zones.filter(z => z.hi < mark)) };
  }, [candles, mark]);
  const k = view && view.lastSum > 0 && isFinite(oi) ? (2 * oi) / view.lastSum : NaN;

  /* ── Mini chart ──────────────────────────────────────────────────────── */
  const wrapRef = useRef<HTMLSpanElement>(null);
  const cvRef = useRef<HTMLCanvasElement>(null);
  const drawRef = useRef<() => void>(() => {});
  drawRef.current = () => {
    const cv = cvRef.current, wrap = wrapRef.current;
    if (!cv || !wrap || !view || !candles) return;
    const w = wrap.clientWidth;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(H * dpr); }
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#0b0e14";
    ctx.fillRect(0, 0, w, H);
    const { pd, maxVal, above, below } = view;
    const W = w - AXIS_W;
    const end = pd.cols, start = Math.max(0, end - VIS), n = end - start, cw = W / n;
    let lo = Infinity, hi = -Infinity;
    for (let i = start; i < end; i++) { lo = Math.min(lo, candles[i].low); hi = Math.max(hi, candles[i].high); }
    // Pull the biggest pockets into view when they're reasonably close.
    for (const z of [above, below]) if (z && Math.abs(z.center - mark) / mark < 0.3) { lo = Math.min(lo, z.lo); hi = Math.max(hi, z.hi); }
    const span = hi - lo || hi * 0.01;
    const vMin = lo - span * 0.12, vMax = hi + span * 0.12;
    const pToY = (p: number) => H - ((p - vMin) / (vMax - vMin)) * H;
    const step = (pd.pMax - pd.pMin) / pd.rows;

    // Pools — merged runs per row.
    if (maxVal > 0) {
      for (let r = 0; r < pd.rows; r++) {
        const pLo = pd.pMin + r * step, pHi = pLo + step;
        if (pHi < vMin || pLo > vMax) continue;
        const y0 = Math.floor(pToY(pHi)), y1 = Math.floor(pToY(pLo)), rh = Math.max(1, y1 - y0);
        let runQ = 0, runX = 0;
        for (let c = start; c <= end; c++) {
          let q = 0;
          if (c < end) {
            const raw = pd.total[c * pd.rows + r] / maxVal;
            if (raw > 0.04) q = Math.max(1, Math.min(LEVELS, Math.round(raw * LEVELS)));
          }
          if (q !== runQ) {
            const x = Math.floor((c - start) * cw);
            if (runQ > 0) { ctx.fillStyle = RAMP[runQ]; ctx.fillRect(runX, y0, x - runX, rh); }
            runQ = q; runX = x;
          }
        }
      }
    }

    // Candles
    const bw = Math.max(1, Math.min(5, cw * 0.6));
    for (let i = start; i < end; i++) {
      const c = candles[i], x = (i - start + 0.5) * cw, up = c.close >= c.open;
      ctx.strokeStyle = ctx.fillStyle = up ? "#26a69a" : "#ef5350";
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(Math.round(x) + 0.5, pToY(c.high)); ctx.lineTo(Math.round(x) + 0.5, pToY(c.low)); ctx.stroke();
      const yo = pToY(c.open), yc = pToY(c.close);
      ctx.fillRect(Math.round(x - bw / 2), Math.min(yo, yc), Math.max(1, Math.round(bw)), Math.max(1, Math.abs(yc - yo)));
    }

    // Biggest pockets: outlined bands + size label.
    ctx.font = "700 10px -apple-system,system-ui,sans-serif";
    for (const [z, rgb] of [[above, "34,197,94"], [below, "244,63,94"]] as const) {
      if (!z) continue;
      const yA = pToY(z.hi), yB = pToY(z.lo);
      if (yB < 0 || yA > H) continue;
      const yT = Math.max(0, yA), bh = Math.max(2, Math.min(H, yB) - yT);
      ctx.strokeStyle = `rgba(${rgb},0.9)`; ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]); ctx.strokeRect(0.5, Math.round(yT) + 0.5, W - 1, Math.round(bh)); ctx.setLineDash([]);
      if (isFinite(k)) {
        const txt = fmtUsd(z.amount * k), tw = ctx.measureText(txt).width + 10;
        const ly = Math.max(8, Math.min(H - 8, (yA + yB) / 2));
        ctx.fillStyle = `rgb(${rgb})`;
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(5, ly - 8, tw, 16, 8); else ctx.rect(5, ly - 8, tw, 16);
        ctx.fill();
        ctx.fillStyle = "#fff"; ctx.fillText(txt, 10, ly + 3.5);
      }
    }

    // Price line + axis
    const yM = pToY(mark);
    ctx.setLineDash([3, 3]); ctx.strokeStyle = "rgba(255,255,255,0.55)";
    ctx.beginPath(); ctx.moveTo(0, yM); ctx.lineTo(W, yM); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = "#0b0e14"; ctx.fillRect(W, 0, AXIS_W, H);
    ctx.fillStyle = "rgba(255,255,255,0.12)"; ctx.fillRect(W, 0, 1, H);
    ctx.font = "10px -apple-system,system-ui,sans-serif"; ctx.fillStyle = "rgba(255,255,255,0.5)";
    for (let i = 1; i <= 3; i++) {
      const p = vMin + ((vMax - vMin) * i) / 4, y = pToY(p);
      if (Math.abs(y - yM) < 14) continue;
      ctx.fillText(numP(p), W + 5, y + 3.5);
    }
    const tagY = Math.max(8, Math.min(H - 8, yM));
    ctx.fillStyle = "#e5e7eb";
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(W + 2, tagY - 8, AXIS_W - 4, 16, 4); else ctx.rect(W + 2, tagY - 8, AXIS_W - 4, 16);
    ctx.fill();
    ctx.fillStyle = "#0b0e14"; ctx.font = "700 10px -apple-system,system-ui,sans-serif";
    ctx.fillText(numP(mark), W + 5, tagY + 3.5);
  };
  useEffect(() => { drawRef.current(); });
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const ro = new ResizeObserver(() => drawRef.current());
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [unlocked, !!view]);

  if (unlocked && candles && !view) return null; // no data for this coin

  const dist = (p: number) => ((p - mark) / mark) * 100;
  return (
    <button type="button" className={`cip-lp${unlocked ? "" : " cip-lp--locked"}`} onClick={onOpen} disabled={!onOpen} aria-label={t("coinInfo.lpOpenAria", { coin })}>
      <span className="cip-lp-head">
        <span className="cip-lp-title">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 2.7c3.5 4 6 7.3 6 10.3a6 6 0 0 1-12 0c0-3 2.5-6.3 6-10.3z" /></svg>
          {t("coinInfo.lpTitle")}
          {!unlocked && <span className="cip-lp-pro">PRO</span>}
        </span>
        {onOpen && unlocked && <span className="cip-lp-open">{t("coinInfo.lpOpen")} ›</span>}
      </span>

      {unlocked ? (
        <>
          <span className="cip-lp-chart" ref={wrapRef}>
            {view ? <canvas ref={cvRef} className="cip-lp-cv" style={{ height: H }} /> : <span className="cip-lp-skel" style={{ height: H }} />}
            {view && <span className="cip-lp-live" style={{ right: AXIS_W + 6 }}><i />{t("coinInfo.lpLive")}</span>}
          </span>
          {view && (view.above || view.below) && (
            <span className="cip-lp-sum">
              {view.above && (
                <span className="cip-lp-pk cip-lp-pk--up">
                  <span>{t("coinInfo.lpAbove")}</span>
                  <b>${numP(view.above.center)} <em>+{dist(view.above.center).toFixed(1)}%</em></b>
                  {isFinite(k) && <small>{fmtUsd(view.above.amount * k)}</small>}
                </span>
              )}
              {view.below && (
                <span className="cip-lp-pk cip-lp-pk--down">
                  <span>{t("coinInfo.lpBelow")}</span>
                  <b>${numP(view.below.center)} <em>{dist(view.below.center).toFixed(1)}%</em></b>
                  {isFinite(k) && <small>{fmtUsd(view.below.amount * k)}</small>}
                </span>
              )}
            </span>
          )}
        </>
      ) : (
        // Stand-in art only — no real data for locked users.
        <span className="cip-lp-chart cip-lp-fake" style={{ height: H }} aria-hidden="true">
          <span className="cip-lp-lock">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><rect x="4" y="11" width="16" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></svg>
            <b>{user ? t("coinInfo.lpUpgrade", { coin }) : t("coinInfo.lpSignIn", { coin })}</b>
            <em>{user ? t("coinInfo.lpUpgradeCta") : t("coinInfo.lpSignInCta")}</em>
          </span>
        </span>
      )}
    </button>
  );
}
