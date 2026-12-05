import Decimal from "decimal.js";
import type { ClosedCandle, ZoneAction, ZoneEvent, ZoneIdentity, ZoneSide } from "./types.ts";

const HOUR_MS = 3_600_000;
const RULE_VERSION = "structure-pressure-v1" as const;
const HISTORY_LENGTH = 20;

export class InvalidZoneInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidZoneInputError";
  }
}

export interface EvaluatedCandle extends ClosedCandle {
  trueRange: string;
  /** Sum of the last 14 true ranges. Thresholds use this numerator without division. */
  atrSum14: string | null;
}

export interface LiveZone {
  identity: ZoneIdentity;
  lower: string;
  upper: string;
  status: "candidate" | "confirmed";
  recognizedAtBar: number;
  recognizedCloseTimeMs: number;
  confirmedCloseTimeMs: number | null;
}

export type ZoneLifecycleStatus = "none" | "candidate" | "confirmed" | "invalidated" | "expired";

export interface ZoneTransition {
  identity: ZoneIdentity;
  action: ZoneAction | "expired";
  from: ZoneLifecycleStatus;
  to: ZoneLifecycleStatus;
  effectiveCloseTimeMs: number;
}

/** JSON-only state; no Decimal instance, database handle, or clock is retained. */
export interface ZoneRuleState {
  ruleVersion: typeof RULE_VERSION;
  series: { venue: "BINANCE_SPOT"; symbol: "BTCUSDT"; interval: "1h" } | null;
  processedBars: number;
  lastOpenTimeMs: number | null;
  history: EvaluatedCandle[];
  liveZones: LiveZone[];
}

export interface ZoneStepResult {
  state: ZoneRuleState;
  events: ZoneEvent[];
  transitions: ZoneTransition[];
}

export interface ZoneSeriesResult extends ZoneStepResult {}

export function createZoneRuleState(): ZoneRuleState {
  return { ruleVersion: RULE_VERSION, series: null, processedBars: 0, lastOpenTimeMs: null, history: [], liveZones: [] };
}

function decimal(value: unknown, field: string, allowZero: boolean): string {
  if (typeof value !== "string" || !/^\d+(?:\.\d+)?$/.test(value)) {
    throw new InvalidZoneInputError(`${field} must be a plain decimal string`);
  }
  const parsed = new Decimal(value);
  if (!parsed.isFinite() || parsed.isNegative() || (!allowZero && parsed.isZero())) {
    throw new InvalidZoneInputError(`${field} is outside its permitted range`);
  }
  return parsed.toFixed();
}

function checkedCandle(candle: ClosedCandle, state: ZoneRuleState): ClosedCandle {
  if (candle.venue !== "BINANCE_SPOT" || candle.symbol !== "BTCUSDT" || candle.interval !== "1h") {
    throw new InvalidZoneInputError("Candle has the wrong venue, symbol, or interval");
  }
  if (candle.closed !== true) throw new InvalidZoneInputError("Only committed closed candles may enter the rule");
  if (!Number.isSafeInteger(candle.openTimeMs) || candle.openTimeMs < 0 || candle.openTimeMs % HOUR_MS !== 0
      || !Number.isSafeInteger(candle.closeTimeMs) || candle.closeTimeMs !== candle.openTimeMs + HOUR_MS - 1) {
    throw new InvalidZoneInputError("Candle timestamps must identify one aligned UTC hour in milliseconds");
  }
  if (!Number.isSafeInteger(candle.revision) || candle.revision < 1) {
    throw new InvalidZoneInputError("Candle revision must be a positive safe integer");
  }
  if (state.ruleVersion !== RULE_VERSION) throw new InvalidZoneInputError("Zone rule state has an incompatible version");
  if (state.series && (state.series.venue !== candle.venue || state.series.symbol !== candle.symbol || state.series.interval !== candle.interval)) {
    throw new InvalidZoneInputError("Candle does not match the state series");
  }
  if (state.lastOpenTimeMs !== null && candle.openTimeMs !== state.lastOpenTimeMs + HOUR_MS) {
    throw new InvalidZoneInputError("Candle is duplicated, out of order, or follows a gap");
  }

  const open = decimal(candle.open, "open", false);
  const high = decimal(candle.high, "high", false);
  const low = decimal(candle.low, "low", false);
  const close = decimal(candle.close, "close", false);
  const baseVolume = decimal(candle.baseVolume, "baseVolume", true);
  if (new Decimal(low).gt(open) || new Decimal(low).gt(close)
      || new Decimal(high).lt(open) || new Decimal(high).lt(close)) {
    throw new InvalidZoneInputError("Candle OHLC values are inconsistent");
  }
  return { ...candle, open, high, low, close, baseVolume };
}

