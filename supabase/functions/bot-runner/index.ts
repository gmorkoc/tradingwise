// Internal trading bot — the runner (spot, long-only: BUY to open, SELL to
// close). Acts on bot_config:
//   • holding a coin → SELL on take-profit, stop-loss, or a confident bearish signal
//   • flat           → BUY when the rules fire (botStrategy.ts)
// Modes: dry_run (simulated fills at live price, with fees) | live (real
// Coinbase Advanced Trade market orders). Limits: max orders/day, max daily
// loss (breach → kill switch), max position per coin. Every decision is
// logged to bot_decisions, every order to bot_orders.
//
// Callers: an admin (JWT, from the LOCAL-only dashboard) for "Run now" and
// manual test orders, or a scheduler with the BOT_RUNNER_SECRET header.
import { createClient, SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { evaluateCoin, BotCoin, BotStrategy, BotSignal } from "../_shared/botStrategy.ts";
import { coinbaseConfigured, getProduct, getAvailable, floorTo, placeMarketOrder } from "../_shared/coinbase.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-bot-secret",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

// Dry run = a faithful Coinbase simulation (no key, no real orders):
// Coinbase's own public order book (buy at the ASK, sell at the BID, so the
// spread counts), Coinbase Advanced's entry-tier taker fee, and each pair's
// real size increments / minimum order value.
const DRY_FEE = 0.012; // Coinbase Advanced taker fee, entry tier (1.2%)
type Mode = "dry_run" | "live";
interface Position { mode: Mode; symbol: string; qty: number; avg_price: number; cost_usd: number; take_profit: number | null; stop_loss: number | null }

const CB_PUBLIC = "https://api.exchange.coinbase.com";
async function cbTicker(symbol: string): Promise<{ bid: number; ask: number; price: number }> {
  const r = await fetch(`${CB_PUBLIC}/products/${symbol}-USD/ticker`, { headers: { "User-Agent": "coinhintz-bot" } });
  if (!r.ok) throw new Error(`Coinbase ticker ${symbol}-USD ${r.status}`);
  const j = await r.json();
  return { bid: parseFloat(j.bid), ask: parseFloat(j.ask), price: parseFloat(j.price) };
}
const productCache = new Map<string, { base_increment: string; quote_increment: string; min_market_funds: string; trading_disabled: boolean }>();
async function cbProductRules(symbol: string) {
  const id = `${symbol}-USD`;
  if (productCache.has(id)) return productCache.get(id)!;
  const r = await fetch(`${CB_PUBLIC}/products/${id}`, { headers: { "User-Agent": "coinhintz-bot" } });
  if (!r.ok) throw new Error(`Coinbase product ${id} ${r.status}`);
  const j = await r.json();
  productCache.set(id, j);
  return j as { base_increment: string; quote_increment: string; min_market_funds: string; trading_disabled: boolean };
}

const utcMidnight = () => { const d = new Date(); d.setUTCHours(0, 0, 0, 0); return d.toISOString(); };

async function todayStats(db: SupabaseClient, mode: Mode) {
  const { data } = await db.from("bot_orders").select("pnl_usd, status").eq("mode", mode).gte("at", utcMidnight());
  const rows = (data ?? []).filter((r) => r.status !== "failed");
  return { orders: rows.length, pnl: rows.reduce((s, r) => s + (Number(r.pnl_usd) || 0), 0) };
}

/** Execute one BUY (usd) or SELL (whole position) and record it. */
async function execute(
  db: SupabaseClient, mode: Mode, symbol: string, side: "buy" | "sell",
  opts: { usd?: number; pos?: Position | null; tp?: number | null; sl?: number | null; reason: string; decisionId?: number | null },
): Promise<{ ok: boolean; detail: string }> {
  const clientOrderId = `bot-${mode}-${symbol}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const base = { mode, symbol, side, client_order_id: clientOrderId, decision_id: opts.decisionId ?? null, reason: opts.reason };
  try {
    if (side === "buy") {
      const usd = opts.usd ?? 0;
      if (usd <= 0) throw new Error("buy size must be > 0");
      let qty: number, avg: number, fee: number, orderId: string | null = null, status = "simulated";
      if (mode === "dry_run") {
        // Simulated Coinbase market buy: spend `usd` (incl. fee) at the ask.
        const [tk, rules] = await Promise.all([cbTicker(symbol), cbProductRules(symbol)]);
        if (rules.trading_disabled) throw new Error(`${symbol}-USD trading disabled on Coinbase`);
        const quote = parseFloat(floorTo(usd, rules.quote_increment));
        if (quote < parseFloat(rules.min_market_funds)) throw new Error(`below Coinbase min order ${rules.min_market_funds} USD`);
        avg = tk.ask;
        fee = quote * DRY_FEE;
        qty = parseFloat(floorTo((quote - fee) / avg, rules.base_increment));
        if (!(qty > 0)) throw new Error("size rounds to zero");
      } else {
        const product = await getProduct(`${symbol}-USD`);
        if (product.trading_disabled) throw new Error(`${symbol}-USD trading disabled`);
        const quote = floorTo(usd, product.quote_increment);
        if (parseFloat(quote) < parseFloat(product.quote_min_size)) throw new Error(`below min order ${product.quote_min_size} USD`);
        const cash = await getAvailable("USD");
        if (cash < parseFloat(quote)) throw new Error(`not enough USD (have ${cash.toFixed(2)}, need ${quote})`);
        const r = await placeMarketOrder(`${symbol}-USD`, "BUY", { quoteUsd: quote }, clientOrderId);
        ({ orderId, status } = { orderId: r.orderId, status: r.status.toLowerCase() });
        qty = r.filledQty; avg = r.avgPrice; fee = r.feeUsd;
        if (!(qty > 0)) throw new Error(`buy not filled (status ${r.status})`);
      }
      const cost = qty * avg + fee;
      await db.from("bot_orders").insert({ ...base, size_usd: usd, qty, price: avg, status, exchange_order_id: orderId, fee_usd: fee });
      // One position per coin: average into it if one exists.
      const prev = opts.pos;
      const nq = (prev?.qty ?? 0) + qty, nc = (prev?.cost_usd ?? 0) + cost;
      await db.from("bot_positions").upsert({
        mode, symbol, qty: nq, cost_usd: nc, avg_price: nc / nq,
        take_profit: opts.tp ?? prev?.take_profit ?? null, stop_loss: opts.sl ?? prev?.stop_loss ?? null,
        updated_at: new Date().toISOString(), ...(prev ? {} : { opened_at: new Date().toISOString() }),
      });
      return { ok: true, detail: `bought ${qty.toFixed(6)} ${symbol} @ ${avg.toFixed(4)}` };
    }

    // SELL — closes the whole position.
    const pos = opts.pos;
    if (!pos || !(pos.qty > 0)) throw new Error("no position to sell");
    let qty = pos.qty, avg: number, fee: number, orderId: string | null = null, status = "simulated";
    if (mode === "dry_run") {
      // Simulated Coinbase market sell: the whole position at the bid.
      const [tk, rules] = await Promise.all([cbTicker(symbol), cbProductRules(symbol)]);
      qty = parseFloat(floorTo(pos.qty, rules.base_increment));
      if (!(qty > 0)) throw new Error("size rounds to zero");
      avg = tk.bid;
      fee = qty * avg * DRY_FEE;
    } else {
      const product = await getProduct(`${symbol}-USD`);
      const held = await getAvailable(symbol);
      const sellQty = floorTo(Math.min(pos.qty, held), product.base_increment);
      if (parseFloat(sellQty) < parseFloat(product.base_min_size)) throw new Error(`size ${sellQty} below min ${product.base_min_size}`);
      const r = await placeMarketOrder(`${symbol}-USD`, "SELL", { baseQty: sellQty }, clientOrderId);
      ({ orderId, status } = { orderId: r.orderId, status: r.status.toLowerCase() });
      qty = r.filledQty; avg = r.avgPrice; fee = r.feeUsd;
      if (!(qty > 0)) throw new Error(`sell not filled (status ${r.status})`);
    }
    const proceeds = qty * avg - fee;
    const costPart = pos.cost_usd * (qty / pos.qty);
    const pnl = proceeds - costPart;
    await db.from("bot_orders").insert({ ...base, size_usd: proceeds, qty, price: avg, status, exchange_order_id: orderId, fee_usd: fee, pnl_usd: pnl });
    const left = pos.qty - qty;
    if (left <= pos.qty * 1e-6) await db.from("bot_positions").delete().eq("mode", mode).eq("symbol", symbol);
    else await db.from("bot_positions").update({ qty: left, cost_usd: pos.cost_usd - costPart, updated_at: new Date().toISOString() }).eq("mode", mode).eq("symbol", symbol);
    return { ok: true, detail: `sold ${qty.toFixed(6)} ${symbol} @ ${avg.toFixed(4)}, P&L ${pnl >= 0 ? "+" : ""}${pnl.toFixed(2)} USD` };
  } catch (e) {
    const err = e instanceof Error ? e.message : String(e);
    await db.from("bot_orders").insert({ ...base, size_usd: opts.usd ?? null, status: "failed", error: err.slice(0, 500) });
    return { ok: false, detail: err };
  }
}

async function logDecision(db: SupabaseClient, mode: Mode, sig: Partial<BotSignal> & { symbol: string }, action: string, reason: string, sizeUsd?: number) {
  const { data } = await db.from("bot_decisions").insert({
    mode, symbol: sig.symbol, action, reason, size_usd: sizeUsd ?? null, price: sig.price ?? null,
    signals: { score: sig.score, confidence: sig.confidence, pUp: sig.pUp, target: sig.target, invalidation: sig.invalidation },
  }).select("id").single();
  return (data?.id as number | undefined) ?? null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    // Auth: scheduler secret, or a signed-in bot admin.
    // Scheduler: the project's shared cron secret (same as the other cron
    // jobs, kept in Vault), or a dedicated BOT_RUNNER_SECRET if set.
    const cronSecret = Deno.env.get("CRON_SECRET");
    const botSecret = Deno.env.get("BOT_RUNNER_SECRET");
    let fromScheduler = false;
    if ((cronSecret && req.headers.get("x-cron-secret") === cronSecret) || (botSecret && req.headers.get("x-bot-secret") === botSecret)) fromScheduler = true;
    else {
      const token = (req.headers.get("Authorization") ?? "").replace("Bearer ", "");
      const { data: { user } } = await createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!).auth.getUser(token);
      if (!user) return json({ error: "unauthorized" }, 401);
      const { data: isAdmin } = await db.from("bot_admins").select("user_id").eq("user_id", user.id).maybeSingle();
      if (!isAdmin) return json({ error: "forbidden" }, 403);
    }

    const body = await req.json().catch(() => ({})) as { action?: string; symbol?: string; side?: "buy" | "sell"; usd?: number };
    const { data: cfg } = await db.from("bot_config").select("*").eq("id", 1).single();
    if (!cfg) return json({ error: "no config" }, 500);
    const coins = (cfg.coins as BotCoin[]);
    const strategy = cfg.strategy as BotStrategy;
    // Live only when chosen AND the Coinbase key exists; everything else simulates.
    const liveOk = cfg.mode === "live" && coinbaseConfigured();
    const mode: Mode = liveOk ? "live" : "dry_run";

    const { data: posRows } = await db.from("bot_positions").select("*").eq("mode", mode);
    const positions = new Map((posRows ?? []).map((p) => [p.symbol as string, p as Position]));

    // ── Manual test order (admin): buy $X or sell the whole position ─────
    if (body.action === "manual") {
      if (fromScheduler) return json({ error: "manual orders are admin-only" }, 403);
      if (cfg.kill_switch) return json({ error: "kill switch is on" }, 409);
      const symbol = String(body.symbol ?? "").toUpperCase();
      const coin = coins.find((c) => c.symbol === symbol);
      if (!coin) return json({ error: `${symbol} is not in the bot's coin list` }, 400);
      const pos = positions.get(symbol) ?? null;
      if (body.side === "buy") {
        const usd = Math.max(0, Number(body.usd) || coin.allocationUsd);
        if ((pos?.cost_usd ?? 0) + usd > coin.maxPositionUsd) return json({ error: `would exceed max position ${coin.maxPositionUsd} USD` }, 400);
        const r = await execute(db, mode, symbol, "buy", { usd, pos, reason: "manual test buy" });
        return json({ mode, ...r }, r.ok ? 200 : 502);
      }
      if (body.side === "sell") {
        const r = await execute(db, mode, symbol, "sell", { pos, reason: "manual sell" });
        return json({ mode, ...r }, r.ok ? 200 : 502);
      }
      return json({ error: "side must be buy or sell" }, 400);
    }

    // ── Scheduled / "Run now" pass ──────────────────────────────────────
    if (cfg.mode === "off") return json({ skipped: "bot is off" });
    if (cfg.kill_switch) return json({ skipped: "kill switch is on" });
    if (fromScheduler && cfg.last_run_at) {
      const due = new Date(cfg.last_run_at).getTime() + (strategy.intervalMinutes ?? 15) * 60_000 - 30_000;
      if (Date.now() < due) return json({ skipped: "not due yet" });
    }
    const stats = await todayStats(db, mode);
    if (stats.pnl <= -Math.abs(Number(cfg.max_daily_loss_usd))) {
      await db.from("bot_config").update({ kill_switch: true, last_run_at: new Date().toISOString() }).eq("id", 1);
      await logDecision(db, mode, { symbol: "ALL" }, "halt", `Daily loss ${stats.pnl.toFixed(2)} USD hit the ${cfg.max_daily_loss_usd} limit — kill switch on.`);
      return json({ halted: "daily loss limit" });
    }
    let ordersLeft = Math.max(0, Number(cfg.max_orders_per_day) - stats.orders);
    // Runs every minute — log a plain "hold" for a coin at most every 15 min
    // (buys, sells and skips are always logged).
    const { data: recent } = await db.from("bot_decisions").select("symbol, action, at").eq("mode", mode)
      .gte("at", new Date(Date.now() - 15 * 60_000).toISOString());
    const recentHold = new Set((recent ?? []).filter((r) => r.action === "hold").map((r) => r.symbol as string));
    const logHold = (sig: Partial<BotSignal> & { symbol: string }, reason: string) =>
      recentHold.has(sig.symbol) ? Promise.resolve(null) : logDecision(db, mode, sig, "hold", reason);

    const results: { symbol: string; action: string; detail: string }[] = [];
    // Signals for every coin in parallel (runs every minute — keep it fast).
    const enabled = coins.filter((c) => c.enabled);
    const sigs = await Promise.all(enabled.map((c) => evaluateCoin(c, strategy)));
    for (const [ci, coin] of enabled.entries()) {
      const sig = sigs[ci];
      const pos = positions.get(coin.symbol) ?? null;
      if (sig.suggestion === "error" || sig.price == null) {
        await logDecision(db, mode, sig, "skip", `Signal error: ${sig.reason}`);
        results.push({ symbol: coin.symbol, action: "skip", detail: sig.reason });
        continue;
      }
      // Exits first (we hold it). TP/SL are checked against the price we'd
      // actually get selling on Coinbase (its bid), not a reference price.
      if (pos) {
        let why: string | null = null;
        const exitPx = await cbTicker(coin.symbol).then((t) => t.bid).catch(() => sig.price as number);
        if (pos.take_profit && exitPx >= pos.take_profit) why = `Take profit: bid ${exitPx} ≥ ${pos.take_profit}`;
        else if (pos.stop_loss && exitPx <= pos.stop_loss) why = `Stop loss: bid ${exitPx} ≤ ${pos.stop_loss}`;
        else if (sig.suggestion === "exit") why = `Signal exit: ${sig.reason}`;
        if (why) {
          if (ordersLeft <= 0) { await logDecision(db, mode, sig, "skip", `${why} — but the daily order limit is reached.`); continue; }
          const id = await logDecision(db, mode, sig, "sell", why);
          const r = await execute(db, mode, coin.symbol, "sell", { pos, reason: why, decisionId: id });
          ordersLeft--;
          results.push({ symbol: coin.symbol, action: "sell", detail: r.detail });
        } else {
          await logHold(sig, `Holding ${pos.qty} (TP ${pos.take_profit ?? "—"}, SL ${pos.stop_loss ?? "—"}). ${sig.reason}`);
          results.push({ symbol: coin.symbol, action: "hold", detail: "holding" });
        }
        continue;
      }
      // Entries (flat).
      if (sig.suggestion === "buy") {
        const usd = Math.min(coin.allocationUsd, coin.maxPositionUsd);
        if (ordersLeft <= 0) { await logDecision(db, mode, sig, "skip", `Buy signal — but the daily order limit is reached.`); continue; }
        const id = await logDecision(db, mode, sig, "buy", sig.reason, usd);
        const r = await execute(db, mode, coin.symbol, "buy", { usd, pos: null, tp: sig.target, sl: sig.invalidation, reason: sig.reason, decisionId: id });
        ordersLeft--;
        results.push({ symbol: coin.symbol, action: "buy", detail: r.detail });
      } else {
        await logHold(sig, sig.reason);
        results.push({ symbol: coin.symbol, action: "hold", detail: sig.reason });
      }
    }
    await db.from("bot_config").update({ last_run_at: new Date().toISOString() }).eq("id", 1);
    return json({ mode, results });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
