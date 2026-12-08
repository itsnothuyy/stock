# Local BTCUSDT/1h read API

The Node service listens on `127.0.0.1:4317`. During development, Vite proxies `/api` from `127.0.0.1:5173`. The React chart loads `/api/candles` and `/api/zones` on page open, on manual refresh, and after durable notifications. All routes are read-only and fixed to `BINANCE_SPOT:BTCUSDT/1h`. A supplied `venue`, `symbol`, or `interval` parameter must match that identity. Responses carry `apiVersion: 1`; there are no permissive CORS headers.

| Route | Result |
| --- | --- |
| `GET /api/health` | SQLite readiness. |
| `GET /api/candles?from=<ms>&to=<ms>&limit=<n>` | Current, REST-verified closed candle revisions, ordered by UTC `openTimeMs`; quality, `lastEventSequence`, optional in-memory `preview`, and `nextBeforeOpenTimeMs`. |
| `GET /api/zones` | Quality, `lastEventSequence`, and one projection with status `warming`, `ready`, or `rebuilding`. Only `ready` exposes current-generation zone events. |
| `GET /api/events?after=<sequence>` | Server-sent events strictly after the sequence; `Last-Event-ID` takes precedence on reconnect. Without a cursor, only new events are streamed. |

`from` and `to` are inclusive, aligned UTC millisecond **open** times. The default candle page is the newest 500 rows; `limit` may be 1–1,000. Results are returned oldest to newest. If `nextBeforeOpenTimeMs` is non-null, pass it as the next `to` to fetch older rows. Invalid parameters return HTTP 400; unsupported methods return 405.

Every durable SSE frame has `id: <event_log.sequence>` and a JSON envelope with `apiVersion`, `sequence`, `type`, `payload`, and `createdAtMs`. The durable types are `bar.committed`, `quality.changed`, `projection.updated`, and `projection.rebuilt`. A candle revision, meaningful quality change, or normal projection update commits its notification in the same SQLite transaction as its state. The existing correction replay transaction commits `projection.rebuilt` with the replacement generation. Event sequences can have gaps; clients should reload snapshots if they detect one.

`candle.preview` frames have **no ID** and cannot be replayed. A `preview: null` frame clears the provisional candle. Preview is separate from the `candles` array, never enters SQLite, and never becomes a zone input.

The chart opens SSE after loading candle and zone snapshots with the same sequence, using `?after=<lastEventSequence>` to cover notifications committed between the reads and subscription. Durable notifications invalidate the displayed snapshot; the chart reloads both endpoints rather than applying event payloads as partial patches. A skipped sequence, invalid event, or disconnected stream hides zone overlays until a fresh coherent snapshot and stream connection are available. A reconnect also reloads the current in-memory preview; provisional preview frames do not advance the durable cursor.
