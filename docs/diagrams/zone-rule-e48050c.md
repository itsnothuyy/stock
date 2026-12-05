# BTCUSDT/1h architecture after merged PR #8

Reviewed adaptation of the GitDiagram export supplied for PR #8. Solid edges describe implemented connections at the pinned merge commit. Dashed edges and nodes show planned integration. The [evidence note](../evidence/zone-rule-e48050c.md) explains the checks and corrections; the [rule flow](zone-rule-flow-e48050c.md) shows what the pure analysis function does per candle.

```mermaid
%% GitDiagram source: https://gitdiagram.com/itsnothuyy/stock
%% User-supplied export for PR #8; code snapshot: e48050cba63e9ca6588775591235a4fa424a9fcf (merged PR #8).
%% Solid edges are implemented. Dashed edges and dashed nodes are planned.
flowchart TD

subgraph client["Local client"]
  user(("Researcher"))
  client_app["React health scaffold<br/>main.tsx"]
end

subgraph service["Service runtime"]
  http_service["Local HTTP service<br/>main.ts"]
  market_mode["Market data switch<br/>mode.ts"]
end

subgraph market["Market data"]
  coordinator["Stream coordinator<br/>coordinator.ts"]
  stream_adapter["Binance stream<br/>binance-stream.ts"]
  backfill["REST backfill<br/>backfill.ts"]
  rest_adapter["Binance REST<br/>binance-rest.ts"]
  validation["Kline validation<br/>kline-validation.ts"]
  sync_range["Sync range<br/>sync-range.ts"]
  sync_once["One-shot sync<br/>sync-once.ts"]
  binance_ws{{"Public Binance WebSocket"}}
  binance_rest{{"Public Binance REST"}}
end

subgraph storage["SQLite storage"]
  sqlite_open["SQLite boundary<br/>sqlite.ts"]
  migrations["Schema migrations<br/>migrations.ts"]
  candle_store[("Candle revisions<br/>candle-store.ts")]
  quality_store[("Series quality<br/>series-quality.ts")]
  database[("Local SQLite file")]
end

subgraph analysis["Pure analysis"]
  contracts["Candle and zone contracts<br/>types.ts"]
  zone_rule["Zone rule<br/>zone-rule.ts"]
  golden_tests["Golden fixture tests<br/>zone-rule.test.ts"]
  replay["Checkpoint and replay<br/>(planned)"]
end

chart["Candle-zone chart<br/>(planned)"]

user -->|"opens"| client_app
client_app -->|"checks health"| http_service
http_service -->|"opens database"| sqlite_open
http_service -->|"checks setting"| market_mode
http_service -->|"starts when enabled"| coordinator
coordinator -->|"connects and parses"| stream_adapter
binance_ws -->|"kline updates"| stream_adapter
coordinator -->|"runs REST reconciliation"| backfill
coordinator -->|"chooses catch-up range"| sync_range
coordinator -->|"updates quality"| quality_store
sync_range -->|"reads watermark or gap"| quality_store
sync_once -->|"chooses range"| sync_range
sync_once -->|"runs bounded pass"| backfill
backfill -->|"fetches pages"| rest_adapter
rest_adapter -->|"requests klines"| binance_rest
backfill -->|"normalizes klines"| validation
backfill -->|"reads and writes revisions"| candle_store
backfill -->|"reads and writes quality"| quality_store
sqlite_open -->|"runs migrations"| migrations
sqlite_open -->|"opens"| database
candle_store -->|"uses candle types"| contracts
candle_store -->|"reads and writes"| database
quality_store -->|"reads and writes"| database
golden_tests -->|"calls pure rule"| zone_rule
zone_rule -->|"uses contracts"| contracts
candle_store -.->|"future committed-bar input"| zone_rule
zone_rule -.->|"future projection"| replay
replay -.->|"future API and view"| chart

click client_app "https://github.com/itsnothuyy/stock/blob/e48050cba63e9ca6588775591235a4fa424a9fcf/src/client/main.tsx"
click http_service "https://github.com/itsnothuyy/stock/blob/e48050cba63e9ca6588775591235a4fa424a9fcf/src/service/main.ts"
click market_mode "https://github.com/itsnothuyy/stock/blob/e48050cba63e9ca6588775591235a4fa424a9fcf/src/service/market-data/mode.ts"
click coordinator "https://github.com/itsnothuyy/stock/blob/e48050cba63e9ca6588775591235a4fa424a9fcf/src/service/market-data/coordinator.ts"
click stream_adapter "https://github.com/itsnothuyy/stock/blob/e48050cba63e9ca6588775591235a4fa424a9fcf/src/service/market-data/binance-stream.ts"
click backfill "https://github.com/itsnothuyy/stock/blob/e48050cba63e9ca6588775591235a4fa424a9fcf/src/service/market-data/backfill.ts"
click rest_adapter "https://github.com/itsnothuyy/stock/blob/e48050cba63e9ca6588775591235a4fa424a9fcf/src/service/market-data/binance-rest.ts"
click validation "https://github.com/itsnothuyy/stock/blob/e48050cba63e9ca6588775591235a4fa424a9fcf/src/service/market-data/kline-validation.ts"
click sync_range "https://github.com/itsnothuyy/stock/blob/e48050cba63e9ca6588775591235a4fa424a9fcf/src/service/market-data/sync-range.ts"
click sync_once "https://github.com/itsnothuyy/stock/blob/e48050cba63e9ca6588775591235a4fa424a9fcf/src/service/market-data/sync-once.ts"
click sqlite_open "https://github.com/itsnothuyy/stock/blob/e48050cba63e9ca6588775591235a4fa424a9fcf/src/service/storage/sqlite.ts"
click migrations "https://github.com/itsnothuyy/stock/blob/e48050cba63e9ca6588775591235a4fa424a9fcf/src/service/storage/migrations.ts"
click candle_store "https://github.com/itsnothuyy/stock/blob/e48050cba63e9ca6588775591235a4fa424a9fcf/src/service/storage/candle-store.ts"
click quality_store "https://github.com/itsnothuyy/stock/blob/e48050cba63e9ca6588775591235a4fa424a9fcf/src/service/storage/series-quality.ts"
click contracts "https://github.com/itsnothuyy/stock/blob/e48050cba63e9ca6588775591235a4fa424a9fcf/src/analysis/types.ts"
click zone_rule "https://github.com/itsnothuyy/stock/blob/e48050cba63e9ca6588775591235a4fa424a9fcf/src/analysis/zone-rule.ts"
click golden_tests "https://github.com/itsnothuyy/stock/blob/e48050cba63e9ca6588775591235a4fa424a9fcf/tests/zone-rule.test.ts"

classDef entry fill:#dbeafe,stroke:#2563eb,stroke-width:1.5px,color:#172554
classDef ingest fill:#dcfce7,stroke:#16a34a,stroke-width:1.5px,color:#14532d
classDef persistence fill:#ffe4e6,stroke:#e11d48,stroke-width:1.5px,color:#881337
classDef pure fill:#e0e7ff,stroke:#4f46e5,stroke-width:1.5px,color:#312e81
classDef external fill:#fef3c7,stroke:#d97706,stroke-width:1.5px,color:#78350f
classDef planned fill:#f8fafc,stroke:#64748b,stroke-width:1.5px,stroke-dasharray:5 3,color:#475569
class user,client_app,http_service,market_mode entry
class coordinator,stream_adapter,backfill,rest_adapter,validation,sync_range,sync_once ingest
class sqlite_open,migrations,candle_store,quality_store,database persistence
class contracts,zone_rule,golden_tests pure
class binance_ws,binance_rest external
class replay,chart planned
```
