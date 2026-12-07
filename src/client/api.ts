import Decimal from "decimal.js";

const HOUR_MS = 3_600_000;
const SERIES = { venue: "BINANCE_SPOT", symbol: "BTCUSDT", interval: "1h" } as const;

export interface Candle {
  venue: typeof SERIES.venue;
  symbol: typeof SERIES.symbol;
  interval: typeof SERIES.interval;
  openTimeMs: number;
  closeTimeMs: number;
  open: string;
  high: string;
  low: string;
  close: string;
  baseVolume: string;
  closed: true;
  revision: number;
  source: "rest";
}

export interface Preview extends Omit<Candle, "closed" | "revision" | "source"> {
  closed: false;
  source: "websocket";
  eventTimeMs: number;
}

export interface Quality {
  status: "current" | "stale" | "gap" | "rate_limited" | "rebuilding";
  lastVerifiedCloseTimeMs: number | null;
  missingFromOpenTimeMs: number | null;
  missingToOpenTimeMs: number | null;
  reason: string | null;
}

export interface ZoneEvent {
  eventKey: string;
  generation: number;
  eventOrdinal: number;
  identity: typeof SERIES & {
    pivotOpenTimeMs: number;
    side: "support" | "resistance";
    ruleVersion: "structure-pressure-v1";
  };
  action: "candidate" | "confirmed" | "touched" | "invalidated";
  effectiveCloseTimeMs: number;
  lower: string;
  upper: string;
  sourceOpenTimeMs: number;
  sourceRevision: number;
}

export interface CandleSnapshot {
  apiVersion: 1;
  venue: typeof SERIES.venue;
  symbol: typeof SERIES.symbol;
  interval: typeof SERIES.interval;
  candles: Candle[];
  nextBeforeOpenTimeMs: number | null;
  quality: Quality | null;
  lastEventSequence: number;
  preview: Preview | null;
}

export interface ZoneSnapshot {
  apiVersion: 1;
  venue: typeof SERIES.venue;
  symbol: typeof SERIES.symbol;
  interval: typeof SERIES.interval;
  quality: Quality | null;
  lastEventSequence: number;
  projection: {
    status: "warming" | "ready" | "rebuilding";
    generation: number | null;
    analysisStartOpenTimeMs: number | null;
    lastProcessedCloseTimeMs: number | null;
    processedBars: number;
    events: ZoneEvent[];
  };
}

export type LoadedSnapshots =
  | { kind: "coherent"; candles: CandleSnapshot; zones: ZoneSnapshot }
  | { kind: "changing"; candles: CandleSnapshot };

