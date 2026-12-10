import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { assertServiceStopped } from "../src/service/market-data/sync-once.ts";
import { atlasDatabasePath, atlasPort } from "../src/service/runtime-config.ts";

test("service port configuration preserves its default and accepts an ephemeral test port", () => {
  assert.equal(atlasPort(undefined), 4317);
  assert.equal(atlasPort("0"), 0);
  assert.equal(atlasPort("4318"), 4318);
  assert.equal(atlasPort("65535"), 65535);
  for (const value of ["", "-1", "01", "1.5", "65536", "abc", "9007199254740992"]) {
    assert.throws(() => atlasPort(value), /ATLAS_PORT/);
  }
});

test("service database path configuration resolves a file and rejects an empty override", () => {
  assert.equal(atlasDatabasePath(undefined), resolve("data/atlas.sqlite"));
  assert.equal(atlasDatabasePath("temp/atlas.sqlite"), resolve("temp/atlas.sqlite"));
  assert.throws(() => atlasDatabasePath("  "), /ATLAS_DB_PATH/);
});

test("manual sync checks the configured port and rejects an unknown ephemeral port", async () => {
  const previous = process.env.ATLAS_PORT;
  try {
    process.env.ATLAS_PORT = "4318";
    let probedUrl: string | undefined;
    await assertServiceStopped(async (input) => {
      probedUrl = String(input);
      throw new TypeError("Connection refused", { cause: { code: "ECONNREFUSED" } });
    });
    assert.equal(probedUrl, "http://127.0.0.1:4318/api/health");
    process.env.ATLAS_PORT = "0";
    await assert.rejects(assertServiceStopped(async () => new Response("unreachable")), /ATLAS_PORT=0/);
  } finally {
    if (previous === undefined) delete process.env.ATLAS_PORT;
    else process.env.ATLAS_PORT = previous;
  }
});
