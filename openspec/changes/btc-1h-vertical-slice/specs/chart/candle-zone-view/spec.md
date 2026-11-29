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

### Requirement: Chart follows projection changes without mixing generations
The system SHALL combine an initial backend snapshot with subsequent local events while displaying zone events from only one current projection generation at a time.

#### Scenario: Correction replaces visible zones (MVP-6)
- **WHEN** the backend publishes a new projection generation after historical correction
- **THEN** the chart replaces the old zone overlay with the new current generation and visibly reflects any removed, moved, or added zone

#### Scenario: Reconnect obtains current state
- **WHEN** the chart reconnects after missing one or more publication events
- **THEN** it reloads the current backend snapshot before resuming live updates, so stale zones do not remain visible
