import type { DatabaseSync } from "node:sqlite";
import type { CandleIdentity, ClosedCandle } from "../../analysis/types.ts";
import { appendEvent } from "./event-log.ts";

/** The ingest adapter must validate and REST-reconcile this input before calling the store. */
export interface VerifiedCandleInput extends Omit<ClosedCandle, "revision"> {
  source: "rest";
  observedAtMs: number;
  sourceHash: string;
}

export interface StoredCandleRevision extends ClosedCandle {
  source: "rest";
  observedAtMs: number;
  sourceHash: string;
}

interface RevisionRow {
  venue: StoredCandleRevision["venue"];
  symbol: StoredCandleRevision["symbol"];
  interval: StoredCandleRevision["interval"];
  openTimeMs: number;
  closeTimeMs: number;
  open: string;
  high: string;
  low: string;
  close: string;
  baseVolume: string;
  closed: number;
  revision: number;
  source: StoredCandleRevision["source"];
  observedAtMs: number;
  sourceHash: string;
}

const revisionColumns = `
  r.venue, r.symbol, r.interval,
  r.open_time_ms AS openTimeMs, r.close_time_ms AS closeTimeMs,
  r.open, r.high, r.low, r.close, r.base_volume AS baseVolume,
  r.closed, r.revision, r.source,
  r.observed_at_ms AS observedAtMs, r.source_hash AS sourceHash
`;

function readRevision(row: RevisionRow): StoredCandleRevision {
  if (row.closed !== 1) throw new Error("Stored candle is not closed");
  const { closed: _closed, ...values } = row;
  return { ...values, closed: true };
}

function assertStorageInput(input: VerifiedCandleInput): void {
  if (input.closed !== true) throw new TypeError("Only verified closed candles can be stored");
  if (input.source !== "rest") throw new TypeError("Only REST-reconciled candles can be stored");
  for (const time of [input.openTimeMs, input.closeTimeMs, input.observedAtMs]) {
    if (!Number.isSafeInteger(time) || time < 0) throw new TypeError("Candle times must be nonnegative UTC milliseconds");
  }
  if (input.closeTimeMs < input.openTimeMs) throw new TypeError("Candle close precedes open");
  for (const value of [input.venue, input.symbol, input.interval, input.open, input.high, input.low, input.close, input.baseVolume, input.source, input.sourceHash]) {
    if (typeof value !== "string" || value.length === 0) throw new TypeError("Candle identity, values, and provenance must be nonempty strings");
  }
}

/** Append an explicitly requested revision; ingest decides whether an observation differs. */
export function appendCandleRevision(database: DatabaseSync, input: VerifiedCandleInput): StoredCandleRevision {
  assertStorageInput(input);
  database.exec("BEGIN IMMEDIATE");
  try {
    const current = database.prepare(`
      SELECT current_revision AS currentRevision FROM candles
      WHERE venue = ? AND symbol = ? AND interval = ? AND open_time_ms = ?
    `).get(input.venue, input.symbol, input.interval, input.openTimeMs) as { currentRevision: number } | undefined;
    const revision = (current?.currentRevision ?? 0) + 1;
    if (!Number.isSafeInteger(revision)) throw new RangeError("Candle revision exceeds JavaScript safe integer range");

    database.prepare(`
      INSERT INTO candle_revisions (
        venue, symbol, interval, open_time_ms, revision, close_time_ms,
        open, high, low, close, base_volume, closed, source, observed_at_ms, source_hash
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
    `).run(
      input.venue, input.symbol, input.interval, input.openTimeMs, revision, input.closeTimeMs,
      input.open, input.high, input.low, input.close, input.baseVolume,
      input.source, input.observedAtMs, input.sourceHash,
    );

    database.prepare(`
      INSERT INTO candles (venue, symbol, interval, open_time_ms, current_revision)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (venue, symbol, interval, open_time_ms)
      DO UPDATE SET current_revision = excluded.current_revision
    `).run(input.venue, input.symbol, input.interval, input.openTimeMs, revision);
    if (current) {
      database.prepare(`
        UPDATE projection_progress SET status = 'rebuilding', updated_at_ms = ?
        WHERE venue = ? AND symbol = ? AND interval = ?
          AND analysis_start_open_time_ms <= ? AND last_processed_close_time_ms >= ?
      `).run(input.observedAtMs, input.venue, input.symbol, input.interval,
        input.openTimeMs, input.closeTimeMs);
    }
    appendEvent(database, "bar.committed", {
      venue: input.venue, symbol: input.symbol, interval: input.interval,
      openTimeMs: input.openTimeMs, closeTimeMs: input.closeTimeMs,
      previousRevision: current?.currentRevision ?? null, revision,
    }, input.observedAtMs);
    database.exec("COMMIT");
    return { ...input, revision };
  } catch (error) {
    if (database.isTransaction) database.exec("ROLLBACK");
    throw error;
  }
}

