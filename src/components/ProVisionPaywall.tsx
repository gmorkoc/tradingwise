// ProVision sales sheet — opens from the ProVision switches, and when a Pro
// user moves to a 4th coin in 24h. What it offers depends on why it opened:
//   signin           → sign up to start the 3-day free trial
//   trial-available  → start the 3-day free trial
//   trial-ended      → buy the ProVision plan ($99/yr)
//   pro-limit        → buy the plan for unlimited, or move up to Elite
import { useEffect, useState } from "react";
import type { PvLockReason } from "../hooks/useProVisionAccess";
import { PV_PRO_COINS_PER_DAY, PV_TRIAL_DAYS } from "../hooks/useProVisionAccess";
import { onProVisionPaywall, useProVisionGate } from "../hooks/useProVisionGate";
import { useAuth } from "../contexts/AuthContext";
import { startProVisionTrial } from "../services/supabase";
import { PROVISION_PRICE_ID, redirectToCheckout } from "../services/stripeService";
import { checkProVisionTrialEligible, knownProVisionTrialEligible, getProVisionIAPPackage, isIAPAvailable, purchaseProVisionIAP, restoreProVisionIAP, storeKey, syncIAPEntitlement } from "../services/revenuecat";
import { useStorePrices } from "../hooks/useStorePrices";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import "../styles/MembershipGate.css";
import "../styles/PaywallPromo.css";
import { useAuthFirst } from "../hooks/useAuthFirst";
import { createPortal } from "react-dom";
import { PlanSheet, usePhoneWidth, ICONS as PLAN_ICONS, type PlanFeature } from "./PlanSheet";
import "../styles/UpgradeModal.css";

// Terms / Privacy pages exist in these languages (same as UpgradeModal).
const LOCALIZED_LEGAL_LANGS = ["es", "it", "tr"];

// Benefits list (phone plan screen and the desktop popup).
const PV_SHEET_FEATURES: [string, PlanFeature["icon"]][] = [
  ["pvChart", "trend"], ["pvSignals", "arrows"], ["pvStrong", "bolt"], ["pvTakeProfit", "target"],
  ["pvInvalidation", "band"], ["pvSignalCheck", "gauge"], ["pvTimeframes", "clock"],
  ["pvSafeguards", "shield"], ["pvTrack", "bars"],
];

interface Props {
  open: boolean;
  onClose: () => void;
  reason: PvLockReason;
  /** Pro at the limit: when a coin slot frees up again (ms). */
  nextFreeAt?: number | null;
  /** Coin the user tried to open (for the Pro-limit message). */
  coin?: string;
  busy?: boolean;
  error?: string | null;
  onStartTrial: () => void;
  onBuyPlan: () => void;
  onUpgradeElite: () => void;
  onSignIn: () => void;
  /** iOS: restore an earlier App Store purchase. */
  onRestore?: () => void;
}

function fmtWhen(ms: number, t: TFunction): string {
  const mins = Math.max(1, Math.round((ms - Date.now()) / 60000));
  if (mins < 60) return t("pvPaywall.minutes", { n: mins });
  const h = Math.floor(mins / 60);
  return t("pvPaywall.hoursMinutes", { h, m: mins % 60 });
}

