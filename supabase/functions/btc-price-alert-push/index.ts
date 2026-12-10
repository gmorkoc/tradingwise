import { supabaseAdmin, getAccessToken, sendPush, getSoundsByUser } from "../_shared/fcm.ts";
import { logNotifications } from "../_shared/notificationLog.ts";
import { sendWebPush, getWebPushSubscriptions } from "../_shared/webpush.ts";

// Server-side twin of useBtcMoveAlert.ts's anchor/threshold logic, but with
// a much larger threshold since this fires a push notification (interrupts
// the user even with the app closed) rather than an in-app toast. Runs on a
// cron schedule (see the pg_cron job set up in the matching migration) since
// there's no client tab open to poll from.
const THRESHOLD = 250;
// Round-$1k crossings must clear the line by this much (anti-chop).
const LEVEL_BUFFER = 100;

const CRON_SECRET = Deno.env.get("CRON_SECRET")!;

// Prices: Binance (matches the chart), then Coinbase, then OKX — see getPrice.
const priceCache = new Map<string, number>();
async function getPrice(coin: string): Promise<number | null> {
  if (priceCache.has(coin)) return priceCache.get(coin)!;
  // Binance first — the chart and every alert level are Binance USDT
  // prices, so this fires exactly when the chart crosses the level. The
  // cron job pins this function to Frankfurt (x-region header) because
  // Binance refuses US requests; the public data mirror is tried first.
  for (const host of ["https://data-api.binance.vision", "https://api.binance.com"]) {
    try {
      const res = await fetch(`${host}/api/v3/ticker/price?symbol=${coin}USDT`);
      if (!res.ok) continue;
      const price = parseFloat((await res.json())?.price);
      if (Number.isFinite(price) && price > 0) { priceCache.set(coin, price); return price; }
    } catch { /* next source */ }
  }
  // Fallbacks: Coinbase (USD), then OKX (USDT) for coins Coinbase doesn't list.
  try {
    const res = await fetch(`https://api.coinbase.com/v2/prices/${coin}-USD/spot`);
    if (res.ok) {
      const { data } = await res.json();
      const price = parseFloat(data?.amount);
      if (Number.isFinite(price) && price > 0) { priceCache.set(coin, price); return price; }
    }
  } catch { /* fall through */ }
  // Coins Coinbase doesn't list: OKX spot (USDT), so their alerts still fire.
  try {
    const res = await fetch(`https://www.okx.com/api/v5/market/ticker?instId=${coin}-USDT`);
    if (res.ok) {
      const j = await res.json();
      const price = parseFloat(j?.data?.[0]?.last);
      if (Number.isFinite(price) && price > 0) { priceCache.set(coin, price); return price; }
    }
  } catch { /* no price */ }
  return null;
}

