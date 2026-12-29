import axios, { type AxiosInstance } from 'axios';
import { Capacitor } from '@capacitor/core';
import { getMarkets, getGlobal } from './marketData';

// The native iOS/Android app loads its bundled web content from a local
// capacitor://localhost origin, not https://www.coinhintz.io — a relative
// fetch to /bn-api resolves to nothing on-device, since there's no server
// there to proxy it. Only the real web deployment has that proxy available,
// so native falls back to Binance's own CORS-open endpoint directly. This
// re-exposes native devices to Binance's per-IP rate limit (the whole
// reason /bn-api exists), but the ban circuit breaker below still protects
// against retry storms regardless of which URL is used.
const BN_BASE = Capacitor.isNativePlatform() ? 'https://data-api.binance.vision' : '/bn-api';
// The iOS app loads from capacitor://localhost, so relative proxy paths
// (/coinalyze-api, /cg-api) point nowhere there — it calls the live site's
// proxy instead (middleware.ts allows the app's origin). OKX allows the app
// directly.
const SITE = Capacitor.isNativePlatform() ? 'https://www.coinhintz.io' : '';
export const COINALYZE_BASE = `${SITE}/coinalyze-api`;
const OKX_BASE = Capacitor.isNativePlatform() ? 'https://www.okx.com' : '/okx-api';

function addRetry(instance: AxiosInstance, retries = 2) {
  instance.interceptors.response.use(undefined, async (err) => {
    // Binance's 418 ("I'm a teapot") means this IP is already banned — it
    // includes a "banned until <ms timestamp>" message. Retrying here does
    // NOT help (there's nothing transient to retry past) and empirically
    // pushes the ban further out, since Binance counts the retry itself as
    // more abuse. So: never retry a 418, just surface it immediately.
    if (axios.isAxiosError(err) && err.response?.status === 418) {
      return Promise.reject(err);
    }
    const cfg = err.config;
    if (!cfg) return Promise.reject(err);
    cfg._retry = (cfg._retry ?? 0) + 1;
    if (cfg._retry > retries) return Promise.reject(err);
    await new Promise(r => setTimeout(r, cfg._retry * 1500));
    return instance(cfg);
  });
}

// Circuit breaker for Binance bans — once a 418 tells us the exact ms
// timestamp we're banned until, every further Binance call short-circuits
// locally (no network request at all) until that time passes, instead of
// each one independently discovering + potentially extending the same ban.
let bnBannedUntil = 0;

// Lets a call site skip straight to a non-Binance fallback instead of
// paying for a guaranteed-to-throw attempt first (OrderBook.tsx's
// Coinbase fallback, in particular — without this it re-triggered the
// circuit breaker's synchronous throw every single poll for the whole
// ban duration, needlessly doubling load onto the fallback exchange).
export function isBinanceBanned(): boolean {
  return Date.now() < bnBannedUntil;
}

function parseBanTimestamp(msg: unknown): number {
  const match = typeof msg === 'string' ? msg.match(/banned until (\d+)/) : null;
  return match ? parseInt(match[1], 10) : 0;
}

function addBanCircuitBreaker(instance: AxiosInstance) {
  instance.interceptors.request.use((config) => {
    const now = Date.now();
    if (now < bnBannedUntil) {
      const secs = Math.ceil((bnBannedUntil - now) / 1000);
      return Promise.reject(new Error(`Binance IP ban active for ${secs}s more — skipping request`));
    }
    return config;
  });
  instance.interceptors.response.use(undefined, (err) => {
    if (axios.isAxiosError(err) && err.response?.status === 418) {
      const until = parseBanTimestamp(err.response.data?.msg);
      if (until > bnBannedUntil) bnBannedUntil = until;
    }
    return Promise.reject(err);
  });
}

const api = axios.create({
  baseURL: `${SITE}/cg-api`,
  timeout: 15000,
  headers: { accept: 'application/json' },
});
addRetry(api);
// Our CoinGlass plan answers every endpoint this app uses with
// {"code":"401","msg":"Upgrade plan"}, so each call was a wasted request on
// every page. Every caller already falls back to other sources when this
// fails, so short-circuit it with no network request. Flip to true after
// upgrading the plan.
const COINGLASS_ENABLED = false;
if (!COINGLASS_ENABLED) {
  api.interceptors.request.use(() => Promise.reject(new Error('CoinGlass disabled (plan)')));
}



// Binance public market data CDN, proxied through middleware.ts (/bn-api).
// Calling data-api.binance.vision directly put every visitor's own IP
// against Binance's per-IP rate limit — one busy IP (or shared NAT) would
// get a hard 418 ban that broke charts/prices for every symbol at once. The
// proxy also lets Vercel's CDN cache identical requests for a few seconds,
// collapsing concurrent viewers of the same chart into one upstream call.
const bnApi = axios.create({
  baseURL: BN_BASE,
  timeout: 20000,
  headers: { accept: 'application/json' },
});
addRetry(bnApi);
addBanCircuitBreaker(bnApi);

// Shared circuit-breaker-aware fetch for the many call sites across the app
// that hit /bn-api directly with a raw fetch() instead of going through the
// bnApi axios instance above — without this, those calls would keep
// hammering Binance (and extending any active ban) even while bnApi calls
// correctly back off.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function fetchBn(path: string, init?: RequestInit): Promise<any> {
  const now = Date.now();
  if (now < bnBannedUntil) {
    throw new Error(`Binance IP ban active for ${Math.ceil((bnBannedUntil - now) / 1000)}s more`);
  }
  const res = await fetch(`${BN_BASE}${path}`, init);
  if (res.status === 418) {
    const body = await res.json().catch(() => null);
    const until = parseBanTimestamp(body?.msg);
    if (until > bnBannedUntil) bnBannedUntil = until;
    throw new Error('Binance IP banned');
  }
  if (!res.ok) throw new Error(`Binance request failed: ${res.status}`);
  return res.json();
}


interface CMEGapZone { low: number; high: number; }

interface CMEGap {
  above: CMEGapZone | null;
  below: CMEGapZone | null;
}

export interface ExchangeActivity {
  exchange: string;
  fundingRate: number;   // raw, e.g. 0.0001 (0 when unavailable — check `available`)
  fundingPct: string;    // formatted, e.g. "+0.0100%" ("—" when unavailable)
  priceChange: number;   // 4h price change %
  signal: 'buying' | 'selling' | 'neutral';
  /** false = every source for this exchange failed; the numbers are NOT real. */
  available: boolean;
}

interface BTCData {
  price: number;
  liquidationAbove: number;
  liquidationBelow: number;
  openInterest: number;
  fundingRate: number;
  longShortRatio: number;
  rsi: number;
  macd: number;
  macdSignal: number;
  cmeGap: CMEGap | null;
  timestamp: number;
  /** false when no source answered (fundingRate / longShortRatio are then
   *  neutral placeholders — show "—"). Missing = treat as available. */
  fundingAvailable?: boolean;
  longShortAvailable?: boolean;
}

interface PriceDataPoint {
  timestamp: number;
  price: number;
  time: string;
}

interface CandleDataPoint {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
  /** Binance only: base volume bought by takers (market buys) this candle. */
  takerBuyVolume?: number;
}

