import { Trans, useTranslation } from "react-i18next";
import type { FlowDriver } from "../services/flowDriver";

// High-Frequency Chart: a plain-words write-up under the instrument
// cluster — headline, what spot / perps / open interest did over the last
// hour, three short stats (momentum 10s, driver 1h, bots 1m) and what to
// watch next. Built only from the numbers the cluster shows.

interface Props {
  d: FlowDriver | null;
  level: number | null; // 10s momentum −2…2
  bot: { dir: "buy" | "sell" | "neutral"; enough: boolean } | null;
  fmtUsd: (v: number) => string;
}

const SMALL_USD = 1_000;

export function HfStory({ d, level, bot, fmtUsd }: Props) {
  const { t } = useTranslation();
  if (!d) return null;
  const k = "hfChart.story";
  const up = d.priceChgPct >= 0;

  const v = d.verdict;
  const headKey =
    v === "spot" || v === "perps" ? `${v}_${up ? "up" : "down"}`
    : v === "build_short" ? (d.spot.cvd > SMALL_USD ? "build_short_spotBuy" : "build_short")
    : v === "build_long" ? (d.spot.cvd < -SMALL_USD ? "build_long_spotSell" : "build_long")
    : v;

  const spotKey = Math.abs(d.spot.cvd) < SMALL_USD ? "spotFlat" : d.spot.cvd > 0 ? "spotBuy" : "spotSell";
  const perpKey = Math.abs(d.perp.cvd) < SMALL_USD ? "perpFlat" : d.perp.cvd > 0 ? "perpBuy" : "perpSell";
  const oiKey = Math.abs(d.oiChgPct) < 0.2 ? "oiFlat" : d.oiChgPct > 0 ? "oiUp" : "oiDown";
  const priceKey = Math.abs(d.priceChgPct) < 0.3 ? "priceFlat" : up ? "priceUp" : "priceDown";
  const oiTxt = `${Math.abs(d.oiChgPct).toFixed(2)}%`;
  const chgTxt = `${Math.abs(d.priceChgPct).toFixed(2)}%`;

  const momKey = level === null ? "none" : level >= 2 ? "strongBuy" : level === 1 ? "buy" : level <= -2 ? "strongSell" : level === -1 ? "sell" : "chop";
  const momTone = level === null || level === 0 ? "" : level > 0 ? " hfs-up" : " hfs-down";
  const botKey = !bot || !bot.enough || bot.dir === "neutral" ? "quiet" : bot.dir;
  const botTone = botKey === "buy" ? " hfs-up" : botKey === "sell" ? " hfs-down" : "";

  const comps = {
    up: <b className="hfs-up" />,
    down: <b className="hfs-down" />,
    n: <b />,
  };
  return (
    <article className="hfs">
      <h4 className="hfs-head">{t(`${k}.head.${headKey}`)}</h4>
      <p className="hfs-body">
        <Trans i18nKey={`${k}.${spotKey}`} values={{ usd: fmtUsd(Math.abs(d.spot.cvd)) }} components={comps} />{" "}
        <Trans i18nKey={`${k}.${perpKey}`} values={{ usd: fmtUsd(Math.abs(d.perp.cvd)) }} components={comps} />{" "}
        <Trans i18nKey={`${k}.${oiKey}`} values={{ oi: oiTxt }} components={comps} />{" "}
        <Trans i18nKey={`${k}.${priceKey}`} values={{ chg: chgTxt }} components={comps} />
      </p>
      <dl className="hfs-stats">
        <div><dt>{t(`${k}.stat.momentum`)}</dt><dd className={`hfs-stat${momTone}`}>{t(`${k}.mom.${momKey}`)}</dd></div>
        <div><dt>{t(`${k}.stat.driver`)}</dt><dd className="hfs-stat hfs-driver">{t(`${k}.driver.${v}`)}</dd></div>
        <div><dt>{t(`${k}.stat.bots`)}</dt><dd className={`hfs-stat${botTone}`}>{t(`${k}.bots.${botKey}`)}</dd></div>
      </dl>
      <h5 className="hfs-watch-h">{t(`${k}.watchTitle`)}</h5>
      <p className="hfs-watch">{t(`${k}.watch.${v}`)}</p>
    </article>
  );
}
