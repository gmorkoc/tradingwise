// Coinhintz Blog pages, rendered by the Vercel Edge Middleware:
//   /blog               → hub (latest articles)
//   /blog/<slug>        → one article
//   /blog/rss.xml       → RSS feed
//   /blog-sitemap.xml   → every article, for search engines
// Articles live in Supabase (magazine_posts, written daily by the
// magazine-write edge function), so new posts appear without a rebuild.
// Server-rendered HTML: full text for search engines. Clean company-blog
// layout: header with topic tabs and search, lead story, a Featured row,
// a grey "Most recent" list and "Discover more". Articles have no photos,
// so each gets a generated brand cover (cover() below), stable per slug.
// The only script is the theme switch and the hub's topic/search filter.

const SITE = 'https://www.coinhintz.io';
const SUPABASE_URL = 'https://odkutrsfiqlydqpudpli.supabase.co';

type Section = { h: string; p: string[] };
type Source = { title: string; url: string; source: string };
type Fact = { k: string; v: string };
export type Post = {
  slug: string;
  title: string;
  description: string;
  body: Section[];
  sources: Source[];
  tags: string[];
  coins: string[];
  facts: Fact[];
  published_at: string;
  // AI illustration (magazine-write "covers" mode); null → drawn cover.
  cover_url?: string | null;
};

async function rest<T>(query: string): Promise<T> {
  const key = process.env.VITE_SUPABASE_ANON_KEY ?? '';
  const res = await fetch(`${SUPABASE_URL}/rest/v1/magazine_posts?${query}`, {
    headers: { apikey: key, Authorization: `Bearer ${key}` },
  });
  if (!res.ok) throw new Error(`supabase ${res.status}`);
  return res.json() as Promise<T>;
}

const esc = (s: string) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const ldJson = (o: unknown) => JSON.stringify(o).replace(/</g, '\\u003c');
// "Dec 16, 2026"
const day = (iso: string) =>
  new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const words = (p: { body?: Section[] }) => (p.body ?? []).flatMap((s) => s.p).join(' ').split(/\s+/).length;
const minutes = (p: { body?: Section[] }) => Math.max(2, Math.round(words(p) / 220));
const label = (p: { tags?: string[] }) => ((p.tags ?? [])[0] ?? 'Analysis').slice(0, 24);
const anchor = (h: string) => h.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// ── Generated covers ────────────────────────────────────────────────────
// Free, generated per article (no image API): see cover() below.
function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function rng(seed: number) {
  let a = seed || 1;
  return () => { a ^= a << 13; a ^= a >>> 17; a ^= a << 5; return ((a >>> 0) % 10000) / 10000; };
}
// Colour moods: base + two glow colours, chosen by the headline's tone.
const MOODS = {
  down: [{ base: '#14070c', a: '#e11d48', b: '#f97316' }, { base: '#12060a', a: '#be123c', b: '#a855f7' }],
  up: [{ base: '#03140f', a: '#10b981', b: '#22d3ee' }, { base: '#04120d', a: '#16a34a', b: '#4f46e5' }],
  calm: [
    { base: '#0a0b1c', a: '#4f46e5', b: '#a855f7' },
    { base: '#06101c', a: '#0ea5e9', b: '#4f46e5' },
    { base: '#0d0a1a', a: '#7c3aed', b: '#ec4899' },
    { base: '#0b0f14', a: '#f59e0b', b: '#4f46e5' },
  ],
};
// What the article is about, from its title: picks the cover's mood.
type Motif = 'down' | 'up' | 'shield' | 'doc' | 'stack' | null;
const motifOf = (title: string): Motif => {
  const s = title.toLowerCase();
  if (/quantum|hack|exploit|theft|stolen|scam|fraud|freeze|frozen|security|secure|protect|vulnerab/.test(s)) return 'shield';
  if (/\betfs?\b|\bsec\b|regulat|law\b|laws|legal|court|congress|senate|policy|approv|licen[cs]e|government|tax/.test(s)) return 'doc';
  if (/plunge|plummet|drop|fall|fell|loss|losses|declin|crash|slump|struggl|sell-?off|bear|tumbl|sink|dip\b|fear/.test(s)) return 'down';
  if (/surge|soar|rally|rall(y|ies)|rise|rising|gain|record|all-time|high\b|bull|jump|climb|breakout/.test(s)) return 'up';
  if (/dormant|whale|wallet|holding|treasury|reserve|buyback|strategy|saylor|stash|accumulat|vault|fund\b|debt/.test(s)) return 'stack';
  return null;
};

