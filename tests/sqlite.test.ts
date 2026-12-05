import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { CandleIdentity } from "../src/analysis/types.ts";
import { appendCandleRevision, getCurrentCandle, listCandleRevisions, type VerifiedCandleInput } from "../src/service/storage/candle-store.ts";
import { SCHEMA_V1, SCHEMA_VERSION } from "../src/service/storage/migrations.ts";
import { openDatabase } from "../src/service/storage/sqlite.ts";

const OPEN_TIME_MS = Date.UTC(2024, 0, 1);
const HOUR_MS = 3_600_000;
const SOURCE_HASH_1 = createHash("sha256").update("controlled-rest-response-1").digest("hex");
const SOURCE_HASH_2 = createHash("sha256").update("controlled-rest-response-2").digest("hex");
const identity: CandleIdentity = {
  venue: "BINANCE_SPOT", symbol: "BTCUSDT", interval: "1h", openTimeMs: OPEN_TIME_MS,
};

function candle(overrides: Partial<VerifiedCandleInput> = {}): VerifiedCandleInput {
  return {
    ...identity,
    closeTimeMs: OPEN_TIME_MS + HOUR_MS - 1,
    open: "100", high: "105", low: "95", close: "100", baseVolume: "10",
    closed: true, source: "rest", observedAtMs: OPEN_TIME_MS + HOUR_MS,
    sourceHash: SOURCE_HASH_1,
    ...overrides,
  };
}

function temporaryPath(): { path: string; cleanup: () => void } {
  const directory = mkdtempSync(join(tmpdir(), "atlas-sqlite-test-"));
  return { path: join(directory, "atlas.sqlite"), cleanup: () => rmSync(directory, { recursive: true, force: true }) };
}

test("migration v2 opens fresh and health-only files, and reopens without changing data", () => {
  for (const healthOnly of [false, true]) {
    const temporary = temporaryPath();
    try {
      if (healthOnly) {
        const old = new DatabaseSync(temporary.path);
        assert.equal(old.prepare("SELECT 1 AS ok").get()?.ok, 1);
        old.close();
      }

      const database = openDatabase(temporary.path);
      assert.equal(database.prepare("PRAGMA user_version").get()?.user_version, SCHEMA_VERSION);
      assert.equal(database.prepare("PRAGMA foreign_keys").get()?.foreign_keys, 1);
      assert.equal(database.prepare("PRAGMA journal_mode").get()?.journal_mode, "wal");
      const tables = database.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name);
      for (const name of ["candle_revisions", "candles", "series_quality", "projection_generations", "projection_heads", "analysis_checkpoints", "event_log", "zone_events", "projection_progress"]) {
        assert(tables.includes(name), `missing ${name}`);
      }
      assert.equal(database.prepare("SELECT COUNT(*) AS count FROM series_quality").get()?.count, 0);
      assert.equal(database.prepare("SELECT COUNT(*) AS count FROM projection_heads").get()?.count, 0);
      appendCandleRevision(database, candle());
      database.close();

      const reopened = openDatabase(temporary.path);
      assert.equal(reopened.prepare("PRAGMA user_version").get()?.user_version, SCHEMA_VERSION);
      assert.equal(getCurrentCandle(reopened, identity)?.revision, 1);
      assert.deepEqual(reopened.prepare("PRAGMA foreign_key_check").all(), []);
      reopened.close();
    } finally {
      temporary.cleanup();
    }
  }
});

