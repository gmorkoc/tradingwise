// coinhintz Magazine pages, rendered by the Vercel Edge Middleware:
//   /magazine               → hub (latest articles)
//   /magazine/<slug>        → one article
//   /magazine/rss.xml       → RSS feed
//   /magazine-sitemap.xml   → every article, for search engines
// Articles live in Supabase (magazine_posts, written daily by the
// magazine-write edge function), so new posts appear without a rebuild.
// Plain HTML, no JavaScript: full text for search engines. Editorial print
// layout: giant masthead, news ticker, lead story with a big cover, list
// with thumbnails and an "issue" sidebar. Articles have no photos, so each
// gets a generated monochrome cover (cover() below), stable per slug.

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
// "16. December 2026", as in print magazines.
const day = (iso: string) => {
  const d = new Date(iso);
  return `${d.getUTCDate()}. ${d.toLocaleDateString('en-US', { month: 'long', timeZone: 'UTC' })} ${d.getUTCFullYear()}`;
};
const words = (p: { body?: Section[] }) => (p.body ?? []).flatMap((s) => s.p).join(' ').split(/\s+/).length;
const minutes = (p: { body?: Section[] }) => Math.max(2, Math.round(words(p) / 220));
const label = (p: { tags?: string[] }) => ((p.tags ?? [])[0] ?? 'Analysis').slice(0, 18);
const anchor = (h: string) => h.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// ── Generated covers ────────────────────────────────────────────────────
// Monochrome editorial art (one warm accent), seeded by the slug so every
// article keeps its own picture: candles, rings or a halftone field, with
// the coin's ticker set huge behind.
function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function rng(seed: number) {
  let a = seed || 1;
  return () => { a ^= a << 13; a ^= a >>> 17; a ^= a << 5; return ((a >>> 0) % 10000) / 10000; };
}
function cover(slug: string, ticker: string, w = 1200, h = 640): string {
  const r = rng(hash(slug));
  const style = hash(slug + 'x') % 3;
  // Colours come from the page theme (CSS variables --cv-*), so covers switch
  // with light/dark: fill/stroke values here are CSS var() strings.
  const INK = 'var(--cv-ink)', PAPER = 'var(--cv-paper)', MID = 'var(--cv-ink)', ACCENT = 'var(--cv-accent)';
  const parts: string[] = [`<rect width="${w}" height="${h}" fill="${PAPER}"/>`];
  // Huge ticker behind everything.
  parts.push(`<text x="${w * 0.5}" y="${h * 0.78}" text-anchor="middle" font-family="Archivo, Arial Black, sans-serif" font-weight="900" font-size="${h * 0.86}" fill="${INK}" opacity=".08" letter-spacing="-8">${esc(ticker)}</text>`);
  if (style === 0) {
    // Candlesticks drifting across the frame.
    const n = 26, bw = w / n;
    let y = h * (0.35 + r() * 0.3);
    for (let i = 0; i < n; i++) {
      const move = (r() - 0.5) * h * 0.18;
      const open = y, close = Math.min(h * 0.9, Math.max(h * 0.1, y + move));
      const hi = Math.min(open, close) - r() * h * 0.08, lo = Math.max(open, close) + r() * h * 0.08;
      const up = close < open;
      const x = i * bw + bw * 0.22, cw = bw * 0.56;
      const fill = i === Math.floor(n * 0.7) ? ACCENT : up ? PAPER : INK;
      parts.push(`<line x1="${x + cw / 2}" x2="${x + cw / 2}" y1="${hi}" y2="${lo}" stroke="${INK}" stroke-width="3"/>`);
      parts.push(`<rect x="${x}" y="${Math.min(open, close)}" width="${cw}" height="${Math.max(4, Math.abs(close - open))}" fill="${fill}" stroke="${INK}" stroke-width="3"/>`);
      y = close;
    }
  } else if (style === 1) {
    // Concentric rings off-centre, like a coin seen up close.
    const cx = w * (0.3 + r() * 0.4), cy = h * (0.35 + r() * 0.3);
    for (let i = 18; i > 0; i--) {
      const rad = i * (Math.max(w, h) / 22);
      parts.push(`<circle cx="${cx}" cy="${cy}" r="${rad}" fill="${i % 2 ? INK : PAPER}" opacity="${i % 2 ? 0.9 : 1}"/>`);
    }
    parts.push(`<circle cx="${cx}" cy="${cy}" r="${Math.max(w, h) / 22}" fill="${ACCENT}"/>`);
    parts.push(`<path d="M0 ${h * 0.72} L${w} ${h * 0.5}" stroke="${PAPER}" stroke-width="${h * 0.05}"/>`);
  } else {
    // Halftone field: dot size follows a wave.
    const step = 26, phase = r() * 6.28, amp = 0.5 + r() * 0.4;
    for (let y = step / 2; y < h; y += step) {
      for (let x = step / 2; x < w; x += step) {
        const v = (Math.sin(x / w * 6.28 * 1.4 + phase) * amp + Math.cos(y / h * 6.28 + phase * 0.7) * 0.5 + 1) / 2.2;
        const rad = Math.max(0.6, v * step * 0.52);
        parts.push(`<circle cx="${x}" cy="${y}" r="${rad.toFixed(1)}" fill="${INK}"/>`);
      }
    }
  }
  parts.push(`<rect width="${w}" height="${h}" fill="${MID}" opacity=".06"/>`);
  // var() is reliable in style, not in presentation attributes: move them.
  const svg = parts.join('').replace(/<[^>]+>/g, (tag) => {
    const css: string[] = [];
    const out = tag.replace(/\s(fill|stroke)="(var\([^"]+\))"/g, (_, k, v) => { css.push(`${k}:${v}`); return ''; });
    return css.length ? out.replace(/(\/?>)$/, ` style="${css.join(';')}"$1`) : out;
  });
  return `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid slice" role="img" aria-label="${esc(ticker)} illustration" xmlns="http://www.w3.org/2000/svg">${svg}</svg>`;
}
const tickerOf = (p: { coins?: string[] }) => ((p.coins ?? [])[0] ?? 'BTC').slice(0, 4);

