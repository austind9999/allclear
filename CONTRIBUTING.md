# Contributing to Allclear

Thank you for helping. Allclear is a small project with one clear promise - answer "is everything OK
right now?" from a phone, against any Zabbix 6.0+ server - and the guidelines below exist to keep
that promise intact.

## Setup

You need **Node 20** and **pnpm 9**. Corepack installs the exact pnpm from `package.json`:

```sh
corepack enable
git clone https://github.com/allclear-app/allclear.git
cd allclear
pnpm install
pnpm dev            # http://localhost:5173 - tap "Try it with sample data"
```

Demo mode runs entirely in the browser against invented fixtures, so you can work on every screen
without a Zabbix server. To develop against a real one, set `VITE_ZABBIX_PROXY_TARGET` in
`apps/mobile/.env.local` (see the README) and restart `pnpm dev`.

## Scripts

Run these from the repository root. CI runs the same commands, in this order.

| Command              | What it does                                                             |
| -------------------- | ------------------------------------------------------------------------ |
| `pnpm check:private` | The no-organisation-data guard (see below); CI runs it first             |
| `pnpm typecheck`     | `tsc` for `packages/zabbix-client`, `apps/mobile`, `services/push-relay` |
| `pnpm lint`          | ESLint (typescript-eslint recommended + project rules)                   |
| `pnpm format:check`  | Prettier, read-only - the check CI runs                                  |
| `pnpm test`          | Vitest across every workspace project                                    |
| `pnpm test:watch`    | Vitest in watch mode                                                     |
| `pnpm build`         | Web build to `apps/mobile/dist`; relay to `services/push-relay/dist`     |
| `pnpm check`         | All of the above, the way CI does                                        |
| `pnpm format`        | Prettier, writing the fixes                                              |
| `pnpm dev:relay`     | The push relay with reload                                               |

Per package: `pnpm --filter @allclear/mobile test`, `pnpm --filter @allclear/zabbix-client typecheck`,
and so on.

## Code style

- **TypeScript strict** everywhere, with `verbatimModuleSyntax`: use `import type` for types, no
  `any`, no unused variables (prefix intentionally unused ones with `_`). `pnpm lint` enforces
  `consistent-type-imports` and `no-unused-vars`.
- Prettier formats the code (`pnpm format`); do not argue with it in review. CI fails on an
  unformatted file. The one exception is `zabbix/*.yaml`, kept in the export format the Zabbix
  frontend itself writes - see `.prettierignore`.
- Layers keep their contracts. Screens read the store and call store actions; the store calls the
  client; the model is pure functions. Do not import `@allclear/zabbix-client` from a screen, and do
  not put derived data (board status, headline, counts) into the store - `derive()` recomputes it.
- Plain CSS only. Design tokens live in `apps/mobile/src/styles/tokens.css` and are the only place
  colours, radii and type sizes are defined; components use the CSS variables, never raw hex. No
  CSS-in-JS and no UI component libraries.
- Design fidelity for UI changes: every tap target is at least 44 px; severity is always shown as a
  **word and a colour**, never colour alone; headings are never heavier than 500; copy follows the
  existing tone (short, factual, no exclamation marks).
- Comments explain _why_, not _what_. Keep them in plain English.

## Tests

- Vitest. Tests live next to the code as `*.test.ts` / `*.test.tsx`, or under a package's `test/`
  folder. React screens use Testing Library with jsdom.
- Logic gets real unit tests: the roll-up model, the client's version shims and normalisation, the
  relay's config, secret check and dedupe. UI tests assert behaviour (a tap acknowledges, the toast
  offers Undo), not markup.
- Fixtures are **invented**. Use the shared sample data (stations KXYZ and KQRS; hosts such as
  `kxyz-tx-01`, `core-sw-01`, `ups-studio-a`; people such as Ada Dawson, Ben Ortiz, Chidi Okoro,
  Dana Ruiz and Eli Novak) or make up more in the same spirit.
- Run `pnpm test` before pushing; CI will not merge red.

## The no-organisation-data policy

This repository is public. **Nothing that describes a real deployment may appear anywhere in it** -
not in code, fixtures, tests, documentation, screenshots, comments, commit messages or issue text.
That means no real:

- host names, IP addresses, DNS names or Zabbix server URLs;
- station call signs, site or studio names, street addresses;
- people (names, usernames, email addresses) or on-call rosters;
- board exports, host exports or screenshots taken against a production server.

Use the invented sample data above instead. If you need a realistic board file for local work, keep
it **outside the checkout** and point the importer at it (Settings → Boards → Import JSON); do not
park it in the working tree under `*.private.json`. The pattern is git-ignored, but an ignored file
still ends up in a `git stash -u`, a `git add -f` or a zip of the folder. Screenshots for the docs
are taken from demo mode only.

`pnpm check:private` (`scripts/check-no-private-data.mjs`) enforces both halves: it fails if any
`*.private.*` file exists in the working tree, and it scans every git-tracked file for a list of
organisation-specific terms. CI runs it before the install, so it also guards documentation-only
pull requests. It is a safety net, not a substitute for judgement - it only knows the terms it was
given. Maintainers will ask for a rewrite of any pull request that breaks this rule, including its
history if necessary.

## Commits and pull requests

- Small, focused pull requests are easier to review than large ones. Open an issue first for
  anything that changes the roll-up model, the client contract or the relay's wire format.
- Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/): `feat:`,
  `fix:`, `docs:`, `test:`, `refactor:`, `chore:`, `ci:`, optionally with a scope such as
  `feat(problems): quick-ack undo`. Write the subject in the imperative and keep it under 72
  characters; explain the _why_ in the body when it is not obvious.
- Fill in the pull request template. It asks you to confirm `pnpm check` passes, that tests cover
  new logic, that the no-organisation-data rule holds, and - for UI - that the design rules above
  were followed.
- Documentation counts. If you change behaviour that `README.md`, `docs/ZABBIX.md` or
  `docs/DEPLOY.md` describe, update them in the same pull request.
- By contributing you agree that your work is released under the [MIT licence](LICENSE).

## Reporting problems

Bugs and feature requests go through GitHub issues (there is a template). Security issues do
**not** - please read [`SECURITY.md`](SECURITY.md).
