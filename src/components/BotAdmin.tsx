import { useCallback, useEffect, useState } from "react";
import { supabase } from "../services/supabase";
import { useAuth } from "../contexts/AuthContext";
import "../styles/BotAdmin.css";

/* Internal trading bot — admin page (team only, hidden route /bot-admin).
 * Spot, long-only. Config + kill switch + live signal preview (what the
 * rules would do right now) + decision log + orders. The runner that acts
 * on this config comes next; until a Coinbase key is set only Off / Dry run
 * are available. */

interface BotCoin { symbol: string; enabled: boolean; allocationUsd: number; maxPositionUsd: number }
interface BotStrategy { horizon: string; minConfidence: number; minProvisionAgree: number; takeProfit: string; stopLoss: string; intervalMinutes: number }
interface BotConfig {
  mode: "off" | "dry_run" | "live"; kill_switch: boolean; coins: BotCoin[];
  max_daily_loss_usd: number; max_orders_per_day: number; strategy: BotStrategy;
  last_run_at: string | null; updated_at: string;
}
interface Signal {
  symbol: string; price: number | null; score: number | null; confidence: number | null; confLabel: string | null;
  pUp: number | null; target: number | null; invalidation: number | null;
  suggestion: "buy" | "exit" | "hold" | "error"; sizeUsd: number; reason: string;
}
interface Decision { id: number; at: string; mode: string; symbol: string; action: string; size_usd: number | null; price: number | null; reason: string | null }
interface Order { id: number; at: string; mode: string; symbol: string; side: string; size_usd: number | null; qty: number | null; price: number | null; status: string; error: string | null; pnl_usd: number | null; fee_usd?: number | null }
interface Position { mode: string; symbol: string; qty: number; avg_price: number; cost_usd: number; take_profit: number | null; stop_loss: number | null; opened_at: string }

const HORIZONS = ["4h", "12h", "24h", "3d", "7d"];

