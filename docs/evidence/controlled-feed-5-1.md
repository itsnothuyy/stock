# Task 5.1: controlled BTCUSDT/1h input-to-output evidence

Test source: [`tests/controlled-feed-e2e.test.ts`](../../tests/controlled-feed-e2e.test.ts), committed at `d69106703041d29f391cbe9a622cad2ba47ae0aa`. This test uses Binance-shaped responses from a controlled `KlineFetch`, a real temporary SQLite file, `syncOnce()`, a real local HTTP server on an ephemeral loopback port, and `GET /api/candles` plus `GET /api/zones`. It makes no Binance network request.

## Trace and observed assertions

1. On a fresh database, `syncOnce()` requests 400 closed hours before 2024-01-01T00:00:00Z. The fake returns exactly those 400 hours within the requested Binance REST range. SQLite gains 400 current revisions, quality becomes `current` through 2023-12-31T23:59:59.999Z, and generation 1 has no zone events.
2. For each of the nine approved fixtures, a second `syncOnce()` overlaps the last verified warm-up hour and obtains the fixture's closed bars. The API returns `BINANCE_SPOT:BTCUSDT/1h`, all committed OHLCV values in open-time order, the verified close watermark, and ready generation 1. Its event sequence matches the fixture's independent literal expectations for identity, action, band, pivot and effective close. Across the fixtures, **all 11 expected events match**. Every persisted event cites source revision 1 and the close of its source hour; recognition does not appear at the earlier pivot time.
3. For the unfinished third right-hand bar, a fake `x=false` WebSocket update appears only as `preview` in `/api/candles`. Candle revisions, zone rows and the durable event sequence stay unchanged. A fake `x=true` close hint still writes no candle. After a later `syncOnce()` receives that hour from REST, a candidate appears at the literal close time of the third right-hand bar and the preview is gone.
4. When REST omits that third right-hand hour but supplies later valid bars, quality becomes `gap` and the verified watermark stops immediately before the missing hour. Later bars may be stored, while `/api/zones` and `zone_events` contain no candidate derived from them.

These observations support controlled-feed evidence for **MVP-1, MVP-2 and MVP-3**. They do not establish live Binance availability (task 5.3), chart rendering and restart across a new process (task 5.2), or completion of the six-check milestone (task 5.4).

## Checks

Local run on 2026-12-09 at test commit `d69106703041d29f391cbe9a622cad2ba47ae0aa`:

| Command | Observed result |
| --- | --- |
| `npm ci` | Exit 0; 162 packages installed from lockfile. |
| `npm run typecheck` | Exit 0. |
| `npm test` | Exit 0; 103 tests passed, 0 failed. The new controlled test contributes 12 passing subtests. |
| `npm run test:browser` | Exit 0; 3 Chromium tests passed. |
| `npm run build` | Exit 0; TypeScript check and Vite build passed. |
| `npm run spec:status` | Exit 0; 4/4 OpenSpec artifacts complete. |
| `npm run spec:validate -- --strict` | Exit 0; 1 change passed. |
| `git diff --check` | Exit 0. |

The [GitHub Actions `verify` job](https://github.com/itsnothuyy/stock/actions/runs/48289411649/job/148252624747) passed in 1m17s on PR #20 head `315a519b2d3dd527b9a0baf9c2a8f047c6e37d65`, which contains the test and this evidence note. The task-completion marker is a subsequent documentation-only commit; its final CI result is recorded in the PR description.
