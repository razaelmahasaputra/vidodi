import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { UserAgent } from "./httpclient/client.js";

function isHTML(resp: Response): boolean {
  return (resp.headers.get("content-type") ?? "").includes("text/html");
}

// downloadFile downloads a media URL to outPath (Node only). It refuses HTML responses.
export async function downloadFile(
  rawURL: string,
  outPath: string,
): Promise<void> {
  const resp = await fetch(rawURL, {
    headers: { "User-Agent": UserAgent },
    redirect: "follow",
    signal: AbortSignal.timeout(10 * 60_000),
  });
  if (resp.status !== 200) {
    await resp.body?.cancel();
    throw new Error(`GET ${rawURL}: status ${resp.status}`);
  }
  if (isHTML(resp)) {
    await resp.body?.cancel();
    throw new Error(`URL ${rawURL} returned HTML, not a media file`);
  }
  if (!resp.body) {
    throw new Error(`GET ${rawURL}: empty body`);
  }
  const source = Readable.fromWeb(resp.body as WebReadableStream<Uint8Array>);
  await pipeline(source, createWriteStream(outPath));
}