/** Enough significant digits for the largest operand, its scale, and bounded 20-term sums. */
function mathFor(values: string[]): typeof Decimal {
  let wholeDigits = 1;
  let fractionalDigits = 0;
  for (const value of values) {
    const [whole, fraction = ""] = value.split(".");
    wholeDigits = Math.max(wholeDigits, whole.replace(/^0+/, "").length || 1);
    fractionalDigits = Math.max(fractionalDigits, fraction.length);
  }
  return Decimal.clone({ precision: Math.max(32, wholeDigits + fractionalDigits + 8) });
}

function identity(candle: ClosedCandle, side: ZoneSide): ZoneIdentity {
  return {
    venue: candle.venue, symbol: candle.symbol, interval: candle.interval,
    pivotOpenTimeMs: candle.openTimeMs, side, ruleVersion: RULE_VERSION,
  };
}

function event(zone: LiveZone, action: ZoneAction, closeTimeMs: number): ZoneEvent {
  return { identity: zone.identity, action, effectiveCloseTimeMs: closeTimeMs, lower: zone.lower, upper: zone.upper };
}

function transition(zone: LiveZone, action: ZoneTransition["action"], from: ZoneLifecycleStatus,
    to: ZoneLifecycleStatus, closeTimeMs: number): ZoneTransition {
  return { identity: zone.identity, action, from, to, effectiveCloseTimeMs: closeTimeMs };
}

function identityOrder(left: ZoneIdentity, right: ZoneIdentity): number {
  return left.pivotOpenTimeMs - right.pivotOpenTimeMs
    || (left.side === right.side ? 0 : left.side === "support" ? -1 : 1);
}