// Editorial type cover: the headline itself, set big in white over a dark
// glowing gradient whose colours follow the story's tone (red/orange for
// drops, green/teal for gains, brand indigo/violet otherwise).
let coverSeq = 0;
function cover(slug: string, ticker: string, topic = '', title = '', w = 1200, h = 672): string {
  const r = rng(hash(slug));
  const motif = motifOf(title);
  const pool = motif === 'down' ? MOODS.down : motif === 'up' ? MOODS.up : MOODS.calm;
  const m = pool[hash(slug + 'm') % pool.length];
  // Unique per instance: the same post can appear twice on a page (search shows
  // copies while the originals are hidden), and gradients whose ids live in a
  // display:none SVG stop rendering.
  const id = 'c' + hash(slug + 'id').toString(36) + '_' + (coverSeq++).toString(36);
  // Headline: the part before a colon reads best; wrap to at most 4 lines.
  let head = (title.split(/:\s/)[0] || title || ticker).trim();
  if (head.length > 70) head = head.slice(0, 68).replace(/\s+\S*$/, '') + '…';
  const fs = head.length < 28 ? 92 : head.length < 44 ? 76 : 62;
  const perLine = Math.floor((w * 0.84) / (fs * 0.52));
  const lines: string[] = [];
  for (const word of head.split(/\s+/)) {
    const last = lines[lines.length - 1];
    if (last && (last + ' ' + word).length <= perLine) lines[lines.length - 1] = last + ' ' + word;
    else lines.push(word);
  }
  const shown = lines.slice(0, 4);
  const lh = fs * 1.04, y0 = h - 64 - (shown.length - 1) * lh;
  const g1x = (0.55 + r() * 0.4) * 100, g1y = (r() * 0.5) * 100;
  const g2x = (r() * 0.45) * 100, g2y = (0.1 + r() * 0.4) * 100;
  const parts: string[] = [
    `<defs><radialGradient id="${id}a" cx="${g1x}%" cy="${g1y}%" r="70%"><stop offset="0" stop-color="${m.a}" stop-opacity=".95"/><stop offset="1" stop-color="${m.a}" stop-opacity="0"/></radialGradient>` +
      `<radialGradient id="${id}b" cx="${g2x}%" cy="${g2y}%" r="60%"><stop offset="0" stop-color="${m.b}" stop-opacity=".75"/><stop offset="1" stop-color="${m.b}" stop-opacity="0"/></radialGradient>` +
      `<linearGradient id="${id}s" x1="0" y1="0" x2="0" y2="1"><stop offset=".35" stop-color="${m.base}" stop-opacity="0"/><stop offset="1" stop-color="${m.base}" stop-opacity=".85"/></linearGradient>` +
      `<pattern id="${id}g" width="48" height="48" patternUnits="userSpaceOnUse"><path d="M48 0H0V48" fill="none" stroke="#fff" stroke-opacity=".05" stroke-width="1"/></pattern></defs>`,
    `<rect width="${w}" height="${h}" fill="${m.base}"/>`,
    `<rect width="${w}" height="${h}" fill="url(#${id}a)"/>`,
    `<rect width="${w}" height="${h}" fill="url(#${id}b)"/>`,
    `<rect width="${w}" height="${h}" fill="url(#${id}g)"/>`,
    `<rect width="${w}" height="${h}" fill="url(#${id}s)"/>`,
  ];
  // Kicker: "COINHINTZ · TOPIC" with an accent bar, top-left.
  const tg = esc(topic.toUpperCase().slice(0, 22));
  parts.push(`<rect x="64" y="64" width="44" height="6" rx="3" fill="${m.a}"/>`);
  parts.push(`<text x="64" y="112" font-family="Inter, Arial, sans-serif" font-weight="700" font-size="24" letter-spacing="3" fill="#ffffff" fill-opacity=".9">COINHINTZ${tg ? ` <tspan fill-opacity=".55">·  ${tg}</tspan>` : ''}</text>`);
  // Ticker chip, top-right.
  const tk = esc(ticker.toUpperCase());
  const cw = tk.length * 17 + 48;
  parts.push(`<rect x="${w - 64 - cw}" y="66" width="${cw}" height="48" rx="24" fill="#ffffff" fill-opacity=".12" stroke="#ffffff" stroke-opacity=".25"/><text x="${w - 64 - cw / 2}" y="98" text-anchor="middle" font-family="Inter, Arial, sans-serif" font-weight="700" font-size="22" letter-spacing="1.5" fill="#ffffff">${tk}</text>`);
  // Headline.
  parts.push(`<text font-family="Inter Tight, Inter, Arial, sans-serif" font-weight="800" font-size="${fs}" letter-spacing="-1.5" fill="#ffffff">${shown.map((l, i) => `<tspan x="64" y="${(y0 + i * lh).toFixed(0)}">${esc(l)}</tspan>`).join('')}</text>`);
  return `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid slice" role="img" aria-label="${esc(head)}" xmlns="http://www.w3.org/2000/svg">${parts.join('')}</svg>`;
}
const tickerOf = (p: { coins?: string[] }) => ((p.coins ?? [])[0] ?? 'BTC').slice(0, 4);
const art = (p: Post, eager = false) =>
  p.cover_url && /^https:\/\//.test(p.cover_url)
    ? `<img src="${esc(p.cover_url)}" alt="${esc(p.title)}" width="1536" height="1024"${eager ? ' fetchpriority="high"' : ' loading="lazy"'} decoding="async" />`
    : cover(p.slug, tickerOf(p), label(p), p.title);