export function getCurrentCandle(database: DatabaseSync, identity: CandleIdentity): StoredCandleRevision | undefined {
  const row = database.prepare(`
    SELECT ${revisionColumns}
    FROM candles AS c
    JOIN candle_revisions AS r ON
      r.venue = c.venue AND r.symbol = c.symbol AND r.interval = c.interval
      AND r.open_time_ms = c.open_time_ms AND r.revision = c.current_revision
    WHERE c.venue = ? AND c.symbol = ? AND c.interval = ? AND c.open_time_ms = ?
  `).get(identity.venue, identity.symbol, identity.interval, identity.openTimeMs) as unknown as RevisionRow | undefined;
  return row && readRevision(row);
}

/** Ordered current revisions for projection; archived revisions are read separately for replay. */
export function listCurrentCandles(database: DatabaseSync, fromOpenTimeMs: number, throughOpenTimeMs: number): StoredCandleRevision[] {
  if (!Number.isSafeInteger(fromOpenTimeMs) || !Number.isSafeInteger(throughOpenTimeMs)
      || fromOpenTimeMs < 0 || throughOpenTimeMs < fromOpenTimeMs) {
    throw new RangeError("Candle range must use ordered nonnegative UTC milliseconds");
  }
  const rows = database.prepare(`
    SELECT ${revisionColumns}
    FROM candles AS c
    JOIN candle_revisions AS r ON
      r.venue = c.venue AND r.symbol = c.symbol AND r.interval = c.interval
      AND r.open_time_ms = c.open_time_ms AND r.revision = c.current_revision
    WHERE c.venue = 'BINANCE_SPOT' AND c.symbol = 'BTCUSDT' AND c.interval = '1h'
      AND c.open_time_ms BETWEEN ? AND ?
    ORDER BY c.open_time_ms ASC
  `).all(fromOpenTimeMs, throughOpenTimeMs) as unknown as RevisionRow[];
  return rows.map(readRevision);
}

/** Select the newest bounded page, then return it in chart-friendly chronological order. */
export function pageCurrentCandles(database: DatabaseSync, fromOpenTimeMs: number, throughOpenTimeMs: number, limit: number): {
  candles: StoredCandleRevision[]; nextBeforeOpenTimeMs: number | null;
} {
  const rows = database.prepare(`
    SELECT ${revisionColumns}
    FROM candles AS c
    JOIN candle_revisions AS r ON
      r.venue = c.venue AND r.symbol = c.symbol AND r.interval = c.interval
      AND r.open_time_ms = c.open_time_ms AND r.revision = c.current_revision
    WHERE c.venue = 'BINANCE_SPOT' AND c.symbol = 'BTCUSDT' AND c.interval = '1h'
      AND c.open_time_ms BETWEEN ? AND ?
    ORDER BY c.open_time_ms DESC LIMIT ?
  `).all(fromOpenTimeMs, throughOpenTimeMs, limit + 1) as unknown as RevisionRow[];
  const hasOlder = rows.length > limit;
  const selected = rows.slice(0, limit).reverse().map(readRevision);
  const firstOpenTimeMs = selected[0]?.openTimeMs;
  return {
    candles: selected,
    nextBeforeOpenTimeMs: hasOlder && firstOpenTimeMs !== undefined && firstOpenTimeMs >= 3_600_000
      ? firstOpenTimeMs - 3_600_000 : null,
  };
}

export function listCandleRevisions(database: DatabaseSync, identity: CandleIdentity): StoredCandleRevision[] {
  const rows = database.prepare(`
    SELECT ${revisionColumns}
    FROM candle_revisions AS r
    WHERE r.venue = ? AND r.symbol = ? AND r.interval = ? AND r.open_time_ms = ?
    ORDER BY r.revision ASC
  `).all(identity.venue, identity.symbol, identity.interval, identity.openTimeMs) as unknown as RevisionRow[];
  return rows.map(readRevision);
}
