// Hyperliquid Whales (Pro page "whales"): the biggest Hyperliquid accounts
// and their open positions (see _shared/hlWhales.ts).
//
// Why a server function: the leaderboard behind it is ~38 MB — far too big
// for a phone. This trims it to a few KB of JSON. Public market data only,
// so no user is needed (verify_jwt = false in config.toml).
//
// Response: { at, accounts: WhaleAccount[], positions: WhalePosition[],
//             marks: { [coin]: number }, cached: boolean }
// Cached in module memory for CACHE_MS; concurrent cold requests share one
// scan.
import { scanWhales, type WhalesSnapshot } from "../_shared/hlWhales.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-region",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "public, max-age=30" },
  });

const CACHE_MS = 90_000;
let cache: WhalesSnapshot | null = null;
let inflight: Promise<WhalesSnapshot> | null = null;

function refresh(): Promise<WhalesSnapshot> {
  if (!inflight) {
    inflight = scanWhales()
      .then((snap) => { cache = snap; return snap; })
      .finally(() => { inflight = null; });
  }
  return inflight;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (cache && Date.now() - cache.at < CACHE_MS) return json({ ...cache, cached: true });
  try {
    const snap = await refresh();
    return json({ ...snap, cached: false });
  } catch (e) {
    console.error("hl-whales failed:", e);
    // A stale snapshot beats an error page.
    if (cache) return json({ ...cache, cached: true, stale: true });
    return json({ error: String(e) }, 502);
  }
});
