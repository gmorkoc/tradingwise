// Coinhintz Magazine writer: publishes one original Bitcoin/crypto article.
//
// Run daily by pg_cron (magazine_posts migration). Each run:
//   1. gathers recent headlines (with summaries where the feed has them)
//      from crypto RSS feeds and Google News, plus live BTC/ETH numbers;
//   2. asks the model to pick ONE story/theme not already covered by a
//      recent post and write an original article about it — analysis in
//      Coinhintz's voice, crediting its sources, never copying them;
//   3. stores it in magazine_posts (the website renders it at
//      /magazine/<slug>, the app lists it).
//
// Auth: x-cron-secret header (same shared secret as the other cron jobs).
// Body (optional): { days?: 1–14 } — how far back to look for stories.
// With days > 1 (backfill), the article is dated to its newest source.

import { supabaseAdmin } from "../_shared/fcm.ts";

const CRON_SECRET = Deno.env.get("CRON_SECRET")!;
const OPENAI_API_KEY = Deno.env.get("OPENAI_API_KEY")!;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

type Story = { title: string; url: string; source: string; summary: string; at: number };

const decode = (s: string) =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/\s+/g, " ")
    .trim();
const tag = (xml: string, name: string) => {
  const m = xml.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`));
  return m ? decode(m[1]) : "";
};

async function readFeed(url: string, source: string, ua = "coinhintz-magazine/1.0"): Promise<Story[]> {
  try {
    const res = await fetch(url, { headers: { "User-Agent": ua }, signal: AbortSignal.timeout(12000) });
    if (!res.ok) return [];
    const xml = await res.text();
    const out: Story[] = [];
    for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
      const raw = m[1];
      let title = tag(raw, "title");
      let src = source;
      if (source === "Google News") {
        const split = title.match(/^(.*)\s+-\s+([^-]+)$/);
        if (split) { title = split[1].trim(); src = split[2].trim(); }
        const s = tag(raw, "source");
        if (s) src = s;
      }
      const link = tag(raw, "link");
      const at = Date.parse(tag(raw, "pubDate"));
      const summary = source === "Google News" ? "" : tag(raw, "description").slice(0, 400);
      if (title && link) out.push({ title, url: link, source: src, summary, at: Number.isFinite(at) ? at : Date.now() });
    }
    return out;
  } catch {
    return [];
  }
}

const gnews = (q: string) => `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`;

async function gatherStories(days: number): Promise<Story[]> {
  const lists = await Promise.all([
    readFeed("https://cointelegraph.com/rss/tag/bitcoin", "CoinTelegraph"),
    readFeed("https://www.coindesk.com/arc/outboundfeeds/rss/", "CoinDesk"),
    readFeed("https://decrypt.co/feed", "Decrypt"),
    readFeed("https://bitcoinmagazine.com/.rss/full/", "Bitcoin Magazine"),
    readFeed("https://cryptoslate.com/feed/", "CryptoSlate"),
    readFeed(gnews(`bitcoin when:${days}d`), "Google News"),
    readFeed(gnews(`(crypto OR ethereum OR stablecoin OR "bitcoin ETF") when:${days}d`), "Google News"),
  ]);
  const since = Date.now() - days * 86400_000 - 6 * 3600_000;
  const seen = new Set<string>();
  return lists
    .flat()
    .filter((s) => s.at >= since)
    .filter((s) => {
      const k = s.title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .sort((a, b) => b.at - a.at)
    .slice(0, 70);
}

async function marketFacts(): Promise<string> {
  const lines: string[] = [];
  for (const sym of ["BTCUSDT", "ETHUSDT"]) {
    try {
      const [t, k] = await Promise.all([
        fetch(`https://data-api.binance.vision/api/v3/ticker/24hr?symbol=${sym}`, { signal: AbortSignal.timeout(8000) }).then((r) => r.json()),
        fetch(`https://data-api.binance.vision/api/v3/klines?symbol=${sym}&interval=1d&limit=31`, { signal: AbortSignal.timeout(8000) }).then((r) => r.json()),
      ]);
      const last = parseFloat(t.lastPrice);
      const wk = Array.isArray(k) && k.length >= 8 ? parseFloat(k[k.length - 8][4]) : NaN;
      const mo = Array.isArray(k) && k.length >= 31 ? parseFloat(k[0][4]) : NaN;
      const pct = (a: number) => (Number.isFinite(a) ? `${(((last - a) / a) * 100).toFixed(1)}%` : "n/a");
      lines.push(`${sym.replace("USDT", "")}: $${last.toLocaleString("en-US", { maximumFractionDigits: 0 })}, 24h ${parseFloat(t.priceChangePercent).toFixed(1)}%, 7d ${pct(wk)}, 30d ${pct(mo)}, 24h high $${parseFloat(t.highPrice).toLocaleString("en-US", { maximumFractionDigits: 0 })}, 24h low $${parseFloat(t.lowPrice).toLocaleString("en-US", { maximumFractionDigits: 0 })}`);
    } catch { /* skip */ }
  }
  return lines.join("\n");
}

