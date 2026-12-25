import { normalizePosix } from "../paths.js";

// Store is a simple key/value byte store used by the CLI, the HTTP API and the Worker.
export interface Store {
  put(key: string, data: Uint8Array): Promise<void>;
  get(key: string): Promise<Uint8Array>;
}

// cleanKey normalizes a key to prevent path traversal.
export function cleanKey(key: string): string {
  let k = key.replaceAll("\\", "/");
  k = normalizePosix("/" + k);
  k = k.replace(/^\/+/, "");
  if (k === "" || k === ".") {
    throw new Error(`invalid key ${JSON.stringify(k)}`);
  }
  return k;
}
