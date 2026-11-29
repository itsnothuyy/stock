export const BINANCE_MARKET_DATA_URL = "https://data-api.binance.vision";

export type KlineFetch = (url: URL, init: RequestInit) => Promise<Response>;

export interface KlinePage {
  rows: unknown;
  weightHeaders: Record<string, string>;
}

export class BinanceHttpError extends Error {
  readonly status: number;
  readonly retryAfter: string | null;

  constructor(status: number, retryAfter: string | null) {
    super(`Binance klines returned HTTP ${status}`);
    this.name = "BinanceHttpError";
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

export class BinanceBodyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BinanceBodyError";
  }
}

/** Fetch one explicitly bounded UTC page from Binance Spot's public REST host. */
export async function fetchKlinePage(
  startOpenTimeMs: number,
  endOpenTimeMs: number,
  limit: number,
  fetchImpl: KlineFetch = fetch,
): Promise<KlinePage> {
  if (!Number.isSafeInteger(startOpenTimeMs) || !Number.isSafeInteger(endOpenTimeMs)
      || !Number.isSafeInteger(endOpenTimeMs + 3_600_000 - 1)
      || endOpenTimeMs < startOpenTimeMs || !Number.isInteger(limit) || limit < 1 || limit > 1_000) {
    throw new RangeError("Binance kline page bounds must be safe and limit must be 1..1000");
  }
  const url = new URL("/api/v3/klines", BINANCE_MARKET_DATA_URL);
  url.searchParams.set("symbol", "BTCUSDT");
  url.searchParams.set("interval", "1h");
  url.searchParams.set("timeZone", "0");
  url.searchParams.set("startTime", String(startOpenTimeMs));
  url.searchParams.set("endTime", String(endOpenTimeMs + 3_600_000 - 1));
  url.searchParams.set("limit", String(limit));

  const response = await fetchImpl(url, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new BinanceHttpError(response.status, response.headers.get("retry-after"));

  let rows: unknown;
  try {
    rows = await response.json();
  } catch (error) {
    if (error instanceof Error && error.name !== "SyntaxError") throw error;
    throw new BinanceBodyError("Binance klines response is not valid JSON");
  }
  const weightHeaders: Record<string, string> = {};
  for (const [name, value] of response.headers) {
    if (name.toLowerCase().startsWith("x-mbx-used-weight-")) weightHeaders[name] = value;
  }
  return { rows, weightHeaders };
}

/** Binance documents Retry-After as seconds; HTTP-date is accepted defensively. */
export function retryAfterMs(value: string | null, nowMs: number): number | null {
  if (value === null) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return nowMs + Math.ceil(seconds * 1000);
  const dateMs = Date.parse(value);
  return Number.isFinite(dateMs) && dateMs >= nowMs ? dateMs : null;
}
