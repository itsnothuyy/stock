import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { zoneGoldenFixtures } from "../../fixtures/zone-golden.ts";
import type { ClosedCandle, ZoneEvent } from "../../src/analysis/types.ts";
import { backfillClosedHours } from "../../src/service/market-data/backfill.ts";
import type { KlineFetch } from "../../src/service/market-data/binance-rest.ts";
import { syncOnce } from "../../src/service/market-data/sync-once.ts";
import { readZoneProjection } from "../../src/service/projection/zone-projection.ts";
import { getCurrentCandle, listCandleRevisions } from "../../src/service/storage/candle-store.ts";
import { openDatabase } from "../../src/service/storage/sqlite.ts";

const HOUR_MS = 3_600_000;
const fixture = zoneGoldenFixtures.find((item) => item.id === "support-lifecycle")!;
const FIRST_OPEN_MS = fixture.committed[0]!.openTimeMs;
const EPOCH_MS = FIRST_OPEN_MS - 400 * HOUR_MS;
const SERVICE_ENTRY = resolve("src/service/main.ts");

function warmup(): ClosedCandle[] {
  return Array.from({ length: 400 }, (_, index) => {
    const openTimeMs = EPOCH_MS + index * HOUR_MS;
    return { venue: "BINANCE_SPOT", symbol: "BTCUSDT", interval: "1h",
      openTimeMs, closeTimeMs: openTimeMs + HOUR_MS - 1,
      open: "40000", high: "40002", low: "39998", close: "40000", baseVolume: "10",
      closed: true, revision: 1 };
  });
}

function fakeRest(candles: ClosedCandle[]): KlineFetch {
  return async (url) => {
    expect(url.origin).toBe("https://data-api.binance.vision");
    expect(url.pathname).toBe("/api/v3/klines");
    expect(url.searchParams.get("symbol")).toBe("BTCUSDT");
    expect(url.searchParams.get("interval")).toBe("1h");
    expect(url.searchParams.get("timeZone")).toBe("0");
    const start = Number(url.searchParams.get("startTime"));
    const end = Number(url.searchParams.get("endTime"));
    const limit = Number(url.searchParams.get("limit"));
    const rows = candles.filter((candle) => candle.openTimeMs >= start && candle.openTimeMs <= end)
      .map((candle) => [candle.openTimeMs, candle.open, candle.high, candle.low, candle.close,
        candle.baseVolume, candle.closeTimeMs, "0", 0, "0", "0", "0"]);
    expect(rows.length).toBeLessThanOrEqual(limit);
    return new Response(JSON.stringify(rows));
  };
}

async function seed(dbPath: string): Promise<void> {
  const db = openDatabase(dbPath);
  try {
    const all = [...warmup(), ...fixture.committed];
    const bootstrap = await syncOnce(db, FIRST_OPEN_MS + 2_001, fakeRest(all));
    expect(bootstrap?.fetchedCount).toBe(400);
    const final = fixture.committed.at(-1)!;
    const result = await syncOnce(db, final.closeTimeMs + 2_001, fakeRest(all));
    expect(result?.revisionsAdded).toBe(fixture.committed.length);
    expect(result?.quality.status).toBe("current");
    const projection = readZoneProjection(db);
    expect(projection.status).toBe("ready");
    expect(projection.generation).toBe(1);
    expect(projection.events.length).toBe(4);
  } finally { db.close(); }
}

interface ServiceProcess { child: ChildProcessWithoutNullStreams; port: number; }

async function startService(dbPath: string): Promise<ServiceProcess> {
  const child = spawn(process.execPath, ["--experimental-strip-types", SERVICE_ENTRY], {
    cwd: process.cwd(),
    env: { ...process.env, ATLAS_MARKET_DATA: "off", ATLAS_PORT: "0", ATLAS_DB_PATH: dbPath },
  });
  return new Promise<ServiceProcess>((resolveReady, rejectReady) => {
    let output = "";
    let settled = false;
    const timer = setTimeout(() => fail(new Error(`Atlas service did not start: ${output}`)), 10_000);
    function finish(): void {
      clearTimeout(timer);
      child.stdout.off("data", onOutput);
      child.stderr.off("data", onOutput);
      child.off("exit", onExit);
      child.off("error", fail);
    }
    function fail(error: Error): void {
      if (settled) return;
      settled = true;
      finish();
      child.kill("SIGKILL");
      rejectReady(error);
    }
    function onExit(code: number | null, signal: NodeJS.Signals | null): void {
      fail(new Error(`Atlas service exited before readiness (${code ?? signal}): ${output}`));
    }
    function onOutput(chunk: Buffer): void {
      output += chunk.toString();
      const match = /Atlas service listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(output);
      if (!match || settled) return;
      settled = true;
      finish();
      resolveReady({ child, port: Number(match[1]) });
    }
    child.stdout.on("data", onOutput);
    child.stderr.on("data", onOutput);
    child.once("exit", onExit);
    child.once("error", fail);
  });
}

