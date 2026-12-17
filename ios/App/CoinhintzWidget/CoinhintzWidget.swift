import WidgetKit
import SwiftUI
import AppIntents

// Coinhintz Home Screen widgets (Coinbase-style: clean system background,
// coin logo left, price + change right, "As of … ago" footer).
//   Watchlist   — small: 3 coins · medium: 3 coins + search · large: search bar + 6 coins
//   Asset Price — small: one coin, big price
//   Search      — small: one tap into the app's coin search
// Widgets can't take typing, so search opens the app straight into coin
// search (io.coinhintz.app://search). The app shares the watchlist and its
// language through the App Group (WidgetBridgePlugin.swift); prices come
// from Binance's public market data (same source as the iOS app) and coin
// logos from CoinCap's icon CDN (same as the app), refreshed ~every 15 min.

private let appGroup = "group.io.coinhintz.app"
private let watchlistKey = "widgetWatchlist"
private let langKey = "widgetLang"
private let defaultCoins: [WatchCoin] = [
    WatchCoin(id: "bitcoin", symbol: "BTC", name: "Bitcoin"),
    WatchCoin(id: "ethereum", symbol: "ETH", name: "Ethereum"),
    WatchCoin(id: "solana", symbol: "SOL", name: "Solana"),
    WatchCoin(id: "ripple", symbol: "XRP", name: "XRP"),
    WatchCoin(id: "binancecoin", symbol: "BNB", name: "BNB"),
    WatchCoin(id: "dogecoin", symbol: "DOGE", name: "Dogecoin"),
]

struct WatchCoin: Codable, Hashable {
    let id: String
    let symbol: String
    let name: String
}

struct Quote: Hashable {
    let coin: WatchCoin
    let price: Double?
    let change: Double?
    let icon: Data?
}

struct WatchEntry: TimelineEntry {
    let date: Date
    let quotes: [Quote]
    let lang: String
}

// MARK: - Text (en / es / it / tr, following the app's language)

private func tr(_ key: String, _ lang: String) -> String {
    let table: [String: [String: String]] = [
        "watchlist": ["en": "Watchlist", "es": "Seguimiento", "it": "Watchlist", "tr": "İzleme listesi"],
        "watchlistDesc": ["en": "Track the prices of the coins in your watchlist.",
                          "es": "Sigue los precios de las monedas de tu lista.",
                          "it": "Segui i prezzi delle monete nella tua watchlist.",
                          "tr": "İzleme listendeki coinlerin fiyatlarını takip et."],
        "asset": ["en": "Asset Price", "es": "Precio del activo", "it": "Prezzo dell'asset", "tr": "Varlık fiyatı"],
        "assetDesc": ["en": "Stay up to date with your favorite coin.",
                      "es": "Mantente al día con tu moneda favorita.",
                      "it": "Resta aggiornato sulla tua moneta preferita.",
                      "tr": "Favori coinini takipte kal."],
        "searchTitle": ["en": "Search", "es": "Buscar", "it": "Cerca", "tr": "Ara"],
        "searchDesc": ["en": "Jump straight into coin search.",
                       "es": "Ve directo a la búsqueda de monedas.",
                       "it": "Vai subito alla ricerca delle monete.",
                       "tr": "Doğrudan coin aramasına git."],
        "search": ["en": "Search", "es": "Buscar", "it": "Cerca", "tr": "Ara"],
        "searchCoins": ["en": "Search coins", "es": "Buscar monedas", "it": "Cerca monete", "tr": "Coin ara"],
        "iconDesc": ["en": "Quick access to Coinhintz",
                     "es": "Acceso rápido a Coinhintz",
                     "it": "Accesso rapido a Coinhintz",
                     "tr": "Coinhintz'e hızlı erişim"],
        // Agent ready widget ("Agent ready" is the product name: never translated).
        "agentDesc": ["en": "Ask Agent ready anything about the market.",
                      "es": "Pregunta a Agent ready lo que quieras del mercado.",
                      "it": "Chiedi ad Agent ready qualsiasi cosa sul mercato.",
                      "tr": "Agent ready'e piyasa hakkında her şeyi sor."],
        // Widget title (product name kept as-is).
        "askAgentTitle": ["en": "Ask Agent ready", "es": "Pregunta a Agent ready",
                          "it": "Chiedi ad Agent ready", "tr": "Agent ready'e sor"],
        // Inside the "input": an inviting prompt, not a plain placeholder.
        // Fallback when there's no price yet.
        "askAgent": ["en": "What's your next move?", "es": "¿Cuál es tu próximo movimiento?",
                     "it": "Qual è la tua prossima mossa?", "tr": "Sıradaki hamlen ne?"],
        // Live: "<coin> is up/down <x>%. Ask why…" (1 = coin name, 2 = %).
        "askUp": ["en": "%1$@'s up %2$@%%. Ask why…", "es": "%1$@ sube un %2$@%%. Pregunta por qué…",
                  "it": "%1$@ sale del %2$@%%. Chiedi perché…", "tr": "%1$@ %%%2$@ yükseldi. Nedenini sor…"],
        "askDown": ["en": "%1$@'s down %2$@%%. Ask why…", "es": "%1$@ baja un %2$@%%. Pregunta por qué…",
                    "it": "%1$@ scende del %2$@%%. Chiedi perché…", "tr": "%1$@ %%%2$@ düştü. Nedenini sor…"],
        "qHeading": ["en": "Buy or sell %@ now?", "es": "¿Comprar o vender %@ ahora?",
                     "it": "Comprare o vendere %@ ora?", "tr": "%@ şimdi alınır mı satılır mı?"],
        "qMarket": ["en": "What's moving the market today?", "es": "¿Qué mueve el mercado hoy?",
                    "it": "Cosa muove il mercato oggi?", "tr": "Bugün piyasayı ne hareket ettiriyor?"],
        // Picked from today's move (BTC's 24h change; qMarket when unknown).
        "qUp": ["en": "Why is crypto up today?", "es": "¿Por qué sube cripto hoy?",
                "it": "Perché le crypto salgono oggi?", "tr": "Kripto bugün neden yükseliyor?"],
        "qDown": ["en": "Why is crypto down today?", "es": "¿Por qué baja cripto hoy?",
                  "it": "Perché le crypto scendono oggi?", "tr": "Kripto bugün neden düşüyor?"],
        "qSetup": ["en": "Best setup right now?", "es": "¿Mejor setup ahora?",
                   "it": "Miglior setup ora?", "tr": "Şu an en iyi kurulum?"],
        "agentSignIn": ["en": "Sign in to chat with Agent ready",
                        "es": "Inicia sesión para chatear con Agent ready",
                        "it": "Accedi per chattare con Agent ready",
                        "tr": "Agent ready ile sohbet için giriş yap"],
        "agentUpgrade": ["en": "Agent ready is included with Elite",
                         "es": "Agent ready está incluido en Elite",
                         "it": "Agent ready è incluso in Elite",
                         "tr": "Agent ready Elite'e dahildir"],
        "signIn": ["en": "Sign in", "es": "Iniciar sesión", "it": "Accedi", "tr": "Giriş yap"],
        "seePlans": ["en": "See Elite", "es": "Ver Elite", "it": "Vedi Elite", "tr": "Elite'i gör"],
    ]
    return table[key]?[lang] ?? table[key]?["en"] ?? key
}

