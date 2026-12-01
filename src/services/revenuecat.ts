import { Capacitor } from "@capacitor/core";
import { Purchases, LOG_LEVEL, INTRO_ELIGIBILITY_STATUS, type PurchasesPackage } from "@revenuecat/purchases-capacitor";
import { supabase, type Tier } from "./supabase";

const FN_BASE = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1`;

// Public SDK key from the RevenueCat dashboard (Project settings → API keys →
// Apple App Store). Safe to ship in the client — it only permits purchase
// operations for this app, same trust level as a Stripe publishable key.
// Empty until that's set up; every function below no-ops until then so
// nothing here can throw for users on a build without it configured yet.
const IOS_API_KEY = import.meta.env.VITE_REVENUECAT_IOS_API_KEY as string | undefined;
// Google Play key (RevenueCat → Project settings → API keys → Google Play).
// Android app only; same products/entitlements as iOS, sold through
// Google Play Billing instead of StoreKit.
const ANDROID_API_KEY = import.meta.env.VITE_REVENUECAT_ANDROID_API_KEY as string | undefined;
const PLATFORM = Capacitor.isNativePlatform() ? Capacitor.getPlatform() : "web";
const API_KEY = PLATFORM === "ios" ? IOS_API_KEY : PLATFORM === "android" ? ANDROID_API_KEY : undefined;

/** Which store sells subscriptions on THIS device: "apple" in the iOS app,
 *  "google" in the Android app, null on the web (Stripe). */
export const IAP_STORE: "apple" | "google" | null = !API_KEY ? null : PLATFORM === "ios" ? "apple" : PLATFORM === "android" ? "google" : null;

// Copy that names Apple / the App Store has a Google Play twin; in the
// Android app these keys swap to it. iOS and web get the key unchanged.
const GOOGLE_KEYS: Record<string, string> = {
  "planSheet.legalApple": "planSheet.legalGoogle",
  "planSheet.errStore": "planSheet.errStoreGoogle",
  "planSheet.errNothing": "planSheet.errNothingGoogle",
  "pvPaywall.trustApple": "pvPaywall.trustGoogle",
  "pvPaywall.trustTrialApple": "pvPaywall.trustTrialGoogle",
  "pvPaywall.errNotInStore": "pvPaywall.errNotInStoreGoogle",
  "profile2.deleteAppleNotice": "profile2.deleteGoogleNotice",
  "profile.subscription.manageAppleSubscription": "profile.subscription.manageGoogleSubscription",
  "upgradeModal2.appleCancelBody": "upgradeModal2.googleCancelBody",
  "upgradeModal2.appleRefundNote": "upgradeModal2.googleRefundNote",
  "upgradeModal2.manageAppStore": "upgradeModal2.managePlayStore",
  "upgradeModal2.cancelInAppStore": "upgradeModal2.cancelInPlayStore",
  "upgradeModal2.alreadySubscribed": "upgradeModal2.alreadySubscribedGoogle",
  "upgradeModal.footer.securePaymentApple": "upgradeModal.footer.securePaymentGoogle",
  "upgradeModal.footer.subscriptionTermsApple": "upgradeModal.footer.subscriptionTermsGoogle",
};
export const storeKey = (key: string): string => (IAP_STORE === "google" ? GOOGLE_KEYS[key] ?? key : key);

// Which store sold this account's in-app subscription, read from RevenueCat
// on the device (entitlements are shared across stores for one user).
// null = unknown / none. Lets a Play subscriber on iOS (or the reverse) be
// told to manage it on the other device instead of buying a second plan.
let activeStore: "apple" | "google" | null = null;
export const knownIAPStore = () => activeStore;
function noteStore(info: { entitlements: { active: Record<string, { store: string }> } }) {
  const stores = Object.values(info.entitlements.active).map((e) => e.store);
  activeStore = stores.includes("PLAY_STORE") ? "google" : stores.includes("APP_STORE") ? "apple" : null;
}

// Maps RevenueCat entitlement identifiers (configured in the RevenueCat
// dashboard, NOT the raw App Store Connect product IDs) to this app's tier
// system — same role as PRICE_TIER in the Stripe webhook.
const ENTITLEMENT_TIER: Record<string, Tier> = {
  pro: "pro",
  elite: "elite",
};

let configured = false;

export function isIAPAvailable(): boolean {
  return IAP_STORE !== null;
}

/** Call once, after the Supabase user ID is known, so RevenueCat's
 *  app_user_id matches profiles.id 1:1 — no separate ID-mapping table
 *  needed, same idea as Stripe's stripe_customer_id but simpler since we
 *  control the ID instead of Stripe assigning one. */
export async function initRevenueCat(supabaseUserId: string): Promise<void> {
  if (!isIAPAvailable()) return;
  try {
    if (!configured) {
      await Purchases.setLogLevel({ level: LOG_LEVEL.WARN });
      await Purchases.configure({ apiKey: API_KEY!, appUserID: supabaseUserId });
      configured = true;
    } else {
      await Purchases.logIn({ appUserID: supabaseUserId });
    }
    if (IAP_STORE === "google") {
      const { customerInfo } = await Purchases.getCustomerInfo();
      noteStore(customerInfo);
    }
  } catch (err) {
    console.error("RevenueCat init failed:", err);
  }
}

export async function logOutRevenueCat(): Promise<void> {
  if (!configured) return;
  try {
    await Purchases.logOut();
  } catch (err) {
    console.error("RevenueCat logout failed:", err);
  }
}

export interface IAPPlan {
  tier: Tier;
  pkg: PurchasesPackage;
  priceString: string;
}

/** Pulls the "default" offering's packages, matched back to this app's
 *  tiers via each package's entitlement. Returns [] (not a throw) if IAP
 *  isn't configured or offerings haven't been set up in the dashboard yet
 *  — callers should fall back to Stripe checkout in that case. */
export async function getIAPPlans(): Promise<IAPPlan[]> {
  if (!isIAPAvailable()) return [];
  try {
    const offerings = await Purchases.getOfferings();
    const current = offerings.current;
    if (!current) return [];
    const plans: IAPPlan[] = [];
    for (const pkg of current.availablePackages) {
      // Which entitlement a package grants isn't exposed pre-purchase, so
      // match by product identifier instead — App Store Connect product IDs
      // should follow a "..._pro_..." / "..._elite_..." naming convention.
      const id = pkg.product.identifier.toLowerCase();
      // "provision" contains "pro" — it's the separate ProVision plan, not a tier.
      if (id.includes("provision")) continue;
      const tier: Tier | undefined = id.includes("elite") ? "elite" : id.includes("pro") ? "pro" : undefined;
      if (!tier) continue;
      plans.push({ tier, pkg, priceString: pkg.product.priceString });
    }
    return plans;
  } catch (err) {
    console.error("RevenueCat getOfferings failed:", err);
    return [];
  }
}

// ── ProVision plan (separate from the tiers) ─────────────────────────────
// Lives in its own RevenueCat offering "provision" (falls back to any
// package whose product id contains "provision"), granting the
// "provision" entitlement — see supabase/functions/_shared/provision.ts.
export const PROVISION_ENTITLEMENT = "provision";

export async function getProVisionIAPPackage(): Promise<{ pkg: PurchasesPackage; priceString: string } | null> {
  if (!isIAPAvailable()) return null;
  try {
    const offerings = await Purchases.getOfferings();
    const pools = [offerings.all?.["provision"], offerings.current].filter(Boolean);
    for (const off of pools) {
      const pkg = off!.availablePackages.find((p) => p.product.identifier.toLowerCase().includes("provision"))
        ?? (off === offerings.all?.["provision"] ? off!.availablePackages[0] : undefined);
      if (pkg) return { pkg, priceString: pkg.product.priceString };
    }
    return null;
  } catch (err) {
    console.error("RevenueCat ProVision offering failed:", err);
    return null;
  }
}

// Does Apple give THIS Apple ID the ProVision free trial? True only when
// Apple says ELIGIBLE (someone who subscribed before gets no trial, and
// "no intro offer" / unknown count as no trial, as RevenueCat advises).
// Asked fresh on every call — the Apple ID or the offer can change while
// the app is open; only a check already in flight is shared.
let pvTrialCheck: Promise<boolean> | null = null;
let pvTrialKnown: boolean | null = null;
/** Last answer from checkProVisionTrialEligible(), or null if not known yet. */
export const knownProVisionTrialEligible = () => pvTrialKnown;
export function checkProVisionTrialEligible(): Promise<boolean> {
  if (!isIAPAvailable()) return Promise.resolve(false);
  if (!pvTrialCheck) {
    pvTrialCheck = (async () => {
      const found = await getProVisionIAPPackage(); // loads the product first
      if (!found) throw new Error("ProVision product not loaded");
      // Google Play only offers the free-trial phase to accounts that can
      // still use it, so a free phase on the default offer = eligible.
      if (IAP_STORE === "google") {
        pvTrialKnown = !!found.pkg.product.defaultOption?.freePhase;
        return pvTrialKnown;
      }
      const id = found.pkg.product.identifier;
      const res = await Purchases.checkTrialOrIntroductoryPriceEligibility({ productIdentifiers: [id] });
      console.log("ProVision trial eligibility:", id, res[id]?.status, res[id]?.description);
      pvTrialKnown = res[id]?.status === INTRO_ELIGIBILITY_STATUS.INTRO_ELIGIBILITY_STATUS_ELIGIBLE;
      return pvTrialKnown;
    })().catch((err) => {
      console.error("ProVision trial eligibility check failed:", err);
      return pvTrialKnown ?? false;
    }).finally(() => { pvTrialCheck = null; });
  }
  return pvTrialCheck;
}

export async function purchaseProVisionIAP(pkg: PurchasesPackage): Promise<{ success: boolean; cancelled: boolean; error?: string }> {
  try {
    const { customerInfo } = await Purchases.purchasePackage({ aPackage: pkg });
    pvTrialCheck = null; pvTrialKnown = null; // a purchase uses up the trial
    const ok = !!customerInfo.entitlements.active[PROVISION_ENTITLEMENT];
    return ok ? { success: true, cancelled: false } : { success: false, cancelled: false, error: "Purchase didn't unlock ProVision" };
  } catch (err: any) {
    if (err?.userCancelled) return { success: false, cancelled: true };
    return { success: false, cancelled: false, error: err?.message ?? "Purchase failed" };
  }
}

export interface PurchaseResult {
  success: boolean;
  cancelled: boolean;
  tier?: Tier;
  error?: string;
}

export async function purchaseIAPPlan(plan: IAPPlan): Promise<PurchaseResult> {
  try {
    const { customerInfo } = await Purchases.purchasePackage({ aPackage: plan.pkg });
    if (IAP_STORE === "google") noteStore(customerInfo);
    const activeEntitlements = Object.keys(customerInfo.entitlements.active);
    const grantedTier = activeEntitlements
      .map(id => ENTITLEMENT_TIER[id])
      .find((t): t is Tier => !!t);
    return { success: true, cancelled: false, tier: grantedTier ?? plan.tier };
  } catch (err: any) {
    // RevenueCat sets userCancelled on the error for a user-dismissed sheet
    if (err?.userCancelled) return { success: false, cancelled: true };
    return { success: false, cancelled: false, error: err?.message ?? "Purchase failed" };
  }
}

/** Apple requires IAP subscriptions to be cancelled/managed through the
 *  user's Apple ID, not through the app's own UI (Guideline 3.1.1) — the
 *  Stripe billing portal has no record of these subscribers at all. This
 *  opens the native "Manage Subscriptions" screen directly. */
export function openManageSubscriptions(): void {
  if (IAP_STORE === "google") {
    // Google Play's subscriptions screen for this app (opens the Play Store app).
    window.location.href = "https://play.google.com/store/account/subscriptions?package=io.coinhintz.app";
    return;
  }
  window.location.href = "itms-apps://apps.apple.com/account/subscriptions";
}

// Confirms the purchase/restore directly against RevenueCat's own servers
// and writes profiles.tier server-side — called right after a successful
// purchaseIAPPlan/restorePurchases instead of just waiting on RevenueCat's
// webhook, which is async and has no delivery guarantee the UI can rely on
// for "I just paid, why isn't my tier updating?" (see sync-iap-entitlement
// edge function for the authoritative RevenueCat REST lookup).
export async function syncIAPEntitlement(): Promise<{ tier: Tier | null; error?: string }> {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) return { tier: null, error: "Not authenticated" };
  try {
    const res = await fetch(`${FN_BASE}/sync-iap-entitlement`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${session.access_token}`,
      },
    });
    const data = await res.json();
    if (data.error) return { tier: null, error: data.error };
    return { tier: (data.tier as Tier) ?? null };
  } catch (err: any) {
    return { tier: null, error: err?.message ?? "Sync failed" };
  }
}

