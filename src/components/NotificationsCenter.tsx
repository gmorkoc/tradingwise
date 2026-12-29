import { useCallback, useEffect, useRef, useState } from "react";
import ReactDOM from "react-dom";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { useAuth } from "../contexts/AuthContext";
import {
  UserNotification, fetchNotifications, fetchUnreadNotificationCount,
  markNotificationRead, markAllNotificationsRead,
} from "../services/notifications";
import {
  WhaleLogEntry, WHALE_LOG_EVENT, getWhaleLog, markWhaleRead, markAllWhalesRead, whaleUnreadCount,
} from "../services/whaleLog";
import { routeNotificationTap } from "../utils/notificationRouting";
import { COIN_COLORS, COIN_GLYPHS } from "./PriceChart";
import "../styles/NotificationsCenter.css";

interface Props {
  open: boolean;
  onClose: () => void;
  /** Desktop: drop down under the bell (viewport px: top edge, right gap). */
  anchor?: { top: number; right: number; arrow?: number } | null;
  // Lets FloatingNavBar's badge stay accurate even before this panel has
  // ever been opened (mount-time count) and the instant something here
  // changes it (opened/marked read) — not just while open.
  onUnreadCountChange?: (count: number) => void;
  /** ⚙ in the header: the notification settings. */
  onOpenSettings?: () => void;
}

/** News headlines arrive HTML-encoded ("AMD&#x2019;s", "&amp;") — turn the
 *  entities back into characters (text only; nothing is rendered as HTML). */
function decodeEntities(s: string | null | undefined): string {
  if (!s || !s.includes("&")) return s ?? "";
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

// Avatar for notifications that aren't about a specific coin.
const TYPE_ICON: Record<string, string> = {
  buy_signal: "⚡",
  price_alert: "◉",
  strategy_alert: "⚑",
  coin_mention: "@",
  daily_brief: "📰",
  breaking_news: "🚨",
  agent_watch: "🤖",
  agent_position_close: "🤖",
  upgrade_reminder: "✦",
};

type Tab = "all" | "prices" | "signals" | "news" | "whales";
const TABS: Tab[] = ["all", "prices", "signals", "news", "whales"];
const TAB_TYPES: Record<Exclude<Tab, "all" | "whales">, string[]> = {
  prices: ["price_alert"],
  signals: ["buy_signal", "strategy_alert", "agent_watch", "agent_position_close"],
  news: ["daily_brief", "breaking_news", "coin_mention"],
};

/** One row in the list — a server notification or an on-device whale alert. */
type Row =
  | { kind: "notif"; at: number; n: UserNotification }
  | { kind: "whale"; at: number; w: WhaleLogEntry }
  /** All tab only: 2+ whale alerts in a row, folded into one card. */
  | { kind: "whaleStack"; at: number; ws: WhaleLogEntry[] };

const startOfToday = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); };

/** Today: "12:07 AM"; earlier: "Dec 18". */
function formatWhen(at: number, lang: string): string {
  const d = new Date(at);
  return at >= startOfToday()
    ? d.toLocaleTimeString(lang, { hour: "numeric", minute: "2-digit" })
    : d.toLocaleDateString(lang, { month: "short", day: "numeric" });
}

const fmtBtc = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: n >= 100 ? 0 : 1 });
function fmtUsdShort(n: number): string {
  if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `$${(n / 1e3).toFixed(0)}K`;
  return `$${n.toFixed(0)}`;
}

function whaleTitle(w: WhaleLogEntry, t: TFunction): string {
  const base = t("notificationsCenter.whaleTitle", { amount: fmtBtc(w.amount) });
  if (w.sentiment === "bullish") return `${base} · ${t("notificationsCenter.bullish")}`;
  if (w.sentiment === "bearish") return `${base} · ${t("notificationsCenter.bearish")}`;
  return base;
}

