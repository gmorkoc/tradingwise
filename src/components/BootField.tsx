import { useEffect, useRef } from "react";

/* Boot-screen backdrop: a spinning ball of dots (5× the logo's size),
 * centred on the logo, that pulls in and forms the logo — finishing inside
 * the boot screen's ~1.6s hold. Canvas only (no libs). Respects reduced
 * motion (draws nothing; the real logo shows as usual). */

const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

export function BootField() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

    let w = 0, h = 0;
    const size = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      w = cv.clientWidth; h = cv.clientHeight;
      cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    size();
    const rnd = (a: number, b: number) => a + Math.random() * (b - a);

    // ── Logo made of dots ─────────────────────────────────────────────
    // Targets follow LogoIcon's geometry (36-unit box): gradient disc
    // (r 16), the "C" (r 7.5, stroke 4: green top arc, white bottom arc)
    // and the violet rim (r 16, stroke 2). Placed exactly over the real
    // logo, which only fades in once the dots have built it.
    // 3D: each dot starts inside a ball around the logo (diameter = 5× the
    // logo), which spins while the dots pull in and land flat (z 0) on
    // their spot. Drawn as shaded sprites and depth-sorted, so near dots
    // are bigger and brighter.
    type LogoDot = { tx: number; ty: number; x0: number; y0: number; z0: number; delay: number; r: number; spr: HTMLCanvasElement };
    const logoDots: LogoDot[] = [];
    const sprites = new Map<string, HTMLCanvasElement>();
    const sprite = (col: number[]) => {
      const key = col.join(",");
      let c = sprites.get(key);
      if (c) return c;
      c = document.createElement("canvas");
      c.width = c.height = 48;
      const g = c.getContext("2d")!;
      const lit = col.map(v => Math.round(v + (255 - v) * 0.6));
      const dark = col.map(v => Math.round(v * 0.55));
      const grad = g.createRadialGradient(17, 16, 2, 24, 24, 24);
      grad.addColorStop(0, `rgb(${lit})`);
      grad.addColorStop(0.45, `rgb(${col})`);
      grad.addColorStop(1, `rgb(${dark})`);
      g.fillStyle = grad;
      g.beginPath(); g.arc(24, 24, 23.5, 0, Math.PI * 2); g.fill();
      sprites.set(key, c);
      return c;
    };
    let lcx = 0, lcy = 0, BALL = 0;
    const logoEl = document.querySelector(".app-boot-screen .boot-logo-wrap .st-logo-icon");
    const lr = logoEl?.getBoundingClientRect();
    if (lr && lr.width > 0) {
      const s = lr.width / 36, ox = lr.left, oy = lr.top;
      lcx = ox + 18 * s; lcy = oy + 18 * s;
      BALL = lr.width * 2.5; // ball radius → diameter 5× the logo
      const step = 1.15;
      const mix = (a: number[], b: number[], k: number) => a.map((v, i) => Math.round(v + (b[i] - v) * k));
      for (let gy = 1, row = 0; gy <= 35; gy += step * 0.87, row++) {
        for (let gx = 1 + (row % 2 ? step / 2 : 0); gx <= 35; gx += step) {
          const dx = gx - 18, dy = gy - 18, d = Math.hypot(dx, dy);
          if (d > 17) continue;
          const ang = Math.atan2(dy, dx) * 180 / Math.PI; // y down: -90 = top
          let col: number[];
          if (d >= 15) col = [129, 140, 248];                                   // rim
          else if (Math.abs(d - 7.5) <= 2 && ang <= -45 && ang >= -180) col = [74, 222, 128]; // C, green
          else if (Math.abs(d - 7.5) <= 2 && ang >= 45 && ang <= 180) col = [255, 255, 255];  // C, white
          else col = mix([79, 70, 229], [37, 99, 235], Math.round(((gx + gy) / 72) * 5) / 5); // disc gradient (6 steps)
          // Random point in the ball (weighted toward its surface so it
          // reads as a round cluster, not a blob).
          const u = rnd(-1, 1), th = rnd(0, Math.PI * 2), rr = BALL * Math.pow(Math.random(), 0.45);
          const sq = Math.sqrt(1 - u * u);
          logoDots.push({
            tx: ox + gx * s, ty: oy + gy * s,
            x0: rr * sq * Math.cos(th), y0: rr * u, z0: rr * sq * Math.sin(th),
            // outer dots land first, the C last — it "writes" itself in
            delay: rnd(0, 0.12) + (1 - Math.min(1, d / 17)) * 0.18,
            r: Math.max(0.8, s * 0.55), spr: sprite(col),
          });
        }
      }
    }

    // Dot logo lands by ~1.05s and holds before the boot screen hands off.
    const LOGO_IN = 0.15, LOGO_MOVE = 0.6;
    const t0 = performance.now();
    let raf = 0;

    const draw = (now: number) => {
      if (reduce || !logoDots.length) return;
      const t = (now - t0) / 1000;
      ctx.clearRect(0, 0, w, h);
      const fadeIn = Math.min(1, t / 0.2);
      // As it lands the real logo fades in on top (CSS, ~1.05s) and the
      // dots fade out under it, so the final frame is the original logo.
      const dotsOut = Math.max(0, Math.min(1, (t - 1.12) / 0.22));
      if (dotsOut < 1) {
        const F = BALL * 4;
        const pts: { x: number; y: number; z: number; r: number; a: number; spr: HTMLCanvasElement }[] = [];
        for (const d of logoDots) {
          const p = Math.max(0, Math.min(1, (t - LOGO_IN - d.delay) / LOGO_MOVE));
          const e = ease(p);
          const k = 1 - e;
          // The ball spins about the vertical axis (fast at first, easing
          // to a stop as each dot lands).
          const ang = k * (2.2 + t * 1.5);
          const ca = Math.cos(ang), sa = Math.sin(ang);
          const rx = d.x0 * ca + d.z0 * sa, rz = -d.x0 * sa + d.z0 * ca;
          const px = rx * k + (d.tx - lcx) * e, py = d.y0 * k + (d.ty - lcy) * e, pz = rz * k;
          const sc = F / (F + pz);
          const near = Math.max(0, Math.min(1, 0.5 - pz / (2 * BALL)));
          pts.push({
            x: lcx + px * sc, y: lcy + py * sc, z: pz,
            r: d.r * sc * (1 + k * 0.6),
            a: fadeIn * (1 - dotsOut) * (e > 0.98 ? 1 : 0.3 + 0.7 * near),
            spr: d.spr,
          });
        }
        pts.sort((a, b) => b.z - a.z); // far first
        for (const q of pts) {
          if (q.a <= 0.01 || q.r <= 0.2) continue;
          ctx.globalAlpha = Math.min(1, q.a);
          ctx.drawImage(q.spr, q.x - q.r, q.y - q.r, q.r * 2, q.r * 2);
        }
        ctx.globalAlpha = 1;
      }
      // Done once the dots have handed off to the real logo.
      if (dotsOut < 1) raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    const onResize = () => size();
    window.addEventListener("resize", onResize);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", onResize);
    };
  }, []);

  return <canvas ref={ref} className="boot-field" aria-hidden="true" />;
}