/** Restore for the ProVision paywall: succeeds if the Apple ID has either
 *  the ProVision plan or a Pro/Elite tier (Elite includes ProVision). */
export async function restoreProVisionIAP(): Promise<{ success: boolean; error?: string }> {
  if (!isIAPAvailable()) return { success: false, error: "Not available" };
  try {
    const { customerInfo } = await Purchases.restorePurchases();
    const active = Object.keys(customerInfo.entitlements.active);
    if (active.includes(PROVISION_ENTITLEMENT) || active.some((id) => !!ENTITLEMENT_TIER[id])) return { success: true };
    return { success: false, error: `No active purchases found for this ${IAP_STORE === "google" ? "Google account" : "Apple ID"}` };
  } catch (err: any) {
    return { success: false, error: err?.message ?? "Restore failed" };
  }
}

export async function restorePurchases(): Promise<PurchaseResult> {
  if (!isIAPAvailable()) return { success: false, cancelled: false, error: "Not available" };
  try {
    const { customerInfo } = await Purchases.restorePurchases();
    if (IAP_STORE === "google") noteStore(customerInfo);
    const activeEntitlements = Object.keys(customerInfo.entitlements.active);
    const restoredTier = activeEntitlements
      .map(id => ENTITLEMENT_TIER[id])
      .find((t): t is Tier => !!t);
    if (!restoredTier) return { success: false, cancelled: false, error: `No active purchases found for this ${IAP_STORE === "google" ? "Google account" : "Apple ID"}` };
    return { success: true, cancelled: false, tier: restoredTier };
  } catch (err: any) {
    return { success: false, cancelled: false, error: err?.message ?? "Restore failed" };
  }
}
