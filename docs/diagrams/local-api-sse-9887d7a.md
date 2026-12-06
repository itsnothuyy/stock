# BTCUSDT/1h local API and SSE after merged PR #14

Reviewed adaptation of the user-supplied [GitDiagram repository map](https://gitdiagram.com/itsnothuyy/stock). Solid edges describe code at the pinned merge commit; dashed edges show the future React data client and chart. The [evidence note](../evidence/local-api-sse-9887d7a.md) records source checks and diagram limits. This is an interim view after task 4.1, not the task 4.4 API + chart checkpoint.

```mermaid
%% GitDiagram source: https://gitdiagram.com/itsnothuyy/stock
%% User-supplied PR #14 export, reviewed against merge commit 9887d7abd5d5bbdff0e10769933b7ae212c4873c.
%% PR head bdf05d7c55989b3eb66538e615e66c0735c27b2c has the same Git tree.
%% Solid edges are implemented. Dashed edges and dashed nodes are planned.
flowchart TD

subgraph interface["Local interface"]
  user(("Research user"))
  client["React health scaffold<br/>main.tsx"]
  chart["Candle-zone chart<br/>(tasks 4.2–4.3)"]
end

subgraph runtime["Service runtime"]
  service["Service entry<br/>main.ts"]
  http["Read-only HTTP routes<br/>http-server.ts"]
  snapshots["Transactional snapshots<br/>snapshots.ts"]
  sse["SSE stream<br/>events.ts"]
end

subgraph market["Market data"]
  coordinator["Feed coordinator<br/>coordinator.ts"]
  stream["Binance stream<br/>binance-stream.ts"]
  backfill["REST backfill<br/>backfill.ts"]
  rest["Binance REST<br/>binance-rest.ts"]
  validation["Kline validation<br/>kline-validation.ts"]
  sync_once["One-shot sync<br/>sync-once.ts"]
  sync_range["Sync range<br/>sync-range.ts"]
  mode["Offline mode<br/>mode.ts"]
  binance{{"Public Binance Spot"}}
end

subgraph storage["SQLite state"]
  database[("Local SQLite file<br/>sqlite.ts")]
  migrations["Schema migrations<br/>migrations.ts"]
  candles["Current candles and revisions<br/>candle-store.ts"]
  quality["Series quality<br/>series-quality.ts"]
  eventlog["Sequenced event log<br/>event-log.ts"]
end

subgraph analysis["Zone analysis"]
  projection["Zone projection and replay<br/>zone-projection.ts"]
  rule["Pure zone rule<br/>zone-rule.ts"]
end

user -->|"opens"| client
client -->|"GET /api/health"| http
client -.->|"future candles, zones and SSE reads"| chart
chart -.->|"future GET /api/candles, /api/zones, /api/events"| http
service -->|"opens before listening"| database
database -->|"runs migrations"| migrations
service -->|"creates"| http
service -->|"refreshes on startup"| projection
service -->|"checks"| mode
service -->|"starts when enabled"| coordinator
http -->|"routes candle and zone reads"| snapshots
http -->|"serves GET /api/events"| sse
snapshots -->|"reads current revisions"| candles
snapshots -->|"reads quality"| quality
snapshots -->|"reads published projection"| projection
snapshots -->|"reads sequence"| eventlog
sse -->|"replays durable events"| eventlog
coordinator -->|"receives parsed updates"| stream
binance -->|"WebSocket klines"| stream
coordinator -->|"chooses catch-up range"| sync_range
coordinator -->|"runs REST reconciliation"| backfill
coordinator -->|"tracks freshness"| quality
coordinator -->|"passes provisional preview via service callback"| sse
backfill -->|"fetches pages"| rest
rest -->|"requests klines"| binance
backfill -->|"validates rows"| validation
backfill -->|"appends verified revisions"| candles
backfill -->|"updates status"| quality
sync_once -->|"opens database"| database
sync_once -->|"chooses range"| sync_range
sync_once -->|"runs bounded pass"| backfill
sync_once -->|"refreshes"| projection
projection -->|"reads current revisions"| candles
projection -->|"checks verified watermark"| quality
projection -->|"advances or replays"| rule
projection -->|"publishes generation notification"| eventlog
candles -->|"appends bar.committed in revision transaction"| eventlog
quality -->|"appends meaningful quality.changed"| eventlog
candles --> database
quality --> database
eventlog --> database
projection --> database

click client "https://github.com/itsnothuyy/stock/blob/9887d7abd5d5bbdff0e10769933b7ae212c4873c/src/client/main.tsx"
click service "https://github.com/itsnothuyy/stock/blob/9887d7abd5d5bbdff0e10769933b7ae212c4873c/src/service/main.ts"
click http "https://github.com/itsnothuyy/stock/blob/9887d7abd5d5bbdff0e10769933b7ae212c4873c/src/service/api/http-server.ts"
click snapshots "https://github.com/itsnothuyy/stock/blob/9887d7abd5d5bbdff0e10769933b7ae212c4873c/src/service/api/snapshots.ts"
click sse "https://github.com/itsnothuyy/stock/blob/9887d7abd5d5bbdff0e10769933b7ae212c4873c/src/service/api/events.ts"
click coordinator "https://github.com/itsnothuyy/stock/blob/9887d7abd5d5bbdff0e10769933b7ae212c4873c/src/service/market-data/coordinator.ts"
click stream "https://github.com/itsnothuyy/stock/blob/9887d7abd5d5bbdff0e10769933b7ae212c4873c/src/service/market-data/binance-stream.ts"
click backfill "https://github.com/itsnothuyy/stock/blob/9887d7abd5d5bbdff0e10769933b7ae212c4873c/src/service/market-data/backfill.ts"
click rest "https://github.com/itsnothuyy/stock/blob/9887d7abd5d5bbdff0e10769933b7ae212c4873c/src/service/market-data/binance-rest.ts"
click validation "https://github.com/itsnothuyy/stock/blob/9887d7abd5d5bbdff0e10769933b7ae212c4873c/src/service/market-data/kline-validation.ts"
click sync_once "https://github.com/itsnothuyy/stock/blob/9887d7abd5d5bbdff0e10769933b7ae212c4873c/src/service/market-data/sync-once.ts"
click sync_range "https://github.com/itsnothuyy/stock/blob/9887d7abd5d5bbdff0e10769933b7ae212c4873c/src/service/market-data/sync-range.ts"
click mode "https://github.com/itsnothuyy/stock/blob/9887d7abd5d5bbdff0e10769933b7ae212c4873c/src/service/market-data/mode.ts"
click database "https://github.com/itsnothuyy/stock/blob/9887d7abd5d5bbdff0e10769933b7ae212c4873c/src/service/storage/sqlite.ts"
click migrations "https://github.com/itsnothuyy/stock/blob/9887d7abd5d5bbdff0e10769933b7ae212c4873c/src/service/storage/migrations.ts"
click candles "https://github.com/itsnothuyy/stock/blob/9887d7abd5d5bbdff0e10769933b7ae212c4873c/src/service/storage/candle-store.ts"
click quality "https://github.com/itsnothuyy/stock/blob/9887d7abd5d5bbdff0e10769933b7ae212c4873c/src/service/storage/series-quality.ts"
click eventlog "https://github.com/itsnothuyy/stock/blob/9887d7abd5d5bbdff0e10769933b7ae212c4873c/src/service/storage/event-log.ts"
click projection "https://github.com/itsnothuyy/stock/blob/9887d7abd5d5bbdff0e10769933b7ae212c4873c/src/service/projection/zone-projection.ts"
click rule "https://github.com/itsnothuyy/stock/blob/9887d7abd5d5bbdff0e10769933b7ae212c4873c/src/analysis/zone-rule.ts"

classDef entry fill:#dbeafe,stroke:#2563eb,color:#172554
classDef ingest fill:#fef3c7,stroke:#d97706,color:#78350f
classDef persistence fill:#dcfce7,stroke:#16a34a,color:#14532d
classDef analysisTone fill:#ffe4e6,stroke:#e11d48,color:#881337
classDef planned fill:#f8fafc,stroke:#64748b,stroke-dasharray:5 3,color:#475569
class user,client,service,http,snapshots,sse entry
class coordinator,stream,backfill,rest,validation,sync_once,sync_range,mode,binance ingest
class database,migrations,candles,quality,eventlog persistence
class projection,rule analysisTone
class chart planned
```
