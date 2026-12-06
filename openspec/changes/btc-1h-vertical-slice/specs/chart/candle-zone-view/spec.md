# Spec Delta

## Purpose

Give the local user a chart view of committed BTCUSDT/1h candles and the current structure zone projection supplied by the backend.

## ADDED Requirements

### Requirement: Chart reads committed candles and current zones
The system SHALL provide a local read surface for BTCUSDT/1h candles and zone events and SHALL render those backend results together on a chart with correct time identity.

#### Scenario: Backend candles and zones appear on chart (MVP-4)
- **WHEN** the backend has committed BTCUSDT/1h candles and a current zone projection
- **THEN** the chart displays the same candle series and zone geometry, with each event placed at its effective close time and with its source pivot time distinguishable

#### Scenario: No derived result is available
- **WHEN** the backend has candles but analysis is warming up or rebuilding
- **THEN** the chart displays the candles and an explicit analysis status without inventing a zone or treating unavailable analysis as an empty valid result

#### Scenario: Versioned local snapshots are coherent
- **WHEN** a client reads BTCUSDT/1h candles or zones while ingest or replay may update SQLite
- **THEN** each response contains the fixed venue/series identity, quality, current committed revision or ready generation, and an event sequence read from the same database snapshot
- **AND** candle pages are bounded, ordered by open time, and never include the in-memory preview among analytical candles

#### Scenario: Rebuilding withholds an old generation
- **WHEN** a corrected processed revision has marked projection progress rebuilding
- **THEN** the zone read reports rebuilding and no current zone events until replacement publication commits

#### Scenario: Preview remains provisional on the read surface
- **WHEN** the public stream updates or clears an unfinished BTCUSDT/1h candle
- **THEN** the local API may expose that preview separately from committed candles and send an unsequenced preview notification, without writing it to SQLite or deriving a zone

### Requirement: Chart follows projection changes without mixing generations
The system SHALL combine an initial backend snapshot with subsequent local events while displaying zone events from only one current projection generation at a time.

#### Scenario: Correction replaces visible zones (MVP-6)
- **WHEN** the backend publishes a new projection generation after historical correction
- **THEN** the chart replaces the old zone overlay with the new current generation and visibly reflects any removed, moved, or added zone

#### Scenario: Reconnect obtains current state
- **WHEN** the chart reconnects after missing one or more publication events
- **THEN** it reloads the current backend snapshot before resuming live updates, so stale zones do not remain visible

#### Scenario: Sequenced notifications can be resumed
- **WHEN** committed candles, meaningful quality changes, normal projection updates, or replacement generations are published
- **THEN** a durable event sequence identifies each committed notification and the local stream can resume strictly after a supplied sequence across a service restart
- **AND** a provisional preview carries no durable sequence and cannot be replayed as a committed event
