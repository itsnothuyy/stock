import type { DatabaseSync } from "node:sqlite";
import { getSeriesQuality, setSeriesQuality } from "../storage/series-quality.ts";
import { backfillClosedHours, type BackfillResult } from "./backfill.ts";
import type { KlineFetch } from "./binance-rest.ts";
import { connectBinanceStream, parseStreamUpdate, type StreamConnector, type StreamSocket, type StreamUpdate } from "./binance-stream.ts";
import { HOUR_MS } from "./kline-validation.ts";
import { chooseSyncRange } from "./sync-range.ts";

const SETTLE_MS = 2_000;
const WATCHDOG_MS = 120_000;

export interface CoordinatorClock {
  now(): number;
  setTimeout(callback: () => void, delayMs: number): ReturnType<typeof setTimeout>;
  clearTimeout(timer: ReturnType<typeof setTimeout>): void;
  random(): number;
}

const systemClock: CoordinatorClock = {
  now: Date.now,
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: (timer) => clearTimeout(timer),
  random: Math.random,
};

export interface CoordinatorOptions {
  connect?: StreamConnector;
  fetchImpl?: KlineFetch;
  clock?: CoordinatorClock;
  log?: (message: string) => void;
  onBackfill?: (result: BackfillResult) => void | Promise<void>;
  onPreview?: (preview: Extract<StreamUpdate, { kind: "preview" }> | null) => void;
}

/** Serializes REST reconciliation while the stream supplies provisional previews and close hints. */
export class MarketDataCoordinator {
  readonly pending = new Map<number, number>();
  preview: Extract<StreamUpdate, { kind: "preview" }> | null = null;
  lastResult: BackfillResult | null = null;

  private readonly connect: StreamConnector;
  private readonly database: DatabaseSync;
  private readonly fetchImpl: KlineFetch | undefined;
  private readonly clock: CoordinatorClock;
  private readonly log: (message: string) => void;
  private readonly onBackfill: ((result: BackfillResult) => void | Promise<void>) | undefined;
  private readonly onPreview: CoordinatorOptions["onPreview"];
  private socket: StreamSocket | null = null;
  private pumpTimer: ReturnType<typeof setTimeout> | null = null;
  private pumpDueMs = Number.POSITIVE_INFINITY;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private watchdogTimer: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<void> | null = null;
  private postRunDueMs: number | null = null;
  private stopped = false;
  private started = false;
  private failures = 0;
  private reconnects = 0;
  private continuationOpenTimeMs: number | null = null;
  private retryNotBeforeMs = 0;

  constructor(database: DatabaseSync, options: CoordinatorOptions = {}) {
    this.database = database;
    this.connect = options.connect ?? connectBinanceStream;
    this.fetchImpl = options.fetchImpl;
    this.clock = options.clock ?? systemClock;
    this.log = options.log ?? ((message) => console.info(`[market-data] ${message}`));
    this.onBackfill = options.onBackfill;
    this.onPreview = options.onPreview;
  }

  start(): void {
    if (this.started) throw new Error("Market data coordinator already started");
    this.started = true;
    this.openSocket();
    this.scheduleWatchdog();
  }

