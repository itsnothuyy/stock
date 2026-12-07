# Spec Delta

## Purpose

Give the local user a chart view of committed BTCUSDT/1h candles and the current structure zone projection supplied by the backend.

## ADDED Requirements

### Requirement: Chart reads committed candles and current zones
The system SHALL provide a local read surface for BTCUSDT/1h candles and zone events and SHALL render those backend results together on a chart with correct time identity.

#### Scenario: Backend candles and zones appear on chart (MVP-4)
- **WHEN** the backend has committed BTCUSDT/1h candles and a current zone projection
- **THEN** the chart displays the same candle series and zone geometry, with each event placed at its effective close time and with its source pivot time distinguishable

#### Scenario: Chart conversion preserves causal timing
- **WHEN** a zone event has a pivot open time earlier than its effective close time
- **THEN** the marker is anchored to the closed bar containing the effective close, and the pivot and recognition close remain separate UTC timestamps in the readable event details
- **AND** decimal prices and UTC millisecond times are converted for display only inside the chart adapter

#### Scenario: Initial snapshot changes during loading
- **WHEN** candle and zone snapshots have different durable event sequences
- **THEN** the client retries a bounded number of times and, if they still disagree, shows the candles with no zone overlay and an explicit changing-data status

#### Scenario: Zone history is visibly bounded
- **WHEN** a confirmed zone is later invalidated
- **THEN** its displayed price band ends on the invalidation bar, while candidate, touch, and invalidation actions remain distinguishable as events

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

#### Scenario: A publication races the snapshot subscription
- **WHEN** a durable event commits after a coherent snapshot is read but before the chart subscribes
- **THEN** the chart subscribes after that snapshot's sequence and reconciles the event without requiring manual refresh

#### Scenario: A notification arrives during reconciliation
- **WHEN** a newer durable event arrives while the chart reloads its snapshots
- **THEN** the chart does not publish a snapshot older than that event and keeps only one reconciliation request active

#### Scenario: A sequence gap or changing snapshot interrupts the view
- **WHEN** a durable sequence is skipped or the candle and zone snapshots remain at different sequences after bounded retries
- **THEN** the chart hides zone overlays, shows its changing or reconnecting state, and reloads coherent snapshots before showing zones again

#### Scenario: Preview is cleared independently of committed data
- **WHEN** the local stream sends an unsequenced `candle.preview` update followed by `preview: null`
- **THEN** only the labeled provisional preview changes and clears; committed candles, zone events, and the durable sequence remain unchanged

#### Scenario: Sequenced notifications can be resumed
- **WHEN** committed candles, meaningful quality changes, normal projection updates, or replacement generations are published
- **THEN** a durable event sequence identifies each committed notification and the local stream can resume strictly after a supplied sequence across a service restart
- **AND** a provisional preview carries no durable sequence and cannot be replayed as a committed event
