// Finance headlines for the News page, from public RSS feeds: Yahoo Finance
// (per-ticker), CNBC, MarketWatch, WSJ, BBC Business and Investing.com.
// Read server-side (no CORS, no story caps), merged per section, de-duplicated
// and given each story's REAL photo — from the feed's own media tag, else the
// article page's og:image / twitter:image. Generic images (Yahoo's default
// logo card, a publisher logo reused on many stories) are dropped, so a story
// either has its own photo or none.
// Shared by middleware.ts (live site, /finance-news) and vite.config.ts (dev).

export interface FinanceStory {
  title: string;
  url: string;
  source: string;
  summary: string;
  time: number;      // epoch ms
  image: string | null;
}

export type FinanceSection = "top" | "economy" | "tech" | "crypto";

const YAHOO = (s: string) => `https://feeds.finance.yahoo.com/rss/2.0/headline?s=${encodeURIComponent(s)}&region=US&lang=en-US`;
const CNBC = (id: string) => `https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=${id}`;
const DJ = (f: string) => `https://feeds.content.dowjones.io/public/rss/${f}`;

const FEEDS: Record<FinanceSection, string[]> = {
  top: [YAHOO("^GSPC,^DJI,^IXIC,^RUT"), CNBC("100003114"), DJ("mw_topstories"), "https://feeds.bbci.co.uk/news/business/rss.xml"],
  economy: [YAHOO("^TNX,DX-Y.NYB,GC=F,CL=F"), CNBC("20910258"), DJ("RSSMarketsMain"), "https://www.investing.com/rss/news.rss"],
  tech: [YAHOO("NVDA,MSFT,AAPL,GOOGL,META,AMZN"), CNBC("19854910"), DJ("RSSWSJD")],
  crypto: [YAHOO("BTC-USD,ETH-USD,SOL-USD,XRP-USD,COIN,MSTR")],
};

const UA = "Mozilla/5.0 (compatible; coinhintz)";
const imgCache = new Map<string, { at: number; img: string | null }>();
const sectionCache = new Map<string, { at: number; items: FinanceStory[] }>();
const SECTION_TTL = 5 * 60_000;
const IMG_TTL = 6 * 3600_000;

const SOURCES: Record<string, string> = {
  "finance.yahoo.com": "Yahoo Finance", "uk.finance.yahoo.com": "Yahoo Finance",
  "cnbc.com": "CNBC", "marketwatch.com": "MarketWatch", "wsj.com": "WSJ", "bbc.com": "BBC", "bbc.co.uk": "BBC",
  "investing.com": "Investing.com", "benzinga.com": "Benzinga", "fool.com": "Motley Fool", "thestreet.com": "TheStreet",
  "stocktwits.com": "Stocktwits", "tikr.com": "TIKR", "bloomberg.com": "Bloomberg", "reuters.com": "Reuters",
  "barrons.com": "Barron's", "fortune.com": "Fortune", "businessinsider.com": "Business Insider", "coindesk.com": "CoinDesk",
  "zacks.com": "Zacks", "insidermonkey.com": "Insider Monkey", "gurufocus.com": "GuruFocus", "simplywall.st": "Simply Wall St",
  "beincrypto.com": "BeInCrypto", "techcrunch.com": "TechCrunch",
};

const decodeEntities = (s: string) => s
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
  .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&nbsp;/g, " ");
