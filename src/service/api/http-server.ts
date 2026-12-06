import { createServer, type Server } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { EventStream } from "./events.ts";
import { ApiInputError, candleSnapshot, zoneSnapshot, type Preview } from "./snapshots.ts";

export interface AtlasHttpServer {
  server: Server;
  events: EventStream;
}

function json(response: import("node:http").ServerResponse, status: number, body: object): void {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

export function createAtlasHttpServer(database: DatabaseSync, getPreview: () => Preview | null = () => null): AtlasHttpServer {
  const events = new EventStream(database);
  const server = createServer((request, response) => {
    let url: URL;
    try {
      url = new URL(request.url ?? "/", "http://127.0.0.1");
    } catch {
      json(response, 400, { error: "invalid_url" });
      return;
    }
    const known = ["/api/health", "/api/candles", "/api/zones", "/api/events"];
    if (!known.includes(url.pathname)) {
      json(response, 404, { error: "not_found" });
      return;
    }
    if (request.method !== "GET") {
      response.setHeader("allow", "GET");
      json(response, 405, { error: "method_not_allowed" });
      return;
    }
    try {
      switch (url.pathname) {
        case "/api/health":
          if (url.search) throw new ApiInputError("Health endpoint does not accept query parameters");
          database.prepare("SELECT 1").get();
          json(response, 200, { service: "atlas-terminal", sqlite: "ready" });
          return;
        case "/api/candles":
          json(response, 200, candleSnapshot(database, url.searchParams, getPreview()));
          return;
        case "/api/zones":
          json(response, 200, zoneSnapshot(database, url.searchParams));
          return;
        case "/api/events":
          events.accept(request, response, url.searchParams);
          return;
      }
    } catch (error) {
      if (error instanceof ApiInputError) json(response, 400, { error: "invalid_request", message: error.message });
      else {
        console.error(`[api] request failed: ${String(error)}`);
        if (!response.headersSent) json(response, 500, { error: "internal_error" });
        else response.destroy();
      }
    }
  });
  return { server, events };
}