const SYSTEM = `You are the senior writer of the Coinhintz Magazine, a crypto market publication. You write ORIGINAL articles: your own analysis and explanation, never a rewrite of one source. Rules:
- Pick ONE story or theme from the headlines that is newsworthy and NOT the same topic as any recently published Coinhintz title. Prefer Bitcoin; other crypto is fine when it clearly matters to Bitcoin or the wider market.
- Stay on that one topic: every section must be about it. Do not bolt unrelated stories together. Background market context belongs in at most one short section.
- Be concrete: prefer specific numbers, names and mechanisms from the sources over generic statements ("investors should stay informed" adds nothing — cut it).
- Only state facts that appear in the provided headlines, summaries or market data, or that are well-established background knowledge. Never invent numbers, quotes, names, dates or events. When a fact comes from a source, attribute it in the text ("according to CoinDesk", "Decrypt reported").
- Never copy sentences from the summaries; write everything in your own words.
- Add value: explain why it matters, the background a newer trader needs, how it connects to the current BTC/ETH price action (use the market data), and what to watch next (levels, dates, data releases).
- Tone: clear, confident, neutral, no hype, no emojis. Not financial advice — never tell readers to buy or sell.
- Length: AT LEAST 800 words (aim for 900–1,100) across 5–7 sections. Every section has a short heading and 2–3 paragraphs; every paragraph is 3–5 full sentences (60–110 words). Go deep: background, mechanics, numbers, competing views, risks.
- Title: specific and search-friendly, max 70 characters, include the main keyword (e.g. "Bitcoin"). Description: one sentence, 120–155 characters.
Respond as JSON only:
{"title": string, "description": string, "tags": string[3-5], "coins": string[] (tickers like "BTC"), "sections": [{"h": string, "p": string[]}], "sourceIdx": number[] (indices of the headlines you used, 1-6)}`;

const slugify = (s: string) =>
  s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80).replace(/-+$/, "");

