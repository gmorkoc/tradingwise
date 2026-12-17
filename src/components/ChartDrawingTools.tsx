import { useState, useRef, useCallback, useEffect, forwardRef, useImperativeHandle } from 'react';
import ReactDOM from 'react-dom';
import { useTranslation } from 'react-i18next';
import type { IChartApi } from 'lightweight-charts';
import type { CandleDataPoint } from '../services/coinglass';
import '../styles/ChartDrawingTools.css';

export type DrawingTool =
  | 'cursor' | 'brush' | 'trendline' | 'hline' | 'vline'
  | 'rect' | 'fib' | 'zone' | 'text' | 'eraser';

interface ChartPt { price: number; time: number }
interface ScreenPt { x: number; y: number }

interface Drawing {
  id: string;
  type: DrawingTool;
  pts: ChartPt[];
  // brush: pts stores normalized {time:nx, price:ny} — no chart API conversion
  isBrushNorm?: boolean;
  text?: string;
  color: string;
}

export type { Drawing };

interface Props {
  chartRef: React.RefObject<IChartApi | null>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  seriesRef: React.RefObject<any>;
  containerRef: React.RefObject<HTMLDivElement | null>;
  candlesRef: React.RefObject<CandleDataPoint[]>;
  visible: boolean;
  /** Persist drawings across fullscreen toggle — pass a stable ref from parent */
  persistRef?: React.MutableRefObject<Drawing[]>;
  /** Fired when a freeform "zone" is drawn, with the candles that fall inside it */
  onZoneComplete?: (drawing: Drawing, candles: CandleDataPoint[]) => void;
  /** Advance Price Chart page, mobile — Save/Reset moved here (top of
   * the toolbox) from the dock's segmented control, so they're reachable
   * right where the user is already drawing/working instead of a
   * separate control elsewhere. Omitted everywhere else, where Save/
   * Reset still live in their original spots. */
  onSave?: () => void;
  onReset?: () => void;
  /** Reference-match (TradingView desktop chart, Advance Chart page only)
   * — the toolbar anchors to the chart area's own top instead of being
   * vertically centered, and its background panel stretches the full
   * viewport height (CSS, via .cdt-toolbar--full-rail) instead of
   * hugging just the button stack. Omitted everywhere else, which keeps
   * the original centered floating-card look. */
  fullHeightRail?: boolean;
  /** Anchor the rail this many px below the chart's top instead of
   *  centering it (keeps it clear of an overlay header, e.g. the Advance
   *  chart's Back / coin name / price block). Scrolls if it can't fit. */
  topOffset?: number;
  /** Render the rail + drawing canvas INSIDE the chart's container
   *  (absolute, clipped by it) instead of fixed over the whole page — so
   *  they can never float over the sidebar/header when the chart is
   *  scrolled or partly covered. */
  contained?: boolean;
  /** Render only the drawing layer (no tool rail / magnet badge) — used
      while drawing or showing an "Explain Zone" zone outside draw mode. */
  hideToolbar?: boolean;
}

export interface ChartDrawingToolsHandle {
  /** Switch into zone-draw mode so the next drag on the chart draws a zone */
  activateZoneTool: () => void;
  /** Remove all zone drawings */
  clearZoneTool: () => void;
  /** Leave zone-draw mode without drawing (back to the cursor) */
  cancelZoneTool: () => void;
}

const TOOL_CLICKS: Record<DrawingTool, number> = {
  cursor: 0, brush: 0, trendline: 2, hline: 1, vline: 1,
  rect: 2, fib: 2, zone: 0, text: 1, eraser: 0,
};

const MIN_BRUSH_PX = 4; // skip points closer than this — keeps stroke counts sane

// ── Zone helpers ─────────────────────────────────────────────────────────────
// Exported so the parent chart can filter candles against a drawn zone polygon.

function pointInPolygon(x: number, y: number, poly: { x: number; y: number }[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x, yi = poly[i].y;
    const xj = poly[j].x, yj = poly[j].y;
    const intersects = ((yi > y) !== (yj > y)) &&
      (x < (xj - xi) * (y - yi) / (yj - yi) + xi);
    if (intersects) inside = !inside;
  }
  return inside;
}

// Interpolated samples along a candle's high-low range, beyond the 4 OHLC
// points — a tight, hand-drawn (touch) zone commonly crosses a wick without
// its boundary ever landing exactly on open/high/low/close, which would
// otherwise undercount candles that are clearly inside the drawn shape.
const WICK_SAMPLES = 8;

export function getCandlesInZone(candles: CandleDataPoint[], pts: ChartPt[]): CandleDataPoint[] {
  if (pts.length < 3) return [];
  const poly = pts.map(p => ({ x: p.time, y: p.price }));
  const minT = Math.min(...pts.map(p => p.time));
  const maxT = Math.max(...pts.map(p => p.time));
  const minP = Math.min(...pts.map(p => p.price));
  const maxP = Math.max(...pts.map(p => p.price));

  return candles.filter(c => {
    const t = c.time as number;
    if (t < minT || t > maxT) return false;
    if (c.high < minP || c.low > maxP) return false;
    if (
      pointInPolygon(t, c.open, poly) ||
      pointInPolygon(t, c.high, poly) ||
      pointInPolygon(t, c.low, poly) ||
      pointInPolygon(t, c.close, poly)
    ) return true;
    for (let i = 1; i < WICK_SAMPLES; i++) {
      const price = c.low + ((c.high - c.low) * i) / WICK_SAMPLES;
      if (pointInPolygon(t, price, poly)) return true;
    }
    return false;
  });
}

