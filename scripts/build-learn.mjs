// After `vite build`: writes the Learn guides as plain static pages,
//   dist/learn.html          → /learn          (the hub)
//   dist/learn/<slug>.html   → /learn/<slug>   (one per article)
// served at clean paths by vercel.json "cleanUrls" (a real file wins over
// the SPA rewrite). No JavaScript: full text in the HTML, so pages load
// instantly and search engines read everything. Each article carries its
// own title, description, canonical, Open Graph tags and Article +
// FAQPage + BreadcrumbList structured data, and links to the live tool.
//
// Content: content/learn/articles.mjs. Optional arg: output folder
// (default dist) — e.g. `node scripts/build-learn.mjs /tmp/preview`.
import { writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join, resolve } from "node:path";

const SITE = "https://www.coinhintz.io";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = resolve(process.argv[2] ?? join(root, "dist"));
const { ARTICLES, UPDATED } = await import(pathToFileURL(join(root, "content/learn/articles.mjs")).href);

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
// Plain text → HTML: escape, then **bold**.
const fmt = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
const words = (a) => [a.intro, ...a.sections.flatMap((s) => [...(s.p ?? []), ...(s.ul ?? []), ...(s.p2 ?? [])]), ...a.faq.flatMap((f) => [f.q, f.a])]
  .join(" ").split(/\s+/).length;
const json = (o) => JSON.stringify(o).replace(/</g, "\\u003c");

const LOGO = `<svg width="28" height="28" viewBox="0 0 36 36" aria-hidden="true"><circle cx="18" cy="18" r="16" fill="#4f46e5"/><path d="M 23.3 12.7 A 7.5 7.5 0 0 0 10.5 18" stroke="#4ade80" stroke-width="4" stroke-linecap="round" fill="none"/><path d="M 10.5 18 A 7.5 7.5 0 0 0 23.3 23.3" stroke="#fff" stroke-width="4" stroke-linecap="round" fill="none"/><circle cx="18" cy="18" r="16" stroke="#818cf8" stroke-width="2" fill="none"/></svg>`;

const CSS = `
:root{--bg:#ffffff;--fg:#14162b;--muted:#5b6080;--line:#e6e8f0;--card:#f6f7fb;--accent:#4f46e5;--accent-fg:#fff}
@media (prefers-color-scheme:dark){:root{--bg:#0b0d14;--fg:#eceef8;--muted:#a0a5c0;--line:#22263a;--card:#131624;--accent:#6366f1}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.7 Inter,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-font-smoothing:antialiased}
a{color:var(--accent)}
.top{border-bottom:1px solid var(--line)}
.top-in,.wrap,.foot-in{max-width:760px;margin:0 auto;padding:0 20px}
.top-in{display:flex;align-items:center;justify-content:space-between;height:60px}
.brand{display:flex;align-items:center;gap:9px;font-weight:800;font-size:19px;color:var(--fg);text-decoration:none}
.brand b{color:#22c55e}
.top nav{display:flex;gap:18px;font-size:14px;font-weight:600}
.top nav a{color:var(--muted);text-decoration:none}.top nav a:hover{color:var(--fg)}
.crumbs{margin:28px 0 0;font-size:13px;color:var(--muted)}.crumbs a{color:var(--muted)}
h1{margin:10px 0 10px;font-size:clamp(28px,5vw,40px);line-height:1.2;letter-spacing:-.02em}
.meta{font-size:13px;color:var(--muted);margin:0 0 24px}
.intro{font-size:18px;color:var(--fg)}
h2{margin:40px 0 10px;font-size:23px;line-height:1.3;letter-spacing:-.01em}
ul{padding-left:22px}li{margin:6px 0}
.toc{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px 20px;margin:24px 0;font-size:15px}
.toc strong{display:block;margin-bottom:4px}.toc ol{margin:0;padding-left:20px}
.cta{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;margin:36px 0;padding:20px 22px;border-radius:16px;background:var(--card);border:1px solid var(--line)}
.cta p{margin:0;font-weight:600}
.btn{display:inline-block;padding:11px 18px;border-radius:999px;background:var(--accent);color:var(--accent-fg);font-weight:700;font-size:15px;text-decoration:none}
.faq details{border-bottom:1px solid var(--line);padding:12px 0}
.faq summary{cursor:pointer;font-weight:700}
.faq p{margin:8px 0 0;color:var(--muted)}
.related{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:12px;padding:0;list-style:none}
.related a,.card{display:block;height:100%;padding:16px 18px;border-radius:14px;border:1px solid var(--line);background:var(--card);color:var(--fg);text-decoration:none}
.related a:hover,.card:hover{border-color:var(--accent)}
.card h2{margin:0 0 6px;font-size:18px}.card p{margin:0;font-size:14.5px;color:var(--muted);line-height:1.55}
.cards{display:grid;gap:14px;padding:0;list-style:none;margin:28px 0}
.note{font-size:13px;color:var(--muted);margin-top:36px}
.foot{border-top:1px solid var(--line);margin-top:56px;padding:26px 0 40px;font-size:13.5px;color:var(--muted)}
.foot-in{display:flex;flex-wrap:wrap;gap:10px 22px}.foot a{color:var(--muted)}
`;

