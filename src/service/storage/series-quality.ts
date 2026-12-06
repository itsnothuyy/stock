import type { DatabaseSync } from "node:sqlite";
import { appendEvent } from "./event-log.ts";

export type SeriesStatus = "current" | "stale" | "gap" | "rate_limited" | "rebuilding";

export interface SeriesQuality {
  status: SeriesStatus;
  lastVerifiedCloseTimeMs: number | null;
  missingFromOpenTimeMs: number | null;
  missingToOpenTimeMs: number | null;
  reason: string | null;
  updatedAtMs: number;
}

export function getSeriesQuality(database: DatabaseSync): SeriesQuality | undefined {
  return database.prepare(`
    SELECT status, last_verified_close_time_ms AS lastVerifiedCloseTimeMs,
      missing_from_open_time_ms AS missingFromOpenTimeMs,
      missing_to_open_time_ms AS missingToOpenTimeMs,
      reason, updated_at_ms AS updatedAtMs
    FROM series_quality
    WHERE venue = 'BINANCE_SPOT' AND symbol = 'BTCUSDT' AND interval = '1h'
  `).get() as unknown as SeriesQuality | undefined;
}

export function setSeriesQuality(database: DatabaseSync, quality: SeriesQuality): SeriesQuality {
  const ownsTransaction = !database.isTransaction;
  if (ownsTransaction) database.exec("BEGIN IMMEDIATE");
  try {
    const previous = getSeriesQuality(database);
    const changed = !previous || previous.status !== quality.status
      || previous.lastVerifiedCloseTimeMs !== quality.lastVerifiedCloseTimeMs
      || previous.missingFromOpenTimeMs !== quality.missingFromOpenTimeMs
      || previous.missingToOpenTimeMs !== quality.missingToOpenTimeMs
      || previous.reason !== quality.reason;
    database.prepare(`
    INSERT INTO series_quality (
      venue, symbol, interval, status, last_verified_close_time_ms,
      missing_from_open_time_ms, missing_to_open_time_ms, reason, updated_at_ms
    ) VALUES ('BINANCE_SPOT', 'BTCUSDT', '1h', ?, ?, ?, ?, ?, ?)
    ON CONFLICT (venue, symbol, interval) DO UPDATE SET
      status = excluded.status,
      last_verified_close_time_ms = excluded.last_verified_close_time_ms,
      missing_from_open_time_ms = excluded.missing_from_open_time_ms,
      missing_to_open_time_ms = excluded.missing_to_open_time_ms,
      reason = excluded.reason,
      updated_at_ms = excluded.updated_at_ms
    `).run(
      quality.status, quality.lastVerifiedCloseTimeMs,
      quality.missingFromOpenTimeMs, quality.missingToOpenTimeMs,
      quality.reason, quality.updatedAtMs,
    );
    if (changed) appendEvent(database, "quality.changed", {
      venue: "BINANCE_SPOT", symbol: "BTCUSDT", interval: "1h", quality,
    }, quality.updatedAtMs);
    if (ownsTransaction) database.exec("COMMIT");
  } catch (error) {
    if (ownsTransaction && database.isTransaction) database.exec("ROLLBACK");
    throw error;
  }
  return quality;
}
