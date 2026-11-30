import WebSocket from "ws";
import { canonicalDecimal, compareDecimals, HOUR_MS } from "./kline-validation.ts";

export const BINANCE_KLINE_STREAM_URL = "wss://data-stream.binance.vision:443/ws/btcusdt@kline_1h";

export interface StreamSocket {
  on(event: "open", listener: () => void): this;
  on(event: "message", listener: (data: unknown) => void): this;
  on(event: "close", listener: () => void): this;
  on(event: "error", listener: (error: Error) => void): this;
  close(): void;
  terminate?(): void;
}

export type StreamConnector = () => StreamSocket;

/** ws sends a matching pong for server pings by default. */
export const connectBinanceStream: StreamConnector = () => new WebSocket(BINANCE_KLINE_STREAM_URL, { autoPong: true, handshakeTimeout: 10_000 });

export type StreamUpdate =
  | { kind: "preview"; openTimeMs: number; eventTimeMs: number; open: string; high: string; low: string; close: string; baseVolume: string }
  | { kind: "close_hint"; openTimeMs: number; closeTimeMs: number }
  | { kind: "server_shutdown" };

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/** Reject malformed or wrong-series messages before they can affect preview or reconciliation. */
export function parseStreamUpdate(data: unknown): StreamUpdate | null {
  let decoded: unknown;
  try {
    decoded = JSON.parse(typeof data === "string" ? data : String(data));
  } catch {
    return null;
  }
  const message = object(decoded);
  if (!message) return null;
  if (message.e === "serverShutdown") return { kind: "server_shutdown" };
  if (message.e !== "kline" || message.s !== "BTCUSDT") return null;
  const kline = object(message.k);
  if (!kline || kline.s !== "BTCUSDT" || kline.i !== "1h" || typeof kline.x !== "boolean") return null;
  const openTimeMs = kline.t;
  const closeTimeMs = kline.T;
  const eventTimeMs = message.E;
  if (!Number.isSafeInteger(openTimeMs) || !Number.isSafeInteger(closeTimeMs) || !Number.isSafeInteger(eventTimeMs)
      || (openTimeMs as number) < 0 || (openTimeMs as number) % HOUR_MS !== 0
      || closeTimeMs !== (openTimeMs as number) + HOUR_MS - 1
      || (eventTimeMs as number) < (openTimeMs as number)) return null;
  if (kline.x) return { kind: "close_hint", openTimeMs: openTimeMs as number, closeTimeMs: closeTimeMs as number };
  try {
    const open = canonicalDecimal(kline.o, false);
    const high = canonicalDecimal(kline.h, false);
    const low = canonicalDecimal(kline.l, false);
    const close = canonicalDecimal(kline.c, false);
    const baseVolume = canonicalDecimal(kline.v, true);
    if (compareDecimals(low, high) > 0 || compareDecimals(low, open) > 0 || compareDecimals(low, close) > 0
        || compareDecimals(open, high) > 0 || compareDecimals(close, high) > 0) return null;
    return { kind: "preview", openTimeMs: openTimeMs as number, eventTimeMs: eventTimeMs as number,
      open, high, low, close, baseVolume };
  } catch {
    return null;
  }
}
