// "Customize" picker for the Markets row: choose up to 4 cards and their order.
// Desktop: a full-height panel sliding in from the right. Phones: the shared
// BottomSheet.
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { BottomSheet } from "./BottomSheet";
import { useAuth } from "../contexts/AuthContext";
import { MARKET_CARD_IDS, MAX_MARKET_CARDS, type MarketCardId } from "../services/marketCards";

export function MarketCardPicker({ open, onClose, cards, onChange, onReset }: {
  open: boolean;
  onClose: () => void;
  cards: MarketCardId[];
  onChange: (next: MarketCardId[]) => void;
  onReset: () => void;
}) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const full = cards.length >= MAX_MARKET_CARDS;
  const rest = MARKET_CARD_IDS.filter((id) => !cards.includes(id));
  const move = (i: number, d: -1 | 1) => {
    const n = [...cards]; const j = i + d;
    if (j < 0 || j >= n.length) return;
    [n[i], n[j]] = [n[j], n[i]]; onChange(n);
  };
  // Drag (mouse: HTML5 drag; touch: press the grip and slide):
  //  • an "on screen" card → another slot = reorder; → "More cards" = remove
  //  • a "More cards" card → a slot = insert there; if that makes 5, the
  //    last on-screen card drops back to "More cards"
  // over: a slot index (0..n-1), n = after the last one, or "off" = More cards.
  const [drag, setDrag] = useState<MarketCardId | null>(null);
  const [over, setOver] = useState<number | "off" | null>(null);
  const dropIt = (id: MarketCardId, target: number | "off") => {
    const from = cards.indexOf(id);
    if (target === "off") {
      if (from >= 0 && cards.length > 1) onChange(cards.filter((c) => c !== id));
      return;
    }
    // A "More cards" card dropped onto an on-screen card replaces it (that
    // card goes back to "More cards"); onto free space it's added at the end.
    if (from < 0) {
      if (target < cards.length) { const n = [...cards]; n[target] = id; onChange(n); }
      else if (cards.length < MAX_MARKET_CARDS) onChange([...cards, id]);
      return;
    }
    const n = cards.filter((c) => c !== id);
    const at = from >= 0 && from < target ? target - 1 : target;
    n.splice(Math.min(Math.max(0, at), n.length), 0, id);
    onChange(n.slice(0, MAX_MARKET_CARDS));
  };
  const endDrag = () => { if (drag && over !== null) dropIt(drag, over); setDrag(null); setOver(null); };
  const overAt = (x: number, y: number) => {
    const el = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-slot], [data-off]");
    if (!el) return;
    if (el.dataset.off !== undefined) { setOver("off"); return; }
    const i = Number(el.dataset.slot), r = el.getBoundingClientRect();
    // Inactive card: the card under the pointer is the one it replaces.
    if (drag && !cards.includes(drag)) { setOver(i); return; }
    setOver(y > r.top + r.height / 2 && el.dataset.end === undefined ? i + 1 : i);
  };
  const dragProps = (id: MarketCardId) => ({
    draggable: true,
    onDragStart: (e: React.DragEvent) => { setDrag(id); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", id); },
    onDragEnd: () => { setDrag(null); setOver(null); },
  });
  const grip = (id: MarketCardId) => (
    <span className="mkcp-grip" aria-hidden="true"
      onTouchStart={() => { setDrag(id); setOver(null); }}
      onTouchMove={(e) => { if (drag) { const tch = e.touches[0]; overAt(tch.clientX, tch.clientY); } }}
      onTouchEnd={endDrag}>
      <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><circle cx="9" cy="6" r="1.6" /><circle cx="15" cy="6" r="1.6" /><circle cx="9" cy="12" r="1.6" /><circle cx="15" cy="12" r="1.6" /><circle cx="9" cy="18" r="1.6" /><circle cx="15" cy="18" r="1.6" /></svg>
    </span>
  );
  const onSlotOver = (e: React.DragEvent) => { e.preventDefault(); overAt(e.clientX, e.clientY); };
  const onSlotDrop = (e: React.DragEvent) => { e.preventDefault(); endDrag(); };
  // Which on-screen card would be pushed out by this drop.
  const replacing = !!drag && !cards.includes(drag);
  const bumped = replacing && typeof over === "number" && over < cards.length ? cards[over] : null;
  const [desktop, setDesktop] = useState(() => window.matchMedia("(min-width: 901px)").matches);
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 901px)");
    const on = () => setDesktop(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  useEffect(() => {
    if (!open || !desktop) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, desktop, onClose]);

  const body = (
      <div className="mkcp">
        <p className="mkcp-sub">{t("marketCards.pickSub", { max: MAX_MARKET_CARDS })}</p>

        <div>
          <h3 className="mkcp-h">{t("marketCards.selected")} · {cards.length}/{MAX_MARKET_CARDS}</h3>
          <div className="mkcp-list" onDragOver={onSlotOver} onDrop={onSlotDrop}>
            {cards.map((id, i) => (
              <div key={id}
                data-slot={i}
                className={`mkcp-item mkcp-item--on${drag === id ? " mkcp-item--dragging" : ""}${!replacing && drag && over === i && drag !== id ? " mkcp-item--over" : ""}${!replacing && drag && over === i + 1 && i === cards.length - 1 && drag !== id ? " mkcp-item--over-after" : ""}${bumped === id ? " mkcp-item--bumped" : ""}`}
                {...dragProps(id)}
              >
                {grip(id)}
                <span className="mkcp-num">{i + 1}</span>
                <span className="mkcp-txt"><b>{t(`marketCards.names.${id}`)}</b><span>{t(`marketCards.desc.${id}`)}</span></span>
                <button type="button" className="mkcp-btn" aria-label={t("marketCards.moveUp")} disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
                <button type="button" className="mkcp-btn" aria-label={t("marketCards.moveDown")} disabled={i === cards.length - 1} onClick={() => move(i, 1)}>↓</button>
                <button type="button" className="mkcp-btn" aria-label={t("marketCards.remove")} disabled={cards.length <= 1} onClick={() => onChange(cards.filter((c) => c !== id))}>✕</button>
              </div>
            ))}
          </div>
        </div>

        <div>
          <h3 className="mkcp-h">{t("marketCards.available")}</h3>
          {full && <p className="mkcp-hint">{t("marketCards.full")}</p>}
          <div data-off="" className={`mkcp-list mkcp-list--off${drag && over === "off" && cards.includes(drag) ? " mkcp-list--drop" : ""}`} onDragOver={onSlotOver} onDrop={onSlotDrop}>
            {rest.map((id) => (
              <div key={id} className={`mkcp-item${drag === id ? " mkcp-item--dragging" : ""}`} {...dragProps(id)}>
                {grip(id)}
                <span className="mkcp-txt"><b>{t(`marketCards.names.${id}`)}</b><span>{t(`marketCards.desc.${id}`)}</span></span>
                <button type="button" className="mkcp-btn mkcp-btn--add" disabled={full} onClick={() => onChange([...cards, id])}>+ {t("marketCards.add")}</button>
              </div>
            ))}
          </div>
        </div>

        {!user && <p className="mkcp-hint">{t("marketCards.signInSync")}</p>}
        <div className="mkcp-foot">
          <button type="button" className="mkcp-reset" onClick={onReset}>{t("marketCards.reset")}</button>
          <button type="button" className="mkcp-done" onClick={onClose}>{t("marketCards.done")}</button>
        </div>
      </div>
  );

  if (desktop) {
    return createPortal(
      <div className={`mkcp-drawer-root${open ? " open" : ""}`} aria-hidden={!open}>
        <div className="mkcp-scrim" onClick={onClose} />
        <aside className="mkcp-drawer" role="dialog" aria-modal="true" aria-label={t("marketCards.pickTitle")}>
          <div className="mkcp-drawer-head">
            <h2>{t("marketCards.pickTitle")}</h2>
            <button type="button" className="mkcp-x" onClick={onClose} aria-label={t("common.close")}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" /></svg>
            </button>
          </div>
          <div className="mkcp-drawer-body">{body}</div>
        </aside>
      </div>,
      document.body,
    );
  }
  return (
    <BottomSheet open={open} onClose={onClose} title={t("marketCards.pickTitle")} ariaLabel={t("marketCards.pickTitle")}>
      {body}
    </BottomSheet>
  );
}
