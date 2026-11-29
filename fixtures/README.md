# BTCUSDT/1h golden fixtures

`zone-golden.ts` is a hand-authored behavior contract for the later pure zone rule. It does **not** execute or import the Atlas reference model or the rule under construction. `bars()` only expands a constant, aligned OHLCV baseline and named overrides; every expected event is a literal object. Task 3.1 will compare actual rule output with these expectations. `npm run check:fixtures` checks data shape and causal timestamps, not rule correctness.

All prices are controlled test values near 40,000 USDT; they are not historical Binance observations. The first open is `2024-01-01T00:00:00.000Z`. Bar `i` opens at `first + i × 3,600,000` milliseconds and closes at `next open − 1` millisecond. Each ordinary bar is `O=40000, H=40002, L=39998, C=40000, V=10`; its true range is 4. Equal ordinary highs and lows form no strict pivot.

## Hand derivation to review

- Bar 20 is the only shaped support or resistance pivot. Its open is `1704139200000`. The support wick/body band is `[39994,39999]`; the resistance band is `[40001,40006]`. The pivot true range is 8, so ATR14 at bar 20 is `(13×4+8)/14 = 60/14`. Width 5 is within `1.5×ATR`. Each three-bar left and right shoulder has a strictly less extreme high or low.
- The third right bar is index 23. Its close is `1704153599999`, so this is the earliest candidate event time. The candidate keeps bar 20 as the separate pivot identity. At index 22, no candidate is knowable. With index 23 merely provisional, committed history still ends at 22 and there is likewise no event.
- Recognition-bar ATR remains `60/14`. Support confirmation needs `close ≥ 39999 + 0.25×60/14 ≈ 40000.0714`; resistance needs `close ≤ 40001 − 0.25×60/14 ≈ 39999.9286`. The ordinary index-23 close of 40000 meets neither condition.
- At index 24, true range is 5 and ATR14 is `(12×4+8+5)/14 = 61/14`. The prior 20 base volumes (indices 4–23) have median 10; volume 12 meets `1.2×median` exactly. Support close 40001 exceeds its threshold `40000.0893`; resistance close 39999 is below its threshold `39999.9107`. Confirmation time is `1704157199999` in either branch.
- Index 25 overlaps the support band through low 39998, or the resistance band through high 40002. It is later than confirmation, so touch time is `1704160799999`. Index 26 has true range 9 and ATR14 `(11×4+8+5+9)/14 = 66/14`. Support close 39993 is strictly below `39994−0.1×66/14 ≈ 39993.5286`; resistance close 40007 is strictly above `40006+0.1×66/14 ≈ 40006.4714`. Invalidation time is `1704164399999`.
- In the expiry case, indices 24–31 are eight ordinary closed bars after recognition; neither threshold is met. Expiry is silent, so the only expected event is the candidate, and its expected final state is `expired`.
- The equal-extreme cases give index 19 the same low or high as index 20. Strict comparison rejects both proposed pivots. In the zero-median case, all 20 prior volumes are zero; even index-24 volume 100 cannot confirm because the ratio is unavailable.

The expected event list intentionally omits pressure, persistence generations, and source corrections. Those belong to later tasks and boundary tests. If a rule implementation disagrees, review the math and rule contract before changing these expectations.
