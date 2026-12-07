import assert from "node:assert/strict";
import test from "node:test";
import { zoneGoldenFixtures } from "../fixtures/zone-golden.ts";
import { loadSnapshots, parseCandleSnapshot, parseZoneSnapshot, type Candle, type ZoneEvent } from "../src/client/api.ts";
import { chartBands, chartCandles, chartMarkers, chartTime, eventBarOpenTimeMs } from "../src/client/chart-model.ts";

const fixture = zoneGoldenFixtures.find((item) => item.id === "support-lifecycle")!;
const candles: Candle[] = fixture.committed.map((candle) => ({ ...candle, source: "rest" }));
const events: ZoneEvent[] = fixture.expectedEvents.map((event, index) => ({
  ...event, eventKey: `event-${index + 1}`, eventOrdinal: index + 1, generation: 1,
  sourceOpenTimeMs: event.effectiveCloseTimeMs + 1 - 3_600_000, sourceRevision: 1,
}));
const quality = { status: "current", lastVerifiedCloseTimeMs: candles.at(-1)!.closeTimeMs,
  missingFromOpenTimeMs: null, missingToOpenTimeMs: null, reason: null };
const identity = { venue: "BINANCE_SPOT", symbol: "BTCUSDT", interval: "1h" };
const candleResponse = { apiVersion: 1, ...identity, candles, nextBeforeOpenTimeMs: null,
  quality, lastEventSequence: 12, preview: null };
const zoneResponse = { apiVersion: 1, ...identity, quality, lastEventSequence: 12,
  projection: { status: "ready", generation: 1, analysisStartOpenTimeMs: candles[0]!.openTimeMs,
    lastProcessedCloseTimeMs: candles.at(-1)!.closeTimeMs, processedBars: candles.length, events } };

test("chart adapter converts UTC milliseconds once and anchors events at their effective close", () => {
  assert.equal(chartTime(candles[0]!.openTimeMs), candles[0]!.openTimeMs / 1_000);
  assert.equal(chartCandles(candles)[0]?.open, 40_000);
  assert.equal(chartCandles(candles)[0]?.time, candles[0]!.openTimeMs / 1_000);
  assert.equal(eventBarOpenTimeMs(events[0]!.effectiveCloseTimeMs), candles[23]!.openTimeMs);
  assert.notEqual(events[0]!.identity.pivotOpenTimeMs, candles[23]!.openTimeMs);
  assert.deepEqual(chartMarkers(events, candles).map((marker) => marker.time),
    events.map((event) => eventBarOpenTimeMs(event.effectiveCloseTimeMs) / 1_000));
  assert.equal(chartMarkers(events, candles)[0]?.text, "candidate");
  assert.equal(chartMarkers(events, candles)[3]?.text, "invalidated");
  const bands = chartBands(events, candles);
  assert.deepEqual(bands.map((band) => [band.phase, band.startOpenTimeMs, band.endOpenTimeMs]), [
    ["candidate", candles[23]!.openTimeMs, candles[23]!.openTimeMs],
    ["confirmed", candles[24]!.openTimeMs, candles[26]!.openTimeMs],
  ]);
  assert.deepEqual([bands[1]?.lower, bands[1]?.upper], [39_994, 39_999]);
});

test("chart adapter rejects malformed identity and preserves exact decimal API values", () => {
  assert.equal(parseCandleSnapshot(candleResponse).candles[0]?.open, "40000");
  assert.equal(parseZoneSnapshot(zoneResponse).projection.events[0]?.lower, "39994");
  assert.throws(() => parseCandleSnapshot({ ...candleResponse, symbol: "ETHUSDT" }), /series identity/);
  assert.throws(() => parseZoneSnapshot({ ...zoneResponse, apiVersion: 2 }), /API version/);
  assert.throws(() => parseCandleSnapshot({ ...candleResponse, candles: [{ ...candles[0], closed: false }] }), /committed/);
  assert.throws(() => parseZoneSnapshot({ ...zoneResponse, projection: {
    ...zoneResponse.projection, events: [{ ...events[0], identity: { ...events[0]!.identity, interval: "4h" } }],
  } }), /series identity/);
  assert.throws(() => parseZoneSnapshot({ ...zoneResponse, projection: {
    ...zoneResponse.projection, events: [{ ...events[0], lower: "39999.0000000000000000001", upper: "39999" }],
  } }), /inverted geometry/);
  assert.throws(() => chartCandles([{ ...candles[0]!, high: "1e999" }]), /cannot be displayed/);
});

test("snapshot loader retries sequence mismatch three times, then withholds overlays", async () => {
  let calls = 0;
  const mismatched = async (url: string | URL | Request): Promise<Response> => {
    calls += 1;
    return Response.json(String(url).startsWith("/api/candles") ? candleResponse : { ...zoneResponse, lastEventSequence: 13 });
  };
  const result = await loadSnapshots(undefined, mismatched as typeof fetch);
  assert.equal(calls, 6);
  assert.equal(result.kind, "changing");
  if (result.kind === "changing") assert.equal(result.candles.candles.length, candles.length);

  calls = 0;
  const settles = async (url: string | URL | Request): Promise<Response> => {
    calls += 1;
    return Response.json(String(url).startsWith("/api/candles") ? candleResponse
      : { ...zoneResponse, lastEventSequence: calls <= 2 ? 13 : 12 });
  };
  assert.equal((await loadSnapshots(undefined, settles as typeof fetch)).kind, "coherent");
  assert.equal(calls, 4);
});
