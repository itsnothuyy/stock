import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { zoneGoldenFixtures, type ZoneFixture } from "../fixtures/zone-golden.ts";
import type { ClosedCandle, ZoneEvent } from "../src/analysis/types.ts";
import { createAtlasHttpServer } from "../src/service/api/http-server.ts";
import type { Preview } from "../src/service/api/snapshots.ts";
import type { KlineFetch } from "../src/service/market-data/binance-rest.ts";
import type { StreamSocket } from "../src/service/market-data/binance-stream.ts";
import { MarketDataCoordinator, type CoordinatorClock } from "../src/service/market-data/coordinator.ts";
import { syncOnce } from "../src/service/market-data/sync-once.ts";
import { openDatabase } from "../src/service/storage/sqlite.ts";

const HOUR_MS = 3_600_000;
const FIRST_OPEN_MS = Date.UTC(2024, 0, 1);
const WARMUP_HOURS = 400;
const WARMUP_START_MS = FIRST_OPEN_MS - WARMUP_HOURS * HOUR_MS;

type ApiCandle = ClosedCandle & { source: string; sourceHash: string };
type CandleResponse = {
  apiVersion: number; venue: string; symbol: string; interval: string;
  candles: ApiCandle[]; preview: (Preview & { closed: boolean; source: string }) | null;
  quality: { status: string; lastVerifiedCloseTimeMs: number | null; missingFromOpenTimeMs: number | null };
  lastEventSequence: number;
};
type ApiZoneEvent = ZoneEvent & { eventKey: string; eventOrdinal: number; generation: number;
  sourceOpenTimeMs: number; sourceRevision: number };
type ZoneResponse = {
  apiVersion: number; venue: string; symbol: string; interval: string;
  quality: CandleResponse["quality"];
  projection: { status: string; generation: number | null; events: ApiZoneEvent[] };
  lastEventSequence: number;
};

function warmupCandles(): ClosedCandle[] {
  return Array.from({ length: WARMUP_HOURS }, (_, index) => {
    const openTimeMs = WARMUP_START_MS + index * HOUR_MS;
    return {
      venue: "BINANCE_SPOT", symbol: "BTCUSDT", interval: "1h",
      openTimeMs, closeTimeMs: openTimeMs + HOUR_MS - 1,
      open: "40000", high: "40002", low: "39998", close: "40000", baseVolume: "10",
      closed: true, revision: 1,
    };
  });
}

function binanceRow(candle: ClosedCandle): unknown[] {
  return [candle.openTimeMs, candle.open, candle.high, candle.low, candle.close,
    candle.baseVolume, candle.closeTimeMs, "0", 0, "0", "0", "0"];
}

/** The fake honors the exact Binance query range; it never calls the network. */
function controlledFetch(candles: ClosedCandle[], requests: URL[]): KlineFetch {
  return async (url) => {
    requests.push(url);
    assert.equal(url.origin, "https://data-api.binance.vision");
    assert.equal(url.pathname, "/api/v3/klines");
    assert.equal(url.searchParams.get("symbol"), "BTCUSDT");
    assert.equal(url.searchParams.get("interval"), "1h");
    assert.equal(url.searchParams.get("timeZone"), "0");
    const start = Number(url.searchParams.get("startTime"));
    const end = Number(url.searchParams.get("endTime"));
    const limit = Number(url.searchParams.get("limit"));
    assert(Number.isSafeInteger(start) && Number.isSafeInteger(end));
    assert(start % HOUR_MS === 0 && end % HOUR_MS === HOUR_MS - 1);
    assert(limit > 0 && limit <= 1_000);
    const rows = candles.filter((candle) => candle.openTimeMs >= start && candle.openTimeMs <= end).map(binanceRow);
    assert(rows.length <= limit);
    return new Response(JSON.stringify(rows));
  };
}