const CSS = `
/* coinhintz brand: navy ink, indigo accent. Light by default; dark from the
   device, or from the reader's pick (html[data-theme], saved as "theme",
   the same key the app uses). */
:root{color-scheme:light;--bg:#ffffff;--fg:#14162b;--muted:#5b6080;--soft:#8a8fac;--rule:#14162b;--hair:#e6e8f0;--bar:#4f46e5;--bar-fg:#ffffff;--accent:#4f46e5;--cv-paper:#eef0fb;--cv-ink:#14162b;--cv-accent:#4f46e5;--card:#4f46e5;--card2:#312e81}
html[data-theme="dark"]{color-scheme:dark;--bg:#0b0d14;--fg:#eceef8;--muted:#a0a5c0;--soft:#6f7494;--rule:#3a3f5c;--hair:#22263a;--bar:#6366f1;--bar-fg:#ffffff;--accent:#818cf8;--cv-paper:#0e1126;--cv-ink:#6d72f3;--cv-accent:#ffffff;--card:#4338ca;--card2:#1e1b4b}
@media (prefers-color-scheme:dark){html:not([data-theme]){color-scheme:dark;--bg:#0b0d14;--fg:#eceef8;--muted:#a0a5c0;--soft:#6f7494;--rule:#3a3f5c;--hair:#22263a;--bar:#6366f1;--bar-fg:#ffffff;--accent:#818cf8;--cv-paper:#0e1126;--cv-ink:#6d72f3;--cv-accent:#ffffff;--card:#4338ca;--card2:#1e1b4b}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;overflow-x:hidden;background:var(--bg);color:var(--fg);font:16px/1.65 "Inter",system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-font-smoothing:antialiased}
a{color:inherit}
.wrap{max-width:1240px;margin:0 auto;padding:0 32px;container-type:inline-size}
.display{font-family:"Archivo","Inter",system-ui,sans-serif;font-weight:900;font-stretch:112%;text-transform:uppercase;letter-spacing:-.02em;line-height:.92}
/* Top bar */
.mtop{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:22px 0 14px;border-bottom:1px solid var(--rule)}
.mbrand{font-family:"Archivo",sans-serif;font-weight:800;font-size:15px;letter-spacing:.02em;text-transform:uppercase;text-decoration:none}
.mnav{display:flex;align-items:center;gap:22px;font-size:14px}
.mnav a{text-decoration:none}.mnav a:hover{text-decoration:underline}
.mnav .dash{color:var(--soft)}
.mnav .ic{display:inline-flex;gap:12px}
.mnav .ic svg{width:15px;height:15px;display:block}
.mtheme{display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;margin-left:-6px;border:1px solid var(--hair);border-radius:999px;background:none;color:var(--fg);cursor:pointer;padding:0}
.mtheme:hover{border-color:var(--accent);color:var(--accent)}
.mtheme svg{width:15px;height:15px}
.mtheme .moon{display:none}
html[data-theme="dark"] .mtheme .sun{display:none}html[data-theme="dark"] .mtheme .moon{display:block}
@media (prefers-color-scheme:dark){html:not([data-theme]) .mtheme .sun{display:none}html:not([data-theme]) .mtheme .moon{display:block}}
/* Masthead */
.mast{margin:14px 0 18px;font-size:11.6cqi;white-space:nowrap;overflow:hidden}
/* Ticker */
.ticker{display:flex;align-items:center;background:var(--fg);color:var(--bg);height:44px;overflow:hidden;font-size:14px}
.ticker b{flex:0 0 auto;position:relative;z-index:1;align-self:stretch;display:flex;align-items:center;background:var(--fg);padding:0 18px;font-family:"Archivo",sans-serif;font-weight:800;letter-spacing:.02em;text-transform:uppercase}
.ticker-track{display:flex;white-space:nowrap;animation:tick 70s linear infinite}
.ticker-track a{text-decoration:none;padding-right:10px}.ticker-track a:hover{text-decoration:underline}
.ticker-track span{padding:0 10px 0 0;opacity:.85}
@keyframes tick{from{transform:translateX(0)}to{transform:translateX(-50%)}}
@media (prefers-reduced-motion:reduce){.ticker-track{animation:none}}
/* Lead */
.lead{display:grid;grid-template-columns:1.05fr 1fr;gap:48px;align-items:start;margin:64px 0 40px}
.lead h2{margin:0;font-size:clamp(34px,4.6vw,64px)}
.lead h2 a{text-decoration:none}.lead h2 a:hover{text-decoration:underline;text-decoration-thickness:3px}
.lead-side p{margin:0 0 26px;font-size:14px;line-height:1.7;color:var(--muted)}
.meta{display:flex;align-items:center;gap:22px;flex-wrap:wrap;font-size:12.5px}
.meta b{font-weight:700;margin-right:6px}
.meta span{color:var(--muted)}
.pill{margin-left:auto;padding:3px 12px;border:1px solid var(--rule);border-radius:999px;font-size:10.5px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;white-space:nowrap}
.hero{display:block;aspect-ratio:16/8.4;overflow:hidden;background:var(--cv-paper)}
.hero svg{width:100%;height:100%;display:block}
/* List + sidebar */
.grid{display:grid;grid-template-columns:minmax(0,1fr) 260px;gap:56px;margin:48px 0 0}
.items{list-style:none;margin:0;padding:0}
.items li{display:grid;grid-template-columns:150px minmax(0,1fr);gap:28px;padding:0 0 34px;margin:0 0 34px;border-bottom:1px solid var(--rule)}
.items li:last-child{border-bottom:0;margin-bottom:0;padding-bottom:0}
.thumb{display:block;aspect-ratio:1;overflow:hidden;background:var(--cv-paper)}
.thumb svg{width:100%;height:100%;display:block}
.items h3{margin:2px 0 10px;font-family:"Archivo",sans-serif;font-weight:800;font-size:24px;line-height:1.2;letter-spacing:-.01em}
.items h3 a{text-decoration:none}.items h3 a:hover{color:var(--accent)}
.items p{margin:0 0 22px;font-size:13.5px;line-height:1.7;color:var(--muted)}
.side h4{margin:0 0 6px;font-family:"Archivo",sans-serif;font-size:11px;font-weight:800;letter-spacing:.08em;text-transform:uppercase}
.issue{margin:0 0 18px;color:var(--accent);font-family:"Archivo",sans-serif;font-weight:900;font-size:34px;letter-spacing:-.01em}
.cover-card{display:block;position:relative;aspect-ratio:3/4;background:linear-gradient(160deg,var(--card),var(--card2));color:#fff;text-decoration:none;overflow:hidden;padding:20px}
.cover-card .t{font-family:"Archivo",sans-serif;font-weight:900;font-stretch:100%;font-size:32px;line-height:.9;letter-spacing:-.02em;text-transform:uppercase}
.cover-card .s{display:block;margin-top:6px;font-family:"Archivo",sans-serif;font-weight:800;font-size:13px;letter-spacing:.1em;text-transform:uppercase}
.cover-card .art{position:absolute;inset:auto 0 0 0;height:58%;opacity:.4;mix-blend-mode:screen}
.cover-card .art svg{width:100%;height:100%;display:block}
.cover-card .badge{position:absolute;left:18px;bottom:18px;width:86px;height:86px;border-radius:50%;background:#fff;color:#4f46e5;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;font-family:"Archivo",sans-serif;font-weight:900;font-size:11px;line-height:1.1;text-transform:uppercase;transform:rotate(-12deg)}
.cover-card .badge em{font-style:normal;font-size:15px}
.side-cta{display:block;margin:14px 0 30px;font-size:13px;font-weight:700;color:var(--accent)}
.topics{list-style:none;margin:0;padding:0;border-top:1px solid var(--rule)}
.topics li{display:flex;justify-content:space-between;padding:10px 0;border-bottom:1px solid var(--hair);font-size:13.5px}
.topics li span{color:var(--soft)}
/* Article */
.crumbs{margin:26px 0 0;font-size:12.5px;color:var(--muted)}.crumbs a{color:var(--muted)}
.art-head{display:grid;grid-template-columns:1.25fr 1fr;gap:48px;align-items:end;margin:34px 0 40px}
.art-head h1{margin:0;font-size:clamp(34px,5vw,72px)}
.body{max-width:720px;margin:56px auto 0;font-size:18px;line-height:1.8}
.body h2{margin:48px 0 12px;font-family:"Archivo",sans-serif;font-weight:800;font-size:28px;line-height:1.2;letter-spacing:-.01em}
.body p{margin:0 0 20px}
.facts{display:flex;flex-wrap:wrap;gap:10px;margin:0 0 30px}
.facts span{padding:6px 12px;border:1px solid var(--rule);border-radius:999px;font-size:13px}
.facts b{margin-right:6px}
.sources{margin:44px 0 0;padding:20px 0 0;border-top:1px solid var(--rule);font-size:14.5px;line-height:1.6}
.sources h3{margin:0 0 8px;font-family:"Archivo",sans-serif;font-size:12px;font-weight:800;letter-spacing:.08em;text-transform:uppercase}
.sources ul{margin:0;padding-left:18px}.sources li{margin:5px 0}.sources small{color:var(--soft)}
.cta{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;margin:44px 0 0;padding:22px 24px;background:var(--bar);color:var(--bar-fg)}
.cta p{margin:0;font-family:"Archivo",sans-serif;font-weight:800;font-size:18px;text-transform:uppercase}
.cta a{padding:10px 18px;border:1px solid var(--bar-fg);border-radius:999px;text-decoration:none;font-weight:700;font-size:14px}
.note{font-size:12.5px;color:var(--soft);margin:30px 0 0}
.more{margin:80px 0 0;padding-top:18px;border-top:1px solid var(--rule)}
.more h2{margin:0 0 30px;font-size:clamp(30px,4vw,48px)}
/* Footer */
.mfoot{margin:80px 0 0;border-top:1px solid var(--rule);padding:26px 0 48px;display:flex;flex-wrap:wrap;gap:10px 24px;font-size:13px;color:var(--muted)}
.mfoot a{text-decoration:none}.mfoot a:hover{text-decoration:underline}
@media (max-width:900px){
  .wrap{padding:0 18px}
  .mnav{gap:14px;font-size:13px}.mnav .dash,.mnav .ic{display:none}
  .lead,.art-head{grid-template-columns:minmax(0,1fr);gap:22px;margin:40px 0 28px}
  .mtop{flex-wrap:wrap;gap:8px 16px}.mbrand{font-size:13px}
  .lead h2,.art-head h1{overflow-wrap:break-word;font-size:clamp(28px,8.4vw,44px)}
  .grid{grid-template-columns:minmax(0,1fr);gap:40px}
  .pill{margin-left:0}
  .items li{grid-template-columns:96px minmax(0,1fr);gap:16px}
  .items h3{font-size:19px}
  .items p{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;margin-bottom:14px}
  .meta{gap:12px}
  .body{font-size:17px}
}
`;

