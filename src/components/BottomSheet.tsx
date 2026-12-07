import { useEffect, useRef, useState, type ReactNode } from "react";
import ReactDOM from "react-dom";
import { useTranslation } from "react-i18next";
import "../styles/BottomSheet.css";

// The app's one bottom sheet. Same look and behavior as MobileSymbolSheet:
// dimmed backdrop, slides up from the screen bottom (above the floating
// nav), rounded top, sticky header with grab handle + title + ✕, content
// scrolls inside. Close by tapping the backdrop, the ✕, or dragging the
// header down. Every sheet in the app uses this — don't hand-roll new ones.
interface Props {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  children: ReactNode;
  /** Extra class on the sheet (e.g. a tone modifier). */
  className?: string;
  /** Extra class on the scrolling content area. */
  bodyClassName?: string;
  ariaLabel?: string;
  /** Desktop (≥901px): a centered modal instead of a sheet. Phones keep the sheet. */
  desktopModal?: boolean;
  /** Pinned under the title inside the sticky header (e.g. a search box) — doesn't scroll. */
  headerExtra?: ReactNode;
  /** Phones: a floating card resting just above the bottom nav (Daily
   *  News look) instead of an edge-to-edge sheet; the nav stays visible. */
  floating?: boolean;
  /** Phones: open straight at full height (dragging down closes it). */
  startFull?: boolean;
  /** Hide the ✕ in the header (drag down / backdrop still close it). */
  hideClose?: boolean;
}

export function BottomSheet({ open, onClose, title, children, className, bodyClassName, ariaLabel, desktopModal, headerExtra, floating, startFull, hideClose }: Props) {
  const { t } = useTranslation();
  const sheetRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ startY: number } | null>(null);
  // Dragged up to full screen (phones). Resets each time it opens.
  const [full, setFull] = useState(!!startFull);
  useEffect(() => { setFull(!!startFull); }, [open, startFull]);
  if (!open) return null;

  // Drag the header: up past 60px → full screen; down past 90px → back to
  // normal height from full screen, or close from normal. Follows the
  // finger 1:1 down, with a rubber band up. Downward drags only count once
  // the content is scrolled to the top, so they never fight its scroll.
  const onTouchStart = (e: React.TouchEvent) => {
    dragRef.current = { startY: e.touches[0].clientY };
    if (sheetRef.current) sheetRef.current.style.transition = "none";
  };
  const onTouchMove = (e: React.TouchEvent) => {
    const drag = dragRef.current;
    const sheet = sheetRef.current;
    if (!drag || !sheet) return;
    const dy = e.touches[0].clientY - drag.startY;
    if (dy > 0 && (scrollRef.current?.scrollTop ?? 0) > 0) return;
    sheet.style.transform = `translateY(${dy > 0 ? dy : full ? Math.max(dy / 4, -20) : Math.max(dy / 2, -70)}px)`;
  };
  const onTouchEnd = (e: React.TouchEvent) => {
    const drag = dragRef.current;
    dragRef.current = null;
    const sheet = sheetRef.current;
    if (!drag || !sheet) return;
    const dy = e.changedTouches[0].clientY - drag.startY;
    sheet.style.transition = "";
    sheet.style.transform = "";
    if (dy < -60 && !full) setFull(true);
    else if (dy > 90) { if (full && !startFull) setFull(false); else onClose(); }
  };

  return ReactDOM.createPortal(
    <div className={`bs-backdrop${desktopModal ? " bs-backdrop--modal" : ""}${floating ? " bs-backdrop--float" : ""}`} onClick={onClose}>
      <div
        ref={sheetRef}
        className={`bs-sheet${full ? " bs-sheet--full" : ""}${floating ? " bs-sheet--float" : ""}${className ? ` ${className}` : ""}`}
        role="dialog"
        aria-label={ariaLabel ?? (typeof title === "string" ? title : undefined)}
        onClick={(e) => e.stopPropagation()}
      >
        <div ref={scrollRef} className="bs-scroll">
          <div className="bs-header" onTouchStart={onTouchStart} onTouchMove={onTouchMove} onTouchEnd={onTouchEnd}>
            <span className="bs-handle" aria-hidden="true" />
            <div className="bs-header-row">
              <div className="bs-title">{title}</div>
              {!hideClose && (
              <button type="button" className="bs-close" onClick={onClose} aria-label={t("bottomSheet.close")}>
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
              )}
            </div>
            {headerExtra && (
              // Own touches (typing, selecting) shouldn't drag the sheet.
              <div className="bs-header-extra" onTouchStart={(e) => e.stopPropagation()} onTouchMove={(e) => e.stopPropagation()} onTouchEnd={(e) => e.stopPropagation()}>
                {headerExtra}
              </div>
            )}
          </div>
          <div className={`bs-body${bodyClassName ? ` ${bodyClassName}` : ""}`}>{children}</div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
