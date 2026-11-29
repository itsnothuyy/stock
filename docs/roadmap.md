# Development roadmap

The [Atlas first-release design](../../research/tbchart-system-atlas/docs/design/index.md) defines the intended independent terminal. The [architecture](../../research/tbchart-system-atlas/docs/design/architecture.md), [rules](../../research/tbchart-system-atlas/docs/design/rules.md), [market-data design](../../research/tbchart-system-atlas/docs/design/market-data.md), and [acceptance scenarios](../../research/tbchart-system-atlas/docs/design/decisions-and-acceptance.md) are inputs to future OpenSpec changes. They are not evidence that a terminal feature exists.

Progress is earned when a milestone's acceptance evidence is recorded and reviewed. The weights below are planning estimates for the defined first release, not a schedule or a measure of code volume. Revisit them when scope changes.

| Milestone | Weight | Status | Evidence required |
| --- | ---: | --- | --- |
| Research, design, and development workflow | 10 | Complete | [Workflow foundation evidence](evidence/workflow-foundation.md) and the initial local commit. |
| BTCUSDT/1h vertical slice | 25 | Not started | All six MVP checks below pass against the implemented service, core, storage, and chart. |
| Top-50 data and scanner | 20 | Not started | Recorded universe snapshot, 1h/daily closed-bar scans, durable retries, and correction-safe publication pass integration tests. |
| Complete chart and analysis interaction | 15 | Not started | Pressure, volume, indicators, drawings, and watchlist work with venue and data-quality labels. |
| Alert previews and paper trading | 15 | Not started | Deduplicated local alerts and deterministic next-eligible-bar paper fills pass ledger and failure-path tests. |
| First-release hardening | 15 | Not started | Reconnect, stale/rate-limited data, backup, local API security, performance, accessibility, and recovery gates pass. |

## First implementation milestone: BTCUSDT/1h vertical slice

Create one OpenSpec change named `btc-1h-vertical-slice`. Its proposal, specs, design, and tasks must turn these checks into observable scenarios before code is written:

1. BTCUSDT 1-hour candles are fetched, validated, and stored in SQLite with explicit venue and timestamp identity.
2. An unfinished candle creates no structure event.
3. A pure rule produces the expected events for approved golden fixtures, including causal event timing.
4. The chart displays candles and structure events supplied by the local backend.
5. Restarting the service preserves committed candles and derived state.
6. A historical candle correction changes affected results as specified by replay tests and retains correction provenance.

The slice proves one symbol and one interval end to end. The top-50 scanner, complete chart tools, alerts, and paper trading belong to later changes. The Atlas's executable reference model is a design aid; it is not the implemented terminal or an independent oracle by itself.

## Milestone evidence

For each completed milestone, save a short note under `docs/evidence/` and link it from the status table. Include the commit or diff, exact test commands and observed results, one input-to-output trace, and remaining unknowns. Mark a milestone complete only after its stated checks pass. Review the design if a check is intentionally changed.

Point & Figure remains a later extension beyond this first-release roadmap.