/// "As of 9 min ago" with a live-counting relative time.
private func asOf(_ date: Date, _ lang: String) -> Text {
    let rel = Text(date, style: .relative)
    switch lang {
    case "es": return Text("Hace ") + rel
    case "it": return rel + Text(" fa")
    case "tr": return rel + Text(" önce")
    default: return Text("As of ") + rel + Text(" ago")
    }
}

private func deviceLang() -> String {
    let code = Locale.preferredLanguages.first?.prefix(2).lowercased() ?? "en"
    return ["en", "es", "it", "tr"].contains(code) ? code : "en"
}

// MARK: - Data

private func loadWatchlist() -> (coins: [WatchCoin], lang: String) {
    let d = UserDefaults(suiteName: appGroup)
    var coins = defaultCoins
    if let data = d?.data(forKey: watchlistKey),
       let saved = try? JSONDecoder().decode([WatchCoin].self, from: data), !saved.isEmpty {
        coins = saved
    }
    return (coins, d?.string(forKey: langKey) ?? deviceLang())
}

private struct Ticker: Decodable {
    let symbol: String
    let lastPrice: String
    let priceChangePercent: String
}

private let base = "https://data-api.binance.vision/api/v3"

private func fetchQuotes(_ coins: [WatchCoin]) async -> [Quote] {
    let pairs = coins.map { "\($0.symbol)USDT" }
    var tickers: [String: Ticker] = [:]
    // One call for all prices. A pair Binance doesn't list fails the whole
    // batch, so fall back to one call per coin.
    if let list = await get([Ticker].self, "\(base)/ticker/24hr?symbols=\(jsonArray(pairs))") {
        for t in list { tickers[t.symbol] = t }
    } else {
        await withTaskGroup(of: Ticker?.self) { group in
            for p in pairs { group.addTask { await get(Ticker.self, "\(base)/ticker/24hr?symbol=\(p)") } }
            for await t in group { if let t { tickers[t.symbol] = t } }
        }
    }
    var icons: [String: Data] = [:]
    await withTaskGroup(of: (String, Data?).self) { group in
        for c in coins { group.addTask { (c.symbol, await icon(c.symbol)) } }
        for await (s, d) in group { if let d { icons[s] = d } }
    }
    return coins.map { c in
        let t = tickers["\(c.symbol)USDT"]
        return Quote(coin: c, price: t.flatMap { Double($0.lastPrice) },
                     change: t.flatMap { Double($0.priceChangePercent) }, icon: icons[c.symbol])
    }
}

private func iconFile(_ symbol: String) -> URL? {
    FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup)?
        .appendingPathComponent("icon-\(symbol.lowercased()).png")
}

/// Coin logo, cached in the App Group so each is downloaded once.
private func icon(_ symbol: String) async -> Data? {
    if let f = iconFile(symbol), let d = try? Data(contentsOf: f) { return d }
    guard let u = URL(string: "https://assets.coincap.io/assets/icons/\(symbol.lowercased())@2x.png"),
          let (data, resp) = try? await URLSession.shared.data(from: u),
          (resp as? HTTPURLResponse)?.statusCode == 200, UIImage(data: data) != nil else { return nil }
    if let f = iconFile(symbol) { try? data.write(to: f) }
    return data
}

