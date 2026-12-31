import UIKit
import Capacitor
import UserNotifications

/// The app delegate, reached through `@UIApplicationDelegateAdaptor` in
/// `App.swift` rather than `@UIApplicationMain`.
///
/// Capacitor 9 boots from a SwiftUI `App` struct, so this no longer owns the
/// window or the root view controller - `CapacitorView` does. What it still
/// owns is the part UIKit will hand to nobody else: the notification
/// authorization request and the APNs device token callbacks.
class AppDelegate: NSObject, UIApplicationDelegate {

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // Claim the notification delegate BEFORE launch finishes. iOS delivers a
        // tap that launched the app only to a delegate assigned by the time this
        // method returns; Capacitor assigns its own router later, when
        // `CapacitorView` builds the bridge, which on the SwiftUI boot path is
        // after launch. Without this the tap is discarded by the system and the
        // app opens on its default tab - see LaunchNotificationCatcher.
        //
        // Capacitor replaces this delegate once the bridge is up, which is
        // intended: from then on it owns notifications and taps on a running app
        // reach JavaScript the usual way. This object exists only for the gap.
        LaunchNotificationCatcher.shared.claim()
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
    ///
    /// Critical Alerts was granted by Apple on 2026-11-20 at the third request,
    /// on a rule the relay enforces (see App.entitlements). Dropping
    /// `.criticalAlert` from the options below silently un-ships that grant.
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
    //
    // Moving to the SwiftUI App struct does not change this: the adaptor is
    // still a real UIApplicationDelegate and these are still the only methods
    // APNs calls.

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
}


/// Catches the notification tap that launched the app, which nothing else can see.
///
/// The problem it solves is a timing rule in UserNotifications: a tap that
/// launches a terminated app is delivered **only** to a `UNUserNotificationCenter`
/// delegate that was assigned before `didFinishLaunchingWithOptions` returned.
/// Capacitor assigns its own delegate (`CAPNotificationRouter`) when the bridge is
/// constructed, and on Capacitor 9's SwiftUI boot path the bridge belongs to
/// `CapacitorView` - built after launch. So on a cold start iOS had no delegate to
/// deliver to and dropped the tap silently, and the app opened on its default tab
/// instead of the alert. Tapping a notification on an already-running app was
/// never affected, which is what made this look like a deep-link bug rather than a
/// launch-timing one.
///
/// Rather than fight Capacitor for the delegate, this claims it for the gap, writes
/// the event id where the web layer can read it, and then lets Capacitor take over.
///
/// The hand-off is `UserDefaults` under the key `@capacitor/preferences` already
/// uses (`CapacitorStorage.` + key), so the web side reads it with the Preferences
/// plugin it is already using and no new native plugin is needed. That matters
/// here: an app-local `CAPBridgedPlugin` was tried for the Critical Alerts prompt
/// in 1.0.16 and the bridge never discovered it.
final class LaunchNotificationCatcher: NSObject, UNUserNotificationCenterDelegate {
    static let shared = LaunchNotificationCatcher()

    /// `CapacitorStorage.` is @capacitor/preferences' default group prefix; the
    /// suffix is the key the web layer reads. Both halves must change together.
    private static let defaultsKey = "CapacitorStorage.pendingLaunchEventId"

    /// Assign as delegate, and drop anything left over from an earlier launch.
    ///
    /// Clearing here is what keeps a stale deep link from firing. The web layer
    /// consumes the value only once it has signed in and started push, so a launch
    /// that is killed before that would otherwise leave an event id behind to be
    /// picked up by an unrelated launch days later. `didReceive` can only run after
    /// this method returns, so the clear never races the write.
    func claim() {
        UserDefaults.standard.removeObject(forKey: Self.defaultsKey)
        UNUserNotificationCenter.current().delegate = self
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        let info = response.notification.request.content.userInfo
        // A test push belongs on the Settings screen, where it was asked for, not
        // on a problem that does not exist. The web layer makes that distinction
        // from `test`, so the simplest correct thing here is to not deep-link it.
        let isTest = (info["test"] as? String) == "1"
        if !isTest,
           let eventid = info["eventid"] as? String,
           !eventid.isEmpty {
            UserDefaults.standard.set(eventid, forKey: Self.defaultsKey)
        }
        completionHandler()
    }

    /// Only reachable in the window before Capacitor takes the delegate, which in
    /// practice means a notification arriving mid-launch. Show it as the system
    /// would; suppressing it here would lose an alert outright.
    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        completionHandler([.banner, .list, .sound, .badge])
    }
}
