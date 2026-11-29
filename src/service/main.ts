import { createServer } from "node:http";
import { resolve } from "node:path";
import { openDatabase } from "./storage/sqlite.ts";

const host = "127.0.0.1";
const port = 4317;
const database = openDatabase(resolve("data/atlas.sqlite"));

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
});

function shutdown() {
  server.close(() => database.close());
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
