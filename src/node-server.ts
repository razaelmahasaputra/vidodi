import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { ApiHandler } from "./api/handler.js";
import { toArrayBuffer } from "./bytes.js";

async function readBody(req: IncomingMessage): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === "string" ? new TextEncoder().encode(chunk) : new Uint8Array(chunk);
    chunks.push(buf);
    total += buf.length;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

// createNodeServer adapts the neutral ApiHandler to a Node http.Server.
export function createNodeServer(handler: ApiHandler): Server {
  return createServer((req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      try {
        const host = req.headers.host ?? "localhost";
        const url = `http://${host}${req.url ?? "/"}`;
        const method = req.method ?? "GET";
        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers)) {
          if (v === undefined) {
            continue;
          }
          headers.set(k, Array.isArray(v) ? v.join(", ") : v);
        }
        let body: Uint8Array | undefined;
        if (method !== "GET" && method !== "HEAD") {
          const raw = await readBody(req);
          if (raw.length > 0) {
            body = raw;
          }
        }
        const request = new Request(url, {
          method,
          headers,
          body: body !== undefined ? toArrayBuffer(body) : undefined,
        });
        const response = await handler.handle(request);
        res.statusCode = response.status;
        response.headers.forEach((value, key) => {
          res.setHeader(key, value);
        });
        const data = new Uint8Array(await response.arrayBuffer());
        res.end(data);
      } catch (err) {
        if (!res.headersSent) {
          res.statusCode = 500;
          res.setHeader("Content-Type", "application/json");
        }
        res.end(
          JSON.stringify({
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      }
    })();
  });
}