const ORG = { '@type': 'Organization', name: 'coinhintz', url: `${SITE}/`, logo: { '@type': 'ImageObject', url: `${SITE}/icon-512.png` } };

const X_ICON = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M17.8 3h3.1l-6.8 7.7L22 21h-6.2l-4.9-6.3L5.3 21H2.2l7.3-8.3L1.8 3h6.4l4.4 5.8zm-1.1 16.2h1.7L7.4 4.7H5.6z"/></svg>`;
const RSS_ICON = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="19" r="2.2"/><path d="M3 10.5v3a7.5 7.5 0 017.5 7.5h3A10.5 10.5 0 003 10.5zM3 3v3a15 15 0 0115 15h3A18 18 0 003 3z"/></svg>`;

const SUN_ICON = `<svg class="sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4.2"/><path d="M12 2v2.2M12 19.8V22M4.2 4.2l1.6 1.6M18.2 18.2l1.6 1.6M2 12h2.2M19.8 12H22M4.2 19.8l1.6-1.6M18.2 5.8l1.6-1.6"/></svg>`;
const MOON_ICON = `<svg class="moon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20.5 14.6A8.6 8.6 0 019.4 3.5a8.6 8.6 0 1011.1 11.1z"/></svg>`;

function page(o: { path: string; title: string; description: string; body: string; ld: unknown; ogType?: string; published?: string }): string {
  const url = `${SITE}${o.path}`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${esc(o.title)}</title>
<meta name="description" content="${esc(o.description)}" />
<link rel="canonical" href="${url}" />
<link rel="icon" href="/icon.svg" type="image/svg+xml" />
<link rel="alternate" type="application/rss+xml" title="coinhintz Magazine" href="${SITE}/magazine/rss.xml" />
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Archivo:wdth,wght@100..125,700..900&family=Inter:wght@400;600;700&display=swap" />
<meta property="og:type" content="${o.ogType ?? 'article'}" />
<meta property="og:site_name" content="coinhintz" />
<meta property="og:url" content="${url}" />
<meta property="og:title" content="${esc(o.title)}" />
<meta property="og:description" content="${esc(o.description)}" />
<meta property="og:image" content="${SITE}/og-image.png" />
${o.published ? `<meta property="article:published_time" content="${o.published}" />` : ''}
<meta name="twitter:card" content="summary_large_image" />
<meta name="twitter:site" content="@coinhintz" />
<meta name="twitter:title" content="${esc(o.title)}" />
<meta name="twitter:description" content="${esc(o.description)}" />
<meta name="twitter:image" content="${SITE}/og-image.png" />
<meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)" />
<meta name="theme-color" content="#0b0d14" media="(prefers-color-scheme: dark)" />
<script>try{var t=localStorage.getItem('theme');if(t==='dark'||t==='light')document.documentElement.setAttribute('data-theme',t)}catch(e){}</script>
<script type="application/ld+json">${ldJson(o.ld)}</script>
<style>${CSS}</style>
</head>
<body>
<div class="wrap">
<header class="mtop">
<a class="mbrand" href="/magazine">coinhintz Magazine</a>
<nav class="mnav" aria-label="Main"><a href="/magazine">Magazine</a><a href="/learn">Learn</a><a href="/">Markets</a><a href="/chart/bitcoin">Charts</a><span class="dash">—</span><span class="ic"><a href="https://x.com/coinhintz" aria-label="coinhintz on X" rel="noopener">${X_ICON}</a><a href="/magazine/rss.xml" aria-label="RSS feed">${RSS_ICON}</a></span><button class="mtheme" type="button" aria-label="Switch light or dark theme" title="Theme">${SUN_ICON}${MOON_ICON}</button></nav>
</header>
<script>(function(){var b=document.querySelector('.mtheme');if(!b)return;b.addEventListener('click',function(){var h=document.documentElement,cur=h.getAttribute('data-theme')||(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'),n=cur==='dark'?'light':'dark';h.setAttribute('data-theme',n);try{localStorage.setItem('theme',n)}catch(e){}});})();</script>
${o.body}
<footer class="mfoot">
<span>© ${new Date().getUTCFullYear()} coinhintz</span>
<a href="/magazine">Magazine</a><a href="/learn">Learn</a><a href="/">Crypto markets</a><a href="/chart/bitcoin">Bitcoin chart</a><a href="/liquidationheatmap">Liquidation heatmap</a><a href="/about">About</a><a href="/terms.html">Terms</a><a href="/privacy.html">Privacy</a>
</footer>
</div>
</body>
</html>
`;
}