/** Process exactly one verified close; throwing leaves the caller's state untouched. */
export function advanceZoneRule(state: ZoneRuleState, input: ClosedCandle): ZoneStepResult {
  const candle = checkedCandle(input, state);
  const previous = state.history.at(-1);
  const values = [candle.open, candle.high, candle.low, candle.close, candle.baseVolume,
    ...state.history.flatMap((bar) => [bar.open, bar.high, bar.low, bar.close, bar.baseVolume, bar.trueRange, ...(bar.atrSum14 ? [bar.atrSum14] : [])]),
    ...state.liveZones.flatMap((zone) => [zone.lower, zone.upper])];
  const D = mathFor(values);
  const high = new D(candle.high);
  const low = new D(candle.low);
  const trueRange = previous
    ? D.max(high.minus(low), high.minus(previous.close).abs(), low.minus(previous.close).abs())
    : high.minus(low);
  const previousRanges = state.history.slice(-13);
  const atrSum14 = previousRanges.length === 13
    ? previousRanges.reduce((sum, bar) => sum.plus(bar.trueRange), trueRange).toFixed()
    : null;
  const current: EvaluatedCandle = { ...candle, trueRange: trueRange.toFixed(), atrSum14 };
  const recent = [...state.history, current];
  const barNumber = state.processedBars + 1;
  const events: ZoneEvent[] = [];
  const transitions: ZoneTransition[] = [];
  const zones = state.liveZones.map((zone) => ({ ...zone }));

  if (recent.length >= 7) {
    const neighbors = recent.slice(-7);
    const pivot = neighbors[3];
    const shoulders = neighbors.filter((_, index) => index !== 3);
    if (pivot.atrSum14 !== null && new D(pivot.atrSum14).gt(0)) {
      for (const side of ["support", "resistance"] as const) {
        const isPivot = side === "support"
          ? shoulders.every((bar) => new D(pivot.low).lt(bar.low))
          : shoulders.every((bar) => new D(pivot.high).gt(bar.high));
        if (!isPivot) continue;
        const lower = side === "support" ? pivot.low : D.max(pivot.open, pivot.close).toFixed();
        const upper = side === "support" ? D.min(pivot.open, pivot.close).toFixed() : pivot.high;
        // width <= 1.5 * (ATR sum / 14), with no rounded division.
        if (new D(upper).minus(lower).times(28).gt(new D(pivot.atrSum14).times(3))) continue;
        const zone: LiveZone = {
          identity: identity(pivot, side), lower, upper, status: "candidate",
          recognizedAtBar: barNumber, recognizedCloseTimeMs: candle.closeTimeMs, confirmedCloseTimeMs: null,
        };
        zones.push(zone);
        events.push(event(zone, "candidate", candle.closeTimeMs));
        transitions.push(transition(zone, "candidate", "none", "candidate", candle.closeTimeMs));
      }
    }
  }

  const surviving: LiveZone[] = [];
  for (const zone of zones) {
    const atr = atrSum14 === null ? null : new D(atrSum14);
    if (atr !== null) {
      // ATR = atr / 14. 0.10 * ATR is atr / 140; a tie does not invalidate.
      const breached = zone.identity.side === "support"
        ? new D(candle.close).times(140).lt(new D(zone.lower).times(140).minus(atr))
        : new D(candle.close).times(140).gt(new D(zone.upper).times(140).plus(atr));
      if (breached) {
        events.push(event(zone, "invalidated", candle.closeTimeMs));
        transitions.push(transition(zone, "invalidated", zone.status, "invalidated", candle.closeTimeMs));
        continue;
      }
    }

    if (zone.status === "candidate") {
      if (atr !== null && state.history.length >= HISTORY_LENGTH) {
        const volumes = state.history.slice(-HISTORY_LENGTH).map((bar) => new D(bar.baseVolume))
          .sort((left, right) => left.comparedTo(right));
        const middleSum = volumes[9].plus(volumes[10]);
        // Median = middleSum/2; 1.2 * median = 3 * middleSum/5.
        const volumePasses = middleSum.gt(0) && new D(candle.baseVolume).times(5).gte(middleSum.times(3));
        // 0.25 * ATR is atr / 56; equality confirms.
        const displacementPasses = zone.identity.side === "support"
          ? new D(candle.close).times(56).gte(new D(zone.upper).times(56).plus(atr))
          : new D(candle.close).times(56).lte(new D(zone.lower).times(56).minus(atr));
        if (volumePasses && displacementPasses) {
          zone.status = "confirmed";
          zone.confirmedCloseTimeMs = candle.closeTimeMs;
          events.push(event(zone, "confirmed", candle.closeTimeMs));
          transitions.push(transition(zone, "confirmed", "candidate", "confirmed", candle.closeTimeMs));
          surviving.push(zone);
          continue;
        }
      }
      if (barNumber - zone.recognizedAtBar >= 8) {
        transitions.push(transition(zone, "expired", "candidate", "expired", candle.closeTimeMs));
        continue;
      }
    } else if (zone.confirmedCloseTimeMs !== candle.closeTimeMs
        && new D(candle.low).lte(zone.upper) && new D(candle.high).gte(zone.lower)) {
      events.push(event(zone, "touched", candle.closeTimeMs));
      transitions.push(transition(zone, "touched", "confirmed", "confirmed", candle.closeTimeMs));
    }
    surviving.push(zone);
  }

  const actionOrder: Record<ZoneTransition["action"], number> = {
    candidate: 0, confirmed: 1, touched: 2, invalidated: 3, expired: 4,
  };
  events.sort((left, right) => identityOrder(left.identity, right.identity)
    || actionOrder[left.action] - actionOrder[right.action]);
  transitions.sort((left, right) => identityOrder(left.identity, right.identity)
    || actionOrder[left.action] - actionOrder[right.action]);
  return {
    state: {
      ruleVersion: RULE_VERSION,
      series: state.series ?? { venue: candle.venue, symbol: candle.symbol, interval: candle.interval },
      processedBars: barNumber,
      lastOpenTimeMs: candle.openTimeMs,
      history: recent.slice(-HISTORY_LENGTH),
      liveZones: surviving,
    },
    events,
    transitions,
  };
}

export function evaluateZoneSeries(candles: readonly ClosedCandle[]): ZoneSeriesResult {
  let state = createZoneRuleState();
  const events: ZoneEvent[] = [];
  const transitions: ZoneTransition[] = [];
  for (const candle of candles) {
    const result = advanceZoneRule(state, candle);
    state = result.state;
    events.push(...result.events);
    transitions.push(...result.transitions);
  }
  return { state, events, transitions };
}