const CSS = `
:root{color-scheme:light;--bg:#ffffff;--fg:#0a0b0d;--muted:#5b616e;--soft:#8a919e;--line:#dee1e7;--gray:#f5f6f8;--chip:#eef0f3;--chip-h:#e3e6eb;--primary:#4f46e5;--primary-h:#4338ca;--dark:#0a0b0d;--dark-fg:#ffffff}
html[data-theme="dark"]{color-scheme:dark;--bg:#0a0b10;--fg:#f1f2f6;--muted:#9aa0b4;--soft:#6f7590;--line:#262a38;--gray:#11131b;--chip:#1c1f2b;--chip-h:#262a3a;--primary:#6366f1;--primary-h:#4f46e5;--dark:#f1f2f6;--dark-fg:#0a0b10}
@media (prefers-color-scheme:dark){html:not([data-theme]){color-scheme:dark;--bg:#0a0b10;--fg:#f1f2f6;--muted:#9aa0b4;--soft:#6f7590;--line:#262a38;--gray:#11131b;--chip:#1c1f2b;--chip-h:#262a3a;--primary:#6366f1;--primary-h:#4f46e5;--dark:#f1f2f6;--dark-fg:#0a0b10}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;overflow-x:hidden;background:var(--bg);color:var(--fg);font:16px/1.6 "Inter",system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-font-smoothing:antialiased}
a{color:inherit;text-decoration:none}
.wrap{max-width:1440px;margin:0 auto;padding:0 32px}
.disp{font-family:"Inter Tight","Inter",system-ui,sans-serif;font-weight:400;letter-spacing:-.025em}
.img{display:block;overflow:hidden;border-radius:24px;border:1px solid var(--line);background:var(--chip);aspect-ratio:16/9}
.img svg,.img img{width:100%;height:100%;display:block;object-fit:cover;transition:transform .4s ease}
a:hover > .img svg,.img:hover svg,.img:hover img{transform:scale(1.03)}
/* Header */
.top{border-bottom:1px solid var(--line);background:var(--bg)}
.top .row{display:flex;align-items:center;gap:36px;height:72px}
.logo{display:flex;align-items:center;gap:10px;font-family:"Inter Tight",sans-serif;font-weight:700;font-size:21px;letter-spacing:-.02em}
.logo img{width:34px;height:34px;border-radius:50%;display:block}
.nav{display:flex;gap:32px;font-size:16px;font-weight:500}
.nav a:hover{color:var(--primary)}
.top .end{margin-left:auto;display:flex;align-items:center;gap:10px}
.round{display:inline-flex;align-items:center;justify-content:center;width:40px;height:40px;border:0;border-radius:50%;background:var(--chip);color:var(--fg);cursor:pointer;padding:0}
.round:hover{background:var(--chip-h)}
.round svg{width:18px;height:18px}
.round .moon{display:none}
html[data-theme="dark"] .round .sun{display:none}html[data-theme="dark"] .round .moon{display:block}
@media (prefers-color-scheme:dark){html:not([data-theme]) .round .sun{display:none}html:not([data-theme]) .round .moon{display:block}}
.btn{display:inline-flex;align-items:center;justify-content:center;height:44px;padding:0 20px;border-radius:999px;font-weight:600;font-size:15px;white-space:nowrap}
.btn.gray{background:var(--chip);color:var(--fg)}.btn.gray:hover{background:var(--chip-h)}
.btn.primary{background:var(--primary);color:#fff}.btn.primary:hover{background:var(--primary-h)}
.btn.dark{background:var(--dark);color:var(--dark-fg)}.btn.dark:hover{opacity:.85}
/* Sub bar */
.sub{border-bottom:1px solid var(--line)}
.sub .row{display:flex;align-items:center;gap:24px;height:66px}
.sub-title{font-family:"Inter Tight",sans-serif;font-size:28px;font-weight:400;letter-spacing:-.02em}
.tabs{margin-left:auto;display:flex;gap:6px;overflow-x:auto;scrollbar-width:none}
.tabs::-webkit-scrollbar{display:none}
.tab{padding:8px 12px;border:0;border-radius:999px;background:none;color:var(--fg);font:600 13.5px/1 "Inter",sans-serif;cursor:pointer;white-space:nowrap}
.tab:hover{background:var(--chip)}
.tab.on{background:var(--fg);color:var(--bg)}
.search{display:flex;align-items:center;gap:10px;width:300px;height:44px;padding:0 16px;border-radius:999px;background:var(--chip);color:var(--muted)}
.search svg{width:17px;height:17px;flex:0 0 auto}
.search input{flex:1;min-width:0;border:0;background:none;outline:0;color:var(--fg);font:15px "Inter",sans-serif}
.search input::placeholder{color:var(--muted)}
.search:focus-within{box-shadow:0 0 0 2px var(--primary)}
/* Hub */
.h-title{font-weight:700;margin:84px 0 52px;font-size:clamp(40px,4.6vw,64px);line-height:1.05}
.lead{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:48px;align-items:center}
.lead h2{margin:0 0 20px;font-size:clamp(34px,3.9vw,58px);line-height:1.08}
.lead h2 a:hover,.card h3 a:hover,.row-item h3 a:hover{text-decoration:underline;text-decoration-thickness:2px;text-underline-offset:4px}
.date{margin:0 0 22px;font-size:13px}
.dek{margin:0;font-size:16px;line-height:1.55;color:var(--muted);font-style:italic}
.sec{margin:110px 0 42px;font-size:clamp(36px,3.6vw,56px);line-height:1.05}
.feat{display:grid;grid-auto-flow:column;grid-auto-columns:calc((100% - 56px) / 3.35);gap:28px;overflow-x:auto;scroll-snap-type:x mandatory;padding-bottom:12px;scrollbar-width:thin}
.card{scroll-snap-align:start;min-width:0}
.card h3{margin:22px 0 16px;font-size:28px;line-height:1.18;font-weight:400}
.by{margin:0;font-size:14px;line-height:1.35}
.by b{display:block;font-weight:700}
.by span{font-size:12.5px}
.desc{margin:16px 0 0;font-size:15px;line-height:1.6;color:var(--muted);display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.chip{display:inline-block;margin-top:20px;padding:6px 13px;border:1px solid var(--line);border-radius:999px;font-size:13.5px;font-weight:500;background:var(--bg)}
.chip:hover{border-color:var(--fg)}
.recent{margin-top:110px;padding:70px 0 90px;background:var(--gray)}
.recent .sec{margin-top:0}
.rows{list-style:none;margin:0;padding:0}
.row-item{display:grid;grid-template-columns:400px minmax(0,1fr);gap:26px;align-items:center;padding:0 0 40px;margin:0 0 40px;border-bottom:1px solid var(--line)}
.row-item:last-child{border-bottom:0;margin-bottom:0;padding-bottom:0}
.row-item .img{border-radius:20px}
.row-item h3{margin:0 0 14px;font-size:28px;line-height:1.2;font-weight:400}
.row-item .desc{-webkit-line-clamp:2}
.row-item .chip{margin-top:18px}
.dup{display:none}
body.filtering .dup{display:grid}
body.filtering .top-sec{display:none}
body.filtering .recent{margin-top:0}
.none{display:none;margin:0;color:var(--muted)}
.discover{padding:100px 0 40px;text-align:center}
.discover h2{margin:0 0 16px;font-size:clamp(36px,3.6vw,56px);line-height:1.05}
.discover > .wrap > p{margin:0 0 26px;color:var(--muted)}
.dgrid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:28px;max-width:1150px;margin:56px auto 0;text-align:left}
/* Article */
.art{max-width:none;margin:0}
.crumbs{margin:48px 0 0;font-size:14px;color:var(--muted)}.crumbs a:hover{color:var(--fg)}
.art h1{margin:22px 0 22px;font-size:clamp(36px,4.4vw,60px);line-height:1.08}
.art > .dek{font-size:19px;max-width:900px}
.byline{display:flex;align-items:center;gap:12px;margin:30px 0 40px}
.byline img{width:44px;height:44px;border-radius:50%}
.art-hero{border-radius:28px;aspect-ratio:2/1}
.body{max-width:760px;margin:56px auto 0;font-size:18px;line-height:1.78}
.body h2{margin:52px 0 14px;font-family:"Inter Tight",sans-serif;font-weight:500;font-size:30px;line-height:1.2;letter-spacing:-.02em}
.body p{margin:0 0 22px}
.facts{display:flex;flex-wrap:wrap;gap:10px;margin:0 0 10px}
.facts span{padding:7px 14px;border-radius:999px;background:var(--chip);font-size:14px}
.facts b{margin-right:6px}
.cta{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;margin:48px 0 0;padding:28px 30px;border-radius:24px;background:var(--primary);color:#fff}
.cta p{margin:0;font-family:"Inter Tight",sans-serif;font-size:24px;letter-spacing:-.01em}
.cta a{display:inline-flex;align-items:center;height:44px;padding:0 20px;border-radius:999px;background:#fff;color:#0a0b0d;font-weight:600;font-size:15px}
.sources{margin:48px 0 0;padding:24px 0 0;border-top:1px solid var(--line);font-size:15px;line-height:1.6}
.sources h3{margin:0 0 10px;font-size:15px;font-weight:700}
.sources ul{margin:0;padding-left:18px}.sources li{margin:6px 0}.sources a{text-decoration:underline;text-underline-offset:3px}.sources small{color:var(--soft)}
.note{font-size:13px;color:var(--soft);margin:30px 0 0}
/* Footer */
.foot{border-top:1px solid var(--line);padding:36px 0 52px}
.foot .wrap{display:flex;flex-wrap:wrap;align-items:center;gap:12px 28px;font-size:14px;color:var(--muted)}
.foot a:hover{color:var(--fg)}
.foot .logo{color:var(--fg);font-size:18px;margin-right:auto}
.foot .logo img{width:28px;height:28px}
@media (max-width:1100px){
  .nav{display:none}
  .sub .row{flex-wrap:wrap;height:auto;padding-top:14px;padding-bottom:14px;gap:12px}
  .tabs{margin-left:-12px;order:3;width:calc(100% + 12px)}
  .search{margin-left:auto;width:240px}
  .row-item{grid-template-columns:300px minmax(0,1fr)}
}
@media (max-width:760px){
  .wrap{padding:0 18px}
  .top .row{height:62px;gap:14px}
  .top .btn.gray{display:none}
  .btn{height:40px;padding:0 16px;font-size:14px}
  .sub-title{font-size:24px}
  .search{width:100%;order:2}
  .h-title{margin:44px 0 28px}
  .lead{grid-template-columns:minmax(0,1fr);gap:24px}
  .sec{margin:70px 0 28px}
  .feat{grid-auto-columns:84%}
  .card h3,.row-item h3{font-size:23px}
  .recent{margin-top:70px;padding:48px 0 60px}
  .row-item{grid-template-columns:minmax(0,1fr);gap:18px}
  .dgrid{grid-template-columns:minmax(0,1fr)}
  .body{font-size:17px}
  .art h1{overflow-wrap:break-word}
}
`;

