import type { ClosedCandle, ZoneEvent, ZoneIdentity } from "../src/analysis/types.ts";

const HOUR_MS = 3_600_000;
const FIRST_OPEN_MS = 1_704_067_200_000; // 2024-01-01T00:00:00.000Z

type PriceFields = Pick<ClosedCandle, "open" | "high" | "low" | "close" | "baseVolume">;

export interface ZoneFixture {
  id: string;
  committed: ClosedCandle[];
  preview?: Omit<ClosedCandle, "closed" | "revision"> & { closed: false };
  expectedEvents: ZoneEvent[];
  /** State of the intentionally shaped pivot at index 20; expiry emits no event. */
  expectedPivotState: "none" | "candidate" | "invalidated" | "expired";
}

function bars(count: number, overrides: Record<number, Partial<PriceFields>> = {}, volume = "10"): ClosedCandle[] {
  return Array.from({ length: count }, (_, index) => ({
    venue: "BINANCE_SPOT",
    symbol: "BTCUSDT",
    interval: "1h",
    openTimeMs: FIRST_OPEN_MS + index * HOUR_MS,
    closeTimeMs: FIRST_OPEN_MS + (index + 1) * HOUR_MS - 1,
    open: "40000",
    high: "40002",
    low: "39998",
    close: "40000",
    baseVolume: volume,
    ...overrides[index],
    closed: true as const,
    revision: 1,
  }));
}

const supportPivot = { 20: { low: "39994", close: "39999" } };
const resistancePivot = { 20: { high: "40006", close: "40001" } };

const supportIdentity: ZoneIdentity = {
  venue: "BINANCE_SPOT", symbol: "BTCUSDT", interval: "1h",
  pivotOpenTimeMs: 1_704_139_200_000, side: "support", ruleVersion: "structure-pressure-v1",
};
const resistanceIdentity: ZoneIdentity = {
  venue: "BINANCE_SPOT", symbol: "BTCUSDT", interval: "1h",
  pivotOpenTimeMs: 1_704_139_200_000, side: "resistance", ruleVersion: "structure-pressure-v1",
};

// Literal expectations are authored separately from the future rule. Do not derive them from bars().
const supportCandidate: ZoneEvent = {
  identity: supportIdentity, action: "candidate", effectiveCloseTimeMs: 1_704_153_599_999,
  lower: "39994", upper: "39999",
};
const supportConfirmed: ZoneEvent = {
  identity: supportIdentity, action: "confirmed", effectiveCloseTimeMs: 1_704_157_199_999,
  lower: "39994", upper: "39999",
};
const supportTouched: ZoneEvent = {
  identity: supportIdentity, action: "touched", effectiveCloseTimeMs: 1_704_160_799_999,
  lower: "39994", upper: "39999",
};
const supportInvalidated: ZoneEvent = {
  identity: supportIdentity, action: "invalidated", effectiveCloseTimeMs: 1_704_164_399_999,
  lower: "39994", upper: "39999",
};
const resistanceCandidate: ZoneEvent = {
  identity: resistanceIdentity, action: "candidate", effectiveCloseTimeMs: 1_704_153_599_999,
  lower: "40001", upper: "40006",
};
const resistanceConfirmed: ZoneEvent = {
  identity: resistanceIdentity, action: "confirmed", effectiveCloseTimeMs: 1_704_157_199_999,
  lower: "40001", upper: "40006",
};
const resistanceTouched: ZoneEvent = {
  identity: resistanceIdentity, action: "touched", effectiveCloseTimeMs: 1_704_160_799_999,
  lower: "40001", upper: "40006",
};
const resistanceInvalidated: ZoneEvent = {
  identity: resistanceIdentity, action: "invalidated", effectiveCloseTimeMs: 1_704_164_399_999,
  lower: "40001", upper: "40006",
};

const unfinishedRightShoulder = {
  venue: "BINANCE_SPOT" as const,
  symbol: "BTCUSDT" as const,
  interval: "1h" as const,
  openTimeMs: 1_704_150_000_000,
  closeTimeMs: 1_704_153_599_999,
  open: "40000", high: "40002", low: "39998", close: "40000", baseVolume: "10",
  closed: false as const,
};

export const zoneGoldenFixtures: ZoneFixture[] = [
  {
    id: "support-lifecycle",
    committed: bars(27, {
      ...supportPivot,
      24: { high: "40003", close: "40001", baseVolume: "12" },
      26: { high: "40001", low: "39992", close: "39993" },
    }),
    expectedEvents: [supportCandidate, supportConfirmed, supportTouched, supportInvalidated],
    expectedPivotState: "invalidated",
  },
  {
    id: "right-shoulder-pending",
    committed: bars(23, supportPivot),
    expectedEvents: [],
    expectedPivotState: "none",
  },
  {
    id: "right-shoulder-closed",
    committed: bars(24, supportPivot),
    expectedEvents: [supportCandidate],
    expectedPivotState: "candidate",
  },
  {
    id: "resistance-lifecycle",
    committed: bars(27, {
      ...resistancePivot,
      24: { low: "39997", close: "39999", baseVolume: "12" },
      26: { high: "40008", low: "39999", close: "40007" },
    }),
    expectedEvents: [resistanceCandidate, resistanceConfirmed, resistanceTouched, resistanceInvalidated],
    expectedPivotState: "invalidated",
  },
  {
    id: "candidate-expires-after-eight-closes",
    committed: bars(32, supportPivot),
    expectedEvents: [supportCandidate],
    expectedPivotState: "expired",
  },
  {
    id: "equal-lows-are-not-pivots",
    committed: bars(25, { ...supportPivot, 19: { low: "39994" } }),
    expectedEvents: [],
    expectedPivotState: "none",
  },
  {
    id: "equal-highs-are-not-pivots",
    committed: bars(25, { ...resistancePivot, 19: { high: "40006" } }),
    expectedEvents: [],
    expectedPivotState: "none",
  },
  {
    id: "zero-prior-volume-median-blocks-confirmation",
    committed: bars(25, {
      ...supportPivot,
      24: { high: "40003", close: "40001", baseVolume: "100" },
    }, "0"),
    expectedEvents: [supportCandidate],
    expectedPivotState: "candidate",
  },
  {
    id: "unfinished-third-right-shoulder-is-preview-only",
    committed: bars(23, supportPivot),
    preview: unfinishedRightShoulder,
    expectedEvents: [],
    expectedPivotState: "none",
  },
];