const FIB_LEVELS = [
  { r: 0,     l: '0',     c: 'rgba(251,191,36,0.9)'  },
  { r: 0.236, l: '0.236', c: 'rgba(167,139,250,0.9)' },
  { r: 0.382, l: '0.382', c: 'rgba(52,211,153,0.9)'  },
  { r: 0.5,   l: '0.5',   c: 'rgba(251,113,133,0.9)' },
  { r: 0.618, l: '0.618', c: 'rgba(56,189,248,0.9)'  },
  { r: 0.786, l: '0.786', c: 'rgba(249,115,22,0.9)'  },
  { r: 1,     l: '1',     c: 'rgba(251,191,36,0.9)'  },
];

// ── Icons ────────────────────────────────────────────────────────────────────

function Icon({ d, stroke = false }: { d: string; stroke?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16"
      fill={stroke ? 'none' : 'currentColor'}
      stroke={stroke ? 'currentColor' : 'none'}
      strokeWidth={stroke ? 2 : 0}
      strokeLinecap="round" strokeLinejoin="round"
      style={{ display: 'block', color: 'inherit' }}
    >
      <path d={d} />
    </svg>
  );
}
function IconMulti({ children }: { children: React.ReactNode }) {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16"
      fill="none" stroke="currentColor" strokeWidth="2"
      strokeLinecap="round" strokeLinejoin="round"
      style={{ display: 'block', color: 'inherit' }}
    >
      {children}
    </svg>
  );
}

const TOOL_LIST: { id: DrawingTool; label: string; icon: JSX.Element }[] = [
  { id: 'cursor',    label: 'Cursor',       icon: <Icon d="M4 2l16 10-7.5 2L9 22z" /> },
  { id: 'brush',     label: 'Free Brush',
    icon: <IconMulti>
      <path d="M12 19c0 1.1-.9 2-2 2s-2-.9-2-2 2-4 2-4 2 2.9 2 4z" fill="currentColor" stroke="none"/>
      <path d="M9.5 12.5L3 6l3-3 13 7-9.5 2.5z"/>
    </IconMulti>,
  },
  { id: 'trendline', label: 'Trend Line',
    icon: <IconMulti>
      <line x1="4" y1="20" x2="20" y2="4"/>
      <circle cx="4" cy="20" r="2" fill="currentColor" stroke="none"/>
      <circle cx="20" cy="4" r="2" fill="currentColor" stroke="none"/>
    </IconMulti>,
  },
  { id: 'hline',  label: 'Horizontal Line',
    icon: <IconMulti><line x1="2" y1="12" x2="22" y2="12"/><circle cx="12" cy="12" r="2.5" fill="currentColor" stroke="none"/></IconMulti>,
  },
  { id: 'vline',  label: 'Vertical Line',
    icon: <IconMulti><line x1="12" y1="2" x2="12" y2="22"/><circle cx="12" cy="12" r="2.5" fill="currentColor" stroke="none"/></IconMulti>,
  },
  { id: 'rect',   label: 'Rectangle',   icon: <IconMulti><rect x="3" y="6" width="18" height="12" rx="1"/></IconMulti> },
  { id: 'fib',    label: 'Fibonacci',
    icon: <IconMulti>
      <line x1="2" y1="4"  x2="22" y2="4"/>
      <line x1="2" y1="9"  x2="22" y2="9"/>
      <line x1="2" y1="12" x2="22" y2="12"/>
      <line x1="2" y1="15" x2="22" y2="15"/>
      <line x1="2" y1="20" x2="22" y2="20"/>
    </IconMulti>,
  },
  { id: 'text',   label: 'Text',    icon: <Icon d="M5 4v3h5.5v12h3V7H19V4z" /> },
  { id: 'eraser', label: 'Eraser',
    icon: <IconMulti><path d="M20 20H7L3 16l11-11 7 7-1 8z"/><line x1="6" y1="14" x2="14" y2="6"/></IconMulti>,
  },
];

const MAGNET_ICON = <IconMulti>
  <path d="M6 2v8a6 6 0 0012 0V2"/><line x1="3" y1="2" x2="9" y2="2"/><line x1="15" y1="2" x2="21" y2="2"/>
</IconMulti>;
const TRASH_ICON = <IconMulti>
  <polyline points="3 6 5 6 21 6"/>
  <path d="M19 6l-1 14H6L5 6"/>
  <line x1="10" y1="11" x2="10" y2="17"/>
  <line x1="14" y1="11" x2="14" y2="17"/>
  <path d="M9 6V4h6v2"/>
</IconMulti>;

// ── Component ────────────────────────────────────────────────────────────────