// Market-cap-ordered (not hand-grouped by category like the old ~70-coin
// list this replaced) — generated from the top-market-cap rankings
// cross-referenced against Binance's live USDT trading pairs (exchangeInfo,
// status: TRADING), so every entry here is both a real top-market-cap coin
// AND something the app's own price/candle fetches (which all go through
// Binance's `${symbol}USDT`) can actually pull live data for. Stablecoins,
// wrapped/staked derivatives (WBTC, stETH, etc.), gold-pegged tokens, and
// tokenized-stock wrapper products (bStocks) were deliberately excluded —
// none of those are "altcoins" in the sense a trader means. 257 coins as
// of generation; re-run the same market-cap-top-N ∩ Binance-USDT-pairs
// process by hand to refresh rather than adding one-off entries ad hoc, or
// this list and KNOWN_TICKERS in trading-agent-reply/index.ts will drift.
export const COINS = [
  { symbol: 'BTC', name: 'Bitcoin' },
  { symbol: 'ETH', name: 'Ethereum' },
  { symbol: 'BNB', name: 'BNB' },
  { symbol: 'XRP', name: 'XRP' },
  { symbol: 'SOL', name: 'Solana' },
  { symbol: 'TRX', name: 'TRON' },
  { symbol: 'ZEC', name: 'Zcash' },
  { symbol: 'HYPE', name: 'Hyperliquid' },
  { symbol: 'DOGE', name: 'Dogecoin' },
  { symbol: 'LINK', name: 'Chainlink' },
  { symbol: 'ADA', name: 'Cardano' },
  { symbol: 'XLM', name: 'Stellar' },
  { symbol: 'NEAR', name: 'NEAR Protocol' },
  { symbol: 'BCH', name: 'Bitcoin Cash' },
  { symbol: 'LTC', name: 'Litecoin' },
  { symbol: 'UNI', name: 'Uniswap' },
  { symbol: 'AVAX', name: 'Avalanche' },
  { symbol: 'SUI', name: 'Sui' },
  { symbol: 'GRAM', name: 'Gram (prev. Toncoin)' },
  { symbol: 'HBAR', name: 'Hedera' },
  { symbol: 'QNT', name: 'Quant' },
  { symbol: 'SHIB', name: 'Shiba Inu' },
  { symbol: 'TAO', name: 'Bittensor' },
  { symbol: 'ENA', name: 'Ethena' },
  { symbol: 'AAVE', name: 'Aave' },
  { symbol: 'PUMP', name: 'Pump.fun' },
  { symbol: 'ONDO', name: 'Ondo Finance' },
  { symbol: 'DOT', name: 'Polkadot' },
  { symbol: 'WLD', name: 'Worldcoin' },
  { symbol: 'ASTER', name: 'Aster' },
  { symbol: 'WLFI', name: 'World Liberty Financial' },
  { symbol: 'SKY', name: 'Sky' },
  { symbol: 'ICP', name: 'Internet Computer' },
  { symbol: 'MORPHO', name: 'Morpho' },
  { symbol: 'PEPE', name: 'Pepe' },
  { symbol: 'ETC', name: 'Ethereum Classic' },
  { symbol: 'JUP', name: 'Jupiter' },
  { symbol: 'ARB', name: 'Arbitrum' },
  { symbol: 'JST', name: 'JUST' },
  { symbol: 'ATOM', name: 'Cosmos' },
  { symbol: 'POL', name: 'POL (ex-MATIC)' },
  { symbol: 'ALGO', name: 'Algorand' },
  { symbol: 'RENDER', name: 'Render' },
  { symbol: 'FIL', name: 'Filecoin' },
  { symbol: 'NEXO', name: 'NEXO' },
  { symbol: 'AERO', name: 'Aerodrome Finance' },
  { symbol: 'CAKE', name: 'PancakeSwap' },
  { symbol: 'ZRO', name: 'LayerZero' },
  { symbol: 'NIGHT', name: 'Midnight' },
  { symbol: 'APT', name: 'Aptos' },
  { symbol: 'STX', name: 'Stacks' },
  { symbol: 'INJ', name: 'Injective' },
  { symbol: 'VET', name: 'VeChain' },
  { symbol: 'DASH', name: 'Dash' },
  { symbol: 'ETHFI', name: 'Ether.fi' },
  { symbol: 'PYTH', name: 'Pyth Network' },
  { symbol: 'RAY', name: 'Raydium' },
  { symbol: 'CRV', name: 'Curve' },
  { symbol: 'TRUMP', name: 'TRUMP' },
  { symbol: 'STRK', name: 'Starknet' },
  { symbol: 'PENGU', name: 'Pudgy Penguins' },
  { symbol: 'FET', name: 'Artificial Superintelligence Alliance' },
  { symbol: 'VIRTUAL', name: 'Virtuals Protocol' },
  { symbol: 'TIA', name: 'Celestia' },
  { symbol: 'SEI', name: 'Sei' },
  { symbol: 'XPL', name: 'Plasma' },
  { symbol: 'PENDLE', name: 'Pendle' },
  { symbol: 'FF', name: 'Falcon Finance' },
  { symbol: 'KAIA', name: 'Kaia' },
  { symbol: 'LDO', name: 'Lido DAO' },
  { symbol: 'SUN', name: 'Sun Token' },
  { symbol: 'XTZ', name: 'Tezos' },
  { symbol: 'DCR', name: 'Decred' },
  { symbol: 'GNO', name: 'Gnosis' },
  { symbol: 'GRT', name: 'The Graph' },
  { symbol: 'BONK', name: 'Bonk' },
  { symbol: 'OP', name: 'Optimism' },
  { symbol: 'KITE', name: 'Kite' },
  { symbol: 'LUNC', name: 'Terra Luna Classic' },
  { symbol: 'JTO', name: 'Jito' },
  { symbol: 'AR', name: 'Arweave' },
  { symbol: 'SYRUP', name: 'Maple Finance' },
  { symbol: 'CFX', name: 'Conflux' },
  { symbol: 'ENS', name: 'Ethereum Name Svc' },
  { symbol: 'FLOKI', name: 'Floki' },
  { symbol: 'JASMY', name: 'JasmyCoin' },
  { symbol: 'COMP', name: 'Compound' },
  { symbol: 'IOTA', name: 'IOTA' },
  { symbol: 'MET', name: 'Meteora' },
  { symbol: 'RUNE', name: 'THORChain' },
  { symbol: 'THETA', name: 'Theta Network' },
  { symbol: 'TWT', name: 'Trust Wallet' },
  { symbol: 'EIGEN', name: 'EigenCloud (prev. EigenLayer)' },
  { symbol: 'WIF', name: 'dogwifhat' },
  { symbol: 'AXS', name: 'Axie Infinity' },
  { symbol: 'BAT', name: 'Basic Attention' },
  { symbol: 'SAND', name: 'The Sandbox' },
  { symbol: 'KMNO', name: 'Kamino' },
  { symbol: 'ZAMA', name: 'Zama' },
  { symbol: 'CVX', name: 'Convex Finance' },
  { symbol: '2Z', name: 'DoubleZero' },
  { symbol: 'MANA', name: 'Decentraland' },
  { symbol: 'IMX', name: 'Immutable' },
  { symbol: 'NEO', name: 'NEO' },
  { symbol: 'CHZ', name: 'Chiliz' },
  { symbol: 'ZK', name: 'ZKsync' },
  { symbol: 'SENT', name: 'Sentient' },
  { symbol: 'APE', name: 'ApeCoin' },
  { symbol: 'XEC', name: 'eCash' },
  { symbol: 'SUPER', name: 'SuperVerse' },
  { symbol: 'SFP', name: 'SafePal' },
  { symbol: 'ORCA', name: 'Orca' },
  { symbol: 'SNX', name: 'Synthetix' },
  { symbol: '1INCH', name: '1INCH' },
  { symbol: 'GLM', name: 'Golem' },
  { symbol: 'AWE', name: 'AWE Network' },
  { symbol: 'EGLD', name: 'MultiversX' },
  { symbol: 'PLUME', name: 'Plume' },
  { symbol: 'DYDX', name: 'dYdX' },
  { symbol: 'ZEN', name: 'Horizen' },
  { symbol: 'GENIUS', name: 'Genius' },
  { symbol: 'GALA', name: 'Gala' },
  { symbol: 'OPEN', name: 'OpenLedger' },
  { symbol: 'ZRX', name: '0x Protocol' },
  { symbol: 'FORM', name: 'Four' },
  { symbol: 'MINA', name: 'Mina Protocol' },
  { symbol: 'CHIP', name: 'USD.AI' },
  { symbol: 'QTUM', name: 'Qtum' },
  { symbol: 'RSR', name: 'Reserve Rights' },
  { symbol: 'NMR', name: 'Numeraire' },
  { symbol: 'KSM', name: 'Kusama' },
  { symbol: 'PROM', name: 'Prom' },
  { symbol: 'MARSCOIN', name: 'MarsCoin' },
  { symbol: 'AI', name: 'Artificial Inu' },
  { symbol: 'RLC', name: 'iExec RLC' },
  { symbol: 'WAL', name: 'Walrus' },
  { symbol: 'ARKM', name: 'Arkham' },
  { symbol: 'GMX', name: 'GMX' },
  { symbol: 'LPT', name: 'Livepeer' },
  { symbol: 'ORDI', name: 'ORDI' },
  { symbol: 'GAS', name: 'Gas' },
  { symbol: 'YFI', name: 'Yearn Finance' },
  { symbol: 'COW', name: 'CoW Protocol' },
  { symbol: 'RIF', name: 'Rootstock Infrastructure Framework' },
  { symbol: 'RED', name: 'RedStone' },
  { symbol: 'ESP', name: 'Espresso' },
  { symbol: 'MUBARAK', name: 'Mubarak' },
  { symbol: 'KAITO', name: 'KAITO' },
  { symbol: 'BERA', name: 'Berachain' },
  { symbol: 'HOT', name: 'Holo' },
  { symbol: 'KAVA', name: 'Kava' },
  { symbol: 'TFUEL', name: 'Theta Fuel' },
  { symbol: 'BOME', name: 'Book of Meme' },
  { symbol: 'SPK', name: 'Spark' },
  { symbol: 'RE', name: 'RE' },
  { symbol: 'ONE', name: 'ONEchain' },
  { symbol: 'VTHO', name: 'VeThor' },
  { symbol: 'LINEA', name: 'Linea' },
  { symbol: 'ZIL', name: 'Zilliqa' },
  { symbol: 'BANANAS31', name: 'Banana For Scale' },
  { symbol: 'NXPC', name: 'Nexpace' },
  { symbol: 'TURBO', name: 'Turbo' },
  { symbol: 'BABY', name: 'Babylon' },
  { symbol: 'SUSHI', name: 'Sushi' },
  { symbol: 'AXL', name: 'Axelar' },
  { symbol: 'DEXE', name: 'DeXe' },
  { symbol: 'ROSE', name: 'Oasis' },
  { symbol: 'DGB', name: 'DigiByte' },
  { symbol: 'CKB', name: 'Nervos Network' },
  { symbol: 'ALLO', name: 'Allora' },
  { symbol: 'ENJ', name: 'Enjin Coin' },
  { symbol: 'GPS', name: 'GoPlus Security' },
  { symbol: 'IO', name: 'io.net' },
  { symbol: 'ONT', name: 'Ontology' },
  { symbol: 'BIO', name: 'Bio Protocol' },
  { symbol: 'ASTR', name: 'Astar' },
  { symbol: 'AMP', name: 'Amp' },
  { symbol: 'CELO', name: 'Celo' },
  { symbol: 'EDU', name: 'Open Campus' },
  { symbol: 'ALT', name: 'AltLayer' },
  { symbol: 'ID', name: 'SPACE ID' },
  { symbol: 'HUMA', name: 'Huma Finance' },
  { symbol: 'BLUR', name: 'Blur' },
  { symbol: '0G', name: '0G' },
  { symbol: 'TRB', name: 'Tellor' },
  { symbol: 'CFG', name: 'Centrifuge' },
  { symbol: 'POLYX', name: 'Polymesh' },
  { symbol: 'FLOW', name: 'Flow' },
  { symbol: 'XVS', name: 'Venus' },
  { symbol: 'WIN', name: 'WINkLink' },
  { symbol: 'PHA', name: 'PHALA' },
  { symbol: 'LSK', name: 'Lisk' },
  { symbol: 'PNUT', name: 'Peanut the Squirrel' },
  { symbol: 'ANKR', name: 'Ankr Network' },
  { symbol: 'AVNT', name: 'Veranta' },
  { symbol: 'DUSK', name: 'DUSK' },
  { symbol: 'SC', name: 'Siacoin' },
  { symbol: 'HOLO', name: 'Holoworld' },
  { symbol: 'API3', name: 'Api3' },
  { symbol: 'MEGA', name: 'MegaETH' },
  { symbol: 'MASK', name: 'Mask Network' },
  { symbol: 'XNO', name: 'Nano' },
  { symbol: 'XVG', name: 'Verge' },
  { symbol: 'NOT', name: 'Notcoin' },
  { symbol: 'BARD', name: 'Lombard' },
  { symbol: 'ME', name: 'Magic Eden' },
  { symbol: 'REQ', name: 'Request' },
  { symbol: 'ARK', name: 'ARK' },
  { symbol: 'SXT', name: 'Space and Time' },
  { symbol: 'NIL', name: 'Nillion' },
  { symbol: 'BAND', name: 'Band' },
  { symbol: 'CATI', name: 'Catizen' },
  { symbol: 'ONG', name: 'Ontology Gas' },
  { symbol: 'SSV', name: 'SSV Network' },
  { symbol: 'MAGIC', name: 'Treasure' },
  { symbol: 'RPL', name: 'Rocket Pool' },
  { symbol: 'MOVE', name: 'Movement' },
  { symbol: 'SYN', name: 'Synapse' },
  { symbol: 'PEOPLE', name: 'ConstitutionDAO' },
  { symbol: 'UMA', name: 'UMA' },
  { symbol: 'PROVE', name: 'Succinct' },
  { symbol: 'COTI', name: 'COTI' },
  { symbol: 'MMT', name: 'Momentum' },
  { symbol: 'RVN', name: 'Ravencoin' },
  { symbol: 'MEME', name: 'Memecoin' },
  { symbol: 'SIGN', name: 'Sign' },
  { symbol: 'SAHARA', name: 'Sahara AI' },
  { symbol: 'GIGGLE', name: 'Giggle Fund' },
  { symbol: 'POWR', name: 'Powerledger' },
  { symbol: 'REZ', name: 'Renzo' },
  { symbol: 'NEIRO', name: 'Neiro' },
  { symbol: 'LISTA', name: 'Lista DAO' },
  { symbol: 'IOTX', name: 'IoTeX' },
  { symbol: 'FLUX', name: 'Flux' },
  { symbol: 'STEEM', name: 'Steem' },
  { symbol: 'LUNA', name: 'Terra' },
  { symbol: 'OPG', name: 'OpenGradient' },
  { symbol: 'EUL', name: 'Euler' },
  { symbol: 'ILV', name: 'Illuvium' },
  { symbol: 'AT', name: 'Apro' },
  { symbol: 'SOMI', name: 'Somnia' },
  { symbol: 'CTSI', name: 'Cartesi' },
  { symbol: 'VANA', name: 'Vana' },
  { symbol: 'BNT', name: 'Bancor Network' },
  { symbol: 'SKL', name: 'SKALE' },
  { symbol: 'MANTA', name: 'Manta Network' },
  { symbol: 'HIVE', name: 'Hive' },
  { symbol: 'USTC', name: 'TerraClassicUSD' },
  { symbol: 'IOST', name: 'IOST' },
  { symbol: 'MTL', name: 'Metal DAO' },
  { symbol: 'OGN', name: 'Origin Token' },
  { symbol: 'PUNDIX', name: 'Pundi X' },
  { symbol: 'GMT', name: 'GMT' },
  { symbol: 'MANTRA', name: 'MANTRA' },
  { symbol: 'KNC', name: 'Kyber Network Crystal' },
  { symbol: 'AUCTION', name: 'Bounce' },
  { symbol: 'OSMO', name: 'Osmosis' },
] as const;

export type CoinSymbol = typeof COINS[number]['symbol'];

// HOBBYIST plan supports: 4h, 6h, 8h, 12h, 1d, 1w — 1min/1h use CryptoCompare, 1sec uses OKX public API
type TimeInterval = '1sec' | '1min' | '5min' | '15min' | '30min' | '1h' | '2h' | '4h' | '6h' | '1day' | '1week' | '1month' | 'all';
/** Most candles one chart load will fetch for a kept date range. */
export const MAX_RANGE_CANDLES = 3000;

export type HeatmapRange = '12h' | '1d' | '2d' | '3d' | '1w' | '1m' | '3m';

const oiCache = new Map<string, { units: number; at: number }>();

const HEATMAP_RANGE: Record<HeatmapRange, { interval: string; limit: number }> = {
  // Fine candles (~150–360 columns) so the heatmap reads as smooth bands
  // instead of a handful of fat blocks.
  '12h': { interval: '5m',  limit: 144 },
  '1d':  { interval: '5m',  limit: 288 },
  '2d':  { interval: '15m', limit: 192 },
  '3d':  { interval: '15m', limit: 288 },
  '1w':  { interval: '30m', limit: 336 },
  '1m':  { interval: '2h',  limit: 360 },
  '3m':  { interval: '6h',  limit: 360 },
};


function toCgSymbol(coin: CoinSymbol | string): string {
  return `${coin}USDT`;
}

// In-flight deduplication + result cache with stale-fallback on 429.
// fresh = served directly; stale = served when rate-limited so the UI never goes blank.
const CACHE_TTL = 30_000;
const candleCache = new Map<string, { data: CandleDataPoint[]; fetchedAt: number }>();
const candleInFlight = new Map<string, Promise<CandleDataPoint[]>>();


async function fetchPriceCandles(
  coin: CoinSymbol | string,
  interval: string,
  limit: number,
): Promise<CandleDataPoint[]> {
  const key = `${toCgSymbol(coin)}:${interval}:${limit}`;

  const cached = candleCache.get(key);
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL) return cached.data;

  const flying = candleInFlight.get(key);
  if (flying) return flying;

  const params = { symbol: toCgSymbol(coin), interval, limit, exchange: 'Binance' };

  const doFetch = async (): Promise<CandleDataPoint[]> => {
    const res = await api.get('futures/price/history', { params });
    if (res.data?.code !== '0') return cached?.data ?? [];
    const data = (res.data.data as { time: number; open: string; high: string; low: string; close: string; vol?: string }[])
      .map(c => ({
        time:   Math.floor(c.time / 1000),
        open:   parseFloat(c.open),
        high:   parseFloat(c.high),
        low:    parseFloat(c.low),
        close:  parseFloat(c.close),
        volume: c.vol ? parseFloat(c.vol) : undefined,
      }));
    candleCache.set(key, { data, fetchedAt: Date.now() });
    return data;
  };

  const promise = (async (): Promise<CandleDataPoint[]> => {
    try {
      return await doFetch();
    } catch (err) {
      // Rate-limited: wait 5 s then retry once before falling back to stale data
      if (axios.isAxiosError(err) && err.response?.status === 429) {
        await new Promise(r => setTimeout(r, 5_000));
        try { return await doFetch(); } catch { /* fall through */ }
      }
      return cached?.data ?? [];
    } finally {
      candleInFlight.delete(key);
    }
  })();

  candleInFlight.set(key, promise);
  return promise;
}


// Granularities (in seconds) Coinbase's own candles endpoint actually
// supports — everything else (1s, 4h, weekly, monthly) has no clean
// equivalent there, so those intervals just keep Binance's existing
// stale-cache-or-throw behavior with no second-exchange fallback.
const COINBASE_GRANULARITY: Partial<Record<string, number>> = {
  '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '6h': 21600, '1d': 86400,
};

// Used only as a fallback when Binance itself is unreachable (rate-limit
// ban, outage, proxy hiccup) — called directly (no /bn-api-style proxy),
// same as OrderBook.tsx's own Coinbase fetch, since Coinbase's public API
// allows direct browser CORS requests, unlike Binance.
async function fetchCoinbaseKlines(
  coin: CoinSymbol | string,
  interval: string,
  limit: number,
): Promise<CandleDataPoint[]> {
  const granularity = COINBASE_GRANULARITY[interval];
  if (!granularity) return [];
  const productId = `${coin}-USD`;
  const res = await fetch(
    `https://api.exchange.coinbase.com/products/${productId}/candles?granularity=${granularity}`,
  );
  if (!res.ok) return [];
  const raw = (await res.json()) as [number, number, number, number, number, number][];
  if (!Array.isArray(raw) || raw.length === 0) return [];
  // Coinbase returns [time, low, high, open, close, volume], newest-first
  // — flip to the ascending order the rest of the app expects and cap to
  // the same candle count Binance would have been asked for.
  return raw
    .slice(0, limit)
    .reverse()
    .map(([time, low, high, open, close, volume]) => ({ time, open, high, low, close, volume }))
    .filter(c => Number.isFinite(c.time) && Number.isFinite(c.open) &&
      Number.isFinite(c.high) && Number.isFinite(c.low) && Number.isFinite(c.close));
}

// Length of each Binance candle in ms (months vary, so 1M has none).
const KLINE_MS: Partial<Record<string, number>> = {
  '1s': 1_000, '1m': 60_000, '3m': 180_000, '5m': 300_000, '15m': 900_000, '30m': 1_800_000,
  '1h': 3_600_000, '2h': 7_200_000, '4h': 14_400_000, '6h': 21_600_000, '8h': 28_800_000,
  '12h': 43_200_000, '1d': 86_400_000, '3d': 259_200_000, '1w': 604_800_000,
};

