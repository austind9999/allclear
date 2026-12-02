# Screenshots

Committed and embedded in the README. `status.png`, `problems.png`, `hosts.png` and `settings.png`
exist; `host-detail.png` and `problem-detail.png` are still to come.

| File                 | Screen                                                        | Demo scenario | Committed |
| -------------------- | ------------------------------------------------------------- | ------------- | --------- |
| `status.png`         | Status tab with the headline, On air tiles and Infrastructure | degraded      | yes       |
| `problems.png`       | Problems tab, Active segment grouped by severity              | degraded      | yes       |
| `hosts.png`          | Hosts tab, boards as sections grouped by device kind          | degraded      | yes       |
| `settings.png`       | Settings with the push switches                               | degraded      | yes       |
| `host-detail.png`    | Host detail with the stat cards and the 24 h sparkline        | degraded      | no        |
| `problem-detail.png` | Problem detail with the action grid and history rail          | major         | no        |

## How to capture

The committed set came from the **iOS Simulator**, not a browser, because it renders the real app
with real iOS status-bar chrome and gives App Store sizes for free:

1. Build and install a simulator build, then open it:

   ```sh
   pnpm --filter @allclear/mobile build && pnpm --filter @allclear/mobile exec cap sync ios
   xcodebuild -project apps/mobile/ios/App/App.xcodeproj -scheme App -configuration Debug \
     -destination 'platform=iOS Simulator,name=iPhone 17' -derivedDataPath /tmp/allclear-sim build
   xcrun simctl install booted /tmp/allclear-sim/Build/Products/Debug-iphonesimulator/App.app
   xcrun simctl launch booted com.austind9999.allclear
   ```

2. Sign in with the demo account: leave the server box **empty**, username `demo`, password `demo`.
3. Navigate to the screen, then capture at native resolution:

   ```sh
   xcrun simctl io booted screenshot docs/screenshots/status.png
   ```

4. Shrink to 600 px wide so the repository stays small. The README shows them in a 2x2 grid at
   300 px, so 600 keeps them crisp on a 2x display at roughly 250 KB each:

   ```sh
   sips --resampleWidth 600 docs/screenshots/status.png
   ```

   The README embeds them with `<img width="300">` inside a 2x2 table rather than as bare
   `![...]`, because GitHub stretches a standalone image to the full content column - which on a
   wide screen makes one phone screenshot taller than the viewport.

An **iPhone 17** simulator captures at 1206 x 2622, which is exactly Apple's "iPhone with Dynamic
Island (medium display)" App Store size - so the same unresized capture serves both the README and
the store listing. Capture the store copies _before_ step 4.

The browser route still works for a quick look (`pnpm dev`, device emulation at 390 x 844 with DPR
3, **Try it with sample data**), but it has no status bar and does not match any store size.

## Rules

- **Demo mode only.** Never capture a screen that is signed in to a real Zabbix server. Screenshots
  are subject to the same no-organisation-data rule as the code: no real host names, addresses,
  call signs, people or server URLs.
- The sample data in demo mode is invented (stations KXYZ and KQRS; people such as Ada Dawson and
  Ben Ortiz), so anything it shows is safe to publish.
- Do not edit the pixels beyond cropping and resizing; the screenshots should show what the app
  really renders.
