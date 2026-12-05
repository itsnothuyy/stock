# One closed candle through the zone rule at merged PR #8

Reviewed adaptation of the user-supplied `zone-rule.ts` flowchart. This diagram describes the pure rule at commit `e48050cba63e9ca6588775591235a4fa424a9fcf`; it is not a service integration diagram. See the [architecture snapshot](zone-rule-e48050c.md) and [evidence note](../evidence/zone-rule-e48050c.md).

```mermaid
%% Code snapshot: e48050cba63e9ca6588775591235a4fa424a9fcf (merged PR #8).
%% Source: https://github.com/itsnothuyy/stock/blob/e48050cba63e9ca6588775591235a4fa424a9fcf/src/analysis/zone-rule.ts
flowchart TD
  input["State + one committed closed candle"] --> valid{"Correct identity, OHLCV,<br/>hour and continuity?"}
  valid -- "No" --> error["Throw InvalidZoneInputError<br/>prior state unchanged"]
  valid -- "Yes" --> atr["Calculate true range<br/>and 14-range ATR sum"]
  atr --> pivot{"Bar t-3 has a strict<br/>three-left/three-right pivot,<br/>positive ATR and acceptable width?"}
  pivot -- "Yes" --> create["Create candidate zone,<br/>event and transition"]
  pivot -- "No" --> next{"Another live zone<br/>to evaluate?"}
  create --> next
  next -- "No" --> sort["Sort events and transitions<br/>by pivot, side and action"]
  next -- "Yes" --> breach{"Close strictly beyond<br/>adverse wick buffer?"}
  breach -- "Yes" --> invalidate["Emit invalidated;<br/>remove zone"]
  breach -- "No" --> candidate{"Zone is a candidate?"}
  candidate -- "Yes" --> confirm{"Close displacement and<br/>prior-20 volume pass?"}
  confirm -- "Yes" --> confirmed["Emit confirmed;<br/>keep zone"]
  confirm -- "No" --> age{"Eight subsequent<br/>bars elapsed?"}
  age -- "Yes" --> expired["Record expired transition;<br/>emit no event and remove zone"]
  age -- "No" --> keep_candidate["Keep candidate"]
  candidate -- "No" --> overlap{"Later bar overlaps band?"}
  overlap -- "Yes" --> touched["Emit touched;<br/>keep confirmed zone"]
  overlap -- "No" --> keep_confirmed["Keep confirmed zone"]
  invalidate --> again["Move to next zone"]
  confirmed --> again
  expired --> again
  keep_candidate --> again
  touched --> again
  keep_confirmed --> again
  again --> next
  sort --> output["Return new JSON state,<br/>events and transitions"]

  click input "https://github.com/itsnothuyy/stock/blob/e48050cba63e9ca6588775591235a4fa424a9fcf/src/analysis/zone-rule.ts#L139-L161"
  click valid "https://github.com/itsnothuyy/stock/blob/e48050cba63e9ca6588775591235a4fa424a9fcf/src/analysis/zone-rule.ts#L74-L104"
  click pivot "https://github.com/itsnothuyy/stock/blob/e48050cba63e9ca6588775591235a4fa424a9fcf/src/analysis/zone-rule.ts#L163-L186"
  click breach "https://github.com/itsnothuyy/stock/blob/e48050cba63e9ca6588775591235a4fa424a9fcf/src/analysis/zone-rule.ts#L188-L201"
  click confirm "https://github.com/itsnothuyy/stock/blob/e48050cba63e9ca6588775591235a4fa424a9fcf/src/analysis/zone-rule.ts#L203-L221"
  click age "https://github.com/itsnothuyy/stock/blob/e48050cba63e9ca6588775591235a4fa424a9fcf/src/analysis/zone-rule.ts#L223-L226"
  click overlap "https://github.com/itsnothuyy/stock/blob/e48050cba63e9ca6588775591235a4fa424a9fcf/src/analysis/zone-rule.ts#L227-L233"
  click output "https://github.com/itsnothuyy/stock/blob/e48050cba63e9ca6588775591235a4fa424a9fcf/src/analysis/zone-rule.ts#L235-L254"
```

The diagram compresses the decimal comparisons: `atrSum14` avoids division, median uses the previous 20 volumes, confirmation accepts equality, and invalidation requires a strict breach. A candidate can confirm on its recognition close; touch requires a later close. The [zone rule tests](../../tests/zone-rule.test.ts) check those details.