const ORG = { '@type': 'Organization', name: 'Coinhintz', url: `${SITE}/`, logo: { '@type': 'ImageObject', url: `${SITE}/icon-512.png` } };

const SUN_ICON = `<svg class="sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4.2"/><path d="M12 2v2.2M12 19.8V22M4.2 4.2l1.6 1.6M18.2 18.2l1.6 1.6M2 12h2.2M19.8 12H22M4.2 19.8l1.6-1.6M18.2 5.8l1.6-1.6"/></svg>`;
const MOON_ICON = `<svg class="moon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20.5 14.6A8.6 8.6 0 019.4 3.5a8.6 8.6 0 1011.1 11.1z"/></svg>`;
const SEARCH_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5L21 21"/></svg>`;
const LOGO = `<img src="/icon-192.png" alt="" width="34" height="34" />`;

// Most-used tags, for the topic tabs.
const topicsOf = (posts: Pick<Post, 'tags'>[], n = 7) => {
  const counts = new Map<string, number>();
  posts.forEach((p) => (p.tags ?? []).slice(0, 3).forEach((t) => counts.set(t, (counts.get(t) ?? 0) + 1)));
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([t]) => t);
};

function page(o: { path: string; title: string; description: string; body: string; ld: unknown; topics: string[]; hub?: boolean; ogType?: string; published?: string; image?: string | null }): string {
  const ogImage = o.image && /^https:\/\//.test(o.image) ? esc(o.image) : `${SITE}/og-image.png`;
  const url = `${SITE}${o.path}`;
  const tabs = o.topics
    .map((t) => (o.hub ? `<button class="tab" type="button" data-topic="${esc(t)}">${esc(t)}</button>` : `<a class="tab" href="/blog?topic=${encodeURIComponent(t)}">${esc(t)}</a>`))
    .join('');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${esc(o.title)}</title>
<meta name="description" content="${esc(o.description)}" />
<link rel="canonical" href="${url}" />
<link rel="icon" href="/icon.svg" type="image/svg+xml" />
<link rel="alternate" type="application/rss+xml" title="Coinhintz Blog" href="${SITE}/blog/rss.xml" />
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter+Tight:wght@400;500;700;800&family=Inter:ital,wght@0,400;0,500;0,600;0,700;1,400&display=swap" />
<meta property="og:type" content="${o.ogType ?? 'article'}" />
<meta property="og:site_name" content="Coinhintz" />
<meta property="og:url" content="${url}" />
<meta property="og:title" content="${esc(o.title)}" />
<meta property="og:description" content="${esc(o.description)}" />
<meta property="og:image" content="${ogImage}" />
${o.published ? `<meta property="article:published_time" content="${o.published}" />` : ''}
<meta name="twitter:card" content="summary_large_image" />
<meta name="twitter:site" content="@coinhintz" />
<meta name="twitter:title" content="${esc(o.title)}" />
<meta name="twitter:description" content="${esc(o.description)}" />
<meta name="twitter:image" content="${ogImage}" />
<meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)" />
<meta name="theme-color" content="#0a0b10" media="(prefers-color-scheme: dark)" />
<script>try{var t=localStorage.getItem('theme');if(t==='dark'||t==='light')document.documentElement.setAttribute('data-theme',t)}catch(e){}</script>
<script type="application/ld+json">${ldJson(o.ld)}</script>
<style>${CSS}</style>
</head>
<body>
<header class="top"><div class="wrap row">
<a class="logo" href="/">${LOGO}Coinhintz</a>
<nav class="nav" aria-label="Main"><a href="/">Markets</a><a href="/chart/bitcoin">Charts</a><a href="/liquidationheatmap">Liquidations</a><a href="/news">News</a><a href="/learn">Learn</a><a href="/blog">Blog</a></nav>
<div class="end"><button class="round" id="theme" type="button" aria-label="Switch light or dark theme" title="Theme">${SUN_ICON}${MOON_ICON}</button><a class="btn gray" href="/">Open app</a><a class="btn primary" href="/">Get started</a></div>
</div></header>
<div class="sub"><div class="wrap row">
<a class="sub-title" href="/blog">Blog</a>
<nav class="tabs" aria-label="Topics">${tabs}</nav>
<form class="search" action="/blog" role="search">${SEARCH_ICON}<input id="q" name="q" type="search" placeholder="Search" aria-label="Search articles" autocomplete="off" /></form>
</div></div>
<main>
${o.body}
</main>
<footer class="foot"><div class="wrap">
<a class="logo" href="/">${LOGO}Coinhintz</a>
<span>© ${new Date().getUTCFullYear()} Coinhintz</span>
<a href="/blog">Blog</a><a href="/news">Crypto news</a><a href="/learn">Learn</a><a href="/">Crypto markets</a><a href="/chart/bitcoin">Bitcoin chart</a><a href="/liquidationheatmap">Liquidation heatmap</a><a href="/about">About</a><a href="/support">Support</a><a href="/terms">Terms</a><a href="/privacy">Privacy</a><a href="/blog/rss.xml">RSS</a>
</div></footer>
<script>(function(){
var b=document.getElementById('theme');b&&b.addEventListener('click',function(){var h=document.documentElement,cur=h.getAttribute('data-theme')||(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'),n=cur==='dark'?'light':'dark';h.setAttribute('data-theme',n);try{localStorage.setItem('theme',n)}catch(e){}});
var rows=[].slice.call(document.querySelectorAll('.rows [data-tags]'));if(!rows.length)return;
var q=document.getElementById('q'),tabs=[].slice.call(document.querySelectorAll('.tab[data-topic]')),none=document.querySelector('.none'),topic='';
function run(){var s=(q.value||'').trim().toLowerCase(),on=!!(s||topic),n=0;document.body.classList.toggle('filtering',on);
rows.forEach(function(r){var ok=(!topic||r.getAttribute('data-tags').split('|').indexOf(topic)>-1)&&(!s||r.getAttribute('data-text').indexOf(s)>-1);r.style.display=on?(ok?'':'none'):'';if(ok)n++});
if(none)none.style.display=on&&!n?'block':'none';tabs.forEach(function(t){t.classList.toggle('on',t.getAttribute('data-topic')===topic)})}
tabs.forEach(function(t){t.addEventListener('click',function(){topic=topic===t.getAttribute('data-topic')?'':t.getAttribute('data-topic');run()})});
q.form.addEventListener('submit',function(e){e.preventDefault();run()});q.addEventListener('input',run);
var u=new URLSearchParams(location.search);if(u.get('q'))q.value=u.get('q');if(u.get('topic'))topic=u.get('topic');if(q.value||topic)run();
})();</script>
</body>
</html>
`;
}

const HTML_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  // Fresh within 5 min of a new post; served from cache meanwhile.
  'Cache-Control': 'public, max-age=0, s-maxage=300, stale-while-revalidate=86400',
};
const LIST_FIELDS = 'slug,title,description,published_at,tags,coins,body,cover_url';

const href = (p: Post) => `/blog/${esc(p.slug)}`;
const byline = (p: Post) => `<p class="by"><b>Coinhintz</b><span><time datetime="${esc(p.published_at)}">${day(p.published_at)}</time> • ${minutes(p)} min read</span></p>`;
const chip = (p: Post) => `<a class="chip" href="/blog?topic=${encodeURIComponent(label(p))}">${esc(label(p))}</a>`;

const card = (p: Post) => `<article class="card">
<a class="img" href="${href(p)}" tabindex="-1" aria-hidden="true">${art(p)}</a>
<h3 class="disp"><a href="${href(p)}">${esc(p.title)}</a></h3>
${byline(p)}<p class="desc">${esc(p.description)}</p>${chip(p)}
</article>`;

const rowItem = (p: Post, dup = false) => `<li class="row-item${dup ? ' dup' : ''}" data-tags="${esc((p.tags ?? []).join('|'))}" data-text="${esc(`${p.title} ${p.description} ${(p.tags ?? []).join(' ')}`.toLowerCase())}">
<a class="img" href="${href(p)}" tabindex="-1" aria-hidden="true">${art(p)}</a>
<div><h3 class="disp"><a href="${href(p)}">${esc(p.title)}</a></h3>${byline(p)}<p class="desc">${esc(p.description)}</p>${chip(p)}</div>
</li>`;

const DISCOVER = [
  { href: '/learn', t: 'Learn: indicators, liquidations and trading guides', d: 'Plain-English guides to RSI, funding rates, open interest and more.', art: cover('discover-learn', 'LEARN', 'Guides') },
  { href: '/chart/bitcoin', t: 'Live Bitcoin chart with Agent ready', d: 'Candles, indicators and an AI read of the chart in one click.', art: cover('discover-chart', 'BTC', 'Charts') },
  { href: '/liquidationheatmap', t: 'Liquidation heatmap', d: 'See where leveraged positions cluster before price gets there.', art: cover('discover-liq', 'LIQ', 'Market data') },
];

function notFound(): Response {
  const body = `<div class="wrap art"><p class="crumbs"><a href="/blog">Blog</a></p><h1 class="disp">Not found</h1><p class="dek">This article may have moved. <a href="/blog" style="text-decoration:underline">Browse the latest articles →</a></p></div>`;
  return new Response(page({ path: '/blog', title: 'Not found · Coinhintz Blog', description: 'Article not found.', body, ld: {}, topics: [] }), {
    status: 404,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=0, s-maxage=60' },
  });
}

async function hub(): Promise<Response> {
  const posts = await rest<Post[]>(`select=${LIST_FIELDS}&order=published_at.desc&limit=40`);
  const [lead, ...others] = posts;
  const featured = others.slice(0, 4);
  const shownAbove = new Set([lead, ...featured].filter(Boolean).map((p) => p.slug));
  const body = `
<div class="wrap top-sec">
<h1 class="disp h-title">Coinhintz Blog</h1>
${lead ? `<section class="lead">
<a class="img" href="${href(lead)}" tabindex="-1" aria-hidden="true">${art(lead, true)}</a>
<div><h2 class="disp"><a href="${href(lead)}">${esc(lead.title)}</a></h2><p class="date"><time datetime="${esc(lead.published_at)}">${day(lead.published_at)}</time></p><p class="dek">${esc(lead.description)}</p></div>
</section>` : '<p class="dek" style="margin:40px 0">The first articles are on their way.</p>'}
${featured.length ? `<h2 class="disp sec">Featured</h2><div class="feat">${featured.map(card).join('')}</div>` : ''}
</div>
<section class="recent"><div class="wrap">
<h2 class="disp sec">Most recent</h2>
<ul class="rows">${posts.map((p) => rowItem(p, shownAbove.has(p.slug))).join('')}</ul>
<p class="none">No articles match. Try another word or topic.</p>
</div></section>
<section class="discover top-sec"><div class="wrap">
<h2 class="disp">Discover more</h2>
<p>Live market data, guides and tools from Coinhintz.</p>
<a class="btn dark" href="/learn">See all guides</a>
<div class="dgrid">${DISCOVER.map((d) => `<a class="card" href="${d.href}"><span class="img">${d.art}</span><h3 class="disp">${esc(d.t)}</h3><p class="desc">${esc(d.d)}</p></a>`).join('')}</div>
</div></section>
`;
  const ld = {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: 'Coinhintz Blog',
    url: `${SITE}/blog`,
    publisher: ORG,
    mainEntity: { '@type': 'ItemList', itemListElement: posts.map((p, i) => ({ '@type': 'ListItem', position: i + 1, url: `${SITE}/blog/${p.slug}` })) },
  };
  return new Response(
    page({ path: '/blog', title: 'Coinhintz Blog — daily Bitcoin & crypto market analysis', description: 'Daily original Bitcoin and crypto market analysis from Coinhintz: what happened, why it matters and what to watch next.', body, ld, topics: topicsOf(posts), hub: true, ogType: 'website' }),
    { headers: HTML_HEADERS },
  );
}

async function article(slug: string): Promise<Response> {
  if (!/^[a-z0-9-]{1,120}$/.test(slug)) return notFound();
  const [found, latest] = await Promise.all([
    rest<Post[]>(`select=*&slug=eq.${slug}&limit=1`),
    rest<Post[]>(`select=${LIST_FIELDS}&slug=neq.${slug}&order=published_at.desc&limit=12`),
  ]);
  const p = found[0];
  if (!p) return notFound();
  const path = `/blog/${p.slug}`;
  const facts = (p.facts ?? []).filter((f) => f.k && f.v);
  const coin = tickerOf(p);
  const chart = coin === 'ETH' ? { path: '/chart/ethereum', label: 'Open the Ethereum chart' } : { path: '/chart/bitcoin', label: 'Open the Bitcoin chart' };
  const body = `
<div class="wrap"><article class="art">
<p class="crumbs"><a href="/blog">Blog</a> › <a href="/blog?topic=${encodeURIComponent(label(p))}">${esc(label(p))}</a></p>
<h1 class="disp">${esc(p.title)}</h1>
<p class="dek">${esc(p.description)}</p>
<div class="byline">${LOGO}${byline(p)}</div>
<div class="img art-hero">${art(p, true)}</div>
<div class="body">
${facts.length ? `<div class="facts">${facts.map((f) => `<span><b>${esc(f.k)}</b>${esc(f.v)}</span>`).join('')}</div>` : ''}
${p.body.map((s) => `<h2 id="${anchor(s.h)}">${esc(s.h)}</h2>\n${s.p.map((t) => `<p>${esc(t)}</p>`).join('\n')}`).join('\n')}
<div class="cta"><p>Follow it live on Coinhintz</p><a href="${chart.path}">${chart.label} →</a></div>
${p.sources?.length ? `<section class="sources"><h3>Sources</h3><ul>${p.sources.map((s) => `<li><a href="${esc(s.url)}" rel="nofollow noopener" target="_blank">${esc(s.title)}</a> <small>· ${esc(s.source)}</small></li>`).join('')}</ul></section>` : ''}
<p class="note">Original analysis written with AI assistance from public reporting and market data. For information only — not financial advice.</p>
</div>
</article></div>
${latest.length ? `<section class="recent"><div class="wrap"><h2 class="disp sec">Most recent</h2><ul class="rows">${latest.slice(0, 4).map((x) => rowItem(x)).join('')}</ul></div></section>` : ''}`;
  const ld = [
    {
      '@context': 'https://schema.org',
      '@type': 'NewsArticle',
      headline: p.title,
      description: p.description,
      datePublished: p.published_at,
      dateModified: p.published_at,
      mainEntityOfPage: `${SITE}${path}`,
      image: [p.cover_url && /^https:\/\//.test(p.cover_url) ? p.cover_url : `${SITE}/og-image.png`],
      wordCount: words(p),
      author: { '@type': 'Organization', name: 'Coinhintz Blog', url: `${SITE}/blog` },
      publisher: ORG,
      keywords: (p.tags ?? []).join(', '),
    },
    {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Coinhintz', item: `${SITE}/` },
        { '@type': 'ListItem', position: 2, name: 'Blog', item: `${SITE}/blog` },
        { '@type': 'ListItem', position: 3, name: p.title, item: `${SITE}${path}` },
      ],
    },
  ];
  return new Response(
    page({ path, title: `${p.title} · Coinhintz Blog`, description: p.description, body, ld, topics: topicsOf([p, ...latest]), published: p.published_at, image: p.cover_url }),
    { headers: HTML_HEADERS },
  );
}

async function sitemap(): Promise<Response> {
  const posts = await rest<Post[]>('select=slug,published_at&order=published_at.desc&limit=5000');
  const urls = [
    `<url><loc>${SITE}/blog</loc><changefreq>daily</changefreq><priority>0.8</priority></url>`,
    ...posts.map((p) => `<url><loc>${SITE}/blog/${p.slug}</loc><lastmod>${p.published_at.slice(0, 10)}</lastmod></url>`),
  ];
  return new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`, {
    headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=0, s-maxage=600' },
  });
}

async function rss(): Promise<Response> {
  const posts = await rest<Post[]>('select=slug,title,description,published_at&order=published_at.desc&limit=30');
  const items = posts.map((p) => `<item><title>${esc(p.title)}</title><link>${SITE}/blog/${p.slug}</link><guid>${SITE}/blog/${p.slug}</guid><pubDate>${new Date(p.published_at).toUTCString()}</pubDate><description>${esc(p.description)}</description></item>`);
  return new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel><title>Coinhintz Blog</title><link>${SITE}/blog</link><description>Daily Bitcoin and crypto market analysis.</description>${items.join('')}</channel></rss>\n`, {
    headers: { 'Content-Type': 'application/rss+xml; charset=utf-8', 'Cache-Control': 'public, max-age=0, s-maxage=600' },
  });
}

/** Handles /blog, /blog/<slug>, /blog/rss.xml and /blog-sitemap.xml; null for anything else.
 *  The old /magazine URLs (renamed 2026-12-16) redirect permanently to /blog. */
export async function handleMagazine(pathname: string): Promise<Response | null> {
  const path = pathname.replace(/\/+$/, '') || '/';
  if (path === '/magazine' || path.startsWith('/magazine/') || path === '/magazine-sitemap.xml') {
    const to = path.replace(/^\/magazine/, '/blog');
    return new Response(null, { status: 301, headers: { Location: to, 'Cache-Control': 'public, max-age=86400' } });
  }
  try {
    if (path === '/blog-sitemap.xml') return await sitemap();
    if (path === '/blog') return await hub();
    if (path === '/blog/rss.xml') return await rss();
    const m = path.match(/^\/blog\/([^/]+)$/);
    if (m) return await article(decodeURIComponent(m[1]).toLowerCase());
  } catch {
    return new Response('Blog temporarily unavailable', { status: 503, headers: { 'Retry-After': '60', 'Cache-Control': 'no-store' } });
  }
  return null;
}
