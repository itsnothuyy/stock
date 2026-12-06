import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { advanceZoneRule, createZoneRuleState, type ZoneRuleState } from "../../analysis/zone-rule.ts";
import type { ZoneEvent } from "../../analysis/types.ts";
import { canonicalDecimal } from "../market-data/kline-validation.ts";
import { listCurrentCandles, type StoredCandleRevision } from "../storage/candle-store.ts";
import { getSeriesQuality, setSeriesQuality } from "../storage/series-quality.ts";
import { appendEvent } from "../storage/event-log.ts";

const HOUR_MS = 3_600_000;
const MIN_EPOCH_BARS = 400;
const CHECKPOINT_BARS = 256;
const VENUE = "BINANCE_SPOT";
const SYMBOL = "BTCUSDT";
const INTERVAL = "1h";
const RULE_VERSION = "structure-pressure-v1";

interface ProgressRow {
  generation: number;
  analysisStartOpenTimeMs: number;
  lastProcessedCloseTimeMs: number;
  processedBars: number;
  eventCount: number;
  inputFingerprint: string;
  stateJson: string;
  status: "ready" | "rebuilding";
}

interface EventRow {
  eventKey: string;
  eventOrdinal: number;
  pivotOpenTimeMs: number;
  side: "support" | "resistance";
  action: ZoneEvent["action"];
  effectiveCloseTimeMs: number;
  lower: string;
  upper: string;
  sourceOpenTimeMs: number;
  sourceRevision: number;
}

interface CheckpointRow {
  lastProcessedCloseTimeMs: number;
  analysisStartOpenTimeMs: number;
  inputFingerprint: string;
  stateJson: string;
}

export interface StoredZoneEvent extends ZoneEvent {
  eventKey: string;
  eventOrdinal: number;
  generation: number;
  sourceOpenTimeMs: number;
  sourceRevision: number;
}

export interface ZoneProjection {
  status: "warming" | "ready" | "rebuilding";
  generation: number | null;
  analysisStartOpenTimeMs: number | null;
  lastProcessedCloseTimeMs: number | null;
  processedBars: number;
  events: StoredZoneEvent[];
}

function readProgress(database: DatabaseSync): ProgressRow | undefined {
  return database.prepare(`
    SELECT generation, analysis_start_open_time_ms AS analysisStartOpenTimeMs,
      last_processed_close_time_ms AS lastProcessedCloseTimeMs,
      processed_bars AS processedBars, event_count AS eventCount,
      input_fingerprint AS inputFingerprint, state_json AS stateJson, status
    FROM projection_progress
    WHERE venue = ? AND symbol = ? AND interval = ? AND rule_version = ?
  `).get(VENUE, SYMBOL, INTERVAL, RULE_VERSION) as unknown as ProgressRow | undefined;
}

function readHead(database: DatabaseSync): number | undefined {
  const row = database.prepare(`
    SELECT current_generation AS currentGeneration FROM projection_heads
    WHERE venue = ? AND symbol = ? AND interval = ? AND rule_version = ?
  `).get(VENUE, SYMBOL, INTERVAL, RULE_VERSION) as { currentGeneration: number } | undefined;
  return row?.currentGeneration;
}

function readEventRows(database: DatabaseSync, generation: number): EventRow[] {
  return database.prepare(`
    SELECT event_key AS eventKey, event_ordinal AS eventOrdinal,
      pivot_open_time_ms AS pivotOpenTimeMs, side, action,
      effective_close_time_ms AS effectiveCloseTimeMs, lower, upper,
      source_open_time_ms AS sourceOpenTimeMs, source_revision AS sourceRevision
    FROM zone_events
    WHERE venue = ? AND symbol = ? AND interval = ? AND rule_version = ? AND generation = ?
    ORDER BY event_ordinal ASC
  `).all(VENUE, SYMBOL, INTERVAL, RULE_VERSION, generation) as unknown as EventRow[];
}

