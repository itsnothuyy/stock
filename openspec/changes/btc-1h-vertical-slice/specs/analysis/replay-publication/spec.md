# Spec Delta

## Purpose

Keep derived zone state durable and coherent when the local service restarts or an authoritative historical candle revision changes past conclusions.

## ADDED Requirements

### Requirement: Restart restores committed and derived state
The system SHALL recover the latest committed candle revisions and a consistent current zone projection from local durable state before serving them as current.

#### Scenario: Analysis waits for a complete epoch
- **WHEN** fewer than 400 consecutive verified BTCUSDT/1h closes are available from the proposed analysis start, or a gap interrupts them
- **THEN** no zone projection is published as current and no candle beyond the gap is evaluated

#### Scenario: Resumable state is committed with events
- **WHEN** a contiguous verified series is evaluated
- **THEN** its zone events and latest resumable state commit together, with checkpoints at processed closes 256, 512, and each subsequent multiple of 256

#### Scenario: Projection persistence fails
- **WHEN** storing a zone event, state, or checkpoint fails during an evaluation batch
- **THEN** the batch leaves no partial events, advanced state, or newly published generation

#### Scenario: Restart retains the current view (MVP-5)
- **WHEN** the service restarts after committed BTCUSDT/1h candles and zone events have been stored
- **THEN** its local read surface returns the same committed candle identities and current zone projection as before restart, without requiring a new market update

#### Scenario: Historical revision awaits replay
- **WHEN** a committed candle revision changes at or before the last processed close and correction replay is not yet available
- **THEN** the old generation remains auditable but is not returned as a current zone projection, and later closes are not appended to it

### Requirement: Corrections replay affected results with provenance
The system SHALL replay analysis from a state before the earliest corrected bar, retain revision provenance, and publish results under a new projection generation that supersedes the prior current generation.

#### Scenario: Historical correction supersedes prior result (MVP-6)
- **WHEN** an authoritative fetch revises a closed historical candle that affects a previously published zone
- **THEN** the system recomputes affected zone events, identifies the source candle revision and rule version, and exposes only the replacement generation as current while retaining the prior generation for audit

#### Scenario: Correction has no new event
- **WHEN** replay after a corrected candle removes a previously published zone without creating a replacement zone
- **THEN** the current projection omits the old zone and the publication explicitly signals that the previous generation was superseded

### Requirement: Incomplete replay is never published as current
The system SHALL withhold a new projection until all required source candles and replay state are available and the rebuilt projection is complete.

#### Scenario: Required history is unavailable
- **WHEN** a correction cannot be replayed because an earlier checkpoint or required archived candle is unavailable
- **THEN** the affected projection is marked rebuilding or unavailable, and no partial replacement generation is presented as current