async function withService(run: (db: DatabaseSync, baseUrl: string, attachPreview: (get: () => Preview | null) => void) => Promise<void>): Promise<void> {
  const directory = mkdtempSync(join(tmpdir(), "atlas-controlled-e2e-"));
  const db = openDatabase(join(directory, "atlas.sqlite"));
  let getPreview: () => Preview | null = () => null;
  const http = createAtlasHttpServer(db, () => getPreview());
  try {
    await new Promise<void>((resolve, reject) => {
      http.server.once("error", reject);
      http.server.listen(0, "127.0.0.1", resolve);
    });
    const baseUrl = `http://127.0.0.1:${(http.server.address() as AddressInfo).port}`;
    await run(db, baseUrl, (get) => { getPreview = get; });
  } finally {
    http.events.closeAll();
    if (http.server.listening) await new Promise<void>((resolve, reject) =>
      http.server.close((error) => error ? reject(error) : resolve()));
    db.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

async function snapshots(baseUrl: string): Promise<{ candles: CandleResponse; zones: ZoneResponse }> {
  const [candleResponse, zoneResponse] = await Promise.all([
    fetch(`${baseUrl}/api/candles?limit=1000`), fetch(`${baseUrl}/api/zones`),
  ]);
  assert.equal(candleResponse.status, 200);
  assert.equal(zoneResponse.status, 200);
  const candles = await candleResponse.json() as CandleResponse;
  const zones = await zoneResponse.json() as ZoneResponse;
  for (const body of [candles, zones]) {
    assert.equal(body.apiVersion, 1);
    assert.deepEqual([body.venue, body.symbol, body.interval], ["BINANCE_SPOT", "BTCUSDT", "1h"]);
  }
  assert.equal(candles.lastEventSequence, zones.lastEventSequence);
  return { candles, zones };
}

async function bootstrap(db: DatabaseSync, fixture: ZoneFixture, requests: URL[]): Promise<ClosedCandle[]> {
  const warmup = warmupCandles();
  const all = [...warmup, ...fixture.committed];
  const result = await syncOnce(db, FIRST_OPEN_MS + 2_001, controlledFetch(all, requests));
  assert(result);
  assert.equal(result.fetchedCount, WARMUP_HOURS);
  assert.equal(result.revisionsAdded, WARMUP_HOURS);
  assert.equal(result.quality.status, "current");
  assert.equal(result.quality.lastVerifiedCloseTimeMs, FIRST_OPEN_MS - 1);
  assert.equal(result.nextOpenTimeMs, null);
  return all;
}

function expectedShape(event: ZoneEvent): ZoneEvent {
  return { identity: event.identity, action: event.action,
    effectiveCloseTimeMs: event.effectiveCloseTimeMs, lower: event.lower, upper: event.upper };
}

test("nine controlled Binance REST fixtures traverse SQLite, projection, and the read API", async (t) => {
  assert.equal(zoneGoldenFixtures.length, 9);
  assert.equal(zoneGoldenFixtures.reduce((sum, fixture) => sum + fixture.expectedEvents.length, 0), 11);
  for (const fixture of zoneGoldenFixtures) {
    await t.test(fixture.id, async () => withService(async (db, baseUrl) => {
      const requests: URL[] = [];
      const all = await bootstrap(db, fixture, requests);
      const initial = await snapshots(baseUrl);
      assert.equal(initial.candles.candles.length, WARMUP_HOURS);
      assert.equal(initial.zones.projection.status, "ready");
      assert.equal(initial.zones.projection.generation, 1);
      assert.deepEqual(initial.zones.projection.events, []);

      const last = fixture.committed.at(-1)!;
      const result = await syncOnce(db, last.closeTimeMs + 2_001, controlledFetch(all, requests));
      assert(result);
      assert.equal(result.fetchedCount, fixture.committed.length + 1, "second request overlaps the last verified warm-up bar");
      assert.equal(result.revisionsAdded, fixture.committed.length);
      assert.equal(result.quality.status, "current");
      assert.equal(result.quality.lastVerifiedCloseTimeMs, last.closeTimeMs);
      assert.equal(result.nextOpenTimeMs, null);
      assert.equal(requests.length, 2);
      assert.equal(Number(requests[1].searchParams.get("startTime")), FIRST_OPEN_MS - HOUR_MS);

      const { candles, zones } = await snapshots(baseUrl);
      assert.equal(candles.candles.length, WARMUP_HOURS + fixture.committed.length);
      assert.equal(candles.preview, null);
      assert.deepEqual(candles.candles.map((candle) => candle.openTimeMs), all.map((candle) => candle.openTimeMs));
      assert.deepEqual(candles.candles.map(({ open, high, low, close, baseVolume }) =>
        ({ open, high, low, close, baseVolume })),
      all.map(({ open, high, low, close, baseVolume }) => ({ open, high, low, close, baseVolume })));
      assert(candles.candles.every((candle) => candle.closed && candle.revision === 1 && candle.source === "rest"));
      assert(candles.candles.every((candle) => candle.venue === "BINANCE_SPOT" && candle.symbol === "BTCUSDT" && candle.interval === "1h"));
      assert.equal(candles.quality.status, "current");
      assert.equal(candles.quality.lastVerifiedCloseTimeMs, last.closeTimeMs);
      assert.equal(zones.projection.status, "ready");
      assert.equal(zones.projection.generation, 1);
      assert.deepEqual(zones.projection.events.map(expectedShape), fixture.expectedEvents.map(expectedShape));
      assert.deepEqual(zones.projection.events.map((event) => event.eventOrdinal),
        fixture.expectedEvents.map((_, index) => index + 1));
      assert(zones.projection.events.every((event) => event.sourceRevision === 1
        && event.sourceOpenTimeMs === event.effectiveCloseTimeMs - HOUR_MS + 1));
      assert(zones.projection.events.every((event) => event.effectiveCloseTimeMs > event.identity.pivotOpenTimeMs));
      assert.equal(db.prepare("SELECT COUNT(*) AS count FROM candle_revisions").get()?.count, all.length);
    }));
  }
});

class FakeSocket extends EventEmitter implements StreamSocket {
  close(): void { this.emit("close"); }
  message(value: string): void { this.emit("message", value); }
}

test("third right-hand bar stays preview-only until REST confirms its close", async () => {
  const pending = zoneGoldenFixtures.find((fixture) => fixture.id === "unfinished-third-right-shoulder-is-preview-only")!;
  const closed = zoneGoldenFixtures.find((fixture) => fixture.id === "right-shoulder-closed")!;
  const preview = pending.preview;
  assert(preview);
  await withService(async (db, baseUrl, attachPreview) => {
    const requests: URL[] = [];
    const all = await bootstrap(db, pending, requests);
    const last = pending.committed.at(-1)!;
    await syncOnce(db, last.closeTimeMs + 2_001, controlledFetch(all, requests));
    const before = await snapshots(baseUrl);
    assert.deepEqual(before.zones.projection.events, []);
    const revisionsBefore = db.prepare("SELECT COUNT(*) AS count FROM candle_revisions").get()?.count;
    const zoneRowsBefore = db.prepare("SELECT COUNT(*) AS count FROM zone_events").get()?.count;

    const socket = new FakeSocket();
    const clock: CoordinatorClock = {
      now: () => preview.openTimeMs + 1_000,
      random: () => 0.5,
      setTimeout: () => 1 as unknown as ReturnType<typeof setTimeout>,
      clearTimeout: () => {},
    };
    const coordinator = new MarketDataCoordinator(db, { connect: () => socket,
      clock, fetchImpl: controlledFetch(all, requests), log: () => {} });
    attachPreview(() => coordinator.preview);
    coordinator.start();
    try {
      socket.message(JSON.stringify({ e: "kline", E: preview.openTimeMs + 1_000, s: "BTCUSDT", k: {
        t: preview.openTimeMs, T: preview.closeTimeMs, s: "BTCUSDT", i: "1h", x: false,
        o: preview.open, h: preview.high, l: preview.low, c: preview.close, v: preview.baseVolume,
      } }));
      const provisional = await snapshots(baseUrl);
      assert.equal(provisional.candles.preview?.openTimeMs, preview.openTimeMs);
      assert.equal(provisional.candles.preview?.closed, false);
      assert.equal(provisional.candles.preview?.source, "websocket");
      assert.equal(provisional.candles.candles.length, WARMUP_HOURS + pending.committed.length);
      assert.deepEqual(provisional.zones.projection.events, []);
      assert.equal(provisional.candles.lastEventSequence, before.candles.lastEventSequence);
      assert.equal(db.prepare("SELECT COUNT(*) AS count FROM candle_revisions").get()?.count, revisionsBefore);
      assert.equal(db.prepare("SELECT COUNT(*) AS count FROM zone_events").get()?.count, zoneRowsBefore);
      socket.message(JSON.stringify({ e: "kline", E: preview.closeTimeMs + 1, s: "BTCUSDT", k: {
        t: preview.openTimeMs, T: preview.closeTimeMs, s: "BTCUSDT", i: "1h", x: true,
        o: preview.open, h: preview.high, l: preview.low, c: preview.close, v: preview.baseVolume,
      } }));
      assert.equal((await snapshots(baseUrl)).candles.preview, null);
      assert.equal(db.prepare("SELECT COUNT(*) AS count FROM candle_revisions").get()?.count, revisionsBefore,
        "the close hint alone cannot commit the candle");
    } finally { await coordinator.stop(); }

    const authoritative = closed.committed.at(-1)!;
    const verified = await syncOnce(db, authoritative.closeTimeMs + 2_001,
      controlledFetch([...all, authoritative], requests));
    assert.equal(verified?.revisionsAdded, 1);
    const after = await snapshots(baseUrl);
    assert.equal(after.candles.preview, null);
    assert.equal(after.candles.candles.length, WARMUP_HOURS + closed.committed.length);
    assert.deepEqual(after.zones.projection.events.map(expectedShape), closed.expectedEvents.map(expectedShape));
    assert.equal(after.zones.projection.events[0]?.effectiveCloseTimeMs, authoritative.closeTimeMs);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM candle_revisions").get()?.count, Number(revisionsBefore) + 1);
  });
});

test("missing third right-hand hour holds watermark and prevents later zone publication", async () => {
  const fixture = zoneGoldenFixtures.find((item) => item.id === "support-lifecycle")!;
  await withService(async (db, baseUrl) => {
    const requests: URL[] = [];
    await bootstrap(db, fixture, requests);
    const missing = fixture.committed[23];
    const available = [...warmupCandles(), ...fixture.committed.filter((candle) => candle.openTimeMs !== missing.openTimeMs)];
    const last = fixture.committed.at(-1)!;
    const result = await syncOnce(db, last.closeTimeMs + 2_001, controlledFetch(available, requests));
    assert(result);
    assert.equal(result.quality.status, "gap");
    assert.equal(result.quality.missingFromOpenTimeMs, missing.openTimeMs);
    assert.equal(result.quality.lastVerifiedCloseTimeMs, missing.openTimeMs - 1);
    const { candles, zones } = await snapshots(baseUrl);
    assert.equal(candles.quality.status, "gap");
    assert.equal(candles.quality.lastVerifiedCloseTimeMs, missing.openTimeMs - 1);
    assert(candles.candles.some((candle) => candle.openTimeMs > missing.openTimeMs),
      "later valid bars may be stored but cannot pass the verified watermark");
    assert.deepEqual(zones.projection.events, []);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM zone_events").get()?.count, 0);
  });
});
