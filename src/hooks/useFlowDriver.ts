import { useEffect, useState } from "react";
import { getFlowDriver, type DriverWindow, type FlowDriver } from "../services/flowDriver";

// Spot-vs-perps driver for a coin + window, refreshed every 60s while
// mounted and the page is visible. `error` = no OKX spot+perp data for it.
export function useFlowDriver(coin: string | null | undefined, windowMin: DriverWindow = 60) {
  const [data, setData] = useState<FlowDriver | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    setData(null); setError(false);
    if (!coin) return;
    let dead = false;
    const load = () => {
      if (document.visibilityState === "hidden") return;
      getFlowDriver(coin, windowMin)
        .then(d => { if (!dead) { setData(d); setError(false); } })
        .catch(() => { if (!dead) setError(true); });
    };
    load();
    const id = window.setInterval(load, 60_000);
    return () => { dead = true; window.clearInterval(id); };
  }, [coin, windowMin]);

  return { data, error, loading: !data && !error };
}
