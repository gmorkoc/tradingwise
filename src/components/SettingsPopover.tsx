import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import i18n from "../i18n";
import "../styles/SettingsPopover.css";

// Desktop web, signed out: the gear opens this dropdown card under the
// button (Coinbase "Language and region" look) instead of the side drawer.

const LANGUAGES = [
  { code: "en", name: "English", region: "United States" },
  { code: "es", name: "Español", region: "España" },
  { code: "tr", name: "Türkçe", region: "Türkiye" },
  { code: "it", name: "Italiano", region: "Italia" },
];

interface Props {
  open: boolean;
  onClose: () => void;
  theme: "dark" | "light";
  setTheme: (t: "dark" | "light" | "system") => void;
  autoRefresh: boolean;
  setAutoRefresh: (v: boolean) => void;
  onOpenContact: () => void;
  onOpenAssetCalc: () => void;
  onOpenLeverage: () => void;
  onOpenLearn: () => void;
  onOpenTutorials: () => void;
  /** Trading Guide's articles live in the side drawer. */
  onOpenGuide: () => void;
}

const Chev = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
);

export function SettingsPopover({
  open, onClose, theme, setTheme, autoRefresh, setAutoRefresh, onOpenContact,
  onOpenAssetCalc, onOpenLeverage, onOpenLearn, onOpenTutorials, onOpenGuide,
}: Props) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);

  const readMode = (): "light" | "dark" | "system" => {
    try {
      const s = localStorage.getItem("theme");
      if (s === "light" || s === "dark") return s;
    } catch { /* ignore */ }
    const sys = window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    return theme === sys ? "system" : theme;
  };
  const [themeMode, setThemeMode] = useState(readMode);
  useEffect(() => { if (open) setThemeMode(readMode()); }, [open, theme]); // eslint-disable-line react-hooks/exhaustive-deps
  const [langOpen, setLangOpen] = useState(false);
  useEffect(() => { if (!open) setLangOpen(false); }, [open]);

  // Close on outside click (the gear button toggles it itself) and Escape.
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      const el = e.target as Element | null;
      if (ref.current?.contains(el as Node)) return;
      if (el?.closest?.(".top-nav-icon-btn--settings")) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, onClose]);

  if (!open) return null;
  const curCode = LANGUAGES.find((l) => i18n.language?.startsWith(l.code))?.code ?? "en";

  return (
    <div className="stp" ref={ref} role="dialog" aria-label={t("drawer.settings")}>
      <div className="stp-title">{t("drawer.settings")}</div>

      <div className="stp-row">
        <span className="stp-label">{t("drawer.theme")}</span>
        <div className="stp-seg" role="radiogroup" aria-label={t("drawer.theme")}>
          {(["light", "dark", "system"] as const).map((opt) => {
            const on = themeMode === opt;
            return (
              <button
                key={opt}
                type="button"
                role="radio"
                aria-checked={on}
                className={`stp-seg-btn${on ? " stp-seg-btn--on" : ""}`}
                onClick={() => { setTheme(opt); setThemeMode(opt); }}
              >
                {opt === "light" ? t("drawer2.light", "Light") : opt === "dark" ? t("drawer2.dark", "Dark") : t("drawer2.system", "System")}
              </button>
            );
          })}
        </div>
      </div>

      <div className="stp-row">
        <span className="stp-label">{t("drawer.autoRefresh")}</span>
        <label className="stp-switch">
          <input type="checkbox" checked={autoRefresh} onChange={(e) => setAutoRefresh(e.target.checked)} />
          <span className="stp-switch-track" />
        </label>
      </div>

      <div className="stp-row">
        <span className="stp-label">{t("drawer.language")}</span>
        <button
          type="button"
          className={`stp-lang-btn${langOpen ? " stp-lang-btn--open" : ""}`}
          aria-haspopup="listbox"
          aria-expanded={langOpen}
          onClick={() => setLangOpen((v) => !v)}
        >
          {LANGUAGES.find((l) => l.code === curCode)?.name}
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
        </button>
      </div>
      {langOpen && (
      <ul className="stp-langs" role="listbox" aria-label={t("drawer.language")}>
        {LANGUAGES.map((l) => {
          const on = l.code === curCode;
          return (
            <li key={l.code}>
              <button
                type="button"
                role="option"
                aria-selected={on}
                className="stp-lang"
                onClick={() => {
                  i18n.changeLanguage(l.code);
                  try { localStorage.setItem("lang", l.code); } catch { /* noop */ }
                  setLangOpen(false);
                }}
              >
                <span className="stp-lang-text">
                  <b>{l.name}</b>
                  <span>{l.region}</span>
                </span>
                {on && (
                  <svg className="stp-check" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
                )}
              </button>
            </li>
          );
        })}
      </ul>
      )}

      <div className="stp-sub">{t("drawer2.tools", "Tools")}</div>
      {([
        [t("drawer2.assetCalculator", "Asset Calculator"), onOpenAssetCalc],
        [t("drawer.leverageBtn"), onOpenLeverage],
        [t("drawer.patternsBtn"), onOpenLearn],
        [t("drawer2.tradingTutorials", "Trading Tutorials"), onOpenTutorials],
      ] as const).map(([label, fn]) => (
        <button key={label} type="button" className="stp-link" onClick={() => { onClose(); fn(); }}>
          <span>{label}</span>
          <Chev />
        </button>
      ))}

      <div className="stp-sep" />
      <button type="button" className="stp-link" onClick={() => { onClose(); onOpenGuide(); }}>
        <span>{t("drawer2.tradingGuide", "Trading Guide")}</span>
        <Chev />
      </button>
      <button type="button" className="stp-link" onClick={() => { onClose(); onOpenContact(); }}>
        <span>{t("drawer2.contact", "Contact")}</span>
        <Chev />
      </button>
    </div>
  );
}
