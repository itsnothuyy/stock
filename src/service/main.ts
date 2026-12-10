import type { AddressInfo } from "node:net";
import { createAtlasHttpServer } from "./api/http-server.ts";
import { openDatabase } from "./storage/sqlite.ts";
import { MarketDataCoordinator } from "./market-data/coordinator.ts";
import { isMarketDataEnabled } from "./market-data/mode.ts";
import { refreshZoneProjection } from "./projection/zone-projection.ts";
import { atlasDatabasePath, atlasPort } from "./runtime-config.ts";

const host = "127.0.0.1";
const port = atlasPort(process.env.ATLAS_PORT);
const database = openDatabase(atlasDatabasePath(process.env.ATLAS_DB_PATH));
try {
  const projection = refreshZoneProjection(database, Date.now());
  console.info(`[analysis] startup projection=${projection.status} bars=${projection.processedBars}`);
} catch (error) {
  console.error(`[analysis] startup refresh failed: ${String(error)}`);
}
let marketData: MarketDataCoordinator | null = null;
const http = createAtlasHttpServer(database, () => marketData?.preview ?? null);
marketData = isMarketDataEnabled(process.env.ATLAS_MARKET_DATA)
  ? new MarketDataCoordinator(database, {
    onPreview: (preview) => http.events.publishPreview(preview),
    onBackfill: () => {
      const projection = refreshZoneProjection(database, Date.now());
      console.info(`[analysis] projection=${projection.status} bars=${projection.processedBars}`);
    },
  }) : null;
http.server.listen(port, host, () => {
  const actualPort = (http.server.address() as AddressInfo).port;
  console.info(`Atlas service listening on http://${host}:${actualPort}`);
  if (marketData) marketData.start();
  else console.info("Atlas market data is disabled (ATLAS_MARKET_DATA=off)");
});

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  let stopError: unknown;
  try { await marketData?.stop(); }
  catch (error) { stopError = error; }
  try {
    http.events.closeAll();
    await new Promise<void>((resolve, reject) => http.server.close((error) => error ? reject(error) : resolve()));
  } finally {
    database.close();
  }
  if (stopError) throw stopError;
}

process.once("SIGINT", () => { void shutdown().catch((error) => { console.error(error); process.exitCode = 1; }); });
process.once("SIGTERM", () => { void shutdown().catch((error) => { console.error(error); process.exitCode = 1; }); });