const HTML_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  // Fresh within 5 min of a new post; served from cache meanwhile.
  'Cache-Control': 'public, max-age=0, s-maxage=300, stale-while-revalidate=86400',
};
const LIST_FIELDS = 'slug,title,description,published_at,tags,coins,body';

const metaRow = (p: Post, kind: 'Duration' | 'Read' = 'Read') =>
  `<div class="meta"><span><b>Text</b>coinhintz</span><span><b>Date</b><time datetime="${esc(p.published_at)}">${day(p.published_at)}</time></span><span><b>${kind}</b>${minutes(p)} Min</span><span class="pill">${esc(label(p))}</span></div>`;

const ticker = (posts: Post[]) => {
  const run = posts.slice(0, 10).map((p) => `<a href="/magazine/${esc(p.slug)}">${esc(p.title)}</a><span>+++</span>`).join('');
  return `<div class="ticker" aria-label="Latest headlines"><b>News ticker+++</b><div class="ticker-track">${run}${run}</div></div>`;
};

const listItem = (p: Post) => `<li>
<a class="thumb" href="/magazine/${esc(p.slug)}" tabindex="-1" aria-hidden="true">${cover(p.slug, tickerOf(p), 400, 400)}</a>
<div><h3><a href="/magazine/${esc(p.slug)}">${esc(p.title)}</a></h3><p>${esc(p.description)}</p>${metaRow(p)}</div>
</li>`;

