// Learn guides: long-form articles published as static pages at
// /learn/<slug> by scripts/build-learn.mjs (plain HTML, no JavaScript
// needed, so search engines and readers get the full text at once).
//
// Each article targets one search people actually make and links to the
// live coinhintz page that answers it ("tool"). Text is plain: the
// renderer escapes it; **double asterisks** become <strong>.
//
// Keep facts general and true across exchanges; no invented numbers.

export const UPDATED = "2026-12-15";

export const ARTICLES = [
  {
    slug: "liquidation-heatmap",
    title: "What Is a Liquidation Heatmap? How to Read One",
    metaTitle: "What Is a Liquidation Heatmap? How to Read It (Crypto Guide)",
    description: "A liquidation heatmap shows where leveraged crypto positions would be force-closed. Learn how it is built, how to read the bright zones, and how traders use it.",
    tool: { path: "/liquidationheatmap", label: "Open the live Liquidation Heatmap" },
    intro: "A liquidation heatmap is a chart that estimates where leveraged traders would be forced out of their positions. Bright bands mark price levels where a lot of liquidations are clustered. Because those forced orders can push price further once they start, many traders watch these zones as possible magnets, turning points or places to avoid putting a stop.",
    sections: [
      {
        h2: "What a liquidation is",
        p: [
          "When you trade crypto futures with leverage, you only put up part of the position's value as margin. If price moves against you far enough that your margin can no longer cover the loss, the exchange closes the position for you. That forced close is a **liquidation**.",
          "A long position is liquidated when price falls to its liquidation price; a short position is liquidated when price rises to its. The higher the leverage, the closer that price sits to the entry.",
        ],
      },
      {
        h2: "How a liquidation heatmap is built",
        p: [
          "Exchanges do not publish every trader's liquidation price, so a heatmap is an **estimate**. It is usually built from open interest (how many futures contracts are open), where those positions were likely opened, and the leverage levels traders commonly use, such as 10x, 25x, 50x or 100x.",
          "From those inputs the model works out where each group of positions would be liquidated and adds them up by price level. The result is drawn as a heatmap: price on the vertical axis, time on the horizontal axis, and colour showing how much estimated liquidation value sits at each level.",
        ],
      },
      {
        h2: "How to read it",
        ul: [
          "**Bright bands** (yellow, orange or white on most heatmaps) are price levels with a large cluster of estimated liquidations.",
          "**Bands above the current price** are mostly short liquidations. If price rises into them, shorts are force-bought, which can add fuel to the move up.",
          "**Bands below the current price** are mostly long liquidations. If price falls into them, longs are force-sold, which can speed up the drop.",
          "**Bands that disappear** after price passes through them usually mean those positions were liquidated or closed.",
          "**Bands that keep growing** over time show leverage building up at that level.",
        ],
      },
      {
        h2: "How traders use it",
        p: [
          "Large liquidation clusters often act like magnets: price tends to be drawn toward pools of liquidity, because that is where big orders can be filled. Some traders treat the nearest large cluster as a possible target for the next move.",
          "Once a cluster is hit, the burst of forced orders is often followed by a pause or a reversal, since the fuel has been used up. Traders also use the map to choose stop-loss levels: a stop placed just inside a big cluster is more likely to be swept along with everyone else's.",
        ],
      },
      {
        h2: "Limits to keep in mind",
        p: [
          "A heatmap shows **estimates**, not real orders. Real positions may use different leverage, add margin, or be closed early, and the data does not include every exchange. Treat the bright zones as areas of interest, and confirm them with price action, volume and your own plan before acting on them.",
        ],
      },
    ],
    faq: [
      { q: "Is a liquidation heatmap accurate?", a: "It is an estimate built from open interest and common leverage levels, so it shows likely areas rather than exact orders. It is most useful for spotting where leverage is concentrated." },
      { q: "Does price always go to liquidation clusters?", a: "No. Clusters often attract price, but nothing guarantees it. Use them as one input alongside trend, volume and your risk plan." },
      { q: "What is the difference between a liquidation heatmap and liquidation levels?", a: "Liquidation levels usually list the main price levels as numbers; a heatmap shows the same idea visually over time, so you can see clusters forming and being cleared." },
    ],
  },
  {
    slug: "long-short-ratio",
    title: "Long/Short Ratio Explained: What It Tells You About the Crypto Market",
    metaTitle: "Crypto Long/Short Ratio Explained (How to Read It)",
    description: "The long/short ratio compares how many traders are long versus short on a crypto futures market. Learn what the numbers mean and why extremes can be a contrarian signal.",
    tool: { path: "/long-short-ratio", label: "See the live Long/Short Ratio" },
    intro: "The long/short ratio compares how many traders are betting on price going up (long) with how many are betting on it going down (short) in a crypto futures market. It is a quick read of crowd positioning, and it is most useful at the extremes.",
    sections: [
      {
        h2: "How the ratio is calculated",
        p: [
          "In its simplest form, the ratio is the share of accounts that are net long divided by the share that are net short. A ratio of **1.0** means equal numbers on each side. Above 1.0 means more accounts are long; below 1.0 means more are short. A ratio of 2.0 means roughly two long accounts for every short one.",
          "Exchanges publish a few versions. The **account ratio** counts traders, so a small account counts the same as a whale. The **position ratio** (often for top traders) weighs by position size, which shows where the bigger money is leaning. The two can disagree, and that difference is often informative.",
        ],
      },
      {
        h2: "How to read it",
        ul: [
          "**Rising ratio with rising price**: longs are joining the move; the trend has participation.",
          "**Very high ratio**: the crowd is heavily long. If price turns down, many longs may be forced out at once, which can speed up a drop.",
          "**Very low ratio**: the crowd is heavily short. A move up can squeeze shorts and trigger a sharp rally.",
          "**Retail long, top traders short** (or the reverse): large accounts are positioned against the crowd, which some traders read as a warning.",
        ],
      },
      {
        h2: "Why extremes matter more than the number",
        p: [
          "Every futures contract has a buyer and a seller, so total long and short **size** is always equal. The ratio measures how many traders are on each side, not how much money. A high ratio therefore often means many smaller traders are long against fewer, larger shorts.",
          "That is why traders often treat extreme readings as **contrarian**: when almost everyone is on one side, there are few people left to push price further that way, and a lot of positions that could be forced to close the other way.",
        ],
      },
      {
        h2: "Using it with other data",
        p: [
          "The ratio works best alongside **funding rates** (are longs paying shorts heavily?), **open interest** (is new leverage being added?) and **liquidation levels** (where would crowded positions be forced out?). When several of these point to a crowded trade, the risk of a sharp move against the crowd goes up.",
        ],
      },
    ],
    faq: [
      { q: "What is a good long/short ratio?", a: "There is no single good number. Readings near 1.0 are balanced; what matters most is how far the ratio is from its usual range for that coin and exchange." },
      { q: "Is a high long/short ratio bullish?", a: "Not necessarily. It shows many traders are long, which can become bearish if price turns, because crowded longs may be liquidated." },
      { q: "Why do different sites show different ratios?", a: "They use different exchanges and different versions of the ratio (by accounts or by position size, all traders or top traders)." },
    ],
  },
  {
    slug: "funding-rate",
    title: "Crypto Funding Rates Explained: How Perpetual Futures Stay on Price",
    metaTitle: "Crypto Funding Rate Explained: Positive vs Negative Funding",
    description: "Funding rates are regular payments between long and short traders on perpetual futures. Learn how they work, what positive and negative funding mean, and how traders read them.",
    tool: { path: "/fundingbot", label: "Check live funding rates" },
    intro: "Perpetual futures never expire, so exchanges need another way to keep their price close to the real (spot) price. That mechanism is the **funding rate**: a small payment exchanged between long and short traders at regular intervals.",
    sections: [
      {
        h2: "How funding works",
        p: [
          "When the perpetual contract trades **above** the spot price, funding is usually **positive** and longs pay shorts. That makes holding a long more expensive and encourages traders to short, pulling the contract back toward spot.",
          "When the contract trades **below** spot, funding is usually **negative** and shorts pay longs. Payments happen at fixed times, commonly every 8 hours on major exchanges, though some contracts settle every 4 hours or every hour.",
          "Funding is paid between traders, not to the exchange. You only pay or receive it if you hold a position at the moment funding is settled.",
        ],
      },
      {
        h2: "What the rate tells you",
        ul: [
          "**Slightly positive** funding is normal in a calm or rising market.",
          "**High positive** funding means longs are crowded and paying a premium to stay in. This often appears near local tops.",
          "**Negative** funding means shorts are crowded. In a falling market it confirms bearish sentiment; after a long drop it can hint that sellers are exhausted.",
          "**Funding flipping sign** shows a change in which side is in control.",
        ],
      },
      {
        h2: "What it costs you",
        p: [
          "A funding rate is quoted per interval, so a rate that looks tiny adds up. A position held for days pays (or earns) funding many times. Check the current rate before opening a leveraged position you plan to hold, especially when funding is high.",
        ],
      },
      {
        h2: "Reading funding with other data",
        p: [
          "Funding is most useful next to **open interest** and the **long/short ratio**. Rising price with rising open interest and very high funding means new leveraged longs are piling in, which can end in a long squeeze. Falling price with deeply negative funding can set up a short squeeze.",
          "Comparing funding across exchanges also shows where the crowd is most one-sided, and large gaps between exchanges are what funding-rate arbitrage strategies look for.",
        ],
      },
    ],
    faq: [
      { q: "Is positive funding bullish?", a: "It shows longs are paying to hold their positions, so sentiment is bullish. Very high positive funding can be a warning that longs are crowded." },
      { q: "How often is funding paid?", a: "It depends on the exchange and contract. Every 8 hours is common on major exchanges; some contracts use 4-hour or 1-hour intervals." },
      { q: "Do I pay funding on spot trades?", a: "No. Funding applies only to perpetual futures positions held at the settlement time." },
    ],
  },
  {
    slug: "open-interest",
    title: "Open Interest in Crypto: What It Is and How to Read It",
    metaTitle: "Open Interest in Crypto Explained (With Price Examples)",
    description: "Open interest is the total value of crypto futures contracts that are still open. Learn how to read rising and falling open interest together with price.",
    tool: { path: "/chart/bitcoin", label: "See Bitcoin open interest on the live chart" },
    intro: "Open interest (OI) is the total number or value of futures and perpetual contracts that are still open on a market. Unlike volume, which counts every trade, open interest only changes when positions are opened or closed, so it shows how much leverage is in the market right now.",
    sections: [
      {
        h2: "How open interest changes",
        ul: [
          "**OI goes up** when a new buyer and a new seller open a contract together: new money and new leverage enter the market.",
          "**OI goes down** when positions are closed, either by traders taking profit or cutting losses, or by liquidations.",
          "**OI stays flat** when an existing position simply changes hands from one trader to another.",
        ],
      },
      {
        h2: "Reading open interest with price",
        p: [
          "Open interest alone does not say whether traders are long or short, because every contract has both. Its meaning comes from combining it with the direction of price:",
        ],
        ul: [
          "**Price up, OI up**: new positions are backing the move up. The trend has fresh fuel.",
          "**Price up, OI down**: the rise is mostly shorts closing (a short squeeze) rather than new buying. It can fade once the squeeze ends.",
          "**Price down, OI up**: new shorts are pressing the move down, or longs are adding as price falls.",
          "**Price down, OI down**: longs are closing or being liquidated. Selling can ease once the forced exits are done.",
        ],
      },
      {
        h2: "Why traders watch it",
        p: [
          "Very high open interest means a lot of leverage is waiting in the market. That leverage has to unwind at some point, and when it does, through liquidations or mass closing, price can move sharply. A sudden large drop in open interest during a fast move is often the sign of a liquidation cascade.",
          "Open interest is often read together with **funding rates** and the **long/short ratio**, which help show which side the new leverage is on.",
        ],
      },
    ],
    faq: [
      { q: "Is rising open interest bullish?", a: "Only together with price. Rising OI with rising price supports the move up; rising OI with falling price supports the move down." },
      { q: "What is the difference between open interest and volume?", a: "Volume counts every contract traded in a period. Open interest counts contracts still open at a moment, so it measures positions, not activity." },
      { q: "Why does open interest drop after a big move?", a: "Large moves trigger liquidations and profit-taking, which close positions and reduce open interest." },
    ],
  },
  {
    slug: "crypto-liquidations",
    title: "Crypto Liquidations Explained: How They Happen and How to Avoid Them",
    metaTitle: "Crypto Liquidation Explained: Liquidation Price, Margin & Cascades",
    description: "Learn what a crypto liquidation is, how your liquidation price is set by leverage and margin, why liquidation cascades happen, and how to avoid being liquidated.",
    tool: { path: "/liquidationheatmap", label: "See where liquidations are clustered now" },
    intro: "A liquidation is the forced closing of a leveraged position when its margin can no longer cover the loss. It is the single biggest risk in futures trading, and understanding how it works is the best way to avoid it.",
    sections: [
      {
        h2: "Margin, leverage and the liquidation price",
        p: [
          "With leverage you control a position larger than the money you put up. That money is your **margin**. The exchange also sets a **maintenance margin**: the minimum your account must hold to keep the position open.",
          "Your **liquidation price** is the price at which your remaining margin falls to that maintenance level. As a rough guide, with 10x leverage a move of a little under 10% against you can be enough; with 50x, a move of around 2% can do it. Exchanges show the exact liquidation price for every position, and fees and funding move it slightly over time.",
        ],
      },
      {
        h2: "Isolated vs cross margin",
        ul: [
          "**Isolated margin**: only the margin assigned to that position is at risk. If it is liquidated, the rest of your balance is untouched.",
          "**Cross margin**: your whole futures balance backs all open positions. A liquidation price sits further away, but a bad trade can take your entire balance with it.",
        ],
      },
      {
        h2: "Liquidation cascades",
        p: [
          "When price reaches a level where many positions are liquidated, the exchange closes them with market orders. Liquidated longs become forced sells, which push price lower and hit the next group of liquidation prices. That chain reaction is a **liquidation cascade**, and it explains many of crypto's sudden wicks.",
          "Cascades also run upward: liquidated shorts become forced buys, which can trigger a **short squeeze**.",
        ],
      },
      {
        h2: "How to avoid being liquidated",
        ul: [
          "Use **lower leverage**. It moves your liquidation price further from your entry.",
          "Always use a **stop-loss** that closes the trade well before the liquidation price.",
          "**Size positions by risk**: decide how much of your account you are willing to lose, then size the trade so the stop-loss costs only that.",
          "Prefer **isolated margin** for single trades, so one mistake cannot drain your whole account.",
          "Check **liquidation heatmaps** and avoid placing your stop or liquidation price inside a big cluster.",
        ],
      },
    ],
    faq: [
      { q: "Can I lose more than my margin?", a: "On most major exchanges, losses on an isolated position are limited to its margin. With cross margin, your whole futures balance can be used." },
      { q: "Does a stop-loss prevent liquidation?", a: "A stop-loss closes the trade at your chosen price, before liquidation, as long as it fills. In very fast moves it can fill at a worse price." },
      { q: "Why do liquidations cause big wicks?", a: "Liquidations are executed as market orders, and when many happen at once they push price sharply, which can trigger more liquidations." },
    ],
  },
  {
    slug: "how-to-read-candlestick-charts",
    title: "How to Read Candlestick Charts for Crypto Trading",
    metaTitle: "How to Read Crypto Candlestick Charts (Beginner Guide)",
    description: "Learn how to read crypto candlestick charts: what the body and wicks mean, how timeframes work, and the common candle patterns traders look for.",
    tool: { path: "/chart/bitcoin", label: "Open a live Bitcoin candlestick chart" },
    intro: "Candlestick charts are the standard way to show price in crypto trading. Each candle sums up what price did over one period, such as one hour or one day, and together they show the trend, momentum and turning points at a glance.",
    sections: [
      {
        h2: "The parts of a candle",
        ul: [
          "**Open**: the price at the start of the period.",
          "**Close**: the price at the end of the period.",
          "**High** and **low**: the highest and lowest prices reached during the period.",
          "**Body**: the thick part between open and close. Green (or hollow) means close was above open; red (or filled) means close was below open.",
          "**Wicks** (shadows): the thin lines above and below the body, reaching to the high and the low.",
        ],
      },
      {
        h2: "What candles tell you",
        p: [
          "A **long body** shows strong buying (green) or selling (red) that held to the close. A **small body** shows indecision. **Long wicks** show that price went far in one direction but was pushed back: a long lower wick means buyers stepped in below; a long upper wick means sellers pushed back from above.",
        ],
      },
      {
        h2: "Timeframes",
        p: [
          "Each candle covers one timeframe: 1 minute, 1 hour, 1 day, 1 week and so on. Higher timeframes are slower but more reliable; lower timeframes show more detail and more noise. Many traders check the trend on a higher timeframe, such as the daily, and look for entries on a lower one, such as the 1-hour.",
        ],
      },
      {
        h2: "Common candlestick patterns",
        ul: [
          "**Doji**: open and close are almost equal. A sign of indecision, most useful after a strong move.",
          "**Hammer**: a small body near the top with a long lower wick, after a decline. Buyers rejected lower prices.",
          "**Shooting star**: a small body near the bottom with a long upper wick, after a rise. Sellers rejected higher prices.",
          "**Bullish engulfing**: a green body that fully covers the previous red body, often at the end of a decline.",
          "**Bearish engulfing**: a red body that fully covers the previous green body, often at the end of a rise.",
        ],
      },
      {
        h2: "Using patterns well",
        p: [
          "A single candle is rarely enough. Patterns carry more weight when they appear at **support or resistance**, come with **higher volume**, and agree with the **higher-timeframe trend**. Wait for the candle to close before reading it: until then its shape can still change completely.",
        ],
      },
    ],
    faq: [
      { q: "What does a green candle mean?", a: "The price closed higher than it opened during that period." },
      { q: "Which timeframe is best for beginners?", a: "Higher timeframes such as 4-hour and daily are calmer and easier to read than 1-minute or 5-minute charts." },
      { q: "Are candlestick patterns reliable?", a: "They show who was in control during a period. They work best combined with support and resistance, volume and the overall trend." },
    ],
  },
  {
    slug: "rsi-indicator",
    title: "RSI Indicator Explained: How to Use the Relative Strength Index in Crypto",
    metaTitle: "RSI Indicator for Crypto: Overbought, Oversold & Divergence",
    description: "The RSI measures the speed and size of recent price moves on a 0 to 100 scale. Learn what overbought and oversold mean, how divergence works, and common RSI mistakes.",
    tool: { path: "/chart/bitcoin", label: "Add RSI to a live chart" },
    intro: "The Relative Strength Index (RSI) is a momentum indicator that compares the size of recent gains with recent losses and shows the result on a scale from 0 to 100. It is one of the most widely used indicators in crypto trading.",
    sections: [
      {
        h2: "How RSI works",
        p: [
          "The standard RSI looks at the last **14 candles**. When recent gains are larger than recent losses, RSI rises; when losses dominate, it falls. Because it is based on candles, a 14-period RSI on a daily chart covers 14 days, while on a 1-hour chart it covers 14 hours.",
        ],
      },
      {
        h2: "Overbought and oversold",
        ul: [
          "**Above 70**: commonly called overbought. Price has risen fast and may be stretched.",
          "**Below 30**: commonly called oversold. Price has fallen fast and may be stretched.",
          "**Around 50**: momentum is balanced. Many traders use 50 as a simple trend filter: above it favours longs, below it favours shorts.",
        ],
        p2: [
          "Overbought does not mean price must fall. In strong uptrends RSI can stay above 70 for a long time, and in strong downtrends below 30. Selling only because RSI is above 70 is one of the most common beginner mistakes.",
        ],
      },
      {
        h2: "Divergence",
        p: [
          "Divergence is often the most useful RSI signal. **Bearish divergence** is when price makes a higher high but RSI makes a lower high: the move up is losing strength. **Bullish divergence** is when price makes a lower low but RSI makes a higher low: selling pressure is fading.",
          "Divergence is a warning, not a trigger. It can last through several more swings before price turns, so traders usually wait for confirmation, such as a break of a trendline or a key level.",
        ],
      },
      {
        h2: "Tips for using RSI",
        ul: [
          "Check RSI on more than one timeframe; a daily oversold reading carries more weight than a 5-minute one.",
          "Combine it with support and resistance: an oversold RSI at a major support level is stronger than one in the middle of nowhere.",
          "In a strong trend, look for RSI pullbacks toward 40 to 50 (uptrend) or 50 to 60 (downtrend) as possible continuation entries.",
        ],
      },
    ],
    faq: [
      { q: "What is the best RSI setting for crypto?", a: "The standard 14 periods is the most common. Shorter settings react faster but give more false signals." },
      { q: "Is RSI above 70 a sell signal?", a: "Not on its own. In strong uptrends RSI can stay above 70 for a long time. Use it with trend, levels and divergence." },
      { q: "What timeframe should I use RSI on?", a: "Any timeframe works; higher timeframes give fewer but more meaningful signals." },
    ],
  },
  {
    slug: "position-size-risk-reward",
    title: "How to Size a Crypto Trade: Position Size, Stop-Loss and Risk/Reward",
    metaTitle: "Crypto Position Size & Risk/Reward Ratio: How to Calculate",
    description: "Learn how to size crypto trades by risk: the 1% rule, how a stop-loss sets your position size, how leverage fits in, and how to use the risk/reward ratio.",
    tool: { path: "/riskcalc", label: "Use the position size calculator" },
    intro: "Most traders think first about where to enter. Professionals think first about how much they could lose. Sizing every trade by risk keeps any single loss small, so a losing streak never ends your trading.",
    sections: [
      {
        h2: "Step 1: decide your risk per trade",
        p: [
          "Pick the share of your account you are willing to lose if the trade fails. Many traders use **1%** (some 0.5% to 2%). With a $5,000 account, 1% risk means a losing trade costs about $50, no matter which coin or leverage you use.",
        ],
      },
      {
        h2: "Step 2: place the stop-loss first",
        p: [
          "Put your stop where the trade idea is proven wrong, for example just below the support you are buying from. The distance from entry to stop, in percent, is your **stop distance**.",
        ],
      },
      {
        h2: "Step 3: calculate the position size",
        p: [
          "**Position size = amount at risk ÷ stop distance.** If you risk $50 and your stop is 2% away, the position size is $50 ÷ 0.02 = $2,500. If the stop is 5% away, the size is $1,000. A wider stop means a smaller position for the same risk.",
          "Leverage only changes how much margin you need to open that position; it does not change the size you should trade. A $2,500 position needs $250 of margin at 10x or $500 at 5x, and the risk at the stop is $50 either way. Make sure the liquidation price is well beyond the stop.",
        ],
      },
      {
        h2: "The risk/reward ratio",
        p: [
          "Risk/reward compares what you stand to lose (entry to stop) with what you aim to gain (entry to target). A trade risking 2% to make 6% has a **1:3** risk/reward.",
          "The ratio sets how often you need to be right. At 1:1 you must win more than half of your trades to make money; at 1:3 you can be wrong most of the time and still come out ahead, before fees. Many traders skip any setup below about 1:2.",
        ],
      },
      {
        h2: "Common mistakes",
        ul: [
          "Choosing the position size first and the stop afterwards, then moving the stop to fit.",
          "Using leverage to make a trade bigger instead of to use less margin.",
          "Moving a stop further away once the trade goes against you.",
          "Forgetting fees and funding, which eat into small targets.",
        ],
      },
    ],
    faq: [
      { q: "What is the 1% rule in trading?", a: "Risking no more than about 1% of your account on any single trade, by sizing the position from the stop-loss distance." },
      { q: "Does higher leverage mean more risk?", a: "The risk is set by position size and stop distance. Higher leverage lets you open the same position with less margin, but moves the liquidation price closer, which is dangerous without a stop." },
      { q: "What is a good risk/reward ratio?", a: "Many traders look for at least 1:2, meaning the target is twice as far as the stop." },
    ],
  },
];