async function fetchBinanceKlines(
  coin: CoinSymbol | string,
  interval: string,
  limit: number,
): Promise<CandleDataPoint[]> {
  const symbol = `${coin}USDT`;
  const key = `bn:${symbol}:${interval}:${limit}`;
  // Longer candles stay valid longer (the live feed keeps the newest candle
  // moving), so switching back to an interval is instant.
  const stepMs = KLINE_MS[interval] ?? 0;
  const ttl = interval === '1s' ? 2_000 : stepMs >= 3_600_000 ? 180_000 : stepMs >= 900_000 ? 90_000 : CACHE_TTL;
  const cached = candleCache.get(key);
  if (cached && Date.now() - cached.fetchedAt < ttl) return cached.data;

  const flying = candleInFlight.get(key);
  if (flying) return flying;

  const doFetch = async (): Promise<CandleDataPoint[]> => {
    const MAX_PER_REQ = 1000;
    let raw: (string | number)[][] = [];
    const stepMs = KLINE_MS[interval];

    if (stepMs && limit > MAX_PER_REQ) {
      // Fixed-length candles: every page's time window is known up front,
      // so all pages load at once instead of one after another (each
      // Binance page can take 2–3 s; 3 in a row was most of the wait).
      const pages = Math.ceil(limit / MAX_PER_REQ);
      const now = Date.now();
      const results = await Promise.all(Array.from({ length: pages }, (_, k) => {
        const n = k === pages - 1 ? limit - k * MAX_PER_REQ : MAX_PER_REQ;
        const params: Record<string, string | number> = { symbol, interval, limit: n };
        // Ends exactly where page k-1 starts (an overlap is dropped below).
        if (k > 0) params.endTime = now - k * MAX_PER_REQ * stepMs;
        return bnApi.get('/api/v3/klines', { params })
          .then((r) => r.data as (string | number)[][])
          // An older page failing (or not existing for a young coin) only
          // shortens the history; the newest page must succeed.
          .catch((e) => { if (k === 0) throw e; return [] as (string | number)[][]; });
      }));
      const seen = new Set<number>();
      for (const page of results.reverse()) {
        for (const row of page) {
          const t = row[0] as number;
          if (!seen.has(t)) { seen.add(t); raw.push(row); }
        }
      }
      raw.sort((a, b) => (a[0] as number) - (b[0] as number));
      raw = raw.slice(-limit);
    } else {
      let remaining = limit;
      let endTime: number | undefined = undefined;
      while (remaining > 0) {
        const params: Record<string, string | number> = {
          symbol, interval, limit: Math.min(remaining, MAX_PER_REQ),
        };
        if (endTime !== undefined) params.endTime = endTime;
        const res = await bnApi.get('/api/v3/klines', { params });
        const page = res.data as (string | number)[][];
        if (!page.length) break;
        raw = [...page, ...raw];
        remaining -= page.length;
        endTime = (page[0][0] as number) - 1;
        if (page.length < MAX_PER_REQ) break;
      }
    }

    // A malformed row (missing/non-numeric field from a truncated response,
    // proxy hiccup, etc.) would otherwise poison every downstream
    // calculation — RSI, MACD, price — with NaN that then propagates all
    // the way to the UI as literal "NaN" text. Drop bad rows instead.
    const data: CandleDataPoint[] = raw
      .map(c => ({
        time:   Math.floor((c[0] as number) / 1000),
        open:   parseFloat(c[1] as string),
        high:   parseFloat(c[2] as string),
        low:    parseFloat(c[3] as string),
        close:  parseFloat(c[4] as string),
        volume: parseFloat(c[5] as string),
        // Kline field 9: volume bought by market (taker) orders — the real
        // buy side of this candle's volume (Pro Vision's Delta Volume).
        takerBuyVolume: parseFloat(c[9] as string),
      }))
      .filter(c => Number.isFinite(c.time) && Number.isFinite(c.open) &&
        Number.isFinite(c.high) && Number.isFinite(c.low) && Number.isFinite(c.close));
    candleCache.set(key, { data, fetchedAt: Date.now() });
    return data;
  };

  const promise = (async (): Promise<CandleDataPoint[]> => {
    try { return await doFetch(); }
    catch (err) {
      // Binance down/rate-limited — try live Coinbase data before falling
      // back to a stale cache, so a real outage still shows a fresh (if
      // from a different exchange) chart rather than old numbers.
      try {
        const fallback = await fetchCoinbaseKlines(coin, interval, limit);
        if (fallback.length > 0) {
          candleCache.set(key, { data: fallback, fetchedAt: Date.now() });
          return fallback;
        }
      } catch { /* Coinbase fallback also failed — fall through below */ }
      if (cached?.data.length) return cached.data;  // serve stale rather than failing
      throw err;                                      // no cache — let caller handle it
    }
    finally { candleInFlight.delete(key); }
  })();

  candleInFlight.set(key, promise);
  return promise;
}

async function fetchAllTimeCandles(coin: CoinSymbol | string): Promise<CandleDataPoint[]> {
  const sym = String(coin).toUpperCase();
  const key = `all-time:${sym}`;
  const TTL = 4 * 60 * 60 * 1000;
  const cached = candleCache.get(key);
  if (cached && Date.now() - cached.fetchedAt < TTL) return cached.data;

  // Binance's public daily history (BTC/USDT from its Aug 2017 listing) is
  // the main source; everything before Binance's first candle is filled in
  // from Bitstamp's public USD daily OHLC (BTC back to Aug 2011, open CORS).
  // CoinGlass's own spot/price/history endpoint needs a higher API plan.
  // The Binance part uses fetchBinanceKlines' own (short) cache so recent
  // days stay fresh; only the old, never-changing Bitstamp part is kept long.
  const candles = await fetchBinanceKlines(coin, '1d', 5000);
  const firstBn = candles[0]?.time ?? Math.floor(Date.now() / 1000);
  const olderKey = `bitstamp-old:${sym}`;
  const olderCached = candleCache.get(olderKey);
  let older: CandleDataPoint[];
  if (olderCached && Date.now() - olderCached.fetchedAt < TTL * 6) {
    older = olderCached.data;
  } else {
    older = await fetchBitstampDailyBefore(sym, firstBn).catch(() => [] as CandleDataPoint[]);
    candleCache.set(olderKey, { data: older, fetchedAt: Date.now() });
  }
  older = older.filter((c) => c.time < firstBn);
  const merged = older.length ? [...older, ...candles] : candles;
  candleCache.set(key, { data: merged, fetchedAt: Date.now() });
  return merged;
}

/** Full-history 1D / 1W / 1M candles: the all-time daily series, grouped
 *  into Binance-aligned weeks (Monday 00:00 UTC) or calendar months. */
async function fetchFullHistoryCandles(interval: '1day' | '1week' | '1month', coin: CoinSymbol | string): Promise<CandleDataPoint[]> {
  const daily = await fetchAllTimeCandles(coin);
  if (interval === '1day') return daily;
  const bucketOf = (t: number) => {
    const d = new Date(t * 1000);
    if (interval === '1month') return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / 1000;
    const dow = (d.getUTCDay() + 6) % 7; // Monday = 0
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - dow) / 1000;
  };
  const out: CandleDataPoint[] = [];
  for (const c of daily) {
    const b = bucketOf(c.time);
    const last = out[out.length - 1];
    if (last && last.time === b) {
      last.high = Math.max(last.high, c.high);
      last.low = Math.min(last.low, c.low);
      last.close = c.close;
      last.volume = (last.volume ?? 0) + (c.volume ?? 0);
    } else {
      out.push({ ...c, time: b });
    }
  }
  return out;
}

// Bitstamp daily candles for `<coin>/USD` older than `beforeSec`. Its OHLC
// endpoint returns up to 1000 candles from `start` onward (an empty page if
// that window predates the pair), so the span from Bitstamp's first BTC day
// (2011-08-19) up to `beforeSec` is fetched as parallel 1000-day pages.
// Coins Bitstamp doesn't list just error out → no extra history.
const BITSTAMP_FIRST_DAY = 1313712000; // 2011-08-19 UTC
async function fetchBitstampDailyBefore(sym: string, beforeSec: number): Promise<CandleDataPoint[]> {
  if (beforeSec <= BITSTAMP_FIRST_DAY) return [];
  const pair = `${sym.toLowerCase()}usd`;
  const PAGE = 1000 * 86400;
  const starts: number[] = [];
  for (let s = BITSTAMP_FIRST_DAY; s < beforeSec; s += PAGE) starts.push(s);
  const pages = await Promise.all(starts.map(async (start) => {
    try {
      const res = await fetch(`https://www.bitstamp.net/api/v2/ohlc/${pair}/?step=86400&limit=1000&start=${start}`);
      if (!res.ok) return [];
      const j = await res.json() as { data?: { ohlc?: Array<Record<string, string>> } };
      return j.data?.ohlc ?? [];
    } catch { return []; }
  }));
  const seen = new Set<number>();
  const out: CandleDataPoint[] = [];
  for (const r of pages.flat()) {
    const time = parseInt(r.timestamp, 10);
    const c = { time, open: parseFloat(r.open), high: parseFloat(r.high), low: parseFloat(r.low), close: parseFloat(r.close), volume: parseFloat(r.volume) };
    if (!(time < beforeSec) || seen.has(time) || ![c.open, c.high, c.low, c.close].every((v) => isFinite(v) && v > 0)) continue;
    seen.add(time);
    out.push({ ...c, volume: isFinite(c.volume) ? c.volume : 0 });
  }
  return out.sort((a, b) => a.time - b.time);
}

export function computeCMEGap(spotCandles: CandleDataPoint[], currentPrice: number): CMEGap {
  // CME BTC futures close Friday ~21:00 UTC and reopen Sunday ~22:00 UTC.
  // We approximate gap prices using BTC spot hourly candles at those times.
  // Fill rule: gap is filled when price returns to the pre-gap Friday close level.

  if (spotCandles.length < 50) return { above: null, below: null };

  type Gap = { fridayClose: number; sundayOpen: number; sundayIdx: number; low: number; high: number };
  const gaps: Gap[] = [];
  const usedSundayIdx = new Set<number>();

  for (let i = 0; i < spotCandles.length; i++) {
    const c = spotCandles[i];
    const d = new Date(c.time * 1000);
    if (d.getUTCDay() !== 5) continue;        // Fridays only
    const h = d.getUTCHours();
    if (h < 20 || h > 22) continue;           // CME close window: 20–22 UTC

    // Find the Sunday CME-open candle: 44–56 hours later, Sunday 21–23 UTC
    for (let j = i + 1; j < spotCandles.length; j++) {
      const diff = spotCandles[j].time - c.time;
      if (diff < 44 * 3600) continue;
      if (diff > 56 * 3600) break;
      const sd = new Date(spotCandles[j].time * 1000);
      if (sd.getUTCDay() !== 0) continue;
      const sh = sd.getUTCHours();
      if (sh < 21 || sh > 23) continue;
      if (usedSundayIdx.has(j)) break;

      const fridayClose = c.close;
      const sundayOpen  = spotCandles[j].open;
      const low  = Math.min(fridayClose, sundayOpen);
      const high = Math.max(fridayClose, sundayOpen);

      usedSundayIdx.add(j);
      if ((high - low) / low >= 0.001) {
        gaps.push({ fridayClose, sundayOpen, sundayIdx: j, low, high });
      }
      break;
    }
  }

  // Filled = price returned to the pre-gap Friday close level after gap opened
  const unfilled = gaps.filter(gap => {
    const isDownGap = gap.sundayOpen < gap.fridayClose;
    for (let i = gap.sundayIdx + 1; i < spotCandles.length; i++) {
      const c = spotCandles[i];
      if (isDownGap  && c.high >= gap.fridayClose) return false;
      if (!isDownGap && c.low  <= gap.fridayClose) return false;
    }
    return true;
  });

  console.debug('[CME] gaps:', gaps.length, 'unfilled:', unfilled.length,
    'price:', Math.round(currentPrice),
    unfilled.map(g => `${Math.round(g.low)}–${Math.round(g.high)}`));

  // "above" = fill target is above current price (includes gaps where price is inside the zone)
  // "below" = gap is entirely below current price
  const aboveGaps = unfilled.filter(g => g.high > currentPrice).sort((a, b) => a.low - b.low);
  const belowGaps = unfilled.filter(g => g.high < currentPrice).sort((a, b) => b.high - a.high);

  return {
    above: aboveGaps[0] ? { low: aboveGaps[0].low, high: aboveGaps[0].high } : null,
    below: belowGaps[0] ? { low: belowGaps[0].low, high: belowGaps[0].high } : null,
  };
}

