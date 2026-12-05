# BTCUSDT/1h ingest and SQLite map at merged PR #6

Reviewed adaptation of the user-supplied GitDiagram map and the regenerated [repository map](https://gitdiagram.com/itsnothuyy/stock). Solid edges describe code at the merge commit; dashed nodes and edges are planned. The [evidence note](../evidence/ingest-sqlite-2560412.md) records what was checked and what the map omits.

```mermaid
%% GitDiagram: https://gitdiagram.com/itsnothuyy/stock
%% Regenerated after PR #6 merged; user supplied an earlier export labeled PR #5.
%% Code snapshot: 256041213072b91b9b46a9c00e134e25fdb3ac13 (merged PR #6).
%% Solid edges are implemented; dashed edges and dashed nodes are planned.
flowchart TD

subgraph entry["Local entry points"]
  user(("Local user"))
  client["React health scaffold<br/>main.tsx"]
  service["Local HTTP service<br/>main.ts"]
  mode["Market data switch<br/>mode.ts"]
  once["Manual sync command<br/>sync-once.ts"]
end

subgraph ingest["Market data"]
  coordinator["Stream coordinator<br/>coordinator.ts"]
  stream["WebSocket adapter<br/>binance-stream.ts"]
  range["Sync range<br/>sync-range.ts"]
  backfill["REST backfill<br/>backfill.ts"]
  rest["Binance REST adapter<br/>binance-rest.ts"]
  validation["Kline validation<br/>kline-validation.ts"]
  binance_ws{{"Public Binance WebSocket"}}
  binance_rest{{"Public Binance REST"}}
end

subgraph storage["SQLite persistence"]
  sqlite["Database boundary<br/>sqlite.ts"]
  migrations["Schema migrations<br/>migrations.ts"]
  candles[("Candle revisions<br/>candle-store.ts")]
  quality[("Series quality<br/>series-quality.ts")]
  db[("Local SQLite file")]
end

subgraph analysis["Analysis"]
  contracts["Candle and zone types<br/>types.ts"]
  zones["Structure zone rule<br/>(planned)"]
  chart["Candle-zone chart<br/>(planned)"]
end

user -->|"opens"| client
client -->|"GET /api/health"| service
service -->|"opens before listening"| sqlite
service -->|"checks setting"| mode
service -->|"starts when enabled"| coordinator
sqlite -->|"runs"| migrations
sqlite -->|"opens"| db
binance_ws -->|"kline updates"| stream
coordinator -->|"connects and parses"| stream
coordinator -->|"chooses catch-up range"| range
coordinator -->|"runs REST reconciliation"| backfill
coordinator -->|"marks stale when needed"| quality
range -->|"reads watermark or gap"| quality
user -->|"runs npm script"| once
once -->|"chooses range"| range
once -->|"runs one bounded pass"| backfill
backfill -->|"fetches pages"| rest
rest -->|"requests closed klines"| binance_rest
backfill -->|"validates rows"| validation
backfill -->|"reads and appends revisions"| candles
backfill -->|"tracks continuity"| quality
candles -->|"uses candle identity"| contracts
candles -->|"queries"| db
quality -->|"queries"| db
candles -.->|"future rule input"| zones
zones -.->|"future zone display"| chart
user -.->|"future research view"| chart

click client "https://github.com/itsnothuyy/stock/blob/256041213072b91b9b46a9c00e134e25fdb3ac13/src/client/main.tsx"
click service "https://github.com/itsnothuyy/stock/blob/256041213072b91b9b46a9c00e134e25fdb3ac13/src/service/main.ts"
click mode "https://github.com/itsnothuyy/stock/blob/256041213072b91b9b46a9c00e134e25fdb3ac13/src/service/market-data/mode.ts"
click once "https://github.com/itsnothuyy/stock/blob/256041213072b91b9b46a9c00e134e25fdb3ac13/src/service/market-data/sync-once.ts"
click coordinator "https://github.com/itsnothuyy/stock/blob/256041213072b91b9b46a9c00e134e25fdb3ac13/src/service/market-data/coordinator.ts"
click stream "https://github.com/itsnothuyy/stock/blob/256041213072b91b9b46a9c00e134e25fdb3ac13/src/service/market-data/binance-stream.ts"
click range "https://github.com/itsnothuyy/stock/blob/256041213072b91b9b46a9c00e134e25fdb3ac13/src/service/market-data/sync-range.ts"
click backfill "https://github.com/itsnothuyy/stock/blob/256041213072b91b9b46a9c00e134e25fdb3ac13/src/service/market-data/backfill.ts"
click rest "https://github.com/itsnothuyy/stock/blob/256041213072b91b9b46a9c00e134e25fdb3ac13/src/service/market-data/binance-rest.ts"
click validation "https://github.com/itsnothuyy/stock/blob/256041213072b91b9b46a9c00e134e25fdb3ac13/src/service/market-data/kline-validation.ts"
click sqlite "https://github.com/itsnothuyy/stock/blob/256041213072b91b9b46a9c00e134e25fdb3ac13/src/service/storage/sqlite.ts"
click migrations "https://github.com/itsnothuyy/stock/blob/256041213072b91b9b46a9c00e134e25fdb3ac13/src/service/storage/migrations.ts"
click candles "https://github.com/itsnothuyy/stock/blob/256041213072b91b9b46a9c00e134e25fdb3ac13/src/service/storage/candle-store.ts"
click quality "https://github.com/itsnothuyy/stock/blob/256041213072b91b9b46a9c00e134e25fdb3ac13/src/service/storage/series-quality.ts"
click contracts "https://github.com/itsnothuyy/stock/blob/256041213072b91b9b46a9c00e134e25fdb3ac13/src/analysis/types.ts"

classDef entry fill:#dbeafe,stroke:#2563eb,stroke-width:1.5px,color:#172554
classDef ingest fill:#fef3c7,stroke:#d97706,stroke-width:1.5px,color:#78350f
classDef storage fill:#dcfce7,stroke:#16a34a,stroke-width:1.5px,color:#14532d
classDef analysis fill:#ffe4e6,stroke:#e11d48,stroke-width:1.5px,color:#881337
classDef external fill:#e0e7ff,stroke:#4f46e5,stroke-width:1.5px,color:#312e81
classDef planned fill:#f8fafc,stroke:#64748b,stroke-width:1.5px,stroke-dasharray:5 3,color:#475569
class user,client,service,mode,once entry
class coordinator,stream,range,backfill,rest,validation ingest
class sqlite,migrations,candles,quality,db storage
class contracts analysis
class binance_ws,binance_rest external
class zones,chart planned
```
