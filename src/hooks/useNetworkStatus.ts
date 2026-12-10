import { useEffect, useState } from "react";

// Live connection quality for status labels (Agent ready's "Online").
//   "online"     — reachable, fast enough
//   "weak"       — reachable but slow (2G-class link, or a slow probe)
//   "connecting" — the device says online but the probe hasn't got through
//   "offline"    — no network at all
// Sources: navigator.onLine + online/offline events, the Network
// Information API where it exists (Chrome / Android), and — everywhere,
// since iOS WebKit has no connection API — a small timed request to our
// own backend every 15s while `active` (and right after coming back online
// or returning to the app).

export type NetStatus = "online" | "weak" | "connecting" | "offline";

const PROBE_URL = `${import.meta.env.VITE_SUPABASE_URL as string}/auth/v1/health`;
const SLOW_MS = 1800;     // probe slower than this → weak
const TIMEOUT_MS = 7000;  // no answer by now → connecting (or offline)
const EVERY_MS = 15_000;

type Conn = { effectiveType?: string; rtt?: number; downlink?: number; saveData?: boolean; addEventListener?: (t: string, f: () => void) => void; removeEventListener?: (t: string, f: () => void) => void };
const conn = (): Conn | undefined => (navigator as unknown as { connection?: Conn }).connection;

const connWeak = () => {
  const c = conn();
  if (!c) return false;
  return c.effectiveType === "slow-2g" || c.effectiveType === "2g" || (typeof c.rtt === "number" && c.rtt >= 1500) || (typeof c.downlink === "number" && c.downlink > 0 && c.downlink < 0.15);
};

export function useNetworkStatus(active = true): NetStatus {
  const [status, setStatus] = useState<NetStatus>(() => (typeof navigator !== "undefined" && !navigator.onLine ? "offline" : "online"));

  useEffect(() => {
    if (!active) return;
    let dead = false, timer = 0, inflight: AbortController | null = null;

    const probe = async () => {
      if (dead) return;
      if (!navigator.onLine) { setStatus("offline"); return; }
      inflight?.abort();
      const ac = new AbortController();
      inflight = ac;
      const kill = window.setTimeout(() => ac.abort(), TIMEOUT_MS);
      const t0 = performance.now();
      try {
        // no-cors: only the round-trip matters, not the body.
        await fetch(`${PROBE_URL}?t=${Date.now()}`, { mode: "no-cors", cache: "no-store", signal: ac.signal });
        if (dead || inflight !== ac) return;
        const ms = performance.now() - t0;
        setStatus(ms > SLOW_MS || connWeak() ? "weak" : "online");
      } catch {
        if (dead || inflight !== ac) return;
        setStatus(navigator.onLine ? "connecting" : "offline");
      } finally {
        window.clearTimeout(kill);
      }
    };
    const loop = () => { window.clearTimeout(timer); probe(); timer = window.setTimeout(loop, EVERY_MS); };

    const onOffline = () => { inflight?.abort(); setStatus("offline"); };
    const onOnline = () => { setStatus("connecting"); loop(); };
    const onVisible = () => { if (document.visibilityState === "visible") loop(); };
    const onConn = () => { if (navigator.onLine) setStatus(s => (connWeak() ? "weak" : s === "weak" ? "online" : s)); };

    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisible);
    conn()?.addEventListener?.("change", onConn);
    loop();
    return () => {
      dead = true;
      window.clearTimeout(timer);
      inflight?.abort();
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisible);
      conn()?.removeEventListener?.("change", onConn);
    };
  }, [active]);

  return status;
}