export const coinglass = {
  getBTCPrice: async (coin: CoinSymbol | string = 'BTC', candles?: CandleDataPoint[]): Promise<number> => {
    const data = candles ?? await fetchPriceCandles(coin, '4h', 1);
    return data[data.length - 1]?.close ?? 0;
  },

  getLiquidationLevels: (candles: CandleDataPoint[]): { above: number; below: number } => {
    if (!candles.length) return { above: 0, below: 0 };
    const prices = candles.map(c => c.close);
    const current = prices[prices.length - 1];
    const avg = prices.reduce((a, b) => a + b, 0) / prices.length;
    const vol = Math.abs(current - avg);
    return { above: current + vol * 2, below: current - vol * 2 };
  },

  calculateRSI: (closes: number[], period = 14): number => {
    if (closes.length <= period) return 0;
    // Wilder's smoothed RSI — matches TradingView / industry standard
    const changes: number[] = [];
    for (let i = 1; i < closes.length; i++) changes.push(closes[i] - closes[i - 1]);
    // Seed with simple average of first `period` changes
    let avgGain = 0, avgLoss = 0;
    for (let i = 0; i < period; i++) {
      if (changes[i] > 0) avgGain += changes[i];
      else avgLoss += Math.abs(changes[i]);
    }
    avgGain /= period;
    avgLoss /= period;
    // Wilder's smoothing for the rest
    for (let i = period; i < changes.length; i++) {
      avgGain = (avgGain * (period - 1) + Math.max(changes[i], 0)) / period;
      avgLoss = (avgLoss * (period - 1) + Math.max(-changes[i], 0)) / period;
    }
    if (avgLoss === 0) return 100;
    return Math.round((100 - 100 / (1 + avgGain / avgLoss)) * 10) / 10;
  },

  calculateEMA: (values: number[], period: number): (number | undefined)[] => {
    const ema: (number | undefined)[] = [];
    if (values.length < period) return ema;
    ema[period - 1] = values.slice(0, period).reduce((s, v) => s + v, 0) / period;
    const k = 2 / (period + 1);
    for (let i = period; i < values.length; i++)
      ema[i] = (values[i] - (ema[i - 1] as number)) * k + (ema[i - 1] as number);
    return ema;
  },

  calculateMACD: (closes: number[]) => {
    if (closes.length < 26) return { macd: 0, signal: 0, histogram: 0 };
    const ema12 = coinglass.calculateEMA(closes, 12);
    const ema26 = coinglass.calculateEMA(closes, 26);
    const macdLine: number[] = [];
    for (let i = 0; i < closes.length; i++)
      if (ema12[i] !== undefined && ema26[i] !== undefined)
        macdLine[i] = (ema12[i] as number) - (ema26[i] as number);
    const valid = macdLine.slice(25);
    if (valid.length < 9) return { macd: 0, signal: 0, histogram: 0 };
    const sig = coinglass.calculateEMA(valid, 9).filter((v): v is number => v !== undefined);
    const macd   = valid[valid.length - 1] ?? 0;
    const signal = sig[sig.length - 1] ?? 0;
    return {
      macd:      Math.round(macd * 100) / 100,
      signal:    Math.round(signal * 100) / 100,
      histogram: Math.round((macd - signal) * 100) / 100,
    };
  },

  getAllBTCData: async (coin: CoinSymbol | string = 'BTC'): Promise<Partial<BTCData> | null> => {
    try {
      const symbol = toCgSymbol(coin);

      const lsFrom = Math.floor(Date.now() / 1000) - 21600;
      const lsTo   = Math.floor(Date.now() / 1000);

      // 200 candles: RSI needs 14 warmup + history, MACD needs 26+9; 200 gives accurate results
      const [candlesRes, oiRes, frRes, cmeRes, lsRes, bnFRDirectRes, bnLSDirectRes, coinalyzeOIRes, coinalyzeFRRes, coinalyzeLSRes] = await Promise.all([
        fetchBinanceKlines(coin, '4h', 200),
        api.get('futures/open-interest/history', {
          params: { symbol, interval: '4h', limit: 1, exchange: 'Binance' },
        }).catch(() => null),
        api.get('futures/funding-rate/history', {
          params: { symbol, interval: '4h', limit: 1, exchange: 'Binance' },
        }).catch(() => null),
        fetchBinanceKlines(coin, '1h', 1440).catch(() => [] as CandleDataPoint[]),
        api.get('futures/global-long-short-account-ratio/history', {
          params: { symbol, interval: '4h', limit: 1, exchange: 'Binance' },
        }).catch(() => null),
        // Direct-exchange + Coinalyze fallbacks — same pattern as
        // getExchangeActivity. Without these, funding rate, L/S ratio, and
        // open interest silently default to a fake neutral (0 / 1.00 / $0)
        // whenever CoinGlass's plan blocks these endpoints, which always
        // scores as neutral in the Confluence Engine regardless of real
        // market conditions.
        // Direct Binance Futures (premiumIndex / L-S ratio) disabled: it
        // answers 451 "restricted location" everywhere we've run it, just
        // adding console errors — Coinalyze below covers both.
        Promise.resolve<{ lastFundingRate?: string } | null>(null),
        Promise.resolve<{ longShortRatio?: string }[] | null>(null),
        // Binance Futures (fapi.binance.com, via /bnf-api) is geo-blocked
        // from this app's hosting region entirely ("restricted location"
        // per Binance's own error) — confirmed dead for OI specifically, so
        // this uses Coinalyze instead, already proven reachable above.
        // Coinalyze reports OI in base-asset units (BTC), not USD — this
        // gets multiplied by price below to match CoinGlass's convention.
        // OKX first: works from the app and the web, no shared rate limit.
        // Coinalyze (rate-limited shared key) is only asked when OKX has no
        // answer — see below.
        fetch(`${OKX_BASE}/api/v5/public/open-interest?instType=SWAP&instId=${coin}-USDT-SWAP`).then(r => r.json()).catch(() => null),
        fetch(`${OKX_BASE}/api/v5/public/funding-rate?instId=${coin}-USDT-SWAP`).then(r => r.json()).catch(() => null),
        // L/S: Coinalyze (Binance accounts) — OKX's account ratio runs on a
        // different scale (~2.5–3 for BTC) than the 1–2 our signals are
        // tuned for, and its rubik API sends no CORS header for the app.
        fetch(`${COINALYZE_BASE}/v1/long-short-ratio-history?symbols=${symbol}_PERP.A&interval=1hour&from=${lsFrom}&to=${lsTo}`).then(r => r.json()).catch(() => null),
      ]);
      const okxOIRes = coinalyzeOIRes, okxFRRes = coinalyzeFRRes, czLSRes = coinalyzeLSRes;
      const okxOIUsd = parseFloat(okxOIRes?.data?.[0]?.oiUsd ?? '');
      const okxOICoins = parseFloat(okxOIRes?.data?.[0]?.oiCcy ?? '');
      const okxFR = parseFloat(okxFRRes?.data?.[0]?.fundingRate ?? '');
      // Coinalyze OI / funding only when OKX couldn't answer.
      const needOi = !(isFinite(okxOIUsd) || isFinite(okxOICoins));
      const [czOIRes, czFRRes] = await Promise.all([
        needOi ? fetch(`${COINALYZE_BASE}/v1/open-interest?symbols=${symbol}_PERP.A`).then(r => r.json()).catch(() => null) : null,
        !isFinite(okxFR) ? fetch(`${COINALYZE_BASE}/v1/funding-rate?symbols=${symbol}_PERP.A`).then(r => r.json()).catch(() => null) : null,
      ]);

      const candles = candlesRes;
      if (!candles.length) return null;

      const price = candles[candles.length - 1].close;

      // Liquidation levels: use recent swing high/low as realistic magnet levels
      const recentCandles = candles.slice(-48); // last 8 days on 4h
      const swingHigh = Math.max(...recentCandles.map(c => c.high));
      const swingLow  = Math.min(...recentCandles.map(c => c.low));
      const liquidationAbove = swingHigh;
      const liquidationBelow = swingLow;

      // ── Open interest: CoinGlass, then Coinalyze (converted to USD) ────────
      const openInterestCg = oiRes?.data?.code === '0'
        ? parseFloat(oiRes.data.data?.[0]?.close ?? '')
        : NaN;
      const openInterestOkx = isFinite(okxOIUsd) && okxOIUsd > 0 ? okxOIUsd
        : isFinite(okxOICoins) && okxOICoins > 0 ? okxOICoins * price : NaN;
      const openInterestCoinalyze = (() => {
        const row = Array.isArray(czOIRes) ? czOIRes[0] : null;
        const contracts = typeof row?.value === 'number' ? row.value : NaN;
        return isFinite(contracts) ? contracts * price : NaN;
      })();
      // 0 = unknown (every display already shows "—" for 0).
      const openInterest = isFinite(openInterestCg) ? openInterestCg
        : isFinite(openInterestOkx) ? openInterestOkx
        : isFinite(openInterestCoinalyze) ? openInterestCoinalyze
        : 0;

      // ── Funding rate: CoinGlass, then direct Binance API, then Coinalyze ──
      const fundingRateCg = frRes?.data?.code === '0'
        ? parseFloat(frRes.data.data?.[0]?.close ?? '')
        : NaN;
      const fundingRateDirect = parseFloat(bnFRDirectRes?.lastFundingRate ?? '');
      const fundingRateCoinalyze = (() => {
        const row = Array.isArray(czFRRes) ? czFRRes[0] : null;
        return typeof row?.value === 'number' ? row.value / 100 : NaN;
      })();
      const fundingKnown = [fundingRateCg, fundingRateDirect, fundingRateCoinalyze, okxFR].some((v) => isFinite(v));
      const fundingRate = isFinite(fundingRateCg) ? fundingRateCg
        : isFinite(fundingRateDirect) ? fundingRateDirect
        : isFinite(fundingRateCoinalyze) ? fundingRateCoinalyze
        : isFinite(okxFR) ? okxFR
        : 0;

      const closes = candles.map(c => c.close);
      const rsi = coinglass.calculateRSI(closes);
      const macdData = coinglass.calculateMACD(closes);

      // ── L/S ratio: CoinGlass, then direct Binance API, then Coinalyze,
      // then (only if all three fail) the old funding-rate-derived estimate.
      const lsPoint = lsRes?.data?.code === '0' ? lsRes.data.data?.[0] : null;
      const lsRatioCg = lsPoint
        ? (() => {
            const longPct  = parseFloat(lsPoint.global_account_long_percent  ?? lsPoint.longAccount  ?? '0');
            const shortPct = parseFloat(lsPoint.global_account_short_percent ?? lsPoint.shortAccount ?? '0');
            return shortPct > 0 ? Math.round((longPct / shortPct) * 100) / 100 : NaN;
          })()
        : NaN;
      const lsRatioDirect = (() => {
        const row = Array.isArray(bnLSDirectRes) ? bnLSDirectRes[0] : null;
        const ratio = parseFloat(row?.longShortRatio ?? '');
        return isFinite(ratio) ? Math.round(ratio * 100) / 100 : NaN;
      })();
      const lsRatioCoinalyze = (() => {
        const entry = Array.isArray(czLSRes)
          ? czLSRes.find((s: { symbol?: string }) => s.symbol === `${symbol}_PERP.A`)
          : null;
        const hist = entry?.history;
        const last = Array.isArray(hist) && hist.length ? hist[hist.length - 1] : null;
        return typeof last?.r === 'number' ? Math.round(last.r * 100) / 100 : NaN;
      })();
      const lsKnown = [lsRatioCg, lsRatioDirect, lsRatioCoinalyze].some((v) => isFinite(v));
      const longShortRatio = isFinite(lsRatioCg) ? lsRatioCg
        : isFinite(lsRatioDirect) ? lsRatioDirect
        : isFinite(lsRatioCoinalyze) ? lsRatioCoinalyze
        : (fundingRate >= 0
            ? 1 + Math.min(fundingRate * 200, 0.5)
            : 1 / (1 + Math.min(Math.abs(fundingRate) * 200, 0.5)));

      return {
        price,
        liquidationAbove,
        liquidationBelow,
        openInterest,
        fundingRate,
        longShortRatio,
        // false = no source answered: show "—", not the neutral placeholder.
        fundingAvailable: fundingKnown,
        longShortAvailable: lsKnown,
        rsi,
        macd: macdData.macd,
        macdSignal: macdData.signal,
        cmeGap: computeCMEGap(cmeRes, price),
        timestamp: Date.now(),
      };
    } catch {
      return null;
    }
  },

  // minSpanSec: load enough candles to cover at least this much history
  // (a date range kept across interval changes, e.g. 1 year of 4H candles),
  // capped at MAX_RANGE_CANDLES (fetched in 1000-candle pages).
  /** 1D / 1W / 1M candles over the coin's whole history (price chart). */
  getFullHistoryCandles: (interval: '1day' | '1week' | '1month', coin: CoinSymbol | string = 'BTC'): Promise<CandleDataPoint[]> =>
    fetchFullHistoryCandles(interval, coin),

  getHistoricalCandles: async (interval: TimeInterval, coin: CoinSymbol | string = 'BTC', minSpanSec?: number): Promise<CandleDataPoint[]> => {
    if (interval === 'all') return fetchAllTimeCandles(coin);
    const spec: Record<Exclude<TimeInterval, 'all'>, [string, number, number]> = {
      // [binance interval, default count, seconds per candle]
      '1sec':   ['1s',  1800, 1],
      '1min':   ['1m',  60,   60],
      '5min':   ['5m',  288,  300],
      '15min':  ['15m', 192,  900],
      '30min':  ['30m', 192,  1800],
      '1h':     ['1h',  168,  3600],
      '2h':     ['2h',  168,  7200],
      '4h':     ['4h',  168,  14400],
      '6h':     ['6h',  60,   21600],
      '1day':   ['1d',  90,   86400],
      '1week':  ['1w',  52,   604800],
      '1month': ['1M',  24,   2592000],
    };
    const [bn, def, secs] = spec[interval] ?? ['4h', 168, 14400];
    const need = minSpanSec ? Math.ceil(minSpanSec / secs) + 10 : 0;
    const limit = Math.min(Math.max(def, need), MAX_RANGE_CANDLES);
    return fetchBinanceKlines(coin, bn, limit);
  },

  get24hMinuteCandles: async (coin: CoinSymbol | string = 'BTC', limit = 1440): Promise<CandleDataPoint[]> => {
    return fetchBinanceKlines(coin, '1m', limit);
  },

  getLiveSecondCandle: async (coin: CoinSymbol | string = 'BTC'): Promise<CandleDataPoint | null> => {
    try {
      const res = await bnApi.get('/api/v3/klines', {
        params: { symbol: `${coin}USDT`, interval: '1s', limit: 2 },
      });
      const arr = res.data as (string | number)[][];
      const c = arr[arr.length - 1];
      if (!c) return null;
      return {
        time:   Math.floor((c[0] as number) / 1000),
        open:   parseFloat(c[1] as string),
        high:   parseFloat(c[2] as string),
        low:    parseFloat(c[3] as string),
        close:  parseFloat(c[4] as string),
        volume: parseFloat(c[5] as string),
      };
    } catch {
      return null;
    }
  },

  // Pro Vision's live loop: the newest `limit` candles of any interval,
  // uncached (the regular kline cache would hold them for minutes).
  getLatestCandles: async (coin: CoinSymbol | string, interval: TimeInterval, limit = 2): Promise<CandleDataPoint[]> => {
    const bnMap: Partial<Record<TimeInterval, string>> = {
      '1sec': '1s', '1min': '1m', '5min': '5m', '15min': '15m', '1h': '1h', '4h': '4h',
      '6h': '6h', '1day': '1d', '1week': '1w', '1month': '1M',
    };
    const bn = bnMap[interval];
    if (!bn) return [];
    try {
      const res = await bnApi.get('/api/v3/klines', { params: { symbol: `${coin}USDT`, interval: bn, limit } });
      return (res.data as (string | number)[][]).map((c) => ({
        time: Math.floor((c[0] as number) / 1000),
        open: parseFloat(c[1] as string),
        high: parseFloat(c[2] as string),
        low: parseFloat(c[3] as string),
        close: parseFloat(c[4] as string),
        volume: parseFloat(c[5] as string),
        takerBuyVolume: parseFloat(c[9] as string),
      })).filter((c) => Number.isFinite(c.time) && Number.isFinite(c.close));
    } catch {
      return [];
    }
  },

  getLiveMinuteCandle: async (coin: CoinSymbol | string = 'BTC'): Promise<CandleDataPoint | null> => {
    try {
      const res = await bnApi.get('/api/v3/klines', {
        params: { symbol: `${coin}USDT`, interval: '1m', limit: 2 },
      });
      const arr = res.data as (string | number)[][];
      const c = arr[arr.length - 1];
      if (!c) return null;
      return {
        time:   Math.floor((c[0] as number) / 1000),
        open:   parseFloat(c[1] as string),
        high:   parseFloat(c[2] as string),
        low:    parseFloat(c[3] as string),
        close:  parseFloat(c[4] as string),
        volume: parseFloat(c[5] as string),
      };
    } catch {
      return null;
    }
  },

  /** Current open interest of the coin's USDT perpetual, in USD. OKX first
   *  (public, CORS-enabled, reports USD directly), then Coinalyze (Binance,
   *  base-asset units × price). Cached 60s per coin. NaN if both fail. */
  getOpenInterestUSD: async (coin: CoinSymbol | string, price: number): Promise<number> => {
    const hit = oiCache.get(String(coin));
    if (hit && Date.now() - hit.at < 60_000) return price > 0 ? hit.units * price : NaN;
    const save = (units: number) => { oiCache.set(String(coin), { units, at: Date.now() }); return price > 0 ? units * price : NaN; };
    try {
      const r = await fetch(`https://www.okx.com/api/v5/public/open-interest?instType=SWAP&instId=${coin}-USDT-SWAP`);
      const j = await r.json();
      const row = j?.code === '0' ? j.data?.[0] : null;
      const units = parseFloat(row?.oiCcy ?? '');
      if (isFinite(units) && units > 0) return save(units);
    } catch { /* fall through */ }
    try {
      const r = await fetch(`${COINALYZE_BASE}/v1/open-interest?symbols=${coin}USDT_PERP.A`);
      const j = await r.json();
      const units = Array.isArray(j) && typeof j[0]?.value === 'number' ? j[0].value : NaN;
      if (isFinite(units) && units > 0) return save(units);
    } catch { /* fall through */ }
    return NaN;
  },

  getHeatmapCandles: async (range: HeatmapRange, coin: CoinSymbol | string = 'BTC'): Promise<CandleDataPoint[]> => {
    const { interval, limit } = HEATMAP_RANGE[range];
    return fetchBinanceKlines(coin, interval, limit);
  },

  getIntervalTrends: async (coin: CoinSymbol | string = 'BTC'): Promise<Record<TimeInterval, 'bullish' | 'bearish' | null>> => {
    // Reflect the color of the current (latest) candle for that timeframe,
    // matching what's actually drawn on the chart — not a multi-candle drift.
    const trend = (candles: CandleDataPoint[]): 'bullish' | 'bearish' | null => {
      if (!candles.length) return null;
      const last = candles[candles.length - 1];
      return last.close >= last.open ? 'bullish' : 'bearish';
    };

    const [m1, m5, m15, m1h, m4, m6, m1d, m1w, m1M] = await Promise.all([
      fetchBinanceKlines(coin, '1m',  2),
      fetchBinanceKlines(coin, '5m',  2),
      fetchBinanceKlines(coin, '15m', 2),
      fetchBinanceKlines(coin, '1h',  2),
      fetchBinanceKlines(coin, '4h',  2),
      fetchBinanceKlines(coin, '6h',  2),
      fetchBinanceKlines(coin, '1d',  2),
      fetchBinanceKlines(coin, '1w',  2),
      fetchBinanceKlines(coin, '1M',  2),
    ]);

    return {
      '1min':  trend(m1),
      '5min':  trend(m5),
      '15min': trend(m15),
      '1h':    trend(m1h),
      '4h':    trend(m4),
      '6h':    trend(m6),
      '1day':  trend(m1d),
      '1week': trend(m1w),
      '1month': trend(m1M),
    } as Record<TimeInterval, 'bullish' | 'bearish' | null>;
  },

  getHTFCandles: async (coin: CoinSymbol | string = 'BTC'): Promise<CandleDataPoint[]> => {
    // Full weekly history (Binance BTC starts Aug 2017, ~480 weeks). 260
    // weeks only reached back to late 2021, so the 2020 halving was missing
    // and Cycle Compare silently used the Nov 2021 top as its "2020" start.
    return fetchBinanceKlines(coin, '1w', 600);
  },

  getCandles: async (coin: CoinSymbol | string, interval: string, limit = 100): Promise<CandleDataPoint[]> => {
    return fetchBinanceKlines(coin, interval, limit);
  },

  getMonthlyReturns: async (coin: CoinSymbol | string = 'BTC'): Promise<MonthlyReturn[]> => {
    const cacheKey = `monthly:${coin}`;
    const cached = monthlyCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < 3_600_000) return cached.data;

    // Binance daily klines — covers full history back to Aug 2017 (~3300 days)
    const candles = await fetchBinanceKlines(coin, '1d', 3500);
    if (!candles.length) return [];

    const monthMap = new Map<string, { year: number; month: number; open: number; close: number }>();
    for (const c of candles) {
      const d = new Date(c.time * 1000);
      const year = d.getUTCFullYear();
      const month = d.getUTCMonth();
      const key = `${year}-${month}`;
      const ex = monthMap.get(key);
      if (!ex) monthMap.set(key, { year, month, open: c.open, close: c.close });
      else ex.close = c.close;
    }

    const result: MonthlyReturn[] = Array.from(monthMap.values())
      .sort((a, b) => a.year - b.year || a.month - b.month)
      .map(m => ({ ...m, pct: (m.close / m.open - 1) * 100 }));

    monthlyCache.set(cacheKey, { data: result, fetchedAt: Date.now() });
    return result;
  },

  getExchangeActivity: async (coin: CoinSymbol | string = 'BTC'): Promise<ExchangeActivity[]> => {
    const sym = `${coin}USDT`;

    // 4H price change from Binance Vision (always reliable, open CORS)
    const priceCandles = await fetchBinanceKlines(coin, '4h', 3).catch(() => [] as CandleDataPoint[]);
    const priceChange = priceCandles.length >= 2
      ? ((priceCandles[priceCandles.length - 1].close - priceCandles[priceCandles.length - 2].close)
          / priceCandles[priceCandles.length - 2].close) * 100
      : 0;

    // 0.01% per 8h is the exchanges' default (baseline) funding, not a sign
    // of crowded longs — "buying" only from double that; any clearly
    // negative rate means shorts are paying.
    const classify = (fr: number): ExchangeActivity['signal'] => {
      if (fr > 0.0002)   return 'buying';
      if (fr < -0.00005) return 'selling';
      return 'neutral';
    };

    const fmt = (fr: number): string => {
      const pct = fr * 100;
      return `${pct >= 0 ? '+' : ''}${pct.toFixed(4)}%`;
    };

    // Every source for this exchange failed → marked unavailable, never shown
    // as a real "0.0000% Neutral" reading.
    const mkNeutral = (exchange: string): ExchangeActivity =>
      ({ exchange, fundingRate: 0, fundingPct: '—', priceChange, signal: 'neutral', available: false });

    // First choice: our exchange-funding server function, run in a non-US
    // region so Binance/Bybit (which block US requests) answer — official
    // exchange APIs only. Tries Frankfurt, then Tokyo for anything missing.
    // Each exchange falls back to the older sources below if still missing.
    const fnRates: Record<string, number | null> = {};
    try {
      const { supabase } = await import('./supabase');
      const { FunctionRegion } = await import('@supabase/supabase-js');
      for (const region of [FunctionRegion.EuCentral1, FunctionRegion.ApNortheast1]) {
        const { data } = await supabase.functions.invoke('exchange-funding', { body: { coin }, region });
        const rates = (data as { rates?: Record<string, number | null> } | null)?.rates;
        if (rates) for (const [ex, v] of Object.entries(rates)) if (fnRates[ex] == null && typeof v === 'number') fnRates[ex] = v;
        if (['Binance', 'Bybit', 'OKX', 'Bitget', 'Coinbase'].every((ex) => typeof fnRates[ex] === 'number')) break;
      }
    } catch { /* function not deployed / offline → older sources */ }
    const fromFn = (exchange: string): ExchangeActivity | null => {
      const fr = fnRates[exchange];
      return typeof fr === 'number' ? { exchange, fundingRate: fr, fundingPct: fmt(fr), priceChange, signal: classify(fr), available: true } : null;
    };

    // CoinGlass funding-rate/history: works for Binance on hobbyist plan, try Bybit too
    const parseCgFR = (res: { data?: { code?: string; data?: { close?: string }[] } } | null): number => {
      if (res?.data?.code !== '0') return NaN;
      return parseFloat(res.data.data?.[0]?.close ?? '');
    };

    const [bnRes, bybitCgRes, okxRes, bitgetRes, cbCgRes, cbIntxRes, bnDirectRes, bybitDirectRes, coinalyzeRes] = await Promise.all([
      api.get('futures/funding-rate/history', { params: { symbol: sym, interval: '8h', limit: 1, exchange: 'Binance' } }).catch(() => null),
      api.get('futures/funding-rate/history', { params: { symbol: sym, interval: '8h', limit: 1, exchange: 'Bybit' }   }).catch(() => null),
      fetch(`${OKX_BASE}/api/v5/public/funding-rate?instId=${coin}-USDT-SWAP`).then(r => r.json()).catch(() => null),
      fetch(`https://api.bitget.com/api/v2/mix/market/current-fund-rate?symbol=${sym}&productType=USDT-FUTURES`).then(r => r.json()).catch(() => null),
      api.get('futures/funding-rate/history', { params: { symbol: sym, interval: '8h', limit: 1, exchange: 'Coinbase' } }).catch(() => null),
      fetch(`/coinbase-api/api/v1/instruments/${coin}-PERP/quote`).then(r => r.json()).catch(() => null),
      // Direct-exchange fallbacks (/bnf-api, /bybit-api proxy through our own
      // infra) for when CoinGlass's plan blocks funding-rate/history — this
      // endpoint currently 401s ("Upgrade plan") for every exchange it's
      // asked for, so without these, Binance/Bybit silently rendered as a
      // fake "0.0000% Neutral" instead of failing loudly or falling back.
      // Binance direct disabled (451 "restricted location") — Coinalyze below.
      Promise.resolve<{ lastFundingRate?: string } | null>(null),
      fetch(`/bybit-api/v5/market/tickers?category=linear&symbol=${sym}`).then(r => r.json()).catch(() => null),
      // Coinalyze: neutral aggregator, not region-restricted the way Binance/
      // Bybit's own APIs are (they block US-based requests, which is what
      // this app's hosting currently is) — last-resort fallback so Binance/
      // Bybit still show real data instead of a fake neutral placeholder.
      fetch(`${COINALYZE_BASE}/v1/funding-rate?symbols=${sym}_PERP.A,${sym}.6`).then(r => r.json()).catch(() => null),
    ]);

    // Coinalyze's `value` is already a percentage (e.g. 0.0094 means
    // 0.0094%), unlike every other source here which returns a raw fraction
    // (e.g. Binance's 0.0001 means 0.01%) — divide by 100 to match.
    const coinalyzeMap = new Map<string, number>();
    if (Array.isArray(coinalyzeRes)) {
      for (const row of coinalyzeRes) {
        if (typeof row?.symbol === 'string' && typeof row?.value === 'number') {
          coinalyzeMap.set(row.symbol, row.value / 100);
        }
      }
    }

    // ── Binance: CoinGlass, then direct Binance API, then Coinalyze ─────────
    let binance = mkNeutral('Binance');
    const bnFRcg = parseCgFR(bnRes);
    const bnFRdirect = parseFloat(bnDirectRes?.lastFundingRate ?? '');
    const bnFRcoinalyze = coinalyzeMap.get(`${sym}_PERP.A`) ?? NaN;
    const bnFR = isFinite(bnFRcg) ? bnFRcg : isFinite(bnFRdirect) ? bnFRdirect : bnFRcoinalyze;
    if (isFinite(bnFR)) binance = { exchange: 'Binance', fundingRate: bnFR, fundingPct: fmt(bnFR), priceChange, signal: classify(bnFR), available: true };

    // ── Bybit: CoinGlass, then direct Bybit v5 API, then Coinalyze ───────────
    let bybit = mkNeutral('Bybit');
    const bybitFRcg = parseCgFR(bybitCgRes);
    const bybitFRdirect = parseFloat(bybitDirectRes?.result?.list?.[0]?.fundingRate ?? '');
    const bybitFRcoinalyze = coinalyzeMap.get(`${sym}.6`) ?? NaN;
    const bybitFR = isFinite(bybitFRcg) ? bybitFRcg : isFinite(bybitFRdirect) ? bybitFRdirect : bybitFRcoinalyze;
    if (isFinite(bybitFR)) bybit = { exchange: 'Bybit', fundingRate: bybitFR, fundingPct: fmt(bybitFR), priceChange, signal: classify(bybitFR), available: true };

    // ── OKX via /okx-api proxy ───────────────────────────────────────────────
    let okx = mkNeutral('OKX');
    const okxFR = parseFloat(okxRes?.data?.[0]?.fundingRate ?? '');
    if (isFinite(okxFR)) okx = { exchange: 'OKX', fundingRate: okxFR, fundingPct: fmt(okxFR), priceChange, signal: classify(okxFR), available: true };

    // ── Bitget direct (data may be object or array) ──────────────────────────
    let bitget = mkNeutral('Bitget');
    const bgData = bitgetRes?.data;
    const bitgetFR = parseFloat(
      (Array.isArray(bgData) ? bgData[0]?.fundingRate : bgData?.fundingRate) ?? ''
    );
    if (isFinite(bitgetFR)) bitget = { exchange: 'Bitget', fundingRate: bitgetFR, fundingPct: fmt(bitgetFR), priceChange, signal: classify(bitgetFR), available: true };

    // ── Coinbase: CoinGlass first, fallback to INTX instrument endpoint ──────
    let coinbase = mkNeutral('Coinbase');
    const cbFRcg = parseCgFR(cbCgRes);
    const cbFRintx = parseFloat(cbIntxRes?.predicted_funding ?? cbIntxRes?.funding_rate ?? '');
    const cbFR = isFinite(cbFRcg) ? cbFRcg : cbFRintx;
    if (isFinite(cbFR)) coinbase = { exchange: 'Coinbase', fundingRate: cbFR, fundingPct: fmt(cbFR), priceChange, signal: classify(cbFR), available: true };

    // The server function's direct-from-exchange readings win when present.
    return [
      fromFn('Binance') ?? binance,
      fromFn('Bybit') ?? bybit,
      fromFn('OKX') ?? okx,
      fromFn('Bitget') ?? bitget,
      fromFn('Coinbase') ?? coinbase,
    ];
  },

  getHistoricalPrices: async (interval: TimeInterval): Promise<PriceDataPoint[]> => {
    try {
      const candles = await coinglass.getHistoricalCandles(interval, 'BTC');
      return candles.map(c => {
        const date = new Date(c.time * 1000);
        let timeString = '';
        if (interval === '1min' || interval === '4h' || interval === '6h') {
          timeString = date.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
        } else {
          timeString = date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
        }
        return { timestamp: c.time * 1000, price: c.close, time: timeString };
      });
    } catch {
      return [];
    }
  },
};

