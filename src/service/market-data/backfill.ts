import type { DatabaseSync } from "node:sqlite";
import { appendCandleRevision, getCurrentCandle, type StoredCandleRevision, type VerifiedCandleInput } from "../storage/candle-store.ts";
import { BinanceBodyError, BinanceHttpError, fetchKlinePage, retryAfterMs, type KlineFetch } from "./binance-rest.ts";
import { canonicalDecimal, HOUR_MS, InvalidKlineError, klineOpenTime, normalizeRestKline } from "./kline-validation.ts";
import { getSeriesQuality, setSeriesQuality, type SeriesQuality, type SeriesStatus } from "../storage/series-quality.ts";

const MAX_PAGE_SIZE = 1_000;
const MAX_PAGES = 5;
const activeBackfills = new WeakSet<DatabaseSync>();

export interface BackfillOptions {
  fromOpenTimeMs: number;
  throughOpenTimeMs: number;
  nowMs: number;
  fetchImpl?: KlineFetch;
  /** Smaller values are useful for controlled tests; production defaults to 1,000. */
  pageSize?: number;
  maxPages?: number;
}

export interface BackfillResult {
  fetchedCount: number;
  revisionsAdded: number;
  pagesRequested: number;
  nextOpenTimeMs: number | null;
  retryAfterMs: number | null;
  throttleStatus: 429 | 418 | null;
  requestFailed: boolean;
  weightHeaders: Record<string, string>;
  quality: SeriesQuality;
  /** Hours actually returned by REST and accepted by the validator, including unchanged bars. */
  validatedOpenTimeMs: number[];
  revisionChanges: Array<{ openTimeMs: number; previousRevision: number | null; revision: number }>;
}

interface Coverage {
  lastVerifiedCloseTimeMs: number | null;
  missingFromOpenTimeMs: number | null;
  missingToOpenTimeMs: number | null;
  endOpenTimeMs: number;
}

function assertAlignedOpen(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 0 || value % HOUR_MS !== 0 || !Number.isSafeInteger(value + HOUR_MS - 1)) {
    throw new RangeError(`${name} must be a nonnegative aligned UTC millisecond open time`);
  }
}

function assertOptions(options: BackfillOptions): { pageSize: number; maxPages: number } {
  assertAlignedOpen(options.fromOpenTimeMs, "fromOpenTimeMs");
  assertAlignedOpen(options.throughOpenTimeMs, "throughOpenTimeMs");
  if (options.throughOpenTimeMs < options.fromOpenTimeMs) throw new RangeError("throughOpenTimeMs precedes fromOpenTimeMs");
  if (!Number.isSafeInteger(options.nowMs) || options.nowMs < 0) throw new RangeError("nowMs must be a nonnegative UTC millisecond timestamp");
  const pageSize = options.pageSize ?? MAX_PAGE_SIZE;
  const maxPages = options.maxPages ?? MAX_PAGES;
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > MAX_PAGE_SIZE) throw new RangeError("pageSize must be between 1 and 1000");
  if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > MAX_PAGES) throw new RangeError("maxPages must be between 1 and 5");
  return { pageSize, maxPages };
}

function sameNormalizedValues(current: StoredCandleRevision, input: VerifiedCandleInput): boolean {
  return current.closeTimeMs === input.closeTimeMs
    && canonicalDecimal(current.open, false) === input.open
    && canonicalDecimal(current.high, false) === input.high
    && canonicalDecimal(current.low, false) === input.low
    && canonicalDecimal(current.close, false) === input.close
    && canonicalDecimal(current.baseVolume, true) === input.baseVolume;
}

function storedExtent(database: DatabaseSync, latestClosedOpenTimeMs: number): { first: number | null; last: number | null } {
  const row = database.prepare(`
    SELECT MIN(open_time_ms) AS first, MAX(open_time_ms) AS last
    FROM candles
    WHERE venue = 'BINANCE_SPOT' AND symbol = 'BTCUSDT' AND interval = '1h'
      AND open_time_ms <= ?
  `).get(latestClosedOpenTimeMs) as { first: number | null; last: number | null };
  return row;
}

