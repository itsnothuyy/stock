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
import { appendCandleRevision, getCurrentCandle, listCandleRevisions } from "../src/service/storage/candle-store.ts";
import { getSeriesQuality, setSeriesQuality } from "../src/service/storage/series-quality.ts";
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

test("a correction that removes a zone publishes an explicit empty replacement and retains audit history", async () => {
  await withDatabase((db) => {
    seed(db, [...Array.from({ length: 400 }, (_, index) => flat(index)), ...fixture.committed]);
    verifiedThrough(db, fixture.committed.at(-1)!);
    const before = refreshZoneProjection(db, fixture.committed.at(-1)!.closeTimeMs + 1);
    assert.equal(before.status, "ready");
    assert.deepEqual(before.events.slice(0, 4).map(plain), fixture.expectedEvents);
    // Independent fixture reasoning: equal lows at bars 19 and 20 remove the strict pivot.
    // With no pivot, the four previously published lifecycle events must disappear.
    const corrected = { ...fixture.committed[19]!, low: "39994" };
    stored(db, corrected);
    assert.equal(getCurrentCandle(db, corrected)?.revision, 2);
    assert.deepEqual(listCandleRevisions(db, corrected).map((row) => row.revision), [1, 2]);
    assert.equal(readZoneProjection(db).status, "rebuilding", "revision write hides old events before replay");
    assert.deepEqual(readZoneProjection(db).events, []);
    assert.equal(db.prepare("SELECT current_generation AS generation FROM projection_heads").get()?.generation, 1);
    const after = refreshZoneProjection(db, fixture.committed.at(-1)!.closeTimeMs + 2);
    assert.equal(after.status, "ready");
    assert.equal(after.generation, 2);
    assert.deepEqual(after.events.map(plain), []);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM zone_events WHERE generation = 1").get()?.count, before.events.length);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM zone_events WHERE generation = 2").get()?.count, 0);
    assert.equal(db.prepare("SELECT superseded_at_ms AS at FROM projection_generations WHERE generation = 1").get()?.at,
      fixture.committed.at(-1)!.closeTimeMs + 2);
    const log = db.prepare("SELECT sequence, event_type AS type, payload_json AS payload FROM event_log WHERE event_type = 'projection.rebuilt'").get() as {
      sequence: number; type: string; payload: string;
    };
    assert(log.sequence > 0);
    assert.equal(log.type, "projection.rebuilt");
    assert.deepEqual(JSON.parse(log.payload), {
      venue: "BINANCE_SPOT", symbol: "BTCUSDT", interval: "1h", ruleVersion: "structure-pressure-v1",
      previousGeneration: 1, generation: 2,
      lastProcessedCloseTimeMs: fixture.committed.at(-1)!.closeTimeMs,
      replayedFromCloseTimeMs: flat(255).closeTimeMs,
    });
    assert.deepEqual(refreshZoneProjection(db, fixture.committed.at(-1)!.closeTimeMs + 3), after);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM projection_generations").get()?.count, 2);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM event_log WHERE event_type = 'projection.rebuilt'").get()?.count, 1);
  });
});

test("a failed rebuild marker rolls back the candle revision and pointer together", async () => {
  await withDatabase((db) => {
    seed(db, Array.from({ length: 400 }, (_, index) => flat(index)));
    verifiedThrough(db, flat(399));
    refreshZoneProjection(db, flat(399).closeTimeMs + 1);
    db.exec(`CREATE TRIGGER fail_marker BEFORE UPDATE ON projection_progress
      BEGIN SELECT RAISE(ABORT, 'forced marker failure'); END`);
    assert.throws(() => stored(db, { ...flat(300), high: "40003" }), /forced marker failure/);
    assert.equal(db.isTransaction, false);
    assert.deepEqual(listCandleRevisions(db, flat(300)).map((row) => row.revision), [1]);
    assert.equal(getCurrentCandle(db, flat(300))?.revision, 1);
    assert.equal(readZoneProjection(db).status, "ready");
  });
});

test("startup fingerprint check replays a processed revision even if the rebuild marker was lost", async () => {
  await withDatabase((db) => {
    seed(db, Array.from({ length: 400 }, (_, index) => flat(index)));
    verifiedThrough(db, flat(399));
    refreshZoneProjection(db, flat(399).closeTimeMs + 1);
    stored(db, { ...flat(300), high: "40003" });
    // Simulate a legacy file whose progress still says ready after the revision changed.
    db.exec("UPDATE projection_progress SET status = 'ready'");
    const rebuilt = refreshZoneProjection(db, flat(399).closeTimeMs + 2);
    assert.equal(rebuilt.status, "ready");
    assert.equal(rebuilt.generation, 2);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM event_log WHERE event_type = 'projection.rebuilt'").get()?.count, 1);
  });
});

