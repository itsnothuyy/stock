import type { CandlestickData, SeriesMarker, UTCTimestamp } from "lightweight-charts";
import type { Candle, ZoneEvent } from "./api.ts";

const HOUR_MS = 3_600_000;

export interface ZoneBand {
  key: string;
  side: ZoneEvent["identity"]["side"];
  phase: "candidate" | "confirmed";
  startOpenTimeMs: number;
  endOpenTimeMs: number;
  lower: number;
  upper: number;
}

export function chartTime(openTimeMs: number): UTCTimestamp {
  if (!Number.isSafeInteger(openTimeMs) || openTimeMs < 0 || openTimeMs % HOUR_MS !== 0) {
    throw new Error("Chart time must be an aligned UTC millisecond open");
  }
  return (openTimeMs / 1_000) as UTCTimestamp;
}

export function eventBarOpenTimeMs(effectiveCloseTimeMs: number): number {
  if (!Number.isSafeInteger(effectiveCloseTimeMs) || (effectiveCloseTimeMs + 1) % HOUR_MS !== 0) {
    throw new Error("Event must become knowable at an hourly close");
  }
  return effectiveCloseTimeMs + 1 - HOUR_MS;
}

function displayPrice(text: string): number {
  const price = Number(text);
  if (!Number.isFinite(price) || price <= 0) throw new Error("Price cannot be displayed on the chart");
  return price;
}

export function chartCandles(candles: Candle[]): CandlestickData<UTCTimestamp>[] {
  return candles.map((candle) => ({
    time: chartTime(candle.openTimeMs),
    open: displayPrice(candle.open), high: displayPrice(candle.high),
    low: displayPrice(candle.low), close: displayPrice(candle.close),
  }));
}

function zoneIdentity(event: ZoneEvent): string {
  const { venue, symbol, interval, pivotOpenTimeMs, side, ruleVersion } = event.identity;
  return `${venue}:${symbol}:${interval}:${pivotOpenTimeMs}:${side}:${ruleVersion}`;
}

function visibleRange(candles: Candle[]): [number, number] | null {
  if (candles.length === 0) return null;
  return [candles[0]!.openTimeMs, candles[candles.length - 1]!.openTimeMs];
}

export function chartMarkers(events: ZoneEvent[], candles: Candle[]): SeriesMarker<UTCTimestamp>[] {
  const range = visibleRange(candles);
  if (!range) return [];
  const available = new Set(candles.map((candle) => candle.openTimeMs));
  return events
    .filter((event) => {
      const open = eventBarOpenTimeMs(event.effectiveCloseTimeMs);
      return open >= range[0] && open <= range[1]
        && available.has(open);
    })
    .sort((left, right) => left.effectiveCloseTimeMs - right.effectiveCloseTimeMs || left.eventOrdinal - right.eventOrdinal)
    .map((event) => ({
      time: chartTime(eventBarOpenTimeMs(event.effectiveCloseTimeMs)),
      position: event.identity.side === "support" ? "belowBar" as const : "aboveBar" as const,
      shape: event.action === "confirmed" ? (event.identity.side === "support" ? "arrowUp" as const : "arrowDown" as const)
        : event.action === "touched" ? "square" as const : "circle" as const,
      color: event.action === "invalidated" ? "#fb7185" : event.identity.side === "support" ? "#34d399" : "#fbbf24",
      text: event.action,
    }));
}

/** Candidate bands are one bar only: expiry has no published event. */
export function chartBands(events: ZoneEvent[], candles: Candle[]): ZoneBand[] {
  const range = visibleRange(candles);
  if (!range) return [];
  const groups = new Map<string, ZoneEvent[]>();
  for (const event of events) {
    const key = zoneIdentity(event);
    const group = groups.get(key) ?? [];
    group.push(event);
    groups.set(key, group);
  }
  const bands: ZoneBand[] = [];
  for (const group of groups.values()) {
    group.sort((left, right) => left.eventOrdinal - right.eventOrdinal);
    const candidate = group.find((event) => event.action === "candidate");
    const confirmed = group.find((event) => event.action === "confirmed");
    for (const event of [candidate, confirmed]) {
      if (!event || (event.action !== "candidate" && event.action !== "confirmed")) continue;
      const start = eventBarOpenTimeMs(event.effectiveCloseTimeMs);
      const invalidated = event.action === "confirmed"
        ? group.find((later) => later.action === "invalidated" && later.eventOrdinal > event.eventOrdinal)
        : undefined;
      const end = event.action === "candidate"
        ? start : invalidated ? eventBarOpenTimeMs(invalidated.effectiveCloseTimeMs) : range[1];
      if (end < range[0] || start > range[1]) continue;
      bands.push({
        key: event.eventKey,
        side: event.identity.side,
        phase: event.action,
        startOpenTimeMs: Math.max(start, range[0]),
        endOpenTimeMs: Math.min(end, range[1]),
        lower: displayPrice(event.lower), upper: displayPrice(event.upper),
      });
    }
  }
  return bands;
}