test("migration v1 to v2 preserves committed candles, quality, and reserved projection rows", () => {
  const temporary = temporaryPath();
  try {
    const old = new DatabaseSync(temporary.path);
    old.exec("PRAGMA foreign_keys = ON");
    old.exec(SCHEMA_V1);
    old.exec("PRAGMA user_version = 1");
    appendCandleRevision(old, candle());
    old.prepare(`
      INSERT INTO series_quality (venue, symbol, interval, status, last_verified_close_time_ms, updated_at_ms)
      VALUES ('BINANCE_SPOT', 'BTCUSDT', '1h', 'stale', ?, ?)
    `).run(OPEN_TIME_MS + HOUR_MS - 1, OPEN_TIME_MS + HOUR_MS);
    old.prepare(`
      INSERT INTO projection_generations (venue, symbol, interval, rule_version, generation,
        analysis_start_open_time_ms, input_fingerprint, created_at_ms)
      VALUES ('BINANCE_SPOT', 'BTCUSDT', '1h', 'structure-pressure-v1', 1, ?, 'old', ?)
    `).run(OPEN_TIME_MS, OPEN_TIME_MS);
    old.close();

    const migrated = openDatabase(temporary.path);
    assert.equal(migrated.prepare("PRAGMA user_version").get()?.user_version, 2);
    assert.equal(getCurrentCandle(migrated, identity)?.revision, 1);
    assert.equal(migrated.prepare("SELECT status FROM series_quality").get()?.status, "stale");
    assert.equal(migrated.prepare("SELECT input_fingerprint FROM projection_generations").get()?.input_fingerprint, "old");
    assert.deepEqual(migrated.prepare("PRAGMA foreign_key_check").all(), []);
    migrated.close();

    const reopened = openDatabase(temporary.path);
    assert.equal(reopened.prepare("SELECT COUNT(*) AS count FROM candle_revisions").get()?.count, 1);
    assert.equal(reopened.prepare("SELECT COUNT(*) AS count FROM projection_generations").get()?.count, 1);
    reopened.close();
  } finally {
    temporary.cleanup();
  }
});

test("a failed v1 to v2 migration keeps the old schema version and candle", () => {
  const temporary = temporaryPath();
  try {
    const old = new DatabaseSync(temporary.path);
    old.exec("PRAGMA foreign_keys = ON");
    old.exec(SCHEMA_V1);
    old.exec("PRAGMA user_version = 1");
    appendCandleRevision(old, candle());
    old.exec("CREATE TABLE projection_progress (conflicting INTEGER)");
    old.close();

    assert.throws(() => openDatabase(temporary.path), /projection_progress already exists/);
    const unchanged = new DatabaseSync(temporary.path);
    assert.equal(unchanged.prepare("PRAGMA user_version").get()?.user_version, 1);
    assert.equal(getCurrentCandle(unchanged, identity)?.revision, 1);
    assert.equal(unchanged.prepare("SELECT name FROM sqlite_master WHERE name = 'zone_events'").get(), undefined);
    unchanged.close();
  } finally {
    temporary.cleanup();
  }
});

