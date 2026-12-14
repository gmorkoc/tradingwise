import UIKit
import WebKit
import Capacitor

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate {

    var window: UIWindow?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // Override point for customization after application launch.
        return true
    }

    // Orientation: iPhones and smaller iPads (mini, 11") stay portrait-only.
    // Large iPads (13" iPad Pro / Air and up — short side ≥ 1000pt) may also
    // rotate to landscape, where the web layer shows the desktop layout
    // (portrait shows the scaled iPhone layout — see index.html).
    // Info.plist allows landscape for iPads; this narrows it per screen size.
    func application(_ application: UIApplication, supportedInterfaceOrientationsFor window: UIWindow?) -> UIInterfaceOrientationMask {
        guard UIDevice.current.userInterfaceIdiom == .pad else { return .portrait }
        let size = UIScreen.main.bounds.size
        return min(size.width, size.height) >= 1000 ? [.portrait, .landscapeLeft, .landscapeRight] : .portrait
    }

    func applicationWillResignActive(_ application: UIApplication) {
        // Sent when the application is about to move from active to inactive state. This can occur for certain types of temporary interruptions (such as an incoming phone call or SMS message) or when the user quits the application and it begins the transition to the background state.
        // Use this method to pause ongoing tasks, disable timers, and invalidate graphics rendering callbacks. Games should use this method to pause the game.
    }

    func applicationDidEnterBackground(_ application: UIApplication) {
        // Use this method to release shared resources, save user data, invalidate timers, and store enough application state information to restore your application to its current state in case it is terminated later.
        // If your application supports background execution, this method is called instead of applicationWillTerminate: when the user quits.
    }

    func applicationWillEnterForeground(_ application: UIApplication) {
        // Called as part of the transition from the background to the active state; here you can undo many of the changes made on entering the background.
    }

    func applicationDidBecomeActive(_ application: UIApplication) {
        // Restart any tasks that were paused (or not yet started) while the application was inactive. If the application was previously in the background, optionally refresh the user interface.
    }

    func applicationWillTerminate(_ application: UIApplication) {
        // Called when the application is about to terminate. Save data if appropriate. See also applicationDidEnterBackground:.
    }

    // Bridges the raw APNs device token (and any registration failure) over
    // to Capacitor's push notification bridge — @capacitor-firebase/messaging
    // listens for these notifications to hand the token to Firebase.
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        NotificationCenter.default.post(name: .capacitorDidRegisterForRemoteNotifications, object: deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        NotificationCenter.default.post(name: .capacitorDidFailToRegisterForRemoteNotifications, object: error)
    }

    func application(_ application: UIApplication, didReceiveRemoteNotification userInfo: [AnyHashable: Any], fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void) {
        NotificationCenter.default.post(name: Notification.Name.init("didReceiveRemoteNotification"), object: completionHandler, userInfo: userInfo)
    }

    func application(_ app: UIApplication, open url: URL, options: [UIApplication.OpenURLOptionsKey: Any] = [:]) -> Bool {
        // Called when the app was launched with a url. Feel free to add additional processing here,
        // but if you want the App API to support tracking app url opens, make sure to keep this call
        return ApplicationDelegateProxy.shared.application(app, open: url, options: options)
    }

    func application(_ application: UIApplication, continue userActivity: NSUserActivity, restorationHandler: @escaping ([UIUserActivityRestoring]?) -> Void) -> Bool {
        // Called when the app was launched with an activity, including Universal Links.
        // Feel free to add additional processing here, but if you want the App API to support
        // tracking app url opens, make sure to keep this call
        return ApplicationDelegateProxy.shared.application(application, continue: userActivity, restorationHandler: restorationHandler)
    }

}

