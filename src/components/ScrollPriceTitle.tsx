import { useEffect, useRef, useState } from "react";
import type { CwLegend } from "./CandleWatcher";

// Sheet title for the Markets "Analyze" sheet. The title always stays; once
// the sheet's content is scrolled, the chart's O/H/L/C line (same numbers
// as the chart legend) appears on a second, smaller line under it. Listens
// to the BottomSheet's own scroller (.bs-scroll) it's rendered inside.
const fmt = (v: number) => "$" + v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: v < 1 ? 6 : 2 });

export function ScrollPriceTitle({ title, legend }: { title: string; legend: CwLegend | null }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const scroller = ref.current?.closest(".bs-scroll");
    if (!scroller) return;
    const onScroll = () => setScrolled(scroller.scrollTop > 140);
    onScroll();
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => scroller.removeEventListener("scroll", onScroll);
  }, []);
  const up = (legend?.abs ?? 0) >= 0;
  return (
    <span ref={ref} className="spt">
      <span className="spt-title">{title}</span>
      {scrolled && legend && (
        <span className="spt-ohlc">
          <i className={`spt-dot ${up ? "spt-up" : "spt-dn"}`} aria-hidden="true" />
          O<b>{fmt(legend.open)}</b> H<b>{fmt(legend.high)}</b> L<b>{fmt(legend.low)}</b>{" "}
          <span className={up ? "spt-up" : "spt-dn"}>
            C<b>{fmt(legend.close)}</b>
            {legend.abs !== null && <span className="spt-abs"> {up ? "+" : ""}{legend.abs.toFixed(2)}</span>}
            {legend.pct !== null && <> ({up ? "+" : ""}{legend.pct.toFixed(2)}%)</>}
          </span>
        </span>
      )}
    </span>
  );
}
