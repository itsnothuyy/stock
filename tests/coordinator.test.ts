import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { backfillClosedHours, type BackfillResult } from "../src/service/market-data/backfill.ts";
import type { KlineFetch } from "../src/service/market-data/binance-rest.ts";
import { parseStreamUpdate, type StreamSocket } from "../src/service/market-data/binance-stream.ts";
import { MarketDataCoordinator, type CoordinatorClock } from "../src/service/market-data/coordinator.ts";
import { HOUR_MS } from "../src/service/market-data/kline-validation.ts";
import { isMarketDataEnabled } from "../src/service/market-data/mode.ts";
import { assertServiceStopped, syncOnce } from "../src/service/market-data/sync-once.ts";
import { readZoneProjection, refreshZoneProjection } from "../src/service/projection/zone-projection.ts";
import { getCurrentCandle, listCandleRevisions } from "../src/service/storage/candle-store.ts";
import { getSeriesQuality } from "../src/service/storage/series-quality.ts";
import { openDatabase } from "../src/service/storage/sqlite.ts";

const START = Date.UTC(2024, 0, 1);

function kline(hour: number, close = "101"): unknown[] {
  const open = START + hour * HOUR_MS;
  return [open, "100", "105", "95", close, "10", open + HOUR_MS - 1, "1000", 10, "5", "500", "0"];
}

function identity(hour: number) {
  return { venue: "BINANCE_SPOT" as const, symbol: "BTCUSDT" as const, interval: "1h" as const, openTimeMs: START + hour * HOUR_MS };
}

function stream(hour: number, closed: boolean, eventTimeMs: number, close = "101"): string {
  const open = START + hour * HOUR_MS;
  return JSON.stringify({ e: "kline", E: eventTimeMs, s: "BTCUSDT", k: {
    t: open, T: open + HOUR_MS - 1, s: "BTCUSDT", i: "1h", x: closed,
    o: "100", h: "105", l: "95", c: close, v: "10",
  } });
}

class FakeSocket extends EventEmitter {
  close(): void { this.emit("close"); }
  open(): void { this.emit("open"); }
  message(value: string): void { this.emit("message", value); }
}

