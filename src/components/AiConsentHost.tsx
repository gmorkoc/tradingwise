import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Capacitor } from "@capacitor/core";
import { Keyboard } from "@capacitor/keyboard";
import { Browser } from "@capacitor/browser";
import { BottomSheet } from "./BottomSheet";
import { setAiConsentListener } from "../services/aiConsent";
import "../styles/AiConsent.css";

// The "Allow AI features?" prompt (see services/aiConsent.ts). Mounted once
// in App.tsx; opens whenever an AI feature calls requestAiConsent() and no
// permission is on file. Says what is sent, that it goes to OpenAI, and asks
// before anything is sent. "Not now" (or closing) sends nothing.
export default function AiConsentHost() {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const resolveRef = useRef<((ok: boolean) => void) | null>(null);

  useEffect(() => {
    setAiConsentListener((resolve) => {
      resolveRef.current = resolve;
      // Put the keyboard away so the whole sheet is visible.
      (document.activeElement as HTMLElement | null)?.blur?.();
      if (Capacitor.isNativePlatform()) Keyboard.hide().catch(() => {});
      setOpen(true);
    });
    return () => setAiConsentListener(null);
  }, []);

  const answer = (ok: boolean) => {
    setOpen(false);
    const r = resolveRef.current;
    resolveRef.current = null;
    r?.(ok);
  };

  // Privacy policy in the app's built-in browser (same as News links); the
  // sheet stays open underneath, so closing the browser returns here.
  const openPolicy = () => {
    const lang = (i18n.language || "en").slice(0, 2);
    const url = `https://www.coinhintz.io/privacy${["es", "it", "tr"].includes(lang) ? `.${lang}` : ""}.html`;
    if (Capacitor.isNativePlatform()) Browser.open({ url }).catch(() => {});
    else window.open(url, "_blank", "noopener,noreferrer");
  };

  const items = ["typed", "images", "paper", "alerts", "market"] as const;
  return (
    <BottomSheet open={open} onClose={() => answer(false)} title={t("aiConsent.title")} className="ai-consent-sheet" desktopModal>
      <div className="aic">
        <p className="aic-lead">{t("aiConsent.lead")}</p>
        <p className="aic-label">{t("aiConsent.sentLabel")}</p>
        <ul className="aic-list">
          {items.map((k) => <li key={k}>{t(`aiConsent.sent.${k}`)}</li>)}
        </ul>
        <p className="aic-label">{t("aiConsent.notSentLabel")}</p>
        <p className="aic-text">{t("aiConsent.notSent")}</p>
        <p className="aic-text">{t("aiConsent.protection")}</p>
        {/* Its own full-width row with clear space before Allow, so a tap on
            it can never land on Allow (iOS snaps near-miss taps to the
            closest button). */}
        <button type="button" className="aic-link" onClick={openPolicy}>
          <span>{t("aiConsent.privacyLink")}</span>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6" /></svg>
        </button>
        <div className="aic-actions">
          <button type="button" className="aic-btn aic-btn--primary" onClick={() => answer(true)}>{t("aiConsent.allow")}</button>
          <button type="button" className="aic-btn" onClick={() => answer(false)}>{t("aiConsent.notNow")}</button>
        </div>
        <p className="aic-foot">{t("aiConsent.foot")}</p>
      </div>
    </BottomSheet>
  );
}
