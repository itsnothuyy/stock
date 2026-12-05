import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { zoneGoldenFixtures } from "../fixtures/zone-golden.ts";
import { evaluateZoneSeries } from "../src/analysis/zone-rule.ts";
import type { ClosedCandle, ZoneEvent } from "../src/analysis/types.ts";
import { syncOnce } from "../src/service/market-data/sync-once.ts";
import { readZoneProjection, refreshZoneProjection } from "../src/service/projection/zone-projection.ts";
import { appendCandleRevision, getCurrentCandle } from "../src/service/storage/candle-store.ts";
import { setSeriesQuality } from "../src/service/storage/series-quality.ts";
import { openDatabase } from "../src/service/storage/sqlite.ts";

const HOUR_MS = 3_600_000;
const fixture = zoneGoldenFixtures.find((item) => item.id === "support-lifecycle")!;
const EPOCH = fixture.committed[0]!.openTimeMs - 400 * HOUR_MS;

function flat(index: number): ClosedCandle {
  const openTimeMs = EPOCH + index * HOUR_MS;
  return {
    venue: "BINANCE_SPOT", symbol: "BTCUSDT", interval: "1h",
    openTimeMs, closeTimeMs: openTimeMs + HOUR_MS - 1,
    open: "40000", high: "40002", low: "39998", close: "40000", baseVolume: "10",
    closed: true, revision: 1,
  };
}

function stored(db: DatabaseSync, candle: ClosedCandle): void {
  appendCandleRevision(db, {
    ...candle, source: "rest", observedAtMs: candle.closeTimeMs + 1,
    sourceHash: createHash("sha256").update(JSON.stringify(candle)).digest("hex"),
  });
}

function seed(db: DatabaseSync, candles: ClosedCandle[]): void {
  for (const candle of candles) stored(db, candle);
}

function verifiedThrough(db: DatabaseSync, candle: ClosedCandle, status: "current" | "gap" = "current"): void {
  setSeriesQuality(db, { status, lastVerifiedCloseTimeMs: candle.closeTimeMs,
    missingFromOpenTimeMs: null, missingToOpenTimeMs: null, reason: null, updatedAtMs: candle.closeTimeMs + 1 });
}

