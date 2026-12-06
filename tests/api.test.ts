import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createAtlasHttpServer, type AtlasHttpServer } from "../src/service/api/http-server.ts";
import type { Preview } from "../src/service/api/snapshots.ts";
import { refreshZoneProjection } from "../src/service/projection/zone-projection.ts";
import { appendCandleRevision } from "../src/service/storage/candle-store.ts";
import { lastEventSequence } from "../src/service/storage/event-log.ts";
import { setSeriesQuality } from "../src/service/storage/series-quality.ts";
import { openDatabase } from "../src/service/storage/sqlite.ts";

const HOUR_MS = 3_600_000;
const BASE = Date.UTC(2024, 0, 1);

function addCandle(database: DatabaseSync, index: number, close = "100"): void {
  const openTimeMs = BASE + index * HOUR_MS;
  appendCandleRevision(database, {
    venue: "BINANCE_SPOT", symbol: "BTCUSDT", interval: "1h", openTimeMs,
    closeTimeMs: openTimeMs + HOUR_MS - 1,
    open: "100", high: "102", low: "98", close, baseVolume: "10",
    closed: true, source: "rest", observedAtMs: openTimeMs + HOUR_MS,
    sourceHash: `controlled-${index}-${close}`,
  });
}

function verifyThrough(database: DatabaseSync, index: number): void {
  const closeTimeMs = BASE + (index + 1) * HOUR_MS - 1;
  setSeriesQuality(database, {
    status: "current", lastVerifiedCloseTimeMs: closeTimeMs,
    missingFromOpenTimeMs: null, missingToOpenTimeMs: null, reason: null,
    updatedAtMs: closeTimeMs + 1,
  });
}

async function start(database: DatabaseSync, getPreview?: () => Preview | null): Promise<{ http: AtlasHttpServer; baseUrl: string }> {
  const http = createAtlasHttpServer(database, getPreview);
  await new Promise<void>((resolve, reject) => {
    http.server.once("error", reject);
    http.server.listen(0, "127.0.0.1", resolve);
  });
  const port = (http.server.address() as AddressInfo).port;
  return { http, baseUrl: `http://127.0.0.1:${port}` };
}

async function stop(http: AtlasHttpServer): Promise<void> {
  http.events.closeAll();
  await new Promise<void>((resolve, reject) => http.server.close((error) => error ? reject(error) : resolve()));
}

async function withDatabase(run: (db: DatabaseSync, path: string) => Promise<void>): Promise<void> {
  const directory = mkdtempSync(join(tmpdir(), "atlas-api-test-"));
  const path = join(directory, "atlas.sqlite");
  const database = openDatabase(path);
  try { await run(database, path); }
  finally { database.close(); rmSync(directory, { recursive: true, force: true }); }
}

async function getJson(url: string): Promise<{ status: number; body: any; headers: Headers }> {
  const response = await fetch(url);
  return { status: response.status, body: await response.json(), headers: response.headers };
}

function nextFrame(reader: ReadableStreamDefaultReader<Uint8Array>): () => Promise<string> {
  const decoder = new TextDecoder();
  let buffer = "";
  return async () => {
    while (true) {
      const boundary = buffer.indexOf("\n\n");
      if (boundary !== -1) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        if (!frame.startsWith(":")) return frame;
        continue;
      }
      const chunk = await reader.read();
      if (chunk.done) throw new Error("SSE ended before the expected event");
      buffer += decoder.decode(chunk.value, { stream: true });
    }
  };
}