function inspectCoverage(
  database: DatabaseSync,
  anchorOpenTimeMs: number,
  coveredEndOpenTimeMs: number,
  latestClosedOpenTimeMs: number,
  prior: SeriesQuality | undefined,
  validatedThisRun: Set<number>,
  invalidThisRun: Set<number>,
): Coverage {
  const extent = storedExtent(database, latestClosedOpenTimeMs);
  const endOpenTimeMs = Math.max(coveredEndOpenTimeMs, extent.last ?? coveredEndOpenTimeMs);
  if (endOpenTimeMs < anchorOpenTimeMs) {
    return { lastVerifiedCloseTimeMs: null, missingFromOpenTimeMs: null, missingToOpenTimeMs: null, endOpenTimeMs };
  }
  const rows = database.prepare(`
    SELECT open_time_ms AS openTimeMs FROM candles
    WHERE venue = 'BINANCE_SPOT' AND symbol = 'BTCUSDT' AND interval = '1h'
      AND open_time_ms BETWEEN ? AND ? ORDER BY open_time_ms
  `).all(anchorOpenTimeMs, endOpenTimeMs) as Array<{ openTimeMs: number }>;
  const present = new Set(rows.map((row) => row.openTimeMs));
  let missingFromOpenTimeMs: number | null = null;
  let missingToOpenTimeMs: number | null = null;
  let lastVerifiedCloseTimeMs: number | null = null;
  for (let openTimeMs = anchorOpenTimeMs; openTimeMs <= endOpenTimeMs; openTimeMs += HOUR_MS) {
    const previouslyRejected = prior?.missingFromOpenTimeMs !== null && prior?.missingFromOpenTimeMs !== undefined
      && prior.missingToOpenTimeMs !== null && prior.missingToOpenTimeMs !== undefined
      && openTimeMs >= prior.missingFromOpenTimeMs && openTimeMs <= prior.missingToOpenTimeMs
      && !validatedThisRun.has(openTimeMs);
    const missing = !present.has(openTimeMs) || previouslyRejected || invalidThisRun.has(openTimeMs);
    if (missing) {
      if (missingFromOpenTimeMs === null) missingFromOpenTimeMs = openTimeMs;
      if (missingToOpenTimeMs === null || openTimeMs === missingToOpenTimeMs + HOUR_MS) missingToOpenTimeMs = openTimeMs;
      else break;
    } else if (missingFromOpenTimeMs === null) {
      lastVerifiedCloseTimeMs = openTimeMs + HOUR_MS - 1;
    } else {
      break;
    }
  }
  return { lastVerifiedCloseTimeMs, missingFromOpenTimeMs, missingToOpenTimeMs, endOpenTimeMs };
}

function persistQuality(
  database: DatabaseSync,
  status: SeriesStatus,
  nowMs: number,
  coverage: Pick<Coverage, "lastVerifiedCloseTimeMs" | "missingFromOpenTimeMs" | "missingToOpenTimeMs">,
  reason: string | null,
): SeriesQuality {
  return setSeriesQuality(database, {
    status,
    lastVerifiedCloseTimeMs: coverage.lastVerifiedCloseTimeMs,
    missingFromOpenTimeMs: coverage.missingFromOpenTimeMs,
    missingToOpenTimeMs: coverage.missingToOpenTimeMs,
    reason,
    updatedAtMs: nowMs,
  });
}

