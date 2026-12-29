import SwiftUI
import Capacitor

/// The app's entry point.
///
/// Capacitor 9 boots from a SwiftUI `App` struct rather than from a storyboard
/// and a `UISceneDelegate`. `AppDelegate` survives only as an
/// `@UIApplicationDelegateAdaptor`, which is still the one place that can ask
/// for notification authorization and receive the APNs device token - see the
/// comments there, both matter and neither is optional.
///
/// `.onOpenURL` and `.onContinueUserActivity` are the documented replacements
/// for the `scene(_:openURLContexts:)` and `scene(_:continue:)` forwards that
/// the old `SceneDelegate` made into `SceneDelegateProxy`. The app registers no
/// URL scheme and no associated domain today, so neither fires; they are wired
/// anyway so that adding one later is a plist change and not a native debugging
/// session.
@main
struct AllclearApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) var appDelegate

    var body: some Scene {
        WindowGroup {
            CapacitorView()
                .ignoresSafeArea()
                .onOpenURL { url in
                    SceneDelegateProxy.shared.handle(openURL: url)
                }
                .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
                    SceneDelegateProxy.shared.handle(userActivity: activity)
                }
        }
    }
}
