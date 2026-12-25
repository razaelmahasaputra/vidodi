export const UserAgent =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36";

const metaRefreshRe = /<meta http-equiv="refresh" content="[^"]*url=([^">]+)"/;
const jsReplaceRe = /location\.replace\(\s*["']([^"']+)["']\s*\)/;
const jsLocationRe =
  /(?:location\.href|window\.location)\s*=\s*["']([^"']+)["']/;

function getWithTimeout(rawURL: string, timeoutMs: number): Promise<Response> {
  return fetch(rawURL, {
    headers: { "User-Agent": UserAgent },
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs),
  });
}

// get fetches a URL and returns its body as a string.
export async function get(rawURL: string): Promise<string> {
  const resp = await getWithTimeout(rawURL, 30_000);
  if (resp.status !== 200) {
    await resp.body?.cancel();
    throw new Error(`GET ${rawURL}: status ${resp.status}`);
  }
  return resp.text();
}

// getJSON fetches a URL and decodes the JSON response.
export async function getJSON<T>(rawURL: string): Promise<T> {
  const resp = await getWithTimeout(rawURL, 30_000);
  if (resp.status !== 200) {
    await resp.body?.cancel();
    throw new Error(`GET ${rawURL}: status ${resp.status}`);
  }
  return (await resp.json()) as T;
}

function isHTML(resp: Response): boolean {
  return (resp.headers.get("content-type") ?? "").includes("text/html");
}

// resolveRedirects follows HTTP redirects plus HTML meta-refresh and JS
// location redirects used by proxy domains.
export async function resolveRedirects(rawURL: string): Promise<string> {
  let current = rawURL;
  for (let i = 0; i < 5; i++) {
    const html = await get(current);
    const m =
      metaRefreshRe.exec(html) ?? jsReplaceRe.exec(html) ?? jsLocationRe.exec(html);
    if (m) {
      current = m[1];
      continue;
    }
    return current;
  }
  throw new Error("too many redirects");
}

function concatChunks(chunks: Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

// downloadBytes fetches a media URL into memory, refusing HTML responses.
// maxBytes <= 0 means no explicit limit (caller should still be mindful of memory).
export async function downloadBytes(
  rawURL: string,
  maxBytes: number,
): Promise<Uint8Array> {
  const resp = await getWithTimeout(rawURL, 10 * 60_000);
  if (resp.status !== 200) {
    await resp.body?.cancel();
    throw new Error(`GET ${rawURL}: status ${resp.status}`);
  }
  if (isHTML(resp)) {
    await resp.body?.cancel();
    throw new Error(`URL ${rawURL} returned HTML, not a media file`);
  }
  if (!resp.body) {
    return new Uint8Array(0);
  }
  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (maxBytes > 0 && total > maxBytes) {
      await reader.cancel();
      throw new Error(`URL ${rawURL} exceeds max size ${maxBytes} bytes`);
    }
    chunks.push(value);
  }
  return concatChunks(chunks, total);
}
