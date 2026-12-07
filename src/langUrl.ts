// Language links: coinhintz.io/tr/markets, /es/chart/bitcoin, /it, /en/news…
// The first path segment, when it's one of our languages, sets the app
// language (saved, like picking it in the menu) and is then stripped from
// the address, so the app opens the normal URL (/markets) in that language.
// Imported FIRST in main.tsx: it must run before i18n.ts reads the saved
// language and before the router reads the path.
const LANGS = ["en", "es", "it", "tr"] as const;

if (typeof window !== "undefined") {
  const m = window.location.pathname.match(/^\/(en|es|it|tr)(?=\/|$)/i);
  if (m) {
    const lang = m[1].toLowerCase() as (typeof LANGS)[number];
    try { localStorage.setItem("lang", lang); } catch { /* storage off: still strip */ }
    document.documentElement.lang = lang;
    const rest = window.location.pathname.slice(m[0].length) || "/";
    window.history.replaceState(window.history.state, "", rest + window.location.search + window.location.hash);
  }
}

export {};
