import Foundation
import Capacitor
import WidgetKit
import ActivityKit

/// Live price in the Dynamic Island / Lock Screen. Must match the copy in
/// CoinhintzWidget.swift exactly (same type name and fields).
@available(iOS 16.2, *)
struct PriceActivityAttributes: ActivityAttributes {
    public struct ContentState: Codable, Hashable {
        var price: Double
        var changePct: Double
        var updatedAt: Date
        // 24h stats (optional: older pushes / app builds don't send them).
        var high: Double? = nil
        var low: Double? = nil
        var volume: Double? = nil
        // Last 24h of hourly closes (oldest first) and the first one's time.
        var spark: [Double]? = nil
        var sparkStart: Date? = nil
    }
    var symbol: String
    var name: String
}

/// Hands the user's watchlist to the Home Screen widgets (CoinhintzWidget).
/// The web app calls
///   WidgetBridge.setWatchlist({ coins: [{ id, symbol, name }], lang, catalog: [...] })
/// on start-up and whenever it goes to the background; we store it in the
/// shared App Group and ask WidgetKit to redraw if anything changed. The
/// catalog feeds the widgets' "Edit Widget" coin picker. The widgets fetch
/// prices themselves.
@objc(WidgetBridgePlugin)
public class WidgetBridgePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "WidgetBridgePlugin"
    public let jsName = "WidgetBridge"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "setWatchlist", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "startPriceActivity", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "updatePriceActivity", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "endPriceActivity", returnType: CAPPluginReturnPromise),
    ]

    // MARK: Live Activity (Dynamic Island price)

    /// startPriceActivity({ symbol, name, price, changePct }) — reuses the
    /// running activity when it's the same coin (just updates it), else ends
    /// the old one and starts a new one. Emits "priceActivityToken"
    /// { token, symbol } whenever iOS issues a push token for it, so the
    /// server can keep the price moving while the app is closed.
    @objc func startPriceActivity(_ call: CAPPluginCall) {
        guard #available(iOS 16.2, *) else { call.resolve(["started": false]); return }
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { call.resolve(["started": false]); return }
        guard let symbol = call.getString("symbol")?.uppercased(), !symbol.isEmpty,
              let price = call.getDouble("price") else { call.reject("symbol and price required"); return }
        let name = call.getString("name") ?? symbol
        let state = Self.activityState(call, price: price)
        let content = ActivityContent(state: state, staleDate: Date().addingTimeInterval(15 * 60))
        Task {
            // The Live Activity shows the coin's logo; widgets can't fetch, so
            // cache it in the shared App Group first (same file the Home
            // Screen widgets use).
            await Self.cacheCoinIcon(symbol)
            for a in Activity<PriceActivityAttributes>.activities {
                if a.attributes.symbol == symbol && a.activityState == .active {
                    await a.update(content)
                    call.resolve(["started": true, "reused": true])
                    return
                }
                await a.end(nil, dismissalPolicy: .immediate)
            }
            do {
                let activity = try Activity.request(
                    attributes: PriceActivityAttributes(symbol: symbol, name: name),
                    content: content,
                    pushType: .token
                )
                Task { [weak self] in
                    for await data in activity.pushTokenUpdates {
                        let token = data.map { String(format: "%02x", $0) }.joined()
                        self?.notifyListeners("priceActivityToken", data: ["token": token, "symbol": symbol])
                    }
                }
                call.resolve(["started": true, "reused": false])
            } catch {
                call.reject("Live Activity failed: \(error.localizedDescription)")
            }
        }
    }

    /// The activity's content from the JS call: price, 24h change and stats,
    /// plus the 24h hourly sparkline (spark: number[], sparkStart: ms).
    @available(iOS 16.2, *)
    private static func activityState(_ call: CAPPluginCall, price: Double) -> PriceActivityAttributes.ContentState {
        let spark = (call.getArray("spark") ?? []).compactMap { ($0 as? NSNumber)?.doubleValue }
        let start = call.getDouble("sparkStart").map { Date(timeIntervalSince1970: $0 / 1000) }
        return PriceActivityAttributes.ContentState(
            price: price, changePct: call.getDouble("changePct") ?? 0, updatedAt: Date(),
            high: call.getDouble("high"), low: call.getDouble("low"), volume: call.getDouble("volume"),
            spark: spark.count >= 2 ? spark : nil, sparkStart: spark.count >= 2 ? start : nil)
    }

    /// Downloads the coin logo into the App Group (icon-<sym>.png) once.
    private static func cacheCoinIcon(_ symbol: String) async {
        guard let dir = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: "group.io.coinhintz.app") else { return }
        let file = dir.appendingPathComponent("icon-\(symbol.lowercased()).png")
        if FileManager.default.fileExists(atPath: file.path) { return }
        guard let url = URL(string: "https://assets.coincap.io/assets/icons/\(symbol.lowercased())@2x.png") else { return }
        var req = URLRequest(url: url)
        req.timeoutInterval = 4
        guard let (data, resp) = try? await URLSession.shared.data(for: req),
              (resp as? HTTPURLResponse)?.statusCode == 200, UIImage(data: data) != nil else { return }
        try? data.write(to: file)
    }

    /// updatePriceActivity({ price, changePct }) — refreshes the running one.
    @objc func updatePriceActivity(_ call: CAPPluginCall) {
        guard #available(iOS 16.2, *) else { call.resolve(); return }
        guard let price = call.getDouble("price") else { call.reject("price required"); return }
        let state = Self.activityState(call, price: price)
        let content = ActivityContent(state: state, staleDate: Date().addingTimeInterval(15 * 60))
        Task {
            for a in Activity<PriceActivityAttributes>.activities where a.activityState == .active {
                await a.update(content)
            }
            call.resolve()
        }
    }

    /// endPriceActivity() — removes it from the island and Lock Screen.
    @objc func endPriceActivity(_ call: CAPPluginCall) {
        guard #available(iOS 16.2, *) else { call.resolve(); return }
        Task {
            for a in Activity<PriceActivityAttributes>.activities {
                await a.end(nil, dismissalPolicy: .immediate)
            }
            call.resolve()
        }
    }

    static let appGroup = "group.io.coinhintz.app"

    private func coins(_ raw: [JSObject]) -> [[String: String]] {
        raw.compactMap { c in
            guard let symbol = c["symbol"] as? String, !symbol.isEmpty else { return nil }
            return [
                "id": (c["id"] as? String) ?? "",
                "symbol": symbol.uppercased(),
                "name": (c["name"] as? String) ?? symbol,
            ]
        }
    }

    @objc func setWatchlist(_ call: CAPPluginCall) {
        guard let defaults = UserDefaults(suiteName: Self.appGroup),
              let watch = try? JSONSerialization.data(withJSONObject: coins(call.getArray("coins", JSObject.self) ?? [])),
              let catalog = try? JSONSerialization.data(withJSONObject: coins(call.getArray("catalog", JSObject.self) ?? []))
        else {
            call.reject("App Group unavailable")
            return
        }
        let lang = call.getString("lang") ?? "en"
        // Agent ready widget: "ok" (signed in with Elite), "upgrade"
        // (signed in, no Elite) or "signin". Only overwritten when sent.
        if let agent = call.getString("agent") {
            defaults.set(agent, forKey: "widgetAgent")
        }
        defaults.set(watch, forKey: "widgetWatchlist")
        defaults.set(catalog, forKey: "widgetCatalog")
        defaults.set(lang, forKey: "widgetLang")
        // Always redraw: widgets already on the Home Screen keep their last
        // rendered image across app updates until their timeline reloads,
        // so a new build's look only appears once we ask. Cheap (iOS
        // throttles it), and runs only on app start / backgrounding.
        if #available(iOS 14.0, *) {
            WidgetCenter.shared.reloadAllTimelines()
        }
        call.resolve()
    }
}
