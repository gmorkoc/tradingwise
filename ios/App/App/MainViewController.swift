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
        bridge?.registerPluginInstance(DuoNavPlugin())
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
        // iPhone Duo FOLDED (side status strip, not the unfolded-landscape
        // layout above): the strip button switches between full screen and
        // "fit" — the web view kept inside the safe area, clear of the strip.
        let winIns = view.window?.safeAreaInsets ?? view.safeAreaInsets
        let foldedStrip = UIDevice.current.userInterfaceIdiom == .phone
            && !unfoldedLandscape && (winIns.left + winIns.right) > 0
        layoutFitButton(show: foldedStrip, bounds: b, insets: winIns)
        if foldedStrip && duoFit {
            target = CGRect(x: winIns.left, y: 0, width: max(320, b.width - winIns.left - winIns.right), height: b.height)
        } else if unfoldedLandscape {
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

    // MARK: iPhone Duo (folded) — full screen ⇄ fit-to-safe-area button

    private static let duoFitKey = "duoFitSafeArea"
    /// Remembered: true = the app is kept inside the safe area (clear of the
    /// side status strip); false = full screen (the default).
    private var duoFit: Bool = UserDefaults.standard.bool(forKey: MainViewController.duoFitKey)
    private var fitItem: UIBarButtonItem?

    /// Apple's iPhone Duo guidance: app controls in the side strip are
    /// toolbar / navigation items, which iOS lays out vertically under the
    /// status items with its own glass styling. So the toggle is a real
    /// UIBarButtonItem on the (otherwise hidden) navigation bar of
    /// AppNavigationController — the bar is shown only on the folded Duo.
    private func layoutFitButton(show: Bool, bounds b: CGRect, insets ins: UIEdgeInsets) {
        guard let nav = navigationController else { return }
        if nav.isNavigationBarHidden == show { nav.setNavigationBarHidden(!show, animated: false) }
        layoutDuoTabBar(show: show, bounds: b, insets: ins)
        if stripNavShown != show {
            stripNavShown = show
            // The page hides its floating bottom nav while the strip has it.
            webView?.evaluateJavaScript("document.documentElement.classList.toggle('has-strip-nav', \(show));", completionHandler: nil)
        }
        guard show else { return }
        let symbol = duoFit ? "arrow.up.left.and.arrow.down.right" : "arrow.down.right.and.arrow.up.left"
        let title = duoFit ? "Full screen" : "Fit to screen"
        if let item = fitItem {
            item.image = UIImage(systemName: symbol)
            item.title = title
        } else {
            let item = UIBarButtonItem(title: title, image: UIImage(systemName: symbol), primaryAction: UIAction { [weak self] _ in
                self?.toggleDuoFit()
            })
            fitItem = item
            navigationItem.title = nil
            navigationItem.hidesBackButton = true
            // The app's nav (same items and order as the floating bottom
            // bar) in one group, then the fit toggle on its own. iOS lays
            // the strip's items out vertically, in reading order.
            let make = { (spec: (id: String, symbol: String, title: String)) -> UIBarButtonItem in
                let b = UIBarButtonItem(title: spec.title, image: StripIcons.image(spec.id), primaryAction: UIAction { [weak self] _ in
                    self?.stripNavTapped(spec.id)
                })
                b.accessibilityLabel = spec.title
                self.stripNavItems[spec.id] = b
                return b
            }
            // Strip, top to bottom: ☰ + notifications, the nav, then fit.
            let topGroup = Self.stripTopSpec.map(make)
            let navGroup = duoNavInStrip ? Self.stripNavSpec.map(make) : []
            navigationItem.rightBarButtonItems = [item, .fixedSpace(0)]
                + (navGroup.isEmpty ? [] : navGroup.reversed() + [.fixedSpace(0)])
                + topGroup.reversed()
            setStripNavActive(stripNavActive)
            setStripExtras(menu: stripMenuOpen, notifications: stripNotifOpen, unread: stripUnread)
        }
        applyFitButtonTheme()
    }

    // MARK: iPhone Duo (folded) — native tab bar (Liquid Glass) for the nav

    /// Apple's tab bar controller, installed as the window's root the first
    /// time the app is laid out on the folded Duo (never on other iPhones).
    /// iOS 27.1 renders its tab bar in the side strip ("vertical bar"), with
    /// the system's own Liquid Glass look, like the system apps.
    /// Stored untyped: the class needs iOS 18 (UITab), the app supports 17.
    private var duoTabsRoot: UITabBarController?
    @available(iOS 18.0, *)
    private var duoTabs: DuoTabBarController? {
        get { duoTabsRoot as? DuoTabBarController }
        set { duoTabsRoot = newValue }
    }
    /// The strip uses bar-button nav only until the real tab bar is in.
    private var duoNavInStrip: Bool { duoTabsRoot == nil }

    private func layoutDuoTabBar(show: Bool, bounds b: CGRect, insets ins: UIEdgeInsets) {
        if show, duoTabsRoot == nil, #available(iOS 18.0, *), let nav = navigationController,
           let window = view.window, window.rootViewController === nav {
            let tc = DuoTabBarController(nav: nav, specs: Self.stripNavSpec.map { ($0.id, $0.title) },
                                         onTap: { [weak self] id in self?.stripNavTapped(id) })
            duoTabs = tc
            // Next turn of the run loop: not in the middle of a layout pass.
            // The window keeps treating `nav` as its root until it has been
            // swapped out, so: free it with a blank root first, then hand
            // it to the tab controller on the next turn.
            DispatchQueue.main.async { [weak self] in
                guard let self = self, window.rootViewController === nav else { return }
                let blank = UIViewController()
                blank.view.backgroundColor = nav.view.backgroundColor
                window.rootViewController = blank
                DispatchQueue.main.async {
                    window.rootViewController = tc
                    tc.select(self.stripNavActive.isEmpty ? "home" : self.stripNavActive)
                    // Rebuild the strip's bar items without the nav group.
                    self.fitItem = nil
                    self.stripNavItems.removeAll()
                    self.view.setNeedsLayout()
                }
            }
        }
        // Unfolded (or any non-strip layout): hide it, the web nav is back.
        if #available(iOS 18.0, *), let tc = duoTabs, tc.isTabBarHidden == show {
            tc.setTabBarHidden(!show, animated: false)
            tc.barVisibilityChanged()
        }
    }

    private func selectDuoTab(_ id: String) {
        if #available(iOS 18.0, *) { duoTabs?.select(id) }
    }

    // MARK: iPhone Duo (folded) — ☰ and the bell in the side strip

    private static let stripNavSpec: [(id: String, symbol: String, title: String)] = [
        ("home", "house", "Home"),
        ("signals", "chart.line.uptrend.xyaxis", "Signals"),
        ("agent", "sparkles", "Agent ready"),
        ("search", "magnifyingglass", "Search"),
        ("news", "newspaper", "News"),
    ]
    private static let stripTopSpec: [(id: String, symbol: String, title: String)] = [
        ("menu", "line.3.horizontal", "Menu"),
        ("notifications", "bell", "Notifications"),
    ]
    private var stripNavItems: [String: UIBarButtonItem] = [:]
    private var stripNavShown = false
    private var stripNavActive = ""
    private var stripMenuOpen = false
    private var stripNotifOpen = false
    private var stripUnread = 0

    /// Menu / notifications open state and the unread count (badge on the
    /// bell), reported by the page (DuoNavPlugin.setExtras).
    func setStripExtras(menu: Bool, notifications: Bool, unread: Int) {
        stripMenuOpen = menu; stripNotifOpen = notifications; stripUnread = unread
        refreshStripSelection()
        guard let bell = stripNavItems["notifications"] else { return }
        if #available(iOS 26.0, *) {
            bell.badge = unread > 0 ? .count(unread) : nil
        }
    }

    /// Same action as tapping that item on the floating nav (FloatingNavBar
    /// listens for "duo-nav").
    private func stripNavTapped(_ id: String) {
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        webView?.evaluateJavaScript("window.dispatchEvent(new CustomEvent('duo-nav', { detail: '\(id)' }));", completionHandler: nil)
    }

    /// The page reports which item is active (DuoNavPlugin.setActive).
    func setStripNavActive(_ id: String) {
        stripNavActive = id
        refreshStripSelection()
        selectDuoTab(id)
    }

    /// The colour the system is drawing the status icons in right now
    /// (black on light pages, white on dark).
    private func fitButtonTint() -> UIColor {
        switch view.window?.windowScene?.statusBarManager?.statusBarStyle ?? .default {
        case .darkContent: return .black
        case .lightContent: return .white
        default: return traitCollection.userInterfaceStyle == .dark ? .white : .black
        }
    }

    /// The page flips the status bar style with its theme (StatusBar
    /// plugin) — the bar follows it.
    override func setNeedsStatusBarAppearanceUpdate() {
        super.setNeedsStatusBarAppearanceUpdate()
        DispatchQueue.main.async { [weak self] in self?.applyFitButtonTheme() }
    }

    /// Follows the app's light/dark theme (read from the status bar style
    /// the page sets): only the navigation bar is overridden, so the system
    /// glass item renders light or dark to match.
    private func applyFitButtonTheme() {
        guard let bar = navigationController?.navigationBar else { return }
        let style: UIUserInterfaceStyle = fitButtonTint() == .white ? .dark : .light
        if bar.overrideUserInterfaceStyle != style { bar.overrideUserInterfaceStyle = style }
        if #available(iOS 18.0, *) { duoTabs?.overrideUserInterfaceStyle = style }
        // Dark theme draws its own grey active pill (see refreshStripSelection).
        if stripDark != (style == .dark) { stripDark = style == .dark; refreshStripSelection() }
    }

    private var stripDark = false

    /// Marks the active strip items. Light theme: the system's selected
    /// state. Dark theme: our own grey pill image (the system one is blue).
    private func refreshStripSelection() {
        var sel: [String: Bool] = ["menu": stripMenuOpen, "notifications": stripNotifOpen]
        // Agent ready never shows an active pill.
        for spec in Self.stripNavSpec { sel[spec.id] = spec.id != "agent" && spec.id == stripNavActive }
        for (id, on) in sel {
            guard let item = stripNavItems[id] else { continue }
            if stripDark {
                item.isSelected = false
                item.image = on ? StripIcons.highlighted(id) : StripIcons.image(id)
            } else {
                item.isSelected = on
                item.image = StripIcons.image(id)
            }
        }
    }

    @objc private func toggleDuoFit() {
        duoFit.toggle()
        UserDefaults.standard.set(duoFit, forKey: MainViewController.duoFitKey)
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        UIView.animate(withDuration: 0.25, animations: {
            self.layoutPhoneFrame()
        }, completion: { _ in
            // The web view's own safe area (now with/without the strip)
            // settles after the resize — push it to the page again.
            self.applySafeAreaInsets()
        })
        applySafeAreaInsets()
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
            + "document.documentElement.classList.toggle('has-strip-nav', \(stripNavShown));"
    }
}

