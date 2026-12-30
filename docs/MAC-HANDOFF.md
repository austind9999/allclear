# Building the iOS app on a Mac

The native iOS project now lives in this repository at `apps/mobile/ios/`. It is
already generated, customised by hand, and building. This note is what a new Mac
needs in order to build it.

> **Do not run `cap add ios`.** It regenerates `apps/mobile/ios/` from scratch and
> will destroy the hand-edited `AppDelegate.swift`, `App.entitlements` and
> `Info.plist` described in §5. Use `cap sync ios`, which only copies the web
> build and plugin configuration. Earlier revisions of this document told you to
> run `cap add ios`; that was correct only before the directory was committed.

## What you need

- macOS with Xcode installed and opened once, so first-run setup has finished
- Node 20 or newer, and pnpm 9
- An Apple Developer account signed into Xcode — **device and archive builds only**

CocoaPods is **not** needed and never has been on Capacitor 8. There is no
`Podfile` and no CocoaPods `.xcworkspace`; dependencies resolve through Swift
Package Manager when the project is opened or built. Open
`apps/mobile/ios/App/App.xcodeproj`. (The `App.xcodeproj/project.xcworkspace`
inside it is the implicit one Xcode creates for every project — not a Pods
workspace, and not what you open.)

The Simulator needs none of the account setup. Do that first.

### Verified combinations

|          | Original Mac  | Current Mac          |
| -------- | ------------- | -------------------- |
| macOS    | Darwin 25.5   | 15.7.9 (Darwin 24.6) |
| Hardware | Apple Silicon | Intel (`iMac17,1`)   |
| Xcode    | 26.6          | 26.3, iOS 26.2 SDK   |
| Node     | 26.5.0        | 22.23.2              |
| pnpm     | 9.15.9        | 9.15.9               |

Both work. The differences below follow from the hardware.

### Installing Node and pnpm

Homebrew's prefix differs by architecture, and that decides whether a user
prefix is needed:

- **Apple Silicon** — `/opt/homebrew/bin` may not be writable by your account.
  Install to a user prefix and put it on `PATH`:

  ```bash
  npm install -g pnpm@9 --prefix ~/.local
  export PATH="$HOME/.local/bin:$PATH"
  ```

- **Intel** — `/usr/local/bin` is writable, so install normally and skip the
  `PATH` export entirely:

  ```bash
  brew install node@22 && npm install -g pnpm@9
  ```

`corepack` is also available and works, but the repository pins
`packageManager: pnpm@9.15.9`, so match that version however you install it.

### TLS: `NODE_EXTRA_CA_CERTS` is required

On a clean Mac, `npm` and `pnpm` may fail with:

```
npm error code UNABLE_TO_GET_ISSUER_CERT_LOCALLY
```

This is **not** a corporate proxy. The npm registry's certificate chain ends in
a `GTS Root R4` cross-signed by the original `GlobalSign Root CA`. Node bundles
GlobalSign R3 and R6 but not that original root, so OpenSSL cannot complete the
chain. macOS does have it, which is why `curl`, `brew` and `git` all work while
Node alone fails.

Export the system roots and point Node at them:

```bash
mkdir -p ~/.certs
security find-certificate -a -p /System/Library/Keychains/SystemRootCertificates.keychain > ~/.certs/macos-roots.pem
echo 'export NODE_EXTRA_CA_CERTS="$HOME/.certs/macos-roots.pem"' >> ~/.zshrc
```

This adds legitimate Apple-shipped roots. Do **not** reach for
`strict-ssl=false` or `NODE_TLS_REJECT_UNAUTHORIZED=0`; both disable
verification rather than fixing it.

## 1. Check out and verify

