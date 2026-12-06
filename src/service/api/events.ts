import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { API_VERSION, ApiInputError, SERIES, serializePreview, type Preview } from "./snapshots.ts";
import { lastEventSequence, readEventsAfter } from "../storage/event-log.ts";

const POLL_MS = 250;
const HEARTBEAT_MS = 15_000;
const BATCH_SIZE = 100;

function cursorValue(text: string, name: string): number {
  if (!/^(0|[1-9]\d*)$/.test(text)) throw new ApiInputError(`${name} must be a nonnegative sequence`);
  const value = Number(text);
  if (!Number.isSafeInteger(value)) throw new ApiInputError(`${name} exceeds the safe integer range`);
  return value;
}

function requestedCursor(request: IncomingMessage, params: URLSearchParams, current: number): number {
  for (const key of params.keys()) {
    if (key !== "after") throw new ApiInputError(`Unsupported parameter ${key}`);
  }
  const values = params.getAll("after");
  if (values.length > 1) throw new ApiInputError("Duplicate after parameter");
  const header = request.headers["last-event-id"];
  if (Array.isArray(header)) throw new ApiInputError("Duplicate Last-Event-ID header");
  const cursor = header !== undefined ? cursorValue(header, "Last-Event-ID")
    : values[0] !== undefined ? cursorValue(values[0], "after") : current;
  if (cursor > current) throw new ApiInputError("Event sequence is ahead of this database");
  return cursor;
}

interface Client {
  response: ServerResponse;
  sendPreview(preview: Preview | null): void;
  close(): void;
}

/** Polls the durable log, so committed events remain replayable across service restarts. */
export class EventStream {
  private readonly clients = new Set<Client>();
  private readonly database: DatabaseSync;

  constructor(database: DatabaseSync) { this.database = database; }

  accept(request: IncomingMessage, response: ServerResponse, params: URLSearchParams): void {
    let cursor = requestedCursor(request, params, lastEventSequence(this.database));
    response.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    response.flushHeaders();
    let waitingDrain = false;
    let closed = false;
    let pollTimer: ReturnType<typeof setInterval>;
    let heartbeatTimer: ReturnType<typeof setInterval>;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(pollTimer);
      clearInterval(heartbeatTimer);
      this.clients.delete(client);
    };
    const pump = () => {
      if (closed || waitingDrain) return;
      try {
        const events = readEventsAfter(this.database, cursor, BATCH_SIZE);
        for (const event of events) {
          const data = { apiVersion: API_VERSION, sequence: event.sequence, type: event.type,
            payload: event.payload, createdAtMs: event.createdAtMs };
          cursor = event.sequence;
          if (!response.write(`id: ${event.sequence}\nevent: ${event.type}\ndata: ${JSON.stringify(data)}\n\n`)) {
            waitingDrain = true;
            response.once("drain", () => { waitingDrain = false; pump(); });
            return;
          }
        }
        if (events.length === BATCH_SIZE) setImmediate(pump);
      } catch {
        cleanup();
        response.destroy();
      }
    };
    const client: Client = {
      response,
      sendPreview: (preview) => {
        if (closed || waitingDrain) return;
        const data = { apiVersion: API_VERSION, ...SERIES,
          preview: serializePreview(preview) };
        try {
          if (!response.write(`event: candle.preview\ndata: ${JSON.stringify(data)}\n\n`)) {
            waitingDrain = true;
            response.once("drain", () => { waitingDrain = false; pump(); });
          }
        } catch {
          cleanup();
          response.destroy();
        }
      },
      close: () => { cleanup(); response.end(); },
    };
    this.clients.add(client);
    response.on("close", cleanup);
    response.on("error", cleanup);
    pollTimer = setInterval(pump, POLL_MS);
    heartbeatTimer = setInterval(() => {
      if (!closed && !waitingDrain) {
        try { response.write(": heartbeat\n\n"); }
        catch { cleanup(); response.destroy(); }
      }
    }, HEARTBEAT_MS);
    pump();
  }

  publishPreview(preview: Preview | null): void {
    for (const client of this.clients) client.sendPreview(preview);
  }

  closeAll(): void {
    for (const client of [...this.clients]) client.close();
  }
}