export function ProVisionPaywall({
  open, onClose, reason, nextFreeAt, coin, busy, error,
  onStartTrial, onBuyPlan, onUpgradeElite, onSignIn, onRestore,
}: Props) {
  // App Store price in the user's currency on iOS; $99 elsewhere.
  const PV_PLAN_PRICE = useStorePrices().provision;
  const { t, i18n } = useTranslation();
  const legalSuffix = LOCALIZED_LEGAL_LANGS.includes(i18n.language) ? `.${i18n.language}` : "";
  const iap = isIAPAvailable();
  const phone = usePhoneWidth();
  // Desktop popup: Esc closes it (the phone sheet handles its own).
  useEffect(() => {
    if (!open || phone) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, phone, onClose]);
  // iOS: only promise the free trial when Apple will actually give it to
  // this Apple ID. Until the answer is in (and if it's no), the sheet
  // offers the yearly plan at its price instead.
  const [appleTrial, setAppleTrial] = useState<boolean | null>(knownProVisionTrialEligible);
  useEffect(() => {
    if (!open || !iap || reason !== "trial-available") return;
    let live = true;
    checkProVisionTrialEligible().then((ok) => { if (live) setAppleTrial(ok); });
    return () => { live = false; };
  }, [open, iap, reason]);
  const appleNoTrial = iap && reason === "trial-available" && appleTrial !== true;

  // Desktop popup headline.
  const head =
    appleNoTrial
      ? { kicker: t("pvPaywall.kickerYearly"), title: t("pvPaywall.titleGet") }
      : reason === "pro-limit"
      ? { kicker: t("pvPaywall.kickerLimit", { n: PV_PRO_COINS_PER_DAY }), title: t("pvPaywall.titleUnlimited") }
      : reason === "trial-ended"
        ? { kicker: t("pvPaywall.kickerEnded"), title: t("pvPaywall.titleKeep") }
        : reason === "trial-active"
          ? { kicker: t("pvPaywall.kickerRunning"), title: t("pvPaywall.titleKeep") }
        : { kicker: t("pvPaywall.kickerFree", { days: PV_TRIAL_DAYS }), title: t("pvPaywall.titleTry") };

  const sub =
    reason === "pro-limit"
      ? `${coin ? t("pvPaywall.subLimitCoin", { n: PV_PRO_COINS_PER_DAY, coin }) : t("pvPaywall.subLimit", { n: PV_PRO_COINS_PER_DAY })}${nextFreeAt ? ` ${t("pvPaywall.subSlot", { when: fmtWhen(nextFreeAt, t) })}` : ""}`
      : reason === "trial-ended" || reason === "trial-active" || appleNoTrial
        ? t("pvPaywall.subPlan")
        : t(iap ? "pvPaywall.subTrialApple" : "pvPaywall.subTrial", { days: PV_TRIAL_DAYS });

  // Phones: the full-screen plan screen (same layout as Pro / Elite).
  if (phone) {
    const showsTrial = reason === "signin" || (reason === "trial-available" && !appleNoTrial);
    const cta =
      reason === "signin"
        ? { label: t("pvPaywall.ctaSignUp"), onClick: onSignIn }
        : reason === "trial-available"
          ? iap
            ? { label: appleNoTrial ? t("pvPaywall.ctaGet", { price: PV_PLAN_PRICE }) : t("pvPaywall.ctaTryFree", { days: PV_TRIAL_DAYS }), onClick: onBuyPlan }
            : { label: t("pvPaywall.ctaStartTrial", { days: PV_TRIAL_DAYS }), onClick: onStartTrial }
          : { label: reason === "trial-ended" ? t("pvPaywall.ctaKeep", { price: PV_PLAN_PRICE }) : t("pvPaywall.ctaGet", { price: PV_PLAN_PRICE }), onClick: onBuyPlan };
    return (
      <PlanSheet
        open={open}
        onClose={onClose}
        tone="pv"
        badgeLabel="ProVision"
        title={t("planSheet.titlePv")}
        subtitle={sub}
        intro={t("planSheet.everyCoin")}
        benefits={t("planSheet.benefitsPv")}
        features={PV_SHEET_FEATURES.map(([k, icon]) => ({ key: k, icon, label: t(`planSheet.features.${k}`) }))}
        price={{
          amount: PV_PLAN_PRICE,
          period: t("planSheet.yr"),
          badge: showsTrial ? t("planSheet.daysFree", { days: PV_TRIAL_DAYS }) : undefined,
        }}
        cta={cta}
        secondary={reason === "pro-limit" ? (
          <button type="button" className="ps-secondary" onClick={onUpgradeElite} disabled={busy}>
            {t("pvPaywall.orGo")} Elite{t("pvPaywall.eliteIncluded")}
          </button>
        ) : undefined}
        error={error}
        busy={busy}
        legalTail={iap ? t(showsTrial ? "planSheet.legalTrialApple" : storeKey("planSheet.legalApple"), { days: PV_TRIAL_DAYS, price: PV_PLAN_PRICE }) : t("planSheet.legalWeb")}
        onRestore={iap ? onRestore : undefined}
      />
    );
  }

  if (!open) return null;
  const showsTrialDesk = reason === "signin" || (reason === "trial-available" && !appleNoTrial);
  const deskCta =
    reason === "signin"
      ? { label: t("pvPaywall.ctaSignUp"), onClick: onSignIn }
      : reason === "trial-available"
        ? {
            label: busy
              ? t(iap ? "pvPaywall.opening" : "pvPaywall.starting")
              : appleNoTrial
                ? t("pvPaywall.ctaGetShort")
                : t(iap ? "pvPaywall.ctaTryFree" : "pvPaywall.ctaStartTrial", { days: PV_TRIAL_DAYS }),
            onClick: iap ? onBuyPlan : onStartTrial,
          }
        : {
            // No price on the button: it's already beside the name.
            label: busy ? t("pvPaywall.opening") : reason === "trial-ended" ? t("pvPaywall.ctaKeepShort") : t("pvPaywall.ctaGetShort"),
            onClick: onBuyPlan,
          };
  return createPortal(
    // Desktop: the same popup as Pro / Elite's "Choose your plan"
    // (UpgradeModal's promo layout and classes), with one ProVision card.
    <div className="upgrade-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="upgrade-card upgrade-card--promo upgrade-card--pv" role="dialog" aria-modal="true" aria-label="ProVision">
        <button type="button" className="upgrade-close" onClick={onClose} aria-label={t("upgradeModal2.close")}>✕</button>

        <div className="upgrade-header">
          <span className="upgrade-eyebrow" style={{ color: "#a78bfa" }}>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="4" y="11" width="16" height="10" rx="2" />
              <path d="M8 11V7a4 4 0 0 1 8 0v4" />
            </svg>
            {head.kicker}
          </span>
          <h2 className="upgrade-title">{head.title}</h2>
          <p className="upgrade-sub">{sub}</p>
        </div>

        <div className="upgrade-plans upgrade-plans--compare upgrade-plans--single">
          <div className="upgrade-plan upgrade-plan--focus upgrade-plan--promoted" style={{ "--plan-color": "#8b5cf6" } as React.CSSProperties}>
            <span className="upgrade-plan-sheen" aria-hidden="true" />
            {/* Name + pitch on the left, price on the right. */}
            <div className="upgrade-pv-top">
              <div className="upgrade-plan-head">
                <div className="upgrade-plan-label" style={{ color: "#a78bfa" }}>ProVision</div>
                <p className="upgrade-plan-tagline">{t("pvPaywall.tagline")}</p>
              </div>
              <div className="upgrade-plan-price">
                {showsTrialDesk && <span className="upgrade-plan-pill">{t("planSheet.daysFree", { days: PV_TRIAL_DAYS })}</span>}
                <span className="upgrade-plan-amount">{PV_PLAN_PRICE}</span>
                <span className="upgrade-plan-per">{t("pvPaywall.perYear")}</span>
              </div>
            </div>
            <button type="button" className="upgrade-plan-cta" onClick={deskCta.onClick} disabled={busy}>
              {deskCta.label}
            </button>
            <div className="upgrade-plan-divider" aria-hidden="true" />
            <p className="upgrade-plan-includes">{t("planSheet.benefitsPv")}:</p>
            <ul className="upgrade-plan-features">
              {PV_SHEET_FEATURES.map(([k, icon]) => (
                <li key={k}>
                  <span className="upgrade-plan-check">
                    <svg className="upgrade-plan-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{PLAN_ICONS[icon]}</svg>
                  </span>
                  <span className="upgrade-plan-feature-text">{t(`planSheet.features.${k}`)}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>

        {error && <p className="upgrade-error" role="alert">{error}</p>}

        {/* Pro at the limit: Elite includes ProVision. */}
        {reason === "pro-limit" && (
          <button type="button" className="upgrade-all-link" onClick={onUpgradeElite} disabled={busy}>
            {t("pvPaywall.orGo")} <span className="upgrade-all-link-word">Elite</span>{t("pvPaywall.eliteIncluded")}
          </button>
        )}

        <p className="upgrade-footer">
          {appleNoTrial
                  ? t(storeKey("pvPaywall.trustApple"), { price: PV_PLAN_PRICE })
                  : reason === "trial-available" && iap
                  ? t(storeKey("pvPaywall.trustTrialApple"), { days: PV_TRIAL_DAYS, price: PV_PLAN_PRICE })
                  : reason === "signin" || reason === "trial-available"
                  ? t("pvPaywall.trustTrial", { days: PV_TRIAL_DAYS, price: PV_PLAN_PRICE })
                  : iap
                    // App Store: Apple handles billing and refunds.
                    ? t(storeKey("pvPaywall.trustApple"), { price: PV_PLAN_PRICE })
                    : t("pvPaywall.trustWeb")}
          {" · "}{t("pvPaywall.notAdvice")}{" "}
          <a href={`https://coinhintz.io/terms${legalSuffix}.html`} target="_blank" rel="noopener noreferrer" className="upgrade-manage-link">{t("upgradeModal.footer.termsLink")}</a>
          {" · "}
          <a href={`https://coinhintz.io/privacy${legalSuffix}.html`} target="_blank" rel="noopener noreferrer" className="upgrade-manage-link">{t("upgradeModal.footer.privacyLink")}</a>
          {iap && onRestore && (
            <>
              {" · "}
              <button type="button" className="upgrade-manage-link" onClick={onRestore} disabled={busy}>{t("pvPaywall.restore")}</button>
            </>
          )}
        </p>
      </div>
    </div>,
    document.body,
  );
}

/**
 * Mounted once in App. Listens for openProVisionPaywall() from any switch
 * or the chart, and runs the actual trial start / purchase.
 */
export function ProVisionPaywallHost({ onOpenAuth, onOpenUpgrade }: { onOpenAuth: () => void; onOpenUpgrade: () => void }) {
  const { t } = useTranslation();
  const { refreshProfile } = useAuth();
  const { setOn, access } = useProVisionGate();
  const [req, setReq] = useState<{ reason: PvLockReason; coin?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => onProVisionPaywall((r) => { setError(null); setReq(r); }), []);
  // iOS: ask Apple about the free trial early (after RevenueCat has had
  // time to start), so the paywall opens with the right button.
  useEffect(() => {
    if (!isIAPAvailable()) return;
    const id = setTimeout(() => { void checkProVisionTrialEligible(); }, 4000);
    return () => clearTimeout(id);
  }, []);

  // Opened signed out ("sign in to try") → once signed in and the profile
  // has loaded, show the offer that fits this account instead — or close
  // and switch ProVision on if the plan already includes it.
  const { user, profile, profileLoading } = useAuth();
  useEffect(() => {
    // Wait for THIS account's profile (its tier decides the offer).
    if (!req || req.reason !== "signin" || !user || profileLoading || profile?.id !== user.id) return;
    const reason = access.lockReason(req.coin ?? "BTC");
    if (!reason) { setReq(null); setOn(true); return; }
    if (reason !== "signin") setReq({ ...req, reason });
  }, [req, user, profile, profileLoading, access, setOn]);

  const close = () => { if (!busy) setReq(null); };
  // Signed out → open the sign-in window instead of the paywall; the
  // effect below swaps in the right offer once signed in. Dismissing
  // sign-in closes the request.
  useAuthFirst(req?.reason === "signin", onOpenAuth, () => setReq(null));

  const startTrial = async () => {
    setBusy(true); setError(null);
    try {
      const started = await startProVisionTrial();
      if (!started) throw new Error(t("pvPaywall.errTrialUnavailable"));
      await refreshProfile();
      setOn(true);
      setReq(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : t("pvPaywall.errTrialStart"));
    } finally {
      setBusy(false);
    }
  };

  const buyPlan = async () => {
    setBusy(true); setError(null);
    try {
      if (isIAPAvailable()) {
        const found = await getProVisionIAPPackage();
        if (!found) throw new Error(t(storeKey("pvPaywall.errNotInStore")));
        const res = await purchaseProVisionIAP(found.pkg);
        if (res.cancelled) return;
        if (!res.success) throw new Error(res.error ?? t("pvPaywall.errPurchase"));
        await syncIAPEntitlement();
        await refreshProfile();
        setOn(true);
        setReq(null);
        return;
      }
      if (!PROVISION_PRICE_ID) throw new Error(t("pvPaywall.errCheckout"));
      await redirectToCheckout(PROVISION_PRICE_ID); // returns via ?payment=success
    } catch (e) {
      setError(e instanceof Error ? e.message : t("pvPaywall.errGeneric"));
    } finally {
      setBusy(false);
    }
  };

  const restore = async () => {
    setBusy(true); setError(null);
    try {
      const res = await restoreProVisionIAP();
      if (!res.success) throw new Error(res.error ?? t("pvPaywall.errNothingRestore"));
      await syncIAPEntitlement();
      await refreshProfile();
      setOn(true);
      setReq(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : t("pvPaywall.errRestore"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ProVisionPaywall
      open={!!req && req.reason !== "signin"}
      onRestore={restore}
      onClose={close}
      reason={req?.reason ?? "trial-available"}
      coin={req?.coin}
      nextFreeAt={access.nextFreeAt}
      busy={busy}
      error={error}
      onStartTrial={startTrial}
      onBuyPlan={buyPlan}
      onUpgradeElite={() => { setReq(null); onOpenUpgrade(); }}
      // Stays open under the sign-in window; the effect above swaps in the
      // signed-in offer (or closes it if the plan already covers it).
      onSignIn={() => { onOpenAuth(); }}
    />
  );
}
