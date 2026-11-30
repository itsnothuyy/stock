# BTCUSDT/1h service map at merged PR #4

Reviewed adaptation of the user-supplied GitDiagram export. Solid connections are present in code; dashed connections and nodes are planned. See the [evidence note](../evidence/gitdiagram-pr4.md) for the checks and corrections.

```mermaid
%% Reviewed adaptation of the GitDiagram export supplied for PR #4.
%% Source: https://gitdiagram.com/itsnothuyy/stock
%% Code snapshot: 418b71a1f467641dfe04a572c075570fd475caa2 (merged PR #4)
%% Solid edges are present in code. Dashed edges and dashed nodes are planned.
flowchart TD

subgraph group_ingest["Market data"]
  node_service["HTTP health service<br/>main.ts"]
  node_binance["Binance REST<br/>binance-rest.ts"]
  node_backfill["REST backfill<br/>backfill.ts"]
  node_validation["Kline validation<br/>kline-validation.ts"]
  node_reconcile["Close reconciliation<br/>(planned)"]
end

subgraph group_storage["SQLite storage"]
  node_candles[("Candle revisions<br/>candle-store.ts")]
  node_quality[("Series quality<br/>series-quality.ts")]
  node_sqlite["Database boundary<br/>sqlite.ts"]
  node_migrations["Schema migrations<br/>migrations.ts"]
end

subgraph group_analysis["Analysis and replay"]
  node_contracts["Analysis contracts<br/>types.ts"]
  node_zones["Structure zones<br/>(planned)"]
  node_replay["Replay publication<br/>(planned)"]
end

subgraph group_client["Client"]
  node_healthui["Health scaffold<br/>main.tsx"]
  node_chart["Candle-zone chart<br/>(planned)"]
end

node_user(("Local user"))
node_test["Controlled caller / tests"]
node_binance_service{{"Binance Spot"}}
node_localdb[("Local SQLite file")]

node_user -->|"opens client"| node_healthui
node_healthui -->|"GET /api/health"| node_service
node_service -->|"opens database"| node_sqlite
node_sqlite -->|"migrates schema"| node_migrations
node_sqlite -->|"opens file"| node_localdb
node_test -->|"invokes exported function"| node_backfill
node_backfill -->|"fetches pages"| node_binance
node_binance -->|"requests candles"| node_binance_service
node_backfill -->|"normalizes rows"| node_validation
node_backfill -->|"reads and writes"| node_candles
node_backfill -->|"tracks coverage"| node_quality
node_candles -->|"uses candle types"| node_contracts
node_service -.->|"future close hints"| node_reconcile
node_reconcile -.->|"coordinates"| node_backfill
node_candles -.->|"supplies candle history"| node_zones
node_zones -.->|"produces zone events"| node_replay
node_replay -.->|"publishes projections"| node_chart
node_user -.->|"views research"| node_chart

click node_service "https://github.com/itsnothuyy/stock/blob/418b71a1f467641dfe04a572c075570fd475caa2/src/service/main.ts"
click node_healthui "https://github.com/itsnothuyy/stock/blob/418b71a1f467641dfe04a572c075570fd475caa2/src/client/main.tsx"
click node_binance "https://github.com/itsnothuyy/stock/blob/418b71a1f467641dfe04a572c075570fd475caa2/src/service/market-data/binance-rest.ts"
click node_backfill "https://github.com/itsnothuyy/stock/blob/418b71a1f467641dfe04a572c075570fd475caa2/src/service/market-data/backfill.ts"
click node_validation "https://github.com/itsnothuyy/stock/blob/418b71a1f467641dfe04a572c075570fd475caa2/src/service/market-data/kline-validation.ts"
click node_candles "https://github.com/itsnothuyy/stock/blob/418b71a1f467641dfe04a572c075570fd475caa2/src/service/storage/candle-store.ts"
click node_quality "https://github.com/itsnothuyy/stock/blob/418b71a1f467641dfe04a572c075570fd475caa2/src/service/storage/series-quality.ts"
click node_sqlite "https://github.com/itsnothuyy/stock/blob/418b71a1f467641dfe04a572c075570fd475caa2/src/service/storage/sqlite.ts"
click node_migrations "https://github.com/itsnothuyy/stock/blob/418b71a1f467641dfe04a572c075570fd475caa2/src/service/storage/migrations.ts"
click node_contracts "https://github.com/itsnothuyy/stock/blob/418b71a1f467641dfe04a572c075570fd475caa2/src/analysis/types.ts"

classDef ingest fill:#dbeafe,stroke:#2563eb,stroke-width:1.5px,color:#172554
classDef storage fill:#fef3c7,stroke:#d97706,stroke-width:1.5px,color:#78350f
classDef analysis fill:#dcfce7,stroke:#16a34a,stroke-width:1.5px,color:#14532d
classDef client fill:#ffe4e6,stroke:#e11d48,stroke-width:1.5px,color:#881337
classDef external fill:#e0e7ff,stroke:#4f46e5,stroke-width:1.5px,color:#312e81
classDef planned fill:#f8fafc,stroke:#64748b,stroke-width:1.5px,stroke-dasharray:5 3,color:#475569
class node_service,node_binance,node_backfill,node_validation,node_test,node_user ingest
class node_candles,node_quality,node_sqlite,node_migrations,node_localdb storage
class node_contracts analysis
class node_healthui client
class node_binance_service external
class node_reconcile,node_zones,node_replay,node_chart planned
```
