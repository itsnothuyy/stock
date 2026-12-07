import assert from "node:assert/strict";
import test from "node:test";
import type { LoadedSnapshots } from "../src/client/api.ts";
import { LiveSync, type LiveView } from "../src/client/live-sync.ts";

const identity = { venue: "BINANCE_SPOT", symbol: "BTCUSDT", interval: "1h" } as const;

function snapshot(sequence: number, generation = 1): Extract<LoadedSnapshots, { kind: "coherent" }> {
  return { kind: "coherent",
    candles: { apiVersion: 1, ...identity, candles: [], quality: null,
      nextBeforeOpenTimeMs: null, lastEventSequence: sequence, preview: null },
    zones: { apiVersion: 1, ...identity, quality: null, lastEventSequence: sequence,
      projection: { status: "ready", generation, analysisStartOpenTimeMs: 0,
        lastProcessedCloseTimeMs: 3_599_999, processedBars: 400, events: [] } } };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

class FakeStream extends EventTarget {
  onopen: ((event: Event) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  closed = false;
  readonly url: string;
  constructor(url: string) { super(); this.url = url; }
  open(): void { this.onopen?.(new Event("open")); }
  fail(): void { this.onerror?.(new Event("error")); }
  close(): void { this.closed = true; }
  durable(type: string, sequence: number): void {
    this.dispatchEvent(new MessageEvent(type, { lastEventId: String(sequence),
      data: JSON.stringify({ apiVersion: 1, sequence, type, payload: {}, createdAtMs: 0 }) }));
  }
  preview(value: object | null): void {
    this.dispatchEvent(new MessageEvent("candle.preview", { data: JSON.stringify({ apiVersion: 1, ...identity, preview: value }) }));
  }
}

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

test("snapshot cursor bridges the subscription race and duplicate notifications are ignored", async () => {
  const sources: FakeStream[] = [];
  const reads: number[] = [];
  const views: LiveView[] = [];
  const sync = new LiveSync((view) => views.push(view), {
    load: async () => { reads.push(1); return snapshot(reads.length === 1 ? 5 : 6); },
    openStream: (url) => { const source = new FakeStream(url); sources.push(source); return source as unknown as EventSource; },
  });
  sync.start();
  await tick();
  assert.equal(sources[0]?.url, "/api/events?after=5");
  sources[0]!.open();
  sources[0]!.durable("projection.updated", 6);
  await tick();
  assert.equal(sync.current.loaded?.candles.lastEventSequence, 6);
  sources[0]!.durable("projection.updated", 6);
  await tick();
  assert.equal(reads.length, 2);
  assert.equal(views.at(-1)?.connected, true);
  sync.stop();
  assert.equal(sources[0]?.closed, true);
});

test("an event during a read cannot publish the older generation", async () => {
  const second = deferred<LoadedSnapshots>();
  const sources: FakeStream[] = [];
  const calls: number[] = [];
  const sync = new LiveSync(() => {}, {
    load: async () => {
      calls.push(1);
      return calls.length === 1 ? snapshot(5) : calls.length === 2 ? second.promise : snapshot(7, 2);
    },
    openStream: (url) => { const source = new FakeStream(url); sources.push(source); return source as unknown as EventSource; },
  });
  sync.start();
  await tick();
  sources[0]!.open();
  sources[0]!.durable("bar.committed", 6);
  await tick();
  sources[0]!.durable("projection.rebuilt", 7);
  second.resolve(snapshot(6));
  await tick();
  assert.equal(calls.length, 3);
  assert.equal(sync.current.loaded?.kind === "coherent" ? sync.current.loaded.zones.projection.generation : null, 2);
  assert.equal(sync.current.loaded?.candles.lastEventSequence, 7);
  sync.stop();
});

test("a sequence gap or connection loss hides zones and resumes from a fresh snapshot", async () => {
  const sources: FakeStream[] = [];
  const reads = [snapshot(5), snapshot(7, 2), snapshot(8, 3)];
  const sync = new LiveSync(() => {}, {
    load: async () => reads.shift()!, retryBaseMs: 0,
    openStream: (url) => { const source = new FakeStream(url); sources.push(source); return source as unknown as EventSource; },
  });
  sync.start();
  await tick();
  sources[0]!.open();
  sources[0]!.durable("projection.rebuilt", 7);
  assert.equal(sync.current.connected, false);
  assert.equal(sync.current.syncing, true);
  assert.equal(sources[0]?.closed, true);
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(sources[1]?.url, "/api/events?after=7");
  sources[1]!.open();
  sources[1]!.fail();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(sources[2]?.url, "/api/events?after=8");
  sync.stop();
});

test("preview updates and clears without touching the durable cursor or candles", async () => {
  const sources: FakeStream[] = [];
  let reads = 0;
  const sync = new LiveSync(() => {}, {
    load: async () => { reads += 1; return snapshot(5); },
    openStream: (url) => { const source = new FakeStream(url); sources.push(source); return source as unknown as EventSource; },
  });
  sync.start();
  await tick();
  sources[0]!.open();
  sources[0]!.preview({ ...identity, openTimeMs: 3_600_000, closeTimeMs: 7_199_999,
    open: "100", high: "101", low: "99", close: "100", baseVolume: "0",
    closed: false, source: "websocket", eventTimeMs: 3_600_001 });
  assert.equal(sync.current.preview?.close, "100");
  assert.equal(sync.current.loaded?.candles.lastEventSequence, 5);
  sources[0]!.preview(null);
  assert.equal(sync.current.preview, null);
  assert.equal(reads, 1);
  sync.stop();
  sources[0]!.durable("bar.committed", 6);
  assert.equal(reads, 1);
});

test("a changing snapshot retries before opening the stream, and malformed frames recover", async () => {
  const sources: FakeStream[] = [];
  let reads = 0;
  const sync = new LiveSync(() => {}, {
    load: async () => {
      reads += 1;
      return reads === 1 ? { kind: "changing", candles: snapshot(5).candles } : snapshot(reads === 2 ? 5 : 6);
    },
    retryBaseMs: 20,
    openStream: (url) => { const source = new FakeStream(url); sources.push(source); return source as unknown as EventSource; },
  });
  sync.start();
  await tick();
  assert.equal(sync.current.loaded?.kind, "changing");
  assert.equal(sources.length, 0);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(sources[0]?.url, "/api/events?after=5");
  sources[0]!.open();
  sources[0]!.dispatchEvent(new MessageEvent("bar.committed", { lastEventId: "6", data: "invalid json" }));
  assert.equal(sync.current.connected, false);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(sources[1]?.url, "/api/events?after=6");
  sync.stop();
});

test("stopping aborts an in-flight snapshot and never opens a stream", async () => {
  const pending = deferred<LoadedSnapshots>();
  const request = { signal: null as AbortSignal | null };
  let opened = 0;
  const sync = new LiveSync(() => {}, {
    load: async (requestSignal) => { request.signal = requestSignal; return pending.promise; },
    openStream: () => { opened += 1; throw new Error("Unexpected stream"); },
  });
  sync.start();
  sync.stop();
  assert.equal(request.signal?.aborted, true);
  pending.resolve(snapshot(1));
  await tick();
  assert.equal(opened, 0);
});
