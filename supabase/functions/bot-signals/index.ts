// Internal trading bot — admin-only live preview: for every enabled coin, the
// signals and what the bot's rules would do right now. Read-only: places no
// orders. Also reports whether the Coinbase key is configured.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { evaluateCoin, BotCoin, BotStrategy } from "../_shared/botStrategy.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const token = (req.headers.get("Authorization") ?? "").replace("Bearer ", "");
    if (!token) return json({ error: "unauthorized" }, 401);
    const { data: { user } } = await createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!).auth.getUser(token);
    if (!user) return json({ error: "unauthorized" }, 401);
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data: isAdmin } = await admin.from("bot_admins").select("user_id").eq("user_id", user.id).maybeSingle();
    if (!isAdmin) return json({ error: "forbidden" }, 403);

    const { data: cfg } = await admin.from("bot_config").select("coins, strategy").eq("id", 1).maybeSingle();
    const coins = ((cfg?.coins ?? []) as BotCoin[]).filter((c) => c.enabled);
    const strategy = cfg?.strategy as BotStrategy;
    const signals = await Promise.all(coins.map((c) => evaluateCoin(c, strategy)));
    return json({
      at: new Date().toISOString(),
      coinbaseConfigured: !!(Deno.env.get("COINBASE_API_KEY_NAME") && Deno.env.get("COINBASE_API_PRIVATE_KEY")),
      signals,
    });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
