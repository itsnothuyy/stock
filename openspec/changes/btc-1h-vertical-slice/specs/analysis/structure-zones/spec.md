# Spec Delta

## Purpose

Turn committed BTCUSDT/1h candles into deterministic, explainable structure zone events whose timestamps reflect when each conclusion became knowable.

## ADDED Requirements

### Requirement: Zone behavior matches the Atlas rule contract
The system SHALL apply the `structure-pressure-v1` zone semantics to an ordered series of committed closed candles, producing candidate, confirmed, touched, and invalidated events where the rule conditions hold.

#### Scenario: Approved fixtures yield expected events (MVP-3)
- **WHEN** the pure rule receives an approved golden fixture with valid warm-up history and rule inputs
- **THEN** it produces exactly the expected zone identities, actions, geometry, and effective times declared by that fixture

#### Scenario: A candidate expires without confirmation
- **WHEN** a recognized candidate does not satisfy the confirmation conditions within its eight-bar lifetime
- **THEN** the rule does not emit a confirmed zone for that candidate

#### Scenario: Strict pivot and zone geometry
- **WHEN** a closed candle exceeds all six neighboring highs or falls below all six neighboring lows and has valid ATR at the pivot
- **THEN** the rule forms a resistance band from the pivot body high to wick high or a support band from wick low to pivot body low, and rejects a band wider than `1.5 × ATR_at_pivot`

#### Scenario: Equal extremes form no pivot
- **WHEN** a proposed pivot has a neighboring high or low equal to its extreme within the three-bar shoulders
- **THEN** the rule emits no candidate for that proposed pivot

#### Scenario: Candidate confirms at inclusive thresholds
- **WHEN** a candidate closes at least `0.25 × ATR` beyond its outer body edge in the direction away from the pivot with base volume at least `1.2 ×` the prior-20-bar median
- **THEN** the rule emits one confirmation at that close, including on the exact threshold, unless the candidate was invalidated first

#### Scenario: Later overlap touches a confirmed zone
- **WHEN** a bar after confirmation overlaps a confirmed zone and its close does not invalidate that zone
- **THEN** the rule emits a touch for that bar and never emits a touch on the same bar that confirmed the zone

#### Scenario: Close beyond wick invalidates a zone
- **WHEN** a committed bar closes strictly beyond a candidate or confirmed zone's wick edge against its side by `0.10 × ATR`
- **THEN** the rule emits one invalidation and no later touch for that zone

### Requirement: Zone events are causal and reproducible
The system SHALL derive each event only from candles closed by its effective time and SHALL preserve the earlier pivot time separately from the recognition time.

#### Scenario: Pivot recognition waits for right-hand bars (MVP-3)
- **WHEN** a pivot has fewer than three closed candles on its right
- **THEN** the rule emits no event for that pivot; once the third right-hand candle closes, any resulting event carries that recognition close time rather than the pivot open time as its effective time

#### Scenario: Preview changes do not change events (MVP-2)
- **WHEN** an unfinished candle changes while the committed candle sequence and rule version remain the same
- **THEN** the rule output remains byte-for-byte equivalent for the committed sequence

#### Scenario: Same inputs give same result
- **WHEN** the rule runs twice with the same ordered candle revisions, configuration, and rule version
- **THEN** it produces the same event sequence and identifiers
