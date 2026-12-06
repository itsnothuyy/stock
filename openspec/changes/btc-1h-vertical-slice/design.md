# Design

## Context

See `proposal.md` for the milestone rationale and the four capability specs for required behavior. The project has workflow files but no terminal runtime, database, or API yet. The read-only Atlas references are `../research/tbchart-system-atlas/docs/design/architecture.md`, `market-data.md`, and `rules.md` (paths relative to the project root). This design selects the BTCUSDT/1h path through their existing boundaries.

## Goals / Non-Goals

**Goals:**

- Make one public Binance Spot series flow through validation, durable storage, a pure rule, versioned publication, and a browser chart.
- Make every result traceable to venue, source candle revision, rule version, and the close when it became knowable.
- Make restart and historical correction behavior demonstrable with controlled feeds and real SQLite.

**Non-Goals:**

- Compute or display pressure in this change. The zone behavior remains the `structure-pressure-v1` zone behavior, so later pressure output does not redefine existing zones.
- Add scanner scheduling, top-50 ranking, alerts, paper orders, drawing tools, or Point & Figure.
- Tune the research thresholds or claim trading performance.

## Decisions

### 1. Preserve the Atlas runtime boundaries

Use a local Node service for the Binance public-data adapter, ingestion, SQLite transactions, replay coordinator, and local API. Use a pure TypeScript analysis module that accepts ordered committed candles and explicit rule configuration, then returns zone events and resumable state. It imports no storage, network, React, or chart code. A React client reads the service and renders the chart. This allows fixtures to test the rule without reproducing service behavior. **Alternative considered:** combine rule and chart state in the client; that would make restart, correction, and independent testing depend on an open browser.

The following is the **intended architecture**, not evidence that these components have been implemented. Each edge must later be checked against code and the corresponding tests.

```mermaid
flowchart LR
    B[Public Binance Spot REST and WebSocket] --> I[Local Node ingest and REST reconciliation]
    I --> C[(SQLite candle revisions)]
    C --> P[Node replay coordinator]
    P --> R[Pure TypeScript zone rule]
    R --> P
    P --> G[(SQLite checkpoints and projection generations)]
    C --> A[Local read API and SSE]
    G --> A
    I -. provisional candle preview .-> A
    A --> V[React candle and zone chart]
```

### 2. Give candles one identity and keep source observations

The candle key is `(venue=BINANCE_SPOT, symbol=BTCUSDT, interval=1h, openTimeMs)` with integer UTC milliseconds. Persist `closeTimeMs`, decimal-string OHLCV, `closed`, source, `observedAtMs`, revision, and raw-response hash or equivalent source evidence. A `candles` current-row table supports reads; an append-only candle revision archive retains the old and new normalized values. The analysis epoch starts after at least 400 chronological closed bars, and archived bars from that epoch remain replayable even if a later hot cache is pruned. **Alternative considered:** overwrite a bar in place; that loses correction provenance and cannot explain changed zone events.

Task 2.1 uses `PRAGMA user_version = 1` for a transactional first migration. `candles` stores the current revision pointer, with a foreign key to immutable `candle_revisions`; reads join the two. The archive has database triggers that reject updates and deletes. A store method appends a caller-validated, REST-reconciled closed candle revision and advances its pointer in one transaction. The ingest adapter will decide whether a REST observation merits a new revision in tasks 2.2–2.3. Migration v1 also reserves `series_quality`, `projection_generations`, `projection_heads`, `analysis_checkpoints`, and a monotonically increasing `event_log` sequence. No quality row or projection head is created by default, so an empty database cannot claim a current series or analysis result.

### 3. Treat WebSocket close as a hint, then reconcile with REST

Backfill bounded public REST pages oldest first. Reject misaligned, invalid, or noncontiguous rows and expose quality `gap` or another failure status. An `x=false` WebSocket kline is preview state only. An `x=true` update schedules a settled REST read for that closed interval; commit in SQLite only after REST identity and values pass validation. If REST is unavailable, keep the close pending and analysis at the last verified bar. On reconnect, fetch from the last committed open through the latest completed interval to fill gaps and detect corrections. Handle request weights and throttling without publishing stale data as current. **Alternative considered:** commit the WebSocket close immediately; this can differ from the later authoritative historical bar and change analysis silently.

