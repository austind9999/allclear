import UIKit
import Capacitor
import UserNotifications

/// Makes tapping the iOS status bar return the list to the top.
///
/// `scrollsToTop` is the only route, and that is a measured conclusion rather
/// than a preference. iOS does not deliver touches under the status bar to the
/// app at all: a tap recognizer on the root view, with `cancelsTouchesInView`
/// off, logs nothing for a tap at y=46 and fires normally at y=50 on a device
/// reporting `statusBarFrame.height == 47`. The system's own window takes that
/// strip exactly, which is why Apple exposes the gesture as a scroll view
/// property and nothing else.
///
/// So iOS finds the frontmost `UIScrollView` offering `scrollsToTop` and asks
/// its delegate. Here that would be the WebView's own scroll view, which never
/// scrolls - the page is pinned and a `div` does the scrolling - so the gesture
/// lands on a view that cannot act on it and the web layer is never told.
///
/// This parks a tiny scroll view in front of it to be the one iOS asks about,
/// and forwards the call to JavaScript. Three details decide whether that
/// works, and the build that shipped without them did nothing:
///
///   - It must be the *only* candidate, so the WebView's is switched off.
///     Two candidates and iOS scrolls neither.
///   - It must be able to scroll: content taller than bounds, parked below the
///     top. A zero-sized view with no content is not a candidate at all.
///   - It must stay able to scroll, so the delegate returns `false` and leaves
///     the offset where it is. Returning `true` scrolls it to the top once and
///     it is never asked again.
///
/// None of this is testable before release. The Simulator does not deliver the
/// gesture - verified with a single visible, genuinely scrollable candidate
/// parked at offset 1500, which `scrollViewShouldScrollToTop` was never called
/// for. A phone is the only test.
///
/// Earlier attempts, for anyone tempted to repeat them: 1.0.19 listened for a
/// `statusTap` window event believing Capacitor dispatches one (it does not -
/// the string is absent from the framework binary), and 1.0.20/1.0.21 used a
/// catcher that was zero-sized, empty and non-interactive, failing every rule
/// above.
final class ScrollToTopViewController: CAPBridgeViewController, UIScrollViewDelegate {
    /// Spans the whole status bar strip, and must keep doing so - see
    /// `viewDidLayoutSubviews`. It is fully transparent, so it is never seen.
    ///
    /// It was 1pt square until 1.0.24, and on a real phone that reported
    /// `taps=0` with the catcher as the *only* candidate in the window: iOS
    /// had an eligible scroll view and still never asked it. The explanation
    /// that fits is that the search is positional - iOS looks for the scroll
    /// view under the point that was tapped - so a 1pt view in the corner was
    /// never under anyone's finger. Covering the strip satisfies that reading
    /// and the plain "frontmost candidate" reading at the same time.
    ///
    /// Covering the strip costs nothing, because iOS does not deliver touches
    /// there to the app at all (measured: nothing arrives at y=46, everything
    /// arrives at y=50, against a 47pt bar). So this intercepts no touch the
    /// web layer would otherwise have received.
    private let statusBarTapCatcher = UIScrollView()

    /// How many times iOS has actually asked about the gesture. Surfaced in
    /// Settings because this cannot be observed anywhere but a real phone -
    /// see `publishDiagnostics()`.
    private var tapCount = 0
    private var diagnosticsTimer: Timer?

