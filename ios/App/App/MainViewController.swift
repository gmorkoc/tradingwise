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

    /// Holds the web view so it can be narrower than the screen (iPhone Duo
    /// unfolded sideways shows an iPhone-width app in the middle).
    private var phoneFrameContainer: UIView?
    private var bgObservation: NSKeyValueObservation?

    override func viewDidLoad() {
        super.viewDidLoad()
        // Capacitor makes the web view the root view; put it inside a plain
        // container instead so its frame can be centred and narrowed.
        if let wv = webView, phoneFrameContainer == nil {
            let container = UIView(frame: wv.frame)
            view = container
            container.addSubview(wv)
            wv.frame = container.bounds
            phoneFrameContainer = container
            // The side margins (Duo unfolded sideways) take the page's own
            // background colour, so they follow the app's light/dark theme.
            bgObservation = wv.observe(\.underPageBackgroundColor, options: [.initial, .new]) { [weak container] w, _ in
                container?.backgroundColor = w.underPageBackgroundColor
            }
        }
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
        layoutPhoneFrame()
        applySafeAreaInsets()
    }

    /// iPhone Duo UNFOLDED and held sideways (near-square, wider than 640pt):
    /// the app fills the safe area (status strip's inset off both sides),
    /// centred on the screen, in its iPad mini layout — the way Instagram shows its feed there.
    /// Everything else (folded, upright, other iPhones): full screen.
    private func layoutPhoneFrame() {
        guard let wv = webView, phoneFrameContainer != nil else { return }
        let b = view.bounds
        guard b.width > 0, b.height > 0 else { return }
        let unfoldedLandscape = UIDevice.current.userInterfaceIdiom == .phone
            && b.width > 640 && b.width > b.height && b.width / b.height < 1.8
        let target: CGRect
        if unfoldedLandscape {
            // As wide as the safe area allows: the side status strip's inset
            // is taken off BOTH sides so the app stays centred. Laid out at
            // real size (iPad mini layout).
            let ins = view.safeAreaInsets
            let side = max(ins.left, ins.right)
            let w: CGFloat = max(320, b.width - 2 * side)
            target = CGRect(x: ((b.width - w) / 2).rounded(), y: 0, width: w, height: b.height)
        } else {
            target = b
        }
        if wv.frame != target { wv.frame = target }
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        applySafeAreaInsets()
    }

    private func applySafeAreaInsets() {
        // The web view's own insets: when it's the centred iPhone-width
        // frame it doesn't touch the side status strip (left/right = 0).
        let insets = webView?.safeAreaInsets ?? view.safeAreaInsets
        // Where the physical screen's centre falls inside the web view, as a
        // share of its size — the launch screen centres the logo on the
        // screen itself (like the iOS launch image), even when the web view
        // sits beside the iPhone Duo's side status strip.
        var dx: CGFloat = 0, dy: CGFloat = 0
        if let wv = webView, let screen = wv.window?.screen, wv.bounds.width > 0, wv.bounds.height > 0 {
            let c = wv.convert(CGPoint(x: screen.bounds.midX, y: screen.bounds.midY), from: screen.coordinateSpace)
            dx = (c.x - wv.bounds.midX) / wv.bounds.width * 100
            dy = (c.y - wv.bounds.midY) / wv.bounds.height * 100
        }
        let js = """
        document.documentElement.style.setProperty('--native-screen-dx', '\(dx)vw');
        document.documentElement.style.setProperty('--native-screen-dy', '\(dy)vh');
        document.documentElement.style.setProperty('--native-safe-area-top', '\(insets.top)px');
        document.documentElement.style.setProperty('--native-safe-area-bottom', '\(insets.bottom)px');
        document.documentElement.style.setProperty('--native-safe-area-left', '\(insets.left)px');
        document.documentElement.style.setProperty('--native-safe-area-right', '\(insets.right)px');
        """
        webView?.evaluateJavaScript(js + iphoneFlagsJS(), completionHandler: nil)
    }

    /// iPhone screen flags for the page's CSS/JS (updates on fold/unfold
    /// and rotation). The page keeps its own device-width viewport.
    private func iphoneFlagsJS() -> String {
        guard UIDevice.current.userInterfaceIdiom == .phone else { return "" }
        let wide = (webView?.bounds.width ?? view.bounds.width) > 640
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
        return "\ndocument.documentElement.classList.toggle('is-wide-iphone', \(ipadLike));"
            + "document.documentElement.classList.toggle('has-side-strip', \(sideStrip));"
    }
}