test("a correction retains both revisions and the current pointer survives another process", () => {
  const temporary = temporaryPath();
  try {
    const database = openDatabase(temporary.path);
    const first = appendCandleRevision(database, candle());
    const second = appendCandleRevision(database, candle({ close: "101", sourceHash: SOURCE_HASH_2 }));
    assert.equal(first.revision, 1);
    assert.equal(second.revision, 2);
    appendCandleRevision(database, candle({ openTimeMs: OPEN_TIME_MS + HOUR_MS, closeTimeMs: OPEN_TIME_MS + 2 * HOUR_MS - 1 }));
    assert.equal(getCurrentCandle(database, identity)?.revision, 2);
    assert.deepEqual(listCandleRevisions(database, identity).map((row) => [row.revision, row.close, row.sourceHash]), [
      [1, "100", SOURCE_HASH_1], [2, "101", SOURCE_HASH_2],
    ]);
    assert.deepEqual(database.prepare("PRAGMA foreign_key_check").all(), []);
    database.close();

    const child = spawnSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", `
      import { openDatabase } from './src/service/storage/sqlite.ts';
      import { getCurrentCandle, listCandleRevisions } from './src/service/storage/candle-store.ts';
      const database = openDatabase(process.argv[1]);
      const identity = { venue: 'BINANCE_SPOT', symbol: 'BTCUSDT', interval: '1h', openTimeMs: ${OPEN_TIME_MS} };
      const result = { current: getCurrentCandle(database, identity), revisions: listCandleRevisions(database, identity) };
      database.close();
      process.stdout.write(JSON.stringify(result));
    `, temporary.path], { cwd: process.cwd(), encoding: "utf8" });
    assert.equal(child.status, 0, child.stderr);
    const result = JSON.parse(child.stdout) as { current: { revision: number; close: string }; revisions: Array<{ revision: number }> };
    assert.equal(result.current.revision, 2);
    assert.equal(result.current.close, "101");
    assert.deepEqual(result.revisions.map((row) => row.revision), [1, 2]);
  } finally {
    temporary.cleanup();
  }
});

test("revision history is immutable and database constraints reject duplicate and dangling identities", () => {
  const temporary = temporaryPath();
  try {
    const database = openDatabase(temporary.path);
    appendCandleRevision(database, candle());
    assert.throws(() => database.exec("UPDATE candle_revisions SET close = '99' WHERE revision = 1"), /append-only/);
    assert.throws(() => database.exec("DELETE FROM candle_revisions WHERE revision = 1"), /append-only/);
    assert.throws(() => database.exec("INSERT INTO candle_revisions SELECT * FROM candle_revisions WHERE revision = 1"), /UNIQUE constraint failed/);
    assert.throws(() => database.prepare(`
      INSERT INTO candles (venue, symbol, interval, open_time_ms, current_revision) VALUES (?, ?, ?, ?, 99)
    `).run(identity.venue, identity.symbol, identity.interval, identity.openTimeMs + HOUR_MS), /FOREIGN KEY constraint failed/);
    assert.throws(() => database.prepare(`
      INSERT INTO projection_heads (venue, symbol, interval, rule_version, current_generation)
      VALUES (?, ?, ?, ?, 1)
    `).run(identity.venue, identity.symbol, identity.interval, "structure-pressure-v1"), /FOREIGN KEY constraint failed/);
    assert.throws(() => appendCandleRevision(database, { ...candle(), closed: false } as unknown as VerifiedCandleInput), /Only verified closed candles/);
    assert.throws(() => appendCandleRevision(database, { ...candle(), source: "websocket" } as unknown as VerifiedCandleInput), /Only REST-reconciled candles/);
    assert.equal(getCurrentCandle(database, identity)?.close, "100");
    database.close();
  } finally {
    temporary.cleanup();
  }
});

test("a pointer-write failure rolls back its newly inserted revision", () => {
  const temporary = temporaryPath();
  try {
    const database = openDatabase(temporary.path);
    appendCandleRevision(database, candle());
    database.exec(`CREATE TRIGGER reject_pointer_update BEFORE UPDATE ON candles
      BEGIN SELECT RAISE(ABORT, 'forced pointer failure'); END`);
    assert.throws(() => appendCandleRevision(database, candle({ close: "101", sourceHash: SOURCE_HASH_2 })), /forced pointer failure/);
    assert.equal(database.isTransaction, false);
    assert.equal(getCurrentCandle(database, identity)?.revision, 1);
    assert.deepEqual(listCandleRevisions(database, identity).map((row) => row.revision), [1]);
    database.close();
  } finally {
    temporary.cleanup();
  }
});

test("migration failure rolls back new tables, and a future schema version fails closed", () => {
  const temporary = temporaryPath();
  try {
    const old = new DatabaseSync(temporary.path);
    old.exec("CREATE TABLE series_quality (conflicting INTEGER)");
    old.close();
    assert.throws(() => openDatabase(temporary.path), /series_quality already exists/);
    const afterFailure = new DatabaseSync(temporary.path);
    assert.equal(afterFailure.prepare("PRAGMA user_version").get()?.user_version, 0);
    assert.equal(afterFailure.prepare("SELECT name FROM sqlite_master WHERE name = 'candle_revisions'").get(), undefined);
    afterFailure.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
    afterFailure.close();
    assert.throws(() => openDatabase(temporary.path), new RegExp(`Unsupported SQLite schema version ${SCHEMA_VERSION + 1}`));
  } finally {
    temporary.cleanup();
  }
});

test("event sequences keep increasing after a deletion and reopen", () => {
  const temporary = temporaryPath();
  try {
    const database = openDatabase(temporary.path);
    const insert = database.prepare("INSERT INTO event_log (event_type, payload_json, created_at_ms) VALUES (?, ?, ?)");
    const first = Number(insert.run("bar.committed", "{}", OPEN_TIME_MS).lastInsertRowid);
    insert.run("bar.committed", "{}", OPEN_TIME_MS + HOUR_MS);
    database.exec("DELETE FROM event_log WHERE sequence = 2");
    database.close();

    const reopened = openDatabase(temporary.path);
    const third = Number(reopened.prepare("INSERT INTO event_log (event_type, payload_json, created_at_ms) VALUES (?, ?, ?)").run("quality.changed", "{}", OPEN_TIME_MS + 2 * HOUR_MS).lastInsertRowid);
    assert(third > first + 1);
    reopened.close();
  } finally {
    temporary.cleanup();
  }
});