test("versioned candle snapshots page current revisions and keep preview separate", async () => {
  await withDatabase(async (db) => {
    for (let index = 0; index < 4; index += 1) addCandle(db, index);
    verifyThrough(db, 3);
    const preview: Preview = { kind: "preview", openTimeMs: BASE + 4 * HOUR_MS,
      eventTimeMs: BASE + 4 * HOUR_MS + 5_000,
      open: "100", high: "101", low: "99", close: "101", baseVolume: "2" };
    const { http, baseUrl } = await start(db, () => preview);
    try {
      const first = await getJson(`${baseUrl}/api/candles?limit=2`);
      assert.equal(first.status, 200);
      assert.equal(first.body.apiVersion, 1);
      assert.deepEqual([first.body.venue, first.body.symbol, first.body.interval], ["BINANCE_SPOT", "BTCUSDT", "1h"]);
      assert.deepEqual(first.body.candles.map((candle: { openTimeMs: number }) => candle.openTimeMs),
        [BASE + 2 * HOUR_MS, BASE + 3 * HOUR_MS]);
      assert(first.body.candles.every((candle: { closed: boolean; source: string; revision: number }) =>
        candle.closed && candle.source === "rest" && candle.revision === 1));
      assert.equal(first.body.nextBeforeOpenTimeMs, BASE + HOUR_MS);
      assert.equal(first.body.lastEventSequence, lastEventSequence(db));
      assert.equal(first.body.preview.closed, false);
      assert.equal(first.body.preview.source, "websocket");
      assert.equal(first.body.preview.openTimeMs, BASE + 4 * HOUR_MS);
      const unchangedSequence = lastEventSequence(db);
      verifyThrough(db, 3);
      assert.equal(lastEventSequence(db), unchangedSequence, "timestamp-only quality refresh has no new notification");
      assert.equal(db.prepare("SELECT COUNT(*) AS count FROM candles").get()?.count, 4);
      assert.equal(db.prepare("SELECT COUNT(*) AS count FROM event_log WHERE event_type = 'candle.preview'").get()?.count, 0);

      const older = await getJson(`${baseUrl}/api/candles?to=${first.body.nextBeforeOpenTimeMs}&limit=2`);
      assert.deepEqual(older.body.candles.map((candle: { openTimeMs: number }) => candle.openTimeMs),
        [BASE, BASE + HOUR_MS]);
      assert.equal(older.body.nextBeforeOpenTimeMs, null);
      assert.equal((await getJson(`${baseUrl}/api/candles?from=${BASE + HOUR_MS}&to=${BASE + 2 * HOUR_MS}`)).body.candles.length, 2);
      for (const suffix of ["?from=1", "?limit=1001", "?limit=0", "?symbol=ETHUSDT", "?from=10&from=20", "?unexpected=1"]) {
        assert.equal((await getJson(`${baseUrl}/api/candles${suffix}`)).status, 400, suffix);
      }
      assert.equal((await getJson(`${baseUrl}/api/zones?venue=WRONG`)).status, 400);
      const write = await fetch(`${baseUrl}/api/candles`, { method: "POST" });
      assert.equal(write.status, 405);
      assert.equal(first.headers.get("access-control-allow-origin"), null);
    } finally { await stop(http); }
  });
});

test("zone snapshots withhold old events during rebuilding and expose only the replacement generation", async () => {
  await withDatabase(async (db) => {
    for (let index = 0; index < 400; index += 1) addCandle(db, index);
    verifyThrough(db, 399);
    const { http, baseUrl } = await start(db);
    try {
      const warming = (await getJson(`${baseUrl}/api/zones`)).body;
      assert.equal(warming.projection.status, "warming");
      assert.deepEqual(warming.projection.events, []);
      refreshZoneProjection(db, BASE + 400 * HOUR_MS);
      const ready = (await getJson(`${baseUrl}/api/zones`)).body;
      assert.equal(ready.projection.status, "ready");
      assert.equal(ready.projection.generation, 1);
      assert.equal(ready.lastEventSequence, lastEventSequence(db));
      addCandle(db, 300, "101");
      const rebuilding = (await getJson(`${baseUrl}/api/zones`)).body;
      assert.equal(rebuilding.projection.status, "rebuilding");
      assert.deepEqual(rebuilding.projection.events, []);
      assert.equal(rebuilding.projection.generation, 1);
      refreshZoneProjection(db, BASE + 400 * HOUR_MS + 1);
      const replaced = (await getJson(`${baseUrl}/api/zones`)).body;
      assert.equal(replaced.projection.status, "ready");
      assert.equal(replaced.projection.generation, 2);
      assert.equal(db.prepare("SELECT COUNT(*) AS count FROM event_log WHERE event_type = 'projection.rebuilt'").get()?.count, 1);
    } finally { await stop(http); }
  });
});

