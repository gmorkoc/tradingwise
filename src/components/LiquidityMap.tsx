/* Liquidity Map — Liquidation Pools' "Map" view, styled like the classic
 * liquidity-map chart: navy panel, bold title with outlined coin and mode
 * boxes, camera button, thin three-tone stacked bars by price (shorts above
 * the price red → orange → yellow, longs below magenta → green → cyan), a
 * dotted teal price line and rotated price labels. One bar per price row
 * from the open pools at the latest candle; same estimates and $ sizing as
 * the heatmap — not real orders. */
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Lev, PoolData } from "../utils/liquidationClusters";

// Three tones per side, lowest leverage at the bottom of each stack.
const TIER: Record<Lev, 0 | 1 | 2> = { 10: 0, 25: 0, 50: 1, 100: 1, 125: 2, 200: 2 };
const ABOVE = ["#d32f2f", "#f77f0f", "#fde22e"] as const;
const BELOW = ["#ff1fe6", "#1df58c", "#29c3f6"] as const;
const PRICE_LINE = "#2ec4a4";
type Mode = "all" | "longs" | "shorts";

function niceStep(range: number, n: number): number {
  const raw = range / Math.max(1, n);
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const f = raw / mag;
  return (f < 1.5 ? 1 : f < 2.25 ? 2 : f < 3.5 ? 2.5 : f < 7.5 ? 5 : 10) * mag;
}

