/** Pure-rule input contracts. This module must not import service or UI code. */
export type Venue = "BINANCE_SPOT";
export type Interval = "1h";
export type ZoneSide = "support" | "resistance";
export type ZoneAction = "candidate" | "confirmed" | "touched" | "invalidated";

export interface CandleIdentity {
  venue: Venue;
  symbol: "BTCUSDT";
  interval: Interval;
  openTimeMs: number;
}

export interface ClosedCandle extends CandleIdentity {
  closeTimeMs: number;
  open: string;
  high: string;
  low: string;
  close: string;
  baseVolume: string;
  closed: true;
  revision: number;
}

export interface ZoneIdentity {
  venue: Venue;
  symbol: "BTCUSDT";
  interval: Interval;
  pivotOpenTimeMs: number;
  side: ZoneSide;
  ruleVersion: "structure-pressure-v1";
}

export interface ZoneEvent {
  identity: ZoneIdentity;
  action: ZoneAction;
  effectiveCloseTimeMs: number;
  lower: string;
  upper: string;
}
