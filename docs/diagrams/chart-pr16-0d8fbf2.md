# BTCUSDT/1h chart after merged PR #16

Reviewed adaptation of the user-supplied [GitDiagram repository map](https://gitdiagram.com/itsnothuyy/stock) at merge commit `0d8fbf24b70b9e7a98bb72d24fde1fb970c0b438`. This is an **interim task 4.2 snapshot**, not the task 4.4 API + chart checkpoint. The matching [evidence note](../evidence/chart-pr16-0d8fbf2.md) records source checks, corrections, and omissions. Solid edges are implemented at this commit; the dashed client-to-SSE edge is planned for task 4.3.

```mermaid
%% GitDiagram source: https://gitdiagram.com/itsnothuyy/stock
%% User-supplied PR #16 export, reviewed against merge commit 0d8fbf24b70b9e7a98bb72d24fde1fb970c0b438.
%% PR head 68f6f808247d18739e37dd87d97f49daa0fb4189 has the same Git tree.
%% Solid edges are implemented; dashed client-to-SSE edge is planned.
flowchart TD

subgraph client["Research client"]
  clientmain["Client entry<br/>main.tsx"]
  api["Snapshot client<br/>api.ts"]
  chart["Candle-zone chart<br/>CandleZoneChart.tsx"]
  model["Chart model<br/>chart-model.ts"]
  lwc["Lightweight Charts 5.3"]
end

subgraph runtime["Local service"]
  service["Service runtime<br/>main.ts"]
  http["HTTP routes<br/>http-server.ts"]
  snapshots["Snapshot reads<br/>snapshots.ts"]
  sse["SSE events<br/>events.ts"]
end

subgraph ingest["Market data"]
  coordinator["Feed coordinator<br/>coordinator.ts"]
  stream["WebSocket adapter<br/>binance-stream.ts"]
  backfill["REST backfill<br/>backfill.ts"]
  rest["Binance REST adapter<br/>binance-rest.ts"]
  validation["Kline validation<br/>kline-validation.ts"]
  sync_once["Manual sync<br/>sync-once.ts"]
  sync_range["Catch-up range<br/>sync-range.ts"]
end

subgraph analysis["Zone analysis"]
  projection["Zone projection<br/>zone-projection.ts"]
  rule["Pure zone rule<br/>zone-rule.ts"]
end

subgraph storage["SQLite storage"]
  sqlite[("SQLite boundary<br/>sqlite.ts")]
  migrations["Schema migrations<br/>migrations.ts"]
  candles[("Candle revisions<br/>candle-store.ts")]
  quality[("Series quality<br/>series-quality.ts")]
  eventlog[("Durable event log<br/>event-log.ts")]
end

user(("Researcher"))
browser(("Browser"))
binance{{"Public Binance Spot"}}

user -->|"opens terminal"| browser
browser -->|"loads"| clientmain
clientmain -->|"loads on open or Refresh"| api
clientmain -->|"renders"| chart
clientmain -->|"maps event list to effective bar"| model
chart -->|"uses markers and bands"| model
chart -->|"creates chart and markers"| lwc
model -->|"uses snapshot types"| api
api -->|"GET /api/candles and /api/zones"| http
clientmain -.->|"task 4.3: subscribe and reconcile"| sse

service -->|"opens database"| sqlite
sqlite -->|"applies schema"| migrations
service -->|"creates server"| http
http -->|"routes snapshot reads"| snapshots
http -->|"serves /api/events"| sse
snapshots -->|"reads current candles"| candles
snapshots -->|"reads published projection"| projection
snapshots -->|"reads quality"| quality
snapshots -->|"reads sequence"| eventlog
sse -->|"replays durable events"| eventlog
sse -->|"uses preview serializer and API constants"| snapshots

service -->|"starts feed"| coordinator
service -->|"refreshes on startup and after backfill"| projection
service -->|"wires preview callback"| sse
coordinator -->|"connects"| stream
binance -->|"sends WebSocket updates"| stream
stream -->|"delivers parsed updates"| coordinator
coordinator -->|"selects catch-up range"| sync_range
coordinator -->|"reconciles closes"| backfill
backfill -->|"fetches pages"| rest
rest -->|"requests klines"| binance
backfill -->|"validates rows"| validation
backfill -->|"appends revisions"| candles
backfill -->|"updates status"| quality
sync_once -->|"opens database"| sqlite
sync_once -->|"chooses range"| sync_range
sync_once -->|"runs bounded backfill"| backfill
sync_once -->|"refreshes projection"| projection

projection -->|"reads revisions"| candles
projection -->|"checks and updates quality"| quality
projection -->|"advances or replays"| rule
projection -->|"appends publication event"| eventlog
candles -->|"appends bar.committed"| eventlog
quality -->|"appends quality.changed"| eventlog
candles --> sqlite
quality --> sqlite
eventlog --> sqlite
projection --> sqlite

click clientmain "https://github.com/itsnothuyy/stock/blob/0d8fbf24b70b9e7a98bb72d24fde1fb970c0b438/src/client/main.tsx"
click api "https://github.com/itsnothuyy/stock/blob/0d8fbf24b70b9e7a98bb72d24fde1fb970c0b438/src/client/api.ts"
click chart "https://github.com/itsnothuyy/stock/blob/0d8fbf24b70b9e7a98bb72d24fde1fb970c0b438/src/client/CandleZoneChart.tsx"
click model "https://github.com/itsnothuyy/stock/blob/0d8fbf24b70b9e7a98bb72d24fde1fb970c0b438/src/client/chart-model.ts"
click service "https://github.com/itsnothuyy/stock/blob/0d8fbf24b70b9e7a98bb72d24fde1fb970c0b438/src/service/main.ts"
click http "https://github.com/itsnothuyy/stock/blob/0d8fbf24b70b9e7a98bb72d24fde1fb970c0b438/src/service/api/http-server.ts"
click snapshots "https://github.com/itsnothuyy/stock/blob/0d8fbf24b70b9e7a98bb72d24fde1fb970c0b438/src/service/api/snapshots.ts"
click sse "https://github.com/itsnothuyy/stock/blob/0d8fbf24b70b9e7a98bb72d24fde1fb970c0b438/src/service/api/events.ts"
click coordinator "https://github.com/itsnothuyy/stock/blob/0d8fbf24b70b9e7a98bb72d24fde1fb970c0b438/src/service/market-data/coordinator.ts"
click stream "https://github.com/itsnothuyy/stock/blob/0d8fbf24b70b9e7a98bb72d24fde1fb970c0b438/src/service/market-data/binance-stream.ts"
click backfill "https://github.com/itsnothuyy/stock/blob/0d8fbf24b70b9e7a98bb72d24fde1fb970c0b438/src/service/market-data/backfill.ts"
click rest "https://github.com/itsnothuyy/stock/blob/0d8fbf24b70b9e7a98bb72d24fde1fb970c0b438/src/service/market-data/binance-rest.ts"
click validation "https://github.com/itsnothuyy/stock/blob/0d8fbf24b70b9e7a98bb72d24fde1fb970c0b438/src/service/market-data/kline-validation.ts"
click sync_once "https://github.com/itsnothuyy/stock/blob/0d8fbf24b70b9e7a98bb72d24fde1fb970c0b438/src/service/market-data/sync-once.ts"
click sync_range "https://github.com/itsnothuyy/stock/blob/0d8fbf24b70b9e7a98bb72d24fde1fb970c0b438/src/service/market-data/sync-range.ts"
click projection "https://github.com/itsnothuyy/stock/blob/0d8fbf24b70b9e7a98bb72d24fde1fb970c0b438/src/service/projection/zone-projection.ts"
click rule "https://github.com/itsnothuyy/stock/blob/0d8fbf24b70b9e7a98bb72d24fde1fb970c0b438/src/analysis/zone-rule.ts"
click sqlite "https://github.com/itsnothuyy/stock/blob/0d8fbf24b70b9e7a98bb72d24fde1fb970c0b438/src/service/storage/sqlite.ts"
click migrations "https://github.com/itsnothuyy/stock/blob/0d8fbf24b70b9e7a98bb72d24fde1fb970c0b438/src/service/storage/migrations.ts"
click candles "https://github.com/itsnothuyy/stock/blob/0d8fbf24b70b9e7a98bb72d24fde1fb970c0b438/src/service/storage/candle-store.ts"
click quality "https://github.com/itsnothuyy/stock/blob/0d8fbf24b70b9e7a98bb72d24fde1fb970c0b438/src/service/storage/series-quality.ts"
click eventlog "https://github.com/itsnothuyy/stock/blob/0d8fbf24b70b9e7a98bb72d24fde1fb970c0b438/src/service/storage/event-log.ts"

classDef entry fill:#dbeafe,stroke:#2563eb,color:#172554
classDef market fill:#fef3c7,stroke:#d97706,color:#78350f
classDef analysisTone fill:#dcfce7,stroke:#16a34a,color:#14532d
classDef persistence fill:#ffe4e6,stroke:#e11d48,color:#881337
classDef interfaceTone fill:#e0e7ff,stroke:#4f46e5,color:#312e81
classDef planned fill:#f8fafc,stroke:#64748b,stroke-dasharray:5 3,color:#475569
class service,http,snapshots,sse,browser entry
class coordinator,stream,backfill,rest,validation,sync_once,sync_range,binance market
class projection,rule analysisTone
class sqlite,migrations,candles,quality,eventlog persistence
class clientmain,api,chart,model,lwc,user interfaceTone
```