// ISO week number, for the sidebar's "issue".
const isoWeek = (d: Date) => {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dayNum = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - dayNum);
  const y0 = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return Math.ceil(((t.getTime() - y0.getTime()) / 86400000 + 1) / 7);
};

function sidebar(posts: Post[]): string {
  const now = new Date();
  const counts = new Map<string, number>();
  posts.forEach((p) => (p.tags ?? []).slice(0, 3).forEach((t) => counts.set(t, (counts.get(t) ?? 0) + 1)));
  const topics = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);
  return `<aside class="side">
<h4>This week</h4>
<div class="issue">${String(isoWeek(now)).padStart(2, '0')}/${now.getUTCFullYear()}</div>
<a class="cover-card" href="/chart/bitcoin">
<span class="t">coinhintz</span><span class="s">Magazine</span>
<span class="art" aria-hidden="true">${cover('issue-' + isoWeek(now), 'BTC', 600, 600)}</span>
<span class="badge">Live<em>BTC</em>chart</span>
</a>
<a class="side-cta" href="/chart/bitcoin">Open the live Bitcoin chart →</a>
${topics.length ? `<h4>Topics</h4><ul class="topics">${topics.map(([t, n]) => `<li>${esc(t)}<span>${n}</span></li>`).join('')}</ul>` : ''}
</aside>`;
}

