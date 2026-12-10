import { supabaseAdmin, getAccessToken, sendPush, getSoundsByUser } from "./fcm.ts";
import { logNotifications } from "./notificationLog.ts";

// Shared by daily-brief-push (news-site + Google News headlines) and
// macro-news-push (official Fed / BEA releases): one breaking-news sender,
// cross-source dedupe, and a watchdog that emails the admin when a source
// or one of the two cron functions stops working — so a silent outage can't
// quietly cost us the next big headline.

export interface BreakingResult { tokens: number; sent: number; users: number; }

export async function pushBreaking(title: string, body: string, url: string): Promise<BreakingResult> {
  const { data: eligible } = await supabaseAdmin.from("profiles").select("id").eq("notify_breaking_news", true);
  const userIds = (eligible ?? []).map((u) => u.id);
  if (userIds.length === 0) return { tokens: 0, sent: 0, users: 0 };
  const data = { type: "breaking_news", url };
  // In-app Notifications entry for every opted-in user, devices or not.
  await logNotifications(userIds.map((userId) => ({ userId, type: "breaking_news", title, body, data })));
  const { data: tokens } = await supabaseAdmin.from("device_push_tokens").select("token, user_id").in("user_id", userIds);
  if (!tokens?.length) return { tokens: 0, sent: 0, users: userIds.length };
  const soundByUser = await getSoundsByUser(tokens.map((t) => t.user_id));
  const accessToken = await getAccessToken();
  const results = await Promise.all(tokens.map(({ token, user_id }) =>
    sendPush(accessToken, token, title, body, soundByUser.get(user_id) ?? "bell", data, "time-sensitive")
  ));
  const sent = results.filter(Boolean).length;
  if (sent < tokens.length) {
    await recordHealth("push:fcm", sent > 0, `${tokens.length - sent}/${tokens.length} breaking pushes failed: ${title}`);
  } else {
    await recordHealth("push:fcm", true);
  }
  return { tokens: tokens.length, sent, users: userIds.length };
}

// What breaking news already went out recently (any source), so the same
// story from a second outlet / a later run isn't pushed again.
export async function recentBreaking(hours = 12): Promise<string[]> {
  const since = new Date(Date.now() - hours * 3600_000).toISOString();
  const { data } = await supabaseAdmin.from("user_notifications")
    .select("title, body, created_at").eq("type", "breaking_news").gte("created_at", since)
    .order("created_at", { ascending: false }).limit(200);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const r of data ?? []) {
    const line = `${r.title} — ${r.body}`;
    if (!seen.has(line)) { seen.add(line); out.push(line); }
    if (out.length >= 15) break;
  }
  return out;
}

// ── Health / watchdog ──────────────────────────────────────────────────────

export async function recordHealth(source: string, ok: boolean, error?: string): Promise<void> {
  const now = new Date().toISOString();
  const row = ok
    ? { source, last_ok_at: now, last_run_at: now, consecutive_failures: 0 }
    : { source, last_run_at: now, last_error: (error ?? "failed").slice(0, 500), last_error_at: now };
  if (ok) {
    await supabaseAdmin.from("news_source_health").upsert(row, { onConflict: "source" });
  } else {
    const { data } = await supabaseAdmin.from("news_source_health").select("consecutive_failures").eq("source", source).maybeSingle();
    await supabaseAdmin.from("news_source_health").upsert({ ...row, consecutive_failures: (data?.consecutive_failures ?? 0) + 1 }, { onConflict: "source" });
  }
}

// Stale = no success for this long. Feeds tolerate a few blips; the two cron
// functions heartbeat every 1–2 minutes so they go stale fast.
function staleAfterMs(source: string): number {
  if (source.startsWith("fn:")) return 10 * 60_000;
  if (source.startsWith("push:")) return 0; // judged by consecutive_failures
  return 45 * 60_000;
}
const REALERT_MS = 6 * 3600_000;

export async function checkHealthAndAlert(): Promise<string[]> {
  const { data } = await supabaseAdmin.from("news_source_health").select("*");
  const now = Date.now();
  const bad = (data ?? []).filter((r) => {
    const lastOk = r.last_ok_at ? Date.parse(r.last_ok_at) : 0;
    const staleMs = staleAfterMs(r.source);
    const broken = r.source.startsWith("push:") ? r.consecutive_failures >= 1 : now - lastOk > staleMs && r.consecutive_failures >= 3;
    const fnDead = r.source.startsWith("fn:") && now - lastOk > staleMs;
    const alertedRecently = r.alerted_at && now - Date.parse(r.alerted_at) < REALERT_MS;
    return (broken || fnDead) && !alertedRecently;
  });
  if (bad.length === 0) return [];
  const lines = bad.map((r) => `• ${r.source}: last OK ${r.last_ok_at ?? "never"}, ${r.consecutive_failures} failures in a row — ${r.last_error ?? "no heartbeat"}`);
  const ok = await emailAdmin(`⚠️ coinhintz news alerts: ${bad.length} source(s) failing`, lines.join("\n"));
  if (ok) {
    await supabaseAdmin.from("news_source_health").update({ alerted_at: new Date().toISOString() }).in("source", bad.map((r) => r.source));
  }
  return bad.map((r) => r.source);
}

async function emailAdmin(subject: string, text: string): Promise<boolean> {
  const key = Deno.env.get("RESEND_API_KEY");
  const to = Deno.env.get("ADMIN_NOTIFY_EMAIL");
  if (!key || !to) return false;
  try {
    const esc = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: "coinhintz <support@coinhintz.com>", to, subject,
        html: `<p>The breaking-news pipeline needs a look:</p><pre style="white-space:pre-wrap">${esc}</pre>`,
      }),
    });
    return res.ok;
  } catch {
    return false;
  }
}
