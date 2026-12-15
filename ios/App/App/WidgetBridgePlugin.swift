import Foundation
import Capacitor
import WidgetKit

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
    ]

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