function notFound(): Response {
  const body = `<p class="crumbs"><a href="/magazine">Magazine</a></p><h1 class="display" style="font-size:clamp(40px,8vw,96px);margin:40px 0 20px">Not found</h1><p>This article may have moved. <a href="/magazine">Browse the latest articles →</a></p>`;
  return new Response(page({ path: '/magazine', title: 'Not found · coinhintz Magazine', description: 'Article not found.', body, ld: {} }), {
    status: 404,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=0, s-maxage=60' },
  });
}

async function hub(): Promise<Response> {
  const posts = await rest<Post[]>(`select=${LIST_FIELDS}&order=published_at.desc&limit=40`);
  const [lead, ...others] = posts;
  const body = `
<h1 class="display mast">Bitcoin Daily</h1>
${posts.length ? ticker(posts) : ''}
${lead ? `<section class="lead">
<h2 class="display"><a href="/magazine/${esc(lead.slug)}">${esc(lead.title)}</a></h2>
<div class="lead-side"><p>${esc(lead.description)}</p>${metaRow(lead, 'Duration')}</div>
</section>
<a class="hero" href="/magazine/${esc(lead.slug)}" aria-label="${esc(lead.title)}">${cover(lead.slug, tickerOf(lead))}</a>` : '<p style="margin:60px 0">The first articles are on their way.</p>'}
<div class="grid">
<ul class="items">${others.map(listItem).join('')}</ul>
${sidebar(posts)}
</div>
`;
  const ld = {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: 'coinhintz Magazine',
    url: `${SITE}/magazine`,
    publisher: ORG,
    mainEntity: { '@type': 'ItemList', itemListElement: posts.map((p, i) => ({ '@type': 'ListItem', position: i + 1, url: `${SITE}/magazine/${p.slug}` })) },
  };
  return new Response(page({ path: '/magazine', title: 'Bitcoin Daily · coinhintz Magazine — Bitcoin & crypto market analysis', description: 'Daily original Bitcoin and crypto market analysis from coinhintz: what happened, why it matters and what to watch next.', body, ld, ogType: 'website' }), { headers: HTML_HEADERS });
}

