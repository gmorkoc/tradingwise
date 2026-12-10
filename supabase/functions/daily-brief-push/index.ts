import { supabaseAdmin, getAccessToken, sendPush, getSoundsByUser } from "../_shared/fcm.ts";
import { logNotifications } from "../_shared/notificationLog.ts";
import { pushBreaking, recentBreaking, recordHealth, checkHealthAndAlert } from "../_shared/breakingNews.ts";

// Server-side twin of DailyBrief.tsx's fetchBrief() — same feeds and
// relevance filtering — plus Google News searches, run every 2 minutes (see
// the cron migrations). Two outputs:
//   • Breaking news (time-sensitive push) — an LLM picks a genuinely major
//     headline; if the LLM is unavailable a strict rule set takes over, so
//     an OpenAI outage can't silence a CPI print or an exchange hack.
//   • The routine "📰" digest — at most once every 10 minutes.
// Official Fed / BEA releases are pushed separately by macro-news-push.
const CRON_SECRET = Deno.env.get("CRON_SECRET")!;
const DIGEST_EVERY_MS = 10 * 60_000;
// A headline older than this when we first see it is recorded, not pushed.
const FRESH_MS = 3 * 3600_000;

type Category = "crypto" | "markets" | "geopolitics";

interface BriefItem {
  title: string;
  url: string;
  source: string;
  category: Category;
  pubDate: number;
}

interface FeedDef {
  id: string;
  url: string;
  source: string;
  category: Category;
  ua?: string;
}

const BROWSER_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";

const gnews = (q: string) => `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`;

const FEEDS: FeedDef[] = [
  { id: "cointelegraph", url: "https://cointelegraph.com/rss", source: "CoinTelegraph", category: "crypto" },
  // CoinDesk 429s browser-looking UAs from datacenters; an honest one is fine.
  { id: "coindesk", url: "https://www.coindesk.com/arc/outboundfeeds/rss/", source: "CoinDesk", category: "crypto", ua: "coinhintz-news/1.0" },
  { id: "decrypt", url: "https://decrypt.co/feed", source: "Decrypt", category: "crypto" },
  { id: "cnbc", url: "https://www.cnbc.com/id/20910258/device/rss/rss.html", source: "CNBC Markets", category: "markets" },
  { id: "marketwatch", url: "https://feeds.marketwatch.com/marketwatch/topstories/", source: "MarketWatch", category: "markets" },
  { id: "bbc", url: "https://feeds.bbci.co.uk/news/world/rss.xml", source: "BBC World", category: "geopolitics" },
  { id: "aljazeera", url: "https://www.aljazeera.com/xml/rss/all.xml", source: "Al Jazeera", category: "geopolitics" },
  // Google News aggregates Reuters/AP/Bloomberg/CNBC… within minutes — the
  // fastest broad net for headline macro prints (CPI, jobs) and crypto shocks.
  { id: "gnews-macro", url: gnews('(CPI OR inflation OR "jobs report" OR payrolls OR unemployment OR GDP OR tariff OR recession OR "Treasury yields") when:1h'), source: "Google News", category: "markets" },
  { id: "gnews-crypto", url: gnews("(bitcoin OR crypto OR stablecoin OR ethereum OR SEC OR CFTC) when:1h"), source: "Google News", category: "crypto" },
];

const RELEVANCE_KEYWORDS = [
  "bitcoin", "crypto", "btc", "eth", "ethereum", "blockchain", "stablecoin", "defi",
  "sec ", "cftc", "etf", "coinbase", "binance", "regulation", "regulator",
  "federal reserve", "the fed", "fed rate", "interest rate", "rate cut", "rate hike",
  "inflation", "cpi", "tariff", "sanction", "war", "ukraine", "russia", "israel",
  "gaza", "iran", "china", "taiwan", "geopolitic", "treasury", "dollar", "recession",
  "stock market", "s&p 500", "nasdaq", "dow jones", "oil price", "shutdown",
  "election", "trump", "debt ceiling", "gold price", "sell-off", "selloff",
  "rally", "volatility", "wall street", "central bank", "jerome powell", "imf",
  "payrolls", "jobs report", "unemployment", "gdp", "yields",
];

