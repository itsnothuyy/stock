import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { advanceZoneRule, createZoneRuleState, type ZoneRuleState } from "../../analysis/zone-rule.ts";
import type { ZoneEvent } from "../../analysis/types.ts";
import { canonicalDecimal } from "../market-data/kline-validation.ts";
import { listCurrentCandles, type StoredCandleRevision } from "../storage/candle-store.ts";
import { getSeriesQuality } from "../storage/series-quality.ts";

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

  const head = database.prepare(`
    SELECT current_generation AS currentGeneration FROM projection_heads
    WHERE venue = ? AND symbol = ? AND interval = ? AND rule_version = ?
  `).get(VENUE, SYMBOL, INTERVAL, RULE_VERSION) as { currentGeneration: number } | undefined;
  if (head?.currentGeneration !== progress.generation) {
    throw new Error("Projection head and progress generation disagree");
  }

  const rows = database.prepare(`
    SELECT event_key AS eventKey, event_ordinal AS eventOrdinal,
      pivot_open_time_ms AS pivotOpenTimeMs, side, action,
      effective_close_time_ms AS effectiveCloseTimeMs, lower, upper,
      source_open_time_ms AS sourceOpenTimeMs, source_revision AS sourceRevision
    FROM zone_events
    WHERE venue = ? AND symbol = ? AND interval = ? AND rule_version = ? AND generation = ?
    ORDER BY event_ordinal ASC
  `).all(VENUE, SYMBOL, INTERVAL, RULE_VERSION, progress.generation) as unknown as EventRow[];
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
    if (progress.status === "rebuilding") return readZoneProjection(database);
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
      return markRebuilding(database, updatedAtMs);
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
    database.exec("COMMIT");
  } catch (error) {
    if (database.isTransaction) database.exec("ROLLBACK");
    throw error;
  }
  return readZoneProjection(database);
}
