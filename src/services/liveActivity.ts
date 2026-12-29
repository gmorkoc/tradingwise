import { Capacitor, registerPlugin } from "@capacitor/core";
import { supabase } from "./supabase";
import { getPushToken } from "./pushNotifications";
import { getBinanceCandles } from "./coinglass";

// Live price in the Dynamic Island / Lock Screen (iOS 16.2+), via
// WidgetBridgePlugin.swift. App.tsx reports the coin on screen and its
// ticker; when the app goes to the background we start (or refresh) the
// activity for that coin, and keep it moving while the app is open.
// While the app is closed, the server pushes price updates to the
// activity's push token (see register() and live-activity-push).

interface LiveStats { high?: number; low?: number; volume?: number; spark?: number[]; sparkStart?: number }
interface PriceActivityPlugin {
  startPriceActivity(o: { symbol: string; name: string; price: number; changePct: number } & LiveStats): Promise<{ started: boolean }>;
  updatePriceActivity(o: { price: number; changePct: number } & LiveStats): Promise<void>;
  endPriceActivity(): Promise<void>;
  addListener(ev: "priceActivityToken", fn: (d: { token: string; symbol: string }) => void): Promise<{ remove: () => void }>;
}
const Bridge = registerPlugin<PriceActivityPlugin>("WidgetBridge");

const ENABLED = Capacitor.getPlatform() === "ios";

let cur: ({ symbol: string; name: string; price: number; changePct: number } & LiveStats) | null = null;
let running = false;
let lastSent = 0;
export let priceActivityToken: { token: string; symbol: string } | null = null;

let starting = false;

// Hand the activity's push token to the server (live-activity-push keeps
// the price moving while the app is closed). FCM needs this device's FCM
// token to route it, which may arrive a moment later than the activity's.
let registeredKey = "";
async function register() {
  const fcm = getPushToken();
  if (!priceActivityToken || !fcm) return;
  const key = `${priceActivityToken.token}|${fcm}|${priceActivityToken.symbol}`;
  if (key === registeredKey) return;
  const { error } = await supabase.rpc("register_live_activity", {
    p_token: priceActivityToken.token, p_fcm_token: fcm, p_symbol: priceActivityToken.symbol,
  });
  if (error) console.warn("[liveActivity] register failed", error.message);
  else registeredKey = key;
}

if (ENABLED) {
  Bridge.addListener("priceActivityToken", (d) => { priceActivityToken = d; void register(); }).catch(() => {});
  window.addEventListener("push-token-ready", () => { void register(); });
  // iOS only allows *starting* a Live Activity while the app is in the
  // foreground, so (re)start it whenever the app comes back to the front;
  // it then shows in the Dynamic Island as soon as the user leaves.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") { running = false; void start(); }
  });
}

async function start() {
  if (!cur || !(cur.price > 0) || starting) return;
  if (document.visibilityState !== "visible") return;
  starting = true;
  try {
    const r = await Bridge.startPriceActivity(cur);
    running = !!r?.started;
    if (!running) console.warn("[liveActivity] not started (Live Activities off in Settings?)");
  } catch (e) {
    running = false;
    console.warn("[liveActivity] start failed", e);
  } finally { starting = false; }
}

// 24h of hourly closes for the activity's chart, refetched every 10 min.
let spark: { symbol: string; at: number; closes: number[]; start: number } | null = null;
let sparkLoading = "";
async function loadSpark(sym: string) {
  if (sparkLoading === sym) return;
  // Fresh for 10 min, but always refetch once a new hourly candle has closed.
  const hour = (t: number) => Math.floor(t / 3_600_000);
  if (spark?.symbol === sym && Date.now() - spark.at < 10 * 60_000 && hour(spark.at) === hour(Date.now())) return;
  sparkLoading = sym;
  try {
    // 25 hourly candles minus the one still forming = the last 24 completed
    // hours. Each close is plotted at its candle's close time; the widget
    // then draws the live price at "Now", so no point is ever stale.
    // (live-activity-push builds the exact same series while the app is closed.)
    const candles = (await getBinanceCandles(sym, "1h", 25)).slice(0, -1)
      .filter((c) => c.close > 0 && isFinite(c.close));
    if (candles.length < 2) return;
    spark = {
      symbol: sym, at: Date.now(),
      closes: candles.map((c) => Number(c.close.toPrecision(6))),
      start: (candles[0].time + 3600) * 1000,
    };
    if (cur?.symbol === sym) {
      cur = { ...cur, spark: spark.closes, sparkStart: spark.start };
      if (running) Bridge.updatePriceActivity(cur).catch(() => {});
    }
  } catch { /* chart just stays off */ } finally { if (sparkLoading === sym) sparkLoading = ""; }
}

/** App.tsx: the coin on screen and its latest price / 24h change (%). */
export function reportLivePrice(symbol: string, name: string, price: number | undefined, changePct: number | undefined, stats: LiveStats = {}) {
  if (!ENABLED || !symbol || !price || !(price > 0)) return;
  const sym = symbol.replace(/USDT$/i, "").toUpperCase();
  // Only finite, positive stats go to the native side (others stay unset).
  const clean: LiveStats = {};
  for (const k of ["high", "low", "volume"] as const) { const v = stats[k]; if (typeof v === "number" && v > 0 && isFinite(v)) clean[k] = v; }
  const coinChanged = cur?.symbol !== sym;
  if (spark?.symbol === sym) { clean.spark = spark.closes; clean.sparkStart = spark.start; }
  cur = { symbol: sym, name: name || sym, price, changePct: changePct ?? 0, ...clean };
  void loadSpark(sym);
  if (!running || coinChanged) { void start(); return; }
  const now = Date.now();
  if (now - lastSent < 2000) return; // iOS throttles frequent updates anyway
  lastSent = now;
  Bridge.updatePriceActivity({ price, changePct: changePct ?? 0, ...clean }).catch(() => {});
}
