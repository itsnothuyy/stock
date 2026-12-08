import { loadSnapshots, parsePreviewNotification, type LoadedSnapshots, type Preview } from "./api.ts";

const DURABLE_TYPES = ["bar.committed", "quality.changed", "projection.updated", "projection.rebuilt"] as const;

export interface LiveView {
  loaded: LoadedSnapshots | null;
  preview: Preview | null;
  syncing: boolean;
  connected: boolean;
  error: string | null;
}

export interface LiveSyncOptions {
  load?: (signal: AbortSignal) => Promise<LoadedSnapshots>;
  openStream?: (url: string) => EventSource;
  retryBaseMs?: number;
}

/** Durable notifications invalidate snapshots; they never patch a projection in place. */
export class LiveSync {
  private readonly onChange: (view: LiveView) => void;
  private readonly load: (signal: AbortSignal) => Promise<LoadedSnapshots>;
  private readonly openStream: (url: string) => EventSource;
  private readonly retryBaseMs: number;
  private view: LiveView = { loaded: null, preview: null, syncing: true, connected: false, error: null };
  private source: EventSource | null = null;
  private abort: AbortController | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryAttempt = 0;
  private requestId = 0;
  private previewVersion = 0;
  private observedSequence = 0;
  private loading = false;
  private rerun = false;
  private started = false;
  private stopped = false;

  constructor(onChange: (view: LiveView) => void, options: LiveSyncOptions = {}) {
    this.onChange = onChange;
    this.load = options.load ?? ((signal) => loadSnapshots(signal));
    this.openStream = options.openStream ?? ((url) => new EventSource(url));
    this.retryBaseMs = options.retryBaseMs ?? 1_000;
  }

  get current(): LiveView { return { ...this.view }; }

  start(): void {
    if (this.started || this.stopped) return;
    this.started = true;
    this.refresh();
  }

  refresh(): void {
    if (!this.started || this.stopped) return;
    this.clearRetry();
    this.view.syncing = true;
    this.emit();
    if (this.loading) {
      this.rerun = true;
      return;
    }
    void this.readSnapshots();
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.requestId += 1;
    this.abort?.abort();
    this.abort = null;
    this.loading = false;
    this.clearRetry();
    this.closeStream();
  }

  private emit(): void {
    if (!this.stopped) this.onChange({ ...this.view });
  }

  private clearRetry(): void {
    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  private scheduleRetry(): void {
    if (this.stopped || this.retryTimer !== null) return;
    const delay = Math.min(30_000, this.retryBaseMs * 2 ** Math.min(this.retryAttempt, 5));
    this.retryAttempt += 1;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.refresh();
    }, delay);
  }

  private closeStream(): void {
    const source = this.source;
    this.source = null;
    if (source) {
      source.onopen = null;
      source.onerror = null;
      source.close();
    }
  }

  private recover(reason: string): void {
    if (this.stopped) return;
    this.requestId += 1;
    this.abort?.abort();
    this.abort = null;
    this.loading = false;
    this.rerun = false;
    this.closeStream();
    this.observedSequence = 0;
    this.previewVersion += 1;
    this.view = { ...this.view, preview: null, syncing: true, connected: false, error: reason };
    this.emit();
    this.scheduleRetry();
  }

  private async readSnapshots(): Promise<void> {
    const id = ++this.requestId;
    const abort = new AbortController();
    this.abort = abort;
    this.loading = true;
    try {
      let olderReads = 0;
      for (;;) {
        this.rerun = false;
        const previewVersion = this.previewVersion;
        const result = await this.load(abort.signal);
        if (id !== this.requestId || this.stopped) return;
        if (result.kind === "changing") {
          this.view = { ...this.view, loaded: result, syncing: true, error: null };
          if (previewVersion === this.previewVersion) this.view.preview = result.candles.preview;
          this.emit();
          if (this.rerun) continue;
          this.scheduleRetry();
          return;
        }
        const sequence = result.candles.lastEventSequence;
        if (sequence < this.observedSequence) {
          olderReads += 1;
          if (olderReads >= 3) throw new Error("Snapshots did not reach the observed event sequence");
          continue;
        }
        if (this.rerun) continue;
        this.observedSequence = sequence;
        this.view = { ...this.view, loaded: result, syncing: false, error: null };
        if (previewVersion === this.previewVersion) this.view.preview = result.candles.preview;
        this.retryAttempt = 0;
        if (!this.source) this.connect(sequence);
        this.emit();
        return;
      }
    } catch (error) {
      if (id === this.requestId && !this.stopped && !abort.signal.aborted) this.recover(String(error));
    } finally {
      if (id === this.requestId) {
        this.loading = false;
        this.abort = null;
      }
    }
  }

  private connect(sequence: number): void {
    const source = this.openStream(`/api/events?after=${sequence}`);
    this.source = source;
    source.onopen = () => {
      if (this.source !== source || this.stopped) return;
      this.view.connected = true;
      this.emit();
    };
    source.onerror = () => {
      if (this.source === source) this.recover("Live event connection lost");
    };
    for (const type of DURABLE_TYPES) {
      source.addEventListener(type, (event) => {
        if (this.source === source) this.onDurable(type, event as MessageEvent);
      });
    }
    source.addEventListener("candle.preview", (event) => {
      if (this.source === source) this.onPreview(event as MessageEvent);
    });
  }

  private onDurable(type: typeof DURABLE_TYPES[number], event: MessageEvent): void {
    try {
      const data: unknown = JSON.parse(event.data as string);
      if (typeof data !== "object" || data === null || Array.isArray(data)) throw new Error("Invalid event envelope");
      const row = data as Record<string, unknown>;
      const sequence = row.sequence;
      if (row.apiVersion !== 1 || row.type !== type || !Number.isSafeInteger(sequence)
          || (sequence as number) < 1 || event.lastEventId !== String(sequence)) throw new Error("Invalid durable event");
      if ((sequence as number) <= this.observedSequence) return;
      if (sequence !== this.observedSequence + 1) {
        this.recover("Event sequence gap; reloading current snapshots");
        return;
      }
      this.observedSequence = sequence as number;
      this.refresh();
    } catch {
      this.recover("Invalid live event; reloading current snapshots");
    }
  }

  private onPreview(event: MessageEvent): void {
    try {
      const next = parsePreviewNotification(JSON.parse(event.data as string) as unknown);
      if (next && this.view.preview && next.eventTimeMs < this.view.preview.eventTimeMs) return;
      this.previewVersion += 1;
      this.view.preview = next;
      this.emit();
    } catch {
      this.recover("Invalid preview event; reloading current snapshots");
    }
  }
}