function withDatabase(run: (db: DatabaseSync, path: string) => void | Promise<void>): Promise<void> {
  const directory = mkdtempSync(join(tmpdir(), "atlas-projection-test-"));
  const path = join(directory, "atlas.sqlite");
  const db = openDatabase(path);
  return Promise.resolve().then(() => run(db, path)).finally(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
}

function plain(event: ZoneEvent): ZoneEvent {
  return {
    identity: event.identity, action: event.action,
    effectiveCloseTimeMs: event.effectiveCloseTimeMs, lower: event.lower, upper: event.upper,
  };
}

test("projection waits for 400 verified closes, then restores approved events and 256-close checkpoints", async () => {
  await withDatabase((db, path) => {
    const first399 = Array.from({ length: 399 }, (_, index) => flat(index));
    seed(db, first399);
    verifiedThrough(db, first399.at(-1)!);
    assert.equal(refreshZoneProjection(db, first399.at(-1)!.closeTimeMs + 1).status, "warming");
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM projection_heads").get()?.count, 0);

    stored(db, flat(399));
    verifiedThrough(db, flat(399));
    const initial = refreshZoneProjection(db, flat(399).closeTimeMs + 1);
    assert.equal(initial.status, "ready");
    assert.equal(initial.processedBars, 400);
    assert.deepEqual(initial.events, []);
    assert.deepEqual(db.prepare("SELECT last_processed_close_time_ms AS closeTime FROM analysis_checkpoints").all().map((row) => row.closeTime),
      [flat(255).closeTimeMs]);

    seed(db, fixture.committed);
    verifiedThrough(db, fixture.committed.at(-1)!);
    assert.equal(readZoneProjection(db).status, "rebuilding", "a projection behind verified candles is not current");
    const withEvents = refreshZoneProjection(db, fixture.committed.at(-1)!.closeTimeMs + 1);
    assert.equal(withEvents.processedBars, 427);
    assert.deepEqual(withEvents.events.map(plain), fixture.expectedEvents);
    assert(withEvents.events.every((event) => event.sourceRevision === 1 && event.sourceOpenTimeMs === event.effectiveCloseTimeMs - HOUR_MS + 1));
    assert.equal(new Set(withEvents.events.map((event) => event.eventKey)).size, withEvents.events.length);

    const tail = Array.from({ length: 85 }, (_, index) => flat(427 + index));
    seed(db, tail);
    verifiedThrough(db, tail.at(-1)!);
    const final = refreshZoneProjection(db, tail.at(-1)!.closeTimeMs + 1);
    assert.equal(final.processedBars, 512);
    assert.deepEqual(final.events.map(plain), evaluateZoneSeries([...Array.from({ length: 400 }, (_, index) => flat(index)),
      ...fixture.committed, ...tail]).events);
    assert.deepEqual(db.prepare("SELECT last_processed_close_time_ms AS closeTime FROM analysis_checkpoints ORDER BY closeTime").all().map((row) => row.closeTime),
      [flat(255).closeTimeMs, flat(511).closeTimeMs]);
    const progress = db.prepare("SELECT state_json AS stateJson, input_fingerprint AS fingerprint FROM projection_progress").get() as {
      stateJson: string; fingerprint: string;
    };
    const checkpoint = db.prepare("SELECT state_json AS stateJson, input_fingerprint AS fingerprint FROM analysis_checkpoints ORDER BY last_processed_close_time_ms DESC LIMIT 1").get() as {
      stateJson: string; fingerprint: string;
    };
    const state = JSON.parse(progress.stateJson) as { history: ClosedCandle[]; processedBars: number; liveZones: unknown[] };
    assert.equal(state.history.length, 20);
    assert.equal(state.history.at(-1)?.revision, 1);
    assert.equal(state.processedBars, 512);
    assert.deepEqual(checkpoint, progress);
    assert.deepEqual(refreshZoneProjection(db, tail.at(-1)!.closeTimeMs + 2), final);

    const child = spawnSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", `
      import { openDatabase } from './src/service/storage/sqlite.ts';
      import { refreshZoneProjection } from './src/service/projection/zone-projection.ts';
      import { getCurrentCandle } from './src/service/storage/candle-store.ts';
      const db = openDatabase(process.argv[1]);
      const projection = refreshZoneProjection(db, ${tail.at(-1)!.closeTimeMs + 3});
      const candle = getCurrentCandle(db, { venue: 'BINANCE_SPOT', symbol: 'BTCUSDT', interval: '1h', openTimeMs: ${fixture.committed[20]!.openTimeMs} });
      db.close();
      process.stdout.write(JSON.stringify({ projection, candle }));
    `, path], { cwd: process.cwd(), encoding: "utf8" });
    assert.equal(child.status, 0, child.stderr);
    const restored = JSON.parse(child.stdout) as { projection: typeof final; candle: ClosedCandle };
    assert.deepEqual(restored.projection, final);
    assert.equal(restored.candle.revision, 1);
    assert.equal(restored.candle.openTimeMs, fixture.committed[20]!.openTimeMs);
  });
});

test("a gap blocks initial projection and does not analyze stored later candles", async () => {
  await withDatabase((db) => {
    seed(db, Array.from({ length: 401 }, (_, index) => flat(index)).filter((_, index) => index !== 200));
    verifiedThrough(db, flat(199), "gap");
    assert.equal(refreshZoneProjection(db, flat(400).closeTimeMs + 1).status, "warming");
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM analysis_checkpoints").get()?.count, 0);
    verifiedThrough(db, flat(400), "gap");
    assert.equal(refreshZoneProjection(db, flat(400).closeTimeMs + 2).status, "warming");
    stored(db, flat(200));
    verifiedThrough(db, flat(400));
    assert.equal(refreshZoneProjection(db, flat(400).closeTimeMs + 3).processedBars, 401);
  });
});

test("a failed projection transaction leaves no generation, checkpoint, event, or progress", async () => {
  await withDatabase((db) => {
    seed(db, [...Array.from({ length: 400 }, (_, index) => flat(index)), ...fixture.committed]);
    verifiedThrough(db, fixture.committed.at(-1)!);
    db.exec(`CREATE TRIGGER fail_progress BEFORE INSERT ON projection_progress
      BEGIN SELECT RAISE(ABORT, 'forced projection failure'); END`);
    assert.throws(() => refreshZoneProjection(db, fixture.committed.at(-1)!.closeTimeMs + 1), /forced projection failure/);
    assert.equal(db.isTransaction, false);
    for (const table of ["projection_generations", "projection_heads", "projection_progress", "analysis_checkpoints", "zone_events"]) {
      assert.equal(db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get()?.count, 0, table);
    }
    db.exec("DROP TRIGGER fail_progress");
    assert.equal(refreshZoneProjection(db, fixture.committed.at(-1)!.closeTimeMs + 2).events.length, fixture.expectedEvents.length);
  });
});

test("a failed append batch keeps the previous committed projection and can be retried", async () => {
  await withDatabase((db) => {
    seed(db, Array.from({ length: 400 }, (_, index) => flat(index)));
    verifiedThrough(db, flat(399));
    const baseline = refreshZoneProjection(db, flat(399).closeTimeMs + 1);
    const suffix = [...fixture.committed, ...Array.from({ length: 85 }, (_, index) => flat(427 + index))];
    seed(db, suffix);
    verifiedThrough(db, suffix.at(-1)!);
    db.exec(`CREATE TRIGGER fail_second_checkpoint BEFORE INSERT ON analysis_checkpoints
      WHEN NEW.last_processed_close_time_ms = ${flat(511).closeTimeMs}
      BEGIN SELECT RAISE(ABORT, 'forced checkpoint failure'); END`);
    assert.throws(() => refreshZoneProjection(db, suffix.at(-1)!.closeTimeMs + 1), /forced checkpoint failure/);
    assert.equal(readZoneProjection(db).status, "rebuilding");
    assert.deepEqual(readZoneProjection(db).events, []);
    assert.equal(db.prepare("SELECT processed_bars AS processedBars FROM projection_progress").get()?.processedBars,
      baseline.processedBars);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM zone_events").get()?.count, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM analysis_checkpoints").get()?.count, 1);
    db.exec("DROP TRIGGER fail_second_checkpoint");
    const retried = refreshZoneProjection(db, suffix.at(-1)!.closeTimeMs + 2);
    assert.equal(retried.processedBars, 512);
    assert(retried.events.length >= fixture.expectedEvents.length);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM analysis_checkpoints").get()?.count, 2);
  });
});

test("a changed processed revision hides the old projection until task 3.3 replay", async () => {
  await withDatabase((db) => {
    seed(db, [...Array.from({ length: 400 }, (_, index) => flat(index)), ...fixture.committed]);
    verifiedThrough(db, fixture.committed.at(-1)!);
    const before = refreshZoneProjection(db, fixture.committed.at(-1)!.closeTimeMs + 1);
    assert.equal(before.status, "ready");
    const corrected = { ...fixture.committed[20]!, low: "39993" };
    stored(db, corrected);
    assert.equal(getCurrentCandle(db, corrected)?.revision, 2);
    const after = refreshZoneProjection(db, fixture.committed.at(-1)!.closeTimeMs + 2);
    assert.equal(after.status, "rebuilding");
    assert.deepEqual(after.events, []);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM zone_events").get()?.count, before.events.length);
    assert.equal(db.prepare("SELECT current_generation AS generation FROM projection_heads").get()?.generation, 1);
    stored(db, flat(427));
    verifiedThrough(db, flat(427));
    assert.equal(refreshZoneProjection(db, flat(427).closeTimeMs + 1).processedBars, before.processedBars);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM event_log").get()?.count, 0);
  });
});

test("one-shot controlled REST sync projects its 400 verified closes without a stream", async () => {
  await withDatabase(async (db) => {
    const nowMs = EPOCH + 400 * HOUR_MS + 2_000;
    const result = await syncOnce(db, nowMs, async (url) => {
      const from = Number(url.searchParams.get("startTime"));
      const end = Number(url.searchParams.get("endTime"));
      const rows = [];
      for (let open = from; open <= end; open += HOUR_MS) {
        rows.push([open, "40000", "40002", "39998", "40000", "10", open + HOUR_MS - 1,
          "1000", 10, "5", "500", "0"]);
      }
      return new Response(JSON.stringify(rows));
    });
    assert.equal(result?.validatedOpenTimeMs.length, 400);
    assert.equal(readZoneProjection(db).status, "ready");
    assert.equal(readZoneProjection(db).processedBars, 400);
  });
});
