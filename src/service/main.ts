import { createServer } from "node:http";
import { resolve } from "node:path";
import { openDatabase } from "./storage/sqlite.ts";
import { MarketDataCoordinator } from "./market-data/coordinator.ts";
import { isMarketDataEnabled } from "./market-data/mode.ts";
import { refreshZoneProjection } from "./projection/zone-projection.ts";

const host = "127.0.0.1";
const port = 4317;
const database = openDatabase(resolve("data/atlas.sqlite"));
try {
  const projection = refreshZoneProjection(database, Date.now());
  console.info(`[analysis] startup projection=${projection.status} bars=${projection.processedBars}`);
} catch (error) {
  console.error(`[analysis] startup refresh failed: ${String(error)}`);
}
const marketData = isMarketDataEnabled(process.env.ATLAS_MARKET_DATA)
  ? new MarketDataCoordinator(database, {
    onBackfill: () => {
      const projection = refreshZoneProjection(database, Date.now());
      console.info(`[analysis] projection=${projection.status} bars=${projection.processedBars}`);
    },
  }) : null;

const server = createServer((request, response) => {
  if (request.method !== "GET" || request.url !== "/api/health") {
    response.writeHead(404, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: "not_found" }));
    return;
  }

  database.prepare("SELECT 1").get();
  response.writeHead(200, { "content-type": "application/json" });
  response.end(JSON.stringify({ service: "atlas-terminal", sqlite: "ready" }));
});

server.listen(port, host, () => {
  console.info(`Atlas service listening on http://${host}:${port}`);
  if (marketData) marketData.start();
  else console.info("Atlas market data is disabled (ATLAS_MARKET_DATA=off)");
});

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  try {
    await marketData?.stop();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  } finally {
    database.close();
  }
}

process.once("SIGINT", () => { void shutdown(); });
process.once("SIGTERM", () => { void shutdown(); });
