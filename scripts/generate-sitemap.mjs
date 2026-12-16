// Builds public/sitemap.xml (and robots.txt) from the app's own lists, so
// it never goes stale: one /chart/<coin-name> page per coin in COINS
// (src/services/coinglass.ts) plus every page in NAV_ITEMS (src/App.tsx).
// Runs before every `npm run build`. Slugs match App.tsx's coinSlug().
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const SITE = "https://www.coinhintz.io";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(root, p), "utf8");

// Coins: the `export const COINS = [ ... ];` block.
const coinsSrc = read("src/services/coinglass.ts");
const coinsBlock = coinsSrc.slice(coinsSrc.indexOf("export const COINS"));
const coinsBody = coinsBlock.slice(0, coinsBlock.indexOf("\n]"));
const coins = [...coinsBody.matchAll(/symbol:\s*['"]([^'"]+)['"]\s*,\s*name:\s*['"]([^'"]+)['"]/g)].map((m) => ({ symbol: m[1], name: m[2] }));
if (coins.length < 10) throw new Error(`sitemap: only found ${coins.length} coins — COINS format changed?`);
const slug = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

// Pages: ids inside `const NAV_ITEMS ... = [ ... ];` (Markets is "/", the
// chart page is per coin, so both are handled separately).
const appSrc = read("src/App.tsx");
const navBlock = appSrc.slice(appSrc.indexOf("const NAV_ITEMS"));
const navBody = navBlock.slice(0, navBlock.indexOf("\n];"));
const pages = [...new Set([...navBody.matchAll(/id:\s*"([a-z-]+)"/g)].map((m) => m[1]))]
  .filter((id) => id !== "chart" && id !== "markets")
  // Signed-out visitors (and Google) get sent to the home page from these,
  // so listing them only produces "redirect"/"duplicate" reports.
  .filter((id) => !["candleai", "liqpools", "macro", "btcmodels", "whales", "hfchart","options", "altanalysis", "strategyalerts"].includes(id));

const seen = new Set();
const urls = [];
const add = (path, priority, freq) => {
  if (seen.has(path)) return;
  seen.add(path);
  // <loc> only: a lastmod of "today" on every URL at every build told
  // Google all 274 pages changed daily (it then distrusts lastmod), and
  // Google ignores changefreq/priority. priority/freq args kept for order.
  void priority; void freq;
  urls.push(`  <url><loc>${SITE}${path}</loc></url>`);
};
add("/", "1.0", "hourly");
coins.forEach((c, i) => add(`/chart/${slug(c.name)}`, i < 20 ? "0.9" : "0.7", "hourly"));
// Pages whose address differs from their id (App.tsx pathFor).
const PATH_ALIAS = { candleai: "candleinsights", heatmap: "liquidationheatmap", positions: "long-short-ratio" };
pages.forEach((p) => add(`/${PATH_ALIAS[p] ?? p}`, "0.6", "daily"));
// Static pages (public/*.html served at a clean path — see vercel.json).
add("/about", "0.7", "monthly");
add("/advance-chart", "0.6", "daily");
add("/support", "0.4", "monthly");
// Legal pages (public/terms*.html, privacy*.html; Vercel cleanUrls drops
// ".html", so these are their canonical addresses).
["", ".es", ".it", ".tr"].forEach((l) => { add(`/terms${l}`, "0.3", "yearly"); add(`/privacy${l}`, "0.3", "yearly"); });
// Learn guides (written to dist/ by scripts/build-learn.mjs).
const { ARTICLES } = await import(new URL("../content/learn/articles.mjs", import.meta.url).href);
add("/learn", "0.8", "weekly");
ARTICLES.forEach((a) => add(`/learn/${a.slug}`, "0.8", "monthly"));
// The Blog hub; its articles change daily, so they get their own live
// sitemap (served by middleware.ts from Supabase, lib/magazine.ts).
add("/blog", "0.8", "daily");

writeFileSync(
  join(root, "public/sitemap.xml"),
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join("\n")}\n</urlset>\n`,
);
writeFileSync(join(root, "public/robots.txt"), `User-agent: *\nAllow: /\n\nSitemap: ${SITE}/sitemap.xml\nSitemap: ${SITE}/blog-sitemap.xml\n`);
console.log(`sitemap: ${urls.length} URLs (${coins.length} coins, ${pages.length} pages)`);
