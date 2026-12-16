// coinhintz Magazine inside the app: a sheet listing the latest articles
// (magazine_posts, written daily by the magazine-write function). Tapping
// one opens its web page (www.coinhintz.io/magazine/<slug>) — in the in-app
// browser on iOS/Android, as a normal page on the web. Opened from anywhere
// with window.dispatchEvent(new Event("open-magazine")).
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Capacitor } from "@capacitor/core";
import { BottomSheet } from "./BottomSheet";
import { supabase } from "../services/supabase";
import { openInApp } from "../utils/externalLinks";
import "../styles/MagazineSheet.css";

type Item = { slug: string; title: string; description: string; published_at: string; tags: string[] };

const SITE = "https://www.coinhintz.io";

export function MagazineSheet() {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Item[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener("open-magazine", onOpen);
    return () => window.removeEventListener("open-magazine", onOpen);
  }, []);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setFailed(false);
    supabase
      .from("magazine_posts")
      .select("slug,title,description,published_at,tags")
      .order("published_at", { ascending: false })
      .limit(40)
      .then(({ data, error }) => {
        if (!alive) return;
        if (error) setFailed(true);
        else setItems((data ?? []) as Item[]);
      });
    return () => { alive = false; };
  }, [open]);

  const openPost = (slug: string) => {
    const url = `${SITE}/magazine/${slug}`;
    if (Capacitor.isNativePlatform()) openInApp(url);
    else window.location.href = `/magazine/${slug}`;
  };
  const date = (iso: string) => new Date(iso).toLocaleDateString(i18n.language, { month: "short", day: "numeric" });

  return (
    <BottomSheet open={open} onClose={() => setOpen(false)} title={t("magazine.title")} desktopModal startFull>
      <p className="mag-dek">{t("magazine.dek")}</p>
      {failed ? (
        <p className="mag-empty">{t("magazine.error")}</p>
      ) : !items ? (
        <p className="mag-empty">{t("magazine.loading")}</p>
      ) : !items.length ? (
        <p className="mag-empty">{t("magazine.empty")}</p>
      ) : (
        <ul className="mag-list">
          {items.map((p, i) => (
            <li key={p.slug}>
              <button type="button" className={`mag-item${i === 0 ? " mag-item--lead" : ""}`} onClick={() => openPost(p.slug)}>
                <span className="mag-meta">{(p.tags ?? [])[0] ?? t("magazine.analysis")} · {date(p.published_at)}</span>
                <strong className="mag-title">{p.title}</strong>
                <span className="mag-desc">{p.description}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="mag-note">{t("magazine.englishOnly")}</p>
    </BottomSheet>
  );
}