/// The strip's icons, drawn from the exact SVGs the page uses (24×24
/// viewBox, round caps/joins): the floating nav's Home / Signals / Search /
/// News at stroke 2.5, the header's ☰ and bell at 2, and a static copy of the
/// Agent ready orb (its sunlit gradient, without the animation).
/// Folded-Duo root: Apple's tab bar controller, so iOS shows a real tab bar
/// (in the side strip on iOS 27.1). The app is one web view, so every tab
/// shows the same AppNavigationController: it is moved into whichever tab's
/// slot is selected, and the tap is handed to the page (FloatingNavBar's
/// "duo-nav" listener) to do exactly what the web nav button does.
@available(iOS 18.0, *)
final class DuoTabBarController: UITabBarController, UITabBarControllerDelegate {
    private let nav: UINavigationController
    private let onTap: (String) -> Void

    final class Slot: UIViewController {
        // Empty, see-through and tap-through: the app shows from beneath.
        override func viewDidLoad() {
            super.viewDidLoad()
            view.backgroundColor = .clear
            view.isUserInteractionEnabled = false
        }
        override var childForStatusBarStyle: UIViewController? { children.first }
        override var childForStatusBarHidden: UIViewController? { children.first }
        override var childForHomeIndicatorAutoHidden: UIViewController? { children.first }
        override var childForScreenEdgesDeferringSystemGestures: UIViewController? { children.first }
        override var supportedInterfaceOrientations: UIInterfaceOrientationMask {
            children.first?.supportedInterfaceOrientations ?? .all
        }
    }