async function article(slug: string): Promise<Response> {
  if (!/^[a-z0-9-]{1,120}$/.test(slug)) return notFound();
  const [found, latest] = await Promise.all([
    rest<Post[]>(`select=*&slug=eq.${slug}&limit=1`),
    rest<Post[]>(`select=${LIST_FIELDS}&slug=neq.${slug}&order=published_at.desc&limit=4`),
  ]);
  const p = found[0];
  if (!p) return notFound();
  const path = `/magazine/${p.slug}`;
  const facts = (p.facts ?? []).filter((f) => f.k && f.v);
  const coin = tickerOf(p);
  const chart = coin === 'ETH' ? { path: '/chart/ethereum', label: 'Ethereum chart' } : { path: '/chart/bitcoin', label: 'Bitcoin chart' };
  const body = `
<p class="crumbs"><a href="/magazine">Magazine</a> / ${esc(label(p))}</p>
<article>
<header class="art-head">
<h1 class="display">${esc(p.title)}</h1>
<div class="lead-side"><p>${esc(p.description)}</p>${metaRow(p, 'Duration')}</div>
</header>
<div class="hero">${cover(p.slug, coin)}</div>
<div class="body">
${facts.length ? `<div class="facts">${facts.map((f) => `<span><b>${esc(f.k)}</b>${esc(f.v)}</span>`).join('')}</div>` : ''}
${p.body.map((s) => `<h2 id="${anchor(s.h)}">${esc(s.h)}</h2>\n${s.p.map((t) => `<p>${esc(t)}</p>`).join('\n')}`).join('\n')}
<div class="cta"><p>Follow it live</p><a href="${chart.path}">${chart.label} →</a></div>
${p.sources?.length ? `<section class="sources"><h3>Sources</h3><ul>${p.sources.map((s) => `<li><a href="${esc(s.url)}" rel="nofollow noopener" target="_blank">${esc(s.title)}</a> <small>· ${esc(s.source)}</small></li>`).join('')}</ul></section>` : ''}
<p class="note">Original analysis written with AI assistance from public reporting and market data. For information only — not financial advice.</p>
</div>
</article>
${latest.length ? `<section class="more"><h2 class="display">More stories</h2><ul class="items">${latest.map(listItem).join('')}</ul></section>` : ''}`;
  const ld = [
    {
      '@context': 'https://schema.org',
      '@type': 'NewsArticle',
      headline: p.title,
      description: p.description,
      datePublished: p.published_at,
      dateModified: p.published_at,
      mainEntityOfPage: `${SITE}${path}`,
      image: [`${SITE}/og-image.png`],
      wordCount: words(p),
      author: { '@type': 'Organization', name: 'coinhintz Magazine', url: `${SITE}/magazine` },
      publisher: ORG,
      keywords: (p.tags ?? []).join(', '),
    },
    {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'coinhintz', item: `${SITE}/` },
        { '@type': 'ListItem', position: 2, name: 'Magazine', item: `${SITE}/magazine` },
        { '@type': 'ListItem', position: 3, name: p.title, item: `${SITE}${path}` },
      ],
    },
  ];
  return new Response(page({ path, title: `${p.title} · coinhintz Magazine`, description: p.description, body, ld, published: p.published_at }), { headers: HTML_HEADERS });
}

