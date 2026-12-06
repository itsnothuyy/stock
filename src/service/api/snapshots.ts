import type { DatabaseSync } from "node:sqlite";
import type { StreamUpdate } from "../market-data/binance-stream.ts";
import { HOUR_MS } from "../market-data/kline-validation.ts";
import { readZoneProjection } from "../projection/zone-projection.ts";
import { pageCurrentCandles } from "../storage/candle-store.ts";
import { lastEventSequence } from "../storage/event-log.ts";
import { getSeriesQuality } from "../storage/series-quality.ts";

export type Preview = Extract<StreamUpdate, { kind: "preview" }>;
export const SERIES = { venue: "BINANCE_SPOT", symbol: "BTCUSDT", interval: "1h" } as const;
export const API_VERSION = 1;

export function serializePreview(preview: Preview | null): object | null {
  return preview ? { ...SERIES, source: "websocket", closed: false,
    openTimeMs: preview.openTimeMs, closeTimeMs: preview.openTimeMs + HOUR_MS - 1,
    eventTimeMs: preview.eventTimeMs, open: preview.open, high: preview.high,
    low: preview.low, close: preview.close, baseVolume: preview.baseVolume } : null;
}

export class ApiInputError extends Error {}

function single(params: URLSearchParams, key: string): string | null {
  const values = params.getAll(key);
  if (values.length > 1) throw new ApiInputError(`Duplicate ${key} parameter`);
  return values[0] ?? null;
}

function restrictParams(params: URLSearchParams, allowed: readonly string[]): void {
  for (const key of params.keys()) {
    if (!allowed.includes(key)) throw new ApiInputError(`Unsupported parameter ${key}`);
  }
  for (const [key, value] of Object.entries(SERIES)) {
    const supplied = single(params, key);
    if (supplied !== null && supplied !== value) throw new ApiInputError(`Unsupported ${key}: ${supplied}`);
  }
}

function integerParameter(params: URLSearchParams, key: string): number | null {
  const text = single(params, key);
  if (text === null) return null;
  if (!/^(0|[1-9]\d*)$/.test(text)) throw new ApiInputError(`${key} must be a nonnegative integer`);
  const value = Number(text);
  if (!Number.isSafeInteger(value)) throw new ApiInputError(`${key} exceeds the safe integer range`);
  return value;
}

function readTransaction<T>(database: DatabaseSync, read: () => T): T {
  database.exec("BEGIN");
  try {
    const result = read();
    database.exec("COMMIT");
    return result;
  } catch (error) {
    if (database.isTransaction) database.exec("ROLLBACK");
    throw error;
  }
}

export function candleSnapshot(database: DatabaseSync, params: URLSearchParams, preview: Preview | null): object {
  restrictParams(params, ["venue", "symbol", "interval", "from", "to", "limit"]);
  const from = integerParameter(params, "from") ?? 0;
  const to = integerParameter(params, "to") ?? Number.MAX_SAFE_INTEGER;
  const limit = integerParameter(params, "limit") ?? 500;
  if (from % HOUR_MS !== 0 || (to !== Number.MAX_SAFE_INTEGER && to % HOUR_MS !== 0)) {
    throw new ApiInputError("from and to must be aligned UTC millisecond open times");
  }
  if (from > to) throw new ApiInputError("from must not follow to");
  if (limit < 1 || limit > 1_000) throw new ApiInputError("limit must be between 1 and 1000");
  const snapshot = readTransaction(database, () => ({
    ...pageCurrentCandles(database, from, to, limit),
    quality: getSeriesQuality(database) ?? null,
    lastEventSequence: lastEventSequence(database),
  }));
  return {
    apiVersion: API_VERSION, ...SERIES, ...snapshot,
    preview: serializePreview(preview),
  };
}

export function zoneSnapshot(database: DatabaseSync, params: URLSearchParams): object {
  restrictParams(params, ["venue", "symbol", "interval"]);
  return readTransaction(database, () => ({
    apiVersion: API_VERSION, ...SERIES,
    quality: getSeriesQuality(database) ?? null,
    projection: readZoneProjection(database),
    lastEventSequence: lastEventSequence(database),
  }));
}
