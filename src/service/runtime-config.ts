import { resolve } from "node:path";

/** Port 0 asks the OS for a free loopback port; primarily useful for isolated tests. */
export function atlasPort(value: string | undefined): number {
  if (value === undefined) return 4317;
  if (!/^(0|[1-9]\d*)$/.test(value)) throw new RangeError("ATLAS_PORT must be an integer from 0 to 65535");
  const port = Number(value);
  if (!Number.isSafeInteger(port) || port > 65_535) {
    throw new RangeError("ATLAS_PORT must be an integer from 0 to 65535");
  }
  return port;
}

export function atlasDatabasePath(value: string | undefined): string {
  if (value !== undefined && value.trim() === "") {
    throw new TypeError("ATLAS_DB_PATH must be a nonempty file path");
  }
  return resolve(value ?? "data/atlas.sqlite");
}