async function sitemap(): Promise<Response> {
  const posts = await rest<Post[]>('select=slug,published_at&order=published_at.desc&limit=5000');
  const urls = [
    `<url><loc>${SITE}/magazine</loc><changefreq>daily</changefreq><priority>0.8</priority></url>`,
    ...posts.map((p) => `<url><loc>${SITE}/magazine/${p.slug}</loc><lastmod>${p.published_at.slice(0, 10)}</lastmod></url>`),
  ];
  return new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`, {
    headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=0, s-maxage=600' },
  });
}

async function rss(): Promise<Response> {
  const posts = await rest<Post[]>('select=slug,title,description,published_at&order=published_at.desc&limit=30');
  const items = posts.map((p) => `<item><title>${esc(p.title)}</title><link>${SITE}/magazine/${p.slug}</link><guid>${SITE}/magazine/${p.slug}</guid><pubDate>${new Date(p.published_at).toUTCString()}</pubDate><description>${esc(p.description)}</description></item>`);
  return new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel><title>coinhintz Magazine</title><link>${SITE}/magazine</link><description>Daily Bitcoin and crypto market analysis.</description>${items.join('')}</channel></rss>\n`, {
    headers: { 'Content-Type': 'application/rss+xml; charset=utf-8', 'Cache-Control': 'public, max-age=0, s-maxage=600' },
  });
}

/** Handles /magazine, /magazine/<slug>, /magazine/rss.xml and /magazine-sitemap.xml; null for anything else. */
export async function handleMagazine(pathname: string): Promise<Response | null> {
  const path = pathname.replace(/\/+$/, '') || '/';
  try {
    if (path === '/magazine-sitemap.xml') return await sitemap();
    if (path === '/magazine') return await hub();
    if (path === '/magazine/rss.xml') return await rss();
    const m = path.match(/^\/magazine\/([^/]+)$/);
    if (m) return await article(decodeURIComponent(m[1]).toLowerCase());
  } catch {
    return new Response('Magazine temporarily unavailable', { status: 503, headers: { 'Retry-After': '60', 'Cache-Control': 'no-store' } });
  }
  return null;
}