for (const [changedIndex, expectedCheckpoint] of [
  [254, null], [255, null], [256, 255], [510, 255], [511, 255], [512, 511],
] as const) {
  test(`replay chooses the last verified checkpoint before processed bar ${changedIndex + 1}`, async () => {
    await withDatabase((db) => {
      seed(db, Array.from({ length: 600 }, (_, index) => flat(index)));
      verifiedThrough(db, flat(599));
      assert.equal(refreshZoneProjection(db, flat(599).closeTimeMs + 1).generation, 1);
      stored(db, { ...flat(changedIndex), high: "40003" });
      assert.equal(readZoneProjection(db).status, "rebuilding");
      const replayed = refreshZoneProjection(db, flat(599).closeTimeMs + 2);
      assert.equal(replayed.status, "ready");
      assert.equal(replayed.generation, 2);
      assert.equal(replayed.processedBars, 600);
      const log = db.prepare("SELECT payload_json AS payload FROM event_log WHERE event_type = 'projection.rebuilt'").get() as { payload: string };
      assert.equal((JSON.parse(log.payload) as { replayedFromCloseTimeMs: number | null }).replayedFromCloseTimeMs,
        expectedCheckpoint === null ? null : flat(expectedCheckpoint).closeTimeMs);
      assert.deepEqual(db.prepare(`
        SELECT last_processed_close_time_ms AS closeTime FROM analysis_checkpoints
        WHERE generation = 2 ORDER BY closeTime
      `).all().map((row) => row.closeTime), [flat(255).closeTimeMs, flat(511).closeTimeMs]);
      assert.deepEqual(listCandleRevisions(db, flat(changedIndex)).map((row) => row.revision), [1, 2]);
    });
  });
}

test("replay keeps verified prefix events with new keys and attributes the changed source revision", async () => {
  await withDatabase((db) => {
    const tail = Array.from({ length: 94 }, (_, index) => flat(427 + index));
    seed(db, [...Array.from({ length: 400 }, (_, index) => flat(index)), ...fixture.committed, ...tail]);
    verifiedThrough(db, tail.at(-1)!);
    const before = refreshZoneProjection(db, tail.at(-1)!.closeTimeMs + 1);
    assert.deepEqual(before.events.slice(0, 4).map(plain), fixture.expectedEvents);
    stored(db, { ...flat(513), high: "40003" });
    const after = refreshZoneProjection(db, tail.at(-1)!.closeTimeMs + 2);
    assert.equal(after.generation, 2);
    assert.deepEqual(after.events.slice(0, 4).map(plain), fixture.expectedEvents);
    assert.deepEqual(after.events.slice(0, 4).map((event) => event.eventOrdinal), [1, 2, 3, 4]);
    assert(after.events.slice(0, 4).every((event, index) => event.eventKey !== before.events[index]!.eventKey
      && event.sourceRevision === 1));
    const log = db.prepare("SELECT payload_json AS payload FROM event_log WHERE event_type = 'projection.rebuilt'").get() as { payload: string };
    assert.equal((JSON.parse(log.payload) as { replayedFromCloseTimeMs: number }).replayedFromCloseTimeMs,
      flat(511).closeTimeMs);
  });

  await withDatabase((db) => {
    seed(db, [...Array.from({ length: 400 }, (_, index) => flat(index)), ...fixture.committed]);
    verifiedThrough(db, fixture.committed.at(-1)!);
    const before = refreshZoneProjection(db, fixture.committed.at(-1)!.closeTimeMs + 1);
    stored(db, { ...fixture.committed[26]!, low: "39991" });
    const after = refreshZoneProjection(db, fixture.committed.at(-1)!.closeTimeMs + 2);
    assert.deepEqual(after.events.map(plain), fixture.expectedEvents);
    assert.deepEqual(after.events.map((event) => event.sourceRevision), [1, 1, 1, 2]);
    assert.deepEqual(before.events.map((event) => event.sourceRevision), [1, 1, 1, 1]);
  });
});

test("a missing current hour keeps replay rebuilding and records a gap until repaired", async () => {
  await withDatabase((db) => {
    seed(db, Array.from({ length: 450 }, (_, index) => flat(index)));
    verifiedThrough(db, flat(449));
    refreshZoneProjection(db, flat(449).closeTimeMs + 1);
    stored(db, { ...flat(300), high: "40003" });
    db.prepare(`DELETE FROM candles WHERE venue = 'BINANCE_SPOT' AND symbol = 'BTCUSDT'
      AND interval = '1h' AND open_time_ms = ?`).run(flat(310).openTimeMs);
    const held = refreshZoneProjection(db, flat(449).closeTimeMs + 2);
    assert.equal(held.status, "rebuilding");
    assert.equal(getSeriesQuality(db)?.status, "gap");
    assert.equal(getSeriesQuality(db)?.missingFromOpenTimeMs, flat(310).openTimeMs);
    assert.equal(getSeriesQuality(db)?.lastVerifiedCloseTimeMs, flat(309).closeTimeMs);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM projection_generations").get()?.count, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM event_log WHERE event_type = 'projection.rebuilt'").get()?.count, 0);
    db.prepare(`INSERT INTO candles (venue, symbol, interval, open_time_ms, current_revision)
      VALUES ('BINANCE_SPOT', 'BTCUSDT', '1h', ?, 1)`).run(flat(310).openTimeMs);
    verifiedThrough(db, flat(449));
    assert.equal(refreshZoneProjection(db, flat(449).closeTimeMs + 3).generation, 2);
  });
});

