import { supabaseAdmin } from "../_shared/fcm.ts";
import { pushBreaking, recordHealth, checkHealthAndAlert } from "../_shared/breakingNews.ts";

// Official-source macro alerts, polled every minute (see the cron
// migration). News-site RSS lags the actual release by minutes and an LLM
// gate can misjudge a scheduled release as "routine" — so the releases that
// always matter are read straight from the agencies' own feeds and pushed
// with no LLM in the way:
//   • Federal Reserve: FOMC statement (decision parsed from the statement),
//     FOMC minutes, unscheduled/emergency actions.
//   • BEA: GDP and Personal Income & Outlays (PCE inflation).
// (BLS — CPI / jobs — blocks automated access; those come through
// daily-brief-push's Google News feeds instead.)
const CRON_SECRET = Deno.env.get("CRON_SECRET")!;
const UA = "Mozilla/5.0 (compatible; coinhintz-alerts/1.0)";
// Only push releases this fresh; older unseen items (first run, outages) are
// just recorded as seen.
const MAX_AGE_MS = 3 * 60 * 60 * 1000;

interface FeedItem { source: string; title: string; link: string; guid: string; pubDate: number; description: string; }
type Kind = "statement" | "minutes" | "emergency" | "gdp" | "pce";

interface SourceDef { id: string; url: string; kindOf: (title: string) => Kind | null; }

const SOURCES: SourceDef[] = [
  {
    id: "fed",
    url: "https://www.federalreserve.gov/feeds/press_monetary.xml",
    kindOf: (t) => {
      if (/issues FOMC statement/i.test(t)) return "statement";
      if (/^Minutes of the Federal Open Market Committee/i.test(t)) return "minutes";
      if (/emergency|unscheduled|intermeeting|liquidity facilit|cuts? (the )?(federal funds|discount) rate|lowers? the federal funds/i.test(t)) return "emergency";
      return null; // projections (released with the statement), discount-rate minutes, schedules…
    },
  },
  {
    id: "bea",
    url: "https://apps.bea.gov/rss/rss.xml",
    kindOf: (t) => {
      if (/^Gross Domestic Product\b/i.test(t) && !/by (state|county|industry)|metropolitan/i.test(t)) return "gdp";
      if (/^Personal Income and Outlays\b/i.test(t)) return "pce";
      return null;
    },
  },
];

function tag(block: string, name: string): string {
  const m = block.match(new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`, "i"));
  if (!m) return "";
  const c = m[1].match(/<!\[CDATA\[([\s\S]*?)\]\]>/);
  return (c ? c[1] : m[1]).trim()
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&apos;/g, "'");
}

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url, { headers: { "User-Agent": UA, "Cache-Control": "no-cache" }, signal: AbortSignal.timeout(12000) });
  if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`);
  return await res.text();
}

async function fetchItems(src: SourceDef): Promise<FeedItem[]> {
  const xml = await fetchText(src.url);
  const items = [...xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)].map((m) => {
    const b = m[1];
    const link = tag(b, "link");
    return {
      source: src.id, title: tag(b, "title"), link, guid: tag(b, "guid") || link,
      pubDate: Date.parse(tag(b, "pubDate").replace(/\s(EST|EDT)$/, (z) => (z.trim() === "EST" ? " -0500" : " -0400"))) || 0,
      description: tag(b, "description").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(),
    };
  }).filter((i) => i.title && i.link);
  if (items.length === 0) throw new Error(`${src.url} → no items parsed`);
  return items;
}

// "4-1/4" → 4.25, "1/2" → 0.5, "4" → 4
function num(s: string): number {
  const m = s.trim().match(/^(\d+)?(?:-?(\d)\/(\d))?$/);
  if (!m) return NaN;
  return (m[1] ? Number(m[1]) : 0) + (m[2] ? Number(m[2]) / Number(m[3]) : 0);
}
const pct = (n: number) => n.toFixed(2);

interface Decision { action: "raise" | "lower" | "hold"; bp: number; lo: number; hi: number; vote: string | null; }

export function parseDecision(text: string): Decision | null {
  const t = text.replace(/\s+/g, " ");
  const m = t.match(/decided to (raise|lower|maintain|reduce|increase) the target range for the federal funds rate(?: by ([\d\-\/]+|\d+) (?:basis points?|percentage points?))? (?:to|at) ([\d\-\/]+) to ([\d\-\/]+) percent/i);
  if (!m) return null;
  const verb = m[1].toLowerCase();
  const action = verb === "maintain" ? "hold" : (verb === "raise" || verb === "increase") ? "raise" : "lower";
  let bp = 0;
  if (m[2]) bp = /basis point/i.test(m[0]) ? Number(m[2]) : Math.round(num(m[2]) * 100);
  const vote = t.match(/by an? (\d+-\d+) vote/i)?.[1] ?? null;
  return { action, bp, lo: num(m[3]), hi: num(m[4]), vote };
}