For task 2.2, one call covers at most five pages of at most 1,000 UTC hourly rows each and returns a continuation open time when bounded work remains. The caller supplies the clock, and the query ends at the latest fully closed hour. Validate page order and hourly identity before writes; normalize nonnegative decimal strings without binary floating-point comparisons. Hash each source kline separately, and append a revision only when normalized OHLCV or close time changes. Keep valid rows after a gap but hold the verified watermark before its first missing or invalid hour. An interrupted run remains non-current; an explicit later fetch can repair the gap and reconnect already stored later rows. HTTP 429/418 stops the run and surfaces rate-limited quality without automatic retries. The service does not fetch on startup in this task.

For task 2.3, the service opens the BTCUSDT/1h public stream and serializes all REST catch-up work through one coordinator. WebSocket `x=false` updates replace an in-memory preview only when newer; `x=true` supplies an identity-only hint and REST reconciliation starts at least two seconds after the hour closes. Pending hints survive transient failures in memory and are reconstructed from the stored watermark or gap after restart. A watchdog checks a missed close two minutes after the boundary. Reconnect catch-up overlaps the last verified bar to detect corrections. The REST result identifies validated hours and changed revisions so only a confirmed hour clears its pending hint. The same bounded backfill supports an explicit one-shot CLI; service startup does not wait for remote connectivity. No database schema or analysis publication changes in this task.

### 4. Keep the Atlas zone rule causal and versioned

Implement the zone portion of `structure-pressure-v1`: strict pivots with three bars on each side; 14-period arithmetic true-range ATR; the previous 20 bars' median base volume; support/resistance bands from the pivot wick to body edge; maximum width `1.5 × ATR_at_pivot`; confirmation displacement `0.25 × ATR` and volume at least `1.2 ×` prior median; eight-bar candidate lifetime; invalidation by a close strictly beyond the wick edge by `0.10 × ATR`; and later overlap touch without same-bar confirm-and-touch. Zero or unavailable ATR rejects a candidate; zero prior volume median makes confirmation unavailable. Keep the Atlas event ordering and inclusive confirmation versus strict invalidation boundaries. An event records `pivotOpenTimeMs` separately from `effectiveCloseTimeMs`, plus zone identity, action, rule version, source bar revision, and projection generation. Events never use an unfinished or future bar. Golden expectations are authored independently of the implementation. **Alternative considered:** copy the Atlas reference model as the implementation or derive expected fixtures from new code; either would make a shared mistake harder to detect.

Task 3.1 fixes these parameter values under the v1 rule version. Its pure event has identity, action, geometry, and effective close; task 3.2 persists baseline events with source-revision and generation provenance, and task 3.3 handles corrected-generation supersession. The resumable pure state retains the last 20 evaluated candles and live zones, while expiry remains an internal transition rather than a published event.

### 5. Replay from valid checkpoints and publish atomically

Persist a checkpoint every 256 processed closes with all live candidates and confirmed zones, their identities and geometry, warm-up bars and revisions needed by the rule, last processed close, rule version, input fingerprint, and analysis epoch. On correction, choose the newest valid checkpoint strictly before the earliest changed bar, then replay current revisions from the candle pointer and revision archive to the latest verified close; otherwise replay from the epoch. A rule-version change starts a separate generation and replays from that epoch. Persist the replacement projection, mark the prior generation superseded, and move the current-generation pointer in one transaction. Publish a `projection.rebuilt` event only after that transaction commits. If required history is missing, mark the series rebuilding with the missing range and expose no partial projection as current. **Alternative considered:** recalculate only the changed bar or mutate existing zone rows; both can leave dependent later events inconsistent and erase the audit trail.

Task 3.2 adds schema v2 for generation-scoped zone events and the latest projection progress. The first coherent generation begins only after 400 consecutive verified closes; an event batch, its latest JSON rule state and input fingerprint, and any 256-close checkpoints commit together. Startup verifies the saved input fingerprint against current candle revisions before resuming. A mismatch marks that projection rebuilding and keeps its old generation for audit; task 3.3 implements its replacement replay and supersession notification. A read returns no current events while rebuilding or while the projection lags the verified candle watermark.

