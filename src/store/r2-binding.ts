import { cleanKey, type Store } from "./store.js";

// Minimal types for the Cloudflare R2 bucket binding (env.BUCKET).

export interface R2ObjectLike {
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface R2BucketLike {
  get(key: string): Promise<R2ObjectLike | null>;
  put(key: string, value: Uint8Array): Promise<unknown>;
}

// R2Binding stores objects in an R2 bucket through the Workers binding.
export class R2Binding implements Store {
  constructor(private readonly bucket: R2BucketLike) {}

  async put(key: string, data: Uint8Array): Promise<void> {
    const k = cleanKey(key);
    await this.bucket.put(k, data);
  }

  async get(key: string): Promise<Uint8Array> {
    const k = cleanKey(key);
    const obj = await this.bucket.get(k);
    if (obj === null) {
      throw new Error(`key ${k} not found`);
    }
    return new Uint8Array(await obj.arrayBuffer());
  }
}
