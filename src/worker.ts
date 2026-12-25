import { ApiHandler } from "./api/handler.js";
import { newR2 } from "./store/r2.js";
import { R2Binding, type R2BucketLike } from "./store/r2-binding.js";
import type { Store } from "./store/store.js";

// Minimal Cloudflare Workers types, so no extra type package is needed.

export interface ExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void;
}

export interface Env {
  // R2 binding from wrangler.toml. Preferred on Workers.
  BUCKET?: R2BucketLike;
  // Fallback: R2 S3 API credentials as environment variables / secrets.
  R2_ACCOUNT_ID?: string;
  R2_ACCESS_KEY_ID?: string;
  R2_SECRET_ACCESS_KEY?: string;
  R2_BUCKET?: string;
  R2_PUBLIC_URL?: string;
}

function makeStore(env: Env): Store {
  if (env.BUCKET) {
    return new R2Binding(env.BUCKET);
  }
  const account = env.R2_ACCOUNT_ID ?? "";
  const access = env.R2_ACCESS_KEY_ID ?? "";
  const secret = env.R2_SECRET_ACCESS_KEY ?? "";
  const bucket = env.R2_BUCKET ?? "";
  if (account !== "" && access !== "" && secret !== "" && bucket !== "") {
    return newR2(account, access, secret, bucket);
  }
  throw new Error(
    "no storage configured: bind an R2 bucket as BUCKET or set the R2_* variables",
  );
}

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContextLike,
  ): Promise<Response> {
    let store: Store;
    try {
      store = makeStore(env);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return new Response(JSON.stringify({ error: message }) + "\n", {
        status: 500,
        headers: { "Content-Type": "application/json" },
      });
    }
    const handler = new ApiHandler(store, env.R2_PUBLIC_URL ?? "", (p) =>
      ctx.waitUntil(p),
    );
    return handler.handle(request);
  },
};