class FakeClock implements CoordinatorClock {
  private nextId = 1;
  private timers = new Map<number, { due: number; callback: () => void }>();
  timeMs: number;
  constructor(timeMs: number) { this.timeMs = timeMs; }
  now = (): number => this.timeMs;
  random = (): number => 0.5;
  setTimeout = (callback: () => void, delayMs: number): ReturnType<typeof setTimeout> => {
    const id = this.nextId++;
    this.timers.set(id, { due: this.timeMs + delayMs, callback });
    return id as unknown as ReturnType<typeof setTimeout>;
  };
  clearTimeout = (timer: ReturnType<typeof setTimeout>): void => { this.timers.delete(timer as unknown as number); };
  async advanceTo(target: number, maxTimers = 100): Promise<void> {
    assert(target >= this.timeMs);
    for (let steps = 0; steps < maxTimers; steps += 1) {
      const entry = [...this.timers].sort((a, b) => a[1].due - b[1].due)[0];
      if (!entry || entry[1].due > target) break;
      this.timeMs = Math.max(this.timeMs, entry[1].due);
      this.timers.delete(entry[0]);
      entry[1].callback();
      await this.flush();
    }
    this.timeMs = target;
    await this.flush();
  }
  jumpTo(target: number): void { this.timeMs = target; }
  private async flush(): Promise<void> {
    for (let index = 0; index < 5; index += 1) await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

async function withDatabase(run: (db: DatabaseSync) => Promise<void>): Promise<void> {
  const directory = mkdtempSync(join(tmpdir(), "atlas-stream-test-"));
  const db = openDatabase(join(directory, "atlas.sqlite"));
  try { await run(db); } finally { db.close(); rmSync(directory, { recursive: true, force: true }); }
}

async function seed(db: DatabaseSync, lastHour: number): Promise<void> {
  await backfillClosedHours(db, {
    fromOpenTimeMs: START, throughOpenTimeMs: START + lastHour * HOUR_MS,
    nowMs: START + (lastHour + 1) * HOUR_MS,
    fetchImpl: async () => new Response(JSON.stringify(Array.from({ length: lastHour + 1 }, (_, hour) => kline(hour)))),
  });
}

function feed(calls: URL[], rowForHour: (hour: number) => unknown[] | null = kline): KlineFetch {
  return async (url) => {
    calls.push(url);
    const from = Number(url.searchParams.get("startTime"));
    const end = Number(url.searchParams.get("endTime"));
    const rows: unknown[] = [];
    for (let open = from; open <= end; open += HOUR_MS) {
      const row = rowForHour((open - START) / HOUR_MS);
      if (row) rows.push(row);
    }
    return new Response(JSON.stringify(rows));
  };
}

function setup(db: DatabaseSync, clock: FakeClock, fetchImpl: KlineFetch,
    onBackfill?: (result: BackfillResult) => void,
    onPreview?: (preview: { close: string } | null) => void) {
  const sockets: FakeSocket[] = [];
  const logs: string[] = [];
  const coordinator = new MarketDataCoordinator(db, {
    clock, fetchImpl, onBackfill, onPreview, log: (message) => logs.push(message),
    connect: () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket as StreamSocket;
    },
  });
  coordinator.start();
  return { coordinator, sockets, logs };
}

test("stream parser accepts only the fixed aligned series and valid preview OHLCV", () => {
  assert.equal(parseStreamUpdate(stream(1, false, START + HOUR_MS + 1))?.kind, "preview");
  assert.equal(parseStreamUpdate(stream(1, true, START + 2 * HOUR_MS))?.kind, "close_hint");
  for (const change of [
    (body: any) => { body.s = "ETHUSDT"; },
    (body: any) => { body.k.i = "5m"; },
    (body: any) => { body.k.t += 1; },
    (body: any) => { body.k.T += 1; },
    (body: any) => { body.k.v = "-1"; },
    (body: any) => { body.k.h = "99"; },
    (body: any) => { body.k.x = "false"; },
  ]) {
    const body = JSON.parse(stream(1, false, START + HOUR_MS + 1));
    change(body);
    assert.equal(parseStreamUpdate(JSON.stringify(body)), null);
  }
  assert.equal(parseStreamUpdate("not-json"), null);
});

test("preview is memory-only; close hint waits two seconds and stores REST values", async () => {
  await withDatabase(async (db) => {
    await seed(db, 1);
    const clock = new FakeClock(START + 2 * HOUR_MS + 30_000);
    const calls: URL[] = [];
    const projectedHours: number[] = [];
    const previewUpdates: Array<string | null> = [];
    const { coordinator, sockets } = setup(db, clock, feed(calls), (result) => {
      projectedHours.push(...result.validatedOpenTimeMs);
    }, (preview) => previewUpdates.push(preview?.close ?? null));
    sockets[0].open();
    await clock.advanceTo(clock.now());
    sockets[0].message(stream(2, false, clock.now() + 10, "104"));
    sockets[0].message(stream(2, false, clock.now() + 9, "99"));
    assert.equal(coordinator.preview?.close, "104");
    assert.deepEqual(previewUpdates, ["104"], "older preview is not broadcast");
    assert.equal(getCurrentCandle(db, identity(2)), undefined);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM event_log WHERE event_type = 'candle.preview'").get()?.count, 0);
    await clock.advanceTo(START + 3 * HOUR_MS + 500);
    sockets[0].message(stream(2, true, clock.now(), "104"));
    sockets[0].message(stream(2, true, clock.now(), "104"));
    assert.equal(coordinator.preview, null);
    assert.deepEqual(previewUpdates, ["104", null]);
    assert.equal(coordinator.pending.size, 1);
    await clock.advanceTo(START + 3 * HOUR_MS + 1_999);
    assert.equal(getCurrentCandle(db, identity(2)), undefined);
    await clock.advanceTo(START + 3 * HOUR_MS + 2_000);
    assert.equal(getCurrentCandle(db, identity(2))?.close, "101");
    assert.equal(coordinator.pending.size, 0);
    assert.equal(listCandleRevisions(db, identity(2)).length, 1);
    assert(projectedHours.includes(START + 2 * HOUR_MS));
    assert.equal(calls.filter((url) => Number(url.searchParams.get("startTime")) <= START + 2 * HOUR_MS
      && Number(url.searchParams.get("endTime")) >= START + 2 * HOUR_MS).length, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM projection_heads").get()?.count, 0);
    await coordinator.stop();
  });
});

test("REST error leaves hint pending and a later retry verifies its hour", async () => {
  await withDatabase(async (db) => {
    await seed(db, 1);
    const clock = new FakeClock(START + 2 * HOUR_MS + 30_000);
    let failed = false;
    const calls: URL[] = [];
    const normal = feed(calls);
    const fetchImpl: KlineFetch = async (url, init) => {
      if (Number(url.searchParams.get("endTime")) >= START + 3 * HOUR_MS - 1 && !failed) {
        failed = true;
        return new Response("error", { status: 503 });
      }
      return normal(url, init);
    };
    const { coordinator, sockets } = setup(db, clock, fetchImpl);
    sockets[0].open();
    await clock.advanceTo(clock.now());
    await clock.advanceTo(START + 3 * HOUR_MS + 500);
    sockets[0].message(stream(2, true, clock.now()));
    await clock.advanceTo(START + 3 * HOUR_MS + 2_000);
    assert.equal(coordinator.pending.has(START + 2 * HOUR_MS), true);
    assert.equal(getCurrentCandle(db, identity(2)), undefined);
    assert.equal(getSeriesQuality(db)?.status, "stale");
    await clock.advanceTo(START + 3 * HOUR_MS + 16_999);
    assert.equal(getCurrentCandle(db, identity(2)), undefined);
    await clock.advanceTo(START + 3 * HOUR_MS + 17_000);
    assert.equal(coordinator.pending.size, 0);
    assert.equal(getCurrentCandle(db, identity(2))?.revision, 1);
    await coordinator.stop();
  });
});

test("empty REST response keeps the exact hinted hour pending until a later valid response", async () => {
  await withDatabase(async (db) => {
    await seed(db, 1);
    const clock = new FakeClock(START + 2 * HOUR_MS + 30_000);
    let empty = true;
    const normal = feed([]);
    const fetchImpl: KlineFetch = async (url, init) => {
      if (Number(url.searchParams.get("endTime")) >= START + 3 * HOUR_MS - 1 && empty) {
        empty = false;
        return new Response("[]");
      }
      return normal(url, init);
    };
    const { coordinator, sockets } = setup(db, clock, fetchImpl);
    sockets[0].open();
    await clock.advanceTo(clock.now());
    await clock.advanceTo(START + 3 * HOUR_MS + 2_000);
    sockets[0].message(stream(2, true, clock.now()));
    await clock.advanceTo(clock.now());
    assert.equal(coordinator.pending.has(START + 2 * HOUR_MS), true);
    assert.equal(getSeriesQuality(db)?.status, "gap");
    await clock.advanceTo(clock.now() + 15_000);
    assert.equal(coordinator.pending.size, 0);
    assert.equal(getCurrentCandle(db, identity(2))?.revision, 1);
    await coordinator.stop();
  });
});

test("a hint received during an in-flight backfill waits for the serialized next pass", async () => {
  await withDatabase(async (db) => {
    await seed(db, 1);
    const clock = new FakeClock(START + 2 * HOUR_MS + 30_000);
    let releaseFirst: (() => void) | undefined;
    const firstBlocked = new Promise<void>((resolve) => { releaseFirst = resolve; });
    let active = 0;
    let maximumActive = 0;
    const normal = feed([]);
    const fetchImpl: KlineFetch = async (url, init) => {
      active += 1;
      maximumActive = Math.max(maximumActive, active);
      if (Number(url.searchParams.get("startTime")) === START + HOUR_MS && active === 1 && maximumActive === 1) {
        await firstBlocked;
      }
      const response = await normal(url, init);
      active -= 1;
      return response;
    };
    const { coordinator, sockets } = setup(db, clock, fetchImpl);
    sockets[0].open();
    await clock.advanceTo(clock.now());
    clock.jumpTo(START + 3 * HOUR_MS + 2_000);
    sockets[0].message(stream(2, true, clock.now()));
    assert.equal(coordinator.pending.size, 1);
    releaseFirst?.();
    await clock.advanceTo(clock.now());
    assert.equal(maximumActive, 1);
    assert.equal(coordinator.pending.size, 0);
    assert.equal(getCurrentCandle(db, identity(2))?.revision, 1);
    await coordinator.stop();
  });
});

test("shutdown waits for an in-flight REST pass before SQLite can be closed", async () => {
  await withDatabase(async (db) => {
    await seed(db, 1);
    const clock = new FakeClock(START + 2 * HOUR_MS + 30_000);
    let release: (() => void) | undefined;
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    const normal = feed([]);
    const { coordinator, sockets } = setup(db, clock, async (url, init) => {
      await blocked;
      return normal(url, init);
    });
    sockets[0].open();
    await clock.advanceTo(clock.now());
    let stopped = false;
    const shutdown = coordinator.stop().then(() => { stopped = true; });
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(stopped, false);
    release?.();
    await shutdown;
    assert.equal(stopped, true);
    assert.equal(getCurrentCandle(db, identity(1))?.revision, 1);
  });
});

test("reconnect overlaps the last verified bar, fills missed hours, and records a correction", async () => {
  await withDatabase(async (db) => {
    await seed(db, 1);
    const clock = new FakeClock(START + 2 * HOUR_MS + 30_000);
    const calls: URL[] = [];
    const { coordinator, sockets } = setup(db, clock, feed(calls, (hour) => kline(hour, hour === 1 ? "102" : "101")));
    sockets[0].open();
    await clock.advanceTo(clock.now());
    assert.equal(getCurrentCandle(db, identity(1))?.revision, 2);
    sockets[0].close();
    assert.equal(getSeriesQuality(db)?.status, "stale");
    clock.jumpTo(START + 4 * HOUR_MS + 30_000);
    await clock.advanceTo(clock.now(), 1);
    assert.equal(sockets.length, 2);
    sockets[1].open();
    await clock.advanceTo(clock.now());
    assert.equal(getCurrentCandle(db, identity(2))?.revision, 1);
    assert.equal(getCurrentCandle(db, identity(3))?.revision, 1);
    assert.deepEqual(listCandleRevisions(db, identity(1)).map((row) => row.close), ["101", "102"]);
    assert.equal(getSeriesQuality(db)?.status, "current");
    assert.equal(coordinator.lastResult?.revisionChanges.length, 2);
    await coordinator.stop();
  });
});

test("coordinator catch-up refreshes a corrected processed candle into a new zone generation", async () => {
  await withDatabase(async (db) => {
    await seed(db, 399);
    assert.equal(refreshZoneProjection(db, START + 400 * HOUR_MS + 1).generation, 1);
    const clock = new FakeClock(START + 400 * HOUR_MS + 30_000);
    const { coordinator, sockets } = setup(
      db, clock, feed([], (hour) => kline(hour, hour === 399 ? "102" : "101")),
      () => { refreshZoneProjection(db, clock.now()); },
    );
    sockets[0].open();
    await clock.advanceTo(clock.now());
    assert.equal(getCurrentCandle(db, identity(399))?.revision, 2);
    assert.equal(readZoneProjection(db).generation, 2);
    assert.equal(readZoneProjection(db).status, "ready");
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM event_log WHERE event_type = 'projection.rebuilt'").get()?.count, 1);
    await coordinator.stop();
  });
});

test("connections that open then close before catch-up keep exponential reconnect backoff", async () => {
  await withDatabase(async (db) => {
    await seed(db, 1);
    const clock = new FakeClock(START + 2 * HOUR_MS + 30_000);
    const { coordinator, sockets } = setup(db, clock, feed([]));
    sockets[0].open();
    sockets[0].close();
    await clock.advanceTo(clock.now() + 999);
    assert.equal(sockets.length, 1);
    await clock.advanceTo(clock.now() + 1);
    assert.equal(sockets.length, 2);
    sockets[1].open();
    sockets[1].close();
    await clock.advanceTo(clock.now() + 1_999);
    assert.equal(sockets.length, 2);
    await clock.advanceTo(clock.now() + 1);
    assert.equal(sockets.length, 3);
    await coordinator.stop();
  });
});

test("429 Retry-After and 418 fallback delay retries", async () => {
  for (const status of [429, 418]) {
    await withDatabase(async (db) => {
      await seed(db, 1);
      const clock = new FakeClock(START + 2 * HOUR_MS + 30_000);
      let calls = 0;
      const normal = feed([]);
      const fetchImpl: KlineFetch = async (url, init) => {
        calls += 1;
        if (calls === 1) return new Response("throttled", { status, headers: status === 429 ? { "retry-after": "3" } : {} });
        return normal(url, init);
      };
      const { coordinator, sockets } = setup(db, clock, fetchImpl);
      sockets[0].open();
      await clock.advanceTo(clock.now());
      assert.equal(calls, 1);
      assert.equal(getSeriesQuality(db)?.status, "rate_limited");
      const due = clock.now() + (status === 429 ? 3_000 : 300_000);
      await clock.advanceTo(due - 1);
      assert.equal(calls, 1);
      await clock.advanceTo(due);
      assert.equal(calls, 2);
      assert.equal(getSeriesQuality(db)?.status, "current");
      await coordinator.stop();
    });
  }
});

test("watchdog reconciles a closed hour when no close hint arrives", async () => {
  await withDatabase(async (db) => {
    await seed(db, 1);
    const clock = new FakeClock(START + 2 * HOUR_MS + 30_000);
    const { coordinator, sockets } = setup(db, clock, feed([]));
    sockets[0].open();
    await clock.advanceTo(clock.now());
    await clock.advanceTo(START + 3 * HOUR_MS + 119_999);
    assert.equal(getCurrentCandle(db, identity(2)), undefined);
    await clock.advanceTo(START + 3 * HOUR_MS + 120_000);
    assert.equal(getCurrentCandle(db, identity(2))?.revision, 1);
    await coordinator.stop();
  });
});

test("offline switch and one-shot sync use the same range without service access", async () => {
  assert.equal(isMarketDataEnabled("off"), false);
  assert.equal(isMarketDataEnabled(undefined), true);
  await assert.rejects(assertServiceStopped(async () => new Response("running")), /Stop the Atlas service/);
  await assertServiceStopped(async () => { throw new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } }); });
  await withDatabase(async (db) => {
    await seed(db, 1);
    const now = START + 3 * HOUR_MS + 10_000;
    const calls: URL[] = [];
    const result = await syncOnce(db, now, feed(calls));
    assert.equal(result?.pagesRequested, 1);
    assert.equal(result?.nextOpenTimeMs, null);
    assert.equal(result?.quality.status, "current");
    assert.equal(getCurrentCandle(db, identity(2))?.revision, 1);
    assert.equal(calls[0].searchParams.get("startTime"), String(START + HOUR_MS));
  });
});
