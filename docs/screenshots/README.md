# Screenshots

The README lists the PNGs below and links here. They are not committed yet - the README carries a
plain table rather than broken image links until they are; add them, and the `![...]` embeds, before
the first tagged release.

| File                 | Screen                                                        | Demo scenario |
| -------------------- | ------------------------------------------------------------- | ------------- |
| `status.png`         | Status tab with the headline, On air tiles and Infrastructure | degraded      |
| `problems.png`       | Problems tab, Active segment grouped by severity              | major         |
| `hosts.png`          | Hosts tab, boards as sections grouped by device kind          | degraded      |
| `host-detail.png`    | Host detail with the stat cards and the 24 h sparkline        | degraded      |
| `problem-detail.png` | Problem detail with the action grid and history rail          | major         |
| `settings.png`       | Settings with Boards and Push notifications                   | all clear     |

## How to capture

1. `pnpm dev`, open <http://localhost:5173> in Chrome or Edge.
2. Open the device toolbar (F12 → toggle device emulation) and choose a **390 x 844** viewport with
   a device pixel ratio of 3. Dark background is the app's own; no OS frame is needed.
3. Tap **Try it with sample data** and pick the scenario from the table in Settings → Demo.
4. Capture with _Capture screenshot_ from the dev-tools command menu so the image is exactly the
   viewport (1170 x 2532 px). Save as PNG with the file name above.
5. Optionally shrink to 780 px wide with any lossless resizer to keep the repository small.

## Rules

- **Demo mode only.** Never capture a screen that is signed in to a real Zabbix server. Screenshots
  are subject to the same no-organisation-data rule as the code: no real host names, addresses,
  call signs, people or server URLs.
- The sample data in demo mode is invented (stations KXYZ and KQRS; people such as Ada Dawson and
  Ben Ortiz), so anything it shows is safe to publish.
- Do not edit the pixels beyond cropping and resizing; the screenshots should show what the app
  really renders.