const sentences = (s: string) => s.replace(/\bU\.S\./g, "US").match(/[^.]+(?:\.\d[^.]*)*\./g)?.map((x) => x.trim()) ?? [];
const clip = (s: string, n = 200) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);

async function buildMessage(item: FeedItem, kind: Kind): Promise<{ title: string; body: string }> {
  switch (kind) {
    case "minutes":
      return { title: "🏦 FOMC minutes are out", body: item.title.replace(/^Minutes of the Federal Open Market Committee,?\s*/i, "Minutes of the ") + " meeting — tap to read." };
    case "emergency":
      return { title: "🚨 Fed: unscheduled action", body: item.title };
    case "gdp": {
      const s = sentences(item.description).find((x) => /percent/i.test(x)) ?? item.title;
      return { title: `📊 US GDP — ${item.title.replace(/^Gross Domestic Product,?\s*/i, "")}`, body: clip(s) };
    }
    case "pce": {
      const ss = sentences(item.description);
      const s = ss.find((x) => /PCE price index/i.test(x)) ?? ss.find((x) => /percent/i.test(x)) ?? item.title;
      return { title: `📊 PCE inflation — ${item.title.replace(/^Personal Income and Outlays,?\s*/i, "")}`, body: clip(s) };
    }
    case "statement": {
      try {
        const html = await fetchText(item.link);
        const text = html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ");
        const d = parseDecision(text);
        if (d && Number.isFinite(d.lo) && Number.isFinite(d.hi)) {
          const range = `${pct(d.lo)}–${pct(d.hi)}%`;
          const vote = d.vote ? ` Vote ${d.vote.replace("-", "–")}.` : "";
          if (d.action === "hold") return { title: "🏦 Fed holds rates", body: `Target range stays at ${range}.${vote} Tap for the statement.` };
          const verb = d.action === "raise" ? "raises" : "cuts";
          return { title: `🏦 Fed ${verb} rates${d.bp ? ` by ${d.bp} bp` : ""}`, body: `Target range now ${range}.${vote} Tap for the statement.` };
        }
      } catch { /* fall through to the generic text */ }
      return { title: "🏦 Fed rate decision is out", body: "The FOMC statement was just released — tap to read it." };
    }
  }
}

Deno.serve(async (req) => {
  if (req.headers.get("x-cron-secret") !== CRON_SECRET) {
    return new Response("Unauthorized", { status: 401 });
  }
  const now = Date.now();
  const out: Record<string, unknown>[] = [];
  const errors: string[] = [];

  for (const src of SOURCES) {
    let items: FeedItem[];
    try {
      items = await fetchItems(src);
      await recordHealth(`feed:${src.id}`, true);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      errors.push(msg);
      await recordHealth(`feed:${src.id}`, false, msg);
      continue;
    }
    const { data: seenRows } = await supabaseAdmin
      .from("macro_news_seen").select("guid").in("guid", items.map((i) => i.guid));
    const seen = new Set((seenRows ?? []).map((r) => r.guid));
    // Oldest first so a statement + minutes on the same run arrive in order.
    for (const item of items.filter((i) => !seen.has(i.guid)).sort((a, b) => a.pubDate - b.pubDate)) {
      const kind = src.kindOf(item.title);
      const fresh = item.pubDate > 0 && now - item.pubDate <= MAX_AGE_MS;
      // Claim the row first — an overlapping run gets nothing back and skips,
      // so nobody is pushed twice.
      const { data: claimed } = await supabaseAdmin.from("macro_news_seen")
        .upsert({ guid: item.guid, source: src.id, title: item.title, kind, published_at: item.pubDate ? new Date(item.pubDate).toISOString() : null },
          { onConflict: "guid", ignoreDuplicates: true })
        .select("guid");
      if (!claimed?.length || !kind || !fresh) { out.push({ title: item.title, pushed: false }); continue; }
      const msg = await buildMessage(item, kind);
      const r = await pushBreaking(msg.title, msg.body, item.link);
      await supabaseAdmin.from("macro_news_seen").update({ pushed_at: new Date().toISOString(), push_title: msg.title, push_body: msg.body, sent: r.sent }).eq("guid", item.guid);
      out.push({ title: item.title, pushed: true, ...r, msg });
    }
  }

  await recordHealth("fn:macro-news-push", errors.length < SOURCES.length, errors.join("; "));
  const alerted = await checkHealthAndAlert().catch(() => []);
  return new Response(JSON.stringify({ results: out, errors, alerted }), { headers: { "Content-Type": "application/json" } });
});
