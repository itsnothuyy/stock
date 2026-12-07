import { expect, test, type Page } from "@playwright/test";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { zoneGoldenFixtures } from "../../fixtures/zone-golden.ts";
import type { ClosedCandle } from "../../src/analysis/types.ts";
import { createAtlasHttpServer } from "../../src/service/api/http-server.ts";
import type { Preview } from "../../src/service/api/snapshots.ts";
import { refreshZoneProjection } from "../../src/service/projection/zone-projection.ts";
import { appendCandleRevision } from "../../src/service/storage/candle-store.ts";
import { setSeriesQuality } from "../../src/service/storage/series-quality.ts";
import { openDatabase } from "../../src/service/storage/sqlite.ts";

const HOUR_MS = 3_600_000;
const fixture = zoneGoldenFixtures.find((item) => item.id === "support-lifecycle")!;
const EPOCH = fixture.committed[0]!.openTimeMs - 400 * HOUR_MS;

function flat(index: number): ClosedCandle {
  const openTimeMs = EPOCH + index * HOUR_MS;
  return { venue: "BINANCE_SPOT", symbol: "BTCUSDT", interval: "1h",
    openTimeMs, closeTimeMs: openTimeMs + HOUR_MS - 1,
    open: "40000", high: "40002", low: "39998", close: "40000", baseVolume: "10",
    closed: true, revision: 1 };
}

function store(db: DatabaseSync, candle: ClosedCandle, suffix = "initial"): void {
  appendCandleRevision(db, { ...candle, source: "rest", observedAtMs: candle.closeTimeMs + 1,
    sourceHash: `${candle.openTimeMs}-${suffix}` });
}

function verify(db: DatabaseSync, candle: ClosedCandle): void {
  setSeriesQuality(db, { status: "current", lastVerifiedCloseTimeMs: candle.closeTimeMs,
    missingFromOpenTimeMs: null, missingToOpenTimeMs: null, reason: null,
    updatedAtMs: candle.closeTimeMs + 1 });
}

