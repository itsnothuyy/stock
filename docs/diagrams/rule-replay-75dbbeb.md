# BTCUSDT/1h rule and correction replay after merged PR #12

Reviewed adaptation of the [GitDiagram repository map](https://gitdiagram.com/itsnothuyy/stock), regenerated after PR #12 merged. Solid edges describe implemented code at the pinned merge commit. Dashed edges identify the later local API and chart. The [evidence note](../evidence/rule-replay-75dbbeb.md) records checked connections and omissions in the generated map.

```mermaid
%% GitDiagram source: https://gitdiagram.com/itsnothuyy/stock
%% User-supplied PR #12 export and post-merge regeneration; code snapshot: 75dbbeb9953e58951f8774308b783361c91eef0e (merged PR #12).
%% The PR head 2203949bc8327b56722910b955488642aa9894cf has the same Git tree.
%% Solid edges are implemented. Dashed edges are planned.
flowchart TD

subgraph app["Local application"]
  user(("Researcher"))
  browser(("Browser"))
  client["React health scaffold<br/>main.tsx"]
  service["Local HTTP service<br/>main.ts"]
  manual["One-shot sync<br/>sync-once.ts"]
  zones_api["Zone API and SSE<br/>(task 4.1)"]
  chart["Candle-zone chart<br/>(tasks 4.2–4.3)"]
end

subgraph market["Market data"]
  binance_ws{{"Public Binance WebSocket"}}
  stream["Stream adapter<br/>binance-stream.ts"]
  coordinator["Feed coordinator<br/>coordinator.ts"]
  sync_range["Sync range<br/>sync-range.ts"]
  backfill["REST backfill<br/>backfill.ts"]
  validation["Kline validation<br/>kline-validation.ts"]
  rest["REST adapter<br/>binance-rest.ts"]
  binance_rest{{"Public Binance REST"}}
end

subgraph analysis["Zone analysis"]
  projection["Projection worker<br/>zone-projection.ts"]
  rule["Pure zone rule<br/>zone-rule.ts"]
  replay["Checkpoint selection and replay<br/>zone-projection.ts"]
  publication["Atomic replacement publication<br/>zone-projection.ts"]
end

subgraph storage["Local SQLite"]
  db_open["Database boundary<br/>sqlite.ts"]
  migrations["Schema migrations<br/>migrations.ts"]
  database[("SQLite file")]
  candles[("Current candle pointer and revisions<br/>candle-store.ts")]
  quality[("Series quality<br/>series-quality.ts")]
  progress[("Projection progress")]
  checkpoints[("256-close checkpoints")]
  generations[("Generations and current head")]
  events[("Generation-scoped zone events")]
  event_log[("Sequenced event log")]
end

user -->|"opens"| browser
browser -->|"loads"| client
client -->|"GET /api/health"| service
service -->|"opens before listening"| db_open
db_open -->|"runs"| migrations
db_open -->|"opens"| database
service -->|"starts when enabled"| coordinator
service -->|"refreshes on startup"| projection
user -->|"runs CLI while service stopped"| manual
manual -->|"chooses range"| sync_range
manual -->|"backfills"| backfill
manual -->|"refreshes"| projection

coordinator -->|"connects"| stream
binance_ws -->|"sends updates"| stream
stream -->|"preview and close hints"| coordinator
coordinator -->|"chooses catch-up"| sync_range
coordinator -->|"reconciles"| backfill
coordinator -->|"refreshes after backfill"| projection
sync_range -->|"reads watermark or gap"| quality
backfill -->|"fetches pages"| rest
rest -->|"requests klines"| binance_rest
backfill -->|"validates rows"| validation
backfill -->|"stores verified closes"| candles
backfill -->|"updates coverage"| quality

candles -->|"correction marks rebuilding in revision transaction"| progress
projection -->|"reads current revisions"| candles
projection -->|"checks verified watermark"| quality
projection -->|"advances normal series"| rule
projection -->|"detects correction"| replay
replay -->|"validates saved fingerprint and state"| checkpoints
replay -->|"re-evaluates suffix"| rule
replay -->|"complete result"| publication
publication -->|"writes replacement and supersedes old"| generations
publication -->|"writes latest state"| progress
publication -->|"copies and rebuilds"| checkpoints
publication -->|"writes ordered events"| events
publication -->|"appends projection.rebuilt, visible on commit"| event_log

candles --> database
quality --> database
progress --> database
checkpoints --> database
generations --> database
events --> database
event_log --> database
event_log -.->|"later SSE reader"| zones_api
zones_api -.->|"later snapshot and events"| chart
client -.->|"later chart view"| chart

click client "https://github.com/itsnothuyy/stock/blob/75dbbeb9953e58951f8774308b783361c91eef0e/src/client/main.tsx"
click service "https://github.com/itsnothuyy/stock/blob/75dbbeb9953e58951f8774308b783361c91eef0e/src/service/main.ts"
click manual "https://github.com/itsnothuyy/stock/blob/75dbbeb9953e58951f8774308b783361c91eef0e/src/service/market-data/sync-once.ts"
click stream "https://github.com/itsnothuyy/stock/blob/75dbbeb9953e58951f8774308b783361c91eef0e/src/service/market-data/binance-stream.ts"
click coordinator "https://github.com/itsnothuyy/stock/blob/75dbbeb9953e58951f8774308b783361c91eef0e/src/service/market-data/coordinator.ts"
click sync_range "https://github.com/itsnothuyy/stock/blob/75dbbeb9953e58951f8774308b783361c91eef0e/src/service/market-data/sync-range.ts"
click backfill "https://github.com/itsnothuyy/stock/blob/75dbbeb9953e58951f8774308b783361c91eef0e/src/service/market-data/backfill.ts"
click validation "https://github.com/itsnothuyy/stock/blob/75dbbeb9953e58951f8774308b783361c91eef0e/src/service/market-data/kline-validation.ts"
click rest "https://github.com/itsnothuyy/stock/blob/75dbbeb9953e58951f8774308b783361c91eef0e/src/service/market-data/binance-rest.ts"
click projection "https://github.com/itsnothuyy/stock/blob/75dbbeb9953e58951f8774308b783361c91eef0e/src/service/projection/zone-projection.ts"
click replay "https://github.com/itsnothuyy/stock/blob/75dbbeb9953e58951f8774308b783361c91eef0e/src/service/projection/zone-projection.ts"
click publication "https://github.com/itsnothuyy/stock/blob/75dbbeb9953e58951f8774308b783361c91eef0e/src/service/projection/zone-projection.ts"
click rule "https://github.com/itsnothuyy/stock/blob/75dbbeb9953e58951f8774308b783361c91eef0e/src/analysis/zone-rule.ts"
click db_open "https://github.com/itsnothuyy/stock/blob/75dbbeb9953e58951f8774308b783361c91eef0e/src/service/storage/sqlite.ts"
click migrations "https://github.com/itsnothuyy/stock/blob/75dbbeb9953e58951f8774308b783361c91eef0e/src/service/storage/migrations.ts"
click candles "https://github.com/itsnothuyy/stock/blob/75dbbeb9953e58951f8774308b783361c91eef0e/src/service/storage/candle-store.ts"
click quality "https://github.com/itsnothuyy/stock/blob/75dbbeb9953e58951f8774308b783361c91eef0e/src/service/storage/series-quality.ts"
click progress "https://github.com/itsnothuyy/stock/blob/75dbbeb9953e58951f8774308b783361c91eef0e/src/service/projection/zone-projection.ts"
click checkpoints "https://github.com/itsnothuyy/stock/blob/75dbbeb9953e58951f8774308b783361c91eef0e/src/service/projection/zone-projection.ts"
click generations "https://github.com/itsnothuyy/stock/blob/75dbbeb9953e58951f8774308b783361c91eef0e/src/service/projection/zone-projection.ts"
click events "https://github.com/itsnothuyy/stock/blob/75dbbeb9953e58951f8774308b783361c91eef0e/src/service/projection/zone-projection.ts"
click event_log "https://github.com/itsnothuyy/stock/blob/75dbbeb9953e58951f8774308b783361c91eef0e/src/service/projection/zone-projection.ts"

classDef entry fill:#dbeafe,stroke:#2563eb,stroke-width:1.5px,color:#172554
classDef ingest fill:#fef3c7,stroke:#d97706,stroke-width:1.5px,color:#78350f
classDef persistence fill:#dcfce7,stroke:#16a34a,stroke-width:1.5px,color:#14532d
classDef analysisTone fill:#ffe4e6,stroke:#e11d48,stroke-width:1.5px,color:#881337
classDef planned fill:#f8fafc,stroke:#64748b,stroke-width:1.5px,stroke-dasharray:5 3,color:#475569
class user,browser,client,service,manual entry
class binance_ws,stream,coordinator,sync_range,backfill,validation,rest,binance_rest ingest
class db_open,migrations,database,candles,quality,progress,checkpoints,generations,events,event_log persistence
class projection,rule,replay,publication analysisTone
class zones_api,chart planned
```
