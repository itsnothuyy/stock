import assert from "node:assert/strict";
import test from "node:test";
import { zoneGoldenFixtures } from "../fixtures/zone-golden.ts";
import {
  advanceZoneRule, createZoneRuleState, evaluateZoneSeries, InvalidZoneInputError,
} from "../src/analysis/zone-rule.ts";
import type { ClosedCandle, ZoneEvent } from "../src/analysis/types.ts";

const HOUR_MS = 3_600_000;
const pivotOpenTimeMs = 1_704_139_200_000;
const support = zoneGoldenFixtures.find((fixture) => fixture.id === "support-lifecycle")!.committed;
const resistance = zoneGoldenFixtures.find((fixture) => fixture.id === "resistance-lifecycle")!.committed;

function change(candle: ClosedCandle, fields: Partial<ClosedCandle>): ClosedCandle {
  return { ...candle, ...fields };
}

function runByBar(candles: readonly ClosedCandle[], startingState = createZoneRuleState()) {
  let state = startingState;
  const events: ZoneEvent[] = [];
  const transitions: ReturnType<typeof advanceZoneRule>["transitions"] = [];
  for (const candle of candles) {
    const prior = JSON.stringify(state);
    const step = advanceZoneRule(state, candle);
    assert.equal(JSON.stringify(state), prior, "advancing must not mutate the previous state");
    state = step.state;
    events.push(...step.events);
    transitions.push(...step.transitions);
  }
  return { state, events, transitions };
}

test("the nine independent golden fixtures match all literal events and pivot lifecycle states", () => {
  let expectedEventCount = 0;
  for (const fixture of zoneGoldenFixtures) {
    const actual = evaluateZoneSeries(fixture.committed);
    assert.deepEqual(actual.events, fixture.expectedEvents, fixture.id);
    const pivotTransitions = actual.transitions.filter((item) => item.identity.pivotOpenTimeMs === pivotOpenTimeMs);
    assert.equal(pivotTransitions.at(-1)?.to ?? "none", fixture.expectedPivotState, fixture.id);
    assert.equal(actual.events.some((item) => (item.action as string) === "expired"), false, fixture.id);
    expectedEventCount += fixture.expectedEvents.length;
  }
  assert.equal(expectedEventCount, 11);
});

test("whole-series, per-bar, repeated, and JSON-restored prefixes produce the same results", () => {
  for (const fixture of zoneGoldenFixtures) {
    const whole = evaluateZoneSeries(fixture.committed);
    assert.deepEqual(runByBar(fixture.committed), whole, fixture.id);
    assert.equal(JSON.stringify(evaluateZoneSeries(fixture.committed)), JSON.stringify(whole), fixture.id);
    for (let split = 0; split <= fixture.committed.length; split++) {
      const prefix = runByBar(fixture.committed.slice(0, split));
      const restored = JSON.parse(JSON.stringify(prefix.state)) as typeof prefix.state;
      const suffix = runByBar(fixture.committed.slice(split), restored);
      assert.deepEqual([...prefix.events, ...suffix.events], whole.events, `${fixture.id} split ${split}`);
      assert.deepEqual([...prefix.transitions, ...suffix.transitions], whole.transitions, `${fixture.id} split ${split}`);
      assert.deepEqual(suffix.state, whole.state, `${fixture.id} split ${split}`);
    }
  }
});

test("unfinished candle, duplicate, out-of-order, gap, wrong identity, and invalid OHLCV are rejected", () => {
  const prefix = runByBar(support.slice(0, 23));
  const next = support[23];
  const invalid: ClosedCandle[] = [
    change(next, { closed: false as true }),
    change(next, { venue: "OTHER" as "BINANCE_SPOT" }),
    change(next, { symbol: "ETHUSDT" as "BTCUSDT" }),
    change(next, { interval: "1d" as "1h" }),
    change(next, { openTimeMs: next.openTimeMs + 1 }),
    change(next, { closeTimeMs: next.closeTimeMs + 1 }),
    change(next, { revision: 0 }),
    change(next, { high: "39999" }),
    change(next, { baseVolume: "-1" }),
    change(next, { close: "NaN" }),
    change(next, { open: "1e5" }),
    change(next, { low: "0" }),
    change(next, { openTimeMs: next.openTimeMs + HOUR_MS, closeTimeMs: next.closeTimeMs + HOUR_MS }),
    support[22],
  ];
  const snapshot = JSON.stringify(prefix.state);
  for (const candle of invalid) {
    assert.throws(() => advanceZoneRule(prefix.state, candle), InvalidZoneInputError);
    assert.equal(JSON.stringify(prefix.state), snapshot, "rejected input must not advance state");
  }
  assert.deepEqual(advanceZoneRule(prefix.state, next).events, zoneGoldenFixtures[2].expectedEvents);
});

test("a short strict pivot lacks ATR warm-up; flat history has zero ATR and no candidate", () => {
  const short = support.slice(0, 7).map((candle, index) => index === 3
    ? change(candle, { low: "39994", close: "39999" }) : candle);
  assert.deepEqual(evaluateZoneSeries(short).events, []);
  const flat = support.slice(0, 24).map((candle) => change(candle, {
    open: "40000", high: "40000", low: "40000", close: "40000",
  }));
  const result = evaluateZoneSeries(flat);
  assert.deepEqual(result.events, []);
  assert.equal(result.state.history.at(-1)?.atrSum14, "0");
});

