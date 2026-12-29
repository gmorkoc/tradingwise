import { useEffect } from "react";
import { fetchLivePrice } from "../services/coinglass";

// Zcash only: every time ZEC's price moves another $10 from the last level
// it sounded at, play a short rising chime (up) or falling chime (down).
// The level steps in $10 increments, so a $25 jump plays once and the next
// sound comes at the following $10 mark. Runs app-wide while the app is open.

const STEP = 10;
const POLL_MS = 4_000;

let ctx: AudioContext | null = null;
function audio(): AudioContext | null {
  try {
    if (!ctx) {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
    }
    return ctx;
  } catch { return null; }
}

/** Two soft sine notes: up = C6 → G6, down = G5 → C5. */
function playStep(dir: "up" | "down") {
  const a = audio();
  if (!a) return;
  if (a.state === "suspended") void a.resume();
  const notes = dir === "up" ? [1046.5, 1568] : [784, 523.25];
  notes.forEach((f, i) => {
    const t = a.currentTime + i * 0.13;
    const o = a.createOscillator();
    const g = a.createGain();
    o.type = "sine";
    o.frequency.setValueAtTime(f, t);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.22, t + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.32);
    o.connect(g).connect(a.destination);
    o.start(t);
    o.stop(t + 0.34);
  });
}

export function useZecStepSound() {
  useEffect(() => {
    // Browsers / WKWebView only allow audio after a user gesture: unlock the
    // shared AudioContext on the first tap or key press.
    const unlock = () => { const a = audio(); if (a && a.state === "suspended") void a.resume(); };
    window.addEventListener("pointerdown", unlock, { passive: true });
    window.addEventListener("keydown", unlock);

    let level: number | null = null; // last $10 mark we sounded at
    let cancelled = false;
    const poll = async () => {
      if (document.visibilityState !== "visible") return;
      const p = await fetchLivePrice("ZEC");
      if (cancelled || !p) return;
      if (level == null) { level = Math.floor(p / STEP) * STEP; return; }
      if (p >= level + STEP) {
        level += Math.floor((p - level) / STEP) * STEP;
        playStep("up");
      } else if (p <= level - STEP) {
        level -= Math.floor((level - p) / STEP) * STEP;
        playStep("down");
      }
    };
    void poll();
    const id = window.setInterval(poll, POLL_MS);
    // Coming back to the app: start from the current price, so a move that
    // happened while away doesn't sound late.
    const onVis = () => { if (document.visibilityState === "visible") level = null; };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      cancelled = true;
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
    };
  }, []);
}