    init(nav: UINavigationController, specs: [(id: String, title: String)], onTap: @escaping (String) -> Void) {
        self.nav = nav
        self.onTap = onTap
        super.init(nibName: nil, bundle: nil)
        delegate = self
        // Selected tab in the theme's ink (white / black), not blue.
        tabBar.tintColor = .label
        tabs = specs.map { spec in
            UITab(title: spec.title, image: StripIcons.image(spec.id), identifier: spec.id) { _ in Slot() }
        }
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    // No embed in viewDidLoad: that runs while `nav` is still the window's
    // root (iOS throws UIViewControllerHierarchyInconsistency). The owner
    // calls select(_:) right after making this the root, which embeds it.

    override var childForStatusBarStyle: UIViewController? { nav }
    override var childForStatusBarHidden: UIViewController? { nav }
    override var childForHomeIndicatorAutoHidden: UIViewController? { nav }
    override var childForScreenEdgesDeferringSystemGestures: UIViewController? { nav }
    override var supportedInterfaceOrientations: UIInterfaceOrientationMask {
        nav.supportedInterfaceOrientations
    }

    /// The page says which item is active.
    /// Unfolded the bar is hidden: tab switches wait until it shows again
    /// (a switch while hidden redraws the stale containers over the app).
    private var pendingSelect: String?
    func select(_ id: String) {
        if id == "agent" { return }
        if isTabBarHidden { pendingSelect = id; return }
        pendingSelect = nil
        guard let tab = tabs.first(where: { $0.identifier == id }) else { return }
        if selectedTab !== tab { selectedTab = tab; republishStripItems() }
        embedNav()
    }

    /// Called after a fold / unfold toggles the bar.
    func barVisibilityChanged() {
        if !isTabBarHidden, let id = pendingSelect { select(id) }
        view.setNeedsLayout()
        view.layoutIfNeeded()
    }

    /// Agent ready never becomes the selected tab (no active pill behind the
    /// orb): the tap just opens it, the highlight stays where it was.
    func tabBarController(_ tabBarController: UITabBarController, shouldSelectTab tab: UITab) -> Bool {
        if tab.identifier == "agent" { onTap("agent"); return false }
        return true
    }

    func tabBarController(_ tabBarController: UITabBarController, didSelectTab selectedTab: UITab, previousTab: UITab?) {
        embedNav()
        onTap(selectedTab.identifier)
        republishStripItems()
    }

    /// A tab switch makes iOS rebuild the strip from the newly selected
    /// (empty) tab, dropping the app's own bar items (☰, bell, fit). Hand
    /// them to it again once the switch has settled.
    private func republishStripItems() {
        guard let item = nav.topViewController?.navigationItem else { return }
        for delay in [0.0, 0.35] {
            DispatchQueue.main.asyncAfter(deadline: .now() + delay) {
                let items = item.rightBarButtonItems
                item.rightBarButtonItems = nil
                item.rightBarButtonItems = items
            }
        }
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        // The strip's tab bar takes the view's tint: theme ink, not blue.
        view.tintColor = .label
        tabBar.tintColor = .label
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        // Safety net: embed once this is on screen as the window's root.
        if nav.parent !== self, view.window?.rootViewController === self { embedNav() }
        guard nav.parent === self else { return }
        nav.view.frame = view.bounds
        // The app sits UNDER everything the tab controller draws (its
        // tab bar / strip chrome); the empty slots above it are clear and
        // let touches through.
        // Unfolded (tab bar hidden) the tab controller's own containers keep
        // stale folded frames and redraw over the web view on tab changes
        // (the Daily Brief vanished there): the app goes ON TOP instead.
        if isTabBarHidden {
            if view.subviews.last !== nav.view { view.bringSubviewToFront(nav.view) }
        } else if view.subviews.first !== nav.view { view.sendSubviewToBack(nav.view) }
        // The tab controller wraps the (empty) slots in its own full-screen
        // container views, which swallow every touch above the app. Make
        // that chain tap-through (only it: the strip chrome stays live).
        var v = selectedViewController?.view
        while let cur = v, cur !== view {
            cur.isUserInteractionEnabled = false
            v = cur.superview
        }
    }

    /// Puts the app (the one navigation controller) into this controller
    /// ONCE, over the empty tab slots. Switching tabs never moves it, so the
    /// web view never leaves the screen (WebKit pauses pages that do).
    private func embedNav() {
        guard nav.parent !== self, view.window != nil else { return }
        // Its view may still sit in the window from when it was the root,
        // which makes UIKit treat it as a root view controller.
        nav.view.removeFromSuperview()
        addChild(nav)
        nav.view.frame = view.bounds
        nav.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.insertSubview(nav.view, at: 0)
        nav.didMove(toParent: self)
        setNeedsStatusBarAppearanceUpdate()
    }
}

enum StripIcons {
    /// `filled`: the active look (like the system strip's selected tab):
    /// Home, News and the bell become solid shapes, the rest a bolder line.
    static func image(_ id: String, filled: Bool = false) -> UIImage? {
        if id == "agent" { return orb() }
        // One stroke for every strip icon (nav matches ☰ and the bell).
        let width: CGFloat = filled ? 2.4 : 2
        let size = CGSize(width: 22, height: 22)
        let img = UIGraphicsImageRenderer(size: size).image { ctx in
            let g = ctx.cgContext
            g.scaleBy(x: size.width / 24, y: size.height / 24)
            let p = UIBezierPath()
            switch id {
            case "home":
                p.move(to: CGPoint(x: 3, y: 9)); p.addLine(to: CGPoint(x: 12, y: 2)); p.addLine(to: CGPoint(x: 21, y: 9))
                p.addLine(to: CGPoint(x: 21, y: 20))
                p.addArc(withCenter: CGPoint(x: 19, y: 20), radius: 2, startAngle: 0, endAngle: .pi / 2, clockwise: true)
                p.addLine(to: CGPoint(x: 5, y: 22))
                p.addArc(withCenter: CGPoint(x: 5, y: 20), radius: 2, startAngle: .pi / 2, endAngle: .pi, clockwise: true)
                p.close()
                p.move(to: CGPoint(x: 9, y: 22)); p.addLine(to: CGPoint(x: 9, y: 12))
                p.addLine(to: CGPoint(x: 15, y: 12)); p.addLine(to: CGPoint(x: 15, y: 22))
            case "signals":
                p.move(to: CGPoint(x: 3, y: 17)); p.addLine(to: CGPoint(x: 9, y: 11))
                p.addLine(to: CGPoint(x: 13, y: 15)); p.addLine(to: CGPoint(x: 21, y: 7))
                p.move(to: CGPoint(x: 15, y: 7)); p.addLine(to: CGPoint(x: 21, y: 7)); p.addLine(to: CGPoint(x: 21, y: 13))
            case "search":
                p.append(UIBezierPath(ovalIn: CGRect(x: 4, y: 4, width: 14, height: 14)))
                p.move(to: CGPoint(x: 21, y: 21)); p.addLine(to: CGPoint(x: 16.65, y: 16.65))
            case "news":
                p.append(UIBezierPath(roundedRect: CGRect(x: 5, y: 3, width: 14, height: 18), cornerRadius: 2))
                p.move(to: CGPoint(x: 8, y: 8)); p.addLine(to: CGPoint(x: 16, y: 8))
                p.move(to: CGPoint(x: 8, y: 12)); p.addLine(to: CGPoint(x: 16, y: 12))
                p.move(to: CGPoint(x: 8, y: 16)); p.addLine(to: CGPoint(x: 12, y: 16))
            case "menu":
                for y in [6.0, 12.0, 18.0] {
                    p.move(to: CGPoint(x: 4, y: y)); p.addLine(to: CGPoint(x: 20, y: y))
                }
            case "notifications":
                p.move(to: CGPoint(x: 18, y: 8))
                p.addArc(withCenter: CGPoint(x: 12, y: 8), radius: 6, startAngle: 0, endAngle: .pi, clockwise: false)
                p.addCurve(to: CGPoint(x: 3, y: 17), controlPoint1: CGPoint(x: 6, y: 15), controlPoint2: CGPoint(x: 3, y: 17))
                p.addLine(to: CGPoint(x: 21, y: 17))
                p.addCurve(to: CGPoint(x: 18, y: 8), controlPoint1: CGPoint(x: 21, y: 17), controlPoint2: CGPoint(x: 18, y: 15))
                p.move(to: CGPoint(x: 13.73, y: 21))
                p.addArc(withCenter: CGPoint(x: 12, y: 20), radius: 2, startAngle: .pi / 6, endAngle: .pi * 5 / 6, clockwise: true)
            default:
                return
            }
            p.lineWidth = width
            p.lineCapStyle = .round
            p.lineJoinStyle = .round
            UIColor.black.setStroke()
            UIColor.black.setFill()
            // Home stays its normal outline icon when active (user's call).
            let solid = filled && (id == "news" || id == "notifications")
            guard solid else { p.stroke(); return }
            // Solid shape: fill + stroke the outline, then cut the inner
            // lines (door, text lines, bell's clapper gap) back out.
            p.stroke()
            let outer = UIBezierPath()
            switch id {
            case "home":
                outer.move(to: CGPoint(x: 3, y: 9)); outer.addLine(to: CGPoint(x: 12, y: 2)); outer.addLine(to: CGPoint(x: 21, y: 9))
                outer.addLine(to: CGPoint(x: 21, y: 22)); outer.addLine(to: CGPoint(x: 3, y: 22)); outer.close()
            case "news":
                outer.append(UIBezierPath(roundedRect: CGRect(x: 5, y: 3, width: 14, height: 18), cornerRadius: 2))
            default: // bell body
                outer.move(to: CGPoint(x: 18, y: 8))
                outer.addArc(withCenter: CGPoint(x: 12, y: 8), radius: 6, startAngle: 0, endAngle: .pi, clockwise: false)
                outer.addCurve(to: CGPoint(x: 3, y: 17), controlPoint1: CGPoint(x: 6, y: 15), controlPoint2: CGPoint(x: 3, y: 17))
                outer.addLine(to: CGPoint(x: 21, y: 17))
                outer.addCurve(to: CGPoint(x: 18, y: 8), controlPoint1: CGPoint(x: 21, y: 17), controlPoint2: CGPoint(x: 18, y: 15))
            }
            outer.fill()
            g.setBlendMode(.clear)
            let cut = UIBezierPath()
            cut.lineWidth = width; cut.lineCapStyle = .round
            if id == "home" {
                UIBezierPath(roundedRect: CGRect(x: 10, y: 14, width: 4, height: 9), cornerRadius: 1.5).fill()
            } else if id == "news" {
                for (y, x2) in [(8.0, 16.0), (12.0, 16.0), (16.0, 12.0)] {
                    cut.move(to: CGPoint(x: 8.5, y: y)); cut.addLine(to: CGPoint(x: x2, y: y))
                }
                cut.lineWidth = 1.8
                cut.stroke()
            }
            g.setBlendMode(.normal)
        }
        // Template: iOS tints it like its own symbols (white / black with the theme).
        return img.withRenderingMode(.alwaysTemplate)
    }

