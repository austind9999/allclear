<!-- Thank you. Keep the pull request focused; open an issue first for changes to the roll-up
model, the client contract or the relay wire format. -->

## What this changes

<!-- One or two sentences. Link the issue if there is one: Fixes #123 -->

## Why

## How it was tested

<!-- Commands you ran, scenarios you clicked through in demo mode, devices or Zabbix versions tried. -->

## Screenshots (UI changes)

<!-- Before / after from demo mode. Never from a real server. -->

## Checklist

- [ ] `pnpm check` passes locally (private-data guard, typecheck, lint, test, build).
- [ ] New or changed logic has unit tests next to the code.
- [ ] **No organisation-specific data** anywhere in the diff: no real host names, addresses, server
      URLs, call signs, people or screenshots from a real server. Sample data is invented, and
      `pnpm check:private` passes.
- [ ] UI changes use the design tokens (CSS variables, no raw hex), keep tap targets at 44 px or
      more, show severity as word + colour, and keep headings at weight 500 or lighter.
- [ ] Docs updated where behaviour changed (`README.md`, `docs/ZABBIX.md`, `docs/DEPLOY.md`,
      `docs/ARCHITECTURE.md`).
- [ ] Commit messages follow Conventional Commits (`feat:`, `fix:`, `docs:`...).