function isRelevant(title: string): boolean {
  const t = title.toLowerCase();
  return RELEVANCE_KEYWORDS.some((kw) => t.includes(kw));
}

// ── Breaking-news selection ───────────────────────────────────────────────

const SYSTEM_PROMPT = "You flag only genuinely major, market-moving crypto/macro news for an urgent push notification — things like a market-structure bill passing or failing (e.g. the CLARITY Act), an exchange collapse or major hack, a landmark SEC/CFTC ruling, a major stablecoin depeg, a war/geopolitical shock that moves markets, or a headline US macro release reporting its actual number (CPI/inflation print, monthly jobs/nonfarm payrolls report, GDP) — scheduled releases DO count. Do NOT flag Federal Reserve rate decisions, FOMC statements, FOMC minutes or Powell's press conference: those are pushed separately from the Fed's official feed. Never flag a story that is the same event as one in the already-pushed list, even if worded differently or from another outlet. Previews, \"what to expect\" pieces, opinion, routine price moves, minor company news, and ordinary regulatory back-and-forth do NOT qualify. Most headlines should NOT be flagged — when in doubt, don't flag it.";

type Classify = { ok: true; item: BriefItem | null } | { ok: false; error: string };

async function classifyImportant(items: BriefItem[], already: string[]): Promise<Classify> {
  const apiKey = Deno.env.get("OPENAI_API_KEY");
  if (!apiKey) return { ok: false, error: "OPENAI_API_KEY missing" };
  try {
    const candidates = items.slice(0, 15);
    const list = candidates.map((it, i) => `${i}. ${it.title}`).join("\n");
    const pushed = already.length ? already.map((s) => `- ${s}`).join("\n") : "(none)";
    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      signal: AbortSignal.timeout(20000),
      body: JSON.stringify({
        model: "gpt-4o-mini",
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: `Already pushed in the last 12h:\n${pushed}\n\nNew headlines:\n${list}\n\nRespond as JSON: {"importantIndex": <index number, or null if none qualify>}.` },
        ],
      }),
    });
    if (!res.ok) return { ok: false, error: `OpenAI HTTP ${res.status}` };
    const json = await res.json();
    const parsed = JSON.parse(json.choices?.[0]?.message?.content ?? "{}");
    const idx = parsed.importantIndex;
    return { ok: true, item: typeof idx === "number" && candidates[idx] ? candidates[idx] : null };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

// Used only when the LLM is down: strict patterns for the stories we can
// never afford to miss. Previews / speculation are excluded.
// ("hotter than expected/forecast" is a real print, so only forward-looking
// phrasing counts as speculative.)
const SPECULATIVE = /\b(previews?|what to expect|expected to|expects? to|forecast to|set to|seen (rising|falling|easing|cooling)|could|may|might|will|ahead of|week ahead|how to|explained?)\b|\?/i;
const FED = /\b(fed|fomc|federal reserve|powell)\b/i;
const MUST_PUSH: RegExp[] = [
  /\b(cpi|consumer prices?|inflation)\b.*\b(rose|rises|fell|falls|climbs?|cools?|accelerat\w*|slows?|eases?|hotter|cooler|jumps?|surges?)\b/i,
  /\b(payrolls|jobs report|unemployment rate|jobless rate)\b.*\b(\d|rose|rises|fell|falls|added|adds|lost|loses|jumps?|slumps?)\b/i,
  /\b(hack(ed)?|exploit(ed)?|drained|halts? withdrawals|insolven\w*|bankrupt\w*|de-?pegs?|collapses?)\b.*\b(crypto|exchange|bitcoin|stablecoin|defi|protocol|usdt|usdc|tether|binance|coinbase)\b|\b(crypto|exchange|stablecoin|defi|usdt|usdc|tether|binance|coinbase)\b.*\b(hack(ed)?|exploit(ed)?|drained|halts? withdrawals|insolven\w*|bankrupt\w*|de-?pegs?|collapses?)\b/i,
  /\b(sec|cftc)\b.*\b(approves?|approved|rejects?|rejected|sues|sued|charges|drops)\b.*\b(bitcoin|ether|crypto|etf|coinbase|binance|ripple|xrp|solana)\b/i,
];

