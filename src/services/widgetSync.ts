import { Capacitor, registerPlugin } from "@capacitor/core";
import i18n from "i18next";
import { CATALOG } from "./coinCatalog";

// Same default as Watchlist.tsx's DEFAULT_IDS (not imported, to keep that
// component out of the start-up bundle).
const DEFAULT_IDS = ["bitcoin", "ethereum", "solana", "ripple"];

// Sends the watchlist (and the app's language) to the iOS Home Screen
// widget through WidgetBridgePlugin.swift. Several places edit the
// watchlist (watchlistCoins_v1), so instead of hooking each one we sync on
// start-up and whenever the app goes to the background — exactly when the
// user can see the Home Screen. The native side skips unchanged data.

interface WidgetBridgePlugin {
  setWatchlist(opts: {
    coins: { id: string; symbol: string; name: string }[];
    lang: string;
    // Every coin the widget's "Edit Widget" coin picker can offer.
    catalog: { id: string; symbol: string; name: string }[];
    // Agent ready widget: can this user chat with the agent?
    agent?: AgentAccess;
  }): Promise<void>;
}
const WidgetBridge = registerPlugin<WidgetBridgePlugin>("WidgetBridge");

export type AgentAccess = "ok" | "upgrade" | "signin";
// Unknown until App.tsx reports it (auth + plan loaded); not sent before.
let agentAccess: AgentAccess | undefined;

/** App.tsx calls this once auth and the plan have loaded (and on change). */
export function setWidgetAgentAccess(a: AgentAccess) {
  if (a === agentAccess) return;
  agentAccess = a;
  syncWidget();
}

function readIds(): string[] {
  try {
    const s = JSON.parse(localStorage.getItem("watchlistCoins_v1") ?? "null");
    return Array.isArray(s) && s.length ? s : DEFAULT_IDS;
  } catch {
    return DEFAULT_IDS;
  }
}

export function syncWidget() {
  if (Capacitor.getPlatform() !== "ios") return;
  const coins = readIds()
    .map((id) => CATALOG.find((c) => c.id === id))
    .filter((c): c is NonNullable<typeof c> => !!c)
    .map((c) => ({ id: c.id, symbol: c.symbol, name: c.name }));
  const lang = (i18n.language || "en").slice(0, 2);
  const catalog = CATALOG.map((c) => ({ id: c.id, symbol: c.symbol, name: c.name }));
  WidgetBridge.setWatchlist({ coins, lang, catalog, ...(agentAccess ? { agent: agentAccess } : {}) }).catch(() => { /* older build without the plugin */ });
}

export function startWidgetSync() {
  if (Capacitor.getPlatform() !== "ios") return;
  syncWidget();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") syncWidget();
  });
  i18n.on("languageChanged", syncWidget);
}
