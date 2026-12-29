import { useEffect, useState } from "react";
import { getFlowDriver, type DriverWindow, type FlowDriver } from "../services/flowDriver";

// Spot-vs-perps driver for a coin + window, refreshed every `refreshMs`
// (60s by default) while mounted and the page is visible, and again as soon
// as the page comes back. A failed refresh keeps the last good data;
// `error` = no OKX spot+perp data for it at all.
export function useFlowDriver(coin: string | null | undefined, windowMin: DriverWindow = 60, refreshMs = 60_000) {
  const [data, setData] = useState<FlowDriver | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    setData(null); setError(false);
    if (!coin) return;
    let dead = false, have = false;
    const load = () => {
      if (document.visibilityState === "hidden") return;
      getFlowDriver(coin, windowMin)
        .then(d => { if (!dead) { have = true; setData(d); setError(false); } })
        .catch(() => { if (!dead && !have) setError(true); });
    };
    load();
    const id = window.setInterval(load, refreshMs);
    const onVis = () => { if (document.visibilityState === "visible") load(); };
    document.addEventListener("visibilitychange", onVis);
    return () => { dead = true; window.clearInterval(id); document.removeEventListener("visibilitychange", onVis); };
  }, [coin, windowMin, refreshMs]);

  return { data, error, loading: !data && !error };
}