    override func viewDidLoad() {
        super.viewDidLoad()

        // Leave exactly one candidate in the window.
        webView?.scrollView.scrollsToTop = false

        statusBarTapCatcher.backgroundColor = .clear
        statusBarTapCatcher.showsVerticalScrollIndicator = false
        // Without this iOS adds the safe area as a content inset, and the
        // offset set below lands at the *adjusted* top instead of below it -
        // measured as offset.y == -37 against a 47pt inset, which is the one
        // state that makes a scroll view ineligible for the gesture.
        statusBarTapCatcher.contentInsetAdjustmentBehavior = .never
        statusBarTapCatcher.scrollsToTop = true
        statusBarTapCatcher.delegate = self
        view.addSubview(statusBarTapCatcher)
        layOutTapCatcher()

        // Re-assert the one precondition that could silently come undone, and
        // keep the Settings readout current. Both are a single cheap
        // assignment; the JS eval is one property set.
        diagnosticsTimer = Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak self] _ in
            guard let self else { return }
            self.webView?.scrollView.scrollsToTop = false
            self.publishDiagnostics()
        }
    }

    deinit {
        diagnosticsTimer?.invalidate()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        layOutTapCatcher()
    }

    /// Keeps the catcher covering the status bar strip, in front, and parked
    /// just below its own top.
    ///
    /// Re-run on every layout pass because all three can come undone: the
    /// strip changes width on rotation, Capacitor adds its own subviews after
    /// `viewDidLoad`, and a scroll view that has been scrolled to its top is
    /// no longer a candidate for the gesture.
    private func layOutTapCatcher() {
        let height = max(statusBarHeight(), 20)
        statusBarTapCatcher.frame = CGRect(x: 0, y: 0, width: view.bounds.width, height: height)
        statusBarTapCatcher.contentSize = CGSize(width: view.bounds.width, height: height + 100)
        if statusBarTapCatcher.contentOffset.y < 1 {
            statusBarTapCatcher.contentOffset = CGPoint(x: 0, y: 10)
        }
        view.bringSubviewToFront(statusBarTapCatcher)
    }

    private func statusBarHeight() -> CGFloat {
        let reported = view.window?.windowScene?.statusBarManager?.statusBarFrame.height ?? 0
        return reported > 0 ? reported : view.safeAreaInsets.top
    }

    /// Publishes what the native side can see to `window.__allclearDiag`, which
    /// the Settings footer renders.
    ///
    /// This exists because the status bar gesture cannot be triggered in the
    /// Simulator - verified directly - so three builds shipped without anyone
    /// being able to tell whether iOS was asking at all. `taps` answers exactly
    /// that, and `candidates` shows whether something other than the catcher
    /// has claimed the gesture.
    private func publishDiagnostics() {
        guard let webView else { return }
        var candidates: [String] = []
        if let window = view.window {
            func walk(_ v: UIView) {
                if let sv = v as? UIScrollView, sv.scrollsToTop {
                    let tag = sv === statusBarTapCatcher ? "catcher"
                        : (sv === webView.scrollView ? "webview" : String(describing: type(of: sv)))
                    candidates.append("\(tag)@\(Int(sv.contentOffset.y))/\(Int(sv.contentSize.height))"
                        + "+\(Int(sv.frame.width))x\(Int(sv.frame.height))")
                }
                v.subviews.forEach(walk)
            }
            walk(window)
        }
        let summary = "taps=\(tapCount) seen=[\(candidates.joined(separator: " "))]"
        let escaped = summary
            .replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "'", with: "\\'")
        webView.evaluateJavaScript("window.__allclearDiag='\(escaped)'")
    }

    func scrollViewShouldScrollToTop(_ scrollView: UIScrollView) -> Bool {
        tapCount += 1
        webView?.evaluateJavaScript("window.dispatchEvent(new Event('statusTap'))")
        publishDiagnostics()
        // The web layer does the scrolling. Say no, so this view stays off its
        // own top and remains a candidate for the next tap.
        return false
    }
}

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate {

    var window: UIWindow?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        requestNotificationAuthorization()
        return true
    }

    /// Asks for notification authorization *including* `.criticalAlert`.
    ///
    /// `@capacitor/push-notifications` requests `[.badge, .sound, .alert]` and
    /// has no option for the fourth. Without `.criticalAlert` in the request,
    /// iOS never records a critical alert setting for the app - the switch does
    /// not appear under Settings > Notifications, the entitlement does nothing,
    /// and no error is raised anywhere to say so.
    ///
    /// Done here, natively, rather than through a Capacitor plugin called from
    /// JavaScript. The plugin version of this shipped in 1.0.16 and 1.0.17 and
    /// never reached Swift: an app-local `CAPBridgedPlugin` was not discovered
    /// by the bridge, and the JS side could only see a rejected promise it was
    /// swallowing. Asking at launch depends on nothing but UIKit.
    ///
    /// Shows a prompt only when authorization is undetermined - a fresh install
    /// is asked once, for all four options together. An install that has
    /// already answered is not re-prompted, and iOS will not extend an existing
    /// grant, so an install predating this has to be deleted and reinstalled
    /// for Critical Alerts to become available to it.
    private func requestNotificationAuthorization() {
        UNUserNotificationCenter.current()
            .requestAuthorization(options: [.alert, .badge, .sound, .criticalAlert]) { _, _ in }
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

    // APNs hands the device token to the app delegate, and Capacitor's push
    // plugin listens for it on NotificationCenter rather than swizzling these
    // methods. Without the two forwards below, register() succeeds, no token
    // ever arrives, the plugin's "registration" event never fires and the app
    // silently never enrols with the relay - so every alert is lost with no
    // visible symptom. See the @capacitor/push-notifications README, iOS setup.

    func application(_ application: UIApplication,
                     didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        NotificationCenter.default.post(name: .capacitorDidRegisterForRemoteNotifications,
                                        object: deviceToken)
    }

    func application(_ application: UIApplication,
                     didFailToRegisterForRemoteNotificationsWithError error: Error) {
        NotificationCenter.default.post(name: .capacitorDidFailToRegisterForRemoteNotifications,
                                        object: error)
    }

    func application(_ application: UIApplication,
                     configurationForConnecting connectingSceneSession: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let config = UISceneConfiguration(name: "Default Configuration",
                                          sessionRole: connectingSceneSession.role)
        config.delegateClass = SceneDelegate.self
        return config
    }
}
