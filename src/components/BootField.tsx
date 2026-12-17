import { useEffect, useRef } from "react";

/* Boot-screen backdrop: "harnessing chaos". Dots start scattered across the
 * whole screen and drifting, sweep into a perspective grid floor, and a
 * second set flies in from everywhere in 3D to build the logo — finishing
 * inside the boot screen's ~1.6s hold. Canvas only (no libs). Theme-aware:
 * brand blue + white on dark, brand blue + slate on light. Respects reduced
 * motion (draws nothing moving; the real logo shows as usual). */

interface Dot {
  // floor target (world units): x across, z depth
  gx: number; gz: number;
  // chaos start (screen fraction) + drift
  sx: number; sy: number; vx: number; vy: number;
  delay: number; size: number; tone: number; // tone 0 = brand, 1 = neutral
  floor: boolean; // false = dust that fades away
}

const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

export function BootField() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    const light = document.documentElement.getAttribute("data-theme") === "light";
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const brand = light ? [0, 82, 255] : [77, 140, 255];
    const neutral = light ? [100, 116, 139] : [235, 240, 255];

    let w = 0, h = 0;
    const size = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      w = cv.clientWidth; h = cv.clientHeight;
      cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    size();

    // Grid floor: COLS × ROWS points, rows spaced in depth.
    const phone = w < 640;
    const COLS = phone ? 22 : 40, ROWS = phone ? 16 : 20;
    const SPAN = phone ? 9 : 14, ROW_GAP = 0.9, Z0 = 1.2;
    const dots: Dot[] = [];
    const rnd = (a: number, b: number) => a + Math.random() * (b - a);
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        dots.push({
          gx: (c / (COLS - 1) - 0.5) * SPAN, gz: Z0 + r * ROW_GAP,
          sx: Math.random(), sy: Math.random() * 0.9, vx: rnd(-0.02, 0.02), vy: rnd(-0.015, 0.02),
          delay: rnd(0, 0.28) + (r / ROWS) * 0.12, size: rnd(0.8, 1.35), tone: Math.random() < 0.72 ? 0 : 1, floor: true,
        });
      }
    }
    for (let i = 0; i < (phone ? 160 : 320); i++) {
      dots.push({
        gx: 0, gz: 0, sx: Math.random(), sy: Math.random(), vx: rnd(-0.05, 0.05), vy: rnd(-0.04, 0.04),
        delay: 0, size: rnd(0.4, 0.9), tone: Math.random() < 0.5 ? 0 : 1, floor: false,
      });
    }

    // ── Logo made of dots ─────────────────────────────────────────────
    // Targets follow the logo's geometry (36-unit box): gradient disc
    // (r 16), the "C" (r 7.5, stroke 4: green top arc, white bottom arc)
    // and the violet rim (r 16, stroke 2). Placed exactly over the real
    // logo, which only fades in once the dots have built it.
    // 3D: each dot starts anywhere on the screen with a random depth,
    // spirals in as the cloud turns, and lands flat (z 0) on its spot.
    // Drawn as shaded sprites (highlight + rim shadow) and depth-sorted, so
    // near dots are bigger and brighter.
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
    let lcx = 0, lcy = 0;
    const logoEl = document.querySelector(".app-boot-screen .boot-logo-wrap svg");
    const lr = logoEl?.getBoundingClientRect();
    if (lr && lr.width > 0) {
      const s = lr.width / 36, ox = lr.left, oy = lr.top;
      lcx = ox + 18 * s; lcy = oy + 18 * s;
      const R = Math.max(w, h) * 0.6; // depth range of the start cloud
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
          // Start anywhere on the WHOLE screen (top to bottom, edge to edge),
          // relative to the logo centre, with a random depth for the 3D fly-in.
          logoDots.push({
            tx: ox + gx * s, ty: oy + gy * s,
            x0: Math.random() * w - lcx, y0: Math.random() * h - lcy, z0: (Math.random() * 2 - 1) * R,
            // outer dots land first, the C last — it "writes" itself in
            delay: rnd(0, 0.12) + (1 - Math.min(1, d / 17)) * 0.18,
            r: Math.max(0.8, s * 0.55), spr: sprite(col),
          });
        }
      }
    }

    const CHAOS = 0.35, MOVE = 1.05; // seconds
    // Dot logo lands by ~1.05s and holds before the boot screen hands off.
    const LOGO_IN = 0.15, LOGO_MOVE = 0.6;
    const t0 = performance.now();
    let raf = 0;

    const draw = (now: number) => {
      const t = reduce ? 99 : (now - t0) / 1000;
      ctx.clearRect(0, 0, w, h);
      const cx = w / 2, horizon = h * 0.6, f = Math.min(w, h) * 0.9, camH = 1.25;
      // Floor glides toward the viewer, looping one row.
      const glide = ((t * 0.35) % ROW_GAP + ROW_GAP) % ROW_GAP;
      const fadeIn = Math.min(1, t / 0.25);
      // Once the dot logo has formed (~1.05s), everything else fades away —
      // only the logo stays on a clean screen.
      // Gone by the time the logo has formed (~1.05s).
      const bgOut = reduce ? 0 : 1 - Math.max(0, Math.min(1, (t - 0.7) / 0.3));

      for (const d of dots) {
        if (!d.floor) {
          // Dust: drifts, then fades out as the floor forms.
          const a = Math.max(0, 1 - Math.max(0, t - CHAOS) / (MOVE * 0.8)) * fadeIn * bgOut;
          if (a <= 0) continue;
          const x = ((d.sx + d.vx * t) % 1 + 1) % 1 * w, y = ((d.sy + d.vy * t) % 1 + 1) % 1 * h;
          const col = d.tone ? neutral : brand;
          ctx.fillStyle = `rgba(${col[0]},${col[1]},${col[2]},${0.45 * a})`;
          ctx.fillRect(x, y, d.size * 1.4, d.size * 1.4);
          continue;
        }
        let z = d.gz - glide;
        if (z < Z0 - ROW_GAP * 0.5) z += ROWS * ROW_GAP;
        const fx = cx + (d.gx / z) * f, fy = horizon + (camH / z) * f * 0.42;
        const depth = Math.max(0, Math.min(1, 1 - (z - Z0) / (ROWS * ROW_GAP)));
        // chaos position
        const ax = (d.sx + d.vx * t) * w, ay = (d.sy + d.vy * t) * h;
        const p = Math.max(0, Math.min(1, (t - CHAOS - d.delay) / MOVE));
        const e = ease(p);
        const x = ax + (fx - ax) * e, y = ay + (fy - ay) * e;
        if (y < -10 || y > h + 10 || x < -10 || x > w + 10) continue;
        const rad = d.size * (1.1 + (1 - e) * 1.2 + e * depth * 1.9);
        // far rows fade into the horizon; chaos phase is brighter
        const alpha = fadeIn * bgOut * ((1 - e) * 0.85 + e * (0.12 + 0.8 * depth));
        if (alpha <= 0.005) continue;
        const col = d.tone ? neutral : brand;
        ctx.fillStyle = `rgba(${col[0]},${col[1]},${col[2]},${alpha})`;
        ctx.beginPath();
        ctx.arc(x, y, rad, 0, Math.PI * 2);
        ctx.fill();
      }

      // Dot logo, in 3D: the cloud turns about the vertical axis while each
      // dot flies to its flat spot; perspective scales size and brightness.
      // As it lands the real logo fades in on top (CSS, ~1.05s) and the dots
      // fade out under it, so the final frame is the original logo.
      const dotsOut = reduce ? 1 : Math.max(0, Math.min(1, (t - 1.05) / 0.15));
      if (dotsOut < 1 && logoDots.length) {
        // Long focal length: depth shows as size/brightness, while dots still
        // start spread over the whole screen (no pull toward the middle).
        const F = Math.max(w, h) * 2.2;
        const R3 = Math.max(w, h) * 0.6;
        const pts: { x: number; y: number; z: number; r: number; a: number; spr: HTMLCanvasElement }[] = [];
        for (const d of logoDots) {
          const p = Math.max(0, Math.min(1, (t - LOGO_IN - d.delay) / LOGO_MOVE));
          const e = ease(p);
          // spiral: rotate the start offset by a shrinking angle
          const ang = (1 - e) * 0.9; // gentle spiral — start stays full-screen
          const ca = Math.cos(ang), sa = Math.sin(ang);
          const rx = d.x0 * ca + d.z0 * sa, rz = -d.x0 * sa + d.z0 * ca;
          const k = 1 - e;
          const px = rx * k + (d.tx - lcx) * e, py = d.y0 * k + (d.ty - lcy) * e, pz = rz * k;
          const sc = F / (F + pz);
          const near = Math.max(0, Math.min(1, 0.5 - pz / (2 * R3)));
          pts.push({
            x: lcx + px * sc, y: lcy + py * sc, z: pz,
            r: d.r * sc * (1 + k * 0.9),
            a: fadeIn * (1 - dotsOut) * (e > 0.98 ? 1 : 0.35 + 0.65 * near),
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
      // Stop drawing once everything but the real logo has faded away.
      if (!reduce && (bgOut > 0 || dotsOut < 1)) { raf = requestAnimationFrame(draw); return; }
      // Done: wipe the canvas and hide it so no dot can linger after the logo.
      ctx.clearRect(0, 0, w, h);
      cv.style.display = "none";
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