**Clone somewhere local, not into `~/Documents` or `~/Desktop`.** With iCloud's
Desktop & Documents sync on, macOS evicts file contents under disk pressure and
leaves `dataless` stubs behind. That happened on 2026-10-14: every file in the
checkout, `.git` included, became unreadable, `git` could not find the
repository, and nothing could be rebuilt until space was freed and iCloud
re-materialised the tree. The contents were never lost - but a checkout whose
availability depends on a sync daemon answering a materialise request is not a
working tree. `~/Developer` or anywhere outside the synced folders is fine.

```bash
git clone https://github.com/austind9999/allclear.git
cd allclear
pnpm install
pnpm check
```

`pnpm check` runs the private-data guard, typecheck, lint, format check, the
full test suite and the production build. Expect exit 0 and **771 tests**. If it
does not pass, stop — a native build on top of a broken web build only confuses
the diagnosis.

Three files are git-ignored and must be moved out of band; the repository alone
is not a complete backup:

| File                               | Why it matters if lost                                                                                                                                   |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/mobile/.env.local`           | Holds `VITE_PUSH_RELAY_URL`, compiled in at build time. Without it the app builds fine and never registers for push. Recoverable: it is the relay's URL. |
| `services/push-relay/caprover.env` | Production relay config including `ALLCLEAR_WEBHOOK_SECRET`. Recoverable from CapRover's env vars.                                                       |
| `config/private-terms.txt`         | The vocabulary both private-data guards match against. **Not recoverable from anywhere automatic** - see below.                                          |

`config/private-terms.txt` is the one with no recovery path. The `PRIVATE_TERMS`
repository secret makes CI work but is write-only, so it cannot be read back,
and `loadPrivateTerms` deliberately refuses to pass on an empty list rather than
reporting success over no vocabulary - so losing the file turns `pnpm check`
red until someone reconstructs 27 terms from memory. The authoritative copy is
in **Dashlane**; take it from there rather than from whatever happens to sync
this checkout, and put it back if you ever change the list.

`services/push-relay/.env` is a **local test** config — different secret,
loopback host, `ALLOW_HTTP_ZABBIX=true`. Never deploy it.

### If you copied the tree instead of cloning it

Copying through a zip, a cloud sync or a shared folder can silently append `.xml`
to files whose extension the transport does not recognise. This has happened, to
`App.entitlements` and to both storyboards in `Base.lproj`. The symptoms differ
and neither is obvious:

- Missing storyboards fail the build loudly (`Build input file cannot be found`).
- A missing `App.entitlements` **builds and signs fine**, then every keychain
  write fails at runtime with `-34018`, which the app surfaces as a sign-in
  error rather than as a storage fault.

Do not scan for this by guessing extensions. Check every path the project
actually references:

```bash
cd apps/mobile/ios/App
plutil -convert json -o /tmp/pbx.json App.xcodeproj/project.pbxproj
```

then confirm each `PBXFileReference` path exists on disk. Cloning from git
avoids the problem entirely.

## 2. Simulator build, no account required

```bash
pnpm build
pnpm --filter @allclear/mobile exec cap sync ios
open apps/mobile/ios/App/App.xcodeproj
```

Pick any iPhone simulator and press Run. To prove the toolchain from the command
line without any signing identity:

```bash
cd apps/mobile/ios/App
xcodebuild build -project App.xcodeproj -scheme App -configuration Debug \
  -sdk iphonesimulator26.2 -destination 'generic/platform=iOS Simulator' \
  CODE_SIGNING_ALLOWED=NO
```

Watch for:

- The Simulator has no biometrics unless enabled under Features > Face ID, and
  no push at all. `simctl push` tests notification rendering without APNs.
- Demo mode is the fastest smoke test: "Try it with sample data" needs no server.

## 3. Talking to a real Zabbix

Native builds call the server directly and are not subject to the browser's
cross-origin rules, so none of the proxy setup the web build needs applies.
Enter the server with its subpath if it has one, for example
`https://zabbix.example.com/zabbix`, and sign in with a normal Zabbix account.

## 4. Signing, archiving and uploading