test("confirmation accepts exact price and volume thresholds, and rejects a price just below", () => {
  const before = support.slice(0, 24);
  // The last 14 true ranges sum to 112: 12 ordinary ranges of 4,
  // pivot range 8, and this wide bar's range 56. ATR=8, so the
  // support threshold is exactly 39999 + 0.25*8 = 40001.
  const exact = change(support[24], {
    high: "40028", low: "39972", close: "40001", baseVolume: "12",
  });
  const atBoundary = evaluateZoneSeries([...before, exact]);
  assert.equal(atBoundary.state.history.at(-1)?.atrSum14, "112");
  assert.deepEqual(atBoundary.events.map((item) => item.action), ["candidate", "confirmed"]);
  assert.deepEqual(evaluateZoneSeries([...before, change(exact, { baseVolume: "11.999999999999999999999999" })])
    .events.map((item) => item.action), ["candidate"]);
  assert.deepEqual(evaluateZoneSeries([...before, change(exact, { close: "40000.999999999999999999999999" })])
    .events.map((item) => item.action), ["candidate"]);

  const resistanceExact = change(resistance[24], {
    high: "40028", low: "39972", close: "39999", baseVolume: "12",
  });
  assert.deepEqual(evaluateZoneSeries([...resistance.slice(0, 24), resistanceExact]).events.map((item) => item.action),
    ["candidate", "confirmed"]);
  assert.deepEqual(evaluateZoneSeries([...resistance.slice(0, 24),
    change(resistanceExact, { close: "39999.000000000000000000000001" })]).events.map((item) => item.action),
  ["candidate"]);
});

test("invalidation is strict at its exact boundary and wins over touch", () => {
  const before = support.slice(0, 24);
  // With ATR sum 112, the adverse buffer is 112/140 = 0.8.
  const boundary = change(support[24], {
    high: "40028", low: "39972", close: "39993.2", baseVolume: "10",
  });
  const atBoundary = evaluateZoneSeries([...before, boundary]);
  assert.deepEqual(atBoundary.events.map((item) => item.action), ["candidate"]);
  assert.equal(atBoundary.state.liveZones[0]?.status, "candidate");
  const beyond = change(boundary, { close: "39993.199999999999999999999999" });
  assert.deepEqual(evaluateZoneSeries([...before, beyond]).events.map((item) => item.action),
    ["candidate", "invalidated"]);
  const resistanceBoundary = change(resistance[24], {
    high: "40028", low: "39972", close: "40006.8", baseVolume: "10",
  });
  assert.deepEqual(evaluateZoneSeries([...resistance.slice(0, 24), resistanceBoundary])
    .events.map((item) => item.action), ["candidate"]);
  assert.deepEqual(evaluateZoneSeries([...resistance.slice(0, 24),
    change(resistanceBoundary, { close: "40006.800000000000000000000001" })])
    .events.map((item) => item.action), ["candidate", "invalidated"]);
  const lifecycle = evaluateZoneSeries(support);
  assert.equal(lifecycle.events.filter((item) => item.effectiveCloseTimeMs === support[26].closeTimeMs).length, 1);
  assert.equal(lifecycle.events.at(-1)?.action, "invalidated");
});

test("same-bar support and resistance pivots have stable support-first order", () => {
  const candles = support.slice(0, 24).map((candle, index) => index === 20
    ? change(candle, { high: "40006", low: "39994", close: "40000" }) : candle);
  const result = evaluateZoneSeries(candles);
  assert.deepEqual(result.events.map((item) => [item.action, item.identity.side]),
    [["candidate", "support"], ["candidate", "resistance"]]);
});

test("a candidate may confirm on its recognition close, but cannot touch on that close", () => {
  const candles = support.slice(0, 24).map((candle, index) => index === 23
    ? change(candle, { high: "40003", close: "40001", baseVolume: "12" }) : candle);
  const result = evaluateZoneSeries(candles);
  assert.deepEqual(result.events.map((item) => item.action), ["candidate", "confirmed"]);
  assert.equal(result.events[0].effectiveCloseTimeMs, candles[23].closeTimeMs);
  assert.equal(result.events[1].effectiveCloseTimeMs, candles[23].closeTimeMs);
});

test("zero prior-volume median blocks confirmation even with a large current volume", () => {
  const fixture = zoneGoldenFixtures.find((item) => item.id === "zero-prior-volume-median-blocks-confirmation")!;
  const result = evaluateZoneSeries(fixture.committed);
  assert.deepEqual(result.events.map((item) => item.action), ["candidate"]);
  assert.equal(result.state.liveZones[0]?.status, "candidate");
});

test("preview changes cannot advance the rule; an expired pivot never reappears", () => {
  const fixture = zoneGoldenFixtures.find((item) => item.id === "unfinished-third-right-shoulder-is-preview-only")!;
  const prefix = runByBar(fixture.committed);
  const preview = fixture.preview! as unknown as ClosedCandle;
  assert.throws(() => advanceZoneRule(prefix.state, preview), InvalidZoneInputError);
  assert.throws(() => advanceZoneRule(prefix.state, change(preview, { close: "40001" })), InvalidZoneInputError);
  assert.deepEqual(prefix.events, fixture.expectedEvents);

  const expiry = zoneGoldenFixtures.find((item) => item.id === "candidate-expires-after-eight-closes")!;
  const expired = evaluateZoneSeries(expiry.committed);
  assert.equal(expired.state.liveZones.some((zone) => zone.identity.pivotOpenTimeMs === pivotOpenTimeMs), false);
  const last = expiry.committed.at(-1)!;
  const next = change(last, {
    openTimeMs: last.openTimeMs + HOUR_MS, closeTimeMs: last.closeTimeMs + HOUR_MS,
    low: "39990", close: "39991",
  });
  const afterExpiry = advanceZoneRule(expired.state, next);
  assert.equal(afterExpiry.events.some((item) => item.identity.pivotOpenTimeMs === pivotOpenTimeMs), false);
});