export function NotificationsCenter({ open, onClose, onUnreadCountChange, anchor, onOpenSettings }: Props) {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const [items, setItems] = useState<UserNotification[]>([]);
  const [whales, setWhales] = useState<WhaleLogEntry[]>(getWhaleLog);
  const [loading, setLoading] = useState(false);
  const [tab, setTab] = useState<Tab>("all");
  // Unread on the server; the badge adds the device's unread whale alerts.
  const serverUnreadRef = useRef(0);
  const report = useCallback(() => {
    onUnreadCountChange?.(serverUnreadRef.current + whaleUnreadCount());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Mount-time unread count — so the floating nav's badge is right even
  // before anyone has ever opened the panel.
  useEffect(() => {
    if (!user) return;
    fetchUnreadNotificationCount(user.id).then((c) => { serverUnreadRef.current = c; report(); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  // New whale alerts land in the list (and the badge) as they're logged.
  useEffect(() => {
    const onWhale = () => { setWhales(getWhaleLog()); report(); };
    window.addEventListener(WHALE_LOG_EVENT, onWhale);
    return () => window.removeEventListener(WHALE_LOG_EVENT, onWhale);
  }, [report]);

  const refresh = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    const rows = await fetchNotifications(user.id);
    setItems(rows);
    setLoading(false);
    serverUnreadRef.current = rows.filter((r) => !r.read).length;
    report();
  }, [user, report]);

  useEffect(() => { if (open) { refresh(); setWhales(getWhaleLog()); } }, [open, refresh]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const handleTapItem = (n: UserNotification) => {
    onClose();
    if (!n.read) {
      setItems((prev) => {
        const next = prev.map((p) => (p.id === n.id ? { ...p, read: true } : p));
        serverUnreadRef.current = next.filter((p) => !p.read).length;
        report();
        return next;
      });
      markNotificationRead(n.id);
    }
    routeNotificationTap(n.data);
  };

  const handleTapWhale = (w: WhaleLogEntry) => {
    if (!w.read) markWhaleRead(w.id);
    if (w.hash && !w.hash.startsWith("fake")) {
      window.open(`https://mempool.space/tx/${w.hash}`, "_blank", "noopener");
    }
  };

  const handleMarkAllRead = () => {
    if (user) {
      setItems((prev) => prev.map((p) => ({ ...p, read: true })));
      serverUnreadRef.current = 0;
      markAllNotificationsRead(user.id);
    }
    markAllWhalesRead();
    report();
  };

  const rows: Row[] = [];
  if (tab !== "whales") {
    for (const n of items) {
      if (tab !== "all" && !TAB_TYPES[tab].includes(n.type)) continue;
      rows.push({ kind: "notif", at: new Date(n.created_at).getTime(), n });
    }
  }
  if (tab === "all" || tab === "whales") {
    for (const w of whales) rows.push({ kind: "whale", at: w.time, w });
  }
  rows.sort((a, b) => b.at - a.at);

  const today = startOfToday();
  const weekAgo = today - 6 * 86_400_000;
  const groups: Array<{ key: string; label: string; rows: Row[] }> = [
    { key: "today", label: t("notificationsCenter.today"), rows: rows.filter((r) => r.at >= today) },
    { key: "week", label: t("notificationsCenter.last7"), rows: rows.filter((r) => r.at < today && r.at >= weekAgo) },
    { key: "earlier", label: t("notificationsCenter.earlier"), rows: rows.filter((r) => r.at < weekAgo) },
  ].filter((g) => g.rows.length > 0);
  // All tab: whale alerts can arrive by the dozen, so each run of 2+ in a row
  // folds into one stacked card (tap → Whale alerts tab). Nothing else stacks.
  if (tab === "all") {
    for (const g of groups) {
      const out: Row[] = [];
      for (const r of g.rows) {
        const last = out[out.length - 1];
        if (r.kind !== "whale") { out.push(r); continue; }
        if (last?.kind === "whaleStack") last.ws.push(r.w);
        else if (last?.kind === "whale") out[out.length - 1] = { kind: "whaleStack", at: last.at, ws: [last.w, r.w] };
        else out.push(r);
      }
      g.rows = out;
    }
  }

  const anyUnread = items.some((i) => !i.read) || whales.some((w) => !w.read);
  const lang = i18n.language || undefined;

  const renderRow = (r: Row) => {
    if (r.kind === "whaleStack") {
      const top = r.ws[0];
      const unread = r.ws.some((w) => !w.read);
      return (
        <button key={`ws-${top.id}`} type="button" className="notif-card notif-card--stack" onClick={() => setTab("whales")}>
          <span className="notif-card-avatar notif-card-avatar--whale" aria-hidden="true">🐋</span>
          <span className="notif-card-main">
            <span className="notif-card-top">
              <span className="notif-card-title">{t("notificationsCenter.whaleStack", { count: r.ws.length })}</span>
              <span className="notif-card-when">{formatWhen(top.time, lang ?? "en")}</span>
              {unread && <span className="notif-card-dot" />}
            </span>
            <span className="notif-card-body">
              {t("notificationsCenter.whaleStackLatest", { title: whaleTitle(top, t) })}{top.usd ? ` · ≈ ${fmtUsdShort(top.usd)}` : ""}
            </span>
          </span>
        </button>
      );
    }
    if (r.kind === "whale") {
      const w = r.w;
      const tone = w.sentiment === "bullish" ? "up" : w.sentiment === "bearish" ? "down" : "";
      return (
        <button key={`w-${w.id}`} type="button" className="notif-card" onClick={() => handleTapWhale(w)}>
          <span className="notif-card-avatar notif-card-avatar--whale" aria-hidden="true">🐋</span>
          <span className="notif-card-main">
            <span className="notif-card-top">
              <span className={`notif-card-title${tone ? ` notif-card-title--${tone}` : ""}`}>{whaleTitle(w, t)}</span>
              <span className="notif-card-when">{formatWhen(w.time, lang ?? "en")}</span>
              {!w.read && <span className="notif-card-dot" />}
            </span>
            <span className="notif-card-body">
              {w.usd ? `≈ ${fmtUsdShort(w.usd)} · ` : ""}{w.from} → {w.to}
            </span>
          </span>
        </button>
      );
    }
    const n = r.n;
    const coin = (n.data?.coin ?? "").toUpperCase();
    const hasCoin = !!coin && !!(COIN_COLORS[coin] || COIN_GLYPHS[coin]);
    return (
      <button key={`n-${n.id}`} type="button" className="notif-card" onClick={() => handleTapItem(n)}>
        {hasCoin ? (
          <span className="notif-card-avatar" style={{ background: COIN_COLORS[coin] ?? "#6b7280" }} aria-hidden="true">
            {COIN_GLYPHS[coin] ?? coin[0]}
          </span>
        ) : (
          <span className="notif-card-avatar notif-card-avatar--type" aria-hidden="true">{TYPE_ICON[n.type] ?? "🔔"}</span>
        )}
        <span className="notif-card-main">
          <span className="notif-card-top">
            <span className="notif-card-title">{decodeEntities(n.title)}</span>
            <span className="notif-card-when">{formatWhen(r.at, lang ?? "en")}</span>
            {!n.read && <span className="notif-card-dot" />}
          </span>
          <span className="notif-card-body">{decodeEntities(n.body)}</span>
        </span>
      </button>
    );
  };

  return ReactDOM.createPortal(
    <>
      <div className="notif-backdrop" onClick={onClose} />
      <div
        className={`notif-panel${anchor ? " notif-panel--drop" : ""}`}
        style={anchor ? ({ top: anchor.top, right: anchor.right, ["--notif-arrow" as string]: `${anchor.arrow ?? 24}px` }) : undefined}
      >
        {anchor && <span className="notif-arrow" aria-hidden="true" />}
        <div className="notif-head">
          {/* Desktop dropdown (anchored under the bell): a close X. Phones keep the back arrow. */}
          <button type="button" className="notif-round-btn" onClick={onClose} aria-label={anchor ? t("notificationsCenter.close") : t("notificationsCenter.back")}>
            {anchor
              ? <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><line x1="6" y1="6" x2="18" y2="18" /><line x1="18" y1="6" x2="6" y2="18" /></svg>
              : <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><line x1="19" y1="12" x2="5" y2="12" /><polyline points="12 19 5 12 12 5" /></svg>}
          </button>
          <span className="notif-head-title">{t("notificationsCenter.title")}</span>
          {onOpenSettings ? (
            <button type="button" className="notif-round-btn" onClick={onOpenSettings} aria-label={t("notificationsCenter.settings")}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3.2" /><path d="M12 2.5v2.6M12 18.9v2.6M2.5 12h2.6M18.9 12h2.6M5.3 5.3l1.85 1.85M16.85 16.85l1.85 1.85M5.3 18.7l1.85-1.85M16.85 7.15l1.85-1.85" /></svg>
            </button>
          ) : <span className="notif-round-btn notif-round-btn--ghost" aria-hidden="true" />}
        </div>

        <div className="notif-tabs" role="tablist">
          {TABS.map((k) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={tab === k}
              className={`notif-tab${tab === k ? " notif-tab--on" : ""}`}
              onClick={() => setTab(k)}
            >
              {t(`notificationsCenter.tabs.${k}`)}
            </button>
          ))}
        </div>

        <div className="notif-list">
          {user && loading && items.length === 0 && tab !== "whales" && whales.length === 0 && (
            <p className="notif-empty">{t("notificationsCenter.loading")}</p>
          )}
          {!(user && loading && items.length === 0) && rows.length === 0 && (
            <p className="notif-empty">{t(tab === "whales" ? "notificationsCenter.emptyWhales" : tab === "all" ? "notificationsCenter.empty" : "notificationsCenter.emptyTab")}</p>
          )}
          {groups.map((g, gi) => (
            <section key={g.key} className="notif-group">
              {(gi > 0 || g.key !== "today" || anyUnread) && (
                <div className="notif-group-head">
                  <h3 className="notif-group-title">{g.key === "today" ? "" : g.label}</h3>
                  {gi === 0 && anyUnread && (
                    <button type="button" className="notif-mark-all" onClick={handleMarkAllRead}>{t("notificationsCenter.markAllRead")}</button>
                  )}
                </div>
              )}
              {g.rows.map(renderRow)}
            </section>
          ))}
        </div>
      </div>
    </>,
    document.body
  );
}