    /// The orb, still: dark sphere lit from the top (same gradient stops as
    /// .ta-trigger-orb), in its own colours.
    private static func orb() -> UIImage {
        // Bigger than the line icons (22pt), like the orb on the floating nav.
        let d: CGFloat = 32
        let img = UIGraphicsImageRenderer(size: CGSize(width: d, height: d)).image { ctx in
            let g = ctx.cgContext
            let rect = CGRect(x: 0, y: 0, width: d, height: d)
            g.addEllipse(in: rect); g.clip()
            let hex: (UInt32) -> CGColor = { v in
                UIColor(red: CGFloat((v >> 16) & 255) / 255, green: CGFloat((v >> 8) & 255) / 255, blue: CGFloat(v & 255) / 255, alpha: 1).cgColor
            }
            let colors = [0xf3f8ff, 0xcfe4ff, 0x6fa3e8, 0x2a52a0, 0x16305f, 0x0a1430].map(hex) as CFArray
            let locs: [CGFloat] = [0, 0.2, 0.44, 0.66, 0.88, 1]
            if let grad = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: colors, locations: locs) {
                // "circle at 50% 12%": centre near the top, reaching the far edge.
                let c = CGPoint(x: rect.midX, y: rect.minY + rect.height * 0.12)
                g.drawRadialGradient(grad, startCenter: c, startRadius: 0, endCenter: c, endRadius: rect.height * 0.88,
                                     options: [.drawsAfterEndLocation])
            }
        }
        return img.withRenderingMode(.alwaysOriginal)
    }

