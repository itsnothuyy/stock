import assert from "node:assert/strict";
import { zoneGoldenFixtures } from "../fixtures/zone-golden.ts";

const HOUR_MS = 3_600_000;
const ids = new Set<string>();
let eventCount = 0;

for (const fixture of zoneGoldenFixtures) {
  assert(!ids.has(fixture.id), `duplicate fixture ${fixture.id}`);
  ids.add(fixture.id);
  assert(fixture.committed.length > 0, `${fixture.id}: empty history`);

  for (const [index, bar] of fixture.committed.entries()) {
    assert.equal(bar.venue, "BINANCE_SPOT", fixture.id);
    assert.equal(bar.symbol, "BTCUSDT", fixture.id);
    assert.equal(bar.interval, "1h", fixture.id);
    assert.equal(bar.closed, true, fixture.id);
    assert(Number.isSafeInteger(bar.revision) && bar.revision > 0, fixture.id);
    assert(Number.isSafeInteger(bar.openTimeMs) && bar.openTimeMs % HOUR_MS === 0, fixture.id);
    assert.equal(bar.closeTimeMs, bar.openTimeMs + HOUR_MS - 1, fixture.id);
    if (index > 0) assert.equal(bar.openTimeMs, fixture.committed[index - 1].openTimeMs + HOUR_MS, fixture.id);

    const values = [bar.open, bar.high, bar.low, bar.close, bar.baseVolume].map(Number);
    assert(values.every((value) => Number.isFinite(value) && value >= 0), `${fixture.id}: bad OHLCV`);
    const [open, high, low, close] = values;
    assert(low <= Math.min(open, close) && Math.max(open, close) <= high, `${fixture.id}: OHLC order`);
  }

  if (fixture.preview) {
    assert.equal(fixture.preview.closed, false, fixture.id);
    assert.equal(fixture.preview.venue, "BINANCE_SPOT", fixture.id);
    assert.equal(fixture.preview.symbol, "BTCUSDT", fixture.id);
    assert.equal(fixture.preview.interval, "1h", fixture.id);
    assert.equal(fixture.preview.closeTimeMs, fixture.preview.openTimeMs + HOUR_MS - 1, fixture.id);
    assert.equal(fixture.preview.openTimeMs, fixture.committed.at(-1)!.openTimeMs + HOUR_MS, fixture.id);
  }

  let previousEventTime = -Infinity;
  for (const event of fixture.expectedEvents) {
    eventCount++;
    assert.equal(event.identity.venue, "BINANCE_SPOT", fixture.id);
    assert.equal(event.identity.symbol, "BTCUSDT", fixture.id);
    assert.equal(event.identity.interval, "1h", fixture.id);
    assert.equal(event.identity.ruleVersion, "structure-pressure-v1", fixture.id);
    assert(Number(event.lower) <= Number(event.upper), `${fixture.id}: zone geometry`);
    assert(event.effectiveCloseTimeMs >= previousEventTime, `${fixture.id}: event order`);
    previousEventTime = event.effectiveCloseTimeMs;
    const pivotIndex = fixture.committed.findIndex((bar) => bar.openTimeMs === event.identity.pivotOpenTimeMs);
    const effectiveIndex = fixture.committed.findIndex((bar) => bar.closeTimeMs === event.effectiveCloseTimeMs);
    assert(pivotIndex >= 0 && effectiveIndex >= pivotIndex + 3, `${fixture.id}: noncausal event`);
  }
}

console.log(`Fixture structure OK: ${zoneGoldenFixtures.length} cases, ${eventCount} literal expected events.`);