// UIScene lifecycle — required when built with the iOS 27 SDK (UIKit traps
// at launch without it), and the iOS 27.1+ SDK is what lets iPhone Duo run
// the app full screen instead of letterboxed. Info.plist's
// UIApplicationSceneManifest points here and loads Main.storyboard into
// `window`. With scenes, UIKit stops calling the app-delegate URL /
// user-activity methods, so they're forwarded to Capacitor here instead.
class SceneDelegate: UIResponder, UIWindowSceneDelegate {

    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        // Host the Capacitor view controller (loaded from Main.storyboard)
        // in a container that keeps it out of the left/right safe areas.
        if let window = window, let bridgeVC = window.rootViewController, !(bridgeVC is SideSafeAreaContainer) {
            window.rootViewController = SideSafeAreaContainer(content: bridgeVC)
        }
        // Cold launch from a URL or Universal Link.
        if let url = connectionOptions.urlContexts.first?.url {
            _ = ApplicationDelegateProxy.shared.application(UIApplication.shared, open: url, options: [:])
        }
        if let activity = connectionOptions.userActivities.first {
            _ = ApplicationDelegateProxy.shared.application(UIApplication.shared, continue: activity, restorationHandler: { _ in })
        }
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        for context in URLContexts {
            _ = ApplicationDelegateProxy.shared.application(UIApplication.shared, open: context.url, options: [:])
        }
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        _ = ApplicationDelegateProxy.shared.application(UIApplication.shared, continue: userActivity, restorationHandler: { _ in })
    }
}

/// On iPhone Duo (unfolded) the system puts its status strip down a side
/// edge, which shows up as a left/right safe-area inset. The web layer only
/// handles top/bottom insets (and every fixed bar, sheet and toast would
/// need its own rule), so the web view is simply laid out between the side
/// safe-area edges instead — it still runs full height, so top/bottom
/// insets keep reaching the page as before. On regular iPhones (portrait
/// only) the side insets are 0 and this is a no-op.
class SideSafeAreaContainer: UIViewController {
    private let content: UIViewController
    private var bgObservation: NSKeyValueObservation?

    init(content: UIViewController) {
        self.content = content
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        addChild(content)
        let child = content.view!
        child.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(child)
        let safe = view.safeAreaLayoutGuide
        if UIDevice.current.userInterfaceIdiom == .phone {
            // iPhone: fill the space between the side safe areas, but never
            // wider than 740pt, centred. Only iPhone Duo unfolded in
            // landscape (~867pt) is ever wider — there the phone layout
            // (laid out at 640px, MainViewController.swift) scales ~1.15×
            // instead of ~1.35× across the full width, with the page's
            // background colour in the margins. Every other iPhone screen,
            // and the Duo held upright (~624pt), is narrower and fills as
            // before.
            let fill = child.widthAnchor.constraint(equalTo: safe.widthAnchor)
            fill.priority = .defaultHigh
            NSLayoutConstraint.activate([
                child.topAnchor.constraint(equalTo: view.topAnchor),
                child.bottomAnchor.constraint(equalTo: view.bottomAnchor),
                child.centerXAnchor.constraint(equalTo: safe.centerXAnchor),
                child.widthAnchor.constraint(lessThanOrEqualToConstant: 740),
                child.widthAnchor.constraint(lessThanOrEqualTo: safe.widthAnchor),
                fill,
            ])
        } else {
            NSLayoutConstraint.activate([
                child.topAnchor.constraint(equalTo: view.topAnchor),
                child.bottomAnchor.constraint(equalTo: view.bottomAnchor),
                child.leadingAnchor.constraint(equalTo: safe.leadingAnchor),
                child.trailingAnchor.constraint(equalTo: safe.trailingAnchor),
            ])
        }
        content.didMove(toParent: self)

        // The side margins take the page's own background colour so they
        // blend in with the app's light/dark theme.
        if let webView = child as? WKWebView {
            bgObservation = webView.observe(\.underPageBackgroundColor, options: [.initial, .new]) { [weak self] wv, _ in
                self?.view.backgroundColor = wv.underPageBackgroundColor
            }
        }
    }

    // Capacitor's StatusBar plugin drives these on its own view controller.
    override var childForStatusBarStyle: UIViewController? { content }
    override var childForStatusBarHidden: UIViewController? { content }
    override var childForHomeIndicatorAutoHidden: UIViewController? { content }
    override var supportedInterfaceOrientations: UIInterfaceOrientationMask { content.supportedInterfaceOrientations }
}
