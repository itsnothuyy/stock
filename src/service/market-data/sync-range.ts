import type { DatabaseSync } from "node:sqlite";
import { getSeriesQuality } from "../storage/series-quality.ts";
import { HOUR_MS } from "./kline-validation.ts";

export const BOOTSTRAP_HOURS = 400;

export function latestClosedOpenTimeMs(nowMs: number): number {
  return Math.floor(nowMs / HOUR_MS) * HOUR_MS - HOUR_MS;
}

/** Include the last verified bar again so a source correction gets a new revision. */
export function chooseSyncRange(database: DatabaseSync, nowMs: number, pendingHours: Iterable<number> = []):
    { fromOpenTimeMs: number; throughOpenTimeMs: number } | null {
  const throughOpenTimeMs = latestClosedOpenTimeMs(nowMs);
  if (throughOpenTimeMs < 0) return null;
  const quality = getSeriesQuality(database);
  const lastVerifiedOpenTimeMs = quality?.lastVerifiedCloseTimeMs == null
    ? null : quality.lastVerifiedCloseTimeMs - HOUR_MS + 1;
  const candidates = [quality?.missingFromOpenTimeMs, lastVerifiedOpenTimeMs, ...pendingHours]
    .filter((value): value is number => value !== null && value !== undefined && value >= 0);
  const fromOpenTimeMs = candidates.length > 0
    ? Math.min(...candidates)
    : Math.max(0, throughOpenTimeMs - (BOOTSTRAP_HOURS - 1) * HOUR_MS);
  return fromOpenTimeMs <= throughOpenTimeMs ? { fromOpenTimeMs, throughOpenTimeMs } : null;
}