private func jsonArray(_ items: [String]) -> String {
    let s = "[" + items.map { "\"\($0)\"" }.joined(separator: ",") + "]"
    return s.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? s
}

private func get<T: Decodable>(_ type: T.Type, _ url: String) async -> T? {
    guard let u = URL(string: url) else { return nil }
    var req = URLRequest(url: u)
    req.timeoutInterval = 10
    guard let (data, resp) = try? await URLSession.shared.data(for: req),
          (resp as? HTTPURLResponse)?.statusCode == 200 else { return nil }
    return try? JSONDecoder().decode(T.self, from: data)
}

// MARK: - Coin picker ("Edit Widget")

/// Every coin the app knows (sent by the app), watchlist first.
private func loadCatalog() -> [WatchCoin] {
    let d = UserDefaults(suiteName: appGroup)
    var all: [WatchCoin] = []
    if let data = d?.data(forKey: "widgetCatalog"),
       let saved = try? JSONDecoder().decode([WatchCoin].self, from: data) { all = saved }
    let watch = loadWatchlist().coins
    var seen = Set<String>()
    return (watch + all + defaultCoins).filter { seen.insert($0.symbol).inserted }
}

struct CoinEntity: AppEntity {
    let id: String          // the coin's symbol, e.g. "BTC"
    let coinId: String      // catalog id, e.g. "bitcoin" (for the chart link)
    let name: String

    static var typeDisplayRepresentation: TypeDisplayRepresentation = "Coin"
    static var defaultQuery = CoinQuery()
    var displayRepresentation: DisplayRepresentation {
        DisplayRepresentation(title: "\(name)", subtitle: "\(id)")
    }
    init(_ c: WatchCoin) { id = c.symbol; coinId = c.id; name = c.name }
    var coin: WatchCoin { WatchCoin(id: coinId, symbol: id, name: name) }
}

/// Backs the picker, including its search field (name or symbol).
struct CoinQuery: EntityStringQuery {
    func entities(for identifiers: [String]) async throws -> [CoinEntity] {
        let all = loadCatalog()
        return identifiers.compactMap { id in all.first { $0.symbol == id }.map(CoinEntity.init) }
    }
    func entities(matching string: String) async throws -> [CoinEntity] {
        let q = string.lowercased()
        return loadCatalog()
            .filter { $0.name.lowercased().contains(q) || $0.symbol.lowercased().contains(q) }
            .map(CoinEntity.init)
    }
    func suggestedEntities() async throws -> [CoinEntity] {
        loadCatalog().map(CoinEntity.init)
    }
}

struct WatchlistIntent: WidgetConfigurationIntent {
    static var title: LocalizedStringResource = "Watchlist"
    static var description = IntentDescription("Pick up to 6 coins, or leave empty to follow your Coinhintz watchlist.")
    @Parameter(title: "Coins")
    var coins: [CoinEntity]?
}

struct AssetIntent: WidgetConfigurationIntent {
    static var title: LocalizedStringResource = "Asset Price"
    static var description = IntentDescription("Pick a coin, or leave empty to show the first coin in your watchlist.")
    @Parameter(title: "Coin")
    var coin: CoinEntity?
}

// MARK: - Timelines

/// Gallery preview: sample prices, real logos when already cached.
private func sampleEntry() -> WatchEntry {
    let prices: [Double] = [104_212.5, 3_412.5, 182.4, 2.41, 712.3, 0.3821]
    let changes: [Double] = [2.41, -0.82, 5.12, 1.07, -1.3, 3.9]
    let q = defaultCoins.enumerated().map { i, c in
        Quote(coin: c, price: prices[i], change: changes[i],
              icon: iconFile(c.symbol).flatMap { try? Data(contentsOf: $0) })
    }
    return WatchEntry(date: Date(), quotes: q, lang: deviceLang())
}

/// Picked coins if any, else the app's watchlist.
private func liveEntry(_ picked: [WatchCoin]) async -> WatchEntry {
    let (watch, lang) = loadWatchlist()
    let coins = picked.isEmpty ? watch : picked
    return WatchEntry(date: Date(), quotes: await fetchQuotes(Array(coins.prefix(6))), lang: lang)
}

private func every15(_ e: WatchEntry) -> Timeline<WatchEntry> {
    Timeline(entries: [e], policy: .after(Date().addingTimeInterval(15 * 60)))
}

struct WatchlistProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> WatchEntry { sampleEntry() }
    func snapshot(for configuration: WatchlistIntent, in context: Context) async -> WatchEntry {
        context.isPreview ? sampleEntry() : await liveEntry(configuration.coins?.map(\.coin) ?? [])
    }
    func timeline(for configuration: WatchlistIntent, in context: Context) async -> Timeline<WatchEntry> {
        every15(await liveEntry(configuration.coins?.map(\.coin) ?? []))
    }
}

struct AssetProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> WatchEntry { sampleEntry() }
    func snapshot(for configuration: AssetIntent, in context: Context) async -> WatchEntry {
        context.isPreview ? sampleEntry() : await liveEntry(configuration.coin.map { [$0.coin] } ?? [])
    }
    func timeline(for configuration: AssetIntent, in context: Context) async -> Timeline<WatchEntry> {
        every15(await liveEntry(configuration.coin.map { [$0.coin] } ?? []))
    }
}