export interface MonthlyReturn {
  year: number;
  month: number;
  open: number;
  close: number;
  pct: number;
}

const monthlyCache = new Map<string, { data: MonthlyReturn[]; fetchedAt: number }>();

// ── Trader Position Data ──────────────────────────────────────────────────────

export interface LSRatioPoint {
  time: number;
  longRatio: number;   // 0–1
  shortRatio: number;  // 0–1
}

export interface PositionData {
  retail: LSRatioPoint[];
  smartMoney: LSRatioPoint[];
}

// Retail (all accounts) and top-trader long/short — from OKX's free public
// stats (the CoinGlass endpoints this used need a higher plan and always
// came back empty, so both rows showed "—"). OKX gives a long/short ratio
// r per period; long share = r / (1 + r). Always via our /okx-api proxy:
// OKX's rubik endpoints send no CORS header, so the app can't call direct.
export async function getPositionData(coin: CoinSymbol | string = 'BTC', interval = '4h', limit = 180): Promise<PositionData> {
  const ccy = String(coin).toUpperCase();
  const base = `${SITE}/okx-api/api/v5/rubik/stat/contracts`;
  // All-accounts supports 5m / 1H / 1D; top traders also support 4H.
  const iv = interval.toLowerCase();
  const retailPeriod = iv === '1d' ? '1D' : iv === '5m' ? '5m' : '1H';
  const topPeriod = iv === '1d' ? '1D' : iv === '4h' ? '4H' : iv === '5m' ? '5m' : '1H';
  const get = async (url: string): Promise<LSRatioPoint[]> => {
    try {
      const j = await fetch(url).then((r) => r.json());
      const rows: string[][] = Array.isArray(j?.data) ? j.data : [];
      return rows
        .map(([ts, r]) => {
          const ratio = parseFloat(r);
          if (!isFinite(ratio) || ratio <= 0) return null;
          const longRatio = ratio / (1 + ratio);
          return { time: Math.floor(Number(ts) / 1000), longRatio, shortRatio: 1 - longRatio };
        })
        .filter((p): p is LSRatioPoint => !!p)
        .reverse()            // OKX sends newest first
        .slice(-limit);
    } catch { return []; }
  };
  const [retail, smartMoney] = await Promise.all([
    get(`${base}/long-short-account-ratio?ccy=${ccy}&period=${retailPeriod}`),
    get(`${base}/long-short-account-ratio-contract-top-trader?instId=${ccy}-USDT-SWAP&period=${topPeriod}`),
  ]);
  return { retail, smartMoney };
}