/** Only a ready generation is exposed as a current projection. */
export function readZoneProjection(database: DatabaseSync): ZoneProjection {
  const progress = readProgress(database);
  if (!progress) {
    return { status: "warming", generation: null, analysisStartOpenTimeMs: null,
      lastProcessedCloseTimeMs: null, processedBars: 0, events: [] };
  }
  const base = {
    generation: progress.generation,
    analysisStartOpenTimeMs: progress.analysisStartOpenTimeMs,
    lastProcessedCloseTimeMs: progress.lastProcessedCloseTimeMs,
    processedBars: progress.processedBars,
  };
  if (progress.status === "rebuilding"
      || getSeriesQuality(database)?.lastVerifiedCloseTimeMs !== progress.lastProcessedCloseTimeMs) {
    return { ...base, status: "rebuilding", events: [] };
  }

  if (readHead(database) !== progress.generation) {
    throw new Error("Projection head and progress generation disagree");
  }

  const rows = readEventRows(database, progress.generation);
  if (rows.length !== progress.eventCount || rows.some((row, index) => row.eventOrdinal !== index + 1)) {
    throw new Error("Projection event count or order disagrees with progress");
  }
  return {
    ...base, status: "ready",
    events: rows.map((row) => ({
      eventKey: row.eventKey, eventOrdinal: row.eventOrdinal, generation: progress.generation,
      identity: { venue: VENUE, symbol: SYMBOL, interval: INTERVAL,
        pivotOpenTimeMs: row.pivotOpenTimeMs, side: row.side, ruleVersion: RULE_VERSION },
      action: row.action, effectiveCloseTimeMs: row.effectiveCloseTimeMs,
      lower: row.lower, upper: row.upper,
      sourceOpenTimeMs: row.sourceOpenTimeMs, sourceRevision: row.sourceRevision,
    })),
  };
}

function initialFingerprint(epoch: number): string {
  return createHash("sha256").update(JSON.stringify(["atlas-zone-input-v1", VENUE, SYMBOL, INTERVAL, RULE_VERSION, epoch])).digest("hex");
}

function nextFingerprint(previous: string, candle: StoredCandleRevision): string {
  return createHash("sha256").update(JSON.stringify([
    previous, candle.openTimeMs, candle.closeTimeMs, candle.revision,
    candle.open, candle.high, candle.low, candle.close, candle.baseVolume,
  ])).digest("hex");
}

function inputFingerprint(epoch: number, candles: StoredCandleRevision[]): string {
  return candles.reduce(nextFingerprint, initialFingerprint(epoch));
}

function contiguous(candles: StoredCandleRevision[], fromOpenTimeMs: number, throughOpenTimeMs: number): boolean {
  if (candles.length === 0 || candles[0]?.openTimeMs !== fromOpenTimeMs
      || candles.at(-1)?.openTimeMs !== throughOpenTimeMs) return false;
  return candles.every((candle, index) => candle.openTimeMs === fromOpenTimeMs + index * HOUR_MS);
}

function restoredState(progress: ProgressRow): ZoneRuleState | null {
  try {
    const state: ZoneRuleState = JSON.parse(progress.stateJson) as ZoneRuleState;
    if (state.ruleVersion !== RULE_VERSION || state.series?.venue !== VENUE
        || state.series.symbol !== SYMBOL || state.series.interval !== INTERVAL
        || state.processedBars !== progress.processedBars
        || state.lastOpenTimeMs !== progress.lastProcessedCloseTimeMs - HOUR_MS + 1
        || !Array.isArray(state.history) || state.history.length > 20
        || !Array.isArray(state.liveZones)) return null;
    return state;
  } catch {
    return null;
  }
}

function stateMatchesStoredTail(state: ZoneRuleState, processed: StoredCandleRevision[]): boolean {
  const tail = processed.slice(-20);
  try {
    return state.history.length === tail.length && state.history.every((bar, index) => {
      const source = tail[index];
      return source !== undefined && bar?.openTimeMs === source.openTimeMs
        && bar.closeTimeMs === source.closeTimeMs && bar.revision === source.revision
        && bar.open === canonicalDecimal(source.open, false)
        && bar.high === canonicalDecimal(source.high, false)
        && bar.low === canonicalDecimal(source.low, false)
        && bar.close === canonicalDecimal(source.close, false)
        && bar.baseVolume === canonicalDecimal(source.baseVolume, true);
    });
  } catch {
    return false;
  }
}

function markRebuilding(database: DatabaseSync, updatedAtMs: number): ZoneProjection {
  database.prepare(`
    UPDATE projection_progress SET status = 'rebuilding', updated_at_ms = ?
    WHERE venue = ? AND symbol = ? AND interval = ? AND rule_version = ?
  `).run(updatedAtMs, VENUE, SYMBOL, INTERVAL, RULE_VERSION);
  return readZoneProjection(database);
}

