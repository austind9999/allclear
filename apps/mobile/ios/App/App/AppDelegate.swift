import UIKit
import Capacitor
import UserNotifications

/// Makes tapping the iOS status bar return the list to the top.
///
/// iOS looks for the frontmost `UIScrollView` with `scrollsToTop` set and asks
/// its delegate. Here that is the WebView's own scroll view, which never
/// scrolls - the page is pinned and a `div` does the scrolling - so the gesture
/// does nothing and the web layer is never told it happened.
///
/// Capacitor does not surface this. An earlier attempt listened for a
/// `statusTap` window event on the strength of my memory that Capacitor
/// dispatches one; it does not, and the string does not appear anywhere in the
/// framework binary.
///
/// So: take the WebView's scroll view out of the running, put an empty one in
/// its place, and let its delegate forward the tap to JavaScript. Capacitor's
/// own scroll view delegate is left alone, which matters - it is the same
/// object that handles navigation and script messages.
final class ScrollToTopViewController: CAPBridgeViewController, UIScrollViewDelegate {
    /// Zero-sized and never scrolled. It exists only to be the one scroll view
    /// iOS asks about: with two candidates offering scrollsToTop, iOS picks
    /// neither.
    private let statusBarTapCatcher = UIScrollView()

    override func viewDidLoad() {
        super.viewDidLoad()
        webView?.scrollView.scrollsToTop = false
        statusBarTapCatcher.scrollsToTop = true
        statusBarTapCatcher.delegate = self
        statusBarTapCatcher.isUserInteractionEnabled = false
        view.addSubview(statusBarTapCatcher)
    }

    func scrollViewShouldScrollToTop(_ scrollView: UIScrollView) -> Bool {
        webView?.evaluateJavaScript("window.dispatchEvent(new Event('statusTap'))")
        // Nothing to scroll here; the web layer does the scrolling.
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