function record(value: unknown, context: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${context} must be an object`);
  }
  return value as Record<string, unknown>;
}

function safeTime(value: unknown, context: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new Error(`${context} must be a UTC millisecond integer`);
  return value as number;
}

function optionalTime(value: unknown, context: string): number | null {
  return value === null ? null : safeTime(value, context);
}

function positiveInteger(value: unknown, context: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1) throw new Error(`${context} must be a positive integer`);
  return value as number;
}

function decimal(value: unknown, context: string, allowZero = false): string {
  if (typeof value !== "string" || !/^\d+(?:\.\d+)?$/.test(value)) throw new Error(`${context} must be a plain decimal`);
  const parsed = new Decimal(value);
  if (allowZero ? parsed.isNegative() : !parsed.isPositive()) throw new Error(`${context} is out of range`);
  return value;
}

function identity(row: Record<string, unknown>, context: string): void {
  if (row.apiVersion !== undefined && row.apiVersion !== 1) throw new Error(`${context} has an unsupported API version`);
  if (row.venue !== SERIES.venue || row.symbol !== SERIES.symbol || row.interval !== SERIES.interval) {
    throw new Error(`${context} has an unsupported series identity`);
  }
}

function priceFields(row: Record<string, unknown>, context: string): void {
  const open = new Decimal(decimal(row.open, `${context}.open`));
  const high = new Decimal(decimal(row.high, `${context}.high`));
  const low = new Decimal(decimal(row.low, `${context}.low`));
  const close = new Decimal(decimal(row.close, `${context}.close`));
  decimal(row.baseVolume, `${context}.baseVolume`, true);
  if (low.gt(open) || low.gt(close) || high.lt(open) || high.lt(close)) throw new Error(`${context} has invalid OHLC`);
}

function candle(value: unknown, context: string): Candle {
  const row = record(value, context);
  identity(row, context);
  const openTimeMs = safeTime(row.openTimeMs, `${context}.openTimeMs`);
  if (openTimeMs % HOUR_MS !== 0 || safeTime(row.closeTimeMs, `${context}.closeTimeMs`) !== openTimeMs + HOUR_MS - 1
      || row.closed !== true || row.source !== "rest") throw new Error(`${context} is not a committed hourly REST candle`);
  positiveInteger(row.revision, `${context}.revision`);
  priceFields(row, context);
  return row as unknown as Candle;
}

function preview(value: unknown): Preview | null {
  if (value === null) return null;
  const row = record(value, "preview");
  identity(row, "preview");
  const openTimeMs = safeTime(row.openTimeMs, "preview.openTimeMs");
  if (openTimeMs % HOUR_MS !== 0 || safeTime(row.closeTimeMs, "preview.closeTimeMs") !== openTimeMs + HOUR_MS - 1
      || row.closed !== false || row.source !== "websocket") throw new Error("Preview has the wrong candle identity");
  safeTime(row.eventTimeMs, "preview.eventTimeMs");
  priceFields(row, "preview");
  return row as unknown as Preview;
}

export function parsePreviewNotification(value: unknown): Preview | null {
  const row = record(value, "preview notification");
  if (row.apiVersion !== 1) throw new Error("Preview notification has an unsupported API version");
  identity(row, "preview notification");
  return preview(row.preview);
}

function quality(value: unknown): Quality | null {
  if (value === null) return null;
  const row = record(value, "quality");
  if (!["current", "stale", "gap", "rate_limited", "rebuilding"].includes(String(row.status))) {
    throw new Error("Unknown quality status");
  }
  optionalTime(row.lastVerifiedCloseTimeMs, "quality.lastVerifiedCloseTimeMs");
  optionalTime(row.missingFromOpenTimeMs, "quality.missingFromOpenTimeMs");
  optionalTime(row.missingToOpenTimeMs, "quality.missingToOpenTimeMs");
  if (row.reason !== null && typeof row.reason !== "string") throw new Error("Invalid quality reason");
  return row as unknown as Quality;
}

function event(value: unknown, context: string): ZoneEvent {
  const row = record(value, context);
  const zoneIdentity = record(row.identity, `${context}.identity`);
  identity(zoneIdentity, `${context}.identity`);
  if (zoneIdentity.ruleVersion !== "structure-pressure-v1"
      || !["support", "resistance"].includes(String(zoneIdentity.side))) throw new Error(`${context} has an unknown zone identity`);
  const pivotOpenTimeMs = safeTime(zoneIdentity.pivotOpenTimeMs, `${context}.pivotOpenTimeMs`);
  const effectiveCloseTimeMs = safeTime(row.effectiveCloseTimeMs, `${context}.effectiveCloseTimeMs`);
  const sourceOpenTimeMs = safeTime(row.sourceOpenTimeMs, `${context}.sourceOpenTimeMs`);
  if (pivotOpenTimeMs % HOUR_MS !== 0 || (effectiveCloseTimeMs + 1) % HOUR_MS !== 0
      || sourceOpenTimeMs !== effectiveCloseTimeMs + 1 - HOUR_MS) throw new Error(`${context} has invalid event timing`);
  if (typeof row.eventKey !== "string" || !row.eventKey
      || !["candidate", "confirmed", "touched", "invalidated"].includes(String(row.action))) {
    throw new Error(`${context} has an unknown event`);
  }
  positiveInteger(row.generation, `${context}.generation`);
  positiveInteger(row.eventOrdinal, `${context}.eventOrdinal`);
  positiveInteger(row.sourceRevision, `${context}.sourceRevision`);
  if (new Decimal(decimal(row.lower, `${context}.lower`)).gt(decimal(row.upper, `${context}.upper`))) {
    throw new Error(`${context} has inverted geometry`);
  }
  return row as unknown as ZoneEvent;
}

function common(row: Record<string, unknown>, context: string): void {
  if (row.apiVersion !== 1) throw new Error(`${context} has an unsupported API version`);
  identity(row, context);
  safeTime(row.lastEventSequence, `${context}.lastEventSequence`);
  quality(row.quality);
}

export function parseCandleSnapshot(value: unknown): CandleSnapshot {
  const row = record(value, "candles snapshot");
  common(row, "candles snapshot");
  if (!Array.isArray(row.candles)) throw new Error("Candles must be an array");
  const candles = row.candles.map((item, index) => candle(item, `candles[${index}]`));
  if (candles.some((item, index) => index > 0 && item.openTimeMs <= candles[index - 1]!.openTimeMs)) {
    throw new Error("Candles must be strictly ordered by open time");
  }
  optionalTime(row.nextBeforeOpenTimeMs, "nextBeforeOpenTimeMs");
  preview(row.preview);
  return { ...row, candles } as unknown as CandleSnapshot;
}

export function parseZoneSnapshot(value: unknown): ZoneSnapshot {
  const row = record(value, "zones snapshot");
  common(row, "zones snapshot");
  const projection = record(row.projection, "projection");
  if (!["warming", "ready", "rebuilding"].includes(String(projection.status)) || !Array.isArray(projection.events)) {
    throw new Error("Invalid projection status or events");
  }
  const generation = optionalTime(projection.generation, "projection.generation");
  optionalTime(projection.analysisStartOpenTimeMs, "projection.analysisStartOpenTimeMs");
  optionalTime(projection.lastProcessedCloseTimeMs, "projection.lastProcessedCloseTimeMs");
  safeTime(projection.processedBars, "projection.processedBars");
  const events = projection.events.map((item, index) => event(item, `events[${index}]`));
  if (projection.status !== "ready" && events.length > 0) throw new Error("Unavailable projection has events");
  if (projection.status === "ready" && (generation === null || events.some((item) => item.generation !== generation))) {
    throw new Error("Ready projection has mixed generations");
  }
  return { ...row, projection: { ...projection, events } } as unknown as ZoneSnapshot;
}

async function getJson(url: string, signal?: AbortSignal, fetcher: typeof fetch = fetch): Promise<unknown> {
  const response = await fetcher(url, { signal });
  if (!response.ok) throw new Error(`${url} returned HTTP ${response.status}`);
  return response.json() as Promise<unknown>;
}

/** A matching pair is the only snapshot that can expose a zone generation. */
export async function loadSnapshots(signal?: AbortSignal, fetcher: typeof fetch = fetch): Promise<LoadedSnapshots> {
  let latestCandles: CandleSnapshot | null = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const [rawCandles, rawZones] = await Promise.all([
      getJson("/api/candles?limit=500", signal, fetcher), getJson("/api/zones", signal, fetcher),
    ]);
    const candles = parseCandleSnapshot(rawCandles);
    const zones = parseZoneSnapshot(rawZones);
    latestCandles = candles;
    if (candles.lastEventSequence === zones.lastEventSequence) return { kind: "coherent", candles, zones };
  }
  return { kind: "changing", candles: latestCandles! };
}
