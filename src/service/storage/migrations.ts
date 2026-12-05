import type { DatabaseSync } from "node:sqlite";

export const SCHEMA_VERSION = 2;

/** Frozen first migration; exported so upgrade tests can construct a genuine v1 file. */
export const SCHEMA_V1 = `
CREATE TABLE candle_revisions (
  venue TEXT NOT NULL,
  symbol TEXT NOT NULL,
  interval TEXT NOT NULL,
  open_time_ms INTEGER NOT NULL CHECK (open_time_ms >= 0),
  revision INTEGER NOT NULL CHECK (revision > 0),
  close_time_ms INTEGER NOT NULL CHECK (close_time_ms >= open_time_ms),
  open TEXT NOT NULL,
  high TEXT NOT NULL,
  low TEXT NOT NULL,
  close TEXT NOT NULL,
  base_volume TEXT NOT NULL,
  closed INTEGER NOT NULL CHECK (closed = 1),
  source TEXT NOT NULL CHECK (source = 'rest'),
  observed_at_ms INTEGER NOT NULL CHECK (observed_at_ms >= 0),
  source_hash TEXT NOT NULL CHECK (length(source_hash) > 0),
  PRIMARY KEY (venue, symbol, interval, open_time_ms, revision)
) STRICT;

CREATE TRIGGER candle_revisions_no_update
BEFORE UPDATE ON candle_revisions
BEGIN SELECT RAISE(ABORT, 'candle revisions are append-only'); END;

CREATE TRIGGER candle_revisions_no_delete
BEFORE DELETE ON candle_revisions
BEGIN SELECT RAISE(ABORT, 'candle revisions are append-only'); END;

CREATE TABLE candles (
  venue TEXT NOT NULL,
  symbol TEXT NOT NULL,
  interval TEXT NOT NULL,
  open_time_ms INTEGER NOT NULL CHECK (open_time_ms >= 0),
  current_revision INTEGER NOT NULL CHECK (current_revision > 0),
  PRIMARY KEY (venue, symbol, interval, open_time_ms),
  FOREIGN KEY (venue, symbol, interval, open_time_ms, current_revision)
    REFERENCES candle_revisions (venue, symbol, interval, open_time_ms, revision)
) STRICT;

CREATE TABLE series_quality (
  venue TEXT NOT NULL,
  symbol TEXT NOT NULL,
  interval TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('current', 'stale', 'gap', 'rate_limited', 'rebuilding')),
  last_verified_close_time_ms INTEGER,
  missing_from_open_time_ms INTEGER,
  missing_to_open_time_ms INTEGER,
  reason TEXT,
  updated_at_ms INTEGER NOT NULL CHECK (updated_at_ms >= 0),
  PRIMARY KEY (venue, symbol, interval)
) STRICT;

CREATE TABLE projection_generations (
  venue TEXT NOT NULL,
  symbol TEXT NOT NULL,
  interval TEXT NOT NULL,
  rule_version TEXT NOT NULL,
  generation INTEGER NOT NULL CHECK (generation > 0),
  analysis_start_open_time_ms INTEGER NOT NULL,
  input_fingerprint TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL,
  published_at_ms INTEGER,
  superseded_at_ms INTEGER,
  PRIMARY KEY (venue, symbol, interval, rule_version, generation)
) STRICT;

CREATE TABLE projection_heads (
  venue TEXT NOT NULL,
  symbol TEXT NOT NULL,
  interval TEXT NOT NULL,
  rule_version TEXT NOT NULL,
  current_generation INTEGER NOT NULL,
  PRIMARY KEY (venue, symbol, interval, rule_version),
  FOREIGN KEY (venue, symbol, interval, rule_version, current_generation)
    REFERENCES projection_generations (venue, symbol, interval, rule_version, generation)
) STRICT;

CREATE TABLE analysis_checkpoints (
  venue TEXT NOT NULL,
  symbol TEXT NOT NULL,
  interval TEXT NOT NULL,
  rule_version TEXT NOT NULL,
  generation INTEGER NOT NULL,
  last_processed_close_time_ms INTEGER NOT NULL,
  analysis_start_open_time_ms INTEGER NOT NULL,
  input_fingerprint TEXT NOT NULL,
  state_json TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL,
  PRIMARY KEY (venue, symbol, interval, rule_version, generation, last_processed_close_time_ms),
  FOREIGN KEY (venue, symbol, interval, rule_version, generation)
    REFERENCES projection_generations (venue, symbol, interval, rule_version, generation)
) STRICT;

CREATE INDEX analysis_checkpoints_by_close
  ON analysis_checkpoints (venue, symbol, interval, rule_version, last_processed_close_time_ms DESC);

CREATE TABLE event_log (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  event_type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL
) STRICT;
`;