  private openSocket(): void {
    if (this.stopped) return;
    let socket: StreamSocket;
    try {
      socket = this.connect();
    } catch (error) {
      this.log(`WebSocket connect failed: ${String(error)}`);
      this.scheduleReconnect();
      return;
    }
    this.socket = socket;
    socket.on("open", () => {
      if (this.stopped || this.socket !== socket) return;
      this.log("WebSocket connected; starting REST catch-up");
      this.queuePump(0);
    });
    socket.on("message", (data) => {
      if (this.stopped || this.socket !== socket) return;
      const update = parseStreamUpdate(data);
      if (!update) return;
      if (update.kind === "server_shutdown") {
        this.log("Binance requested WebSocket reconnection");
        this.closeSocket(socket);
        this.onSocketClosed(socket);
      } else if (update.kind === "preview") {
        const currentHour = Math.floor(this.clock.now() / HOUR_MS) * HOUR_MS;
        if (update.openTimeMs !== currentHour || this.pending.has(update.openTimeMs)) return;
        if (!this.preview || update.openTimeMs > this.preview.openTimeMs
          || (update.openTimeMs === this.preview.openTimeMs && update.eventTimeMs > this.preview.eventTimeMs)) {
          this.preview = update;
          this.onPreview?.(update);
        }
      } else {
        if (this.preview?.openTimeMs === update.openTimeMs) {
          this.preview = null;
          this.onPreview?.(null);
        }
        if (!this.pending.has(update.openTimeMs)) {
          const eligibleAtMs = update.closeTimeMs + 1 + SETTLE_MS;
          this.pending.set(update.openTimeMs, eligibleAtMs);
          this.markUncurrent("Close hint awaits REST reconciliation");
          this.queuePump(Math.max(0, eligibleAtMs - this.clock.now()));
        }
      }
    });
    socket.on("error", (error) => {
      if (this.stopped || this.socket !== socket) return;
      this.log(`WebSocket error: ${error.message}`);
      this.closeSocket(socket);
      this.onSocketClosed(socket);
    });
    socket.on("close", () => this.onSocketClosed(socket));
  }

  private onSocketClosed(socket: StreamSocket): void {
    if (this.stopped || this.socket !== socket) return;
    this.socket = null;
    if (this.preview) {
      this.preview = null;
      this.onPreview?.(null);
    }
    this.markUncurrent("WebSocket disconnected; REST catch-up required");
    this.scheduleReconnect();
  }

  private closeSocket(socket: StreamSocket): void {
    try { socket.close(); } catch { socket.terminate?.(); }
  }

  private markUncurrent(reason: string): void {
    const quality = getSeriesQuality(this.database);
    if (quality?.status === "current") {
      setSeriesQuality(this.database, { ...quality, status: "stale", reason, updatedAtMs: this.clock.now() });
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer !== null) return;
    const ceiling = Math.min(60_000, 1_000 * 2 ** Math.min(this.reconnects++, 6));
    const delay = Math.min(60_000, Math.max(1_000, Math.floor(ceiling * (0.5 + this.clock.random()))));
    this.log(`WebSocket reconnect in ${delay} ms`);
    this.reconnectTimer = this.clock.setTimeout(() => {
      this.reconnectTimer = null;
      this.openSocket();
    }, delay);
  }

  private scheduleWatchdog(): void {
    if (this.stopped) return;
    const now = this.clock.now();
    const currentBoundary = Math.floor(now / HOUR_MS) * HOUR_MS;
    const due = (now < currentBoundary + WATCHDOG_MS ? currentBoundary : currentBoundary + HOUR_MS) + WATCHDOG_MS;
    this.watchdogTimer = this.clock.setTimeout(() => {
      this.watchdogTimer = null;
      this.queuePump(0);
      this.scheduleWatchdog();
    }, due - now);
  }

  private queuePump(delayMs: number): void {
    if (this.stopped) return;
    delayMs = Math.max(delayMs, this.retryNotBeforeMs - this.clock.now());
    if (this.running) {
      const due = this.clock.now() + delayMs;
      this.postRunDueMs = this.postRunDueMs === null ? due : Math.min(this.postRunDueMs, due);
      return;
    }
    const due = this.clock.now() + delayMs;
    if (this.pumpTimer !== null && due >= this.pumpDueMs) return;
    if (this.pumpTimer !== null) this.clock.clearTimeout(this.pumpTimer);
    this.pumpDueMs = due;
    this.pumpTimer = this.clock.setTimeout(() => {
      this.pumpTimer = null;
      this.pumpDueMs = Number.POSITIVE_INFINITY;
      this.running = this.runPump().catch((error) => {
        this.log(`REST reconciliation failed: ${String(error)}`);
        this.markUncurrent("REST reconciliation failed");
        this.retryNotBeforeMs = this.clock.now() + this.failureDelay();
        this.queuePump(0);
      }).finally(() => {
        this.running = null;
        if (this.postRunDueMs !== null && !this.stopped) {
          const due = this.postRunDueMs;
          this.postRunDueMs = null;
          this.queuePump(Math.max(0, due - this.clock.now()));
        }
      });
    }, Math.max(0, delayMs));
  }