Task 3.3 marks a processed revision rebuilding in the candle-write transaction. Replay compares each saved checkpoint's cumulative input fingerprint and state tail with current revisions, keeps the latest valid 256-close prefix before the change, and re-evaluates the suffix using the pure rule. It copies prefix events with new generation keys and contiguous ordinals, and retains old generations unchanged. Under `BEGIN IMMEDIATE`, publication rechecks the verified watermark and source fingerprint, then writes the replacement generation, events, checkpoints, progress, old-generation supersession, head switch, and a sequenced `projection.rebuilt` log row in one transaction. A committed retry is a no-op. Missing current history records a gap and keeps progress rebuilding. Schema v2 already supports this path; task 3.3 adds no migration.

### 6. Serve a versioned snapshot and ordered local events

Expose read-only `GET /api/candles` and `GET /api/zones` for the fixed pair and an SSE `GET /api/events` for preview, committed-bar, quality, and rebuilt-projection notifications. Return the current projection generation and a monotonic event sequence with snapshots. The React client fetches a snapshot, subscribes from its sequence, and refetches on a sequence gap or reconnect. It swaps zone overlays by generation; chart time conversion from UTC milliseconds to chart seconds stays in the chart adapter. Show provisional candles distinctly and never infer an analytical event from them. Bind the service to `127.0.0.1`, serve the client from the same origin, and omit permissive CORS headers. **Alternative considered:** append SSE events directly into chart state without a snapshot or generation check; reconnects and corrections would leave stale or mixed overlays.

Task 4.1 returns `apiVersion: 1`, fixed venue/symbol/interval, quality and `lastEventSequence` in each SQLite read snapshot. Candle pages use inclusive aligned UTC-millisecond `from`/`to`, newest-first selection bounded to 500 by default and 1,000 maximum, then ascending output with an older-page cursor. Zones expose stored events only while the projection is ready. The existing `event_log` gains transactionally written `bar.committed`, `quality.changed`, and `projection.updated` rows alongside `projection.rebuilt`; the latter remains unchanged. SSE resumes after `Last-Event-ID` or `after`, while WebSocket preview notifications have no durable ID and are never inserted into the log. The development Vite proxy keeps `/api` on the client origin; built-client serving and chart rendering are later tasks.

Task 4.2 renders a manually refreshed snapshot with Lightweight Charts 5.3. The client compares the two snapshot sequences up to three times before showing zone overlays; a persistent mismatch leaves candles visible but zones unavailable. Only the chart adapter converts UTC millisecond candle opens to second-based chart times and decimal strings to display numbers. Event markers anchor to the bar whose close made the event knowable, while a readable list keeps pivot and effective close times separate. Candidate geometry is a one-bar outline; confirmed geometry extends from its confirmation bar to the invalidation bar or the latest loaded committed bar. A separate preview panel never enters the committed series. Task 4.3 adds live SSE reconciliation and generation replacement.

## Risks / Trade-offs

- **REST reconciliation adds close latency or stalls during outages** → Surface pending, stale, gap, or rate-limited quality and keep the last verified projection; do not promote a close hint to analytical input.
- **Replay may require more archived history than the hot query window holds** → Retain normalized revisions from the analysis epoch, validate checkpoint fingerprints, and report a missing range when replay cannot complete.
- **A zone can appear visually at an earlier pivot time than it was knowable** → Keep `effectiveCloseTimeMs` as the publication time and show the pivot time separately with a visible recognition time.
- **Thresholds may produce noisy structures in real markets** → Treat them as research defaults and verify deterministic behavior; assessing trading utility is outside this milestone.

## Migration Plan

Task 2.1 created schema v1. Task 3.2 upgrades existing files transactionally to v2, adding projection progress and zone-event storage without changing committed candles or quality. New files apply both migrations in one transaction. Migration failure rolls back and prevents the service from listening, while an unknown newer schema version is rejected without modification. A failed deployment can be rolled back by stopping the local service and restoring the prior local database backup; no external state is written.
