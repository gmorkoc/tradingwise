// After `vite build`: one static HTML file per indexable page, so search
// engines get a real page before any JavaScript runs — its own <title>,
// description, canonical URL, Open Graph tags, an <h1>, a short intro and
// plain links to related pages. Before this every /chart/<coin> URL served
// the identical index.html (generic title, no canonical, no links), which
// Google files under "Discovered – currently not indexed" / duplicate.
//
// Files: dist/chart/<slug>.html and dist/<page>.html, served at the clean
// path by vercel.json "cleanUrls". The app itself is unchanged: React's
// createRoot replaces the #root placeholder content on load.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const SITE = "https://www.coinhintz.io";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(root, p), "utf8");
const dist = join(root, "dist");
const base = readFileSync(join(dist, "index.html"), "utf8");

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const slug = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

// Coins (same parsing as generate-sitemap.mjs).
const coinsSrc = read("src/services/coinglass.ts");
const coinsBlock = coinsSrc.slice(coinsSrc.indexOf("export const COINS"));
const coinsBody = coinsBlock.slice(0, coinsBlock.indexOf("\n]"));
const coins = [...coinsBody.matchAll(/symbol:\s*['"]([^'"]+)['"]\s*,\s*name:\s*['"]([^'"]+)['"]/g)].map((m) => ({ symbol: m[1], name: m[2] }));
if (coins.length < 10) throw new Error(`prerender-seo: only found ${coins.length} coins`);

// Pages (ids in NAV_ITEMS) with their English nav labels.
const appSrc = read("src/App.tsx");
const navBlock = appSrc.slice(appSrc.indexOf("const NAV_ITEMS"));
const navBody = navBlock.slice(0, navBlock.indexOf("\n];"));
const navIds = [...new Set([...navBody.matchAll(/id:\s*"([a-z-]+)"/g)].map((m) => m[1]))].filter((id) => id !== "chart" && id !== "markets")
  // Sign-in-gated pages (send signed-out visitors home) — not indexable.
  .filter((id) => !["candleai", "liqpools", "macro", "btcmodels", "whales", "hfchart","options", "altanalysis", "strategyalerts"].includes(id));
const nav = JSON.parse(read("src/locales/en.json")).nav ?? {};
// Pages whose nav label isn't under en.json "nav".
nav.news = nav.news || "Crypto News";
const PATH_ALIAS ={ candleai: "candleinsights", heatmap: "liquidationheatmap", positions: "long-short-ratio" };
const PAGE_DESC = {
  candleai: "AI candle-by-candle read of any crypto chart: patterns, Wyckoff and Elliott wave context, key levels and what would cancel the setup.",
  news: "Live crypto news and market headlines, with the coins each story moves.",
  heatmap: "Liquidation heatmap for Bitcoin and top coins: where leveraged long and short positions get liquidated.",
  onchain: "On-chain crypto data: exchange flows, holder activity and network health.",
  positions: "Long/short ratio for Bitcoin and top coins: how traders are positioned across exchanges.",
  htf: "Higher-timeframe crypto analysis: weekly and monthly trend, structure and key levels.",
  orderflow: "Smart money and order flow: real taker buying vs selling, order book balance and large trades.",
  signals: "Confluence signals: several indicators agreeing on a crypto setup.",
  fundingbot: "Crypto funding rates across exchanges and funding-rate opportunities.",
  riskcalc: "Position size calculator for crypto trades: risk, stop loss and leverage.",
  marketheatmap: "Crypto market heatmap: the whole market's moves at a glance, sized by market cap.",
  altanalysis: "Altcoin analysis: altcoin season, strength vs Bitcoin and rotation.",
  options: "Bitcoin and Ethereum options data: open interest, max pain and implied volatility.",
  strategyalerts: "Strategy alerts for crypto: get notified when your setup triggers.",
};
// Clear, searchable page titles (what Google shows as the result / sitelink
// name). Falls back to the nav label.
const PAGE_TITLE = {
  news: "Crypto News Today",
  heatmap: "Liquidation Heatmap",
  onchain: "On-Chain Crypto Data",
  positions: "Long/Short Ratio",
  htf: "Higher-Timeframe Crypto Analysis",
  orderflow: "Order Flow & Smart Money",
  signals: "Crypto Trading Signals",
  fundingbot: "Crypto Funding Rates",
  riskcalc: "Crypto Position Size Calculator",
  marketheatmap: "Crypto Market Heatmap",
};
const pages = navIds.map((id) => ({ id, path: `/${PATH_ALIAS[id] ?? id}`, label: nav[id] || id, title: PAGE_TITLE[id] ?? (nav[id] || id) }));

// The site's main sections, most important first — the homepage lists these
// at the top and declares them as its navigation, the pages Google is most
// likely to pick as sitelinks under a "Coinhintz" search.
const MAIN_SECTIONS = [
  { path: "/chart/bitcoin", name: "Bitcoin Price Chart & Live Signals" },
  { path: "/signals", name: "Crypto Trading Signals" },
  { path: "/liquidationheatmap", name: "Liquidation Heatmap" },
  { path: "/news", name: "Crypto News Today" },
  { path: "/blog", name: "Coinhintz Blog" },
  { path: "/learn", name: "Learn Crypto Trading" },
  { path: "/long-short-ratio", name: "Long/Short Ratio" },
  { path: "/fundingbot", name: "Crypto Funding Rates" },
];
const mainNavHtml = `<nav aria-label="Main sections"><ul>${MAIN_SECTIONS.map((s) => `<li><a href="${s.path}">${esc(s.name)}</a></li>`).join("")}</ul></nav>`;
const mainNavLd = `<script type="application/ld+json">${JSON.stringify({
  "@context": "https://schema.org",
  "@type": "ItemList",
  name: "Coinhintz main sections",
  itemListElement: MAIN_SECTIONS.map((s, i) => ({ "@type": "SiteNavigationElement", position: i + 1, name: s.name, url: `${SITE}${s.path}` })),
})}</script>`;