const SCHEMA_V2 = `
CREATE TABLE projection_progress (
  venue TEXT NOT NULL,
  symbol TEXT NOT NULL,
  interval TEXT NOT NULL,
  rule_version TEXT NOT NULL,
  generation INTEGER NOT NULL CHECK (generation > 0),
  analysis_start_open_time_ms INTEGER NOT NULL CHECK (analysis_start_open_time_ms >= 0),
  last_processed_close_time_ms INTEGER NOT NULL CHECK (last_processed_close_time_ms >= 0),
  processed_bars INTEGER NOT NULL CHECK (processed_bars > 0),
  event_count INTEGER NOT NULL CHECK (event_count >= 0),
  input_fingerprint TEXT NOT NULL,
  state_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ready', 'rebuilding')),
  updated_at_ms INTEGER NOT NULL CHECK (updated_at_ms >= 0),
  PRIMARY KEY (venue, symbol, interval, rule_version),
  FOREIGN KEY (venue, symbol, interval, rule_version, generation)
    REFERENCES projection_generations (venue, symbol, interval, rule_version, generation)
) STRICT;

CREATE TABLE zone_events (
  venue TEXT NOT NULL,
  symbol TEXT NOT NULL,
  interval TEXT NOT NULL,
  rule_version TEXT NOT NULL,
  generation INTEGER NOT NULL CHECK (generation > 0),
  event_ordinal INTEGER NOT NULL CHECK (event_ordinal > 0),
  event_key TEXT NOT NULL UNIQUE,
  pivot_open_time_ms INTEGER NOT NULL CHECK (pivot_open_time_ms >= 0),
  side TEXT NOT NULL CHECK (side IN ('support', 'resistance')),
  action TEXT NOT NULL CHECK (action IN ('candidate', 'confirmed', 'touched', 'invalidated')),
  effective_close_time_ms INTEGER NOT NULL CHECK (effective_close_time_ms >= 0),
  lower TEXT NOT NULL,
  upper TEXT NOT NULL,
  source_open_time_ms INTEGER NOT NULL CHECK (source_open_time_ms >= 0),
  source_revision INTEGER NOT NULL CHECK (source_revision > 0),
  PRIMARY KEY (venue, symbol, interval, rule_version, generation, event_ordinal),
  FOREIGN KEY (venue, symbol, interval, rule_version, generation)
    REFERENCES projection_generations (venue, symbol, interval, rule_version, generation),
  FOREIGN KEY (venue, symbol, interval, source_open_time_ms, source_revision)
    REFERENCES candle_revisions (venue, symbol, interval, open_time_ms, revision)
) STRICT;

CREATE INDEX zone_events_by_close
  ON zone_events (venue, symbol, interval, rule_version, generation, effective_close_time_ms, event_ordinal);

CREATE TRIGGER zone_events_no_update
BEFORE UPDATE ON zone_events
BEGIN SELECT RAISE(ABORT, 'zone events are append-only'); END;

CREATE TRIGGER zone_events_no_delete
BEFORE DELETE ON zone_events
BEGIN SELECT RAISE(ABORT, 'zone events are append-only'); END;
`;

/** Migrate one file atomically. Schema changes are never inferred from table presence. */
export function migrateDatabase(database: DatabaseSync): void {
  const row = database.prepare("PRAGMA user_version").get() as { user_version: number };
  const version = row.user_version;
  if (version === SCHEMA_VERSION) return;
  if (version !== 0 && version !== 1) {
    throw new Error(`Unsupported SQLite schema version ${version}; expected 0, 1, or ${SCHEMA_VERSION}`);
  }

  database.exec("BEGIN IMMEDIATE");
  try {
    if (version === 0) database.exec(SCHEMA_V1);
    database.exec(SCHEMA_V2);
    database.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    database.exec("COMMIT");
  } catch (error) {
    if (database.isTransaction) database.exec("ROLLBACK");
    throw error;
  }
}