  private failureDelay(): number {
    return Math.min(300_000, 15_000 * 2 ** Math.min(this.failures++, 5));
  }

  private async runPump(): Promise<void> {
    const now = this.clock.now();
    const eligible = [...this.pending].filter(([, due]) => due <= now).map(([hour]) => hour);
    // Apply the same settling delay to catch-up, including a missed close hint.
    const range = chooseSyncRange(this.database, Math.max(0, now - SETTLE_MS), eligible);
    if (!range) {
      this.scheduleNextPending();
      return;
    }
    if (this.continuationOpenTimeMs !== null) {
      const missing = getSeriesQuality(this.database)?.missingFromOpenTimeMs;
      range.fromOpenTimeMs = Math.min(this.continuationOpenTimeMs, missing ?? this.continuationOpenTimeMs,
        ...eligible.filter((hour) => hour <= range.throughOpenTimeMs));
    }
    const result = await backfillClosedHours(this.database, { ...range, nowMs: now, fetchImpl: this.fetchImpl });
    this.lastResult = result;
    await this.onBackfill?.(result);
    const verified = new Set(result.validatedOpenTimeMs);
    for (const hour of this.pending.keys()) if (verified.has(hour)) this.pending.delete(hour);
    if (this.pending.size > 0) this.markUncurrent("Close hint awaits REST reconciliation");
    if (this.socket === null) this.markUncurrent("WebSocket disconnected; REST catch-up required");
    this.log(`REST pages=${result.pagesRequested} validated=${result.validatedOpenTimeMs.length} revisions=${result.revisionsAdded} quality=${result.quality.status} next=${result.nextOpenTimeMs ?? "none"}`);

    if (result.quality.status === "rate_limited") {
      this.continuationOpenTimeMs = result.nextOpenTimeMs;
      const floor = result.throttleStatus === 418 ? 300_000 : 60_000;
      this.retryNotBeforeMs = result.retryAfterMs === null
        ? this.clock.now() + floor : Math.max(this.clock.now() + 1_000, result.retryAfterMs);
      this.queuePump(0);
      return;
    }
    if (result.quality.status === "gap" || result.requestFailed || result.nextOpenTimeMs === range.fromOpenTimeMs) {
      this.continuationOpenTimeMs = null;
      this.retryNotBeforeMs = this.clock.now() + this.failureDelay();
      this.queuePump(0);
      return;
    }
    this.retryNotBeforeMs = 0;
    if (result.nextOpenTimeMs !== null) {
      this.continuationOpenTimeMs = result.nextOpenTimeMs;
      this.failures = 0;
      this.queuePump(0);
      return;
    }
    this.continuationOpenTimeMs = null;
    this.failures = 0;
    if (this.socket !== null && result.quality.status === "current") this.reconnects = 0;
    if (result.quality.status === "current" && this.pending.size === 0) this.postRunDueMs = null;
    this.scheduleNextPending();
  }

  private scheduleNextPending(): void {
    if (this.pending.size === 0) return;
    const earliest = Math.min(...this.pending.values());
    this.queuePump(Math.max(0, earliest - this.clock.now()));
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    for (const timer of [this.pumpTimer, this.reconnectTimer, this.watchdogTimer]) {
      if (timer !== null) this.clock.clearTimeout(timer);
    }
    this.pumpTimer = this.reconnectTimer = this.watchdogTimer = null;
    if (this.socket) this.closeSocket(this.socket);
    this.socket = null;
    if (this.running) await this.running;
  }
}