async function stopService(service: ServiceProcess | null): Promise<void> {
  if (!service || service.child.exitCode !== null || service.child.signalCode !== null) return;
  const { child } = service;
  await new Promise<void>((resolveExit, rejectExit) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      rejectExit(new Error("Atlas service did not exit after SIGTERM"));
    }, 5_000);
    child.once("exit", (code, signal) => {
      clearTimeout(timer);
      if (code === 0) resolveExit();
      else rejectExit(new Error(`Atlas service exited with ${code ?? signal}`));
    });
    child.kill("SIGTERM");
  });
}

type Snapshot = { candles: { apiVersion: number; venue: string; symbol: string; interval: string;
  candles: ClosedCandle[]; quality: { status: string; lastVerifiedCloseTimeMs: number };
  lastEventSequence: number };
  zones: { apiVersion: number; venue: string; symbol: string; interval: string;
    projection: { status: string; generation: number; events: ZoneEvent[] };
    lastEventSequence: number } };

async function readSnapshot(port: number): Promise<Snapshot> {
  const base = `http://127.0.0.1:${port}`;
  const [candlesResponse, zonesResponse] = await Promise.all([
    fetch(`${base}/api/candles?limit=1000`), fetch(`${base}/api/zones`),
  ]);
  expect(candlesResponse.status).toBe(200);
  expect(zonesResponse.status).toBe(200);
  const candles = await candlesResponse.json() as Snapshot["candles"];
  const zones = await zonesResponse.json() as Snapshot["zones"];
  for (const body of [candles, zones]) {
    expect([body.apiVersion, body.venue, body.symbol, body.interval])
      .toEqual([1, "BINANCE_SPOT", "BTCUSDT", "1h"]);
  }
  expect(candles.lastEventSequence).toBe(zones.lastEventSequence);
  return { candles, zones };
}

async function correctHistoricalBar(dbPath: string): Promise<void> {
  const db = openDatabase(dbPath);
  try {
    const original = fixture.committed[19]!;
    const corrected = { ...original, low: "39994" };
    const last = fixture.committed.at(-1)!;
    const result = await backfillClosedHours(db, {
      fromOpenTimeMs: original.openTimeMs, throughOpenTimeMs: original.openTimeMs,
      nowMs: last.closeTimeMs + 2_001, fetchImpl: fakeRest([corrected]),
    });
    expect(result.revisionChanges).toEqual([{ openTimeMs: original.openTimeMs, previousRevision: 1, revision: 2 }]);
    expect(result.quality.status).toBe("current");
    expect(getCurrentCandle(db, original)?.revision).toBe(2);
    expect(listCandleRevisions(db, original).length).toBe(2);
    expect(readZoneProjection(db).status).toBe("rebuilding");
  } finally { db.close(); }
}

