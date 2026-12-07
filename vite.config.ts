import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { nodePolyfills } from 'vite-plugin-node-polyfills'
import type { Plugin } from 'vite'
import { getFinanceNews, type FinanceSection } from './lib/financeNews'

// Dev: the same /finance-news route the live site's middleware.ts serves.
const financeNewsDev = (): Plugin => ({
  name: 'finance-news-dev',
  configureServer(server) {
    server.middlewares.use('/finance-news', async (req, res) => {
      const q = new URL(req.url || '', 'http://x').searchParams;
      const section = (q.get('section') || 'top') as FinanceSection;
      try {
        const items = await getFinanceNews(section);
        res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ items }));
      } catch { res.statusCode = 502; res.end('{"items":[]}'); }
    });
  },
});

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  return {
    plugins: [react(), nodePolyfills(), financeNewsDev()],
    resolve: {
      alias: {
        '@api/coinglass-api': new URL('.api/apis/coinglass-api/index.ts', import.meta.url).pathname,
      },
    },
    optimizeDeps: {
      esbuildOptions: {
        plugins: [
          {
            name: 'datauri-mock',
            setup(build) {
              const stub = new URL('src/stubs/datauri-parser.ts', import.meta.url).pathname;
              build.onResolve({ filter: /^datauri(\/|$)/ }, () => ({ path: stub }));
            },
          },
        ],
      },
    },
    server: {
      proxy: {
        // Spot ETF flows (CoinMarketCap data API) — same route as middleware.ts.
        '/etf-api': {
          target: 'https://api.coinmarketcap.com',
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/etf-api/, '/data-api/v3/etf'),
          headers: { 'accept': 'application/json', 'user-agent': 'Mozilla/5.0 (compatible; coinhintz)' },
        },
        '/cg-api': {
          target: 'https://open-api-v4.coinglass.com',
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/cg-api/, '/api'),
          headers: {
            'accept': 'application/json',
            'CG-API-KEY': env.VITE_COINGLASS_API_KEY,
          },
        },
        '/cg-sdk': {
          target: 'https://open-api-v4.coinglass.com',
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/cg-sdk/, ''),
          headers: {
            'accept': 'application/json',
            'CG-API-KEY': env.VITE_COINGLASS_API_KEY,
          },
        },
        '/coinalyze-api': {
          target: 'https://api.coinalyze.net',
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/coinalyze-api/, ''),
          headers: {
            'accept': 'application/json',
            'api_key': env.VITE_COINALYZE_API_KEY,
          },
        },
        '/okx-api': {
          target: 'https://www.okx.com',
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/okx-api/, ''),
          headers: { 'accept': 'application/json' },
        },
        '/bybit-api': {
          target: 'https://api.bybit.com',
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/bybit-api/, ''),
          headers: { 'accept': 'application/json' },
        },
        // Economic calendar (Pro Vision event warnings) — mirrors middleware.ts.
        '/ff-cal': {
          target: 'https://nfs.faireconomy.media',
          changeOrigin: true,
          rewrite: () => '/ff_calendar_thisweek.json',
          headers: { 'accept': 'application/json' },
        },
        '/bnf-api': {
          target: 'https://fapi.binance.com',
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/bnf-api/, ''),
          headers: { 'accept': 'application/json' },
        },
        '/bn-api': {
          target: 'https://data-api.binance.vision',
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/bn-api/, ''),
          headers: { 'accept': 'application/json' },
        },
        '/coinbase-api': {
          target: 'https://api.international.coinbase.com',
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/coinbase-api/, ''),
          headers: { 'accept': 'application/json' },
        },
        // Same as middleware.ts: the key is added here, never in the app.
        '/gecko-api': {
          target: env.COINGECKO_PLAN === 'pro' ? 'https://pro-api.coingecko.com' : 'https://api.coingecko.com',
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/gecko-api/, ''),
          headers: {
            'accept': 'application/json',
            ...((env.COINGECKO_API_KEY || env.VITE_COINGECKO_API_KEY)
              ? { [env.COINGECKO_PLAN === 'pro' ? 'x-cg-pro-api-key' : 'x-cg-demo-api-key']: env.COINGECKO_API_KEY || env.VITE_COINGECKO_API_KEY }
              : {}),
          },
        },
        '/fred-api': {
          target: 'https://fred.stlouisfed.org',
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/fred-api/, ''),
        },
        // Yahoo Finance charts (forex, gold, stocks, ETFs, CME futures) — mirrors middleware.ts.
        '/yf-api': {
          target: 'https://query1.finance.yahoo.com',
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/yf-api/, ''),
          headers: { 'accept': 'application/json', 'user-agent': 'Mozilla/5.0 (compatible; coinhintz)' },
        },
        // Deribit public market data (no CORS upstream) — mirrors middleware.ts.
        '/deribit-api': {
          target: 'https://www.deribit.com',
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/deribit-api/, ''),
          headers: { 'accept': 'application/json' },
        },
        '/td-api': {
          target: 'https://api.twelvedata.com',
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/td-api/, ''),
          headers: { 'accept': 'application/json' },
        },
        '/av-api': {
          target: 'https://www.alphavantage.co',
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/av-api/, ''),
          headers: { 'accept': 'application/json' },
        },
        '/api/openai': {
          target: 'https://api.openai.com',
          changeOrigin: true,
          rewrite: () => '/v1/chat/completions',
          // Dev-only proxy (runs in Vite's server, never the browser). Prefer the
          // un-prefixed name: anything starting VITE_ ships to the browser the
          // moment client code reads it.
          headers: { 'Authorization': `Bearer ${env.OPENAI_API_KEY || env.VITE_OPENAI_API_KEY}` },
        },
      },
    },
  }
})
