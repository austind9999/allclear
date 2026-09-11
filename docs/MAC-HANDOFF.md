# Building the iOS app on a Mac

Everything up to this point was developed on Windows, where no part of the
native iOS toolchain can run. This is the handover note for the Mac.

## What you need

- macOS with Xcode installed, opened once so it has finished its first-run setup
- Node 20 or newer, and pnpm 9 (`corepack enable && corepack prepare pnpm@9 --activate`)
- CocoaPods (`brew install cocoapods`, or `sudo gem install cocoapods`)
- For a device build only: an Apple Developer account signed into Xcode

The Simulator needs none of the account setup. Do that first.

## 1. Unpack and check

```bash
git clone allclear.bundle allclear
cd allclear
pnpm install
pnpm check
```

`pnpm check` runs the private-data guard, typecheck, lint, format check, the
full test suite and the production build. It should finish clean. If it does
not, stop there - a native build on top of a broken web build only confuses the
diagnosis.

## 2. Simulator build, no account required

```bash
pnpm build
pnpm --filter @allclear/mobile exec cap add ios
pnpm --filter @allclear/mobile exec cap sync ios
open apps/mobile/ios/App/App.xcworkspace
```

In Xcode pick any iPhone simulator and press Run. This is the moment the native
path is proven: CocoaPods resolved, the plugins compiled, the web build loaded
inside the shell. Expect to spend the time here, not later.

Known things to watch, none of which have ever been exercised on real hardware:

- `@aparajita/capacitor-secure-storage` and `@aparajita/capacitor-biometric-auth`
  are third-party pods; if either fails to resolve, check its README for the
  minimum iOS deployment target and raise it in `ios/App/Podfile`.
- The Simulator has no biometrics unless you enable them under
  Features > Face ID, and no push at all.
- Demo mode is the fastest smoke test: "Try it with sample data" needs no server.

## 3. Talking to a real Zabbix

Native builds call the server directly and are not subject to the browser's
cross-origin rules, so none of the proxy setup the web build needs applies.
Enter the server with its subpath if it has one, for example
`https://zabbix.example.com/zabbix`, and sign in with a normal Zabbix account.

## 4. Device build and push

This is where the Apple Developer account is required. In order:

1. Xcode > Settings > Accounts, sign in, and select the team on the App target.
2. Set a bundle identifier you own. The repository ships `com.austind9999.allclear` in
   `apps/mobile/capacitor.config.ts`. Change it there **and** in the Xcode project
   (`PRODUCT_BUNDLE_IDENTIFIER`, both configurations): `cap sync` does not rewrite it,
   only `cap add` reads `appId`.
3. On the App target > Signing & Capabilities, add **Push Notifications** and
   **Background Modes** with _Remote notifications_ ticked.
4. In the Apple Developer portal, create an **APNs authentication key**, the
   `.p8`. Note the key id and your team id; the relay needs all three, see
   `services/push-relay/README.md`.
5. Time Sensitive alerts work at this point. **Critical Alerts** additionally
   require an entitlement Apple grants only on request, per app, after review.
   Until it is granted, `APNS_CRITICAL` in the relay must stay off.

`docs/DEPLOY.md` covers internal distribution through Apple Business Manager and
Intune, and the relay in full.

## What is deliberately not here

- `config/*.private.json` and any real host export. The repository ships only
  invented sample data, and `pnpm check` fails if that ever stops being true.
- Any `.env.local`. Copy `apps/mobile/.env.example` if you want the web dev proxy.
- `node_modules` and `dist`, both rebuilt by the commands above.