interface PendingEvent { event: ZoneEvent; source: StoredCandleRevision; ordinal: number; }
interface PendingCheckpoint { closeTimeMs: number; fingerprint: string; stateJson: string; }

function eventKey(event: ZoneEvent, generation: number): string {
  const id = event.identity;
  return createHash("sha256").update(JSON.stringify([
    id.venue, id.symbol, id.interval, id.pivotOpenTimeMs, id.side, id.ruleVersion,
    event.action, event.effectiveCloseTimeMs, generation,
  ])).digest("hex");
}

function readCheckpoints(database: DatabaseSync, generation: number): CheckpointRow[] {
  return database.prepare(`
    SELECT last_processed_close_time_ms AS lastProcessedCloseTimeMs,
      analysis_start_open_time_ms AS analysisStartOpenTimeMs,
      input_fingerprint AS inputFingerprint, state_json AS stateJson
    FROM analysis_checkpoints
    WHERE venue = ? AND symbol = ? AND interval = ? AND rule_version = ? AND generation = ?
    ORDER BY last_processed_close_time_ms ASC
  `).all(VENUE, SYMBOL, INTERVAL, RULE_VERSION, generation) as unknown as CheckpointRow[];
}

function firstMissingOpen(candles: StoredCandleRevision[], epoch: number, through: number): number | null {
  let expected = epoch;
  for (const candle of candles) {
    if (candle.openTimeMs !== expected) return expected;
    expected += HOUR_MS;
  }
  return expected <= through ? expected : null;
}

function withholdForGap(database: DatabaseSync, missingOpenTimeMs: number, throughOpenTimeMs: number, updatedAtMs: number): ZoneProjection {
  const quality = getSeriesQuality(database);
  const nextKnown = database.prepare(`
    SELECT MIN(open_time_ms) AS nextOpen FROM candles
    WHERE venue = ? AND symbol = ? AND interval = ? AND open_time_ms > ? AND open_time_ms <= ?
  `).get(VENUE, SYMBOL, INTERVAL, missingOpenTimeMs, throughOpenTimeMs) as { nextOpen: number | null };
  setSeriesQuality(database, {
    status: "gap",
    lastVerifiedCloseTimeMs: missingOpenTimeMs === 0 ? null : missingOpenTimeMs - 1,
    missingFromOpenTimeMs: missingOpenTimeMs,
    missingToOpenTimeMs: (nextKnown.nextOpen ?? throughOpenTimeMs + HOUR_MS) - HOUR_MS,
    reason: "Replay requires a missing current candle",
    updatedAtMs,
  });
  if (quality?.status !== "gap") markRebuilding(database, updatedAtMs);
  return readZoneProjection(database);
}

function validCheckpointPrefix(checkpoints: CheckpointRow[], candles: StoredCandleRevision[], epoch: number): CheckpointRow[] {
  const valid: CheckpointRow[] = [];
  let fingerprint = initialFingerprint(epoch);
  let nextIndex = 0;
  for (const checkpoint of checkpoints) {
    const bars = (checkpoint.lastProcessedCloseTimeMs - epoch + 1) / HOUR_MS;
    if (!Number.isSafeInteger(bars) || bars !== (valid.length + 1) * CHECKPOINT_BARS
        || checkpoint.analysisStartOpenTimeMs !== epoch || bars > candles.length
        || bars <= nextIndex) break;
    while (nextIndex < bars) fingerprint = nextFingerprint(fingerprint, candles[nextIndex++]!);
    const state = restoredState({
      generation: 0, analysisStartOpenTimeMs: epoch,
      lastProcessedCloseTimeMs: checkpoint.lastProcessedCloseTimeMs,
      processedBars: bars, eventCount: 0,
      inputFingerprint: checkpoint.inputFingerprint, stateJson: checkpoint.stateJson,
      status: "ready",
    });
    if (checkpoint.inputFingerprint !== fingerprint || !state
        || !stateMatchesStoredTail(state, candles.slice(Math.max(0, bars - 20), bars))) break;
    valid.push(checkpoint);
  }
  return valid;
}

function eventFromRow(row: EventRow): ZoneEvent {
  return {
    identity: { venue: VENUE, symbol: SYMBOL, interval: INTERVAL,
      pivotOpenTimeMs: row.pivotOpenTimeMs, side: row.side, ruleVersion: RULE_VERSION },
    action: row.action, effectiveCloseTimeMs: row.effectiveCloseTimeMs,
    lower: row.lower, upper: row.upper,
  };
}

