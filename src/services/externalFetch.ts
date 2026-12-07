import { Capacitor, CapacitorHttp } from "@capacitor/core";

/* Market data that needs a proxy on the web (FRED, Yahoo Finance, Deribit
 * send no CORS headers). Web: our own proxy path (/fred-api, /yf-api,
 * /deribit-api — vite.config.ts / middleware.ts). Native app: straight to
 * the source with Capacitor's native HTTP, which isn't subject to CORS —
 * so the iOS/Android app never depends on a proxy being deployed (the
 * WKWebView blocked the live site's CORS-less /fred-api answers and the
 * /yf-api route didn't exist there, so Macro & Liquidity never loaded). */
const UPSTREAM: [string, string][] = [
  ["/fred-api/", "https://fred.stlouisfed.org/"],
  ["/yf-api/", "https://query1.finance.yahoo.com/"],
  ["/deribit-api/", "https://www.deribit.com/"],
];

export async function fetchProxiedText(path: string, timeoutMs = 30_000): Promise<string> {
  if (Capacitor.isNativePlatform()) {
    const up = UPSTREAM.find(([p]) => path.startsWith(p));
    const url = up ? up[1] + path.slice(up[0].length) : `https://www.coinhintz.io${path}`;
    const r = await CapacitorHttp.get({
      url,
      headers: { "User-Agent": "Mozilla/5.0 (compatible; coinhintz)", Accept: "application/json, text/csv, */*" },
      responseType: "text",
      connectTimeout: timeoutMs,
      readTimeout: timeoutMs,
    });
    if (r.status < 200 || r.status >= 300) throw new Error(`HTTP ${r.status}`);
    return typeof r.data === "string" ? r.data : JSON.stringify(r.data);
  }
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(path, { signal: ctl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchProxiedJson<T>(path: string, timeoutMs?: number): Promise<T> {
  return JSON.parse(await fetchProxiedText(path, timeoutMs)) as T;
}