test("SSE replays durable events after a cursor and restart but never persists a preview", async () => {
  await withDatabase(async (db, path) => {
    addCandle(db, 0);
    verifyThrough(db, 0);
    const firstServer = await start(db);
    const initial = await fetch(`${firstServer.baseUrl}/api/events?after=0`, { signal: AbortSignal.timeout(5_000) });
    assert.equal(initial.status, 200);
    assert.match(initial.headers.get("content-type") ?? "", /text\/event-stream/);
    const initialReader = initial.body!.getReader();
    const firstFrame = nextFrame(initialReader);
    const committed = await firstFrame();
    const quality = await firstFrame();
    assert.match(committed, /^id: 1\nevent: bar\.committed\n/);
    assert.match(quality, /^id: 2\nevent: quality\.changed\n/);
    await initialReader.cancel();
    await stop(firstServer.http);

    const reopened = openDatabase(path);
    try {
      addCandle(reopened, 1);
      const secondServer = await start(reopened);
      try {
        const resumed = await fetch(`${secondServer.baseUrl}/api/events?after=0`, {
          headers: { "Last-Event-ID": "2" }, signal: AbortSignal.timeout(5_000),
        });
        const resumedReader = resumed.body!.getReader();
        const read = nextFrame(resumedReader);
        assert.match(await read(), /^id: 3\nevent: bar\.committed\n/);
        await resumedReader.cancel();
        const latest = lastEventSequence(reopened);
        const live = await fetch(`${secondServer.baseUrl}/api/events?after=${latest}`, { signal: AbortSignal.timeout(5_000) });
        const liveReader = live.body!.getReader();
        const readLive = nextFrame(liveReader);
        secondServer.http.events.publishPreview({ kind: "preview", openTimeMs: BASE + 2 * HOUR_MS,
          eventTimeMs: BASE + 2 * HOUR_MS + 1, open: "100", high: "101", low: "99", close: "100", baseVolume: "0" });
        const preview = await readLive();
        assert.match(preview, /^event: candle\.preview\n/);
        assert.doesNotMatch(preview, /^id:/m);
        assert.equal(lastEventSequence(reopened), latest);
        addCandle(reopened, 2);
        assert.match(await readLive(), new RegExp(`^id: ${latest + 1}\\nevent: bar\\.committed\\n`));
        await liveReader.cancel();
        assert.equal((await getJson(`${secondServer.baseUrl}/api/events?after=999999999`)).status, 400);
      } finally { await stop(secondServer.http); }
    } finally { reopened.close(); }
  });
});

test("failed notification writes roll back their candle, quality, or projection state", async () => {
  await withDatabase(async (db) => {
    db.exec(`CREATE TRIGGER fail_bar_event BEFORE INSERT ON event_log
      WHEN NEW.event_type = 'bar.committed' BEGIN SELECT RAISE(ABORT, 'forced bar event failure'); END`);
    assert.throws(() => addCandle(db, 0), /forced bar event failure/);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM candles").get()?.count, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM candle_revisions").get()?.count, 0);
    db.exec("DROP TRIGGER fail_bar_event");
    for (let index = 0; index < 400; index += 1) addCandle(db, index);

    db.exec(`CREATE TRIGGER fail_quality_event BEFORE INSERT ON event_log
      WHEN NEW.event_type = 'quality.changed' BEGIN SELECT RAISE(ABORT, 'forced quality event failure'); END`);
    assert.throws(() => verifyThrough(db, 399), /forced quality event failure/);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM series_quality").get()?.count, 0);
    db.exec("DROP TRIGGER fail_quality_event");
    verifyThrough(db, 399);

    db.exec(`CREATE TRIGGER fail_projection_event BEFORE INSERT ON event_log
      WHEN NEW.event_type = 'projection.updated' BEGIN SELECT RAISE(ABORT, 'forced projection event failure'); END`);
    assert.throws(() => refreshZoneProjection(db, BASE + 400 * HOUR_MS), /forced projection event failure/);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM projection_heads").get()?.count, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM projection_progress").get()?.count, 0);
    db.exec("DROP TRIGGER fail_projection_event");
    assert.equal(refreshZoneProjection(db, BASE + 400 * HOUR_MS).status, "ready");
  });
});
