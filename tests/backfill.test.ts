import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { backfillClosedHours } from "../src/service/market-data/backfill.ts";
import type { KlineFetch } from "../src/service/market-data/binance-rest.ts";
import { getCurrentCandle, listCandleRevisions } from "../src/service/storage/candle-store.ts";
import { HOUR_MS } from "../src/service/market-data/kline-validation.ts";
import { getSeriesQuality } from "../src/service/storage/series-quality.ts";
import { openDatabase } from "../src/service/storage/sqlite.ts";

const START = Date.UTC(2024, 0, 1);
const NOW = START + 4 * HOUR_MS + 10_000;

function kline(hour: number, changes: { open?: string; high?: string; low?: string; close?: string; volume?: string } = {}): unknown[] {
  const openTimeMs = START + hour * HOUR_MS;
  return [
    openTimeMs,
    changes.open ?? "100.00",
    changes.high ?? "105.00",
    changes.low ?? "95.00",
    changes.close ?? "101.00",
    changes.volume ?? "10.00",
    openTimeMs + HOUR_MS - 1,
    "1000.00", 10, "5.00", "500.00", "0",
  ];
}

function identity(hour: number) {
  return { venue: "BINANCE_SPOT" as const, symbol: "BTCUSDT" as const, interval: "1h" as const, openTimeMs: START + hour * HOUR_MS };
}

