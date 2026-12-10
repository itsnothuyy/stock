import type { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { openDatabase } from "../storage/sqlite.ts";
import { atlasDatabasePath, atlasPort } from "../runtime-config.ts";
import { backfillClosedHours, type BackfillResult } from "./backfill.ts";
import type { KlineFetch } from "./binance-rest.ts";
import { chooseSyncRange } from "./sync-range.ts";
import { refreshZoneProjection } from "../projection/zone-projection.ts";

/** Refuse a manual sync while the configured local HTTP service may access the same SQLite file. */
export async function assertServiceStopped(probe: typeof fetch = fetch): Promise<void> {
  const port = atlasPort(process.env.ATLAS_PORT);
  if (port === 0) throw new Error("Cannot check whether the Atlas service is stopped with ATLAS_PORT=0");
  try {
    await probe(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1_000) });
  } catch (error) {
    if (error instanceof TypeError && (error.cause as { code?: string } | undefined)?.code === "ECONNREFUSED") return;
    throw new Error(`Cannot establish that the Atlas service is stopped: ${String(error)}`);
  }
  throw new Error(`Stop the Atlas service before running sync:once (port ${port} is active)`);
}

export async function syncOnce(database: DatabaseSync, nowMs: number, fetchImpl?: KlineFetch): Promise<BackfillResult | null> {
  const range = chooseSyncRange(database, nowMs - 2_000);
  if (!range) {
    refreshZoneProjection(database, nowMs);
    return null;
  }
  const result = await backfillClosedHours(database, { ...range, nowMs, fetchImpl });
  refreshZoneProjection(database, nowMs);
  return result;
}

async function main(): Promise<void> {
  await assertServiceStopped();
  const database = openDatabase(atlasDatabasePath(process.env.ATLAS_DB_PATH));
  try {
    const result = await syncOnce(database, Date.now());
    console.info(JSON.stringify(result ?? { message: "No settled closed hour is available" }, null, 2));
  } finally {
    database.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