function page({ path, title, description, body, ld, ogType = "article" }) {
  const url = `${SITE}${path}`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}" />
<link rel="canonical" href="${url}" />
<link rel="icon" href="/icon.svg" type="image/svg+xml" />
<meta property="og:type" content="${ogType}" />
<meta property="og:site_name" content="coinhintz" />
<meta property="og:url" content="${url}" />
<meta property="og:title" content="${esc(title)}" />
<meta property="og:description" content="${esc(description)}" />
<meta property="og:image" content="${SITE}/og-image.png" />
<meta name="twitter:card" content="summary_large_image" />
<meta name="twitter:site" content="@coinhintz" />
<meta name="twitter:title" content="${esc(title)}" />
<meta name="twitter:description" content="${esc(description)}" />
<meta name="twitter:image" content="${SITE}/og-image.png" />
<meta name="theme-color" content="#0b0d14" media="(prefers-color-scheme: dark)" />
<script type="application/ld+json">${json(ld)}</script>
<style>${CSS}</style>
</head>
<body>
<header class="top"><div class="top-in">
<a class="brand" href="/">${LOGO}<span>coinhint<b>z</b></span></a>
<nav aria-label="Main"><a href="/blog">Blog</a><a href="/learn">Learn</a><a href="/">Markets</a><a href="/chart/bitcoin">Charts</a></nav>
</div></header>
<main class="wrap">
${body}
</main>
<footer class="foot"><div class="foot-in">
<span>© ${UPDATED.slice(0, 4)} coinhintz</span>
<a href="/blog">Blog</a><a href="/learn">Learn</a><a href="/">Crypto markets</a><a href="/liquidationheatmap">Liquidation heatmap</a><a href="/long-short-ratio">Long/short ratio</a><a href="/about">About</a><a href="/support">Support</a><a href="/terms">Terms</a><a href="/privacy">Privacy</a>
</div></footer>
</body>
</html>
`;
}

const ORG = { "@type": "Organization", name: "coinhintz", url: `${SITE}/`, logo: `${SITE}/icon-512.png` };
const DISCLAIMER = `<p class="note">This guide is for education only and is not financial advice. Crypto trading, especially with leverage, carries a high risk of loss.</p>`;

mkdirSync(join(out, "learn"), { recursive: true });

for (const a of ARTICLES) {
  const path = `/learn/${a.slug}`;
  const ids = a.sections.map((s) => s.h2.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""));
  const minutes = Math.max(2, Math.round(words(a) / 220));
  const sections = a.sections.map((s, i) => [
    `<h2 id="${ids[i]}">${esc(s.h2)}</h2>`,
    ...(s.p ?? []).map((t) => `<p>${fmt(t)}</p>`),
    s.ul ? `<ul>${s.ul.map((t) => `<li>${fmt(t)}</li>`).join("")}</ul>` : "",
    ...(s.p2 ?? []).map((t) => `<p>${fmt(t)}</p>`),
  ].join("\n")).join("\n");
  const others = ARTICLES.filter((o) => o.slug !== a.slug).slice(0, 4);
  const body = `