async function withDatabase(run: (database: DatabaseSync, path: string) => Promise<void>): Promise<void> {
  const directory = mkdtempSync(join(tmpdir(), "atlas-backfill-test-"));
  const path = join(directory, "atlas.sqlite");
  const database = openDatabase(path);
  try {
    await run(database, path);
  } finally {
    database.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

function controlledPages(pages: unknown[]): { fetchImpl: KlineFetch; calls: URL[] } {
  const calls: URL[] = [];
  const fetchImpl: KlineFetch = async (url, init) => {
    assert(init.signal, "request must have a timeout signal");
    calls.push(url);
    assert(pages.length > 0, "unexpected extra REST request");
    return new Response(JSON.stringify(pages.shift()), {
      status: 200, headers: { "content-type": "application/json", "x-mbx-used-weight-1m": "24" },
    });
  };
  return { fetchImpl, calls };
}

test("oldest-first pages store four closed UTC candles and survive database reopen", async () => {
  await withDatabase(async (database, path) => {
    const { fetchImpl, calls } = controlledPages([[kline(0), kline(1)], [kline(2), kline(3)]]);
    const result = await backfillClosedHours(database, {
      fromOpenTimeMs: START, throughOpenTimeMs: START + 3 * HOUR_MS, nowMs: NOW,
      pageSize: 2, fetchImpl,
    });
    assert.equal(result.fetchedCount, 4);
    assert.equal(result.revisionsAdded, 4);
    assert.deepEqual(result.validatedOpenTimeMs, [0, 1, 2, 3].map((hour) => START + hour * HOUR_MS));
    assert.deepEqual(result.revisionChanges.map(({ openTimeMs, previousRevision, revision }) => [openTimeMs, previousRevision, revision]),
      [0, 1, 2, 3].map((hour) => [START + hour * HOUR_MS, null, 1]));
    assert.equal(result.pagesRequested, 2);
    assert.equal(result.nextOpenTimeMs, null);
    assert.equal(result.quality.status, "current");
    assert.equal(result.quality.lastVerifiedCloseTimeMs, START + 4 * HOUR_MS - 1);
    assert.equal(result.weightHeaders["x-mbx-used-weight-1m"], "24");
    assert.deepEqual(calls.map((url) => [url.searchParams.get("startTime"), url.searchParams.get("endTime"), url.searchParams.get("limit")]), [
      [String(START), String(START + 2 * HOUR_MS - 1), "2"],
      [String(START + 2 * HOUR_MS), String(START + 4 * HOUR_MS - 1), "2"],
    ]);
    for (const url of calls) {
      assert.equal(url.origin, "https://data-api.binance.vision");
      assert.equal(url.pathname, "/api/v3/klines");
      assert.equal(url.searchParams.get("symbol"), "BTCUSDT");
      assert.equal(url.searchParams.get("interval"), "1h");
      assert.equal(url.searchParams.get("timeZone"), "0");
    }
    assert.equal(getCurrentCandle(database, identity(3))?.sourceHash.length, 64);
    assert.equal(getCurrentCandle(database, identity(3))?.open, "100");
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM projection_heads").get()?.count, 0);
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM event_log WHERE event_type LIKE 'projection.%'").get()?.count, 0);

    const otherConnection = openDatabase(path);
    try {
      assert.equal(getCurrentCandle(otherConnection, identity(0))?.venue, "BINANCE_SPOT");
      assert.equal(getCurrentCandle(otherConnection, identity(3))?.closeTimeMs, START + 4 * HOUR_MS - 1);
      assert.equal(getSeriesQuality(otherConnection)?.status, "current");
    } finally {
      otherConnection.close();
    }
  });
});

test("refetch is idempotent across decimal formatting and a changed close appends one revision", async () => {
  await withDatabase(async (database) => {
    const first = controlledPages([[kline(0, { volume: "0.00" }), kline(1)]]);
    await backfillClosedHours(database, { fromOpenTimeMs: START, throughOpenTimeMs: START + HOUR_MS, nowMs: START + 2 * HOUR_MS, fetchImpl: first.fetchImpl });

    const repeat = controlledPages([[kline(0, { open: "100.000", high: "105", low: "095.0", close: "101", volume: "0" }), kline(1)]]);
    const unchanged = await backfillClosedHours(database, { fromOpenTimeMs: START, throughOpenTimeMs: START + HOUR_MS, nowMs: START + 2 * HOUR_MS, fetchImpl: repeat.fetchImpl });
    assert.equal(unchanged.revisionsAdded, 0);
    assert.deepEqual(unchanged.validatedOpenTimeMs, [START, START + HOUR_MS]);
    assert.deepEqual(unchanged.revisionChanges, []);
    assert.equal(listCandleRevisions(database, identity(0)).length, 1);

    const correction = controlledPages([[kline(0, { close: "102", volume: "0" }), kline(1)]]);
    const revised = await backfillClosedHours(database, { fromOpenTimeMs: START, throughOpenTimeMs: START + HOUR_MS, nowMs: START + 2 * HOUR_MS, fetchImpl: correction.fetchImpl });
    assert.equal(revised.revisionsAdded, 1);
    assert.deepEqual(revised.revisionChanges, [{ openTimeMs: START, previousRevision: 1, revision: 2 }]);
    assert.equal(revised.quality.status, "current");
    assert.deepEqual(listCandleRevisions(database, identity(0)).map((row) => [row.revision, row.close]), [[1, "101"], [2, "102"]]);
    assert.equal(getCurrentCandle(database, identity(0))?.revision, 2);
  });
});

test("a missing hour holds the watermark before the gap and targeted repair reconnects later bars", async () => {
  await withDatabase(async (database) => {
    const first = controlledPages([[kline(0), kline(1), kline(3)]]);
    const gap = await backfillClosedHours(database, { fromOpenTimeMs: START, throughOpenTimeMs: START + 3 * HOUR_MS, nowMs: NOW, fetchImpl: first.fetchImpl });
    assert.equal(gap.quality.status, "gap");
    assert.equal(gap.quality.lastVerifiedCloseTimeMs, START + 2 * HOUR_MS - 1);
    assert.equal(gap.quality.missingFromOpenTimeMs, START + 2 * HOUR_MS);
    assert.equal(gap.quality.missingToOpenTimeMs, START + 2 * HOUR_MS);
    assert.equal(gap.nextOpenTimeMs, START + 2 * HOUR_MS);
    assert.equal(getCurrentCandle(database, identity(3))?.revision, 1);
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM projection_heads").get()?.count, 0);
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM event_log WHERE event_type LIKE 'projection.%'").get()?.count, 0);

    const repair = controlledPages([[kline(2)]]);
    const completed = await backfillClosedHours(database, { fromOpenTimeMs: START + 2 * HOUR_MS, throughOpenTimeMs: START + 2 * HOUR_MS, nowMs: NOW, fetchImpl: repair.fetchImpl });
    assert.equal(completed.quality.status, "current");
    assert.equal(completed.quality.lastVerifiedCloseTimeMs, START + 4 * HOUR_MS - 1);
    assert.equal(completed.quality.missingFromOpenTimeMs, null);
    assert.equal(completed.revisionsAdded, 1);
  });
});

test("five-page bound returns a cursor and continuation reaches current quality", async () => {
  await withDatabase(async (database) => {
    const nowMs = START + 6 * HOUR_MS + 10_000;
    const firstFeed = controlledPages([[kline(0)], [kline(1)], [kline(2)], [kline(3)], [kline(4)]]);
    const first = await backfillClosedHours(database, {
      fromOpenTimeMs: START, throughOpenTimeMs: START + 5 * HOUR_MS, nowMs,
      pageSize: 1, fetchImpl: firstFeed.fetchImpl,
    });
    assert.equal(first.quality.status, "stale");
    assert.equal(first.nextOpenTimeMs, START + 5 * HOUR_MS);
    assert.equal(first.pagesRequested, 5);
    assert.equal(firstFeed.calls.length, 5);
    assert.equal(first.quality.lastVerifiedCloseTimeMs, START + 5 * HOUR_MS - 1);
    const secondFeed = controlledPages([[kline(5)]]);
    const second = await backfillClosedHours(database, {
      fromOpenTimeMs: first.nextOpenTimeMs!, throughOpenTimeMs: START + 5 * HOUR_MS, nowMs,
      pageSize: 1, fetchImpl: secondFeed.fetchImpl,
    });
    assert.equal(second.quality.status, "current");
    assert.equal(second.nextOpenTimeMs, null);
    assert.equal(second.quality.lastVerifiedCloseTimeMs, START + 6 * HOUR_MS - 1);
  });
});

test("an unfinished hour is excluded from the request and never committed", async () => {
  await withDatabase(async (database) => {
    const { fetchImpl, calls } = controlledPages([[kline(0), kline(1)]]);
    const result = await backfillClosedHours(database, {
      fromOpenTimeMs: START, throughOpenTimeMs: START + 2 * HOUR_MS,
      nowMs: START + 2 * HOUR_MS + 20_000, fetchImpl,
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].searchParams.get("endTime"), String(START + 2 * HOUR_MS - 1));
    assert.equal(result.quality.status, "current");
    assert.equal(getCurrentCandle(database, identity(2)), undefined);
  });
});

test("invalid OHLCV and close time reject the row but retain valid neighbors as non-current", async (context) => {
  const cases: Array<[string, (row: unknown[]) => void]> = [
    ["wrong close time", (row) => { row[6] = (row[6] as number) + 1; }],
    ["high below open", (row) => { row[2] = "99"; }],
    ["negative volume", (row) => { row[5] = "-1"; }],
    ["non-finite price", (row) => { row[1] = "Infinity"; }],
    ["exponent price", (row) => { row[1] = "1e2"; }],
    ["zero price", (row) => { row[1] = "0"; }],
    ["precision beyond Number", (row) => { row[1] = "1.000000000000000001"; row[2] = "1.000000000000000000"; row[3] = "1"; row[4] = "1"; }],
  ];
  for (const [name, breakRow] of cases) {
    await context.test(name, async () => {
      await withDatabase(async (database) => {
        const bad = kline(1);
        breakRow(bad);
        const feed = controlledPages([[kline(0), bad, kline(2)]]);
        const result = await backfillClosedHours(database, {
          fromOpenTimeMs: START, throughOpenTimeMs: START + 2 * HOUR_MS,
          nowMs: START + 3 * HOUR_MS, fetchImpl: feed.fetchImpl,
        });
        assert.equal(result.quality.status, "gap");
        assert.equal(result.quality.missingFromOpenTimeMs, START + HOUR_MS);
        assert.equal(result.quality.lastVerifiedCloseTimeMs, START + HOUR_MS - 1);
        assert.equal(getCurrentCandle(database, identity(1)), undefined);
        assert.equal(getCurrentCandle(database, identity(2))?.revision, 1);
      });
    });
  }
});

test("bad page identity, duplicate, order, and out-of-range rows reject the whole page", async (context) => {
  const wrongTime = kline(1); wrongTime[0] = (wrongTime[0] as number) + 1;
  const cases: Array<[string, unknown[]]> = [
    ["misaligned", [kline(0), wrongTime]],
    ["duplicate", [kline(0), kline(0)]],
    ["reordered", [kline(1), kline(0)]],
    ["outside request", [kline(0), kline(2)]],
  ];
  for (const [name, page] of cases) {
    await context.test(name, async () => {
      await withDatabase(async (database) => {
        const feed = controlledPages([page]);
        const result = await backfillClosedHours(database, {
          fromOpenTimeMs: START, throughOpenTimeMs: START + HOUR_MS,
          nowMs: START + 2 * HOUR_MS, fetchImpl: feed.fetchImpl,
        });
        assert.equal(result.quality.status, "gap");
        assert.equal(result.quality.lastVerifiedCloseTimeMs, null);
        assert.equal(result.quality.missingFromOpenTimeMs, START);
        assert.equal(getCurrentCandle(database, identity(0)), undefined);
      });
    });
  }
});

test("empty response marks the expected range as a gap", async () => {
  await withDatabase(async (database) => {
    const feed = controlledPages([[]]);
    const result = await backfillClosedHours(database, {
      fromOpenTimeMs: START, throughOpenTimeMs: START + HOUR_MS,
      nowMs: START + 2 * HOUR_MS, fetchImpl: feed.fetchImpl,
    });
    assert.equal(result.quality.status, "gap");
    assert.equal(result.quality.missingFromOpenTimeMs, START);
    assert.equal(result.quality.missingToOpenTimeMs, START + HOUR_MS);
    assert.equal(result.nextOpenTimeMs, START);
  });
});

test("an invalid refetch blocks an already stored hour until REST validates it again", async () => {
  await withDatabase(async (database) => {
    const initial = controlledPages([[kline(0), kline(1), kline(2)]]);
    await backfillClosedHours(database, {
      fromOpenTimeMs: START, throughOpenTimeMs: START + 2 * HOUR_MS,
      nowMs: START + 3 * HOUR_MS, fetchImpl: initial.fetchImpl,
    });
    const bad = kline(1); bad[2] = "99";
    const invalid = controlledPages([[kline(0), bad, kline(2)]]);
    const gap = await backfillClosedHours(database, {
      fromOpenTimeMs: START, throughOpenTimeMs: START + 2 * HOUR_MS,
      nowMs: START + 3 * HOUR_MS, fetchImpl: invalid.fetchImpl,
    });
    assert.equal(gap.quality.status, "gap");
    assert.equal(gap.quality.lastVerifiedCloseTimeMs, START + HOUR_MS - 1);
    assert.equal(getCurrentCandle(database, identity(1))?.revision, 1);

    const repair = controlledPages([[kline(0)]]);
    const unrelated = await backfillClosedHours(database, {
      fromOpenTimeMs: START, throughOpenTimeMs: START,
      nowMs: START + 3 * HOUR_MS, fetchImpl: repair.fetchImpl,
    });
    assert.equal(unrelated.quality.status, "gap");
    assert.equal(unrelated.quality.missingFromOpenTimeMs, START + HOUR_MS);

    const validated = controlledPages([[kline(1)]]);
    const restored = await backfillClosedHours(database, {
      fromOpenTimeMs: START + HOUR_MS, throughOpenTimeMs: START + HOUR_MS,
      nowMs: START + 3 * HOUR_MS, fetchImpl: validated.fetchImpl,
    });
    assert.equal(restored.quality.status, "current");
    assert.equal(restored.revisionsAdded, 0);
    assert.equal(restored.quality.lastVerifiedCloseTimeMs, START + 3 * HOUR_MS - 1);
  });
});

test("malformed JSON marks the requested page as a gap", async () => {
  await withDatabase(async (database) => {
    const fetchImpl: KlineFetch = async () => new Response("{not-json", { status: 200 });
    const result = await backfillClosedHours(database, {
      fromOpenTimeMs: START, throughOpenTimeMs: START + HOUR_MS,
      nowMs: START + 2 * HOUR_MS, fetchImpl,
    });
    assert.equal(result.quality.status, "gap");
    assert.equal(result.quality.missingFromOpenTimeMs, START);
    assert.equal(result.revisionsAdded, 0);
  });
});

test("network failure preserves committed rows and leaves non-current quality", async () => {
  await withDatabase(async (database) => {
    const first = controlledPages([[kline(0)]]);
    await backfillClosedHours(database, { fromOpenTimeMs: START, throughOpenTimeMs: START, nowMs: START + HOUR_MS, fetchImpl: first.fetchImpl });
    const fetchImpl: KlineFetch = async () => { throw new DOMException("Timed out", "TimeoutError"); };
    const result = await backfillClosedHours(database, { fromOpenTimeMs: START + HOUR_MS, throughOpenTimeMs: START + HOUR_MS, nowMs: START + 2 * HOUR_MS, fetchImpl });
    assert.equal(result.quality.status, "stale");
    assert.equal(result.quality.lastVerifiedCloseTimeMs, START + HOUR_MS - 1);
    assert.equal(result.nextOpenTimeMs, START + HOUR_MS);
    assert.equal(getCurrentCandle(database, identity(0))?.revision, 1);
  });
});

test("HTTP 503 leaves the cursor and verified watermark available for a later retry", async () => {
  await withDatabase(async (database) => {
    const initial = controlledPages([[kline(0)]]);
    await backfillClosedHours(database, {
      fromOpenTimeMs: START, throughOpenTimeMs: START, nowMs: START + HOUR_MS,
      fetchImpl: initial.fetchImpl,
    });
    const fetchImpl: KlineFetch = async () => new Response("unavailable", { status: 503 });
    const result = await backfillClosedHours(database, {
      fromOpenTimeMs: START + HOUR_MS, throughOpenTimeMs: START + HOUR_MS,
      nowMs: START + 2 * HOUR_MS, fetchImpl,
    });
    assert.equal(result.quality.status, "stale");
    assert.equal(result.quality.lastVerifiedCloseTimeMs, START + HOUR_MS - 1);
    assert.equal(result.nextOpenTimeMs, START + HOUR_MS);
    assert.equal(getCurrentCandle(database, identity(0))?.revision, 1);
  });
});

test("429 and 418 stop the run and expose Retry-After without a second request", async (context) => {
  for (const status of [429, 418]) {
    await context.test(String(status), async () => {
      await withDatabase(async (database) => {
        let calls = 0;
        const fetchImpl: KlineFetch = async () => {
          calls += 1;
          return new Response("throttled", { status, headers: { "retry-after": "3" } });
        };
        const result = await backfillClosedHours(database, {
          fromOpenTimeMs: START, throughOpenTimeMs: START + 2 * HOUR_MS,
          nowMs: NOW, pageSize: 1, fetchImpl,
        });
        assert.equal(calls, 1);
        assert.equal(result.quality.status, "rate_limited");
        assert.equal(result.retryAfterMs, NOW + 3_000);
        assert.equal(result.nextOpenTimeMs, START);
        assert.equal(result.revisionsAdded, 0);
      });
    });
  }
});

test("invalid bounds fail before any REST request", async () => {
  await withDatabase(async (database) => {
    let calls = 0;
    const fetchImpl: KlineFetch = async () => { calls += 1; return new Response("[]"); };
    await assert.rejects(backfillClosedHours(database, {
      fromOpenTimeMs: START + 1, throughOpenTimeMs: START + HOUR_MS, nowMs: NOW, fetchImpl,
    }), /aligned UTC millisecond/);
    await assert.rejects(backfillClosedHours(database, {
      fromOpenTimeMs: START, throughOpenTimeMs: START + HOUR_MS, nowMs: NOW, pageSize: 1_001, fetchImpl,
    }), /pageSize/);
    await assert.rejects(backfillClosedHours(database, {
      fromOpenTimeMs: START, throughOpenTimeMs: START + HOUR_MS, nowMs: NOW, maxPages: 6, fetchImpl,
    }), /maxPages/);
    assert.equal(calls, 0);
  });
});

test("one database cannot run overlapping backfills that race its quality state", async () => {
  await withDatabase(async (database) => {
    let releaseFetch: (() => void) | undefined;
    let signalStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => { signalStarted = resolve; });
    const blocked = new Promise<void>((resolve) => { releaseFetch = resolve; });
    const fetchImpl: KlineFetch = async () => {
      signalStarted?.();
      await blocked;
      return new Response(JSON.stringify([kline(0)]));
    };
    const options = { fromOpenTimeMs: START, throughOpenTimeMs: START, nowMs: START + HOUR_MS, fetchImpl };
    const first = backfillClosedHours(database, options);
    await started;
    await assert.rejects(backfillClosedHours(database, options), /already running/);
    releaseFetch?.();
    assert.equal((await first).quality.status, "current");
  });
});
