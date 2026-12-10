import { Capacitor } from "@capacitor/core";
import { Browser } from "@capacitor/browser";

// iPhone app: every external link (an <a href> to another site, or a
// window.open of an http(s) URL) opens in the in-app browser
// (SFSafariViewController — slides up over the app, "Done" returns)
// instead of throwing the user out to Safari. Web is untouched.
//
// Exceptions that must leave the app: mailto:/tel:/sms: and App Store links.

const isExternalHttp = (url: string) => {
  try {
    const u = new URL(url, window.location.href);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    if (u.origin === window.location.origin) return false;
    if (/(^|\.)apps\.apple\.com$/.test(u.hostname)) return false; // let iOS open the App Store
    return true;
  } catch {
    return false;
  }
};

// One in-app browser per tap: the same link opened twice in a row (this
// document listener + a component's own handler) made the second
// Browser.open fail. Never fall back to navigating the web view — iOS
// hands that to Safari; retry once in-app instead.
let lastOpen = { url: "", at: 0 };
export const openInApp = (url: string) => {
  const abs = new URL(url, window.location.href).toString();
  const now = Date.now();
  if (abs === lastOpen.url && now - lastOpen.at < 1500) return;
  lastOpen = { url: abs, at: now };
  Browser.open({ url: abs, presentationStyle: "popover" }).catch(() => {
    window.setTimeout(() => { Browser.open({ url: abs, presentationStyle: "popover" }).catch(() => {}); }, 450);
  });
};

let installed = false;
export function installInAppLinks() {
  if (installed || !Capacitor.isNativePlatform()) return;
  installed = true;

  // Plain links.
  document.addEventListener(
    "click",
    (e) => {
      if (e.defaultPrevented) return;
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a) return;
      const href = a.getAttribute("href") ?? "";
      if (!isExternalHttp(href)) return;
      e.preventDefault();
      openInApp(a.href);
    },
    true,
  );

  // Scripted window.open(...) of external pages.
  const nativeOpen = window.open.bind(window);
  window.open = ((url?: string | URL, target?: string, features?: string) => {
    const u = url ? url.toString() : "";
    if (u && isExternalHttp(u)) {
      openInApp(u);
      return null;
    }
    return nativeOpen(url as string, target, features);
  }) as typeof window.open;
}