async function installControlledEventSource(page: Page): Promise<void> {
  await page.addInitScript(() => {
    class ControlledEventSource extends EventTarget {
      onopen: ((event: Event) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      closed = false;
      readonly url: string;
      constructor(url: string) {
        super();
        this.url = url;
        streams.push(this);
        queueMicrotask(() => { if (!this.closed) this.onopen?.(new Event("open")); });
      }
      close(): void { this.closed = true; }
      fail(): void { this.onerror?.(new Event("error")); }
      preview(value: object | null): void {
        this.dispatchEvent(new MessageEvent("candle.preview", { data: JSON.stringify({
          apiVersion: 1, venue: "BINANCE_SPOT", symbol: "BTCUSDT", interval: "1h", preview: value,
        }) }));
      }
    }
    const streams: ControlledEventSource[] = [];
    Object.defineProperty(window, "EventSource", { value: ControlledEventSource, configurable: true });
    (window as typeof window & { __atlasStreams: ControlledEventSource[] }).__atlasStreams = streams;
  });
}

test("real SQLite snapshots render causal chart geometry, preview, warming, and rebuilding", async ({ page }) => {
  await installControlledEventSource(page);
  const directory = mkdtempSync(join(tmpdir(), "atlas-browser-chart-"));
  const db = openDatabase(join(directory, "atlas.sqlite"));
  const previewOpenTimeMs = fixture.committed.at(-1)!.openTimeMs + HOUR_MS;
  const preview: Preview = { kind: "preview", openTimeMs: previewOpenTimeMs,
    eventTimeMs: previewOpenTimeMs + 5_000,
    open: "40000", high: "40003", low: "39998", close: "40001", baseVolume: "2" };
  const http = createAtlasHttpServer(db, () => preview);
  try {
    for (let index = 0; index < 399; index += 1) store(db, flat(index));
    verify(db, flat(398));
    await new Promise<void>((resolve, reject) => {
      http.server.once("error", reject);
      http.server.listen(0, "127.0.0.1", resolve);
    });
    const baseUrl = `http://127.0.0.1:${(http.server.address() as AddressInfo).port}`;
    await page.route("**/api/**", async (route) => {
      const target = new URL(route.request().url());
      const response = await fetch(`${baseUrl}${target.pathname}${target.search}`);
      await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: await response.text() });
    });

    await page.goto("/");
    await expect(page.getByText("Analysis warming up.")).toBeVisible();
    await expect(page.getByText("399 closed bars", { exact: false })).toBeVisible();
    await expect(page.locator("rect[data-zone-phase]")).toHaveCount(0);

    store(db, flat(399));
    for (const candle of fixture.committed) store(db, candle);
    verify(db, fixture.committed.at(-1)!);
    const projected = refreshZoneProjection(db, fixture.committed.at(-1)!.closeTimeMs + 1);
    expect(projected.status).toBe("ready");
    expect(projected.events.length).toBe(4);
    await page.getByRole("button", { name: "Refresh snapshot" }).click();
    await expect(page.getByText("427 closed bars", { exact: false })).toBeVisible();
    await expect(page.locator(".event-list li")).toHaveCount(4);
    await expect(page.locator("rect[data-zone-phase='candidate']")).toHaveCount(1);
    await expect(page.locator("rect[data-zone-phase='confirmed']")).toHaveCount(1);
    await expect(page.locator("[data-testid='candlestick-chart'] canvas").first()).toBeVisible();
    const firstEvent = page.locator(".event-list li").first();
    await expect(firstEvent).toContainText(`Pivot: ${new Date(fixture.expectedEvents[0]!.identity.pivotOpenTimeMs).toISOString()}`);
    await expect(firstEvent).toContainText(`Known at close: ${new Date(fixture.expectedEvents[0]!.effectiveCloseTimeMs).toISOString()}`);
    await expect(firstEvent).toHaveAttribute("data-event-open-ms", String(fixture.committed[23]!.openTimeMs));
    await expect(page.getByRole("region", { name: "Unverified preview" })).toContainText(new Date(previewOpenTimeMs).toISOString());
    await expect(page.getByText("427 closed bars", { exact: false })).toBeVisible();

    const confirmed = page.locator("rect[data-zone-phase='confirmed']");
    const before = await confirmed.getAttribute("x");
    const chartBounds = await page.locator("[data-testid='candlestick-chart']").boundingBox();
    expect(chartBounds).not.toBeNull();
    const dragY = chartBounds!.y + chartBounds!.height / 2;
    const dragX = chartBounds!.x + chartBounds!.width / 2;
    await page.mouse.move(dragX, dragY);
    await page.mouse.down();
    await page.mouse.move(dragX - 180, dragY, { steps: 10 });
    await page.mouse.up();
    await expect.poll(() => confirmed.getAttribute("x")).not.toBe(before);
    const movedX = await confirmed.getAttribute("x");
    await page.setViewportSize({ width: 1120, height: 900 });
    await expect.poll(() => confirmed.getAttribute("x")).not.toBe(movedX);
    expect(Number(await confirmed.getAttribute("width"))).toBeGreaterThan(0);

    store(db, { ...fixture.committed[0]!, close: "40001" }, "correction");
    await page.getByRole("button", { name: "Refresh snapshot" }).click();
    await expect(page.getByText("Analysis rebuilding.")).toBeVisible();
    await expect(page.locator(".event-list li")).toHaveCount(0);
    await expect(page.locator("rect[data-zone-phase]")).toHaveCount(0);
  } finally {
    http.events.closeAll();
    if (http.server.listening) await new Promise<void>((resolve) => http.server.close(() => resolve()));
    db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("empty snapshots and failed refresh have clear states", async ({ page }) => {
  await installControlledEventSource(page);
  const identity = { venue: "BINANCE_SPOT", symbol: "BTCUSDT", interval: "1h" };
  let fail = false;
  await page.route("**/api/**", async (route) => {
    if (fail) {
      await route.fulfill({ status: 503, json: { error: "unavailable" } });
      return;
    }
    const candleRoute = new URL(route.request().url()).pathname === "/api/candles";
    await route.fulfill({ json: candleRoute
      ? { apiVersion: 1, ...identity, quality: null, lastEventSequence: 0,
        candles: [], nextBeforeOpenTimeMs: null, preview: null }
      : { apiVersion: 1, ...identity, quality: null, lastEventSequence: 0,
        projection: { status: "warming", generation: null, analysisStartOpenTimeMs: null,
          lastProcessedCloseTimeMs: null, processedBars: 0, events: [] } } });
  });
  await page.goto("/");
  await expect(page.getByText("No committed candles are available.")).toBeVisible();
  await expect(page.getByText("Analysis warming up.")).toBeVisible();
  fail = true;
  await page.getByRole("button", { name: "Refresh snapshot" }).click();
  await expect(page.getByRole("alert")).toContainText("Local API unavailable");
});

test("reconnect after a missed rebuild removes the previous generation without manual refresh", async ({ page }) => {
  await installControlledEventSource(page);
  const directory = mkdtempSync(join(tmpdir(), "atlas-browser-reconnect-"));
  const db = openDatabase(join(directory, "atlas.sqlite"));
  const http = createAtlasHttpServer(db);
  try {
    for (let index = 0; index < 400; index += 1) store(db, flat(index));
    for (const candle of fixture.committed) store(db, candle);
    verify(db, fixture.committed.at(-1)!);
    expect(refreshZoneProjection(db, fixture.committed.at(-1)!.closeTimeMs + 1).generation).toBe(1);
    await new Promise<void>((resolve, reject) => {
      http.server.once("error", reject);
      http.server.listen(0, "127.0.0.1", resolve);
    });
    const baseUrl = `http://127.0.0.1:${(http.server.address() as AddressInfo).port}`;
    await page.route("**/api/**", async (route) => {
      const target = new URL(route.request().url());
      const response = await fetch(`${baseUrl}${target.pathname}${target.search}`);
      await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: await response.text() });
    });
    await page.goto("/");
    await expect(page.locator(".event-list li")).toHaveCount(4);
    await expect(page.locator("rect[data-zone-phase]")).toHaveCount(2);
    const initialSequence = await page.locator(".status-row").textContent();

    const previewOpenTimeMs = fixture.committed.at(-1)!.openTimeMs + HOUR_MS;
    await page.evaluate((openTimeMs) => {
      const streams = (window as typeof window & { __atlasStreams: Array<{ preview: (value: object | null) => void }> }).__atlasStreams;
      streams[0]!.preview({ venue: "BINANCE_SPOT", symbol: "BTCUSDT", interval: "1h",
        openTimeMs, closeTimeMs: openTimeMs + 3_600_000 - 1, eventTimeMs: openTimeMs + 1,
        open: "40000", high: "40003", low: "39998", close: "40001", baseVolume: "2",
        closed: false, source: "websocket" });
    }, previewOpenTimeMs);
    await expect(page.getByRole("region", { name: "Unverified preview" })).toContainText(new Date(previewOpenTimeMs).toISOString());
    await page.evaluate(() => {
      (window as typeof window & { __atlasStreams: Array<{ preview: (value: null) => void }> }).__atlasStreams[0]!.preview(null);
    });
    await expect(page.getByRole("region", { name: "Unverified preview" })).toContainText("No provisional candle");
    expect(await page.locator(".status-row").textContent()).toBe(initialSequence);

    // An equal low removes the approved fixture's strict pivot and all four old events.
    store(db, { ...fixture.committed[19]!, low: "39994" }, "correction");
    expect(refreshZoneProjection(db, fixture.committed.at(-1)!.closeTimeMs + 2).generation).toBe(2);
    await page.evaluate(() => {
      (window as typeof window & { __atlasStreams: Array<{ fail: () => void }> }).__atlasStreams[0]!.fail();
    });
    await expect(page.getByText("Live updates reconnecting. Zone overlays are hidden.")).toBeVisible();
    await expect(page.locator("rect[data-zone-phase]")).toHaveCount(0);
    await expect(page.locator(".status-row")).toContainText("Generation: 2");
    await expect(page.locator(".event-list li")).toHaveCount(0);
    await expect(page.locator(".status-row")).toContainText("Projection: ready");
    const secondUrl = await page.evaluate(() => {
      return (window as typeof window & { __atlasStreams: Array<{ url: string }> }).__atlasStreams[1]?.url;
    });
    expect(secondUrl).toMatch(/\/api\/events\?after=\d+$/);
  } finally {
    http.events.closeAll();
    if (http.server.listening) await new Promise<void>((resolve) => http.server.close(() => resolve()));
    db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
