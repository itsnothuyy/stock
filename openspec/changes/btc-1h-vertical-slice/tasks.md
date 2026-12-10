# Tasks

These checkboxes track implementation work. No MVP acceptance check is complete until end-to-end evidence is recorded.

## 1. Fixtures and project scaffold

- [x] 1.1 Create the Node, TypeScript, SQLite, and React project scaffold with separate service, pure analysis, and client modules; verify install, typecheck, and the local development startup command run.
- [x] 1.2 Author independent BTCUSDT/1h golden fixtures and expected zone events for strict pivots, causal recognition, confirmation, touch, invalidation, expiry, equal extremes, zero-volume median, and unfinished bars; verify fixture inputs and expected outputs are reviewed without generating them from the implementation. [MVP-2, MVP-3]
- [x] 1.3 Configure CI for typecheck, automated tests, and build once those commands exist; verify the same commands pass locally and in CI.
- [x] 1.4 Reauthenticate GitHub CLI, review tracked files for public disclosure, create the Atlas Terminal public GitHub remote, and verify `git remote -v` and a successful push before the first code checkpoint.

## 2. Closed-candle ingest and persistence

- [x] 2.1 Add SQLite migrations for current candles, append-only revisions, quality state, analysis checkpoints, projection generations, and event sequence; verify a migration test opens a real SQLite database, writes and reloads a revision, and can reopen after process restart. [MVP-1, MVP-5]
- [x] 2.2 Implement bounded oldest-first public REST backfill and strict BTCUSDT/1h validation; verify controlled-feed tests store valid contiguous closed bars with venue and UTC millisecond identity, reject invalid bars, and surface a missing hour without advancing analysis. [MVP-1]
- [x] 2.3 Implement `x=false` preview, `x=true` close-hint REST reconciliation, and reconnect catch-up; verify controlled-feed tests show previews never commit, REST failure leaves a close pending, and a later fetch commits or revises the correct bar. [MVP-2, MVP-6]
- [x] 2.4 At the ingest + SQLite checkpoint, run its focused checks, review the diff, and open one PR for user review; after merge to public `main`, attempt GitDiagram regeneration and record its URL or pending status, commit SHA, checked data-flow edges, and discrepancies in milestone evidence, with findings verified against source and tests.

## 3. Pure zone rule and replay

- [x] 3.1 Implement the pure `structure-pressure-v1` zone behavior without pressure output; verify it passes the independent golden fixtures and repeated identical inputs yield identical identities, geometry, actions, and effective times. [MVP-2, MVP-3]
- [x] 3.2 Persist resumable zone state and checkpoints every 256 processed closes; verify a real-SQLite restart test restores committed bars and the identical current projection without a new feed event. [MVP-5]
- [x] 3.3 Implement correction replay from the newest valid checkpoint strictly before the changed bar, or from the analysis epoch; verify a real-SQLite test retains both candle revisions and old projection history, atomically supersedes the old generation, and withholds publication when required history is missing. [MVP-6]
- [x] 3.4 At the rule + replay checkpoint, run its focused checks, review the diff, and open one PR for user review; after merge to public `main`, attempt GitDiagram regeneration and record its URL or pending status, commit SHA, checked rule/replay edges, and discrepancies in milestone evidence, with findings verified against source and tests.

## 4. Local API and chart

- [x] 4.1 Implement versioned `GET /api/candles`, `GET /api/zones`, and sequenced SSE `/api/events` from the local Node service; verify API tests return the current generation, ordered event sequence, quality state, and only committed candles as analytical data. [MVP-2, MVP-4, MVP-6]
- [x] 4.2 Implement the React candle and zone view with UTC-millisecond-to-chart-time conversion at the adapter; verify a browser test renders backend candles, zone geometry, effective recognition time, separate pivot time, and an explicit warm-up or rebuilding state. [MVP-4]
- [x] 4.3 Implement snapshot/SSE reconciliation and generation replacement in the chart; verify a browser test reconnects after a missed event and removes stale zone overlays when a corrected generation is published. [MVP-6]
- [x] 4.4 At the API + chart checkpoint, run its focused checks, review the diff, and open one PR for user review; after merge to public `main`, attempt GitDiagram regeneration and record its URL or pending status, commit SHA, checked API/chart edges, and discrepancies in milestone evidence, with findings verified against source and tests.

## 5. End-to-end milestone verification

- [x] 5.1 Run a controlled-feed end-to-end test through real SQLite, pure analysis, and local API; record evidence that valid BTCUSDT/1h bars persist, unfinished bars produce no event, and approved fixtures produce the expected causal events. [MVP-1, MVP-2, MVP-3]
- [x] 5.2 Run a browser end-to-end test against the local service, including restart and a corrected historical bar; record evidence that chart candles and zones match the backend, restart preserves current state, and correction visibly replaces the prior generation. [MVP-4, MVP-5, MVP-6]
- [ ] 5.3 Run a separate live smoke test using the public Binance Spot BTCUSDT/1h endpoint; record the fetch time, venue, returned closed-bar identity, validation outcome, and SQLite row identity, or record the failure without claiming the milestone complete. [MVP-1]
- [ ] 5.4 Record the observed result and link to evidence for each of the six roadmap checks, review the implementation diff, and write a short input-to-output teach-back with what tests establish and what remains unknown; verify no check is marked complete without evidence. [MVP-1, MVP-2, MVP-3, MVP-4, MVP-5, MVP-6]

## Acceptance trace

| Roadmap check | Spec scenario | Verification tasks |
| --- | --- | --- |
| MVP-1: BTCUSDT/1h fetched, validated, stored | `Valid public history is stored` | 2.1, 2.2, 5.1, 5.3 |
| MVP-2: unfinished candle creates no event | `Unfinished candle is preview only`; `Preview changes do not change events` | 1.2, 2.3, 3.1, 5.1 |
| MVP-3: pure rule matches golden fixtures | `Approved fixtures yield expected events`; `Pivot recognition waits for right-hand bars` | 1.2, 3.1, 5.1 |
| MVP-4: chart shows backend candles and events | `Backend candles and zones appear on chart` | 4.1, 4.2, 5.2 |
| MVP-5: restart preserves committed state | `Restart retains the current view` | 2.1, 3.2, 5.2 |
| MVP-6: correction changes results by replay | `Historical correction supersedes prior result`; `Correction replaces visible zones` | 2.3, 3.3, 4.3, 5.2 |

## Workflow follow-up

- After implementation and evidence review, archive this OpenSpec change and verify the archived capability specs.
