// Permission to send data to OpenAI for the AI features (App Store
// guidelines 5.1.1(i) / 5.1.2(i)): before any AI feature sends the user's
// text, images or paper-trading data to OpenAI, the user must have seen
// what is sent, to whom, and tapped Allow. Stored per device.
//
// requestAiConsent() resolves true at once when already allowed; otherwise
// it opens <AiConsentHost> (mounted once in App.tsx) and resolves with the
// user's answer. Every AI call site awaits it before sending:
// TradingAgent (Agent ready, incl. voice/TTS), ChartAnalyzeModal (Chart
// Analyzer), and coinChat.postCoinComment (the @MarketPulse chat bot).

const KEY = "aiDataConsent_v1";

export function hasAiConsent(): boolean {
  try { return !!localStorage.getItem(KEY); } catch { return false; }
}

function saveAiConsent(): void {
  try { localStorage.setItem(KEY, String(Date.now())); } catch { /* storage blocked */ }
}

export function revokeAiConsent(): void {
  try { localStorage.removeItem(KEY); } catch { /* storage blocked */ }
}

type Listener = (resolve: (ok: boolean) => void) => void;
let listener: Listener | null = null;
let pending: Promise<boolean> | null = null;

/** Called by AiConsentHost on mount. */
export function setAiConsentListener(fn: Listener | null): void {
  listener = fn;
}

export function requestAiConsent(): Promise<boolean> {
  if (hasAiConsent()) return Promise.resolve(true);
  if (!listener) return Promise.resolve(false); // never send without asking
  if (pending) return pending;
  pending = new Promise<boolean>((resolve) => {
    listener!((ok) => {
      if (ok) saveAiConsent();
      pending = null;
      resolve(ok);
    });
  });
  return pending;
}