/// Search widget: no settings.
struct Provider: TimelineProvider {
    func placeholder(in context: Context) -> WatchEntry { sampleEntry() }
    func getSnapshot(in context: Context, completion: @escaping (WatchEntry) -> Void) {
        if context.isPreview { completion(sampleEntry()); return }
        Task { completion(await liveEntry([])) }
    }
    func getTimeline(in context: Context, completion: @escaping (Timeline<WatchEntry>) -> Void) {
        Task { completion(every15(await liveEntry([]))) }
    }
}

// MARK: - Style

// Apple Stocks' dark-mode system green / red.
// Apple Stocks' system green / red: adapt to light (#34C759 / #FF3B30) and
// dark (#30D158 / #FF453A) mode by themselves.
private let up = Color(uiColor: .systemGreen)
private let down = Color(uiColor: .systemRed)
private let indigo = Color(red: 0.31, green: 0.27, blue: 0.90)
private let blue = Color(red: 0.15, green: 0.39, blue: 0.92)
private let rimColor = Color(red: 0.51, green: 0.55, blue: 0.97)
private let mint = Color(red: 0.29, green: 0.87, blue: 0.50)

private func trend(_ q: Quote) -> Color { q.change == nil ? .secondary : ((q.change ?? 0) >= 0 ? up : down) }

private func priceText(_ p: Double?) -> String {
    guard let p else { return "—" }
    let f = NumberFormatter()
    f.numberStyle = .currency
    f.currencyCode = "USD"
    f.locale = Locale(identifier: "en_US")
    if p >= 1 { f.minimumFractionDigits = 2; f.maximumFractionDigits = 2 }
    else { f.usesSignificantDigits = true; f.maximumSignificantDigits = 4 }
    return f.string(from: NSNumber(value: p)) ?? "—"
}

private func changeText(_ c: Double?) -> String {
    guard let c else { return "—" }
    return String(format: "%@%.2f%%", c >= 0 ? "+" : "-", abs(c))
}

private func chartURL(_ c: WatchCoin) -> URL {
    URL(string: "io.coinhintz.app://chart/\(c.id.isEmpty ? c.symbol.lowercased() : c.id)")!
}
private let searchURL = URL(string: "io.coinhintz.app://search")!

/// The Coinhintz mark: blue disc, green + white "C", indigo rim
/// (CoinHintzLogo.tsx, viewBox 36).
struct LogoMark: View {
    var size: CGFloat = 16
    var body: some View {
        let s = size / 36
        let c = CGPoint(x: 18 * s, y: 18 * s)
        ZStack {
            Circle().fill(LinearGradient(colors: [indigo, blue], startPoint: .topLeading, endPoint: .bottomTrailing))
                .frame(width: 32 * s, height: 32 * s)
            Path { p in p.addArc(center: c, radius: 7.5 * s, startAngle: .degrees(-45), endAngle: .degrees(-180), clockwise: true) }
                .stroke(mint, style: StrokeStyle(lineWidth: 4 * s, lineCap: .round))
            Path { p in p.addArc(center: c, radius: 7.5 * s, startAngle: .degrees(180), endAngle: .degrees(45), clockwise: true) }
                .stroke(Color.white, style: StrokeStyle(lineWidth: 4 * s, lineCap: .round))
            Circle().stroke(rimColor, lineWidth: 2 * s).frame(width: 32 * s, height: 32 * s)
        }
        .frame(width: size, height: size)
    }
}

/// Coin logo (downloaded), or a letter disc until it's available.
struct CoinIcon: View {
    let q: Quote
    var size: CGFloat = 32
    var body: some View {
        Group {
            if let d = q.icon, let img = UIImage(data: d) {
                Image(uiImage: img).resizable().scaledToFit()
            } else {
                ZStack {
                    Circle().fill(Color.secondary.opacity(0.18))
                    Text(String(q.coin.symbol.prefix(1)))
                        .font(.system(size: size * 0.44, weight: .bold, design: .rounded))
                        .foregroundColor(.primary)
                }
            }
        }
        .frame(width: size, height: size)
        .clipShape(Circle())
    }
}

/// Grey capsule that opens the app's coin search.
struct SearchBar: View {
    let lang: String
    var compact = false
    var height: CGFloat? = nil
    var body: some View {
        Link(destination: searchURL) {
            HStack(spacing: 6) {
                Image(systemName: "magnifyingglass").font(.system(size: compact ? 12 : 14, weight: .semibold))
                Text(tr(compact ? "search" : "searchCoins", lang)).font(.system(size: compact ? 12.5 : 14, weight: .medium))
                if !compact { Spacer(minLength: 0) }
            }
            .foregroundColor(.secondary)
            .padding(.horizontal, compact ? 9 : 12)
            .frame(height: height ?? (compact ? 22 : 36))
            .background(Capsule().fill(Color.secondary.opacity(0.14)))
        }
    }
}

// MARK: - Watchlist views