test("a real offline service restart preserves chart state and startup replay removes a corrected zone", async ({ page }) => {
  test.setTimeout(90_000);
  const directory = mkdtempSync(join(tmpdir(), "atlas-browser-process-"));
  const dbPath = join(directory, "atlas.sqlite");
  let service: ServiceProcess | null = null;
  let currentPort = 0;
  try {
    await seed(dbPath);
    service = await startService(dbPath);
    currentPort = service.port;
    await page.route("**/api/**", async (route) => {
      const original = new URL(route.request().url());
      await route.continue({ url: `http://127.0.0.1:${currentPort}${original.pathname}${original.search}` });
    });
    await page.goto("/");
    const before = await readSnapshot(currentPort);
    expect(before.candles.candles.length).toBe(427);
    expect(before.candles.quality.status).toBe("current");
    expect(before.candles.quality.lastVerifiedCloseTimeMs).toBe(fixture.committed.at(-1)!.closeTimeMs);
    expect(before.zones.projection.status).toBe("ready");
    expect(before.zones.projection.generation).toBe(1);
    expect(before.zones.projection.events.map((event) => ({ identity: event.identity, action: event.action,
      lower: event.lower, upper: event.upper, effectiveCloseTimeMs: event.effectiveCloseTimeMs })))
      .toEqual(fixture.expectedEvents);
    await expect(page.locator(".status-row")).toContainText("Generation: 1");
    await expect(page.getByText("427 closed bars", { exact: false })).toBeVisible();
    await expect(page.locator(".event-list li")).toHaveCount(4);
    await expect(page.locator("rect[data-zone-phase='candidate']")).toHaveCount(1);
    await expect(page.locator("rect[data-zone-phase='confirmed']")).toHaveCount(1);
    await expect(page.locator("[data-testid='candlestick-chart'] canvas").first()).toBeVisible();
    for (const [index, event] of fixture.expectedEvents.entries()) {
      const row = page.locator(".event-list li").nth(index);
      await expect(row).toContainText(`${event.identity.side} · ${event.action}`);
      await expect(row).toContainText(`Band ${event.lower}–${event.upper} USDT`);
      await expect(row).toContainText(`Pivot: ${new Date(event.identity.pivotOpenTimeMs).toISOString()}`);
      await expect(row).toContainText(`Known at close: ${new Date(event.effectiveCloseTimeMs).toISOString()}`);
      await expect(row).toHaveAttribute("data-event-open-ms", String(event.effectiveCloseTimeMs - HOUR_MS + 1));
    }

    await stopService(service);
    service = null;
    await expect(page.getByText("Live updates reconnecting. Zone overlays are hidden.")).toBeVisible();
    await expect(page.locator("rect[data-zone-phase]")).toHaveCount(0);
    service = await startService(dbPath);
    currentPort = service.port;
    await expect(page.locator(".status-row")).toContainText("Generation: 1", { timeout: 15_000 });
    await expect(page.locator(".event-list li")).toHaveCount(4);
    await expect(page.getByText("Live updates reconnecting. Zone overlays are hidden.")).toBeHidden();
    const restored = await readSnapshot(currentPort);
    expect(restored.candles.candles).toEqual(before.candles.candles);
    expect(restored.candles.quality).toEqual(before.candles.quality);
    expect(restored.zones.projection).toEqual(before.zones.projection);
    expect(restored.candles.lastEventSequence).toBe(before.candles.lastEventSequence);
    await page.reload();
    await expect(page.locator(".event-list li")).toHaveCount(4);
    await expect(page.locator(".status-row")).toContainText("Generation: 1");

    await stopService(service);
    service = null;
    await expect(page.getByText("Live updates reconnecting. Zone overlays are hidden.")).toBeVisible();
    await correctHistoricalBar(dbPath);
    service = await startService(dbPath);
    currentPort = service.port;
    await expect(page.locator(".status-row")).toContainText("Generation: 2", { timeout: 15_000 });
    await expect(page.locator(".status-row")).toContainText("Projection: ready");
    await expect(page.locator(".event-list li")).toHaveCount(0);
    await expect(page.locator("rect[data-zone-phase]")).toHaveCount(0);
    await expect(page.getByText("427 closed bars", { exact: false })).toBeVisible();
    const replaced = await readSnapshot(currentPort);
    expect(replaced.candles.candles.length).toBe(427);
    expect(replaced.candles.quality.status).toBe("current");
    expect(replaced.candles.candles[400 + 19]?.revision).toBe(2);
    expect(replaced.zones.projection.generation).toBe(2);
    expect(replaced.zones.projection.events).toEqual([]);
    expect(replaced.candles.lastEventSequence).toBeGreaterThan(before.candles.lastEventSequence);
    await page.reload();
    await expect(page.locator(".status-row")).toContainText("Generation: 2");
    await expect(page.locator(".event-list li")).toHaveCount(0);
    const audit = openDatabase(dbPath);
    try {
      const generations = audit.prepare("SELECT generation, superseded_at_ms AS supersededAtMs FROM projection_generations ORDER BY generation").all() as
        Array<{ generation: number; supersededAtMs: number | null }>;
      expect(generations.map((row) => row.generation)).toEqual([1, 2]);
      expect(generations[0]?.supersededAtMs).not.toBeNull();
      expect(generations[1]?.supersededAtMs).toBeNull();
      expect(audit.prepare("SELECT COUNT(*) AS count FROM zone_events WHERE generation = 1").get()?.count).toBe(4);
      expect(audit.prepare("SELECT COUNT(*) AS count FROM zone_events WHERE generation = 2").get()?.count).toBe(0);
      expect(audit.prepare("SELECT COUNT(*) AS count FROM event_log WHERE event_type = 'projection.rebuilt'").get()?.count).toBe(1);
      expect(listCandleRevisions(audit, fixture.committed[19]!).map((row) => row.revision)).toEqual([1, 2]);
    } finally { audit.close(); }
  } finally {
    try { await stopService(service); }
    finally { rmSync(directory, { recursive: true, force: true }); }
  }
});
