# Atlas Terminal

This is the separate development project for an independent, local, single-user crypto research terminal. The [TBChart System Atlas design](../research/tbchart-system-atlas/docs/design/index.md) is its research and design reference. The terminal will use public Binance Spot data and simulated orders; it does not reproduce TBChart's private implementation.

The project contains a local Node service, a versioned SQLite storage boundary, a pure zone rule, and a React/Vite client. BTCUSDT/1h REST backfill, WebSocket close-hint reconciliation, correction replay, the local read API, and a manually refreshed candle-zone chart are implemented. Snapshot/SSE reconciliation is a later task in the active OpenSpec change.

The service files are grouped by responsibility:

```text
src/service/
├── main.ts                    # Local HTTP service entry point
├── api/
│   ├── http-server.ts         # Read routes and testable server factory
│   ├── snapshots.ts           # Versioned candle and zone snapshots
│   └── events.ts              # Sequenced SSE and provisional previews
├── market-data/
│   ├── backfill.ts            # Bounded REST fetch, validation, and persistence
│   ├── binance-rest.ts        # Public Binance HTTP adapter
│   ├── binance-stream.ts      # Public WebSocket and message parser
│   ├── coordinator.ts         # Preview, close hints, retry, reconnect, watchdog
│   ├── kline-validation.ts    # Pure REST kline validation and normalization
│   ├── mode.ts                # Offline switch
│   ├── sync-once.ts           # Manual one-shot REST command
│   └── sync-range.ts          # Shared catch-up starting range
├── projection/
│   └── zone-projection.ts     # Durable state, checkpoints, and correction replay
└── storage/
    ├── candle-store.ts        # Current candle and revision reads/writes
    ├── event-log.ts           # Durable event sequence
    ├── migrations.ts          # Versioned SQLite schema
    ├── series-quality.ts      # Series quality reads/writes
    └── sqlite.ts              # Database open and migration boundary
```

## Start here

1. Read the [roadmap](docs/roadmap.md) for the MVP gate and later milestones.
2. Read the [development workflow](docs/development-workflow.md) before starting a change.
3. Read [AGENTS.md](AGENTS.md) for the invariants that apply throughout the project.

Reviewed GitDiagram snapshots and their source checks are indexed in [architecture diagrams](docs/diagrams/README.md). These show the code at named commits; the active OpenSpec design describes intended behavior.

OpenSpec is a project-local development dependency. From this directory:

```sh
npm ci
npm run spec:status
npm run spec:validate
```

To run the scaffold on Node 24 or later:

```sh
npm run typecheck
npm test
npm run test:browser
npm run dev
```

`npm run dev` starts the local service and client. The service connects to the public Binance BTCUSDT/1h stream and performs REST catch-up in the background; remote failures are logged while the SQLite health endpoint remains available. To work without network access, use `ATLAS_MARKET_DATA=off npm run dev`. To run one bounded REST sync manually, **stop the service first**, then run `npm run sync:once`; the command checks the configured service port before opening the configured database. It prints quality, verified hours, revision changes, and a continuation cursor when more history remains. Each run requests at most five pages. No API key is needed. `ATLAS_PORT` defaults to `4317` and `ATLAS_DB_PATH` defaults to `data/atlas.sqlite`; port `0` selects a free loopback port for isolated service tests and is rejected by the `sync:once` CLI because it cannot identify a running service. The Vite development proxy remains configured for port `4317`.

`npm test` checks the independent golden fixtures against the pure zone rule and uses temporary SQLite files to test migrations, candle revisions, controlled REST backfill, fake-stream coordination, restartable zone projections, and the local HTTP/SSE API. Projection tests use a second Node process to reopen committed state without a new feed event. `npm run test:browser` needs Playwright Chromium (`npx playwright install chromium`); its restart test starts the actual offline service in child processes against a temporary database and routes browser API/SSE traffic to their ephemeral ports.

The exported `backfillClosedHours` service function requests bounded public Binance Spot pages and records only validated, closed candles. The coordinator treats WebSocket closes as hints, waits two seconds after a close, and uses REST to verify the exact hour. Unfinished updates remain memory-only previews. On reconnect or a missed hint, it resumes from the stored quality watermark with an overlap to detect corrections. A separate live endpoint smoke test is task 5.3.

Open `http://127.0.0.1:5173` for the client or `http://127.0.0.1:4317/api/health` for the default service. The client loads the latest 500 committed candles and the current zone projection, then follows sequenced SSE updates; **Refresh snapshot** also reloads them. The [local API guide](docs/local-api.md) documents candle/zone reads and SSE. The service creates an ignored local SQLite file under `data/` and migrates it to schema v2 before listening. After 400 consecutive verified closes, it stores zone events, resumable rule state, and checkpoints every 256 processed bars. A historical correction hides the old projection until replay atomically publishes a replacement generation. On Node 24.5, `node:sqlite` and TypeScript stripping may print experimental warnings. Fixture math and expectations are documented in [fixtures/README.md](fixtures/README.md).

The active OpenSpec change is `btc-1h-vertical-slice`. Its proposal turns the six MVP checks in the roadmap into observable scenarios; the remaining tasks implement and verify them. Use `$openspec-apply-change` in Codex for implementation work.

The Atlas lives alongside this repository in the current workspace. Its links are local planning references. Each approved OpenSpec change must state the behavior it needs inside this repository so that the implementation does not depend on the Atlas directory at runtime.