/**
 * Build from a validated prefix, then switch the published generation in one transaction.
 * The old generation and candle revisions remain immutable audit evidence.
 */
function replayZoneProjection(database: DatabaseSync, progress: ProgressRow, throughOpenTimeMs: number, updatedAtMs: number): ZoneProjection {
  const epoch = progress.analysisStartOpenTimeMs;
  const lastOldOpenTimeMs = progress.lastProcessedCloseTimeMs - HOUR_MS + 1;
  if (throughOpenTimeMs < lastOldOpenTimeMs) return readZoneProjection(database);
  if (readHead(database) !== progress.generation) throw new Error("Projection head and progress generation disagree");
  const candles = listCurrentCandles(database, epoch, throughOpenTimeMs);
  const missing = firstMissingOpen(candles, epoch, throughOpenTimeMs);
  if (missing !== null) return withholdForGap(database, missing, throughOpenTimeMs, updatedAtMs);

  const oldEvents = readEventRows(database, progress.generation);
  if (oldEvents.length !== progress.eventCount
      || oldEvents.some((row, index) => row.eventOrdinal !== index + 1)) {
    throw new Error("Old projection event count or order disagrees with progress");
  }
  const validCheckpoints = validCheckpointPrefix(
    readCheckpoints(database, progress.generation), candles, epoch,
  ).filter((checkpoint) => checkpoint.lastProcessedCloseTimeMs < progress.lastProcessedCloseTimeMs);
  const checkpoint = validCheckpoints.at(-1);
  const prefixBars = checkpoint ? (checkpoint.lastProcessedCloseTimeMs - epoch + 1) / HOUR_MS : 0;
  let state = checkpoint
    ? JSON.parse(checkpoint.stateJson) as ZoneRuleState : createZoneRuleState();
  let fingerprint = checkpoint?.inputFingerprint ?? initialFingerprint(epoch);
  const prefixEvents = checkpoint
    ? oldEvents.filter((row) => row.effectiveCloseTimeMs <= checkpoint.lastProcessedCloseTimeMs) : [];
  if (prefixEvents.some((row) => row.sourceOpenTimeMs > checkpoint!.lastProcessedCloseTimeMs - HOUR_MS + 1)) {
    throw new Error("Old projection event source is beyond the selected checkpoint");
  }
  let eventCount = prefixEvents.length;
  const replayedEvents: PendingEvent[] = [];
  const replayedCheckpoints: PendingCheckpoint[] = [];
  for (const candle of candles.slice(prefixBars)) {
    const step = advanceZoneRule(state, candle);
    state = step.state;
    fingerprint = nextFingerprint(fingerprint, candle);
    for (const event of step.events) {
      if (event.effectiveCloseTimeMs !== candle.closeTimeMs) {
        throw new Error("Zone event effective close disagrees with its source candle");
      }
      replayedEvents.push({ event, source: candle, ordinal: ++eventCount });
    }
    if (state.processedBars % CHECKPOINT_BARS === 0) {
      replayedCheckpoints.push({ closeTimeMs: candle.closeTimeMs, fingerprint, stateJson: JSON.stringify(state) });
    }
  }
  const targetFingerprint = inputFingerprint(epoch, candles);
  if (targetFingerprint !== fingerprint) throw new Error("Replay fingerprint disagrees with evaluated input");
  const finalStateJson = JSON.stringify(state);
  const lastProcessedCloseTimeMs = candles.at(-1)!.closeTimeMs;

  database.exec("BEGIN IMMEDIATE");
  try {
    const lockedProgress = readProgress(database);
    const lockedWatermark = getSeriesQuality(database)?.lastVerifiedCloseTimeMs;
    const lockedCandles = listCurrentCandles(database, epoch, throughOpenTimeMs);
    if (lockedProgress?.generation !== progress.generation || lockedProgress.status !== "rebuilding"
        || readHead(database) !== progress.generation
        || lockedWatermark !== lastProcessedCloseTimeMs
        || !contiguous(lockedCandles, epoch, throughOpenTimeMs)
        || inputFingerprint(epoch, lockedCandles) !== targetFingerprint) {
      throw new Error("Replay source changed before publication; retry with current revisions");
    }
    const previous = database.prepare(`
      SELECT MAX(generation) AS lastGeneration FROM projection_generations
      WHERE venue = ? AND symbol = ? AND interval = ? AND rule_version = ?
    `).get(VENUE, SYMBOL, INTERVAL, RULE_VERSION) as { lastGeneration: number | null };
    const generation = (previous.lastGeneration ?? 0) + 1;
    if (!Number.isSafeInteger(generation)) throw new RangeError("Projection generation exceeds JavaScript safe integer range");
    database.prepare(`
      INSERT INTO projection_generations (
        venue, symbol, interval, rule_version, generation, analysis_start_open_time_ms,
        input_fingerprint, created_at_ms, published_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(VENUE, SYMBOL, INTERVAL, RULE_VERSION, generation, epoch,
      targetFingerprint, updatedAtMs, updatedAtMs);
    const insertEvent = database.prepare(`
      INSERT INTO zone_events (
        venue, symbol, interval, rule_version, generation, event_ordinal, event_key,
        pivot_open_time_ms, side, action, effective_close_time_ms, lower, upper,
        source_open_time_ms, source_revision
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const row of prefixEvents) {
      const event = eventFromRow(row);
      insertEvent.run(VENUE, SYMBOL, INTERVAL, RULE_VERSION, generation,
        row.eventOrdinal, eventKey(event, generation), row.pivotOpenTimeMs, row.side,
        row.action, row.effectiveCloseTimeMs, row.lower, row.upper,
        row.sourceOpenTimeMs, row.sourceRevision);
    }
    for (const { event, source, ordinal } of replayedEvents) {
      insertEvent.run(VENUE, SYMBOL, INTERVAL, RULE_VERSION, generation, ordinal,
        eventKey(event, generation), event.identity.pivotOpenTimeMs, event.identity.side,
        event.action, event.effectiveCloseTimeMs, event.lower, event.upper,
        source.openTimeMs, source.revision);
    }
    const insertCheckpoint = database.prepare(`
      INSERT INTO analysis_checkpoints (
        venue, symbol, interval, rule_version, generation, last_processed_close_time_ms,
        analysis_start_open_time_ms, input_fingerprint, state_json, created_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const row of validCheckpoints) {
      insertCheckpoint.run(VENUE, SYMBOL, INTERVAL, RULE_VERSION, generation,
        row.lastProcessedCloseTimeMs, epoch, row.inputFingerprint, row.stateJson, updatedAtMs);
    }
    for (const row of replayedCheckpoints) {
      insertCheckpoint.run(VENUE, SYMBOL, INTERVAL, RULE_VERSION, generation,
        row.closeTimeMs, epoch, row.fingerprint, row.stateJson, updatedAtMs);
    }
    const progressUpdate = database.prepare(`
      UPDATE projection_progress SET generation = ?, last_processed_close_time_ms = ?,
        processed_bars = ?, event_count = ?, input_fingerprint = ?, state_json = ?,
        status = 'ready', updated_at_ms = ?
      WHERE venue = ? AND symbol = ? AND interval = ? AND rule_version = ?
        AND generation = ? AND status = 'rebuilding'
    `).run(generation, lastProcessedCloseTimeMs, state.processedBars, eventCount,
      targetFingerprint, finalStateJson, updatedAtMs, VENUE, SYMBOL, INTERVAL, RULE_VERSION,
      progress.generation);
    if (progressUpdate.changes !== 1) throw new Error("Replay progress changed before publication");
    const superseded = database.prepare(`
      UPDATE projection_generations SET superseded_at_ms = ?
      WHERE venue = ? AND symbol = ? AND interval = ? AND rule_version = ? AND generation = ?
        AND superseded_at_ms IS NULL
    `).run(updatedAtMs, VENUE, SYMBOL, INTERVAL, RULE_VERSION, progress.generation);
    if (superseded.changes !== 1) throw new Error("Prior projection generation was already superseded");
    const headUpdate = database.prepare(`
      UPDATE projection_heads SET current_generation = ?
      WHERE venue = ? AND symbol = ? AND interval = ? AND rule_version = ? AND current_generation = ?
    `).run(generation, VENUE, SYMBOL, INTERVAL, RULE_VERSION, progress.generation);
    if (headUpdate.changes !== 1) throw new Error("Projection head changed before publication");
    database.prepare(`
      INSERT INTO event_log (event_type, payload_json, created_at_ms)
      VALUES ('projection.rebuilt', ?, ?)
    `).run(JSON.stringify({
      venue: VENUE, symbol: SYMBOL, interval: INTERVAL, ruleVersion: RULE_VERSION,
      previousGeneration: progress.generation, generation,
      lastProcessedCloseTimeMs,
      replayedFromCloseTimeMs: checkpoint?.lastProcessedCloseTimeMs ?? null,
    }), updatedAtMs);
    database.exec("COMMIT");
  } catch (error) {
    if (database.isTransaction) database.exec("ROLLBACK");
    throw error;
  }
  return readZoneProjection(database);
}

/** Advance only verified current revisions; commit a whole evaluation batch or none of it. */
export function refreshZoneProjection(database: DatabaseSync, updatedAtMs: number): ZoneProjection {
  if (!Number.isSafeInteger(updatedAtMs) || updatedAtMs < 0) {
    throw new RangeError("Projection update time must be nonnegative UTC milliseconds");
  }
  const quality = getSeriesQuality(database);
  const watermark = quality?.lastVerifiedCloseTimeMs;
  const progress = readProgress(database);
  if (watermark === null || watermark === undefined) {
    return progress ? markRebuilding(database, updatedAtMs) : readZoneProjection(database);
  }
  const throughOpenTimeMs = watermark - HOUR_MS + 1;
  if (!Number.isSafeInteger(throughOpenTimeMs) || throughOpenTimeMs < 0 || throughOpenTimeMs % HOUR_MS !== 0) {
    throw new Error("Series quality has an invalid verified close watermark");
  }

  let epoch: number;
  let generation: number;
  let state: ZoneRuleState;
  let fingerprint: string;
  let eventCount: number;
  let candles: StoredCandleRevision[];
  if (progress) {
    if (progress.status === "rebuilding") {
      return replayZoneProjection(database, progress, throughOpenTimeMs, updatedAtMs);
    }
    epoch = progress.analysisStartOpenTimeMs;
    generation = progress.generation;
    const lastOpenTimeMs = progress.lastProcessedCloseTimeMs - HOUR_MS + 1;
    const processed = listCurrentCandles(database, epoch, lastOpenTimeMs);
    state = restoredState(progress) ?? createZoneRuleState();
    if (throughOpenTimeMs < lastOpenTimeMs
        || !contiguous(processed, epoch, lastOpenTimeMs)
        || processed.length !== progress.processedBars
        || inputFingerprint(epoch, processed) !== progress.inputFingerprint
        || state.processedBars !== progress.processedBars
        || !stateMatchesStoredTail(state, processed)) {
      markRebuilding(database, updatedAtMs);
      return replayZoneProjection(database, { ...progress, status: "rebuilding" }, throughOpenTimeMs, updatedAtMs);
    }
    fingerprint = progress.inputFingerprint;
    eventCount = progress.eventCount;
    if (throughOpenTimeMs === lastOpenTimeMs) return readZoneProjection(database);
    candles = listCurrentCandles(database, lastOpenTimeMs + HOUR_MS, throughOpenTimeMs);
    if (!contiguous(candles, lastOpenTimeMs + HOUR_MS, throughOpenTimeMs)) return readZoneProjection(database);
  } else {
    const priorHead = database.prepare(`
      SELECT current_generation FROM projection_heads
      WHERE venue = ? AND symbol = ? AND interval = ? AND rule_version = ?
    `).get(VENUE, SYMBOL, INTERVAL, RULE_VERSION);
    if (priorHead) throw new Error("Projection head exists without resumable progress");
    candles = listCurrentCandles(database, 0, throughOpenTimeMs);
    if (candles.length < MIN_EPOCH_BARS || !contiguous(candles, candles[0]!.openTimeMs, throughOpenTimeMs)) {
      return readZoneProjection(database);
    }
    epoch = candles[0]!.openTimeMs;
    const prior = database.prepare(`
      SELECT MAX(generation) AS lastGeneration FROM projection_generations
      WHERE venue = ? AND symbol = ? AND interval = ? AND rule_version = ?
    `).get(VENUE, SYMBOL, INTERVAL, RULE_VERSION) as { lastGeneration: number | null };
    generation = (prior.lastGeneration ?? 0) + 1;
    if (!Number.isSafeInteger(generation)) throw new RangeError("Projection generation exceeds JavaScript safe integer range");
    state = createZoneRuleState();
    fingerprint = initialFingerprint(epoch);
    eventCount = 0;
  }

  const events: PendingEvent[] = [];
  const checkpoints: PendingCheckpoint[] = [];
  for (const candle of candles) {
    const step = advanceZoneRule(state, candle);
    state = step.state;
    fingerprint = nextFingerprint(fingerprint, candle);
    for (const event of step.events) {
      if (event.effectiveCloseTimeMs !== candle.closeTimeMs) {
        throw new Error("Zone event effective close disagrees with its source candle");
      }
      events.push({ event, source: candle, ordinal: ++eventCount });
    }
    if (state.processedBars % CHECKPOINT_BARS === 0) {
      checkpoints.push({ closeTimeMs: candle.closeTimeMs, fingerprint, stateJson: JSON.stringify(state) });
    }
  }

  const finalStateJson = JSON.stringify(state);
  const lastProcessedCloseTimeMs = candles.at(-1)!.closeTimeMs;
  database.exec("BEGIN IMMEDIATE");
  try {
    if (!progress) {
      database.prepare(`
        INSERT INTO projection_generations (
          venue, symbol, interval, rule_version, generation, analysis_start_open_time_ms,
          input_fingerprint, created_at_ms, published_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(VENUE, SYMBOL, INTERVAL, RULE_VERSION, generation, epoch, fingerprint, updatedAtMs, updatedAtMs);
    }
    const insertEvent = database.prepare(`
      INSERT INTO zone_events (
        venue, symbol, interval, rule_version, generation, event_ordinal, event_key,
        pivot_open_time_ms, side, action, effective_close_time_ms, lower, upper,
        source_open_time_ms, source_revision
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const { event, source, ordinal } of events) {
      insertEvent.run(VENUE, SYMBOL, INTERVAL, RULE_VERSION, generation, ordinal,
        eventKey(event, generation), event.identity.pivotOpenTimeMs, event.identity.side,
        event.action, event.effectiveCloseTimeMs, event.lower, event.upper,
        source.openTimeMs, source.revision);
    }
    const insertCheckpoint = database.prepare(`
      INSERT INTO analysis_checkpoints (
        venue, symbol, interval, rule_version, generation, last_processed_close_time_ms,
        analysis_start_open_time_ms, input_fingerprint, state_json, created_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const checkpoint of checkpoints) {
      insertCheckpoint.run(VENUE, SYMBOL, INTERVAL, RULE_VERSION, generation,
        checkpoint.closeTimeMs, epoch, checkpoint.fingerprint, checkpoint.stateJson, updatedAtMs);
    }
    if (progress) {
      database.prepare(`
        UPDATE projection_generations SET input_fingerprint = ?
        WHERE venue = ? AND symbol = ? AND interval = ? AND rule_version = ? AND generation = ?
      `).run(fingerprint, VENUE, SYMBOL, INTERVAL, RULE_VERSION, generation);
      database.prepare(`
        UPDATE projection_progress SET last_processed_close_time_ms = ?, processed_bars = ?,
          event_count = ?, input_fingerprint = ?, state_json = ?, updated_at_ms = ?
        WHERE venue = ? AND symbol = ? AND interval = ? AND rule_version = ?
      `).run(lastProcessedCloseTimeMs, state.processedBars, eventCount, fingerprint,
        finalStateJson, updatedAtMs, VENUE, SYMBOL, INTERVAL, RULE_VERSION);
    } else {
      database.prepare(`
        INSERT INTO projection_progress (
          venue, symbol, interval, rule_version, generation, analysis_start_open_time_ms,
          last_processed_close_time_ms, processed_bars, event_count, input_fingerprint,
          state_json, status, updated_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ready', ?)
      `).run(VENUE, SYMBOL, INTERVAL, RULE_VERSION, generation, epoch,
        lastProcessedCloseTimeMs, state.processedBars, eventCount, fingerprint, finalStateJson, updatedAtMs);
      database.prepare(`
        INSERT INTO projection_heads (venue, symbol, interval, rule_version, current_generation)
        VALUES (?, ?, ?, ?, ?)
      `).run(VENUE, SYMBOL, INTERVAL, RULE_VERSION, generation);
    }
    appendEvent(database, "projection.updated", {
      venue: VENUE, symbol: SYMBOL, interval: INTERVAL, ruleVersion: RULE_VERSION,
      generation, lastProcessedCloseTimeMs, eventCount,
    }, updatedAtMs);
    database.exec("COMMIT");
  } catch (error) {
    if (database.isTransaction) database.exec("ROLLBACK");
    throw error;
  }
  return readZoneProjection(database);
}