// LOCAL-ONLY page: its text lives here (not in src/locales) so nothing about
// it ships in production builds — App.tsx only includes this file in dev.
const STR: Record<string, string> = {
  signalsError: "Couldn't load signals (bot-signals function).", saved: "Saved.",
  signIn: "Sign in to open the bot dashboard.", signInBtn: "Sign in", checking: "Checking access…",
  notAdmin: "This page is for the internal team only.", loading: "Loading…",
  title: "Trading bot", subtitle: "Internal · spot, long-only · local dashboard (never deployed)",
  "status.off": "Off", "status.dry_run": "Dry run", "status.live": "Live", "status.killed": "Killed",
  lastRun: "Last run: {when}", resume: "Resume bot", kill: "Kill switch",
  noCoinbase: "Coinbase API key not set — Live is disabled. Off and Dry run work.",
  control: "Control", mode: "Mode", liveNeedsKey: "Needs the Coinbase API key",
  "modes.off": "Off", "modes.dry_run": "Dry run", "modes.live": "Live",
  "modeNote.off": "The bot does nothing.",
  "modeNote.dry_run": "The bot runs and logs every decision and simulated order — no real orders.",
  "modeNote.live": "The bot places REAL spot orders on Coinbase, within the limits below.",
  maxDailyLoss: "Max daily loss ($)", maxOrders: "Max orders / day", horizon: "Forecast horizon",
  interval: "Run every (minutes)", minConfidence: "Min confidence: {n}%", minProvision: "Min ProVision agreement: {n}/7",
  rules: "Buy when direction > 0, confidence ≥ min and ProVision agreement ≥ min. Take profit at the forecast target, stop at its invalidation. Bearish with confidence ≥ min → exit.",
  coins: "Coins", coin: "Coin", allocation: "Per trade ($)", maxPosition: "Max position ($)", remove: "Remove",
  addPlaceholder: "Add coin, e.g. SOL", add: "Add",
  spotNote: "Spot only — trades COIN-USD pairs on Coinbase. Long-only: an exit sells what the bot holds.",
  discard: "Discard", saving: "Saving…", save: "Save changes",
  signals: "Live signals — what the bot would do now", asOf: "As of {when}", refresh: "Refresh",
  signalsNote: "Read-only preview from the same rules the bot uses (quant forecast + ProVision). No orders are placed here.",
  price: "Price", direction: "Direction", confidence: "Confidence", pUp: "P(up)", target: "Target",
  invalidation: "Invalidation", action: "Action", reason: "Why",
  "actions.buy": "Buy", "actions.exit": "Exit", "actions.hold": "Hold", "actions.error": "Error",
  noCoins: "No coins enabled.", decisions: "Decision log", noDecisions: "No decisions yet — the runner comes next.",
  orders: "Orders", noOrders: "No orders yet.",
  runNow: "Run now", running: "Running…", runDone: "Run finished ({mode}): {summary}",
  positions: "Open positions ({mode})", noPositions: "No open positions.",
  qty: "Qty", avg: "Avg price", now: "Now", pnl: "Unrealized P&L", tpSl: "TP / SL",
  testBuy: "Test buy", sellAll: "Sell all", confirmLive: "LIVE: place a REAL {side} order for {symbol} on Coinbase?",
  manualDone: "{mode}: {detail}", manualNote: "Manual orders use the current mode: real Coinbase orders in Live, simulated otherwise. Test buy uses the coin's per-trade amount.",
  realized: "Realized P&L today: {pnl}",
  perf: "Performance ({mode}) — since {since}", perfNote: "Simulated on Coinbase prices (buy at ask, sell at bid, 1.2% taker fee). Return = total P&L ÷ capital bought. Buy & hold = the same coins held since the bot's first look.",
  totalPnl: "Total P&L", realizedAll: "Realized", unrealized: "Unrealized", trades: "Closed trades", winRate: "Win rate",
  avgWin: "Avg win", avgLoss: "Avg loss", profitFactor: "Profit factor", fees: "Fees paid", botReturn: "Bot return",
  holdReturn: "Buy & hold", edge: "Edge vs hold", perCoin: "Per coin", noTrades: "No closed trades yet — let it run.",
};
const t = (key: string, vars?: Record<string, string | number>) => {
  let s = STR[key.replace(/^botAdmin\./, "")] ?? key;
  for (const [k, v] of Object.entries(vars ?? {})) s = s.replace(`{${k}}`, String(v));
  return s;
};
const px = (n: number | null | undefined) => (n == null ? "—" : "$" + n.toLocaleString("en-US", { maximumFractionDigits: n >= 1000 ? 0 : n >= 1 ? 2 : 5 }));
const when = (s: string | null) => (s ? new Date(s).toLocaleString() : "—");

