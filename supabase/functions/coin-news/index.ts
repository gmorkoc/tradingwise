// Coin-specific headlines for the coin page's News tab.
//
// The app's general crypto feeds rarely mention smaller coins (Zcash,
// Kaspa…), so the tab showed "No Zcash-specific headlines". This searches
// Google News for the coin's name over the last 7 days. It runs server-side
// because Google rate-limits the public RSS relay the browser would use.
//
// Request body: { name: "Zcash", symbol?: "ZEC" }
// Response:     { items: [{ title, url, source, pubDate (ms) }] } (newest first)
// Responses are cached in memory per coin for 10 minutes.

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

type Item = { title: string; url: string; source: string; pubDate: number };

const cache = new Map<string, { at: number; items: Item[] }>();
const TTL = 10 * 60_000;

const decode = (s: string) =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .trim();

const tag = (xml: string, name: string) => {
  const m = xml.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`));
  return m ? decode(m[1]) : "";
};

async function search(name: string): Promise<Item[]> {
  const q = `"${name}" crypto when:7d`;
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`;
  const res = await fetch(url, { headers: { "User-Agent": "coinhintz-news/1.0" } });
  if (!res.ok) throw new Error(`google ${res.status}`);
  const xml = await res.text();
  const items: Item[] = [];
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const raw = m[1];
    let title = tag(raw, "title");
    let source = tag(raw, "source");
    // Titles end in " - Publisher"; drop it, keeping the publisher as source.
    const split = title.match(/^(.*)\s+-\s+([^-]+)$/);
    if (split) {
      title = split[1].trim();
      if (!source) source = split[2].trim();
    }
    const link = tag(raw, "link");
    const pub = Date.parse(tag(raw, "pubDate"));
    if (!title || !link) continue;
    items.push({ title, url: link, source: source || "Google News", pubDate: Number.isFinite(pub) ? pub : Date.now() });
  }
  return items.sort((a, b) => b.pubDate - a.pubDate).slice(0, 20);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  let name = "";
  try {
    const body = await req.json();
    name = String(body?.name ?? "").replace(/["<>]/g, "").trim().slice(0, 60);
  } catch { /* empty body */ }
  if (!name) return json({ items: [] }, 400);

  const key = name.toLowerCase();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return json({ items: hit.items });
  try {
    const items = await search(name);
    cache.set(key, { at: Date.now(), items });
    return json({ items });
  } catch (e) {
    if (hit) return json({ items: hit.items });
    return json({ items: [], error: String(e) }, 502);
  }
});