/// Small: Coinbase layout — logo left, price over "SYM  ±x.xx%" right.
struct WatchSmallRow: View {
    let q: Quote
    var body: some View {
        HStack(spacing: 8) {
            CoinIcon(q: q, size: 28)
            Spacer(minLength: 2)
            VStack(alignment: .trailing, spacing: 0) {
                Text(priceText(q.price))
                    .font(.system(size: 13.5, weight: .medium))
                    .lineLimit(1).minimumScaleFactor(0.6)
                HStack(spacing: 6) {
                    Text(q.coin.symbol).foregroundColor(slate)
                    Text(changeText(q.change)).foregroundColor(trend(q))
                }
                .font(.system(size: 11, weight: .medium))
                .lineLimit(1)
            }
        }
    }
}

/// Medium / large row (Coinbase spacing): 38pt logo, a clear gap, name
/// over a slate symbol; price over change on the right. Rows stack at a
/// fixed rhythm instead of stretching to fill the widget.
// Stocks' secondary line: neutral grey (no blue tint), lighter in dark mode.
private let slate = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark
    ? UIColor(white: 0.60, alpha: 1) : UIColor(white: 0.45, alpha: 1) })
struct WatchRow: View {
    let q: Quote
    var body: some View {
        Link(destination: chartURL(q.coin)) {
            // Sizes measured off Coinbase's medium Watchlist widget.
            HStack(spacing: 0) {
                CoinIcon(q: q, size: 32)
                VStack(alignment: .leading, spacing: 0) {
                    // Stocks: semibold white title over a medium grey line.
                    Text(q.coin.name).font(.system(size: 15, weight: .medium)).lineLimit(1)
                    Text(q.coin.symbol).font(.system(size: 12.5)).foregroundColor(slate)
                }
                .padding(.leading, 24)
                Spacer(minLength: 8)
                VStack(alignment: .trailing, spacing: 0) {
                    Text(priceText(q.price))
                        .font(.system(size: 14.5, weight: .medium))
                        .lineLimit(1).minimumScaleFactor(0.7)
                    Text(changeText(q.change))
                        .font(.system(size: 12.5, weight: .medium))
                        .foregroundColor(trend(q))
                }
            }
            .frame(height: 34)
        }
    }
}

struct WatchlistView: View {
    @Environment(\.widgetFamily) var family
    let entry: WatchEntry
    var body: some View {
        Group {
        switch family {
        case .systemSmall:
            VStack(alignment: .leading, spacing: 0) {
                ForEach(entry.quotes.prefix(3), id: \.self) { q in
                    WatchSmallRow(q: q).frame(maxHeight: .infinity)
                }
                asOf(entry.date, entry.lang)
                    .font(.system(size: 10.5)).foregroundColor(.primary.opacity(0.75))
                    .lineLimit(1).minimumScaleFactor(0.8)
            }
            .widgetURL(entry.quotes.first.map { chartURL($0.coin) })
        case .systemLarge:
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 7) {
                    LogoMark(size: 20)
                    Text(tr("watchlist", entry.lang)).font(.system(size: 15, weight: .bold))
                    Spacer()
                }
                SearchBar(lang: entry.lang, height: 32).padding(.top, 8).padding(.bottom, 6)
                // Rows share the remaining height (no fixed gaps), so the
                // whole widget fits inside the system margins.
                ForEach(entry.quotes.prefix(6), id: \.self) { q in
                    WatchRow(q: q).frame(maxHeight: .infinity)
                }
                asOf(entry.date, entry.lang).font(.system(size: 11)).foregroundColor(slate)
                    .padding(.top, 4)
            }
        default:
            // Rows share the height evenly; footer pinned to the bottom inset.
            VStack(alignment: .leading, spacing: 0) {
                ForEach(entry.quotes.prefix(3), id: \.self) { q in
                    WatchRow(q: q).frame(maxHeight: .infinity)
                }
                HStack(alignment: .center) {
                    asOf(entry.date, entry.lang)
                        .font(.system(size: 11)).foregroundColor(.primary.opacity(0.8))
                        .lineLimit(1).minimumScaleFactor(0.8)
                    Spacer(minLength: 6)
                    SearchBar(lang: entry.lang, compact: true)
                }
                .padding(.top, 4)
            }
        }
        }
        // Apple HIG: the system's standard content margins (16pt on most
        // iPhones) wrap this view; everything above is sized to fit inside
        // them so no row is pushed against an edge.
    }
}

// MARK: - Asset Price view

struct AssetPriceView: View {
    let entry: WatchEntry
    var body: some View {
        if let q = entry.quotes.first {
            VStack(alignment: .leading, spacing: 0) {
                Text(q.coin.name).font(.system(size: 13, weight: .medium)).lineLimit(1)
                HStack {
                    Text(q.coin.symbol).foregroundColor(slate)
                    Spacer()
                    Text(changeText(q.change)).foregroundColor(trend(q))
                }
                .font(.system(size: 12.5, weight: .medium))
                .padding(.top, 2)
                CoinIcon(q: q, size: 38).padding(.top, 8)
                Spacer(minLength: 4)
                Text(priceText(q.price))
                    .font(.system(size: 21, weight: .medium))
                    .lineLimit(1).minimumScaleFactor(0.5)
                asOf(entry.date, entry.lang)
                    .font(.system(size: 10.5)).foregroundColor(.primary.opacity(0.75))
                    .lineLimit(1).minimumScaleFactor(0.8)
                    .padding(.top, 2)
            }
            .widgetURL(chartURL(q.coin))
        }
    }
}