export interface LSExchangeSnapshot {
  exchange: string;
  longPct: number;
  shortPct: number;
  ratio: number;
  type: 'global' | 'top';
}

const LS_EXCHANGES = ['Binance', 'Bybit', 'OKX', 'Bitget'] as const;

// ── Taker buy/sell volume ────────────────────────────────────────────────────

export interface TakerVolData {
  buyVolUsd: number;
  sellVolUsd: number;
  buyRatio: number;   // 0–1
  sellRatio: number;  // 0–1
}

export async function getTakerBuySellVol(
  coin: CoinSymbol | string = 'BTC',
  interval = '4h',
  limit = 1,
  exchange = 'Binance',
): Promise<TakerVolData | null> {
  const symbol = toCgSymbol(coin);
  try {
    const res = await api.get('futures/taker-buy-sell-volume/history', {
      params: { symbol, interval, limit, exchange },
    });
    if (res.data?.code !== '0' || !res.data.data?.length) return null;
    const d = res.data.data[0];
    const buy  = parseFloat(d.buyVol ?? d.buy_vol ?? d.buyVolUsd  ?? d.longVol  ?? '0');
    const sell = parseFloat(d.sellVol ?? d.sell_vol ?? d.sellVolUsd ?? d.shortVol ?? '0');
    const total = buy + sell;
    if (!total) return null;
    return { buyVolUsd: buy, sellVolUsd: sell, buyRatio: buy / total, sellRatio: sell / total };
  } catch { return null; }
}

export interface TakerVolHistory {
  time: number;
  buyVolUsd: number;
  sellVolUsd: number;
  ratio: number; // buy/sell
}

export async function getTakerBuySellHistory(
  coin: CoinSymbol | string = 'BTC',
  interval = '4h',
  limit = 180,
  exchange = 'Binance',
): Promise<TakerVolHistory[]> {
  const symbol = toCgSymbol(coin);
  try {
    const res = await api.get('futures/taker-buy-sell-volume/history', {
      params: { symbol, interval, limit, exchange },
    });
    if (res.data?.code !== '0') return [];
    return (res.data.data ?? []).map((d: Record<string, string>) => {
      const buy  = parseFloat(d.buyVol ?? d.buy_vol ?? d.buyVolUsd  ?? '0');
      const sell = parseFloat(d.sellVol ?? d.sell_vol ?? d.sellVolUsd ?? '0');
      return {
        time: Math.floor(Number(d.time ?? d.createTime) / 1000),
        buyVolUsd: buy,
        sellVolUsd: sell,
        ratio: sell > 0 ? buy / sell : 1,
      };
    });
  } catch { return []; }
}

// ── Per-exchange L/S breakdown ───────────────────────────────────────────────

export interface ExchangeRatioRow {
  longPct: number;
  shortPct: number;
  ratio: number;
}

export interface ExchangeLSData {
  exchange: string;
  retail: ExchangeRatioRow | null;
  whaleAccount: ExchangeRatioRow | null;
  whalePosition: ExchangeRatioRow | null;
}

const LS_BREAKDOWN_EXCHANGES = ['Binance', 'OKX', 'Bybit'] as const;

export async function getExchangeLSData(coin: CoinSymbol | string = 'BTC'): Promise<ExchangeLSData[]> {
  const symbol = toCgSymbol(coin);
  const params = (exchange: string) => ({ symbol, interval: '4h', limit: 1, exchange });

  const all = await Promise.all(
    LS_BREAKDOWN_EXCHANGES.flatMap(exchange => [
      api.get('futures/global-long-short-account-ratio/history',  { params: params(exchange) }).catch(() => null),
      api.get('futures/top-long-short-account-ratio/history',     { params: params(exchange) }).catch(() => null),
      api.get('futures/top-long-short-position-ratio/history',    { params: params(exchange) }).catch(() => null),
    ])
  );

  const parseRow = (res: typeof all[0], lKey: string, sKey: string): ExchangeRatioRow | null => {
    if (res?.data?.code !== '0') return null;
    const d = res.data.data?.[0];
    if (!d) return null;
    const longPct  = parseFloat(d[lKey] ?? '0');
    const shortPct = parseFloat(d[sKey] ?? '0');
    if (!longPct && !shortPct) return null;
    return { longPct, shortPct, ratio: shortPct > 0 ? longPct / shortPct : 1 };
  };

  return LS_BREAKDOWN_EXCHANGES.map((exchange, i) => ({
    exchange,
    retail:       parseRow(all[i * 3],     'global_account_long_percent', 'global_account_short_percent'),
    whaleAccount: parseRow(all[i * 3 + 1], 'top_account_long_percent',   'top_account_short_percent'),
    whalePosition:parseRow(all[i * 3 + 2], 'top_position_long_percent',  'top_position_short_percent'),
  }));
}

export async function getLSRatioByExchange(coin: CoinSymbol | string = 'BTC'): Promise<LSExchangeSnapshot[]> {
  const symbol = toCgSymbol(coin);

  const requests = LS_EXCHANGES.flatMap(exchange => [
    api.get('futures/global-long-short-account-ratio/history', {
      params: { symbol, interval: '4h', limit: 1, exchange },
    }).catch(() => null),
    api.get('futures/top-long-short-account-ratio/history', {
      params: { symbol, interval: '4h', limit: 1, exchange },
    }).catch(() => null),
  ]);

  const results = await Promise.all(requests);
  const snapshots: LSExchangeSnapshot[] = [];

  LS_EXCHANGES.forEach((exchange, i) => {
    const globalRes = results[i * 2];
    const topRes    = results[i * 2 + 1];

    const parseSnap = (res: typeof globalRes, type: 'global' | 'top', lKey: string, sKey: string) => {
      if (res?.data?.code !== '0') return;
      const d = res.data.data?.[0];
      if (!d) return;
      const longPct  = parseFloat(d[lKey] ?? '0');
      const shortPct = parseFloat(d[sKey] ?? '0');
      if (!longPct && !shortPct) return;
      snapshots.push({ exchange, longPct, shortPct, ratio: shortPct > 0 ? longPct / shortPct : 1, type });
    };

    parseSnap(globalRes, 'global', 'global_account_long_percent', 'global_account_short_percent');
    parseSnap(topRes,    'top',    'top_account_long_percent',    'top_account_short_percent');
  });

  return snapshots;
}

/** Binance public klines (no CoinGlass) — reachable from the browser. */
export async function getBinanceCandles(coin: CoinSymbol | string, interval: string, limit: number): Promise<CandleDataPoint[]> {
  return fetchBinanceKlines(coin, interval, limit);
}

export async function getPriceCandles(
  coin: CoinSymbol | string,
  interval: string,
  limit: number,
): Promise<CandleDataPoint[]> {
  return fetchPriceCandles(coin, interval, limit);
}

// ── Per-exchange taker buy/sell volume table ─────────────────────────────────

export interface ExchangeTakerRow {
  exchange: string;
  longPct: number;
  shortPct: number;
  longVolUsd: number;
  shortVolUsd: number;
}

const TAKER_EXCHANGE_LIST = [
  'Binance', 'OKX', 'Bybit', 'Bitget', 'Gate', 'KuCoin', 'BingX', 'MEXC',
] as const;

export async function getAllExchangeTakerVol(
  coin: CoinSymbol | string = 'BTC',
  interval = '4h',
): Promise<ExchangeTakerRow[]> {
  const symbol = toCgSymbol(coin);

  const results = await Promise.allSettled(
    TAKER_EXCHANGE_LIST.map(exchange =>
      api.get('futures/taker-buy-sell-volume/history', {
        params: { symbol, interval, limit: 1, exchange },
      }).catch(() => null)
    )
  );

  const rows: ExchangeTakerRow[] = [];
  TAKER_EXCHANGE_LIST.forEach((exchange, i) => {
    const res = results[i].status === 'fulfilled' ? results[i].value : null;
    if (res?.data?.code !== '0' || !res.data.data?.length) return;
    const d   = res.data.data[0] as Record<string, string>;
    const buy  = parseFloat(d.buyVol  ?? d.buy_vol  ?? d.buyVolUsd  ?? d.longVol  ?? '0');
    const sell = parseFloat(d.sellVol ?? d.sell_vol ?? d.sellVolUsd ?? d.shortVol ?? '0');
    const total = buy + sell;
    if (!total) return;
    rows.push({
      exchange,
      longPct:     (buy  / total) * 100,
      shortPct:    (sell / total) * 100,
      longVolUsd:   buy,
      shortVolUsd:  sell,
    });
  });

  return rows;
}

// ── Large trades from Binance futures (public, CORS-friendly via CDN) ─────────

export interface LargeTradeItem {
  pair: string;
  price: number;
  valueUsd: number;
  isBuy: boolean;
  time: number; // unix ms
}

export async function getRecentLargeTrades(
  coin: CoinSymbol | string = 'BTC',
  minValueUsd = 50_000,
): Promise<LargeTradeItem[]> {
  // Binance futures aggTrades via CORS-open CDN mirror
  const symbol = `${coin}USDT`;
  try {
    const res = await bnApi.get('/api/v3/aggTrades', {
      params: { symbol, limit: 500 },
    });
    const raw = res.data as { p: string; q: string; T: number; m: boolean }[];
    return raw
      .map(t => ({
        pair:     symbol,
        price:    parseFloat(t.p),
        valueUsd: parseFloat(t.p) * parseFloat(t.q),
        isBuy:    !t.m,   // m = buyer is market maker → !m means taker bought
        time:     t.T,
      }))
      .filter(t => t.valueUsd >= minValueUsd)
      .reverse()
      .slice(0, 30);
  } catch {
    return [];
  }
}

// ── Price + L/S Ratio history (for dual-axis chart) ─────────────────────────

export interface PriceLSPoint {
  time: number;
  price: number;
  lsRatio: number;  // longPct / shortPct
}

export async function getPriceLSHistory(
  coin: CoinSymbol | string = 'BTC',
  interval = '4h',
  limit = 90,
): Promise<PriceLSPoint[]> {
  const symbol = toCgSymbol(coin);
  const bnInterval = interval === '1d' ? '1d' : interval === '1h' ? '1h' : '4h';

  const [lsRes, priceCandles] = await Promise.all([
    api.get('futures/global-long-short-account-ratio/history', {
      params: { symbol, interval, limit, exchange: 'Binance' },
    }).catch(() => null),
    fetchBinanceKlines(coin, bnInterval, limit),
  ]);

  if (!priceCandles.length) return [];

  const priceMap = new Map(priceCandles.map(c => [c.time, c.close]));

  if (lsRes?.data?.code !== '0' || !lsRes.data.data?.length) {
    return priceCandles.map(c => ({ time: c.time, price: c.close, lsRatio: 1 }));
  }

  const points: PriceLSPoint[] = [];
  const pTimes = priceCandles.map(c => c.time);

  for (const d of (lsRes.data.data as Record<string, string>[])) {
    const t = Math.floor(Number(d.time) / 1000);
    const longPct  = parseFloat(d.global_account_long_percent  ?? '50');
    const shortPct = parseFloat(d.global_account_short_percent ?? '50');
    const lsRatio  = shortPct > 0 ? longPct / shortPct : 1;

    // nearest price timestamp
    const nearest = pTimes.reduce((best, pt) =>
      Math.abs(pt - t) < Math.abs(best - t) ? pt : best, pTimes[0]);
    const price = priceMap.get(nearest);
    if (price) points.push({ time: t, price, lsRatio });
  }

  return points.sort((a, b) => a.time - b.time);
}