Deno.serve(async (req) => {
  if (req.headers.get("x-cron-secret") !== CRON_SECRET) return json({ error: "unauthorized" }, 401);
  let days = 1;
  try {
    const b = await req.json();
    // Paid AI covers were switched off (2026-12-16: free only). Answer the
    // old "blog-covers" schedule with a no-op so it never writes an article.
    if (b?.covers !== undefined) return json({ ok: true, covers: "disabled" });
    if (typeof b?.days === "number") days = Math.min(14, Math.max(1, Math.round(b.days)));
  } catch { /* no body */ }

  const [stories, facts, recent] = await Promise.all([
    gatherStories(days),
    marketFacts(),
    supabaseAdmin.from("magazine_posts").select("title").order("published_at", { ascending: false }).limit(40),
  ]);
  if (stories.length < 3) return json({ error: "not enough stories", count: stories.length }, 502);
  const recentTitles = (recent.data ?? []).map((r: { title: string }) => r.title);
  // Topic words of a title, for catching repeats ("quantum", "dormant"…).
  const STOP = new Set(["bitcoin", "bitcoins", "crypto", "cryptocurrency", "market", "markets", "price", "prices", "analysis", "analyzing", "implications", "impact", "amid", "what", "next", "with", "from", "into", "about", "their", "examination", "critical", "exploring", "future", "prospects", "dynamics", "security", "risks", "risky", "proposition", "solutions", "emerge", "faces", "moves", "behind", "factors", "decline", "today", "after", "could", "means"]);
  const topicWords = (s: string) => new Set(s.toLowerCase().replace(/['’]s\b/g, "").split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !STOP.has(w)));
  // Any shared topic word with a recent title counts as a repeat (strict on
  // purpose: two "quantum" or two "Tether" pieces in a row read as duplicates).
  const repeats = (title: string) => {
    const mine = topicWords(title);
    return recentTitles.find((r) => [...topicWords(r)].some((w) => mine.has(w)));
  };

  const list = stories
    .map((s, i) => `${i}. [${new Date(s.at).toISOString().slice(0, 10)} · ${s.source}] ${s.title}${s.summary ? `\n   Summary: ${s.summary}` : ""}`)
    .join("\n");
  const user = `Today is ${new Date().toISOString().slice(0, 10)}.

${days === 1
    ? `Live market data:\n${facts || "(unavailable)"}`
    : `Market data: not provided. The story may be several days old, so do not quote current prices; only use numbers that appear in the headlines or summaries. Write it as of the date of its newest source.`}

Recently published Coinhintz titles (do NOT repeat these topics):
${recentTitles.length ? recentTitles.map((t) => `- ${t}`).join("\n") : "(none yet)"}

Headlines:
${list}`;

  type Draft = { title?: string; description?: string; tags?: string[]; coins?: string[]; sections?: { h: string; p: string[] }[]; sourceIdx?: number[] };
  const ask = async (messages: { role: string; content: string }[]): Promise<Draft | string> => {
    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${OPENAI_API_KEY}`, "Content-Type": "application/json" },
      signal: AbortSignal.timeout(110000),
      body: JSON.stringify({ model: "gpt-4o", temperature: 0.6, max_tokens: 4000, response_format: { type: "json_object" }, messages }),
    });
    if (!res.ok) return `openai ${res.status}: ${(await res.text()).slice(0, 200)}`;
    const out = await res.json();
    const text = out.choices?.[0]?.message?.content ?? "{}";
    try { return JSON.parse(text) as Draft; } catch { return "bad model output"; }
  };
  const wordCount = (d: Draft) => (d.sections ?? []).flatMap((s) => s.p ?? []).join(" ").split(/\s+/).filter(Boolean).length;

  const messages = [{ role: "system", content: SYSTEM }, { role: "user", content: user }];
  let a = await ask(messages);
  if (typeof a === "string") return json({ error: a }, 502);
  // Same topic as a recent post? Ask for a different story (twice at most).
  for (let tries = 0; tries < 2 && a.title && repeats(a.title); tries++) {
    const clash = repeats(a.title)!;
    const retry = await ask([
      ...messages,
      { role: "assistant", content: JSON.stringify({ title: a.title }) },
      { role: "user", content: `"${a.title}" covers the same topic as the already published "${clash}". Pick a DIFFERENT story from the headlines — a different event, company, or theme that none of the recently published titles mention — and write that article instead. Same rules, same JSON shape.` },
    ]);
    if (typeof retry === "string") break;
    a = retry;
  }
  if (a.title && repeats(a.title)) return json({ error: "only repeat topics available", title: a.title }, 409);
  // Models tend to run short: one expansion pass if under 750 words.
  if (wordCount(a) < 750) {
    const longer = await ask([
      ...messages,
      { role: "assistant", content: JSON.stringify(a) },
      { role: "user", content: `That is only ${wordCount(a)} words. Rewrite the same article to at least 850 words: keep the topic, title and sources, add depth (background, how it works, numbers from the headlines, competing views, risks, what to watch). Every paragraph 3–5 sentences, 2–3 paragraphs per section. Same rules, same JSON shape.` },
    ]);
    if (typeof longer !== "string" && wordCount(longer) > wordCount(a)) a = longer;
  }
  const sections = (a.sections ?? []).filter((s) => s?.h && Array.isArray(s.p) && s.p.length);
  if (!a.title || !a.description || sections.length < 3) return json({ error: "incomplete article", a }, 502);

  const used = (a.sourceIdx ?? []).map((i) => stories[i]).filter(Boolean) as Story[];
  const sources = used.map((s) => ({ title: s.title, url: s.url, source: s.source }));
  // Backfill: date the article to its newest source; daily runs: now.
  const publishedAt = days > 1 && used.length ? new Date(Math.max(...used.map((s) => s.at))) : new Date();

  let slug = slugify(a.title) || `bitcoin-${Date.now()}`;
  const { data: clash } = await supabaseAdmin.from("magazine_posts").select("slug").like("slug", `${slug}%`);
  if (clash?.length) slug = `${slug}-${publishedAt.toISOString().slice(0, 10)}`;

  const row = {
    slug,
    title: a.title.slice(0, 110),
    description: a.description.slice(0, 200),
    body: sections,
    sources,
    tags: (a.tags ?? []).slice(0, 6),
    coins: (a.coins ?? []).map((c) => String(c).toUpperCase()).slice(0, 6),
    // Price box only on same-day articles — today's prices would be wrong
    // on a backfilled article dated days earlier.
    // "BTC: $104,212, 24h 1.2%, …" → { k: "BTC", v: "$104,212" }. Cut at
    // ", 24h", not the first comma (that's the thousands separator).
    facts: facts && days === 1
      ? facts.split("\n").map((l) => ({ k: l.split(":")[0], v: (l.split(": ")[1] ?? "").split(", 24h")[0] })).filter((f) => /^\$[\d,.]+$/.test(f.v))
      : [],
    published_at: publishedAt.toISOString(),
  };
  const { error } = await supabaseAdmin.from("magazine_posts").insert(row);
  if (error) return json({ error: error.message }, 500);
  return json({ ok: true, slug, title: row.title, published_at: row.published_at, sources: sources.length });
});