Sign into Xcode (Settings > Accounts) with the Apple ID that owns team
`6GX4F3N7J5`. Xcode issues the Apple Development and Apple Distribution
certificates itself on first use — you do not need to export them from the old
Mac. Only `Developer ID Application` will be present beforehand, and that one is
for Mac distribution and cannot sign an App Store build.

`security find-identity -v -p codesigning` may list only one valid identity even
when signing works correctly. It is a conservative filter, not a diagnosis — the
archive is the real test.

Put the App Store Connect API key in place:

```bash
mkdir -p ~/.appstoreconnect/private_keys
cp AuthKey_C53SRV499M.p8 ~/.appstoreconnect/private_keys/
chmod 600 ~/.appstoreconnect/private_keys/AuthKey_C53SRV499M.p8
```

Verify with a read-only call before building anything:

```bash
xcrun altool --list-apps --apiKey C53SRV499M \
  --apiIssuer c82bd562-a283-47ed-8f2d-20936b58f9cc
```

Then archive, export and validate. `ExportOptions.plist` is now committed
alongside the project, so it no longer needs recreating:

```bash
cd apps/mobile/ios/App
xcodebuild archive -project App.xcodeproj -scheme App -configuration Release \
  -sdk iphoneos -archivePath /tmp/Allclear.xcarchive -allowProvisioningUpdates \
  -disableAutomaticPackageResolution
xcodebuild -exportArchive -archivePath /tmp/Allclear.xcarchive \
  -exportOptionsPlist ExportOptions.plist -exportPath /tmp/export \
  -allowProvisioningUpdates
xcrun altool --validate-app -f /tmp/export/App.ipa -t ios \
  --apiKey C53SRV499M --apiIssuer c82bd562-a283-47ed-8f2d-20936b58f9cc
xcrun altool --upload-app -f /tmp/export/App.ipa -t ios \
  --apiKey C53SRV499M --apiIssuer c82bd562-a283-47ed-8f2d-20936b58f9cc
```

#### `-disableAutomaticPackageResolution` is not optional

Without it an archive can silently ship a different dependency than the one
`Package.resolved` pins, and rewrite the pin **after** a successful build — so a
green archive is no evidence the pin held.

It happened on 2026-12-30. `@aparajita/capacitor-secure-storage` declares
`keychain-swift` as `"21.0.0"..<"25.0.0"`, a range spanning four majors.
Build 31 was archived straight after a `cap sync`, which rewrites
`CapApp-SPM/Package.swift` and therefore changes the `originHash` in
`Package.resolved`. SwiftPM treats a changed `originHash` as grounds to resolve
again, took the newest version in range, and built against **24.0.0** while the
committed pin said **21.0.0**. The upload succeeded and nothing complained.

That library is the keychain behind the stored Zabbix session. A user updating
from 1.1.0 would have had a session _written by 21_ read back by _24_ — and if
any `kSecAttr` default, service or account name differs between them, every
existing session is orphaned and everyone is silently signed out on update. The
build was discarded and re-cut as build 32 with this flag.

So, when archiving:

- pass `-disableAutomaticPackageResolution`, and
- **do not run `cap sync` immediately before archiving** unless the web assets
  actually changed, since that is what invalidates the hash, and
- afterwards check `git status` — if `Package.resolved` is modified, the archive
  re-resolved and the build is not what the repository describes.

The build log is the proof. It names the version it checked out:

```
Checking out 21.0.0 of package 'keychain-swift'
```

### Version and build numbers

Up to 1.0.28 the scheme was **version `1.0.N`, build `N`** - one number doing
both jobs. **That ended at 1.1.0 (build 29).** A minor version has no patch
number for the build to mirror, so from here the two are independent:

- **Marketing version** moves as the change deserves. 1.1.0 covered Capacitor 9,
  the SwiftUI boot path, an iOS 16 minimum and the rewritten tap-to-top.
