// Coinbase Advanced Trade (spot) — minimal client for the internal bot.
// Auth: a Coinbase Developer Platform (CDP) API key, sent as a short-lived
// JWT per request. Secrets (never in the app):
//   COINBASE_API_KEY_NAME     "organizations/<org>/apiKeys/<id>" (or the key id)
//   COINBASE_API_PRIVATE_KEY  EC PEM (ES256) or a base64 Ed25519 secret (EdDSA)
// Docs: https://docs.cdp.coinbase.com/advanced-trade/docs/rest-api-auth

const HOST = "api.coinbase.com";

const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64urlStr = (s: string) => b64url(new TextEncoder().encode(s));
const fromB64 = (s: string) => Uint8Array.from(atob(s.replace(/\s+/g, "")), (c) => c.charCodeAt(0));

// DER helpers (to wrap a SEC1 "EC PRIVATE KEY" into PKCS#8 for WebCrypto).
const derLen = (n: number) => (n < 0x80 ? [n] : n < 0x100 ? [0x81, n] : [0x82, n >> 8, n & 0xff]);
const der = (tag: number, body: Uint8Array) => new Uint8Array([tag, ...derLen(body.length), ...body]);
const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
function sec1ToPkcs8(sec1: Uint8Array): Uint8Array {
  const version = new Uint8Array([0x02, 0x01, 0x00]);
  const algId = der(0x30, new Uint8Array([
    0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01,       // id-ecPublicKey
    0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, // prime256v1
  ]));
  return der(0x30, concat(version, algId, der(0x04, sec1)));
}

let keyCache: { key: CryptoKey; alg: "ES256" | "EdDSA" } | null = null;
async function signingKey(): Promise<{ key: CryptoKey; alg: "ES256" | "EdDSA" }> {
  if (keyCache) return keyCache;
  const raw = (Deno.env.get("COINBASE_API_PRIVATE_KEY") ?? "").replace(/\\n/g, "\n").trim();
  if (!raw) throw new Error("COINBASE_API_PRIVATE_KEY not set");
  if (raw.includes("BEGIN")) {
    const body = fromB64(raw.replace(/-----[^-]+-----/g, ""));
    const pkcs8 = raw.includes("BEGIN EC PRIVATE KEY") ? sec1ToPkcs8(body) : body;
    const key = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
    keyCache = { key, alg: "ES256" };
  } else {
    // Ed25519: base64 of seed(32) [+ public(32)] — imported from the seed
    // alone as PKCS#8 (OID 1.3.101.112), so the public half isn't needed.
    const seed = fromB64(raw).slice(0, 32);
    if (seed.length !== 32) throw new Error("Ed25519 key must start with a 32-byte seed");
    const pkcs8 = concat(new Uint8Array([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20]), seed);
    const key = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "Ed25519" }, false, ["sign"]);
    keyCache = { key, alg: "EdDSA" };
  }
  return keyCache;
}

async function jwtFor(method: string, path: string): Promise<string> {
  const name = Deno.env.get("COINBASE_API_KEY_NAME");
  if (!name) throw new Error("COINBASE_API_KEY_NAME not set");
  const { key, alg } = await signingKey();
  const now = Math.floor(Date.now() / 1000);
  const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
  const header = b64urlStr(JSON.stringify({ alg, kid: name, nonce, typ: "JWT" }));
  const payload = b64urlStr(JSON.stringify({ sub: name, iss: "cdp", nbf: now, exp: now + 120, uri: `${method} ${HOST}${path.split("?")[0]}` }));
  const data = new TextEncoder().encode(`${header}.${payload}`);
  const sig = alg === "ES256"
    ? await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, data) // raw r||s = JOSE format
    : await crypto.subtle.sign({ name: "Ed25519" }, key, data);
  return `${header}.${payload}.${b64url(new Uint8Array(sig))}`;
}

export const coinbaseConfigured = () => !!(Deno.env.get("COINBASE_API_KEY_NAME") && Deno.env.get("COINBASE_API_PRIVATE_KEY"));

async function cb<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const res = await fetch(`https://${HOST}${path}`, {
    method,
    headers: { Authorization: `Bearer ${await jwtFor(method, path)}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Coinbase ${method} ${path.split("?")[0]} → ${res.status}: ${text.slice(0, 300)}`);
  return (text ? JSON.parse(text) : {}) as T;
}

export interface CbProduct { product_id: string; price: string; base_increment: string; quote_increment: string; base_min_size: string; quote_min_size: string; trading_disabled?: boolean }
export const getProduct = (productId: string) => cb<CbProduct>("GET", `/api/v3/brokerage/products/${productId}`);

/** Available balance of one currency (e.g. "BTC", "USD"). */
export async function getAvailable(currency: string): Promise<number> {
  let cursor = "", total = 0;
  for (let i = 0; i < 5; i++) {
    const r = await cb<{ accounts: { currency: string; available_balance: { value: string } }[]; has_next: boolean; cursor: string }>(
      "GET", `/api/v3/brokerage/accounts?limit=250${cursor ? `&cursor=${cursor}` : ""}`);
    for (const a of r.accounts ?? []) if (a.currency === currency) total += parseFloat(a.available_balance?.value ?? "0");
    if (!r.has_next) break;
    cursor = r.cursor;
  }
  return total;
}

/** Round DOWN to an increment like "0.00000001". */
export function floorTo(x: number, increment: string): string {
  const inc = parseFloat(increment);
  const dec = (increment.split(".")[1] ?? "").replace(/0+$/, "").length;
  return (Math.floor(x / inc + 1e-9) * inc).toFixed(dec);
}

export interface OrderResult { orderId: string; filledQty: number; avgPrice: number; feeUsd: number; status: string }

/** Market order. BUY spends `quoteUsd` dollars; SELL sells `baseQty` coins. */
export async function placeMarketOrder(
  productId: string, side: "BUY" | "SELL", amount: { quoteUsd?: string; baseQty?: string }, clientOrderId: string,
): Promise<OrderResult> {
  const cfg = side === "BUY" ? { quote_size: amount.quoteUsd } : { base_size: amount.baseQty };
  const r = await cb<{ success: boolean; success_response?: { order_id: string }; error_response?: { error: string; message: string; preview_failure_reason?: string } }>(
    "POST", "/api/v3/brokerage/orders",
    { client_order_id: clientOrderId, product_id: productId, side, order_configuration: { market_market_ioc: cfg } },
  );
  if (!r.success || !r.success_response?.order_id) {
    const e = r.error_response;
    throw new Error(`order rejected: ${e?.error ?? "unknown"} ${e?.message ?? ""} ${e?.preview_failure_reason ?? ""}`.trim());
  }
  const orderId = r.success_response.order_id;
  // Market IOC fills almost instantly — poll briefly for the fill details.
  for (let i = 0; i < 8; i++) {
    await new Promise((res) => setTimeout(res, 600));
    const o = await cb<{ order: { status: string; filled_size: string; average_filled_price: string; total_fees: string } }>(
      "GET", `/api/v3/brokerage/orders/historical/${orderId}`);
    const st = o.order?.status ?? "";
    if (["FILLED", "CANCELLED", "EXPIRED", "FAILED"].includes(st)) {
      return { orderId, status: st, filledQty: parseFloat(o.order.filled_size || "0"), avgPrice: parseFloat(o.order.average_filled_price || "0"), feeUsd: parseFloat(o.order.total_fees || "0") };
    }
  }
  return { orderId, status: "PENDING", filledQty: 0, avgPrice: 0, feeUsd: 0 };
}