export function LiquidityMap({ pd, levs, k, mark, title, fmtAmt, numP }: {
  pd: PoolData;
  levs: Lev[];
  /** Pool units → $ (or % of all pools on non-crypto markets). */
  k: number;
  mark: number;
  title: string;
  fmtAmt: (v: number) => string;
  numP: (p: number) => string;
}) {
  const { t } = useTranslation();
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [hover, setHover] = useState<number | null>(null);
  const [mode, setMode] = useState<Mode>("all");
  const [menuOpen, setMenuOpen] = useState(false);
  const MODE_LABEL: Record<Mode, string> = {
    all: t("liqPools.map.liquidity"), longs: t("liqPools.map.longs"), shorts: t("liqPools.map.shorts"),
  };
  // Close the mode menu on an outside click or Escape.
  useEffect(() => {
    if (!menuOpen) return;
    const down = (e: PointerEvent) => { if (!(e.target as HTMLElement).closest(".lm-mode")) setMenuOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") setMenuOpen(false); };
    document.addEventListener("pointerdown", down);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("pointerdown", down); document.removeEventListener("keydown", key); };
  }, [menuOpen]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  // Per price row at the latest candle: amount per tone (0–2), and the total.
  const data = useMemo(() => {
    const col = pd.cols - 1, mul = isFinite(k) ? k : 1;
    const step = (pd.pMax - pd.pMin) / pd.rows;
    const rows = Array.from({ length: pd.rows }, (_, r) => {
      const tiers = [0, 0, 0];
      const byLev: Partial<Record<Lev, number>> = {};
      for (const lev of levs) {
        const v = (pd.perLev[lev]?.[col * pd.rows + r] ?? 0) * mul;
        tiers[TIER[lev]] += v; byLev[lev] = v;
      }
      const center = pd.pMin + (r + 0.5) * step;
      const above = !isFinite(mark) || center >= mark;
      const shown = mode === "all" || (mode === "shorts" ? above : !above);
      return { tiers, byLev, above, shown, total: tiers[0] + tiers[1] + tiers[2] };
    });
    const tots = rows.filter(x => x.shown).map(x => x.total).filter(v => v > 0).sort((a, b) => a - b);
    const max = tots.length ? Math.max(tots[Math.floor(tots.length * 0.995)] ?? 0, tots[tots.length - 1] * 0.35) : 0;
    return { rows, max, step };
  }, [pd, levs, k, mark, mode]);

  const PAD = { l: 58, r: 40, t: 96, b: 70 };

  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv || !size.w || !size.h) return;
    const dpr = window.devicePixelRatio || 1;
    cv.width = Math.round(size.w * dpr); cv.height = Math.round(size.h * dpr);
    cv.style.width = `${size.w}px`; cv.style.height = `${size.h}px`;
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size.w, size.h);
    // Always the navy panel (both app themes), like the reference chart.
    const ink = "#ffffff";
    const axis = "rgba(255,255,255,.22)";
    const x0 = PAD.l, x1 = size.w - PAD.r, y0 = PAD.t, y1 = size.h - PAD.b;
    const pw = x1 - x0, ph = y1 - y0;
    if (pw < 40 || ph < 40) return;
    const pToX = (p: number) => x0 + ((p - pd.pMin) / (pd.pMax - pd.pMin)) * pw;
    const yMax = data.max > 0 ? data.max * 1.04 : 1;
    const vToY = (v: number) => y1 - (v / yMax) * ph;

    // Faint lowercase "coinhintz" watermark, centred in the plot (user's choice).
    ctx.save();
    ctx.globalAlpha = 0.16;
    ctx.fillStyle = ink; ctx.textAlign = "center"; ctx.textBaseline = "middle";
    const wmSize = Math.max(28, Math.min(96, pw * 0.07));
    ctx.font = `600 ${wmSize}px Inter, system-ui, sans-serif`;
    ctx.fillText("coinhintz", x0 + pw / 2, y0 + ph / 2);
    ctx.restore();

    // Axes: thin left and bottom lines, a right edge line, y labels.
    ctx.strokeStyle = axis; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(x0 + 0.5, y0 - 24); ctx.lineTo(x0 + 0.5, y1 + 0.5); ctx.lineTo(x1 + 0.5, y1 + 0.5); ctx.lineTo(x1 + 0.5, y0 - 24); ctx.stroke();
    ctx.font = "500 11px Inter, system-ui, sans-serif"; ctx.fillStyle = ink; ctx.textAlign = "right"; ctx.textBaseline = "middle";
    const ys = niceStep(yMax, 7);
    for (let v = 0; v <= yMax; v += ys) {
      const y = Math.round(vToY(v)) + 0.5;
      ctx.fillText(v === 0 ? "0" : fmtAmt(v), x0 - 12, y);
      ctx.beginPath(); ctx.moveTo(x0 - 5, y); ctx.lineTo(x0, y); ctx.stroke();
    }
    // x: rotated price labels (45°, like the reference).
    const xs = niceStep(pd.pMax - pd.pMin, Math.max(4, Math.floor(pw / 78)));
    ctx.textAlign = "left"; ctx.textBaseline = "middle";
    for (let p = Math.ceil(pd.pMin / xs) * xs; p <= pd.pMax; p += xs) {
      const x = Math.round(pToX(p)) + 0.5;
      ctx.beginPath(); ctx.moveTo(x, y1); ctx.lineTo(x, y1 + 6); ctx.stroke();
      ctx.save(); ctx.translate(x - 3, y1 + 14); ctx.rotate(Math.PI / 4); ctx.fillText(`$${numP(p)}`, 0, 0); ctx.restore();
    }

    // Bars: one per price row, three tones stacked, no gaps.
    const bw = pw / pd.rows;
    for (let r = 0; r < pd.rows; r++) {
      const row = data.rows[r];
      if (!row.shown || row.total <= 0) continue;
      const pal = row.above ? ABOVE : BELOW;
      const x = x0 + r * bw;
      let acc = 0;
      for (let i = 0; i < 3; i++) {
        const v = row.tiers[i];
        if (v <= 0) continue;
        const yTop = vToY(Math.min(acc + v, yMax)), yBot = vToY(Math.min(acc, yMax));
        ctx.fillStyle = pal[i];
        ctx.fillRect(x, yTop, Math.max(0.9, bw + 0.15), Math.max(0.5, yBot - yTop));
        acc += v;
      }
    }

    if (hover != null) {
      ctx.fillStyle = "rgba(255,255,255,.1)";
      ctx.fillRect(x0 + hover * bw - 1, y0 - 24, bw + 2, y1 - y0 + 24);
    }

    // Current price: dotted teal line, its price in teal above.
    if (isFinite(mark) && mark >= pd.pMin && mark <= pd.pMax) {
      const x = Math.round(pToX(mark)) + 0.5;
      ctx.strokeStyle = PRICE_LINE; ctx.lineWidth = 1.4; ctx.setLineDash([2, 3]);
      ctx.beginPath(); ctx.moveTo(x, y0 - 4); ctx.lineTo(x, y1); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = PRICE_LINE; ctx.font = "500 12px Inter, system-ui, sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "bottom";
      ctx.fillText(`$${numP(mark)}`, x, y0 - 22);
    }
  }, [size, data, pd, mark, hover, fmtAmt, numP]);

  const onMove = (e: React.PointerEvent) => {
    const el = wrapRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const x = e.clientX - rect.left, y = e.clientY - rect.top;
    if (y < PAD.t - 30) { setHover(null); return; }
    const pw = size.w - PAD.l - PAD.r;
    const r = Math.floor(((x - PAD.l) / pw) * pd.rows);
    setHover(r >= 0 && r < pd.rows ? r : null);
  };

  // Camera: save the chart as a PNG (title drawn onto the copy).
  const snap = () => {
    const cv = canvasRef.current;
    if (!cv) return;
    const out = document.createElement("canvas");
    out.width = cv.width; out.height = cv.height;
    const c = out.getContext("2d");
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    c.fillStyle = "#1a2231"; c.fillRect(0, 0, out.width, out.height);
    c.drawImage(cv, 0, 0);
    c.scale(dpr, dpr); c.fillStyle = "#fff"; c.font = "700 14px Inter, system-ui, sans-serif"; c.textBaseline = "middle";
    c.fillText(title, 16, 34);
    const a = document.createElement("a");
    a.download = `${title.replace(/\s+/g, "-").toLowerCase()}.png`;
    a.href = out.toDataURL("image/png");
    a.click();
  };

  const hv = hover != null ? data.rows[hover] : null;
  const hvLo = hover != null ? pd.pMin + hover * data.step : 0;
  const tipLeft = hover != null ? PAD.l + ((hover + 0.5) / pd.rows) * (size.w - PAD.l - PAD.r) : 0;

  return (
    <div ref={wrapRef} className="lm" onPointerMove={onMove} onPointerLeave={() => setHover(null)}>
      <div className="lm-head">
        <b className="lm-title">{title}</b>
        <div className="lm-mode" onPointerMove={e => e.stopPropagation()}>
          <button type="button" className="lm-box lm-box--mode" aria-haspopup="listbox" aria-expanded={menuOpen}
            aria-label={t("liqPools.map.view")} onClick={() => setMenuOpen(o => !o)}>
            {MODE_LABEL[mode]}
            <svg width="8" height="12" viewBox="0 0 8 12" fill="currentColor" aria-hidden="true"><path d="M4 0l3.5 4.5h-7zM4 12l-3.5-4.5h7z" /></svg>
          </button>
          {menuOpen && (
            <div className="lm-menu" role="listbox">
              {(["all", "longs", "shorts"] as Mode[]).map(m => (
                <button key={m} type="button" role="option" aria-selected={m === mode}
                  className={`lm-menu-item${m === mode ? " is-active" : ""}`}
                  onClick={() => { setMode(m); setMenuOpen(false); }}>
                  {MODE_LABEL[m]}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
      <button type="button" className="lm-cam" onClick={snap} aria-label={t("liqPools.map.snapshot")} title={t("liqPools.map.snapshot")}>
        <svg width="15" height="13" viewBox="0 0 24 20" fill="currentColor" aria-hidden="true"><path d="M8.5 0L6.7 2.5H3A3 3 0 0 0 0 5.5V17a3 3 0 0 0 3 3h18a3 3 0 0 0 3-3V5.5a3 3 0 0 0-3-3h-3.7L15.5 0zM12 6a5 5 0 1 1 0 10 5 5 0 0 1 0-10zm0 2.4a2.6 2.6 0 1 0 0 5.2 2.6 2.6 0 0 0 0-5.2z" /></svg>
      </button>
      <canvas ref={canvasRef} className="lm-canvas" />
      {hv && hv.shown && hv.total > 0 && (
        <div className={`lm-tip${tipLeft > size.w * 0.6 ? " lm-tip--left" : ""}`} style={{ left: tipLeft }}>
          <div className="lm-tip-h">${numP(hvLo)} – ${numP(hvLo + data.step)}</div>
          <div className="lm-tip-side">{hv.above ? t("liqPools.map.shorts") : t("liqPools.map.longs")}</div>
          {[...levs].sort((a, b) => a - b).map(lev => (hv.byLev[lev] ?? 0) > 0 && (
            <div key={lev} className="lm-tip-row">
              <i style={{ background: (hv.above ? ABOVE : BELOW)[TIER[lev]] }} />{lev}×<b>{fmtAmt(hv.byLev[lev] ?? 0)}</b>
            </div>
          ))}
          <div className="lm-tip-row lm-tip-total">{t("liqPools.total")}<b>{fmtAmt(hv.total)}</b></div>
        </div>
      )}
    </div>
  );
}
