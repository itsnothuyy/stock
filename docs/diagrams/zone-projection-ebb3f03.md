# BTCUSDT/1h architecture after merged PR #10

Reviewed adaptation of the GitDiagram export supplied for PR #10 and the map regenerated after its merge. Solid edges describe implemented connections at the pinned merge commit; dashed nodes and edges show later work. The [evidence note](../evidence/zone-projection-ebb3f03.md) records the source and test checks and the diagram's limits.

```mermaid
%% GitDiagram source: https://gitdiagram.com/itsnothuyy/stock
%% User-supplied PR #10 export, reviewed against the regenerated map; code snapshot: ebb3f03458b6e344ecdb4d6986493f6d64899c2d (merged PR #10).
%% PR head e9b7f0fb8d9e4a7d71b88e43477ea448206f4bfc has the same Git tree as this merge commit.
%% Solid edges are implemented. Dashed edges and dashed nodes are planned.
flowchart TD

subgraph client["Local client"]
  user(("Researcher"))
  browser(("Browser"))
  client_app["React health scaffold<br/>main.tsx"]
  chart["Candle-zone chart<br/>(planned)"]
  paper["Paper trading<br/>(later milestone)"]
end

subgraph service["Service runtime"]
  http_service["Local HTTP service<br/>main.ts"]
  health["Health endpoint<br/>main.ts"]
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
  candle_store[("Current candles and revisions<br/>candle-store.ts")]
  quality_store[("Series quality<br/>series-quality.ts")]
  generations[("Generation and head")]
  progress[("Latest rule state<br/>projection_progress")]
  checkpoints[("256-close checkpoints<br/>analysis_checkpoints")]
  zone_events[("Append-only zone events<br/>zone_events")]
  database[("Local SQLite file")]
end

subgraph analysis["Zone analysis"]
  projection["Zone projection worker<br/>zone-projection.ts"]
  zone_rule["Pure zone rule<br/>zone-rule.ts"]
  contracts["Candle and zone contracts<br/>types.ts"]
  replay["Correction replay<br/>(task 3.3)"]
end

user -->|"opens"| browser
browser -->|"loads"| client_app
client_app -->|"checks /api/health"| health
http_service -->|"routes"| health
http_service -->|"opens database"| sqlite_open
sqlite_open -->|"runs migrations"| migrations
sqlite_open -->|"opens"| database
http_service -->|"checks setting"| market_mode
http_service -->|"starts when enabled"| coordinator
http_service -->|"refreshes on startup"| projection
coordinator -->|"connects"| stream_adapter
binance_ws -->|"kline updates"| stream_adapter
stream_adapter -->|"parsed hints"| coordinator
coordinator -->|"chooses catch-up range"| sync_range
coordinator -->|"runs REST reconciliation"| backfill
coordinator -->|"updates quality"| quality_store
coordinator -->|"onBackfill callback"| projection
sync_range -->|"reads watermark or gap"| quality_store
sync_once -->|"chooses range"| sync_range
sync_once -->|"runs bounded pass"| backfill
sync_once -->|"refreshes projection"| projection
backfill -->|"fetches pages"| rest_adapter
rest_adapter -->|"requests klines"| binance_rest
backfill -->|"normalizes klines"| validation
backfill -->|"stores revisions"| candle_store
backfill -->|"records quality"| quality_store
projection -->|"reads current revisions"| candle_store
projection -->|"checks verified watermark"| quality_store
projection -->|"advances per closed candle"| zone_rule
zone_rule -->|"uses types"| contracts
projection -->|"commits generation/head"| generations
projection -->|"commits latest state"| progress
projection -->|"commits every 256 closes"| checkpoints
projection -->|"commits events"| zone_events
candle_store --> database
quality_store --> database
generations --> database
progress --> database
checkpoints --> database
zone_events --> database
projection -.->|"future replacement generation"| replay
replay -.->|"future local API"| chart
user -.->|"future simulation"| paper

click client_app "https://github.com/itsnothuyy/stock/blob/ebb3f03458b6e344ecdb4d6986493f6d64899c2d/src/client/main.tsx"
click http_service "https://github.com/itsnothuyy/stock/blob/ebb3f03458b6e344ecdb4d6986493f6d64899c2d/src/service/main.ts"
click health "https://github.com/itsnothuyy/stock/blob/ebb3f03458b6e344ecdb4d6986493f6d64899c2d/src/service/main.ts"
click market_mode "https://github.com/itsnothuyy/stock/blob/ebb3f03458b6e344ecdb4d6986493f6d64899c2d/src/service/market-data/mode.ts"
click coordinator "https://github.com/itsnothuyy/stock/blob/ebb3f03458b6e344ecdb4d6986493f6d64899c2d/src/service/market-data/coordinator.ts"
click stream_adapter "https://github.com/itsnothuyy/stock/blob/ebb3f03458b6e344ecdb4d6986493f6d64899c2d/src/service/market-data/binance-stream.ts"
click backfill "https://github.com/itsnothuyy/stock/blob/ebb3f03458b6e344ecdb4d6986493f6d64899c2d/src/service/market-data/backfill.ts"
click rest_adapter "https://github.com/itsnothuyy/stock/blob/ebb3f03458b6e344ecdb4d6986493f6d64899c2d/src/service/market-data/binance-rest.ts"
click validation "https://github.com/itsnothuyy/stock/blob/ebb3f03458b6e344ecdb4d6986493f6d64899c2d/src/service/market-data/kline-validation.ts"
click sync_range "https://github.com/itsnothuyy/stock/blob/ebb3f03458b6e344ecdb4d6986493f6d64899c2d/src/service/market-data/sync-range.ts"
click sync_once "https://github.com/itsnothuyy/stock/blob/ebb3f03458b6e344ecdb4d6986493f6d64899c2d/src/service/market-data/sync-once.ts"
click sqlite_open "https://github.com/itsnothuyy/stock/blob/ebb3f03458b6e344ecdb4d6986493f6d64899c2d/src/service/storage/sqlite.ts"
click migrations "https://github.com/itsnothuyy/stock/blob/ebb3f03458b6e344ecdb4d6986493f6d64899c2d/src/service/storage/migrations.ts"
click candle_store "https://github.com/itsnothuyy/stock/blob/ebb3f03458b6e344ecdb4d6986493f6d64899c2d/src/service/storage/candle-store.ts"
click quality_store "https://github.com/itsnothuyy/stock/blob/ebb3f03458b6e344ecdb4d6986493f6d64899c2d/src/service/storage/series-quality.ts"
click generations "https://github.com/itsnothuyy/stock/blob/ebb3f03458b6e344ecdb4d6986493f6d64899c2d/src/service/projection/zone-projection.ts"
click progress "https://github.com/itsnothuyy/stock/blob/ebb3f03458b6e344ecdb4d6986493f6d64899c2d/src/service/projection/zone-projection.ts"
click checkpoints "https://github.com/itsnothuyy/stock/blob/ebb3f03458b6e344ecdb4d6986493f6d64899c2d/src/service/projection/zone-projection.ts"
click zone_events "https://github.com/itsnothuyy/stock/blob/ebb3f03458b6e344ecdb4d6986493f6d64899c2d/src/service/projection/zone-projection.ts"
click projection "https://github.com/itsnothuyy/stock/blob/ebb3f03458b6e344ecdb4d6986493f6d64899c2d/src/service/projection/zone-projection.ts"
click zone_rule "https://github.com/itsnothuyy/stock/blob/ebb3f03458b6e344ecdb4d6986493f6d64899c2d/src/analysis/zone-rule.ts"
click contracts "https://github.com/itsnothuyy/stock/blob/ebb3f03458b6e344ecdb4d6986493f6d64899c2d/src/analysis/types.ts"

classDef entry fill:#dbeafe,stroke:#2563eb,stroke-width:1.5px,color:#172554
classDef ingest fill:#fef3c7,stroke:#d97706,stroke-width:1.5px,color:#78350f
classDef persistence fill:#dcfce7,stroke:#16a34a,stroke-width:1.5px,color:#14532d
classDef analysisTone fill:#ffe4e6,stroke:#e11d48,stroke-width:1.5px,color:#881337
classDef planned fill:#f8fafc,stroke:#64748b,stroke-width:1.5px,stroke-dasharray:5 3,color:#475569
class user,browser,client_app,http_service,health,market_mode entry
class coordinator,stream_adapter,backfill,rest_adapter,validation,sync_range,sync_once,binance_ws,binance_rest ingest
class sqlite_open,migrations,candle_store,quality_store,generations,progress,checkpoints,zone_events,database persistence
class projection,zone_rule,contracts analysisTone
class chart,paper,replay planned
```