    /// Dark theme's active item, like the system strip's selected tab: a
    /// dark, near-black rounded pill sunk into the lighter glass group, with
    /// the filled icon in white. Drawn here because the system's own
    /// selected highlight is always the blue tint.
    static func highlighted(_ id: String) -> UIImage? {
        guard let icon = image(id, filled: true) else { return nil }
        let isOrb = id == "agent"
        let size = CGSize(width: 52, height: 60)
        let img = UIGraphicsImageRenderer(size: size).image { _ in
            let pill = UIBezierPath(roundedRect: CGRect(origin: .zero, size: size), cornerRadius: 26)
            UIColor(red: 0.067, green: 0.078, blue: 0.098, alpha: 1).setFill() // #11141a
            pill.fill()
            // iOS scales this taller image down to the strip's item height
            // (~44pt, ×0.73), so the icon is drawn larger here to come out
            // the same size as the inactive 22pt icons (orb: as its 32pt).
            let d: CGFloat = isOrb ? 42 : 30
            let r = CGRect(x: (size.width - d) / 2, y: (size.height - d) / 2, width: d, height: d)
            if isOrb { icon.draw(in: r) } else { icon.withTintColor(.white, renderingMode: .alwaysOriginal).draw(in: r) }
        }
        return img.withRenderingMode(.alwaysOriginal)
    }
}

/// Lets the page tell the folded Duo's strip nav which item is active:
///   DuoNav.setActive({ id: "home" | "signals" | "search" | "news" | "" })
@objc(DuoNavPlugin)
public class DuoNavPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "DuoNavPlugin"
    public let jsName = "DuoNav"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "setActive", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setExtras", returnType: CAPPluginReturnPromise),
    ]

    /// DuoNav.setExtras({ menu: bool, notifications: bool, unread: number })
    @objc func setExtras(_ call: CAPPluginCall) {
        let menu = call.getBool("menu") ?? false
        let notif = call.getBool("notifications") ?? false
        let unread = call.getInt("unread") ?? 0
        DispatchQueue.main.async { [weak self] in
            (self?.bridge?.viewController as? MainViewController)?.setStripExtras(menu: menu, notifications: notif, unread: unread)
            call.resolve()
        }
    }

    @objc func setActive(_ call: CAPPluginCall) {
        let id = call.getString("id") ?? ""
        DispatchQueue.main.async { [weak self] in
            (self?.bridge?.viewController as? MainViewController)?.setStripNavActive(id)
            call.resolve()
        }
    }
}