// MARK: - Search view

struct SearchView: View {
    let entry: WatchEntry
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                LogoMark(size: 26)
                Spacer()
            }
            Spacer(minLength: 6)
            Image(systemName: "magnifyingglass")
                .font(.system(size: 24, weight: .semibold))
                .foregroundColor(indigo)
            Text(tr("searchCoins", entry.lang))
                .font(.system(size: 17, weight: .semibold))
                .padding(.top, 6)
            HStack(spacing: 4) {
                ForEach(entry.quotes.prefix(3), id: \.self) { q in CoinIcon(q: q, size: 18) }
            }
            .padding(.top, 8)
        }
        .widgetURL(searchURL)
    }
}

// MARK: - Agent ready view

/// Widgets can't take typing (iOS allows only buttons), so the "Ask…" field
/// opens the app's Agent ready chat with the keyboard up, and each
/// suggested question opens it and sends that question straight away.
/// Signed-out / non-Elite users get the sign-in / Elite prompt instead;
/// the app reports which (WidgetBridgePlugin, "widgetAgent").
private func agentURL(_ q: String? = nil) -> URL {
    var c = URLComponents()
    c.scheme = "io.coinhintz.app"
    c.host = "agent"
    if let q { c.queryItems = [URLQueryItem(name: "q", value: q)] }
    return c.url ?? URL(string: "io.coinhintz.app://agent")!
}

/// The app's Agent ready orb (TradingAgent.css .ta-trigger-orb): a sunlit
/// sphere — bright crescent at the top fading through blue into navy —
/// with a soft blue glow. Widgets can't run animations, so it's still.
struct AgentOrb: View {
    var size: CGFloat = 26
    var body: some View {
        Circle()
            .fill(RadialGradient(
                stops: [
                    .init(color: Color(red: 0.953, green: 0.973, blue: 1.0), location: 0),     // #f3f8ff
                    .init(color: Color(red: 0.812, green: 0.894, blue: 1.0), location: 0.20),  // #cfe4ff
                    .init(color: Color(red: 0.435, green: 0.639, blue: 0.910), location: 0.44), // #6fa3e8
                    .init(color: Color(red: 0.165, green: 0.322, blue: 0.627), location: 0.66), // #2a52a0
                    .init(color: Color(red: 0.086, green: 0.188, blue: 0.373), location: 0.88), // #16305f
                    .init(color: Color(red: 0.039, green: 0.078, blue: 0.188), location: 1.0),  // #0a1430
                ],
                center: UnitPoint(x: 0.5, y: 0.12),
                startRadius: 0, endRadius: size * 0.75))
            .frame(width: size, height: size)
            .shadow(color: Color(red: 0.51, green: 0.71, blue: 1.0).opacity(0.5), radius: size * 0.2)
            .shadow(color: Color(red: 0.31, green: 0.55, blue: 1.0).opacity(0.3), radius: size * 0.45)
    }
}

struct AgentView: View {
    @Environment(\.widgetFamily) var family
    let entry: WatchEntry
    private var access: String {
        UserDefaults(suiteName: appGroup)?.string(forKey: "widgetAgent") ?? "signin"
    }
    private var questions: [String] {
        // Full coin name reads better here ("Buy or sell Bitcoin now?").
        let name = entry.quotes.first?.coin.name ?? "Bitcoin"
        // "Up" or "down" follows today's market: BTC's 24h change when it's
        // on the watchlist, else the average of the watchlist coins.
        let changes = entry.quotes.compactMap(\.change)
        let move = entry.quotes.first(where: { $0.coin.symbol == "BTC" })?.change
            ?? (changes.isEmpty ? nil : changes.reduce(0, +) / Double(changes.count))
        let market = move.map { tr($0 >= 0 ? "qUp" : "qDown", entry.lang) } ?? tr("qMarket", entry.lang)
        return [String(format: tr("qHeading", entry.lang), name), market, tr("qSetup", entry.lang)]
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 9) {
                AgentOrb(size: 24)
                Text(tr("askAgentTitle", entry.lang)).font(.system(size: 15, weight: .semibold))
                    .lineLimit(1).minimumScaleFactor(0.8)
                Spacer(minLength: 0)
            }
            if access == "ok" {
                askField.padding(.top, family == .systemSmall ? 12 : 10)
                if family == .systemSmall {
                    Spacer(minLength: 6)
                    chip(questions[0])
                } else {
                    Spacer(minLength: 8)
                    HStack(spacing: 6) {
                        chip(questions[0])
                        chip(questions[1])
                    }
                }
            } else {
                Spacer(minLength: 6)
                Text(tr(access == "upgrade" ? "agentUpgrade" : "agentSignIn", entry.lang))
                    .font(.system(size: family == .systemSmall ? 13 : 14, weight: .medium))
                    .foregroundColor(slate)
                    .lineLimit(3).fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 6)
                Text(tr(access == "upgrade" ? "seePlans" : "signIn", entry.lang))
                    .font(.system(size: 13.5, weight: .semibold))
                    .foregroundColor(.white)
                    .padding(.horizontal, 14).frame(height: 30)
                    .background(Capsule().fill(indigo))
            }
        }
        // Tapping anywhere else opens the chat (or the sign-in / Elite gate).
        .widgetURL(agentURL())
    }

    /// Live prompt from the first watchlist coin's 24h move, e.g.
    /// "Bitcoin's up 2.4%. Ask why…"; plain prompt until a price arrives.
    private var askText: String {
        guard let q = entry.quotes.first, let c = q.change else { return tr("askAgent", entry.lang) }
        var pct = String(format: "%.1f", abs(c))
        if entry.lang != "en" { pct = pct.replacingOccurrences(of: ".", with: ",") }
        return String(format: tr(c >= 0 ? "askUp" : "askDown", entry.lang), q.coin.name, pct)
    }

    /// Looks like a chat composer; opens the chat (message box not focused).
    private var askField: some View {
        Link(destination: agentURL()) {
            HStack(spacing: 6) {
                Text(askText)
                    .font(.system(size: family == .systemSmall ? 13 : 14))
                    .foregroundColor(slate)
                    .lineLimit(1).minimumScaleFactor(0.7)
                Spacer(minLength: 4)
                Image(systemName: "arrow.up")
                    .font(.system(size: 11, weight: .bold))
                    .foregroundColor(.white)
                    .frame(width: 22, height: 22)
                    .background(Circle().fill(indigo))
            }
            .padding(.leading, 12).padding(.trailing, 5)
            .frame(height: 32)
            .background(Capsule().fill(Color.secondary.opacity(0.14)))
        }
    }

    /// A suggested question: tap → the app opens Agent ready and sends it.
    private func chip(_ q: String) -> some View {
        Link(destination: agentURL(q)) {
            Text(q)
                .font(.system(size: 12, weight: .medium))
                .foregroundColor(.primary)
                .lineLimit(2).multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 10).padding(.vertical, 7)
                .background(RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .stroke(Color.secondary.opacity(0.3), lineWidth: 1))
        }
    }
}