<p class="crumbs"><a href="/">coinhintz</a> › <a href="/learn">Learn</a></p>
<article>
<h1>${esc(a.title)}</h1>
<p class="meta">Updated ${UPDATED} · ${minutes} min read</p>
<p class="intro">${fmt(a.intro)}</p>
<nav class="toc" aria-label="Contents"><strong>In this guide</strong><ol>${a.sections.map((s, i) => `<li><a href="#${ids[i]}">${esc(s.h2)}</a></li>`).join("")}<li><a href="#faq">FAQ</a></li></ol></nav>
${sections}
<div class="cta"><p>See it on live market data.</p><a class="btn" href="${a.tool.path}">${esc(a.tool.label)} →</a></div>
<section class="faq" id="faq"><h2>Frequently asked questions</h2>
${a.faq.map((f) => `<details><summary>${esc(f.q)}</summary><p>${fmt(f.a)}</p></details>`).join("\n")}
</section>
${DISCLAIMER}
</article>
<h2>More guides</h2>
<ul class="related">${others.map((o) => `<li><a href="/learn/${o.slug}">${esc(o.title)}</a></li>`).join("")}</ul>`;
  const ld = {
    "@context": "https://schema.org",
    "@graph": [
      { "@type": "Article", headline: a.title, description: a.description, url: `${SITE}${path}`, mainEntityOfPage: `${SITE}${path}`,
        datePublished: UPDATED, dateModified: UPDATED, image: `${SITE}/og-image.png`, author: ORG, publisher: ORG, inLanguage: "en" },
      { "@type": "FAQPage", mainEntity: a.faq.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a.replace(/\*\*/g, "") } })) },
      { "@type": "BreadcrumbList", itemListElement: [
        { "@type": "ListItem", position: 1, name: "coinhintz", item: `${SITE}/` },
        { "@type": "ListItem", position: 2, name: "Learn", item: `${SITE}/learn` },
        { "@type": "ListItem", position: 3, name: a.title, item: `${SITE}${path}` },
      ] },
    ],
  };
  writeFileSync(join(out, "learn", `${a.slug}.html`), page({ path, title: `${a.metaTitle} | coinhintz`, description: a.description, body, ld }));
}

// Hub
const hubBody = `
<p class="crumbs"><a href="/">coinhintz</a> › Learn</p>
<h1>Learn crypto trading</h1>
<p class="intro">Plain-English guides to the data and tools crypto traders use every day: liquidations, funding, open interest, positioning, charts and risk. Each guide links to the live data on coinhintz.</p>
<ul class="cards">${ARTICLES.map((a) => `<li><a class="card" href="/learn/${a.slug}"><h2>${esc(a.title)}</h2><p>${esc(a.description)}</p></a></li>`).join("")}</ul>
${DISCLAIMER}`;
writeFileSync(join(out, "learn.html"), page({
  path: "/learn",
  title: "Learn Crypto Trading: Free Guides | coinhintz",
  description: "Free crypto trading guides: liquidation heatmaps, long/short ratio, funding rates, open interest, candlestick charts, RSI and position sizing.",
  body: hubBody,
  ogType: "website",
  ld: { "@context": "https://schema.org", "@type": "CollectionPage", name: "Learn crypto trading", url: `${SITE}/learn`,
    hasPart: ARTICLES.map((a) => ({ "@type": "Article", headline: a.title, url: `${SITE}/learn/${a.slug}` })) },
}));

console.log(`build-learn: ${ARTICLES.length} guides + hub → ${out}`);