export const ChartDrawingTools = forwardRef<ChartDrawingToolsHandle, Props>(function ChartDrawingTools(
  { chartRef, seriesRef, containerRef, candlesRef, visible, persistRef, onZoneComplete, onSave, onReset, fullHeightRail, topOffset, contained, hideToolbar }: Props,
  ref,
) {
  const { t } = useTranslation();
  const [tool, setTool]         = useState<DrawingTool>('cursor');
  const [magnet, setMagnet]     = useState(false);
  const [drawings, setDrawings] = useState<Drawing[]>(() => persistRef?.current ?? []);
  const [pendingPts, setPendingPts] = useState<ChartPt[]>([]);
  const [chartRect, setChartRect]   = useState<{ top: number; left: number; width: number; height: number } | null>(null);

  const canvasRef        = useRef<HTMLCanvasElement | null>(null);
  // The canvas element itself, as state: it can be re-created (e.g. once
  // the `contained` portal host becomes available), and the native touch
  // listeners below must follow the live element — on iOS a stale canvas
  // meant zone/brush/line touches went nowhere.
  const [canvasEl, setCanvasEl] = useState<HTMLCanvasElement | null>(null);
  const setCanvasRef = useCallback((el: HTMLCanvasElement | null) => {
    canvasRef.current = el;
    setCanvasEl(el);
  }, []);
  const drawingsRef      = useRef<Drawing[]>([]);
  const pendingRef       = useRef<ChartPt[]>([]);
  const mousePosRef      = useRef<ScreenPt | null>(null);
  const toolRef          = useRef<DrawingTool>('cursor');
  const magnetRef        = useRef(false);
  const rafRef           = useRef<number>(0);
  const chartRectRef     = useRef<typeof chartRect>(null);
  const rectRafRef       = useRef<number>(0);
  // Brush: accumulate raw screen pixels during drag — no chart API calls per frame
  const brushActiveRef   = useRef(false);
  const brushScreenRef   = useRef<ScreenPt[]>([]); // screen-space live buffer
  // Zone: same screen-space drag buffer as brush, but committed as a closed polygon
  const zoneActiveRef    = useRef(false);
  const zoneScreenRef    = useRef<ScreenPt[]>([]);
  const handlePointRef   = useRef<((sx: number, sy: number) => void) | null>(null);
  const onZoneCompleteRef = useRef(onZoneComplete);
  useEffect(() => { onZoneCompleteRef.current = onZoneComplete; }, [onZoneComplete]);

  useEffect(() => {
    drawingsRef.current = drawings;
    if (persistRef) persistRef.current = drawings;
  }, [drawings, persistRef]);
  useEffect(() => { pendingRef.current  = pendingPts; }, [pendingPts]);
  useEffect(() => { toolRef.current     = tool;       }, [tool]);
  useEffect(() => { magnetRef.current   = magnet;     }, [magnet]);

  // ── Track chart rect (RAF-throttled) ─────────────────────────────────────

  const updateRect = useCallback(() => {
    const el = containerRef.current; if (!el) return;
    const r = el.getBoundingClientRect();
    const prev = chartRectRef.current;
    if (prev && prev.top === r.top && prev.left === r.left && prev.width === r.width && prev.height === r.height) return;
    const next = { top: r.top, left: r.left, width: r.width, height: r.height };
    chartRectRef.current = next;
    setChartRect(next);
  }, [containerRef]);

  const scheduleRectUpdate = useCallback(() => {
    cancelAnimationFrame(rectRafRef.current);
    rectRafRef.current = requestAnimationFrame(updateRect);
  }, [updateRect]);

  useEffect(() => {
    if (!visible) return;
    updateRect();
    const ro = new ResizeObserver(scheduleRectUpdate);
    const el = containerRef.current;
    if (el) ro.observe(el);
    window.addEventListener('scroll', scheduleRectUpdate, true);
    window.addEventListener('resize', scheduleRectUpdate);
    // The chart can MOVE without changing size (rows above it appear,
    // the menu or layout switches on rotation) — ResizeObserver misses
    // that, leaving the rail stuck mid-chart. Re-check cheaply; updateRect
    // only re-renders when the rect actually changed.
    const poll = window.setInterval(updateRect, 500);
    return () => {
      window.clearInterval(poll);
      ro.disconnect();
      window.removeEventListener('scroll', scheduleRectUpdate, true);
      window.removeEventListener('resize', scheduleRectUpdate);
      cancelAnimationFrame(rectRafRef.current);
    };
  }, [containerRef, updateRect, scheduleRectUpdate, visible]);

  // ── Coordinate helpers ────────────────────────────────────────────────────

  const toScreen = useCallback((pt: ChartPt): ScreenPt | null => {
    const chart = chartRef.current; const series = seriesRef.current;
    if (!chart || !series) return null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const x = chart.timeScale().timeToCoordinate(pt.time as any);
    const y = series.priceToCoordinate(pt.price);
    if (x === null || y === null) return null;
    return { x, y };
  }, [chartRef, seriesRef]);

  const toChart = useCallback((sx: number, sy: number): ChartPt | null => {
    const chart = chartRef.current; const series = seriesRef.current;
    if (!chart || !series) return null;
    const time  = chart.timeScale().coordinateToTime(sx);
    const price = series.coordinateToPrice(sy);
    if (time === null || price === null) return null;
    return { price, time: time as number };
  }, [chartRef, seriesRef]);

  const magnetSnap = useCallback((pt: ChartPt): ChartPt => {
    if (!magnetRef.current) return pt;
    const candles = candlesRef.current;
    if (!candles?.length) return pt;
    let nearest = candles[0];
    let minD = Math.abs((candles[0].time as number) - pt.time);
    for (const c of candles) {
      const d = Math.abs((c.time as number) - pt.time);
      if (d < minD) { minD = d; nearest = c; }
    }
    const ohlc = [nearest.open, nearest.high, nearest.low, nearest.close];
    let snap = ohlc[0]; let minPD = Math.abs(ohlc[0] - pt.price);
    for (const p of ohlc) { const d = Math.abs(p - pt.price); if (d < minPD) { minPD = d; snap = p; } }
    return { price: snap, time: nearest.time as number };
  }, [candlesRef]);

  // ── Commit brush: store as normalized 0-1 coords — no chart API calls ───

  const commitBrush = useCallback(() => {
    brushActiveRef.current = false;
    const raw = brushScreenRef.current;
    brushScreenRef.current = [];
    if (raw.length < 2) return;

    const rect = chartRectRef.current;
    const w = rect?.width  || 1;
    const h = rect?.height || 1;

    // Distance-throttle
    const kept: ScreenPt[] = [raw[0]];
    for (let i = 1; i < raw.length; i++) {
      const prev = kept[kept.length - 1];
      if (Math.hypot(raw[i].x - prev.x, raw[i].y - prev.y) >= MIN_BRUSH_PX) kept.push(raw[i]);
    }
    if (kept.length < 2) return;

    // Store as normalized {time: nx, price: ny} — always succeeds, no chart API needed
    const pts = kept.map(p => ({ time: p.x / w, price: p.y / h }));
    setDrawings(prev => [...prev, { id: Date.now().toString(), type: 'brush', isBrushNorm: true, pts, color: '#38bdf8' }]);
  }, []);

  // ── Commit zone: closed freeform region, resolved to real time/price so
  // candles falling inside it can be looked up ──────────────────────────────

  const commitZone = useCallback(() => {
    zoneActiveRef.current = false;
    const raw = zoneScreenRef.current;
    zoneScreenRef.current = [];
    if (raw.length < 3) return;

    // Distance-throttle to keep the polygon small
    const kept: ScreenPt[] = [raw[0]];
    for (let i = 1; i < raw.length; i++) {
      const prev = kept[kept.length - 1];
      if (Math.hypot(raw[i].x - prev.x, raw[i].y - prev.y) >= MIN_BRUSH_PX) kept.push(raw[i]);
    }
    if (kept.length < 3) return;

    const pts = kept.map(p => toChart(p.x, p.y)).filter((p): p is ChartPt => p !== null);
    if (pts.length < 3) return;

    // Explicitly connect the end back to the start — makes this an
    // unambiguous closed region rather than relying on renderer/hit-test
    // code to each independently wrap the last point back to the first.
    const start = pts[0];
    const end = pts[pts.length - 1];
    if (start.time !== end.time || start.price !== end.price) {
      pts.push({ time: start.time, price: start.price });
    }

    const drawing: Drawing = { id: Date.now().toString(), type: 'zone', pts, color: '#f59e0b' };
    setDrawings(prev => [...prev, drawing]);

    const candles = getCandlesInZone(candlesRef.current ?? [], pts);
    onZoneCompleteRef.current?.(drawing, candles);
    // Revert to cursor so the canvas stops intercepting pointer events —
    // lets the caller's "Explain Zone" trigger UI be clicked immediately.
    setTool('cursor');
  }, [toChart, candlesRef]);

  // ── Canvas render ────────────────────────────────────────────────────────

  const render = useCallback(() => {
    const canvas = canvasRef.current;
    const rect   = chartRectRef.current;
    if (!canvas || !rect) return;

    const dpr = window.devicePixelRatio || 1;
    const w = rect.width, h = rect.height;

    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width  = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.width  = w + 'px';
      canvas.style.height = h + 'px';
    }

    const ctx = canvas.getContext('2d')!;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.save();
    ctx.scale(dpr, dpr);

    const drawShape = (d: Drawing, preview = false) => {
      ctx.globalAlpha = preview ? 0.55 : 1;
      switch (d.type) {
        case 'brush': {
          if (d.pts.length < 2) break;
          ctx.strokeStyle = d.color; ctx.lineWidth = 2;
          ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.setLineDash([]);
          ctx.beginPath();
          // pts store normalized {time:nx, price:ny} — scale to current canvas size
          ctx.moveTo(d.pts[0].time * w, d.pts[0].price * h);
          for (let i = 1; i < d.pts.length; i++) ctx.lineTo(d.pts[i].time * w, d.pts[i].price * h);
          ctx.stroke(); break;
        }
        case 'trendline': {
          if (d.pts.length < 2) break;
          const s1 = toScreen(d.pts[0]); const s2 = toScreen(d.pts[1]);
          if (!s1 || !s2) break;
          ctx.strokeStyle = d.color; ctx.lineWidth = 1.5; ctx.setLineDash([]);
          if (s2.x !== s1.x) {
            const m = (s2.y - s1.y) / (s2.x - s1.x);
            ctx.beginPath(); ctx.moveTo(0, s1.y - m * s1.x); ctx.lineTo(w, s1.y + m * (w - s1.x)); ctx.stroke();
          } else { ctx.beginPath(); ctx.moveTo(s1.x, 0); ctx.lineTo(s1.x, h); ctx.stroke(); }
          ctx.fillStyle = d.color;
          ctx.beginPath(); ctx.arc(s1.x, s1.y, 3, 0, Math.PI * 2); ctx.fill();
          ctx.beginPath(); ctx.arc(s2.x, s2.y, 3, 0, Math.PI * 2); ctx.fill(); break;
        }
        case 'hline': {
          if (!d.pts.length) break;
          const s = toScreen(d.pts[0]); if (!s) break;
          ctx.strokeStyle = d.color; ctx.lineWidth = 1.5; ctx.setLineDash([4, 4]);
          ctx.beginPath(); ctx.moveTo(0, s.y); ctx.lineTo(w, s.y); ctx.stroke();
          ctx.setLineDash([]); ctx.fillStyle = d.color; ctx.font = '10px Inter,sans-serif';
          ctx.fillText(d.pts[0].price.toFixed(2), w - 90, s.y - 4); break;
        }
        case 'vline': {
          if (!d.pts.length) break;
          const s = toScreen(d.pts[0]); if (!s) break;
          ctx.strokeStyle = d.color; ctx.lineWidth = 1.5; ctx.setLineDash([4, 4]);
          ctx.beginPath(); ctx.moveTo(s.x, 0); ctx.lineTo(s.x, h); ctx.stroke();
          ctx.setLineDash([]); break;
        }
        case 'rect': {
          if (d.pts.length < 2) break;
          const s1 = toScreen(d.pts[0]); const s2 = toScreen(d.pts[1]); if (!s1 || !s2) break;
          const [rx, ry, rw, rh2] = [Math.min(s1.x, s2.x), Math.min(s1.y, s2.y), Math.abs(s2.x - s1.x), Math.abs(s2.y - s1.y)];
          ctx.strokeStyle = d.color; ctx.lineWidth = 1.5; ctx.setLineDash([]);
          ctx.fillStyle = d.color.replace(/[\d.]+\)$/, '0.08)');
          ctx.fillRect(rx, ry, rw, rh2); ctx.strokeRect(rx, ry, rw, rh2); break;
        }
        case 'zone': {
          if (d.pts.length < 3) break;
          const screenPts = d.pts.map(p => toScreen(p)).filter((p): p is ScreenPt => p !== null);
          if (screenPts.length < 3) break;
          ctx.beginPath();
          ctx.moveTo(screenPts[0].x, screenPts[0].y);
          for (let i = 1; i < screenPts.length; i++) ctx.lineTo(screenPts[i].x, screenPts[i].y);
          ctx.closePath();
          ctx.fillStyle = 'rgba(245,158,11,0.14)'; ctx.fill();
          ctx.strokeStyle = d.color; ctx.lineWidth = 1.5; ctx.setLineDash([5, 4]);
          ctx.stroke(); ctx.setLineDash([]); break;
        }
        case 'fib': {
          if (d.pts.length < 2) break;
          const ph = Math.max(d.pts[0].price, d.pts[1].price);
          const range = ph - Math.min(d.pts[0].price, d.pts[1].price);
          for (const fib of FIB_LEVELS) {
            const price = ph - fib.r * range;
            const s = toScreen({ price, time: d.pts[0].time }); if (!s) continue;
            ctx.strokeStyle = fib.c; ctx.lineWidth = 1.2; ctx.setLineDash([]);
            ctx.beginPath(); ctx.moveTo(0, s.y); ctx.lineTo(w, s.y); ctx.stroke();
            ctx.fillStyle = fib.c; ctx.font = '10px Inter,sans-serif';
            ctx.fillText(`${fib.l} · ${price.toFixed(2)}`, 4, s.y - 3);
          } break;
        }
        case 'text': {
          if (!d.pts.length || !d.text) break;
          const s = toScreen(d.pts[0]); if (!s) break;
          ctx.font = 'bold 13px Inter,sans-serif'; ctx.fillStyle = d.color;
          ctx.fillText(d.text, s.x, s.y); break;
        }
      }
      ctx.globalAlpha = 1;
    };

    for (const d of drawingsRef.current) drawShape(d);

    // Live brush: draw from raw screen coords — zero chart API calls
    if (brushActiveRef.current && brushScreenRef.current.length > 1) {
      const pts = brushScreenRef.current;
      ctx.strokeStyle = '#38bdf8'; ctx.lineWidth = 2;
      ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.setLineDash([]);
      ctx.globalAlpha = 0.8;
      ctx.beginPath(); ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
      ctx.stroke(); ctx.globalAlpha = 1;
    }

    // Live zone drag: draw from raw screen coords, closed + filled
    if (zoneActiveRef.current && zoneScreenRef.current.length > 1) {
      const pts = zoneScreenRef.current;
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
      ctx.closePath();
      ctx.fillStyle = 'rgba(245,158,11,0.12)'; ctx.fill();
      ctx.strokeStyle = '#f59e0b'; ctx.lineWidth = 1.5; ctx.setLineDash([5, 4]);
      ctx.globalAlpha = 0.85; ctx.stroke();
      ctx.setLineDash([]); ctx.globalAlpha = 1;
    }

    // Preview for click-based tools
    const pending = pendingRef.current;
    const mouse   = mousePosRef.current;
    const curTool = toolRef.current;
    if (pending.length > 0 && mouse && curTool !== 'brush' && curTool !== 'zone') {
      const mp = toChart(mouse.x, mouse.y);
      if (mp) drawShape({ id: '__prev', type: curTool, pts: [...pending, mp], color: '#38bdf8' }, true);
    }
    if (pending.length === 1) {
      const s = toScreen(pending[0]);
      if (s) { ctx.strokeStyle = '#38bdf8'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(s.x, s.y, 4, 0, Math.PI * 2); ctx.stroke(); }
    }

    ctx.restore();
  }, [toScreen, toChart]);

  const scheduleRender = useCallback(() => {
    cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(render);
  }, [render]);

  useEffect(() => { scheduleRender(); });

  useEffect(() => {
    const chart = chartRef.current; if (!chart) return;
    const h = () => scheduleRender();
    chart.timeScale().subscribeVisibleLogicalRangeChange(h);
    return () => { chart.timeScale().unsubscribeVisibleLogicalRangeChange(h); cancelAnimationFrame(rafRef.current); };
  }, [chartRef, scheduleRender]);

  // ── Shared tap/click handler ──────────────────────────────────────────────

  handlePointRef.current = (sx: number, sy: number) => {
    const curTool = toolRef.current;
    if (curTool === 'cursor' || curTool === 'brush' || curTool === 'zone') return;

    if (curTool === 'eraser') {
      let closest: string | null = null; let minDist = 20;
      for (const d of drawingsRef.current) {
        for (const pt of d.pts) {
          const s = toScreen(pt); if (!s) continue;
          const dist = Math.hypot(s.x - sx, s.y - sy);
          if (dist < minDist) { minDist = dist; closest = d.id; }
        }
        if (d.type === 'hline' && d.pts.length) { const s = toScreen(d.pts[0]); if (s && Math.abs(s.y - sy) < 10) closest = d.id; }
        if (d.type === 'vline' && d.pts.length) { const s = toScreen(d.pts[0]); if (s && Math.abs(s.x - sx) < 10) closest = d.id; }
      }
      if (closest) setDrawings(prev => prev.filter(d => d.id !== closest));
      return;
    }

    const chartPt = toChart(sx, sy); if (!chartPt) return;
    const snapped = magnetSnap(chartPt);
    const newPending = [...pendingRef.current, snapped];
    const needed = TOOL_CLICKS[curTool];

    if (newPending.length >= needed) {
      if (curTool === 'text') {
        const text = window.prompt(t('drawingTools.labelPrompt'));
        if (!text) { setPendingPts([]); return; }
        setDrawings(prev => [...prev, { id: Date.now().toString(), type: curTool, pts: newPending.slice(0, needed), color: '#38bdf8', text }]);
      } else {
        setDrawings(prev => [...prev, { id: Date.now().toString(), type: curTool, pts: newPending.slice(0, needed), color: '#38bdf8' }]);
      }
      setPendingPts([]);
    } else {
      setPendingPts(newPending);
    }
  };

  // ── Touch events — ref-based handlers so listeners never re-attach mid-gesture

  // Keep latest callbacks in refs — touch effect only depends on [visible]
  const commitBrushRef   = useRef(commitBrush);
  const commitZoneRef    = useRef(commitZone);
  const scheduleRenderRef = useRef(scheduleRender);
  useEffect(() => { commitBrushRef.current   = commitBrush;   }, [commitBrush]);
  useEffect(() => { commitZoneRef.current    = commitZone;    }, [commitZone]);
  useEffect(() => { scheduleRenderRef.current = scheduleRender; }, [scheduleRender]);

  useEffect(() => {
    if (!visible || !canvasEl) return;

    // Attached to the live canvas element; re-runs if it's re-created.
    const canvas: HTMLCanvasElement = canvasEl;
    const pollId = 0;
    const attach = () => {

      const getPos = (e: TouchEvent): ScreenPt => {
        const t = e.touches[0] || e.changedTouches[0];
        const r = canvas!.getBoundingClientRect();
        return { x: t.clientX - r.left, y: t.clientY - r.top };
      };

      const addBufPt = (buf: ScreenPt[], pos: ScreenPt) => {
        if (!buf.length) { buf.push(pos); return; }
        const last = buf[buf.length - 1];
        if (Math.hypot(pos.x - last.x, pos.y - last.y) >= MIN_BRUSH_PX) buf.push(pos);
      };

      const onTouchStart = (e: TouchEvent) => {
        if (toolRef.current === 'cursor') return;
        e.preventDefault(); e.stopPropagation();
        const pos = getPos(e);
        mousePosRef.current = pos;
        if (toolRef.current === 'brush') {
          brushActiveRef.current = true;
          brushScreenRef.current = [pos];
        } else if (toolRef.current === 'zone') {
          zoneActiveRef.current = true;
          zoneScreenRef.current = [pos];
        }
        scheduleRenderRef.current();
      };

      const onTouchMove = (e: TouchEvent) => {
        if (toolRef.current === 'cursor') return;
        e.preventDefault(); e.stopPropagation();
        const pos = getPos(e);
        mousePosRef.current = pos;
        if (brushActiveRef.current && toolRef.current === 'brush') addBufPt(brushScreenRef.current, pos);
        if (zoneActiveRef.current && toolRef.current === 'zone') addBufPt(zoneScreenRef.current, pos);
        scheduleRenderRef.current();
      };

      const onTouchEndOrCancel = (e: TouchEvent) => {
        if (toolRef.current === 'cursor') return;
        e.preventDefault(); e.stopPropagation();
        mousePosRef.current = null;
        if (toolRef.current === 'brush') {
          commitBrushRef.current();
          scheduleRenderRef.current();
          return;
        }
        if (toolRef.current === 'zone') {
          commitZoneRef.current();
          scheduleRenderRef.current();
          return;
        }
        const t = e.changedTouches[0];
        const r = canvas!.getBoundingClientRect();
        handlePointRef.current?.(t.clientX - r.left, t.clientY - r.top);
        scheduleRenderRef.current();
      };

      canvas!.addEventListener('touchstart',  onTouchStart,      { passive: false });
      canvas!.addEventListener('touchmove',   onTouchMove,       { passive: false });
      canvas!.addEventListener('touchend',    onTouchEndOrCancel, { passive: false });
      canvas!.addEventListener('touchcancel', onTouchEndOrCancel, { passive: false });

      cleanup = () => {
        canvas!.removeEventListener('touchstart',  onTouchStart);
        canvas!.removeEventListener('touchmove',   onTouchMove);
        canvas!.removeEventListener('touchend',    onTouchEndOrCancel);
        canvas!.removeEventListener('touchcancel', onTouchEndOrCancel);
      };
    };

    let cleanup = () => {};
    attach();

    return () => { clearTimeout(pollId); cleanup(); };
  }, [visible, canvasEl]); // intentionally minimal — chartRect changes must NOT re-attach mid-gesture

  // ── Mouse handlers (desktop) ─────────────────────────────────────────────

  const canvasCoords = (e: React.MouseEvent<HTMLCanvasElement>): ScreenPt => {
    const r = canvasRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  // Brush/zone dragging is tracked at the window level (not just on the
  // canvas) so the user has complete freedom to draw edge-to-edge — mouse
  // events, unlike touch, don't stay captured to their origin element once
  // the pointer crosses out of the canvas (over the toolbar, price/time
  // axis, or chart boundary), so a canvas-only listener would cut the
  // gesture short there instead of letting it end only on mouseup.
  const handleMouseDown = useCallback((e: React.MouseEvent<HTMLCanvasElement>) => {
    const pos = canvasCoords(e);
    const startedTool = toolRef.current;
    if (startedTool !== 'brush' && startedTool !== 'zone') return;

    if (startedTool === 'brush') {
      brushActiveRef.current = true;
      brushScreenRef.current = [pos];
    } else {
      zoneActiveRef.current = true;
      zoneScreenRef.current = [pos];
    }

    const onWindowMove = (ev: MouseEvent) => {
      const r = canvasRef.current?.getBoundingClientRect();
      if (!r) return;
      const p = { x: ev.clientX - r.left, y: ev.clientY - r.top };
      mousePosRef.current = p;
      const buf = startedTool === 'brush' ? brushScreenRef.current : zoneScreenRef.current;
      const last = buf[buf.length - 1];
      if (!last || Math.hypot(p.x - last.x, p.y - last.y) >= MIN_BRUSH_PX) buf.push(p);
      scheduleRenderRef.current();
    };
    const onWindowUp = () => {
      window.removeEventListener('mousemove', onWindowMove);
      window.removeEventListener('mouseup', onWindowUp);
      if (startedTool === 'brush') commitBrushRef.current();
      else commitZoneRef.current();
      scheduleRenderRef.current();
    };
    window.addEventListener('mousemove', onWindowMove);
    window.addEventListener('mouseup', onWindowUp);
  }, []);

  const handleMouseMove = useCallback((e: React.MouseEvent<HTMLCanvasElement>) => {
    // While a brush/zone drag is active, the window-level listener above
    // owns tracking exclusively — skip here to avoid double-processing.
    if (brushActiveRef.current || zoneActiveRef.current) return;
    mousePosRef.current = canvasCoords(e);
    scheduleRender();
  }, [scheduleRender]);

  const handleMouseUp    = useCallback(() => {}, []);
  const handleMouseLeave = useCallback(() => {
    if (brushActiveRef.current || zoneActiveRef.current) return;
    mousePosRef.current = null;
    scheduleRender();
  }, [scheduleRender]);

  const handleClick = useCallback((e: React.MouseEvent<HTMLCanvasElement>) => {
    const { x, y } = canvasCoords(e);
    handlePointRef.current?.(x, y);
  }, []);

  useImperativeHandle(ref, () => ({
    activateZoneTool: () => {
      setTool('zone');
      setPendingPts([]);
      brushActiveRef.current = false;
      zoneActiveRef.current = false;
    },
    clearZoneTool: () => {
      setDrawings(prev => prev.filter(d => d.type !== 'zone'));
    },
    cancelZoneTool: () => {
      zoneActiveRef.current = false;
      zoneScreenRef.current = [];
      setTool('cursor');
    },
  }), []);

  if (!visible || !chartRect) return null;

  // contained: positions relative to the container (portal below).
  const host = contained ? containerRef.current : null;
  const box = host ? { top: 0, left: 0, width: chartRect.width, height: chartRect.height } : chartRect;

  const ui = (
    <>
      {!hideToolbar && (
      <div
        className={`cdt-toolbar${fullHeightRail ? " cdt-toolbar--full-rail" : ""}${host ? " cdt-toolbar--embedded" : ""}`}
        style={
          // Contained (embedded in the chart): a full-height strip on the
          // chart's left edge, above every chart layer.
          host
            // Stops at the bottom of the price plot — not over the date axis.
            ? { position: "absolute" as const, top: 0, left: 0, height: Math.max(80, box.height - (chartRef.current?.timeScale().height() ?? 0)), zIndex: 60 }
            : fullHeightRail
            ? // height (not bottom:0) — chartRect is the CHART CANVAS's
              // own rect, which already excludes the bottom interval bar
              // (a separate flex sibling below it, see PriceChart.css) —
              // bottom:0 pins to the true viewport bottom instead and
              // overlapped that bar's leftmost pill.
              { top: chartRect.top, left: chartRect.left, height: chartRect.height }
            : topOffset !== undefined
            ? { top: box.top + topOffset, left: box.left + 8, maxHeight: Math.max(120, box.height - topOffset - 8), overflowY: "auto", ...(host ? { position: "absolute" as const, zIndex: 30 } : {}) }
            : { top: box.top + box.height / 2 - 40, left: box.left + 8, transform: "translateY(-50%)", ...(host ? { position: "absolute" as const, zIndex: 30 } : {}) }
        }
      >
        {(onSave || onReset) && (
          <>
            {onSave && (
              <button
                className="cdt-btn"
                onClick={onSave}
                title={t('drawingTools.saveChart')}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" />
                  <circle cx="12" cy="13" r="4" />
                </svg>
              </button>
            )}
            {onReset && (
              <button
                className="cdt-btn"
                onClick={onReset}
                title={t('drawingTools.resetView')}
              >
                <span aria-hidden="true" style={{ fontSize: 15 }}>⤢</span>
              </button>
            )}
            <div className="cdt-separator" />
          </>
        )}
        {TOOL_LIST.map(tl => (
          <button
            key={tl.id}
            className={`cdt-btn${tool === tl.id ? ' cdt-btn--active' : ''}`}
            onClick={() => { setTool(tl.id); setPendingPts([]); brushActiveRef.current = false; zoneActiveRef.current = false; }}
            title={t(`drawingTools.tools.${tl.id}`, { defaultValue: tl.label })}
          >
            {tl.icon}
          </button>
        ))}
        <div className="cdt-separator" />
        <button
          className={`cdt-btn cdt-btn--magnet${magnet ? ' cdt-btn--active' : ''}`}
          onClick={() => setMagnet(m => !m)}
          title={magnet ? t('drawingTools.magnetOn') : t('drawingTools.magnetOff')}
        >
          {MAGNET_ICON}
        </button>
        <div className="cdt-separator" />
        <button
          className="cdt-btn cdt-btn--danger"
          onClick={() => { setDrawings([]); setPendingPts([]); brushActiveRef.current = false; zoneActiveRef.current = false; }}
          title={t('drawingTools.clearAll')}
        >
          {TRASH_ICON}
        </button>
      </div>
      )}

      {magnet && !hideToolbar && (
        <div className="cdt-magnet-badge" style={{ top: box.top + 8, left: box.left + 50, ...(host ? { position: "absolute" as const, zIndex: 30 } : {}) }}>
          ⊕ {t('drawingTools.magnetOn')}
        </div>
      )}

      <canvas
        ref={setCanvasRef}
        className="cdt-canvas"
        style={{
          top:          box.top,
          left:         box.left,
          width:        box.width,
          height:       box.height,
          ...(host ? { position: "absolute" as const, zIndex: 25 } : {}),
          cursor:       tool === 'cursor' ? 'default' : 'crosshair',
          pointerEvents: tool === 'cursor' ? 'none' : 'all',
        }}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseLeave}
        onClick={handleClick}
      />
    </>
  );
  return host ? ReactDOM.createPortal(ui, host) : ui;
});
