// Intentionally empty.
//
// Capacitor 9 boots from a SwiftUI `App` struct (see App.swift), so the app
// declares no `UISceneDelegate` of its own: SwiftUI creates and owns the scene,
// and `Info.plist` no longer names a delegate class or a storyboard.
//
// The URL and user-activity forwards this class used to make into
// `SceneDelegateProxy` now hang off `CapacitorView` as `.onOpenURL` and
// `.onContinueUserActivity`, which is the integration point Capacitor
// documents for App-struct apps.
//
// The file is kept, empty, so the Xcode target keeps a stable file list.