// ── Funding rates for every coin, from Binance / Bybit / Bitget / Coinbase ──
// One call to the exchange-funding server function in "all" mode (one bulk
// request per exchange, run outside the US so Binance/Bybit answer; cached
// 30s there). OKX has no bulk endpoint — callers fetch it per coin directly.
export type FundingExchange = "Binance" | "Bybit" | "OKX" | "Bitget" | "Coinbase";
export const FUNDING_EXCHANGES: FundingExchange[] = ["Binance", "Bybit", "OKX", "Bitget", "Coinbase"];

export async function getAllExchangeFunding(): Promise<Record<string, Partial<Record<FundingExchange, number>>>> {
  try {
    const { supabase } = await import('./supabase');
    const { FunctionRegion } = await import('@supabase/supabase-js');
    let best: Record<string, Partial<Record<FundingExchange, number>>> = {};
    for (const region of [FunctionRegion.EuCentral1, FunctionRegion.ApNortheast1]) {
      const { data } = await supabase.functions.invoke('exchange-funding', { body: { all: true }, region });
      const all = (data as { all?: Record<string, Partial<Record<FundingExchange, number>>> } | null)?.all;
      if (all && Object.keys(all).length > Object.keys(best).length) best = all;
      // Binance answered → this region is fine.
      if (best.BTC?.Binance != null) break;
    }
    return best;
  } catch {
    return {};
  }
}

// ── Long/short bundle from exchanges' own APIs (long-short server function) ──
// CoinGlass's long/short + taker endpoints aren't on our plan (they all fail),
// so the Positions page reads Binance / OKX / Bybit / Bitget / Gate directly
// through our `long-short` function, run outside the US so Binance futures
// and Bybit answer.

export interface LongShortBundle {
  ratios: Record<string, { retail: ExchangeRatioRow | null; whaleAccount: ExchangeRatioRow | null; whalePosition: ExchangeRatioRow | null }>;
  taker: { exchange: string; buyUsd: number; sellUsd: number }[];
  history: { time: number; ratio: number }[];
  historySource: string | null;
  multi?: Record<string, { longPct: number; shortPct: number }>;
}

export async function getLongShortBundle(
  coin: CoinSymbol | string,
  hours: 1 | 4 | 12 | 24,
  period: '1h' | '4h' | '12h' | '1d',
  historyLimit: number,
  coins?: string[],
): Promise<LongShortBundle | null> {
  const score = (b: LongShortBundle | null) =>
    !b ? -1 : Object.values(b.ratios).reduce((s, r) => s + [r.retail, r.whaleAccount, r.whalePosition].filter(Boolean).length, 0) + b.taker.length;
  try {
    const { supabase } = await import('./supabase');
    const { FunctionRegion } = await import('@supabase/supabase-js');
    let best: LongShortBundle | null = null;
    // Frankfurt first; Tokyo if Binance (the main source) didn't answer.
    for (const region of [FunctionRegion.EuCentral1, FunctionRegion.ApNortheast1]) {
      const { data } = await supabase.functions.invoke('long-short', {
        body: { coin: String(coin).toUpperCase(), hours, period, historyLimit, coins }, region,
      });
      const b = (data && typeof data === 'object' && 'ratios' in data) ? data as LongShortBundle : null;
      if (score(b) > score(best)) best = b;
      if (best?.ratios?.Binance?.retail) break;
    }
    return best;
  } catch {
    return null;
  }
}

// ── Multi-coin L/S snapshot (for futures table) ──────────────────────────────

export interface CoinLSSnapshot {
  coin: string;
  name: string;
  price: number;
  change24h: number;
  longPct: number;
  shortPct: number;
  lsRatio: number;
}

/** Prices from Binance + long/short from `lsMap` (exchange data). Coins
 *  without real long/short data are left out — never shown as a fake 50/50. */
export async function getMultiCoinLSSnapshot(
  coins: readonly { symbol: string; name: string }[],
  lsMap: Record<string, { longPct: number; shortPct: number }>,
): Promise<CoinLSSnapshot[]> {
  // Binance 24h ticker — all coins in one request
  const symbols = JSON.stringify(coins.map(c => `${c.symbol}USDT`));
  const tickerRes = await bnApi.get('/api/v3/ticker/24hr', { params: { symbols } }).catch(() => null);

  const priceMap = new Map<string, { price: number; change: number }>();
  if (Array.isArray(tickerRes?.data)) {
    for (const t of tickerRes.data as { symbol: string; lastPrice: string; priceChangePercent: string }[]) {
      const sym = t.symbol.replace('USDT', '');
      priceMap.set(sym, {
        price:  parseFloat(t.lastPrice ?? '0'),
        change: parseFloat(t.priceChangePercent ?? '0'),
      });
    }
  }

  return coins.flatMap((c) => {
    const ls = lsMap[c.symbol];
    const pd = priceMap.get(c.symbol);
    if (!ls || !pd) return [];
    return [{
      coin:      c.symbol,
      name:      c.name,
      price:     pd.price,
      change24h: pd.change,
      longPct:   ls.longPct,
      shortPct:  ls.shortPct,
      lsRatio:   ls.shortPct > 0 ? ls.longPct / ls.shortPct : 1,
    }];
  });
}

// ── Macro context for forecast ────────────────────────────────────────────────

export interface MacroContextData {
  btcDominance:   number | null;   // e.g. 54.2 (%)
  fundingRate:    number | null;   // raw 8h rate, e.g. 0.0001
  oiDelta:        number | null;   // % OI change last period
  marketStructure: "uptrend" | "downtrend" | "ranging" | null;
}

export async function getMacroContext(coin: CoinSymbol | string = 'BTC'): Promise<MacroContextData> {
  const sym = toCgSymbol(coin);
  const oiFrom = Math.floor(Date.now() / 1000) - 43200; // 12h back, comfortably covers two 4h buckets
  const oiTo   = Math.floor(Date.now() / 1000);

  const [dominanceRes, fundingRes, oiRes, dailyRes, coinalyzeOIRes] = await Promise.allSettled([
    getGlobal(),
    api.get('futures/funding-rate/history',  { params: { symbol: sym, interval: '8h', limit: 2,  exchange: 'Binance' } }),
    api.get('futures/open-interest/history', { params: { symbol: sym, interval: '4h', limit: 3,  exchange: 'Binance' } }),
    fetchBinanceKlines(coin, '1d', 60),
    // Coinalyze fallback for when CoinGlass's plan blocks
    // open-interest/history — same source as getAllBTCData's OI fallback.
    // Binance Futures direct (fapi.binance.com) is geo-blocked from this
    // app's hosting region entirely, so that's not an option here.
    fetch(`${COINALYZE_BASE}/v1/open-interest-history?symbols=${sym}_PERP.A&interval=4hour&from=${oiFrom}&to=${oiTo}`).then(r => r.json()),
  ]);

  // BTC Dominance
  let btcDominance: number | null = null;
  if (dominanceRes.status === 'fulfilled') {
    const raw = dominanceRes.value?.market_cap_percentage?.btc;
    if (raw != null) btcDominance = Math.round(raw * 10) / 10;
  }

  // Funding rate (latest)
  let fundingRate: number | null = null;
  if (fundingRes.status === 'fulfilled' && fundingRes.value?.data?.code === '0') {
    const d = fundingRes.value.data.data ?? [];
    if (d.length) fundingRate = parseFloat(d[0]?.close ?? '');
    if (!isFinite(fundingRate!)) fundingRate = null;
  }

  // OI delta (% change between latest two points) — CoinGlass, then Coinalyze
  // fallback for when CoinGlass's plan blocks this endpoint. % change is
  // unit-agnostic, so Coinalyze's base-asset (BTC) values work fine here
  // without converting to USD.
  let oiDelta: number | null = null;
  if (oiRes.status === 'fulfilled' && oiRes.value?.data?.code === '0') {
    const d = oiRes.value.data.data ?? [];
    if (d.length >= 2) {
      const curr = parseFloat(d[0]?.close ?? '0');
      const prev = parseFloat(d[1]?.close ?? '0');
      if (prev > 0) oiDelta = Math.round(((curr - prev) / prev) * 10000) / 100;
    }
  }
  if (oiDelta === null && coinalyzeOIRes.status === 'fulfilled' && Array.isArray(coinalyzeOIRes.value)) {
    const entry = coinalyzeOIRes.value.find((s: { symbol?: string }) => s.symbol === `${sym}_PERP.A`);
    const hist = entry?.history;
    if (Array.isArray(hist) && hist.length >= 2) {
      const prev = hist[hist.length - 2]?.c;
      const curr = hist[hist.length - 1]?.c;
      if (typeof prev === 'number' && prev > 0 && typeof curr === 'number') {
        oiDelta = Math.round(((curr - prev) / prev) * 10000) / 100;
      }
    }
  }

  // Market structure from daily EMA20 vs EMA50
  let marketStructure: MacroContextData['marketStructure'] = null;
  if (dailyRes.status === 'fulfilled' && dailyRes.value.length >= 50) {
    const closes = dailyRes.value.map(c => c.close);
    const ema20arr = closes.map((_, i) => {
      if (i < 19) return NaN;
      const k = 2 / 21;
      let e = closes.slice(0, 20).reduce((s, v) => s + v, 0) / 20;
      for (let j = 20; j <= i; j++) e = closes[j] * k + e * (1 - k);
      return e;
    });
    const ema50arr = closes.map((_, i) => {
      if (i < 49) return NaN;
      const k = 2 / 51;
      let e = closes.slice(0, 50).reduce((s, v) => s + v, 0) / 50;
      for (let j = 50; j <= i; j++) e = closes[j] * k + e * (1 - k);
      return e;
    });
    const lastClose = closes[closes.length - 1];
    const e20 = ema20arr[ema20arr.length - 1];
    const e50 = ema50arr[ema50arr.length - 1];
    if (!isNaN(e20) && !isNaN(e50)) {
      if (lastClose > e20 && e20 > e50)       marketStructure = 'uptrend';
      else if (lastClose < e20 && e20 < e50)  marketStructure = 'downtrend';
      else                                     marketStructure = 'ranging';
    }
  }

  return { btcDominance, fundingRate, oiDelta, marketStructure };
}

export function clearCandleCache(): void {
  // Expire all entries so the next fetch triggers a fresh request,
  // but keep the stale data in place so a 429 response can fall back to it.
  for (const [key, entry] of candleCache) {
    candleCache.set(key, { ...entry, fetchedAt: 0 });
  }
  candleInFlight.clear();
}

// ── Market caps (CoinPaprika top-250 list, shared cache in marketData.ts) ─────

let marketCapCache: Map<string, number> | null = null;
let change24hCache: Map<string, number> | null = null;
let price24hCache: Map<string, number> | null = null;
let marketCapFetchedAt = 0;
const MARKET_CAP_TTL = 5 * 60 * 1000; // 5 min

interface MarketListCoin {
  id?: string;
  symbol: string;
  name?: string;
  image?: string;
  market_cap: number;
  total_volume?: number;
  current_price: number;
  price_change_percentage_24h: number;
}
let marketsRawCache: MarketListCoin[] | null = null;

export interface TopMarketCoin { symbol: string; name: string; image: string | null; marketCap: number; volume24h: number; price: number; change24h: number }

const toTopCoin = (c: MarketListCoin): TopMarketCoin => ({
  symbol: c.symbol.toUpperCase(),
  name: c.name ?? c.symbol.toUpperCase(),
  image: c.image ?? null,
  marketCap: c.market_cap ?? 0,
  volume24h: c.total_volume ?? 0,
  price: c.current_price ?? 0,
  change24h: c.price_change_percentage_24h ?? 0,
});

/** Top coins by market cap, skipping `skip` symbols. Uses the same 5-min cache. */
export async function fetchTopMarketCoins(count: number, skip: Set<string> = new Set()): Promise<TopMarketCoin[]> {
  if (!marketsRawCache || Date.now() - marketCapFetchedAt >= MARKET_CAP_TTL) {
    try { populateMarketCaches(await fetchMarketList()); } catch { /* use what we have */ }
  }
  return (marketsRawCache ?? [])
    .filter((c) => !skip.has(c.symbol.toUpperCase()))
    .slice(0, count)
    .map(toTopCoin);
}

/** Biggest 24h gainers among the top 100 by market cap (same cache). */
export async function fetchTopGainers(count: number, skip: Set<string> = new Set()): Promise<TopMarketCoin[]> {
  if (!marketsRawCache || Date.now() - marketCapFetchedAt >= MARKET_CAP_TTL) {
    try { populateMarketCaches(await fetchMarketList()); } catch { /* use what we have */ }
  }
  return (marketsRawCache ?? [])
    .slice(0, 100)
    .filter((c) => !skip.has(c.symbol.toUpperCase()) && (c.price_change_percentage_24h ?? 0) > 0)
    .sort((a, b) => (b.price_change_percentage_24h ?? 0) - (a.price_change_percentage_24h ?? 0))
    .slice(0, count)
    .map(toTopCoin);
}

async function fetchMarketList(): Promise<MarketListCoin[]> {
  return getMarkets();
}

function populateMarketCaches(data: MarketListCoin[]) {
  if (Array.isArray(data)) marketsRawCache = data;
  const capMap = new Map<string, number>();
  const chgMap = new Map<string, number>();
  const priceMap = new Map<string, number>();
  for (const coin of data) {
    const sym = coin.symbol.toUpperCase();
    if (capMap.has(sym)) continue; // same ticker, lower-ranked coin
    capMap.set(sym, coin.market_cap);
    chgMap.set(sym, coin.price_change_percentage_24h ?? 0);
    priceMap.set(sym, coin.current_price ?? 0);
  }
  marketCapCache = capMap;
  change24hCache = chgMap;
  price24hCache  = priceMap;
  marketCapFetchedAt = Date.now();
}

export async function fetchCoinMarketCaps(): Promise<Map<string, number>> {
  if (marketCapCache && Date.now() - marketCapFetchedAt < MARKET_CAP_TTL) {
    return marketCapCache;
  }
  try {
    populateMarketCaches(await fetchMarketList());
    return marketCapCache!;
  } catch {
    return marketCapCache ?? new Map();
  }
}

export interface CoinSnapshot { change: number; price: number; }

