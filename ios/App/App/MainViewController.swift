import UIKit
import WebKit
import Capacitor

/// env(safe-area-inset-*) reports 0 to WebKit/CSS inside this app's
/// WKWebView even though UIKit's own view.safeAreaInsets is correct (e.g.
/// 59pt for the Dynamic Island) — confirmed by direct measurement. So we
/// read UIKit's authoritative safe area here and push it into the page as
/// CSS custom properties instead of relying on WebKit's own reporting.
///
/// The injection has to survive the app's real page finishing its load
/// (an early injection lands on an intermediate document and gets wiped out
/// by the subsequent navigation). Capacitor owns webView.navigationDelegate,
/// so we can't hook didFinish navigation directly — instead we KVO-observe
/// WKWebView.isLoading, which fires independent of delegate ownership.
class MainViewController: CAPBridgeViewController {
    private var isLoadingObservation: NSKeyValueObservation?
    private var contentOffsetObservation: NSKeyValueObservation?

    // Capacitor only auto-registers plugins that are real installed npm
    // packages, discovered by `cap sync` and listed in the bundled
    // capacitor.config.json — a hand-added native Swift file conforming to
    // CAPBridgedPlugin compiles fine and its symbols land in the binary,
    // but the bridge never learns it exists without this. `bridge` is
    // guaranteed set by the time capacitorDidLoad() runs (see its doc
    // comment), and it must happen before the web content loads.
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(NotificationAuthPlugin())
        bridge?.registerPluginInstance(PasskeyPlugin())
        bridge?.registerPluginInstance(WidgetBridgePlugin())
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        isLoadingObservation = webView?.observe(\.isLoading, options: [.new]) { [weak self] _, change in
            if change.newValue == false {
                DispatchQueue.main.async { self?.applySafeAreaInsets() }
            }
        }

        // UIKit's automatic contentInset adjustment fights with the manual
        // safe-area injection above — after a keyboard show/hide cycle it
        // can leave the webview's own scroll view offset stuck non-zero,
        // exposing black space above the content until the app restarts.
        webView?.scrollView.contentInsetAdjustmentBehavior = .never

        // The app is a fixed-width, portrait page: the web view must never
        // pan sideways or zoom. No horizontal bounce, no pinch zoom, and any
        // horizontal offset (e.g. from content briefly wider than the
        // screen) is snapped straight back to x = 0.
        if let sv = webView?.scrollView {
            sv.alwaysBounceHorizontal = false
            sv.showsHorizontalScrollIndicator = false
            sv.minimumZoomScale = 1
            sv.maximumZoomScale = 1
            sv.pinchGestureRecognizer?.isEnabled = false
            contentOffsetObservation = sv.observe(\.contentOffset, options: [.new]) { scrollView, _ in
                if scrollView.contentOffset.x != 0 {
                    scrollView.contentOffset = CGPoint(x: 0, y: scrollView.contentOffset.y)
                }
            }
        }
        NotificationCenter.default.addObserver(
            self, selector: #selector(resetWebViewScrollOffset),
            name: UIResponder.keyboardDidHideNotification, object: nil
        )
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
    }

    @objc private func resetWebViewScrollOffset() {
        webView?.scrollView.setContentOffset(.zero, animated: false)
    }

    override func viewSafeAreaInsetsDidChange() {
        super.viewSafeAreaInsetsDidChange()
        applySafeAreaInsets()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        applySafeAreaInsets()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        applySafeAreaInsets()
    }

    private func applySafeAreaInsets() {
        let insets = view.safeAreaInsets
        let js = """
        document.documentElement.style.setProperty('--native-safe-area-top', '\(insets.top)px');
        document.documentElement.style.setProperty('--native-safe-area-bottom', '\(insets.bottom)px');
        document.documentElement.style.setProperty('--native-safe-area-left', '\(insets.left)px');
        document.documentElement.style.setProperty('--native-safe-area-right', '\(insets.right)px');
        """
        webView?.evaluateJavaScript(js + duoLandscapeViewportJS(), completionHandler: nil)
    }

    /// iPhone Duo unfolded: always the iPhone layout. Whenever the view is
    /// wider than the 640px phone breakpoint (landscape, ~867pt beside the
    /// status strip) the page is laid out at 640px and WebKit scales it up
    /// to fill the screen — the phone UI, just bigger. Portrait (~624pt)
    /// already fits the phone layout at its natural size. Uses UIKit's real
    /// view size, which updates on fold/unfold and rotation. No other iPhone
    /// is ever wider than 640pt, so they're unaffected.
    private func duoLandscapeViewportJS() -> String {
        guard UIDevice.current.userInterfaceIdiom == .phone else { return "" }
        let wide = view.bounds.width > 640
        // Tells the page when iOS treats this iPhone screen like an iPad
        // (regular width — the unfolded Duo, either way up): popovers then
        // show as a small floating card, so externalLinks.ts opens articles
        // full screen instead. Regular iPhones are compact width → false.
        let ipadLike = wide || traitCollection.horizontalSizeClass == .regular
        // iPhone Duo puts the status strip down a side edge (a left/right
        // window safe-area inset); no other iPhone does in portrait. CSS
        // uses html.has-side-strip for Duo-only fixes (FloatingNavBar.css).
        let winInsets = view.window?.safeAreaInsets ?? .zero
        let sideStrip = winInsets.left + winInsets.right > 0
        let flag = "document.documentElement.classList.toggle('is-wide-iphone', \(ipadLike));"
            + "document.documentElement.classList.toggle('has-side-strip', \(sideStrip));"
        let content = wide
            ? "width=640, user-scalable=no, viewport-fit=cover"
            : "width=device-width, initial-scale=1.0, maximum-scale=1.0, viewport-fit=cover"
        return """

        \(flag)
        (function(){var m=document.querySelector('meta[name="viewport"]');if(m&&m.getAttribute('content')!=='\(content)')m.setAttribute('content','\(content)');})();
        """
    }
}