/** Store only REST-validated closed bars, keeping the verified watermark before any gap. */
export async function backfillClosedHours(database: DatabaseSync, options: BackfillOptions): Promise<BackfillResult> {
  const { pageSize, maxPages } = assertOptions(options);
  if (activeBackfills.has(database)) throw new Error("A BTCUSDT/1h backfill is already running for this database");
  activeBackfills.add(database);
  try {
    const { fromOpenTimeMs, nowMs } = options;
    const latestClosedOpenTimeMs = Math.floor(nowMs / HOUR_MS) * HOUR_MS - HOUR_MS;
    const effectiveThroughOpenTimeMs = Math.min(options.throughOpenTimeMs, latestClosedOpenTimeMs);
    const prior = getSeriesQuality(database);
    const extent = storedExtent(database, latestClosedOpenTimeMs);
    const anchorOpenTimeMs = Math.min(fromOpenTimeMs, extent.first ?? fromOpenTimeMs, prior?.missingFromOpenTimeMs ?? fromOpenTimeMs);
    const initialCoverage = {
      lastVerifiedCloseTimeMs: prior?.lastVerifiedCloseTimeMs ?? null,
      missingFromOpenTimeMs: prior?.missingFromOpenTimeMs ?? null,
      missingToOpenTimeMs: prior?.missingToOpenTimeMs ?? null,
    };
    let quality = persistQuality(database, prior?.status === "gap" ? "gap" : "stale", nowMs, initialCoverage, "Backfill in progress");
    let fetchedCount = 0;
    let revisionsAdded = 0;
    let pagesRequested = 0;
    let weightHeaders: Record<string, string> = {};
    let throttleStatus: 429 | 418 | null = null;
    let requestFailed = false;
    const validatedThisRun = new Set<number>();
    const revisionChanges: BackfillResult["revisionChanges"] = [];
    const invalidThisRun = new Set<number>();
    let coveredEndOpenTimeMs = fromOpenTimeMs - HOUR_MS;
    let cursor = fromOpenTimeMs;

    const result = (nextOpenTimeMs: number | null, retryAt: number | null = null): BackfillResult => ({
      fetchedCount, revisionsAdded, pagesRequested, nextOpenTimeMs, retryAfterMs: retryAt, throttleStatus, requestFailed, weightHeaders, quality,
      validatedOpenTimeMs: [...validatedThisRun].sort((left, right) => left - right), revisionChanges,
    });

    if (cursor > effectiveThroughOpenTimeMs) {
      quality = persistQuality(database, "stale", nowMs, initialCoverage, "No requested candle has closed yet");
      return result(cursor);
    }

    while (cursor <= effectiveThroughOpenTimeMs && pagesRequested < maxPages) {
      const pageEndOpenTimeMs = Math.min(cursor + (pageSize - 1) * HOUR_MS, effectiveThroughOpenTimeMs);
      const limit = (pageEndOpenTimeMs - cursor) / HOUR_MS + 1;
      pagesRequested += 1;
      let rows: unknown;
      try {
        const page = await fetchKlinePage(cursor, pageEndOpenTimeMs, limit, options.fetchImpl);
        rows = page.rows;
        weightHeaders = page.weightHeaders;
      } catch (error) {
        requestFailed = true;
        if (error instanceof BinanceBodyError) {
          for (let openTimeMs = cursor; openTimeMs <= pageEndOpenTimeMs; openTimeMs += HOUR_MS) invalidThisRun.add(openTimeMs);
          coveredEndOpenTimeMs = pageEndOpenTimeMs;
          const coverage = inspectCoverage(database, anchorOpenTimeMs, coveredEndOpenTimeMs, latestClosedOpenTimeMs, prior, validatedThisRun, invalidThisRun);
          quality = persistQuality(database, "gap", nowMs, coverage, error.message);
          return result(quality.missingFromOpenTimeMs);
        }
        const throttled = error instanceof BinanceHttpError && (error.status === 429 || error.status === 418);
        if (throttled) throttleStatus = (error as BinanceHttpError).status as 429 | 418;
        const status: SeriesStatus = throttled ? "rate_limited" : prior?.missingFromOpenTimeMs != null ? "gap" : "stale";
        quality = persistQuality(database, status, nowMs, {
          lastVerifiedCloseTimeMs: quality.lastVerifiedCloseTimeMs,
          missingFromOpenTimeMs: quality.missingFromOpenTimeMs,
          missingToOpenTimeMs: quality.missingToOpenTimeMs,
        }, error instanceof Error ? error.message : "Binance request failed");
        return result(cursor, throttled ? retryAfterMs(error.retryAfter, nowMs) : null);
      }

      let pageOpenTimes: number[];
      try {
        if (!Array.isArray(rows) || rows.length > limit) throw new BinanceBodyError("Binance klines page has an invalid row count");
        pageOpenTimes = rows.map(klineOpenTime);
        for (let index = 0; index < pageOpenTimes.length; index += 1) {
          const openTimeMs = pageOpenTimes[index];
          if (openTimeMs < cursor || openTimeMs > pageEndOpenTimeMs || (index > 0 && openTimeMs <= pageOpenTimes[index - 1])) {
            throw new BinanceBodyError("Binance klines page is out of range, unordered, or duplicated");
          }
        }
      } catch (error) {
        for (let openTimeMs = cursor; openTimeMs <= pageEndOpenTimeMs; openTimeMs += HOUR_MS) invalidThisRun.add(openTimeMs);
        coveredEndOpenTimeMs = pageEndOpenTimeMs;
        const coverage = inspectCoverage(database, anchorOpenTimeMs, coveredEndOpenTimeMs, latestClosedOpenTimeMs, prior, validatedThisRun, invalidThisRun);
        quality = persistQuality(database, "gap", nowMs, coverage, error instanceof Error ? error.message : "Invalid Binance klines page");
        return result(quality.missingFromOpenTimeMs);
      }

      fetchedCount += rows.length;
      const seen = new Set(pageOpenTimes);
      for (let index = 0; index < rows.length; index += 1) {
        const openTimeMs = pageOpenTimes[index];
        let input: VerifiedCandleInput;
        try {
          input = normalizeRestKline(rows[index], nowMs);
        } catch (error) {
          if (!(error instanceof InvalidKlineError)) throw error;
          invalidThisRun.add(openTimeMs);
          continue;
        }
        const current = getCurrentCandle(database, input);
        if (!current || !sameNormalizedValues(current, input)) {
          const stored = appendCandleRevision(database, input);
          revisionChanges.push({ openTimeMs, previousRevision: current?.revision ?? null, revision: stored.revision });
          revisionsAdded += 1;
        }
        validatedThisRun.add(openTimeMs);
      }
      for (let openTimeMs = cursor; openTimeMs <= pageEndOpenTimeMs; openTimeMs += HOUR_MS) {
        if (!seen.has(openTimeMs)) invalidThisRun.add(openTimeMs);
      }
      coveredEndOpenTimeMs = pageEndOpenTimeMs;
      const coverage = inspectCoverage(database, anchorOpenTimeMs, coveredEndOpenTimeMs, latestClosedOpenTimeMs, prior, validatedThisRun, invalidThisRun);
      if (coverage.missingFromOpenTimeMs !== null) {
        quality = persistQuality(database, "gap", nowMs, coverage, "Missing or invalid BTCUSDT/1h candle");
        return result(coverage.missingFromOpenTimeMs);
      }
      cursor = pageEndOpenTimeMs + HOUR_MS;
      const completeToLatest = cursor > effectiveThroughOpenTimeMs && coverage.endOpenTimeMs >= latestClosedOpenTimeMs;
      quality = persistQuality(database, completeToLatest ? "current" : "stale", nowMs, coverage,
        completeToLatest ? null : "Backfill has not reached the latest closed hour");
    }
    return result(cursor <= effectiveThroughOpenTimeMs ? cursor : null);
  } finally {
    activeBackfills.delete(database);
  }
}
