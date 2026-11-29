# Spec Delta

## Purpose

Provide a trustworthy history of Binance Spot BTCUSDT/1h candles so downstream analysis consumes only validated, closed, revisioned market data.

## ADDED Requirements

### Requirement: Closed candles have stable identity and durable history
The system SHALL validate and persist closed BTCUSDT/1h candles under an explicit venue, symbol, interval, and UTC millisecond open time, retaining source and revision provenance.

#### Scenario: Valid public history is stored (MVP-1)
- **WHEN** a public Binance Spot BTCUSDT/1h response contains a contiguous range of valid, closed candles
- **THEN** the system stores the normalized candles in SQLite under `BINANCE_SPOT:BTCUSDT`, with integer UTC millisecond times and source revisions available after restart

#### Scenario: A source correction creates a revision
- **WHEN** a later authoritative fetch changes the OHLCV values for an already stored closed candle
- **THEN** the system retains the earlier revision and records a newer revision for the same venue, symbol, interval, and open time

#### Scenario: Bounded backfill resumes without duplicate revisions
- **WHEN** a requested closed-bar range exceeds one bounded backfill run, or an already stored range is fetched again
- **THEN** the system requests pages oldest first, returns the next open time for unfinished work, and does not create a new revision for unchanged normalized candle values

### Requirement: Only reconciled closed candles enter analysis
The system SHALL keep an unfinished candle out of committed history and analysis, and SHALL reconcile a close hint with authoritative closed-bar data before committing it.

#### Scenario: Unfinished candle is preview only (MVP-2)
- **WHEN** the market stream reports an unfinished BTCUSDT/1h candle
- **THEN** the candle can appear as a preview but is not committed and produces no structure event

#### Scenario: Close hint awaits reconciliation
- **WHEN** the market stream reports that a BTCUSDT/1h candle has closed
- **THEN** the system commits the candle only after a closed authoritative fetch agrees with the candle identity and passes validation

### Requirement: Bad or missing data blocks affected analysis
The system SHALL expose data-quality failures and SHALL not silently analyze across an invalid or missing candle.

#### Scenario: Invalid bar is rejected
- **WHEN** a fetched candle has an invalid time alignment, OHLC relationship, or non-finite or negative value
- **THEN** the system rejects that candle, records a quality failure, and does not publish structure results based on it

#### Scenario: Missing hour is detected
- **WHEN** two adjacent committed BTCUSDT/1h candles have a missing hourly open time between them
- **THEN** the system marks the gap and withholds affected analysis until the missing closed candle is reconciled

#### Scenario: REST data includes the open hour
- **WHEN** a REST response contains an unfinished BTCUSDT/1h candle
- **THEN** the system does not commit that candle or advance the verified closed-bar watermark to it

#### Scenario: REST fetch is throttled
- **WHEN** Binance returns HTTP 429 or 418 during backfill
- **THEN** the system stops requesting pages, records rate-limited quality, and does not present the incomplete range as current
