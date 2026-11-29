# Atlas Terminal engineering rules

Read the active OpenSpec change and the relevant [Atlas design](../research/tbchart-system-atlas/docs/design/index.md) before a nontrivial implementation. The Atlas describes a proposal, not running terminal behavior. Put feature requirements and decisions in OpenSpec; keep this file for durable project invariants.

- Keep venue, symbol, interval, and integer UTC millisecond timestamps explicit. `BINANCE_SPOT:BTCUSDT` identifies a pair; an unlabeled symbol does not.
- Commit only verified closed candles to analytical state. Provisional chart candles must not create structure events, scan matches, or paper fills.
- Keep rule evaluation deterministic for identical ordered candles, parameters, and rule version. Do not use future bars to decide an earlier event.
- Preserve candle revisions and the provenance of derived results. A historical correction must rebuild affected projections and supersede prior results visibly, not silently overwrite them.
- Keep the analysis core independent of rendering, HTTP, WebSocket, and storage code. Use the same rule behavior for chart, replay, and scanner paths.
- Treat approved golden fixtures as independent expected behavior. Explain and review any intentional fixture change; do not change expected results merely to make a failing implementation pass.
- Test boundaries with realistic adapters and persistence where they matter. A mocked repository alone cannot prove SQLite behavior, restart recovery, or correction replay.
- Report the exact checks run, their observed results, and any untested behavior. At each completed milestone, record a brief input-to-output teach-back and remaining unknowns.

The first release uses public market data and local simulation only. Do not add exchange credentials or real order submission without a separately approved change.