export function BotAdmin({ onOpenAuth }: { onOpenAuth?: () => void }) {
  const { user } = useAuth();
  const [isAdmin, setIsAdmin] = useState<boolean | null>(null);
  const [cfg, setCfg] = useState<BotConfig | null>(null);
  const [draft, setDraft] = useState<BotConfig | null>(null);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");
  const [signals, setSignals] = useState<Signal[] | null>(null);
  const [coinbaseOk, setCoinbaseOk] = useState(false);
  const [sigLoading, setSigLoading] = useState(false);
  const [sigAt, setSigAt] = useState<string | null>(null);
  const [decisions, setDecisions] = useState<Decision[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [positions, setPositions] = useState<Position[]>([]);
  // Full history for the scorecard (orders) + each coin's first-seen price.
  const [history, setHistory] = useState<Order[]>([]);
  const [firstSeen, setFirstSeen] = useState<{ symbol: string; price: number; at: string; mode: string }[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [newCoin, setNewCoin] = useState("");

  // Admin check (RLS lets a user read their own bot_admins row).
  useEffect(() => {
    if (!user) { setIsAdmin(false); return; }
    supabase.from("bot_admins").select("user_id").eq("user_id", user.id).maybeSingle()
      .then(({ data }) => setIsAdmin(!!data));
  }, [user]);

  const loadAll = useCallback(async () => {
    const [{ data: c }, { data: d }, { data: o }, { data: p }, { data: h }, { data: f }] = await Promise.all([
      supabase.from("bot_config").select("*").eq("id", 1).maybeSingle(),
      supabase.from("bot_decisions").select("id, at, mode, symbol, action, size_usd, price, reason").order("at", { ascending: false }).limit(50),
      supabase.from("bot_orders").select("id, at, mode, symbol, side, size_usd, qty, price, status, error, pnl_usd").order("at", { ascending: false }).limit(50),
      supabase.from("bot_positions").select("*").order("symbol"),
      supabase.from("bot_orders").select("id, at, mode, symbol, side, size_usd, qty, price, status, error, pnl_usd, fee_usd").neq("status", "failed").order("at", { ascending: true }).limit(5000),
      supabase.from("bot_decisions").select("symbol, price, at, mode").not("price", "is", null).order("at", { ascending: true }).limit(400),
    ]);
    if (c) { setCfg(c as BotConfig); setDraft(c as BotConfig); }
    setDecisions((d ?? []) as Decision[]);
    setOrders((o ?? []) as Order[]);
    setPositions((p ?? []) as Position[]);
    setHistory((h ?? []) as Order[]);
    // First price the bot saw per coin & mode (buy & hold benchmark start).
    const seen = new Map<string, { symbol: string; price: number; at: string; mode: string }>();
    for (const r of (f ?? []) as { symbol: string; price: number; at: string; mode: string }[]) {
      const k = `${r.mode}:${r.symbol}`;
      if (!seen.has(k) && r.symbol !== "ALL") seen.set(k, { ...r, price: Number(r.price) });
    }
    setFirstSeen([...seen.values()]);
  }, []);

  const loadSignals = useCallback(async () => {
    setSigLoading(true);
    const { data, error } = await supabase.functions.invoke("bot-signals");
    setSigLoading(false);
    if (error || !data) { setMsg(t("botAdmin.signalsError")); return; }
    setSignals(data.signals as Signal[]);
    setCoinbaseOk(!!data.coinbaseConfigured);
    setSigAt(data.at);
  }, []);

  useEffect(() => {
    if (!isAdmin) return;
    loadAll();
    loadSignals();
    const id = window.setInterval(() => { loadAll(); }, 30_000);
    return () => window.clearInterval(id);
  }, [isAdmin, loadAll, loadSignals]);

  const save = async (patch?: Partial<BotConfig>) => {
    if (!draft || !user) return;
    const next = { ...draft, ...patch };
    setSaving(true); setMsg("");
    const { error } = await supabase.from("bot_config").update({
      mode: next.mode, kill_switch: next.kill_switch, coins: next.coins,
      max_daily_loss_usd: next.max_daily_loss_usd, max_orders_per_day: next.max_orders_per_day,
      strategy: next.strategy, updated_at: new Date().toISOString(), updated_by: user.id,
    }).eq("id", 1);
    setSaving(false);
    if (error) { setMsg(error.message); return; }
    setMsg(t("botAdmin.saved"));
    await loadAll();
  };

  // The runner's effective mode: Live only when chosen AND the key exists.
  const effMode = cfg?.mode === "live" && coinbaseOk ? "live" : "dry_run";

  const runNow = async () => {
    setBusy("run"); setMsg("");
    const { data, error } = await supabase.functions.invoke("bot-runner", { body: { action: "run" } });
    setBusy(null);
    if (error) { setMsg(error.message); return; }
    const summary = data?.skipped ?? data?.halted ?? (data?.results ?? []).map((r: { symbol: string; action: string }) => `${r.symbol} ${r.action}`).join(", ");
    setMsg(t("botAdmin.runDone", { mode: data?.mode ?? "—", summary }));
    await Promise.all([loadAll(), loadSignals()]);
  };

  const manual = async (symbol: string, side: "buy" | "sell") => {
    if (effMode === "live" && !window.confirm(t("botAdmin.confirmLive", { side: side.toUpperCase(), symbol }))) return;
    setBusy(`${symbol}-${side}`); setMsg("");
    const { data, error } = await supabase.functions.invoke("bot-runner", { body: { action: "manual", symbol, side } });
    setBusy(null);
    const detail = data?.detail ?? data?.error ?? error?.message ?? "";
    setMsg(t("botAdmin.manualDone", { mode: data?.mode ?? effMode, detail }));
    await loadAll();
  };

  if (!user) {
    return (
      <div className="ba ba-gate">
        <p>{t("botAdmin.signIn")}</p>
        <button type="button" className="ba-btn" onClick={() => onOpenAuth?.()}>{t("botAdmin.signInBtn")}</button>
      </div>
    );
  }
  if (isAdmin === null) return <div className="ba ba-gate"><p>{t("botAdmin.checking")}</p></div>;
  if (!isAdmin) return <div className="ba ba-gate"><p>{t("botAdmin.notAdmin")}</p></div>;
  if (!draft || !cfg) return <div className="ba ba-gate"><p>{t("botAdmin.loading")}</p></div>;

  const dirty = JSON.stringify(draft) !== JSON.stringify(cfg);
  const setCoin = (i: number, patch: Partial<BotCoin>) =>
    setDraft({ ...draft, coins: draft.coins.map((c, j) => (j === i ? { ...c, ...patch } : c)) });
  const setStrat = (patch: Partial<BotStrategy>) => setDraft({ ...draft, strategy: { ...draft.strategy, ...patch } });
  const addCoin = () => {
    const s = newCoin.trim().toUpperCase().replace(/USDT?$/, "");
    if (!s || draft.coins.some((c) => c.symbol === s)) return;
    setDraft({ ...draft, coins: [...draft.coins, { symbol: s, enabled: true, allocationUsd: 100, maxPositionUsd: 400 }] });
    setNewCoin("");
  };
  const status = cfg.kill_switch ? "killed" : cfg.mode;

  return (
    <div className="ba">
      {/* Header */}
      <header className="ba-head">
        <div>
          <h2 className="ba-title">{t("botAdmin.title")}</h2>
          <p className="ba-sub">{t("botAdmin.subtitle")}</p>
        </div>
        <div className="ba-head-right">
          <span className={`ba-status ba-status--${status}`}>{t(`botAdmin.status.${status}`)}</span>
          <span className="ba-last">{t("botAdmin.lastRun", { when: when(cfg.last_run_at) })}</span>
          <button type="button" className="ba-btn" disabled={!!busy || cfg.mode === "off" || cfg.kill_switch} onClick={runNow}>
            {busy === "run" ? t("botAdmin.running") : t("botAdmin.runNow")}
          </button>
          <button
            type="button"
            className={`ba-kill${cfg.kill_switch ? " on" : ""}`}
            onClick={() => save({ kill_switch: !cfg.kill_switch })}
            disabled={saving}
          >
            {cfg.kill_switch ? t("botAdmin.resume") : t("botAdmin.kill")}
          </button>
        </div>
      </header>

      {!coinbaseOk && <div className="ba-warn">{t("botAdmin.noCoinbase")}</div>}

      {/* Performance scorecard */}
      {(() => {
        const hist = history.filter((o) => o.mode === effMode);
        const sells = hist.filter((o) => o.side === "sell" && o.pnl_usd != null);
        const buys = hist.filter((o) => o.side === "buy");
        const nowOf = (sym: string) => signals?.find((s) => s.symbol === sym)?.price ?? null;
        const openPos = positions.filter((p) => p.mode === effMode);
        const unreal = openPos.reduce((s, p) => { const n = nowOf(p.symbol); return n == null ? s : s + (p.qty * n - p.cost_usd); }, 0);
        const realized = sells.reduce((s, o) => s + Number(o.pnl_usd), 0);
        const total = realized + unreal;
        const capital = buys.reduce((s, o) => s + Number(o.size_usd ?? 0), 0);
        const wins = sells.filter((o) => Number(o.pnl_usd) > 0), losses = sells.filter((o) => Number(o.pnl_usd) <= 0);
        const sumW = wins.reduce((s, o) => s + Number(o.pnl_usd), 0), sumL = losses.reduce((s, o) => s + Number(o.pnl_usd), 0);
        const fees = hist.reduce((s, o) => s + Number(o.fee_usd ?? 0), 0);
        const botRet = capital > 0 ? (total / capital) * 100 : null;
        const enabled = new Set(draft.coins.filter((c) => c.enabled).map((c) => c.symbol));
        const starts = firstSeen.filter((f) => f.mode === effMode && enabled.has(f.symbol));
        const holdMoves = starts.map((f) => { const n = nowOf(f.symbol); return n == null ? null : (n / f.price - 1) * 100; }).filter((x): x is number => x != null);
        const holdRet = holdMoves.length ? holdMoves.reduce((s, x) => s + x, 0) / holdMoves.length : null;
        const since = starts.length ? starts.reduce((a, f) => (f.at < a ? f.at : a), starts[0].at) : null;
        const pct = (x: number | null) => (x == null ? "—" : `${x >= 0 ? "+" : ""}${x.toFixed(2)}%`);
        const money = (x: number) => `${x >= 0 ? "+" : "−"}${px(Math.abs(x))}`;
        const cls = (x: number | null) => (x == null ? "" : x >= 0 ? "ba-up" : "ba-down");
        const perCoin = [...enabled].map((sym) => {
          const s = sells.filter((o) => o.symbol === sym);
          const p = openPos.find((x) => x.symbol === sym);
          const n = nowOf(sym);
          return {
            sym, trades: s.length, wins: s.filter((o) => Number(o.pnl_usd) > 0).length,
            pnl: s.reduce((a, o) => a + Number(o.pnl_usd), 0) + (p && n != null ? p.qty * n - p.cost_usd : 0),
          };
        });
        const tiles: [string, string, string][] = [
          [t("botAdmin.totalPnl"), money(total), cls(total)],
          [t("botAdmin.botReturn"), pct(botRet), cls(botRet)],
          [t("botAdmin.holdReturn"), pct(holdRet), cls(holdRet)],
          [t("botAdmin.edge"), botRet != null && holdRet != null ? pct(botRet - holdRet) : "—", botRet != null && holdRet != null ? cls(botRet - holdRet) : ""],
          [t("botAdmin.realizedAll"), money(realized), cls(realized)],
          [t("botAdmin.unrealized"), money(unreal), cls(unreal)],
          [t("botAdmin.trades"), String(sells.length), ""],
          [t("botAdmin.winRate"), sells.length ? `${Math.round((wins.length / sells.length) * 100)}%` : "—", ""],
          [t("botAdmin.avgWin"), wins.length ? money(sumW / wins.length) : "—", "ba-up"],
          [t("botAdmin.avgLoss"), losses.length ? money(sumL / losses.length) : "—", "ba-down"],
          [t("botAdmin.profitFactor"), sumL < 0 ? (sumW / Math.abs(sumL)).toFixed(2) : wins.length ? "∞" : "—", ""],
          [t("botAdmin.fees"), px(fees), ""],
        ];
        return (
          <section className="ba-card">
            <h3 className="ba-h">{t("botAdmin.perf", { mode: t(`botAdmin.modes.${effMode}`), since: when(since) })}</h3>
            <div className="ba-tiles">
              {tiles.map(([label, val, c]) => (
                <div key={label} className="ba-tile"><span>{label}</span><b className={c}>{val}</b></div>
              ))}
            </div>
            <div className="ba-percoin">
              <span className="ba-percoin-h">{t("botAdmin.perCoin")}</span>
              {perCoin.map((r) => (
                <span key={r.sym} className="ba-percoin-row">
                  <b>{r.sym}</b> {r.trades} · {r.trades ? `${Math.round((r.wins / r.trades) * 100)}%` : "—"} · <b className={cls(r.pnl)}>{money(r.pnl)}</b>
                </span>
              ))}
            </div>
            {!sells.length && <p className="ba-note">{t("botAdmin.noTrades")}</p>}
            <p className="ba-note">{t("botAdmin.perfNote")}</p>
          </section>
        );
      })()}

      <div className="ba-grid">
        {/* Mode + limits + strategy */}
        <section className="ba-card">
          <h3 className="ba-h">{t("botAdmin.control")}</h3>
          <div className="ba-seg" role="group" aria-label={t("botAdmin.mode")}>
            {(["off", "dry_run", "live"] as const).map((m) => (
              <button key={m} type="button" className={draft.mode === m ? "on" : ""}
                disabled={m === "live" && !coinbaseOk} title={m === "live" && !coinbaseOk ? t("botAdmin.liveNeedsKey") : undefined}
                onClick={() => setDraft({ ...draft, mode: m })}>
                {t(`botAdmin.modes.${m}`)}
              </button>
            ))}
          </div>
          <p className="ba-note">{t(`botAdmin.modeNote.${draft.mode}`)}</p>

          <div className="ba-fields">
            <label><span>{t("botAdmin.maxDailyLoss")}</span>
              <input type="number" min={0} value={draft.max_daily_loss_usd} onChange={(e) => setDraft({ ...draft, max_daily_loss_usd: +e.target.value })} />
            </label>
            <label><span>{t("botAdmin.maxOrders")}</span>
              <input type="number" min={0} value={draft.max_orders_per_day} onChange={(e) => setDraft({ ...draft, max_orders_per_day: Math.round(+e.target.value) })} />
            </label>
            <label><span>{t("botAdmin.horizon")}</span>
              <select value={draft.strategy.horizon} onChange={(e) => setStrat({ horizon: e.target.value })}>
                {HORIZONS.map((h) => <option key={h} value={h}>{h}</option>)}
              </select>
            </label>
            <label><span>{t("botAdmin.interval")}</span>
              <input type="number" min={5} step={5} value={draft.strategy.intervalMinutes} onChange={(e) => setStrat({ intervalMinutes: Math.max(5, Math.round(+e.target.value)) })} />
            </label>
            <label><span>{t("botAdmin.minConfidence", { n: draft.strategy.minConfidence })}</span>
              <input type="range" min={40} max={90} value={draft.strategy.minConfidence} onChange={(e) => setStrat({ minConfidence: +e.target.value })} />
            </label>
            <label><span>{t("botAdmin.minProvision", { n: draft.strategy.minProvisionAgree })}</span>
              <input type="range" min={0} max={7} value={draft.strategy.minProvisionAgree} onChange={(e) => setStrat({ minProvisionAgree: +e.target.value })} />
            </label>
          </div>
          <p className="ba-note">{t("botAdmin.rules")}</p>
        </section>

        {/* Coins */}
        <section className="ba-card">
          <h3 className="ba-h">{t("botAdmin.coins")}</h3>
          <div className="ba-coins">
            <div className="ba-coin ba-coin--head">
              <span>{t("botAdmin.coin")}</span><span>{t("botAdmin.allocation")}</span><span>{t("botAdmin.maxPosition")}</span><span />
            </div>
            {draft.coins.map((c, i) => (
              <div key={c.symbol} className={`ba-coin${c.enabled ? "" : " off"}`}>
                <label className="ba-coin-sym">
                  <input type="checkbox" checked={c.enabled} onChange={(e) => setCoin(i, { enabled: e.target.checked })} />
                  {c.symbol}
                </label>
                <input type="number" min={0} value={c.allocationUsd} onChange={(e) => setCoin(i, { allocationUsd: +e.target.value })} aria-label={t("botAdmin.allocation")} />
                <input type="number" min={0} value={c.maxPositionUsd} onChange={(e) => setCoin(i, { maxPositionUsd: +e.target.value })} aria-label={t("botAdmin.maxPosition")} />
                <button type="button" className="ba-x" aria-label={t("botAdmin.remove")} onClick={() => setDraft({ ...draft, coins: draft.coins.filter((_, j) => j !== i) })}>×</button>
              </div>
            ))}
          </div>
          <div className="ba-add">
            <input value={newCoin} placeholder={t("botAdmin.addPlaceholder")} onChange={(e) => setNewCoin(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") addCoin(); }} />
            <button type="button" className="ba-btn ba-btn--ghost" onClick={addCoin}>{t("botAdmin.add")}</button>
          </div>
          <p className="ba-note">{t("botAdmin.spotNote")}</p>
        </section>
      </div>

      <div className="ba-savebar">
        {msg && <span className="ba-msg">{msg}</span>}
        <button type="button" className="ba-btn ba-btn--ghost" disabled={!dirty || saving} onClick={() => setDraft(cfg)}>{t("botAdmin.discard")}</button>
        <button type="button" className="ba-btn" disabled={!dirty || saving} onClick={() => save()}>{saving ? t("botAdmin.saving") : t("botAdmin.save")}</button>
      </div>

      {/* Live signals preview */}
      <section className="ba-card">
        <div className="ba-card-head">
          <h3 className="ba-h">{t("botAdmin.signals")}</h3>
          <span className="ba-last">{sigAt ? t("botAdmin.asOf", { when: when(sigAt) }) : ""}</span>
          <button type="button" className="ba-btn ba-btn--ghost" disabled={sigLoading} onClick={loadSignals}>{sigLoading ? t("botAdmin.loading") : t("botAdmin.refresh")}</button>
        </div>
        <p className="ba-note">{t("botAdmin.signalsNote")} {t("botAdmin.manualNote")}</p>
        <div className="ba-table-wrap">
          <table className="ba-table">
            <thead>
              <tr>
                <th>{t("botAdmin.coin")}</th><th>{t("botAdmin.price")}</th><th>{t("botAdmin.direction")}</th>
                <th>{t("botAdmin.confidence")}</th><th>{t("botAdmin.pUp")}</th><th>{t("botAdmin.target")}</th>
                <th>{t("botAdmin.invalidation")}</th><th>{t("botAdmin.action")}</th><th>{t("botAdmin.reason")}</th><th />
              </tr>
            </thead>
            <tbody>
              {(signals ?? []).map((s) => (
                <tr key={s.symbol}>
                  <td><b>{s.symbol}</b></td>
                  <td>{px(s.price)}</td>
                  <td className={s.score == null ? "" : s.score > 0 ? "ba-up" : s.score < 0 ? "ba-down" : ""}>{s.score == null ? "—" : `${s.score > 0 ? "+" : ""}${s.score.toFixed(2)}`}</td>
                  <td>{s.confidence == null ? "—" : <span className={`ba-conf ba-conf--${(s.confLabel ?? "").toLowerCase()}`}>{s.confidence}%</span>}</td>
                  <td>{s.pUp == null ? "—" : `${s.pUp}%`}</td>
                  <td>{px(s.target)}</td>
                  <td>{px(s.invalidation)}</td>
                  <td><span className={`ba-act ba-act--${s.suggestion}`}>{t(`botAdmin.actions.${s.suggestion}`)}{s.sizeUsd ? ` ${px(s.sizeUsd)}` : ""}</span></td>
                  <td className="ba-reason">{s.reason}</td>
                  <td className="ba-actions">
                    <button type="button" className="ba-mini ba-mini--buy" disabled={!!busy || cfg.kill_switch} onClick={() => manual(s.symbol, "buy")}>
                      {busy === `${s.symbol}-buy` ? "…" : t("botAdmin.testBuy")}
                    </button>
                    <button type="button" className="ba-mini ba-mini--sell" disabled={!!busy || cfg.kill_switch || !positions.some((p) => p.mode === effMode && p.symbol === s.symbol)} onClick={() => manual(s.symbol, "sell")}>
                      {busy === `${s.symbol}-sell` ? "…" : t("botAdmin.sellAll")}
                    </button>
                  </td>
                </tr>
              ))}
              {signals && !signals.length && <tr><td colSpan={10} className="ba-empty">{t("botAdmin.noCoins")}</td></tr>}
              {!signals && <tr><td colSpan={10} className="ba-empty">{t("botAdmin.loading")}</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      {/* Open positions (current mode) with live P&L */}
      <section className="ba-card">
        <div className="ba-card-head">
          <h3 className="ba-h">{t("botAdmin.positions", { mode: t(`botAdmin.modes.${effMode}`) })}</h3>
          <span className="ba-last">
            {t("botAdmin.realized", {
              pnl: px(orders.filter((o) => o.mode === effMode && new Date(o.at) >= new Date(new Date().setUTCHours(0, 0, 0, 0))).reduce((s, o) => s + (Number(o.pnl_usd) || 0), 0)),
            })}
          </span>
        </div>
        <div className="ba-table-wrap">
          <table className="ba-table">
            <thead>
              <tr>
                <th>{t("botAdmin.coin")}</th><th>{t("botAdmin.qty")}</th><th>{t("botAdmin.avg")}</th><th>{t("botAdmin.now")}</th>
                <th>{t("botAdmin.pnl")}</th><th>{t("botAdmin.tpSl")}</th><th />
              </tr>
            </thead>
            <tbody>
              {positions.filter((p) => p.mode === effMode).map((p) => {
                const nowPx = signals?.find((s) => s.symbol === p.symbol)?.price ?? null;
                const upnl = nowPx != null ? p.qty * nowPx - p.cost_usd : null;
                return (
                  <tr key={`${p.mode}-${p.symbol}`}>
                    <td><b>{p.symbol}</b></td>
                    <td>{Number(p.qty).toFixed(6)}</td>
                    <td>{px(Number(p.avg_price))}</td>
                    <td>{px(nowPx)}</td>
                    <td className={upnl == null ? "" : upnl >= 0 ? "ba-up" : "ba-down"}>{upnl == null ? "—" : `${upnl >= 0 ? "+" : "−"}${px(Math.abs(upnl))}`}</td>
                    <td>{px(p.take_profit)} / {px(p.stop_loss)}</td>
                    <td className="ba-actions">
                      <button type="button" className="ba-mini ba-mini--sell" disabled={!!busy || cfg.kill_switch} onClick={() => manual(p.symbol, "sell")}>
                        {busy === `${p.symbol}-sell` ? "…" : t("botAdmin.sellAll")}
                      </button>
                    </td>
                  </tr>
                );
              })}
              {!positions.some((p) => p.mode === effMode) && <tr><td colSpan={7} className="ba-empty">{t("botAdmin.noPositions")}</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      {/* Decisions + orders */}
      <div className="ba-grid">
        <section className="ba-card">
          <h3 className="ba-h">{t("botAdmin.decisions")}</h3>
          <ul className="ba-log">
            {decisions.length ? decisions.map((d) => (
              <li key={d.id}>
                <span className="ba-log-at">{when(d.at)}</span>
                <span className={`ba-act ba-act--${d.action}`}>{d.symbol} · {d.action}</span>
                <span className="ba-log-mode">{d.mode}</span>
                <span className="ba-reason">{d.reason}</span>
              </li>
            )) : <li className="ba-empty">{t("botAdmin.noDecisions")}</li>}
          </ul>
        </section>
        <section className="ba-card">
          <h3 className="ba-h">{t("botAdmin.orders")}</h3>
          <ul className="ba-log">
            {orders.length ? orders.map((o) => (
              <li key={o.id}>
                <span className="ba-log-at">{when(o.at)}</span>
                <span className={`ba-act ba-act--${o.side === "buy" ? "buy" : "exit"}`}>{o.symbol} · {o.side} {px(o.size_usd)}</span>
                <span className="ba-log-mode">
                  {o.mode} · {o.status}
                  {o.pnl_usd != null && <b className={Number(o.pnl_usd) >= 0 ? "ba-up" : "ba-down"}> {Number(o.pnl_usd) >= 0 ? "+" : "−"}{px(Math.abs(Number(o.pnl_usd)))}</b>}
                </span>
                {o.error && <span className="ba-reason ba-down">{o.error}</span>}
              </li>
            )) : <li className="ba-empty">{t("botAdmin.noOrders")}</li>}
          </ul>
        </section>
      </div>
    </div>
  );
}

export default BotAdmin;