// MARK: - Widgets

/// Follows the phone's Light / Dark setting live, like Apple's Stocks
/// widget: white in Light mode; in Dark mode Stocks' graphite. (iOS's Home
/// Screen glass lifts dark backgrounds: measured side by side on the Duo,
/// Stocks renders #1C1C1C → #0E0E0D, which near-black #080808 → #000
/// lands on.)
struct WidgetBG: View {
    @Environment(\.colorScheme) var scheme
    @Environment(\.widgetFamily) var family
    var body: some View {
        if isLockFamily(family) {
            // Lock Screen: no backdrop; iOS draws these over the wallpaper.
            Color.clear
        } else if scheme == .dark {
            LinearGradient(colors: [Color(white: 0.03), Color(white: 0.0)],
                           startPoint: .top, endPoint: .bottom)
        } else {
            Color.white
        }
    }
}

private extension View {
    /// iOS 17 needs containerBackground (else a "please adopt
    /// containerBackground" placeholder shows); earlier iOS pads manually.
    @ViewBuilder func widgetBackground() -> some View {
        if #available(iOS 17.0, *) {
            containerBackground(for: .widget) { WidgetBG() }
        } else {
            padding().background(WidgetBG())
        }
    }
}

// MARK: - Lock Screen views
//
// iOS draws Lock Screen widgets in one tint over the wallpaper, so they use
// shape and text (▲/▼ instead of red/green), no backdrop of their own.

private func isLockFamily(_ f: WidgetFamily) -> Bool {
    f == .accessoryCircular || f == .accessoryRectangular || f == .accessoryInline
}

/// Picks the Home Screen or Lock Screen layout for the current size.
struct FamilySwitch<Home: View, Lock: View>: View {
    @Environment(\.widgetFamily) var family
    let home: Home
    let lock: Lock
    var body: some View {
        if isLockFamily(family) { lock } else { home }
    }
}

private func arrowChange(_ c: Double?) -> String {
    guard let c else { return "" }
    return (c >= 0 ? "▲" : "▼") + String(format: "%.1f%%", abs(c))
}