function ruleBasedPick(items: BriefItem[], already: string[]): BriefItem | null {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((w) => w.length > 3);
  const pushedWords = already.map((s) => new Set(norm(s)));
  for (const it of items) {
    if (SPECULATIVE.test(it.title) || FED.test(it.title)) continue;
    if (!MUST_PUSH.some((re) => re.test(it.title))) continue;
    // Skip if it overlaps heavily with something already pushed.
    const w = norm(it.title);
    const dup = pushedWords.some((p) => w.filter((x) => p.has(x)).length >= Math.max(3, Math.ceil(w.length * 0.5)));
    if (!dup) return it;
  }
  return null;
}

// ── Feeds ─────────────────────────────────────────────────────────────────

function extractTag(block: string, tag: string): string | null {
  const m = block.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, "i"));
  if (!m) return null;
  const cdata = m[1].match(/^\s*<!\[CDATA\[([\s\S]*)\]\]>\s*$/);
  const raw = cdata ? cdata[1] : m[1];
  return raw.trim()
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&apos;/g, "'");
}

// Parses each feed's RSS directly (rss2json served stale snapshots).
// Returns null on failure so the caller can record source health.
async function fetchFeed(feed: FeedDef): Promise<BriefItem[] | null> {
  try {
    const get = () => fetch(feed.url, {
      headers: { "User-Agent": feed.ua ?? BROWSER_UA },
      signal: AbortSignal.timeout(12000),
    });
    let res = await get();
    // One retry for rate limits / server hiccups.
    if (res.status === 429 || res.status >= 500) {
      await new Promise((r) => setTimeout(r, 1500 + Math.random() * 1500));
      res = await get();
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const xml = await res.text();
    const blocks = xml.match(/<item\b[^>]*>[\s\S]*?<\/item>/gi) ?? [];
    const items: BriefItem[] = [];
    for (const block of blocks) {
      let title = extractTag(block, "title");
      const link = extractTag(block, "link");
      if (!title || !link) continue;
      let source = feed.source;
      // Google News: "Headline - Outlet" plus a <source> tag.
      if (feed.id.startsWith("gnews")) {
        const outlet = extractTag(block, "source");
        if (outlet) {
          source = outlet;
          title = title.replace(new RegExp(`\\s+-\\s+${outlet.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`), "");
        }
      }
      const pubDateRaw = extractTag(block, "pubDate");
      items.push({ title, url: link, source, category: feed.category, pubDate: pubDateRaw ? new Date(pubDateRaw).getTime() : Date.now() });
    }
    await recordHealth(`feed:${feed.id}`, true);
    return feed.category === "crypto" && !feed.id.startsWith("gnews") ? items : items.filter((i) => isRelevant(i.title));
  } catch (e) {
    await recordHealth(`feed:${feed.id}`, false, e instanceof Error ? e.message : String(e));
    return null;
  }
}

async function fetchBrief(): Promise<{ items: BriefItem[]; failed: number }> {
  const results = await Promise.all(FEEDS.map(fetchFeed));
  const all = results.flatMap((r) => r ?? []);
  const seen = new Set<string>();
  const deduped = all.filter((item) => {
    const key = item.title.trim().toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { items: deduped.sort((a, b) => b.pubDate - a.pubDate), failed: results.filter((r) => r === null).length };
}

const json = (o: unknown) => new Response(JSON.stringify(o), { headers: { "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.headers.get("x-cron-secret") !== CRON_SECRET) {
    return new Response("Unauthorized", { status: 401 });
  }
  const now = Date.now();
  const { items, failed } = await fetchBrief();
  await recordHealth("fn:daily-brief-push", failed < FEEDS.length, failed ? `${failed}/${FEEDS.length} feeds failed` : undefined);
  const alerted = await checkHealthAndAlert().catch(() => []);
  if (items.length === 0) return json({ fetched: 0, failed, alerted });

  // "New" = a link we've never recorded. (The old newest-pubDate watermark
  // silently dropped any story a feed published a few minutes late.)
  const { count: seenTotal } = await supabaseAdmin.from("news_seen").select("url", { count: "exact", head: true });
  // Chunked: Google News links are long and .in() goes in the URL.
  const seen = new Set<string>();
  for (let i = 0; i < items.length; i += 30) {
    const { data: seenRows, error } = await supabaseAdmin.from("news_seen").select("url").in("url", items.slice(i, i + 30).map((x) => x.url));
    if (error) return json({ error: `news_seen lookup failed: ${error.message}` });
    for (const r of seenRows ?? []) seen.add(r.url);
  }
  const unseen = items.filter((i) => !seen.has(i.url));
  if (unseen.length) {
    await supabaseAdmin.from("news_seen").upsert(
      unseen.map((i) => ({ url: i.url, title: i.title, source: i.source, category: i.category, published_at: new Date(i.pubDate).toISOString() })),
      { onConflict: "url", ignoreDuplicates: true },
    );
  }
  // Housekeeping: forget links older than 3 days.
  await supabaseAdmin.from("news_seen").delete().lt("created_at", new Date(now - 3 * 86400_000).toISOString());

  // First run with the new table: baseline only, push nothing.
  if (!seenTotal) return json({ fetched: items.length, reason: "baseline initialized", recorded: unseen.length });

  const freshItems = unseen.filter((i) => now - i.pubDate <= FRESH_MS).sort((a, b) => b.pubDate - a.pubDate);

  // ── Breaking ──
  let breaking: unknown = null;
  if (freshItems.length) {
    const already = await recentBreaking(12);
    const c = await classifyImportant(freshItems, already);
    await recordHealth("llm:openai", c.ok, c.ok ? undefined : c.error);
    const pick = c.ok ? c.item : ruleBasedPick(freshItems, already);
    if (pick) {
      const r = await pushBreaking("🚨 Breaking", pick.title, pick.url);
      breaking = { title: pick.title, via: c.ok ? "llm" : "rules", ...r };
    }
  }

  // ── Routine digest (≤ once / 10 min) ──
  const { data: state } = await supabaseAdmin.from("daily_brief_alert_state").select("last_digest_at").eq("id", 1).single();
  const lastDigest = state?.last_digest_at ? Date.parse(state.last_digest_at) : 0;
  if (now - lastDigest < DIGEST_EVERY_MS) return json({ fetched: items.length, fresh: freshItems.length, breaking, digest: "throttled", alerted });

  const { data: pending } = await supabaseAdmin.from("news_seen")
    .select("url, title, source, published_at")
    .gt("created_at", new Date(lastDigest || now - DIGEST_EVERY_MS).toISOString())
    .gt("published_at", new Date(now - FRESH_MS).toISOString())
    .order("published_at", { ascending: false }).limit(50);
  if (!pending?.length) return json({ fetched: items.length, fresh: freshItems.length, breaking, digest: 0, alerted });
  await supabaseAdmin.from("daily_brief_alert_state").update({ last_digest_at: new Date(now).toISOString(), updated_at: new Date(now).toISOString() }).eq("id", 1);

  const { data: eligible } = await supabaseAdmin.from("profiles").select("id").eq("notify_daily_brief", true);
  if (!eligible?.length) return json({ fetched: items.length, fresh: freshItems.length, breaking, digest: 0, alerted });
  const { data: tokens } = await supabaseAdmin.from("device_push_tokens").select("token, user_id").in("user_id", eligible.map((u) => u.id));
  if (!tokens?.length) return json({ fetched: items.length, fresh: freshItems.length, breaking, digest: 0, alerted });

  const headline = pending[0];
  const title = `📰 ${headline.source}`;
  const body = pending.length > 1 ? `${headline.title} (+${pending.length - 1} more)` : headline.title;
  const soundByUser = await getSoundsByUser(tokens.map((t) => t.user_id));
  const accessToken = await getAccessToken();
  const dailyBriefPushData = { type: "daily_brief", url: headline.url };
  const results = await Promise.all(tokens.map(({ token, user_id }) =>
    sendPush(accessToken, token, title, body, soundByUser.get(user_id) ?? "bell", dailyBriefPushData)
  ));
  await logNotifications([...new Set(tokens.map((t) => t.user_id))].map((userId) => ({
    userId, type: "daily_brief", title, body, data: dailyBriefPushData,
  })));

  return json({ fetched: items.length, fresh: freshItems.length, breaking, digest: results.filter(Boolean).length, total: tokens.length, alerted });
});
