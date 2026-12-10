# Task 5.2: browser, service restart, and correction evidence

Date: 2026-12-10. Implementation/test commit: `cc0b57b3f7461cf83ecd68512ca8049a8b008157`. The executable browser scenario is [`tests/browser/restart-correction.spec.ts`](../../tests/browser/restart-correction.spec.ts); runtime override validation is in [`tests/runtime-config.test.ts`](../../tests/runtime-config.test.ts). It uses Chromium, the real `src/service/main.ts` process, a temporary SQLite file, controlled Binance-shaped REST responses, and real HTTP snapshots plus SSE. `ATLAS_MARKET_DATA=off` prevents a live Binance call. Each service process binds `127.0.0.1` on an OS-selected port; the browser routes `/api` requests to that port without replacing `EventSource`.

## Input-to-output trace

1. The controlled feed supplies 400 flat warm-up hours, followed by the approved `support-lifecycle` fixture's 27 closed hours. `syncOnce()` commits them to SQLite and produces ready generation 1. The local API returns 427 ordered candles with quality `current`, and the fixture's four literal zone events. Chromium renders 427 closed bars, four event rows, candidate and confirmed SVG bands, and a chart canvas. Each event row displays its literal action, band, pivot UTC, effective close UTC, and bar-open identity for the effective close.
2. The test sends `SIGTERM` to the offline service, waits for exit, and starts a new Node process against the same file with no feed update. The browser's real SSE connection drops and reconnects without a manual Refresh. The reopened API returns identical candles, quality, generation 1 projection, and event sequence. Four event rows return; reloading the page yields the same view.
3. With the service stopped, a controlled REST fetch changes the low of fixture bar 19 to equal the pivot low. Storage retains revision 1, commits revision 2, and marks the projection `rebuilding`. The next real service startup replays that correction. The browser reconnects without Refresh, shows ready generation 2 with 427 candles, and removes all four old event rows and SVG bands. A page reload keeps generation 2 empty. SQLite retains generation 1's four zone events, marks it superseded, and has exactly one `projection.rebuilt` log entry.

This is executable evidence for **MVP-4, MVP-5 and MVP-6**. The browser checks event timing through the readable event rows and their `data-event-open-ms` mapping; chart adapter unit tests cover the millisecond-to-chart-time conversion. The test does not inspect candlestick pixels. Live public Binance availability remains task 5.3, and the six-check milestone is assessed in task 5.4.

## Observed local checks

| Command | Result |
| --- | --- |
| `npm ci` | Exit 0; 162 packages installed from lockfile. |
| `npm run typecheck` | Exit 0. |
| `npm test` | Exit 0; 106 passed, 0 failed. |
| `npm run test:browser` | Exit 0; 4 Chromium tests passed, including the service-process restart scenario. |
| `npm run build` | Exit 0; TypeScript and Vite build passed. |
| `npm run spec:status` | Exit 0; 4/4 planning artifacts complete. |
| `npm run spec:validate -- --strict` | Exit 0; 1 change passed. |
| `git diff --check` | Exit 0. |

## CI

PR #21 at commit `62c88c1fa2d2d410a020ab416ab4982b3d699588`: [`verify` passed in 1m9s](https://github.com/itsnothuyy/stock/actions/runs/48545480404/job/149148360602). This run covered the implementation, browser test, and the initial evidence note. The final documentation commit will receive its own CI run before task handoff.
