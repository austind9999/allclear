import SwiftUI
import Capacitor

/// Hosts Capacitor's bridge view controller inside the SwiftUI scene.
///
/// Capacitor 9 owns no such view: this file is generated into the app by
/// `cap add ios` and is ours to change, which is what lets the status bar
/// tap-to-top behaviour below keep working after the boot path moved.
struct CapacitorView: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> StatusTapBridgeViewController {
        StatusTapBridgeViewController()
    }

    func updateUIViewController(_ uiViewController: StatusTapBridgeViewController, context: Context) {
        // Nothing to push down: the web layer owns all app state.
    }
}

/// Makes tapping the iOS status bar return the list to the top.
///
/// iOS does not deliver touches under the status bar to the app at all - a tap
/// recognizer on the root view logs nothing at y=46 and fires normally at y=50
/// against a 47pt bar - so the app cannot see this gesture by itself.
///
/// Capacitor 9 solves that in the framework: `UIStatusBarManager
/// +CAPHandleTapAction.m` swizzles UIKit's private `handleTapAction:` and posts
/// `.capacitorStatusBarTapped`. That swizzle is installed from `+load`, so it
/// is active merely because Capacitor is linked, whether or not anything
/// observes the notification.
///
/// All this has to do, then, is forward the notification to the web layer as
/// the `statusTap` window event `Screen.tsx` already listens for.
///
/// What this replaces, so nobody reinvents it: up to 1.0.28 the app inferred
/// the gesture instead, parking a transparent `UIScrollView` across the status
/// bar strip as the only `scrollsToTop` candidate in the window and forwarding
/// `scrollViewShouldScrollToTop`. That worked, but only after three failed
/// attempts - 1.0.19 listened for a `statusTap` event Capacitor did not then
/// dispatch, and 1.0.20/1.0.21 used a catcher that was zero-sized, empty and
/// non-interactive, so iOS never asked it. 1.0.24 fixed it by covering the
/// whole strip. The notification above makes the inference unnecessary.
///
/// Still not testable before release: the Simulator does not deliver this
/// gesture. A phone is the only test.
final class StatusTapBridgeViewController: CAPBridgeViewController {
    private var statusBarTapObserver: NSObjectProtocol?

    override func viewDidLoad() {
        super.viewDidLoad()

        statusBarTapObserver = NotificationCenter.default.addObserver(
            forName: .capacitorStatusBarTapped,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            self?.webView?.evaluateJavaScript("window.dispatchEvent(new Event('statusTap'))")
        }
    }

    deinit {
        if let statusBarTapObserver {
            NotificationCenter.default.removeObserver(statusBarTapObserver)
        }
    }
}
