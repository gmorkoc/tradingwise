import { Capacitor } from "@capacitor/core";
import { supabase } from "./supabase";

// Hidden record of alerts the app raises ON THE DEVICE (they never pass
// through a server push, so otherwise there's nothing to trace a wrong one
// with). Write-only table (client_alert_log): users can insert their own
// rows but never read them — nothing here is ever shown in the app.
// Fire-and-forget: never blocks or breaks the alert itself.
export interface ClientAlertEntry {
  kind: "price_alert";
  coin: string;
  direction?: "above" | "below";
  targetPrice?: number;
  price?: number;
  prevPrice?: number;
  chartedCoin?: string;
  details?: Record<string, unknown>;
}

export function logClientAlert(userId: string | null | undefined, e: ClientAlertEntry): void {
  if (!userId) return; // signed-in only (the table needs an owner)
  const platform = Capacitor.isNativePlatform() ? Capacitor.getPlatform() : "web";
  supabase
    .from("client_alert_log")
    .insert({
      user_id: userId,
      kind: e.kind,
      coin: e.coin,
      direction: e.direction ?? null,
      target_price: e.targetPrice ?? null,
      price: e.price ?? null,
      prev_price: e.prevPrice ?? null,
      charted_coin: e.chartedCoin ?? null,
      platform,
      details: e.details ?? null,
    })
    .then(({ error }) => { if (error) console.warn("client alert log failed:", error.message); });
}