const text = (s: string) => decodeEntities(s).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const tag = (block: string, name: string) => { const m = block.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`)); return m ? text(m[1]) : ""; };

function sourceOf(url: string): string {
  try {
    const host = new URL(url).hostname.replace(/^www\./, "");
    if (SOURCES[host]) return SOURCES[host];
    const base = host.split(".").slice(-2).join(".");
    if (SOURCES[base]) return SOURCES[base];
    const name = base.split(".")[0];
    return name.charAt(0).toUpperCase() + name.slice(1);
  } catch { return "News"; }
}
const cleanUrl = (u: string) => u.replace(/[?&]\.tsrc=rss$/, "").replace(/\?$/, "");

/** Yahoo's default logo card and similar stand-ins are not real photos. */
function isGeneric(url: string): boolean {
  const u = decodeURIComponent(url).toLowerCase();
  return /\/social\/images\/|yahoo_default|default[_-]?(image|share|og)|placeholder|\/logos?[/_.-]|brand[_-]?logo|favicon/.test(u);
}

async function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return Promise.race([p, new Promise<null>((r) => setTimeout(() => r(null), ms))]);
}

async function pageImage(url: string): Promise<string | null> {
  const hit = imgCache.get(url);
  if (hit && Date.now() - hit.at < (hit.img ? IMG_TTL : 30 * 60_000)) return hit.img;
  try {
    const res = await withTimeout(fetch(url, { headers: { "user-agent": UA, accept: "text/html" } }), 6000);
    if (!res || !res.ok) return null; // timeout / blocked: not cached, retried next time
    // Yahoo pages put the preview-image tag ~170 KB in.
    const html = (await res.text()).slice(0, 700_000);
    const m = html.match(/<meta[^>]+(?:property|name)=["'](?:og:image|twitter:image(?::src)?)["'][^>]*?content=["']([^"']+)["']/i)
      || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["'](?:og:image|twitter:image)["']/i);
    const raw = m && /^https:\/\//.test(m[1]) ? decodeEntities(m[1]) : null;
    const img = raw && !isGeneric(raw) ? raw : null;
    imgCache.set(url, { at: Date.now(), img });
    return img;
  } catch { return null; }
}

// At most `n` page fetches in flight.
async function pool<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k]); }
  }));
  return out;
}

async function readFeed(feedUrl: string): Promise<FinanceStory[]> {
  try {
    const res = await withTimeout(fetch(feedUrl, { headers: { "user-agent": UA, accept: "application/rss+xml, application/xml, text/xml" } }), 8000);
    if (!res || !res.ok) return [];
    const xml = await res.text();
    const out: FinanceStory[] = [];
    for (const m of xml.matchAll(/<item[\s>]([\s\S]*?)<\/item>/g)) {
      const b = m[1];
      const title = tag(b, "title"), url = cleanUrl(tag(b, "link"));
      if (!title || !url) continue;
      const media = b.match(/<media:(?:content|thumbnail)[^>]+url=["']([^"']+)["']/i)?.[1]
        || b.match(/<enclosure[^>]+url=["']([^"']+\.(?:jpe?g|png|webp)[^"']*)["']/i)?.[1];
      const img = media ? decodeEntities(media) : null;
      out.push({
        title, url, source: sourceOf(url),
        summary: (tag(b, "description") || "").slice(0, 400),
        time: Date.parse(tag(b, "pubDate") || tag(b, "dc:date")) || 0,
        image: img && /^https:\/\//.test(img) && !isGeneric(img) ? img : null,
      });
    }
    return out;
  } catch { return []; }
}

/** A section's stories from all its sources, newest first, each with its
 *  own real photo where one exists (looked up for the newest `lookups`). */
export async function getFinanceNews(section: FinanceSection, lookups = 24): Promise<FinanceStory[]> {
  const hit = sectionCache.get(section);
  if (hit && Date.now() - hit.at < SECTION_TTL) return hit.items;
  const lists = await Promise.all(FEEDS[section].map(readFeed));
  const seen = new Set<string>();
  const items: FinanceStory[] = [];
  for (const s of lists.flat().sort((a, b) => b.time - a.time)) {
    const k = s.title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().slice(0, 80);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    items.push(s);
  }
  const need = items.slice(0, lookups).filter((s) => !s.image);
  const imgs = await pool(need, 6, (s) => pageImage(s.url));
  need.forEach((s, i) => { s.image = imgs[i]; });
  // An image used by 2+ different stories is a publisher stand-in, not a photo.
  const count = new Map<string, number>();
  items.forEach((s) => { if (s.image) count.set(s.image, (count.get(s.image) ?? 0) + 1); });
  items.forEach((s) => { if (s.image && (count.get(s.image) ?? 0) > 1) s.image = null; });
  const result = items.slice(0, 40);
  sectionCache.set(section, { at: Date.now(), items: result });
  return result;
}