for (const [name, trigger] of [
  ["event insert", "CREATE TRIGGER fail_replay BEFORE INSERT ON zone_events WHEN NEW.generation = 2 BEGIN SELECT RAISE(ABORT, 'forced replay event failure'); END"],
  ["head switch", "CREATE TRIGGER fail_replay BEFORE UPDATE ON projection_heads BEGIN SELECT RAISE(ABORT, 'forced replay head failure'); END"],
  ["rebuild log insert", "CREATE TRIGGER fail_replay BEFORE INSERT ON event_log BEGIN SELECT RAISE(ABORT, 'forced replay log failure'); END"],
] as const) {
  test(`a failed replacement ${name} rolls back every new row and survives restart`, async () => {
    await withDatabase((db, path) => {
      seed(db, [...Array.from({ length: 400 }, (_, index) => flat(index)), ...fixture.committed]);
      verifiedThrough(db, fixture.committed.at(-1)!);
      const before = refreshZoneProjection(db, fixture.committed.at(-1)!.closeTimeMs + 1);
      stored(db, { ...fixture.committed[26]!, low: "39991" });
      db.exec(trigger);
      assert.throws(() => refreshZoneProjection(db, fixture.committed.at(-1)!.closeTimeMs + 2), /forced replay/);
      assert.equal(db.isTransaction, false);
      assert.equal(readZoneProjection(db).status, "rebuilding");
      assert.equal(db.prepare("SELECT COUNT(*) AS count FROM projection_generations").get()?.count, 1);
      assert.equal(db.prepare("SELECT COUNT(*) AS count FROM event_log WHERE event_type = 'projection.rebuilt'").get()?.count, 0);
      assert.equal(db.prepare("SELECT current_generation AS generation FROM projection_heads").get()?.generation, 1);
      assert.equal(db.prepare("SELECT COUNT(*) AS count FROM zone_events").get()?.count, before.events.length);
      db.exec("DROP TRIGGER fail_replay");
      const child = spawnSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", `
        import { openDatabase } from './src/service/storage/sqlite.ts';
        import { readZoneProjection, refreshZoneProjection } from './src/service/projection/zone-projection.ts';
        const db = openDatabase(process.argv[1]);
        const before = readZoneProjection(db);
        const after = refreshZoneProjection(db, ${fixture.committed.at(-1)!.closeTimeMs + 3});
        db.close();
        process.stdout.write(JSON.stringify({ before, after }));
      `, path], { cwd: process.cwd(), encoding: "utf8" });
      assert.equal(child.status, 0, child.stderr);
      const recovered = JSON.parse(child.stdout) as { before: { status: string }; after: ReturnType<typeof readZoneProjection> };
      assert.equal(recovered.before.status, "rebuilding");
      assert.equal(recovered.after.generation, 2);
      assert.deepEqual(recovered.after.events.map(plain), fixture.expectedEvents);
      assert.equal(db.prepare("SELECT COUNT(*) AS count FROM event_log WHERE event_type = 'projection.rebuilt'").get()?.count, 1);
      assert.equal(db.prepare("SELECT COUNT(*) AS count FROM projection_generations").get()?.count, 2);
    });
  });
}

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
    const corrected = await syncOnce(db, nowMs + 1_000, async (url) => {
      const from = Number(url.searchParams.get("startTime"));
      const end = Number(url.searchParams.get("endTime"));
      const rows = [];
      for (let open = from; open <= end; open += HOUR_MS) {
        rows.push([open, "40000", "40002", "39998", open === flat(399).openTimeMs ? "40001" : "40000",
          "10", open + HOUR_MS - 1, "1000", 10, "5", "500", "0"]);
      }
      return new Response(JSON.stringify(rows));
    });
    assert.deepEqual(corrected?.revisionChanges.map((change) => change.revision), [2]);
    assert.equal(getCurrentCandle(db, flat(399))?.revision, 2);
    assert.equal(readZoneProjection(db).generation, 2);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM event_log WHERE event_type = 'projection.rebuilt'").get()?.count, 1);
  });
});
