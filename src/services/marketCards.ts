// Personalised Markets row: which cards to show, in which order.
// Saved on this device (localStorage) for everyone, and on the account
// (profiles.market_cards) when signed in, so it follows the user around.
import { useCallback, useEffect, useState } from "react";
import { supabase } from "./supabase";
import { useAuth } from "../contexts/AuthContext";

export const MARKET_CARD_IDS = [
  "status", "trending", "derivs", "hot",
  "movers", "etf", "whales", "volatility", "macro",
  "funding", "longshort", "taker", "trades",
  "watchlist", "portfolio", "alerts",
] as const;
export type MarketCardId = (typeof MARKET_CARD_IDS)[number];

export const DEFAULT_MARKET_CARDS: MarketCardId[] = ["status", "trending", "derivs", "hot"];
export const MAX_MARKET_CARDS = 4;

const KEY = "marketCards_v1";
const EVENT = "market-cards-changed";

function clean(v: unknown): MarketCardId[] | null {
  if (!Array.isArray(v)) return null;
  const out = v.filter((x): x is MarketCardId => (MARKET_CARD_IDS as readonly string[]).includes(x as string));
  const uniq = Array.from(new Set(out)).slice(0, MAX_MARKET_CARDS);
  return uniq.length ? uniq : null;
}

function readLocal(): MarketCardId[] | null {
  try { return clean(JSON.parse(localStorage.getItem(KEY) ?? "null")); } catch { return null; }
}

function writeLocal(cards: MarketCardId[]) {
  try { localStorage.setItem(KEY, JSON.stringify(cards)); } catch { /* ignore */ }
  window.dispatchEvent(new CustomEvent(EVENT, { detail: cards }));
}

export function useMarketCards() {
  const { user, profile } = useAuth();
  const [cards, setCards] = useState<MarketCardId[]>(() => readLocal() ?? DEFAULT_MARKET_CARDS);

  // Account copy wins once it loads (signed in on another device).
  const remote = clean((profile as { market_cards?: unknown } | null)?.market_cards);
  const remoteKey = remote?.join(",") ?? "";
  useEffect(() => {
    if (remote) { setCards(remote); writeLocal(remote); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remoteKey]);

  // Keep every mounted copy (desktop row, phone row, picker) in sync.
  useEffect(() => {
    const on = (e: Event) => { const c = clean((e as CustomEvent).detail); if (c) setCards(c); };
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, []);

  const save = useCallback((next: MarketCardId[]) => {
    const c = clean(next) ?? DEFAULT_MARKET_CARDS;
    setCards(c);
    writeLocal(c);
    if (user) {
      supabase.from("profiles").update({ market_cards: c }).eq("id", user.id)
        .then(({ error }) => { if (error) console.warn("market cards sync failed:", error.message); });
    }
  }, [user]);

  return { cards, save, reset: () => save(DEFAULT_MARKET_CARDS) };
}
