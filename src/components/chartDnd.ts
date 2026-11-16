// Multi-chart view (coin page, large desktops): drag a chart by its header
// onto another chart to swap places. App.tsx owns the order; PriceChart
// (main chart) and ExtraCoinChart just spread these props.
import type React from "react";

export interface ChartDnd {
  onDragStart: () => void;
  onDragEnter: () => void;
  onDrop: () => void;
  onDragEnd: () => void;
  /** Another chart is being dragged over this one. */
  over: boolean;
  /** This chart is the one being dragged. */
  dragging: boolean;
}

/** Props for the draggable header (`head`) and the chart's outer box (`box`). */
export function chartDndProps(dnd?: ChartDnd) {
  if (!dnd) return { head: {}, box: {}, cls: "" };
  return {
    head: {
      draggable: true,
      onDragStart: (e: React.DragEvent) => {
        // Not when the drag starts on a button inside the header.
        if ((e.target as Element).closest?.("button")) { e.preventDefault(); return; }
        e.dataTransfer.effectAllowed = "move";
        try { e.dataTransfer.setData("text/plain", "chart"); } catch { /* ignore */ }
        dnd.onDragStart();
      },
      onDragEnd: dnd.onDragEnd,
    },
    box: {
      onDragEnter: (e: React.DragEvent) => { e.preventDefault(); dnd.onDragEnter(); },
      onDragOver: (e: React.DragEvent) => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; },
      onDrop: (e: React.DragEvent) => { e.preventDefault(); dnd.onDrop(); },
    },
    cls: `${dnd.over ? " chart-dnd-over" : ""}${dnd.dragging ? " chart-dnd-dragging" : ""}`,
  };
}