export async function fetchCoinChanges24h(): Promise<Map<string, CoinSnapshot>> {
  if (change24hCache && Date.now() - marketCapFetchedAt < MARKET_CAP_TTL) {
    const map = new Map<string, CoinSnapshot>();
    change24hCache.forEach((chg, sym) => map.set(sym, { change: chg, price: price24hCache?.get(sym) ?? 0 }));
    return map;
  }
  try {
    populateMarketCaches(await fetchMarketList());
    const map = new Map<string, CoinSnapshot>();
    change24hCache!.forEach((chg, sym) => map.set(sym, { change: chg, price: price24hCache?.get(sym) ?? 0 }));
    return map;
  } catch {
    return new Map();
  }
}

// ── 24h High/Low from Binance ticker ─────────────────────────────────────────

export interface Ticker24h { high: number; low: number; change: number; price: number; quoteVolume?: number; }

let ticker24hCache: Map<string, Ticker24h> | null = null;
let ticker24hFetchedAt = 0;
const TICKER_TTL = 60 * 1000; // 1 min

export async function fetchCoin24hTickers(
  coins: readonly { symbol: string }[],
): Promise<Map<string, Ticker24h>> {
  if (ticker24hCache && Date.now() - ticker24hFetchedAt < TICKER_TTL) {
    return ticker24hCache;
  }
  // Chunked requests, not one giant batch — two reasons, both worse now
  // that COINS has 257+ entries instead of ~70. (1) Binance does NOT
  // silently skip symbols that don't exist in a multi-symbol request — a
  // single invalid one 400s the WHOLE batch, zeroing out every coin's
  // price at once (HYPE/GRASS, excluded below, were already a known case
  // of this at the smaller list size; a single bad symbol anywhere in a
  // much longer list is a real risk now). Chunking contains that failure
  // to just the one chunk instead of losing everything. (2) a single
  // request for 257 symbols runs several KB of encoded query string —
  // exactly the shape of request that was failing specifically on iOS
  // native (data-api.binance.vision called directly there, no Vercel
  // proxy/retry layer in front of it — see BN_BASE above), even though
  // the same data loads fine from a browser through the proxy.
  const NO_BINANCE_SPOT = new Set(['HYPE', 'GRASS']);
  const symbols = coins.filter(c => !NO_BINANCE_SPOT.has(c.symbol)).map(c => `${c.symbol}USDT`);
  const CHUNK_SIZE = 60;
  const chunks: string[][] = [];
  for (let i = 0; i < symbols.length; i += CHUNK_SIZE) chunks.push(symbols.slice(i, i + CHUNK_SIZE));

  const map = new Map<string, Ticker24h>();
  const results = await Promise.allSettled(
    chunks.map(chunk => bnApi.get('/api/v3/ticker/24hr', { params: { symbols: JSON.stringify(chunk) } })),
  );
  for (const result of results) {
    if (result.status !== 'fulfilled') continue;
    const rows = result.value.data as Record<string, string>[];
    for (const row of rows) {
      const sym = (row.symbol as string).replace(/USDT$/, '');
      const high = parseFloat(row.highPrice ?? '0');
      const low  = parseFloat(row.lowPrice  ?? '0');
      if (!high && !low) continue;
      // Binance's 24hr ticker already returns lastPrice and quoteVolume (USDT
      // notional, not base-asset units) in this same response — no extra
      // request needed to show either alongside % change.
      const price = parseFloat(row.lastPrice ?? '0');
      const quoteVolume = parseFloat(row.quoteVolume ?? '0');
      map.set(sym, { high, low, change: parseFloat(row.priceChangePercent ?? '0'), price, quoteVolume });
    }
  }
  // Fill whatever Binance didn't give us from OKX — one request for every
  // spot ticker. Covers a Binance rate-limit/ban (the ban circuit breaker
  // above rejects every chunk, which left the coin picker's price / 24h% /
  // volume columns all "—") and coins Binance spot doesn't list (HYPE…).
  if (coins.some(c => !map.has(c.symbol))) {
    try {
      const r = await fetch(`${OKX_BASE}/api/v5/market/tickers?instType=SPOT`);
      const j = await r.json() as { data?: Record<string, string>[] };
      const okx = new Map<string, Record<string, string>>();
      for (const row of j.data ?? []) {
        const m = /^([A-Z0-9]+)-(USDT|USD)$/.exec(row.instId ?? '');
        // Prefer the USDT pair when both exist.
        if (m && (m[2] === 'USDT' || !okx.has(m[1]))) okx.set(m[1], row);
      }
      for (const c of coins) {
        if (map.has(c.symbol)) continue;
        const row = okx.get(c.symbol);
        if (!row) continue;
        const price = parseFloat(row.last ?? '0');
        const open = parseFloat(row.open24h ?? '0');
        const high = parseFloat(row.high24h ?? '0');
        const low = parseFloat(row.low24h ?? '0');
        if (!price) continue;
        map.set(c.symbol, {
          high,
          low,
          change: open ? ((price - open) / open) * 100 : 0,
          price,
          // SPOT volCcy24h is in the quote currency (USDT) — same unit as
          // Binance's quoteVolume.
          quoteVolume: parseFloat(row.volCcy24h ?? '0'),
        });
      }
    } catch { /* OKX down too — the stale-cache fallback below applies */ }
  }
  // Every chunk failed (e.g. fully offline) — fall back to stale cache
  // rather than wiping the table's price/24h%/volume columns to all "—".
  if (map.size === 0 && ticker24hCache) return ticker24hCache;
  ticker24hCache = map;
  ticker24hFetchedAt = Date.now();
  return map;
}

export interface TickerSnapshot {
  bid: number;
  ask: number;
  volume: number; // base asset (e.g. BTC)
  quoteVolume: number; // quote asset / USD notional
}

// Single-product spot ticker, used only as a Binance fallback below —
// called directly (no /bn-api-style proxy) since Coinbase's public API
// allows direct browser CORS requests, same as OrderBook.tsx's own
// Coinbase fetch and fetchCoinbaseKlines above.
async function fetchCoinbaseSpotTicker(
  coin: string,
): Promise<{ bid: number; ask: number; volume: number; price: number } | null> {
  try {
    const res = await fetch(`https://api.exchange.coinbase.com/products/${coin}-USD/ticker`);
    if (!res.ok) return null;
    const row = (await res.json()) as Record<string, string>;
    const bid = parseFloat(row.bid ?? '0');
    const ask = parseFloat(row.ask ?? '0');
    const volume = parseFloat(row.volume ?? '0');
    const price = parseFloat(row.price ?? '0');
    if (!bid && !ask && !price) return null;
    return { bid, ask, volume, price };
  } catch {
    return null;
  }
}

// Bid/ask + base-asset volume for one coin's fullscreen chart header —
// Binance's /24hr ticker already carries both alongside the high/low/price
// fields fetchCoin24hTickers reads, so this is the same endpoint scoped to
// a single symbol rather than a second data source.
export async function getTickerSnapshot(coin: string): Promise<TickerSnapshot | null> {
  try {
    const res = await bnApi.get('/api/v3/ticker/24hr', { params: { symbol: `${coin}USDT` } });
    const row = res.data as Record<string, string>;
    return {
      bid: parseFloat(row.bidPrice ?? '0'),
      ask: parseFloat(row.askPrice ?? '0'),
      volume: parseFloat(row.volume ?? '0'),
      quoteVolume: parseFloat(row.quoteVolume ?? '0'),
    };
  } catch {
    // Binance down/rate-limited — Coinbase has no quoteVolume field, so
    // it's approximated from price × base volume rather than left at 0.
    const fallback = await fetchCoinbaseSpotTicker(coin);
    if (!fallback) return null;
    return {
      bid: fallback.bid,
      ask: fallback.ask,
      volume: fallback.volume,
      quoteVolume: fallback.price * fallback.volume,
    };
  }
}

// Uncached single-symbol spot price — deliberately bypasses the shared
// ticker24hCache above. That cache is a single blob keyed to whatever coin
// list the last caller asked for (fine for a dashboard ticker tape, where
// every caller wants the same batch); but a trade-execution price lookup
// for one specific coin must never silently return a stale cache that
// happens to be missing that exact coin because some other page/action
// last populated it with a different coin list.
export async function fetchLivePrice(coin: string): Promise<number | null> {
  try {
    const res = await bnApi.get('/api/v3/ticker/price', { params: { symbol: `${coin}USDT` } });
    const price = parseFloat(res.data?.price ?? '0');
    if (price > 0) return price;
  } catch { /* fall through to Coinbase below */ }
  const fallback = await fetchCoinbaseSpotTicker(coin);
  return fallback && fallback.price > 0 ? fallback.price : null;
}

// OKX positioning stats (daily): 7-day open-interest change (%) and the
// latest long/short account ratio. Always through our proxy: OKX's rubik
// endpoints send no CORS header, so the app can't call them directly.
export async function fetchOkxPositioning(coin: string): Promise<{ oiChange7d: number | null; longShort: number | null; longShortAvg30: number | null }> {
  const base = `${SITE}/okx-api`;
  const ccy = coin.toUpperCase();
  const get = async (path: string) => {
    try { const r = await fetch(`${base}${path}`); const j = await r.json(); return Array.isArray(j?.data) ? j.data as string[][] : []; }
    catch { return []; }
  };
  const [oi, ls] = await Promise.all([
    get(`/api/v5/rubik/stat/contracts/open-interest-volume?ccy=${ccy}&period=1D`),
    get(`/api/v5/rubik/stat/contracts/long-short-account-ratio?ccy=${ccy}&period=1D`),
  ]);
  // Rows are newest first: [ts, oiUsd, volUsd] / [ts, ratio].
  let oiChange7d: number | null = null;
  if (oi.length > 7) {
    const now = parseFloat(oi[0][1]), then = parseFloat(oi[7][1]);
    if (now > 0 && then > 0) oiChange7d = (now / then - 1) * 100;
  }
  const r = ls.length ? parseFloat(ls[0][1]) : NaN;
  // OKX retail runs structurally long (often 3+), so judge it against its
  // own 30-day average rather than fixed thresholds.
  const hist = ls.slice(0, 30).map((x) => parseFloat(x[1])).filter((x) => Number.isFinite(x) && x > 0);
  const longShortAvg30 = hist.length >= 10 ? hist.reduce((a, b) => a + b, 0) / hist.length : null;
  return { oiChange7d, longShort: Number.isFinite(r) && r > 0 ? r : null, longShortAvg30 };
}

export async function fetchFundingRate(coin: string): Promise<number | null> {
  // OKX perp funding (8h, decimal e.g. 0.0001) — direct on iOS, where the
  // relative /cg-api proxy below doesn't exist.
  try {
    const base = Capacitor.isNativePlatform() ? 'https://www.okx.com' : '/okx-api';
    const r = await fetch(`${base}/api/v5/public/funding-rate?instId=${coin.toUpperCase()}-USDT-SWAP`);
    const j = await r.json();
    const v = parseFloat(j?.data?.[0]?.fundingRate);
    if (Number.isFinite(v)) return v;
  } catch { /* fall back to CoinGlass */ }
  try {
    const symbol = coin === 'BTC' ? 'BTCUSDT' : `${coin}USDT`;
    const res = await api.get('futures/funding-rate/history', {
      params: { symbol, interval: '8h', limit: 1, exchange: 'Binance' },
    });
    if (res?.data?.code === '0' && res.data.data?.[0]) {
      return parseFloat(res.data.data[0].close ?? '0');
    }
    return null;
  } catch {
    return null;
  }
}

export type { BTCData, PriceDataPoint, CandleDataPoint };

// ── Global (all-exchange) derivatives stats via Coinalyze ─────────────────
// Open interest summed in USD across the big perp venues; funding as an
// OI-weighted average (8h basis); long/short as an OI-weighted average of
// the venues that publish it (Binance + Bybit). Unknown symbols are just
// skipped by Coinalyze, so the same list works for every coin.
export type GlobalDerivs = { oiUsd: number | null; funding: number | null; lsRatio: number | null };
const globalDerivsCache = new Map<string, { t: number; v: GlobalDerivs }>();
export async function getGlobalDerivs(coin: string): Promise<GlobalDerivs> {
  const c = coin.toUpperCase();
  const hit = globalDerivsCache.get(c);
  if (hit && Date.now() - hit.t < 60_000) return hit.v;
  // Binance, Bybit, OKX, Huobi (8h funding) + Hyperliquid (1h funding).
  const syms8h = [`${c}USDT_PERP.A`, `${c}USD_PERP.A`, `${c}USDT.6`, `${c}USD.6`, `${c}USDT_PERP.3`, `${c}USD_PERP.3`, `${c}USDT_PERP.4`];
  const symHl = `${c}.H`;
  const all = [...syms8h, symHl].join(",");
  const now = Math.floor(Date.now() / 1000);
  const [oiRes, frRes, lsRes] = await Promise.all([
    fetch(`${COINALYZE_BASE}/v1/open-interest?symbols=${all}&convert_to_usd=true`).then((r) => r.json()).catch(() => null),
    fetch(`${COINALYZE_BASE}/v1/funding-rate?symbols=${all}`).then((r) => r.json()).catch(() => null),
    fetch(`${COINALYZE_BASE}/v1/long-short-ratio-history?symbols=${c}USDT_PERP.A,${c}USDT.6&interval=1hour&from=${now - 21600}&to=${now}`).then((r) => r.json()).catch(() => null),
  ]);
  const oi = new Map<string, number>();
  if (Array.isArray(oiRes)) for (const r of oiRes) if (typeof r?.value === "number" && r.value > 0) oi.set(r.symbol, r.value);
  const oiUsd = oi.size ? [...oi.values()].reduce((a, b) => a + b, 0) : null;
  // Funding (Coinalyze gives percent) → fraction per 8h, weighted by OI.
  let fw = 0, fsum = 0;
  if (Array.isArray(frRes)) for (const r of frRes) {
    const w = oi.get(r?.symbol);
    if (typeof r?.value !== "number" || !w) continue;
    const per8h = (r.symbol === symHl ? r.value * 8 : r.value) / 100;
    fsum += per8h * w; fw += w;
  }
  const funding = fw > 0 ? fsum / fw : null;
  let lw = 0, lsum = 0;
  if (Array.isArray(lsRes)) for (const e of lsRes) {
    const last = Array.isArray(e?.history) && e.history.length ? e.history[e.history.length - 1] : null;
    const w = oi.get(e?.symbol) ?? 0;
    if (typeof last?.r !== "number" || !w) continue;
    lsum += last.r * w; lw += w;
  }
  const lsRatio = lw > 0 ? Math.round((lsum / lw) * 100) / 100 : null;
  const v = { oiUsd, funding, lsRatio };
  globalDerivsCache.set(c, { t: Date.now(), v });
  return v;
}