const top = coins.slice(0, 24);
const pageLinks = pages.map((p) => `<li><a href="${p.path}">${esc(p.label)}</a></li>`).join("");
const coinLinks = (skip) => top.filter((c) => c.symbol !== skip).slice(0, 20)
  .map((c) => `<li><a href="/chart/${slug(c.name)}">${esc(c.name)} (${esc(c.symbol)})</a></li>`).join("");

function render({ path, title, desc, h1, intro, home = false }) {
  const url = `${SITE}${path}`;
  let html = base
    .replace(/<title>[^<]*<\/title>/, `<title>${esc(title)}</title>`)
    .replace(/<meta name="description" content="[^"]*"\s*\/?>/, `<meta name="description" content="${esc(desc)}" />`)
    .replace(/<meta property="og:url" content="[^"]*"\s*\/?>/, `<meta property="og:url" content="${url}" />`)
    .replace(/<meta property="og:title" content="[^"]*"\s*\/?>/, `<meta property="og:title" content="${esc(title)}" />`)
    .replace(/<meta property="og:description" content="[^"]*"\s*\/?>/, `<meta property="og:description" content="${esc(desc)}" />`)
    .replace(/<meta name="twitter:title" content="[^"]*"\s*\/?>/, `<meta name="twitter:title" content="${esc(title)}" />`)
    .replace(/<meta name="twitter:description" content="[^"]*"\s*\/?>/, `<meta name="twitter:description" content="${esc(desc)}" />`)
    .replace(/<link rel="canonical"[^>]*>/, "");
  html = html.replace("</head>", `  <link rel="canonical" href="${url}" />\n${home ? `  ${mainNavLd}\n` : ""}  </head>`);
  // Not shown to people: it only lives the moment before the app mounts
  // (React replaces it), so it's kept invisible to avoid a flash of a
  // plain link list; crawlers read it from the HTML either way.
  const body = `<main class="seo-pre" style="position:absolute;width:1px;height:1px;overflow:hidden;opacity:0;pointer-events:none">`
    + `<h1>${esc(h1)}</h1><p>${esc(intro)}</p>`
    + mainNavHtml
    + `<h2>Crypto charts</h2><ul>${coinLinks(null)}</ul>`
    + `<h2>Tools</h2><ul><li><a href="/">Crypto markets</a></li>${pageLinks}<li><a href="/blog">Blog</a></li><li><a href="/learn">Learn</a></li><li><a href="/about">About Coinhintz</a></li></ul>`
    + `</main>`;
  if (!html.includes('<div id="root"></div>')) throw new Error("prerender-seo: #root placeholder not found in dist/index.html");
  return html.replace('<div id="root"></div>', `<div id="root">${body}</div>`);
}

let n = 0;
mkdirSync(join(dist, "chart"), { recursive: true });
const seen = new Set();
for (const c of coins) {
  const s = slug(c.name);
  if (seen.has(s)) continue;
  seen.add(s);
  writeFileSync(join(dist, "chart", `${s}.html`), render({
    path: `/chart/${s}`,
    title: `${c.name} (${c.symbol}) Price Chart, Live Signals & Analysis | Coinhintz`,
    desc: `Live ${c.name} (${c.symbol}) price chart with ProVision signals, technical analysis, order book and market consensus on Coinhintz.`,
    h1: `${c.name} (${c.symbol}) price chart and live signals`,
    intro: `Follow ${c.name} (${c.symbol}) live: candlestick chart, buy and sell signals, liquidation levels, open interest, funding rate, order flow and AI analysis of the latest candles.`,
  }));
  n++;
}
for (const p of pages) {
  writeFileSync(join(dist, `${p.path.slice(1)}.html`), render({
    path: p.path,
    title: `${p.title} | Coinhintz`,
    desc: PAGE_DESC[p.id] ?? `${p.label} for Bitcoin and the top cryptocurrencies on Coinhintz.`,
    h1: p.label,
    intro: PAGE_DESC[p.id] ?? `${p.label} for Bitcoin and the top cryptocurrencies.`,
  }));
  n++;
}
// Home page: canonical + crawlable links in the real index.html too.
writeFileSync(join(dist, "index.html"), render({
  path: "/",
  title: "Coinhintz | Crypto Trading Intelligence",
  desc: "Real-time crypto charts, AI signals, liquidation heatmaps and more. Trade smarter with Coinhintz.",
  h1: "Coinhintz: live crypto charts, AI signals and market data",
  intro: "Live prices, signals and AI analysis for Bitcoin, Ethereum and 250+ cryptocurrencies: liquidation heatmaps, long/short ratios, funding rates, order flow and market news.",
  home: true,
}));
console.log(`prerender-seo: ${n + 1} pages`);