/// Asset Price on the Lock Screen: circle (symbol + move), rectangle
/// (name, price, move) and the one-line row above the clock.
struct AssetLockView: View {
    @Environment(\.widgetFamily) var family
    let entry: WatchEntry
    var body: some View {
        if let q = entry.quotes.first {
            Group {
                switch family {
                case .accessoryCircular:
                    ZStack {
                        AccessoryWidgetBackground()
                        VStack(spacing: 0) {
                            Text(q.coin.symbol).font(.system(size: 12, weight: .semibold))
                            Text(arrowChange(q.change)).font(.system(size: 11, weight: .medium))
                        }
                        .lineLimit(1).minimumScaleFactor(0.6).padding(.horizontal, 4)
                    }
                case .accessoryInline:
                    Text("\(q.coin.symbol) \(priceText(q.price)) \(arrowChange(q.change))")
                default:
                    VStack(alignment: .leading, spacing: 0) {
                        Text(q.coin.name).font(.system(size: 13, weight: .semibold)).lineLimit(1)
                        Text(priceText(q.price)).font(.system(size: 20, weight: .semibold))
                            .lineLimit(1).minimumScaleFactor(0.6)
                        Text(arrowChange(q.change)).font(.system(size: 13, weight: .medium))
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .widgetURL(chartURL(q.coin))
        }
    }
}

/// Watchlist on the Lock Screen (rectangle): the first 3 coins, one per line.
struct WatchLockView: View {
    let entry: WatchEntry
    var body: some View {
        VStack(alignment: .leading, spacing: 1) {
            ForEach(entry.quotes.prefix(3), id: \.self) { q in
                HStack(spacing: 4) {
                    Text(q.coin.symbol).font(.system(size: 13, weight: .semibold))
                    Spacer(minLength: 2)
                    Text(priceText(q.price)).font(.system(size: 13))
                    Text(arrowChange(q.change)).font(.system(size: 11, weight: .medium))
                }
                .lineLimit(1).minimumScaleFactor(0.7)
            }
        }
        .widgetURL(entry.quotes.first.map { chartURL($0.coin) })
    }
}

/// Round Lock Screen icon that opens part of the app.
struct IconLockView<Icon: View>: View {
    let url: URL
    let icon: Icon
    var body: some View {
        ZStack {
            AccessoryWidgetBackground()
            icon
        }
        .widgetURL(url)
    }
}

private let appURL = URL(string: "io.coinhintz.app://open")!

/// One-colour Coinhintz "C" for the Lock Screen app icon (like Coinbase's
/// solid white mark): the logo's C — open on the right — as one bold arc.
struct LockLogo: View {
    var body: some View {
        // Fills the whole circle like Coinbase's / Spotify's marks: outer
        // edge of the stroke touches the widget's edge (r + w/2 = W/2).
        GeometryReader { g in
            let w = min(g.size.width, g.size.height)
            let stroke = w * 0.28
            let c = CGPoint(x: g.size.width / 2, y: g.size.height / 2)
            Path { p in
                p.addArc(center: c, radius: (w - stroke) / 2 - w * 0.02, startAngle: .degrees(-40),
                         endAngle: .degrees(40), clockwise: true)
            }
            .stroke(Color.white, style: StrokeStyle(lineWidth: stroke, lineCap: .round))
        }
        .widgetAccentable()
    }
}

// MARK: - Widgets

struct WatchlistWidget: Widget {
    var body: some WidgetConfiguration {
        let lang = deviceLang()
        return AppIntentConfiguration(kind: "CoinhintzWatchlist", intent: WatchlistIntent.self, provider: WatchlistProvider()) { entry in
            FamilySwitch(home: WatchlistView(entry: entry), lock: WatchLockView(entry: entry))
                .widgetBackground()
        }
        .configurationDisplayName(tr("watchlist", lang))
        .description(tr("watchlistDesc", lang))
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryRectangular])
    }
}

struct AssetPriceWidget: Widget {
    var body: some WidgetConfiguration {
        let lang = deviceLang()
        return AppIntentConfiguration(kind: "CoinhintzAssetPrice", intent: AssetIntent.self, provider: AssetProvider()) { entry in
            FamilySwitch(home: AssetPriceView(entry: entry), lock: AssetLockView(entry: entry))
                .widgetBackground()
        }
        .configurationDisplayName(tr("asset", lang))
        .description(tr("assetDesc", lang))
        .supportedFamilies([.systemSmall, .accessoryCircular, .accessoryRectangular, .accessoryInline])
    }
}

struct SearchWidget: Widget {
    var body: some WidgetConfiguration {
        let lang = deviceLang()
        return StaticConfiguration(kind: "CoinhintzSearch", provider: Provider()) { entry in
            FamilySwitch(home: SearchView(entry: entry),
                         lock: IconLockView(url: searchURL, icon: Image(systemName: "magnifyingglass")
                            .font(.system(size: 22, weight: .semibold))))
                .widgetBackground()
        }
        .configurationDisplayName(tr("searchTitle", lang))
        .description(tr("searchDesc", lang))
        .supportedFamilies([.systemSmall, .accessoryCircular])
    }
}

struct AgentWidget: Widget {
    var body: some WidgetConfiguration {
        let lang = deviceLang()
        return StaticConfiguration(kind: "CoinhintzAgent", provider: Provider()) { entry in
            FamilySwitch(home: AgentView(entry: entry),
                         lock: IconLockView(url: agentURL(), icon: Image(systemName: "sparkles")
                            .font(.system(size: 22, weight: .semibold))))
                .widgetBackground()
        }
        .configurationDisplayName("Agent ready")
        .description(tr("agentDesc", lang))
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryCircular])
    }
}

/// Lock Screen only: the Coinhintz logo as a round icon that opens the app.
struct AppIconWidget: Widget {
    var body: some WidgetConfiguration {
        let lang = deviceLang()
        return StaticConfiguration(kind: "CoinhintzIcon", provider: Provider()) { _ in
            // No round backdrop: iOS shows it as a plain tile, like
            // Coinbase's and X's Lock Screen icons.
            LockLogo()
                .widgetURL(appURL)
                .widgetBackground()
        }
        .configurationDisplayName("Coinhintz")
        .description(tr("iconDesc", lang))
        .supportedFamilies([.accessoryCircular])
    }
}

@main
struct CoinhintzWidgets: WidgetBundle {
    var body: some Widget {
        WatchlistWidget()
        AssetPriceWidget()
        SearchWidget()
        AgentWidget()
        AppIconWidget()
    }
}
