import { createHash } from "node:crypto";
import type { VerifiedCandleInput } from "../storage/candle-store.ts";

export const HOUR_MS = 3_600_000;

export class InvalidKlineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidKlineError";
  }
}

/** Read only the identity needed to check a whole page before writing any rows. */
export function klineOpenTime(row: unknown): number {
  if (!Array.isArray(row) || !Number.isSafeInteger(row[0]) || row[0] < 0 || row[0] % HOUR_MS !== 0) {
    throw new InvalidKlineError("Kline open time is not an aligned UTC millisecond timestamp");
  }
  return row[0] as number;
}

export function canonicalDecimal(value: unknown, allowZero: boolean): string {
  if (typeof value !== "string" || !/^\d+(?:\.\d+)?$/.test(value)) {
    throw new InvalidKlineError("Kline OHLCV must be a plain nonnegative decimal string");
  }
  const [rawWhole, rawFraction = ""] = value.split(".");
  const whole = rawWhole.replace(/^0+(?=\d)/, "");
  const fraction = rawFraction.replace(/0+$/, "");
  const normalized = fraction.length > 0 ? `${whole}.${fraction}` : whole;
  if (!allowZero && normalized === "0") throw new InvalidKlineError("Kline price must be positive");
  return normalized;
}

/** Compare canonical nonnegative decimals exactly, without a floating-point conversion. */
export function compareDecimals(left: string, right: string): number {
  const [leftWhole, leftFraction = ""] = left.split(".");
  const [rightWhole, rightFraction = ""] = right.split(".");
  if (leftWhole.length !== rightWhole.length) return Math.sign(leftWhole.length - rightWhole.length);
  if (leftWhole !== rightWhole) return leftWhole < rightWhole ? -1 : 1;
  const width = Math.max(leftFraction.length, rightFraction.length);
  const leftPadded = leftFraction.padEnd(width, "0");
  const rightPadded = rightFraction.padEnd(width, "0");
  return leftPadded === rightPadded ? 0 : leftPadded < rightPadded ? -1 : 1;
}

export function normalizeRestKline(row: unknown, observedAtMs: number): VerifiedCandleInput {
  const openTimeMs = klineOpenTime(row);
  if (!Array.isArray(row) || row.length !== 12) throw new InvalidKlineError("Kline must contain exactly 12 fields");
  const closeTimeMs = row[6];
  if (!Number.isSafeInteger(closeTimeMs) || closeTimeMs !== openTimeMs + HOUR_MS - 1) {
    throw new InvalidKlineError("Kline close time does not match its UTC hour");
  }
  if (!Number.isSafeInteger(observedAtMs) || observedAtMs < closeTimeMs + 1) {
    throw new InvalidKlineError("Kline has not closed at the observation time");
  }

  const open = canonicalDecimal(row[1], false);
  const high = canonicalDecimal(row[2], false);
  const low = canonicalDecimal(row[3], false);
  const close = canonicalDecimal(row[4], false);
  const baseVolume = canonicalDecimal(row[5], true);
  if (compareDecimals(low, high) > 0 || compareDecimals(low, open) > 0 || compareDecimals(low, close) > 0
      || compareDecimals(open, high) > 0 || compareDecimals(close, high) > 0) {
    throw new InvalidKlineError("Kline OHLC values are inconsistent");
  }

  let source: string;
  try {
    source = JSON.stringify(row);
  } catch {
    throw new InvalidKlineError("Kline is not JSON serializable");
  }
  return {
    venue: "BINANCE_SPOT", symbol: "BTCUSDT", interval: "1h", openTimeMs,
    closeTimeMs, open, high, low, close, baseVolume,
    closed: true, source: "rest", observedAtMs,
    sourceHash: createHash("sha256").update(source).digest("hex"),
  };
}