Deno.serve(async (req) => {
  // The cache only dedupes within ONE run. Supabase keeps the function warm
  // between the per-minute cron calls, so without this the first price ever
  // fetched was reused forever — the price never moved and no alert fired.
  priceCache.clear();
  // verify_jwt is off for this function (see supabase/config.toml) since its
  // only caller is the pg_cron job, not a signed-in client — this header is
  // the substitute check.
  if (req.headers.get("x-cron-secret") !== CRON_SECRET) {
    return new Response("Unauthorized", { status: 401 });
  }

  const btcPrice = await getPrice("BTC");
  if (btcPrice == null) return new Response("Failed to fetch BTC price", { status: 502 });

  let accessToken: string | null = null;
  const ensureAccessToken = async () => accessToken ??= await getAccessToken();

  // --- Flat $50 BTC move alert (server-side twin of useBtcMoveAlert.ts) ---
  let btcResult: Record<string, unknown> = { price: btcPrice, moved: false };
  {
    const { data: state } = await supabaseAdmin
      .from("btc_price_alert_state")
      .select("anchor_price")
      .eq("id", 1)
      .single();

    const anchor = state?.anchor_price;
    if (anchor == null) {
      await supabaseAdmin.from("btc_price_alert_state").update({ anchor_price: btcPrice, updated_at: new Date().toISOString() }).eq("id", 1);
      btcResult = { price: btcPrice, moved: false, reason: "anchor initialized" };
    } else if (Math.abs(btcPrice - anchor) >= THRESHOLD) {
      const diff = btcPrice - anchor;
      await supabaseAdmin.from("btc_price_alert_state").update({ anchor_price: btcPrice, updated_at: new Date().toISOString() }).eq("id", 1);

      const { data: eligible } = await supabaseAdmin.from("profiles").select("id").eq("notify_price_alerts", true);
      const { data: tokens } = eligible && eligible.length > 0
        ? await supabaseAdmin.from("device_push_tokens").select("token, user_id").in("user_id", eligible.map(u => u.id))
        : { data: [] as { token: string; user_id: string }[] };
      if (tokens && tokens.length > 0) {
        const direction = diff > 0 ? "up" : "down";
        const title = `BTC ${direction === "up" ? "▲" : "▼"} $${Math.round(btcPrice).toLocaleString("en-US")}`;
        const body = `${direction === "up" ? "+" : "-"}$${Math.round(Math.abs(diff)).toLocaleString("en-US")} move`;
        const pushData = { type: "price_alert", coin: "BTC" };
        const soundByUser = await getSoundsByUser(tokens.map(t => t.user_id));
        const token = await ensureAccessToken();
        const results = await Promise.all(tokens.map(({ token: t, user_id }) => sendPush(token, t, title, body, soundByUser.get(user_id) ?? "bell", pushData)));
        const uniqueUserIds = [...new Set(tokens.map(t => t.user_id))];
        await logNotifications(uniqueUserIds.map((userId) => ({ userId, type: "price_alert", title, body, data: pushData })));
        btcResult = { price: btcPrice, moved: true, sent: results.filter(Boolean).length, total: tokens.length };
      } else {
        btcResult = { price: btcPrice, moved: true, sent: 0 };
      }
    }
  }

  // --- Round $1,000 level crossings ("BTC breaks $48,000") ---
  // State is the $1k bucket the price was last confirmed in. A crossing only
  // counts once the price is LEVEL_BUFFER past the round number, so chop
  // right on the line ($47,990 ↔ $48,010) can't fire repeatedly.
  let levelResult: Record<string, unknown> = { crossed: false };
  {
    const { data: state } = await supabaseAdmin
      .from("btc_price_alert_state").select("last_k_level").eq("id", 1).single();
    const last = state?.last_k_level as number | null | undefined;
    let next: number | null = null;
    let msg: { title: string; body: string } | null = null;
    const fmt = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
    if (last == null) {
      next = Math.floor(btcPrice / 1000);
      levelResult = { crossed: false, reason: "level initialized", level: next * 1000 };
    } else if (btcPrice >= (last + 1) * 1000 + LEVEL_BUFFER) {
      next = Math.floor((btcPrice - LEVEL_BUFFER) / 1000);
      const level = next * 1000; // highest round number crossed
      const skipped = next - last > 1 ? ` (through ${next - last} levels)` : "";
      msg = { title: `BTC ▲ breaks ${fmt(level)}`, body: `Bitcoin is up through ${fmt(level)}${skipped} — now ${fmt(btcPrice)}.` };
    } else if (btcPrice <= last * 1000 - LEVEL_BUFFER) {
      next = Math.floor((btcPrice + LEVEL_BUFFER) / 1000);
      const level = (next + 1) * 1000; // lowest round number lost
      const skipped = last - next > 1 ? ` (through ${last - next} levels)` : "";
      msg = { title: `BTC ▼ loses ${fmt(level)}`, body: `Bitcoin dropped below ${fmt(level)}${skipped} — now ${fmt(btcPrice)}.` };
    }
    if (next != null && next !== last) {
      // Claim the new level first (compare-and-set) so overlapping runs
      // can't both push the same crossing.
      let q = supabaseAdmin.from("btc_price_alert_state").update({ last_k_level: next }).eq("id", 1);
      q = last == null ? q.is("last_k_level", null) : q.eq("last_k_level", last);
      const { data: claimed } = await q.select("id");
      if (claimed?.length && msg) {
        const { data: eligible } = await supabaseAdmin.from("profiles").select("id, alert_sound").eq("notify_price_alerts", true);
        const users = eligible ?? [];
        const ids = users.map((u) => u.id);
        const soundBy = new Map(users.map((u) => [u.id, u.alert_sound as string | null]));
        const pushData = { type: "price_alert", coin: "BTC" };
        const { data: tokens } = ids.length
          ? await supabaseAdmin.from("device_push_tokens").select("token, user_id").in("user_id", ids)
          : { data: [] as { token: string; user_id: string }[] };
        const { data: webSubs } = ids.length
          ? await supabaseAdmin.from("web_push_subscriptions").select("endpoint, p256dh, auth").in("user_id", ids)
          : { data: [] as { endpoint: string; p256dh: string; auth: string }[] };
        let sent = 0;
        if (tokens?.length) {
          const token = await ensureAccessToken();
          const r = await Promise.all(tokens.map(({ token: t, user_id }) =>
            sendPush(token, t, msg!.title, msg!.body, soundBy.get(user_id) ?? "bell", pushData, "time-sensitive")));
          sent = r.filter(Boolean).length;
        }
        const web = await Promise.all((webSubs ?? []).map((s) => sendWebPush(s, msg!.title, msg!.body, pushData)));
        await logNotifications(ids.map((userId) => ({ userId, type: "price_alert", title: msg!.title, body: msg!.body, data: pushData })));
        levelResult = { crossed: true, ...msg, sent, total: tokens?.length ?? 0, web: web.filter((w) => w.ok).length };
      }
    }
  }

  // --- User-set target price alerts, any coin (server-side twin of the
  // localStorage alerts in PriceAlerts.tsx — "has the price reached the
  // target" rather than PriceAlerts.tsx's exact crossing check, since this
  // only samples once a minute) ---
  const { data: pending } = await supabaseAdmin
    .from("price_alerts")
    .select("id, user_id, coin, target_price, direction")
    .eq("triggered", false);

  let userAlertsFired = 0;
  for (const alert of pending ?? []) {
    const price = alert.coin === "BTC" ? btcPrice : await getPrice(alert.coin);
    if (price == null) continue;
    const hit = alert.direction === "above" ? price >= alert.target_price : price <= alert.target_price;
    if (!hit) continue;

    await supabaseAdmin.from("price_alerts").update({ triggered: true }).eq("id", alert.id);

    const { data: userProfile } = await supabaseAdmin.from("profiles").select("alert_sound, notify_price_alerts").eq("id", alert.user_id).single();
    if (userProfile?.notify_price_alerts === false) continue;

    // Every device the user has: the iOS app (FCM → APNs, works with the
    // app closed or killed) and any browsers with web push turned on.
    const { data: userTokens } = await supabaseAdmin.from("device_push_tokens").select("token").eq("user_id", alert.user_id);
    const webSubs = await getWebPushSubscriptions(alert.user_id);
    if ((!userTokens || userTokens.length === 0) && webSubs.length === 0) continue;

    const title = `${alert.coin} ${alert.direction === "above" ? "▲" : "▼"} $${price.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
    const body = `${alert.direction === "above" ? "Went above" : "Dropped below"} your $${alert.target_price.toLocaleString("en-US", { maximumFractionDigits: 2 })} alert`;
    const pushData = { type: "price_alert", coin: alert.coin };
    if (userTokens && userTokens.length > 0) {
      const token = await ensureAccessToken();
      await Promise.all(userTokens.map(({ token: t }) => sendPush(token, t, title, body, userProfile?.alert_sound ?? "bell", pushData)));
    }
    await Promise.all(webSubs.map((s) => sendWebPush(s, title, body, pushData)));
    await logNotifications([{ userId: alert.user_id, type: "price_alert", title, body, data: pushData }]);
    userAlertsFired++;
  }

  return new Response(JSON.stringify({ btc: btcResult, level: levelResult, userAlertsFired }), { headers: { "Content-Type": "application/json" } });
});
