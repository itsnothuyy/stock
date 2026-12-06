import type { DatabaseSync } from "node:sqlite";

export type DurableEventType = "bar.committed" | "quality.changed" | "projection.updated" | "projection.rebuilt";

export interface LoggedEvent {
  sequence: number;
  type: DurableEventType;
  payload: unknown;
  createdAtMs: number;
}

export function appendEvent(database: DatabaseSync, type: DurableEventType, payload: unknown, createdAtMs: number): number {
  const result = database.prepare(`
    INSERT INTO event_log (event_type, payload_json, created_at_ms) VALUES (?, ?, ?)
  `).run(type, JSON.stringify(payload), createdAtMs);
  return Number(result.lastInsertRowid);
}

/** sqlite_sequence retains the high watermark even when a log row is removed. */
export function lastEventSequence(database: DatabaseSync): number {
  const row = database.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'event_log'").get() as { seq: number } | undefined;
  return row?.seq ?? 0;
}

export function readEventsAfter(database: DatabaseSync, after: number, limit = 100): LoggedEvent[] {
  const rows = database.prepare(`
    SELECT sequence, event_type AS type, payload_json AS payloadJson, created_at_ms AS createdAtMs
    FROM event_log WHERE sequence > ? ORDER BY sequence ASC LIMIT ?
  `).all(after, limit) as Array<{ sequence: number; type: DurableEventType; payloadJson: string; createdAtMs: number }>;
  return rows.map(({ payloadJson, ...row }) => ({ ...row, payload: JSON.parse(payloadJson) as unknown }));
}