- **Build number** is now only what App Store Connect requires: a counter that
  must increase. It never resets and will not match a version component again.

Both live in `project.pbxproj` twice over - once per configuration - and the
marketing version is mirrored in `apps/mobile/src/config.ts` (`APP_VERSION`),
which the Settings footer shows:

    MARKETING_VERSION = 1.1.0;        (x2)
    CURRENT_PROJECT_VERSION = 29;     (x2)
    APP_VERSION = '1.1.0';            (config.ts)

Bump all five together before archiving. Nothing checks that they agree:
`APP_VERSION` is display-only and its test imports the constant rather than a
literal, so a mismatch ships silently and the Settings footer quietly lies.

`ExportOptions.plist` sets `manageAppVersionAndBuildNumber` to `false`, so what
is in source is exactly what ships. It used to be left at Xcode's default, which
queries App Store Connect and rewrites the build number at export time - an
archive built from `CURRENT_PROJECT_VERSION = 4` once shipped as build 7. That
is convenient until you want a deliberate scheme; with it off, a duplicate
version/build pair is rejected at upload rather than silently renumbered.

Confirm what actually shipped rather than assuming:

```bash
unzip -p /tmp/export/App.ipa 'Payload/App.app/Info.plist' | plutil -p - | grep -E 'CFBundle(Short)?Version'
```

### Confirming the export is correct

```bash
codesign -dvvv Payload/App.app          # Authority: Apple Distribution
codesign -d --entitlements :- Payload/App.app
```

A correct App Store export shows `aps-environment = production` (Xcode rewrites
the `development` value in `App.entitlements`), `beta-reports-active = 1`,
`get-task-allow = 0`, and a `keychain-access-groups` entry. A missing
`keychain-access-groups` is the `-34018` failure described above.

### Push, Focus and the mute switch

**Time Sensitive** is in `App/App.entitlements` and needs no request to Apple;
Xcode enables the capability on the App ID during a signed build. It lets the
relay's new Disaster problems break through Focus modes. It does not
override the ring/silent switch.

**Critical Alerts**, which do, were refused twice (2026-09-08 and 2026-09-13)
because severity alone did not enforce the use Apple requires, and **granted on
2026-11-20** once the relay narrowed them to a new Disaster on a host group
named in `EAS_HOST_GROUPS` - the transmitter groups carrying EAS. The build
carries the entitlement from 1.0.16 and, from 1.0.18, asks for
`.criticalAlert` in its permission prompt - which
`@capacitor/push-notifications` cannot do on its own, and which a Capacitor
plugin declared in the app target could not do either, because the bridge never
discovered it. `AppDelegate` requests it directly at launch. `docs/DEPLOY.md` 2.3 has the full rule
and the three device-side conditions.

### Critical alert tones

`apps/mobile/ios/App/App/Sounds/*.caf` are bundled resources, listed individually in
`project.pbxproj` rather than as a folder reference. That is deliberate: APNs looks for a sound
in the bundle **root** or `Library/Sounds` and does not search subdirectories, so a folder
reference (which is how `public` is wired) would preserve the directory and the sound would never
be found. A missing file plays **silence**, not the default, which is why
`services/push-relay/src/sounds.ts` resolves an unknown key to `default` instead of passing it on.

`cap sync` does not manage these files. If the native project is ever regenerated, they must be
re-added to the target. Adding or renaming one means editing three places together:
`apps/mobile/src/model/sounds.ts`, `services/push-relay/src/sounds.ts` and
`test-vectors/critical-sounds.json` - the tests on both sides assert the vector, so a half-finished
rename is a red build rather than a silent one.

Each tone ships **twice**: the `.caf` APNs names, and a small AAC copy under
`apps/mobile/public/sounds/` that the Settings preview plays. The WebView serves
`public/` and cannot reach a native bundle resource, so one file cannot do both
jobs. `cap sync` handles the AAC copies; only the `.caf` files need the project
file edited.

