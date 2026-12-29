import { supabaseAdmin, getAccessToken } from "../_shared/fcm.ts";

// Dynamic Island live price. Every minute (pg_cron, see
// 20261223140000_live_activity_push.sql): for each Live Activity the app
// registered in live_activity_tokens, send the coin's current price as an
// ActivityKit "update" push through FCM (FCM routes it with the device's
// FCM token + the activity's push token). Activities older than iOS's 8h
// limit are dropped; tokens FCM/APNs reject are deleted.

const CRON_SECRET = Deno.env.get("CRON_SECRET")!;
const FIREBASE_PROJECT_ID = Deno.env.get("FIREBASE_PROJECT_ID")!;
const MAX_AGE_MS = 8 * 60 * 60 * 1000;

type Row = { token: string; fcm_token: string; symbol: string };
type Quote = {
  price: number; changePct: number; high?: number; low?: number; volume?: number;
  spark?: number[]; sparkStart?: number; // closes oldest first; first close time (unix s)
};
const HOSTS = ["https://data-api.binance.vision", "https://api.binance.com"];
// ActivityKit decodes Date as seconds since 2001-01-01.
const APPLE_EPOCH = 978307200;

async function fetchPrices(symbols: string[]): Promise<Map<string, Quote>> {
  const out = new Map<string, Quote>();
  const pairs = JSON.stringify(symbols.map((s) => `${s}USDT`));
  for (const host of HOSTS) {
    try {
      const res = await fetch(`${host}/api/v3/ticker/24hr?symbols=${encodeURIComponent(pairs)}`);
      if (!res.ok) continue;
      for (const r of (await res.json()) as Record<string, string>[]) {
        const price = parseFloat(r.lastPrice);
        if (!(price > 0)) continue;
        const pos = (v: string | undefined) => { const n = parseFloat(v ?? ""); return n > 0 && isFinite(n) ? n : undefined; };
        out.set(r.symbol.replace(/USDT$/, ""), {
          price, changePct: parseFloat(r.priceChangePercent ?? "0") || 0,
          high: pos(r.highPrice), low: pos(r.lowPrice), volume: pos(r.quoteVolume),
        });
      }
      break;
    } catch { /* try next host */ }
  }
  return out;
}

// Same series as the app (liveActivity.ts): the last 24 COMPLETED hourly
// candles' closes, each at its close time; the widget adds the live price.
async function fetchSpark(symbol: string): Promise<{ spark: number[]; sparkStart: number } | null> {
  for (const host of HOSTS) {
    try {
      const res = await fetch(`${host}/api/v3/klines?symbol=${symbol}USDT&interval=1h&limit=25`);
      if (!res.ok) continue;
      const rows = ((await res.json()) as (string | number)[][]).slice(0, -1)
        .filter((k) => parseFloat(String(k[4])) > 0);
      if (rows.length < 2) return null;
      return {
        spark: rows.map((k) => Number(parseFloat(String(k[4])).toPrecision(6))),
        sparkStart: Math.floor(Number(rows[0][6]) / 1000) + 1, // close time (ms, ends at :59.999)
      };
    } catch { /* try next host */ }
  }
  return null;
}

async function sendUpdate(accessToken: string, row: Row, p: Quote): Promise<"ok" | "gone" | "err"> {
  const now = Math.floor(Date.now() / 1000);
  const state: Record<string, unknown> = { price: p.price, changePct: p.changePct, updatedAt: now - APPLE_EPOCH };
  if (p.high) state.high = p.high;
  if (p.low) state.low = p.low;
  if (p.volume) state.volume = p.volume;
  if (p.spark && p.sparkStart) { state.spark = p.spark; state.sparkStart = p.sparkStart - APPLE_EPOCH; }
  const res = await fetch(`https://fcm.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/messages:send`, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      message: {
        token: row.fcm_token,
        apns: {
          live_activity_token: row.token,
          headers: { "apns-priority": "5" },
          payload: {
            aps: {
              timestamp: now,
              event: "update",
              "content-state": state,
              "stale-date": now + 15 * 60,
            },
          },
        },
      },
    }),
  });
  if (res.ok) return "ok";
  const text = await res.text();
  if (res.status === 404 || /UNREGISTERED|BadDeviceToken/i.test(text)) return "gone";
  console.error("live-activity send failed", res.status, text.slice(0, 300));
  return "err";
}

Deno.serve(async (req) => {
  if (req.headers.get("x-cron-secret") !== CRON_SECRET) return new Response("Unauthorized", { status: 401 });

  const cutoff = new Date(Date.now() - MAX_AGE_MS).toISOString();
  await supabaseAdmin.from("live_activity_tokens").delete().lt("updated_at", cutoff);
  const { data, error } = await supabaseAdmin
    .from("live_activity_tokens").select("token, fcm_token, symbol").gte("updated_at", cutoff).limit(5000);
  if (error) return new Response(JSON.stringify({ error: error.message }), { status: 500 });
  const rows = (data ?? []) as Row[];
  if (!rows.length) return Response.json({ sent: 0 });

  const symbols = [...new Set(rows.map((r) => r.symbol))];
  const prices = await fetchPrices(symbols);
  await Promise.all(symbols.map(async (s) => {
    const q = prices.get(s);
    const sp = q ? await fetchSpark(s) : null;
    if (q && sp) Object.assign(q, sp);
  }));
  const accessToken = await getAccessToken();
  let sent = 0, failed = 0;
  const gone: string[] = [];
  for (let i = 0; i < rows.length; i += 50) {
    await Promise.all(rows.slice(i, i + 50).map(async (r) => {
      const p = prices.get(r.symbol);
      if (!p) return;
      const res = await sendUpdate(accessToken, r, p);
      if (res === "ok") sent++; else if (res === "gone") gone.push(r.token); else failed++;
    }));
  }
  if (gone.length) await supabaseAdmin.from("live_activity_tokens").delete().in("token", gone);
  return Response.json({ sent, failed, removed: gone.length });
});
