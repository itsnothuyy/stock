# BTCUSDT/1h API + chart after merged PR #18

Reviewed adaptation of the user-supplied [GitDiagram map](https://gitdiagram.com/itsnothuyy/stock), regenerated from public `main` after [PR #18](https://github.com/itsnothuyy/stock/pull/18) merged. This snapshot is pinned to merge commit `31bbd03aa8bda0570958c64cd587901e9cd1d3cf`. The [evidence note](../evidence/api-chart-31bbd03.md) explains corrections to generated connections and what source and tests establish. Arrows show implemented dependencies or data paths, not proof of runtime behavior.

```mermaid
%% GitDiagram source: https://gitdiagram.com/itsnothuyy/stock
%% User-supplied PR #18 export; Regenerate run against public main on 2026-12-08.
%% Reviewed against merge commit 31bbd03aa8bda0570958c64cd587901e9cd1d3cf.
%% PR head 0c97904f899ad0d81f8229ea68c02d17ac7f6d70 has the same Git tree.
flowchart TD

subgraph ingest["Market data"]
  coordinator["Feed coordinator<br/>coordinator.ts"]
  backfill["REST backfill<br/>backfill.ts"]
  rest["REST adapter<br/>binance-rest.ts"]
  stream["Stream adapter<br/>binance-stream.ts"]
  validation["Kline validation<br/>kline-validation.ts"]
  sync_range["Sync range<br/>sync-range.ts"]
  sync_once["Manual sync<br/>sync-once.ts"]
  mode["Offline switch<br/>mode.ts"]
end

subgraph analysis["Zone analysis"]
  projection["Zone projection<br/>zone-projection.ts"]
  rule["Pure zone rule<br/>zone-rule.ts"]
end

subgraph storage_api["Storage and API"]
  service["Service runtime<br/>main.ts"]
  sqlite[("SQLite boundary<br/>sqlite.ts")]
  migrations["Schema migrations<br/>migrations.ts"]
  candles[("Candle revisions<br/>candle-store.ts")]
  eventlog[("Durable event log<br/>event-log.ts")]
  quality[("Series quality<br/>series-quality.ts")]
  http["HTTP server<br/>http-server.ts"]
  snapshots["Snapshot API<br/>snapshots.ts"]
  sse["SSE events<br/>events.ts"]
end

subgraph client["Terminal client"]
  clientmain["Client entry<br/>main.tsx"]
  clientapi["Snapshot client<br/>api.ts"]
  model["Chart model<br/>chart-model.ts"]
  chart["Candle-zone chart<br/>CandleZoneChart.tsx"]
  livesync["Live sync<br/>live-sync.ts"]
end

user(("Researcher"))
binance_rest{{"Binance REST"}}
binance_ws{{"Binance stream"}}
browser(("Browser"))

service -->|"opens"| sqlite
sqlite -->|"applies"| migrations
service -->|"creates"| http
service -->|"checks"| mode
service -->|"starts"| coordinator
service -->|"refreshes on startup and backfill"| projection
coordinator -->|"connects"| stream
binance_ws -->|"sends updates"| stream
stream -->|"delivers validated hints and preview"| coordinator
stream -->|"canonicalizes preview decimals"| validation
coordinator -->|"chooses range"| sync_range
coordinator -->|"reconciles"| backfill
backfill -->|"fetches pages"| rest
rest -->|"requests klines"| binance_rest
backfill -->|"validates REST rows"| validation
backfill -->|"persists revisions"| candles
backfill -->|"updates coverage"| quality
sync_once -->|"opens"| sqlite
sync_once -->|"chooses range"| sync_range
sync_once -->|"runs bounded backfill"| backfill
sync_once -->|"refreshes projection"| projection
projection -->|"reads current revisions"| candles
projection -->|"checks watermark"| quality
projection -->|"advances or replays"| rule
projection -->|"records publication notice"| eventlog
candles -->|"records bar.committed"| eventlog
quality -->|"records quality.changed"| eventlog

http -->|"routes GET snapshots"| snapshots
http -->|"serves /api/events"| sse
snapshots -->|"pages current candles"| candles
snapshots -->|"reads published generation"| projection
snapshots -->|"reads quality"| quality
snapshots -->|"reads sequence"| eventlog
sse -->|"replays durable notifications"| eventlog
service -->|"publishes provisional preview"| sse

user -->|"uses terminal"| browser
browser -->|"opens app"| clientmain
clientmain -->|"creates and stops"| livesync
livesync -->|"loads coherent snapshots"| clientapi
clientapi -->|"GET /api/candles and /api/zones"| http
livesync -->|"subscribes after snapshot sequence"| sse
sse -->|"sends durable events and preview"| livesync
clientmain -->|"renders props"| chart
clientmain -->|"maps event list times"| model
chart -->|"maps candles, markers and bands"| model

click coordinator "https://github.com/itsnothuyy/stock/blob/31bbd03aa8bda0570958c64cd587901e9cd1d3cf/src/service/market-data/coordinator.ts"
click backfill "https://github.com/itsnothuyy/stock/blob/31bbd03aa8bda0570958c64cd587901e9cd1d3cf/src/service/market-data/backfill.ts"
click rest "https://github.com/itsnothuyy/stock/blob/31bbd03aa8bda0570958c64cd587901e9cd1d3cf/src/service/market-data/binance-rest.ts"
click stream "https://github.com/itsnothuyy/stock/blob/31bbd03aa8bda0570958c64cd587901e9cd1d3cf/src/service/market-data/binance-stream.ts"
click validation "https://github.com/itsnothuyy/stock/blob/31bbd03aa8bda0570958c64cd587901e9cd1d3cf/src/service/market-data/kline-validation.ts"
click sync_range "https://github.com/itsnothuyy/stock/blob/31bbd03aa8bda0570958c64cd587901e9cd1d3cf/src/service/market-data/sync-range.ts"
click sync_once "https://github.com/itsnothuyy/stock/blob/31bbd03aa8bda0570958c64cd587901e9cd1d3cf/src/service/market-data/sync-once.ts"
click mode "https://github.com/itsnothuyy/stock/blob/31bbd03aa8bda0570958c64cd587901e9cd1d3cf/src/service/market-data/mode.ts"
click projection "https://github.com/itsnothuyy/stock/blob/31bbd03aa8bda0570958c64cd587901e9cd1d3cf/src/service/projection/zone-projection.ts"
click rule "https://github.com/itsnothuyy/stock/blob/31bbd03aa8bda0570958c64cd587901e9cd1d3cf/src/analysis/zone-rule.ts"
click service "https://github.com/itsnothuyy/stock/blob/31bbd03aa8bda0570958c64cd587901e9cd1d3cf/src/service/main.ts"
click sqlite "https://github.com/itsnothuyy/stock/blob/31bbd03aa8bda0570958c64cd587901e9cd1d3cf/src/service/storage/sqlite.ts"
click migrations "https://github.com/itsnothuyy/stock/blob/31bbd03aa8bda0570958c64cd587901e9cd1d3cf/src/service/storage/migrations.ts"
click candles "https://github.com/itsnothuyy/stock/blob/31bbd03aa8bda0570958c64cd587901e9cd1d3cf/src/service/storage/candle-store.ts"
click eventlog "https://github.com/itsnothuyy/stock/blob/31bbd03aa8bda0570958c64cd587901e9cd1d3cf/src/service/storage/event-log.ts"
click quality "https://github.com/itsnothuyy/stock/blob/31bbd03aa8bda0570958c64cd587901e9cd1d3cf/src/service/storage/series-quality.ts"
click http "https://github.com/itsnothuyy/stock/blob/31bbd03aa8bda0570958c64cd587901e9cd1d3cf/src/service/api/http-server.ts"
click snapshots "https://github.com/itsnothuyy/stock/blob/31bbd03aa8bda0570958c64cd587901e9cd1d3cf/src/service/api/snapshots.ts"
click sse "https://github.com/itsnothuyy/stock/blob/31bbd03aa8bda0570958c64cd587901e9cd1d3cf/src/service/api/events.ts"
click clientmain "https://github.com/itsnothuyy/stock/blob/31bbd03aa8bda0570958c64cd587901e9cd1d3cf/src/client/main.tsx"
click clientapi "https://github.com/itsnothuyy/stock/blob/31bbd03aa8bda0570958c64cd587901e9cd1d3cf/src/client/api.ts"
click model "https://github.com/itsnothuyy/stock/blob/31bbd03aa8bda0570958c64cd587901e9cd1d3cf/src/client/chart-model.ts"
click chart "https://github.com/itsnothuyy/stock/blob/31bbd03aa8bda0570958c64cd587901e9cd1d3cf/src/client/CandleZoneChart.tsx"
click livesync "https://github.com/itsnothuyy/stock/blob/31bbd03aa8bda0570958c64cd587901e9cd1d3cf/src/client/live-sync.ts"

classDef market fill:#dbeafe,stroke:#2563eb,color:#172554
classDef analysisTone fill:#fef3c7,stroke:#d97706,color:#78350f
classDef persistence fill:#dcfce7,stroke:#16a34a,color:#14532d
classDef interfaceTone fill:#ffe4e6,stroke:#e11d48,color:#881337
classDef external fill:#e0e7ff,stroke:#4f46e5,color:#312e81
class coordinator,backfill,rest,stream,validation,sync_range,sync_once,mode market
class projection,rule analysisTone
class service,sqlite,migrations,candles,eventlog,quality,http,snapshots,sse persistence
class clientmain,clientapi,model,chart,livesync interfaceTone
class user,browser,binance_rest,binance_ws external
```