Format: CAF, AIFF or WAV; linear PCM, MA4, µLaw or aLaw; 30 seconds maximum. `afconvert -f caff -d
LEI16@44100 -c 1 in.wav out.caf` produces what these use.

`docs/DEPLOY.md` covers internal distribution and the relay in full.

## Field defects: open and recently closed

Two defects reported from the field that no commit here claims to fix. Both are
recorded so the next investigation starts from what was already ruled out
rather than from scratch.

### The Active list refusing to scroll

Reported 2026-09-16 on an iPhone 15 Pro, iOS 26.6.2, against build 10. The
Problems → Active list would not move under a finger **when it overflowed by
about one row**; more content than that scrolled normally. Pull-to-refresh kept
working throughout, which is the telling part: that gesture is pure JavaScript
and needs no native scrolling, so WebKit was not scrolling the container at all.

Ruled out by measurement, not by reading:

- the container is scrollable - 35 rows gave `scrollHeight` 2726 against
  `clientHeight` 812
- WebKit counts a flex container's bottom padding in its scrollable overflow
  (checked in Safari on iOS 26, where the 110 px tail was present and reachable)
- the tab bar does not cover the last row - 102 px of bar against 110 px of
  `--tabbar-space`
- a 30 s poll does not reset `scrollTop`
- nothing overlays the rows, and only one `.screen` is ever mounted
- real touch in the Capacitor webview scrolled at every overflow tried, from
  1 px to 12 804 px, including slow drags and a jitter-then-flick

The untested hypothesis is a stale scrolling node: WebKit deciding the element
is not scrollable while the list fits, and not re-evaluating when a new problem
pushes it over. **The diagnostic is one step** - when the list is stuck, switch
to Acked and back. If it scrolls afterwards, that is the answer, and the fix is
to force a re-evaluation rather than to work around it.

It stopped appearing once the disabled-host and disabled-trigger filters cut the
Active list from 63 problems to a handful. That removed the condition; it is not
evidence of a fix.

### A suppression that read "999 days" - resolved without a code change

Reported 2026-09-16: suppressing a problem for 30 minutes from the app showed
"30 minutes" optimistically, came back as "999 days" on the next poll, and
Unsuppress would not clear it. Verified gone on 2026-11-04 - the app's
suppression text now matches Zabbix on both a freshly created indefinite
suppression and a pre-existing one.

Nothing in the suppression path was changed, so the data changed, not the code:
the far-future `suppression_data` rows behind "999 days" are no longer there.
Two things from the investigation are worth keeping anyway.

`suppressOptions` provably sends the right value - `now + 1800` in seconds,
checked against a real clock - so when a wrong end date is displayed it arrived
from the server.

`suppressionEnd()` takes the **maximum** end across an event's
`suppression_data` rows, and returns `null` - which renders as "Indefinitely" -
in two different cases: any row with `suppress_until = 0`, **and** an empty
array. Since `normalizeProblem` sets `suppressed` from the Zabbix flag OR the
presence of rows, a problem Zabbix calls suppressed while returning no rows
reads as "Indefinitely" with nothing behind it. That latent ambiguity is why
"it says Indefinitely now" was not by itself evidence of a fix, and it is still
in the code.

If this returns, read the raw `suppression_data` for an affected event rather
than the screen: an empty array and a genuine indefinite row look identical
there and need opposite fixes.

## What is deliberately not here

- `config/*.private.json` and any real host export. The repository ships only
  invented sample data, and `pnpm check` fails if that stops being true.
- `apps/mobile/.env.local` and `services/push-relay/caprover.env` — see §1.
- Any `.p8` key, APNs or App Store Connect.
- `node_modules` and `dist`, both rebuilt by the commands above. Note that
  `node_modules` is architecture-specific: a tree copied from an Apple Silicon
  Mac carries `darwin-arm64` binaries and must be deleted and reinstalled on an
  Intel Mac, and vice versa.
