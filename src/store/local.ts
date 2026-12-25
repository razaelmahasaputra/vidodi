import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { cleanKey, type Store } from "./store.js";

export class Local implements Store {
  constructor(public readonly dir: string) {}

  async put(key: string, data: Uint8Array): Promise<void> {
    const k = cleanKey(key);
    const p = join(this.dir, k);
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, data, { mode: 0o644 });
  }

  async get(key: string): Promise<Uint8Array> {
    const k = cleanKey(key);
    const data = await readFile(join(this.dir, k));
    return new Uint8Array(data);
  }
}

export function newLocal(dir: string): Local {
  return new Local(dir);
}
