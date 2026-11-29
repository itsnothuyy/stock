# Proposal

## Why

Atlas has a design and an MVP acceptance list, but no running terminal path. One BTCUSDT/1h path is the smallest end-to-end milestone that can prove the data, analysis, persistence, replay, and chart contracts together before broader terminal features depend on them.

## What Changes

- Define ingestion of validated, REST-reconciled, closed Binance Spot BTCUSDT/1h candles into local SQLite, with incomplete and invalid data excluded from analysis.
- Define deterministic structure zone events from a pure TypeScript rule, with independent golden fixtures and causal event timing.
- Define durable candle revisions, restart recovery, checkpoint-based replay, and versioned publication when historical candles are corrected.
- Define a local read API and event stream that supply candles and current structure zones to a React chart.
- Require evidence for all six MVP checks in `docs/roadmap.md`, including a separate live public-data smoke test.
- Review the intended architecture against a GitDiagram map of pushed code at three implementation checkpoints, recording verified differences without treating the generated map as test evidence.
- Defer top-50 scanning, pressure display, alerts, paper trading, and Point & Figure to later changes.

## Capabilities

### New Capabilities

- `market-data/closed-candles`: Validate, reconcile, and persist closed BTCUSDT/1h candle revisions with explicit venue and time identity.
- `analysis/structure-zones`: Produce causal structure zone events from committed bars using the Atlas `structure-pressure-v1` zone behavior.
- `analysis/replay-publication`: Recover and replay derived state after restart or source correction, and publish only a coherent projection generation.
- `chart/candle-zone-view`: Read and display committed candles and current zone events from the local backend.

### Modified Capabilities

None; this project has no existing capability specs.

## Impact

The subsequent implementation will add a local Node service, SQLite persistence, a pure TypeScript analysis core, local read endpoints and event stream, and a React chart client. This proposal creates planning artifacts only; it changes no application API, database schema, or runtime behavior yet. The Atlas design remains the reference for the requirements below.
