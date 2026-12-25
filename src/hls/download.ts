import { posixBase, posixDir } from "../paths.js";
import { downloadBytes, get } from "../httpclient/client.js";
import type { Store } from "../store/store.js";

const streamBase = "https://serverhoss.com/stream.php?bucket=vidoyhls&id=";
const maxSegmentBytes = 128 << 20; // 128 MiB per segment safeguard

const encoder = new TextEncoder();

const itemRe = /href="\/d\/([a-z0-9]+)"/g;
const paginationRe = /href="([^"]*\?p=[^"]*)"/g;
const masterRe = /(https:\/\/[^"'\s]+\.m3u8)/;

function parseURL(raw: string): URL | null {
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

// isFolderURL reports whether a URL looks like a serverhoss folder listing.
export function isFolderURL(rawURL: string): boolean {
  const u = parseURL(rawURL);
  if (!u) {
    return false;
  }
  return u.pathname.includes("/f/") || u.hostname === "serverhoss.com";
}

function uniqueMatches(html: string, re: RegExp): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of html.matchAll(re)) {
    if (!seen.has(m[1])) {
      seen.add(m[1]);
      out.push(m[1]);
    }
  }
  return out;
}

function extractIDs(html: string): string[] {
  return uniqueMatches(html, itemRe);
}

function extractPaginationURLs(html: string): string[] {
  return uniqueMatches(html, paginationRe);
}

async function getMasterM3U8(id: string): Promise<string | null> {
  let html: string;
  try {
    html = await get(streamBase + id);
  } catch {
    return null;
  }
  const m = masterRe.exec(html);
  return m ? m[1] : null;
}

function resolveRelative(baseURL: string, ref: string): string {
  if (ref.startsWith("http")) {
    return ref;
  }
  const base = parseURL(baseURL);
  if (!base) {
    return ref;
  }
  try {
    return new URL(ref, base).toString();
  } catch {
    return ref;
  }
}

function relativePath(baseURL: string, targetURL: string): string {
  const mu = parseURL(baseURL);
  const tu = parseURL(targetURL);
  if (!mu || !tu) {
    return posixBase(targetURL);
  }
  const mDir = posixDir(mu.pathname);
  const tPath = tu.pathname;
  if (tPath.startsWith(mDir)) {
    return tPath.slice(mDir.length).replace(/^\/+/, "");
  }
  return posixBase(tPath);
}

function stripLeadingSlash(s: string): string {
  return s.replace(/^\/+/, "");
}

async function downloadPlaylistToStore(
  u: string,
  baseURL: string,
  st: Store,
  keyPrefix: string,
  visited: Set<string>,
): Promise<string[]> {
  if (visited.has(u)) {
    return [];
  }
  visited.add(u);

  const content = await get(u);
  const keys: string[] = [];
  const key = stripLeadingSlash(
    keyPrefix + "/" + relativePath(baseURL, u),
  );
  await st.put(key, encoder.encode(content));
  keys.push(key);

  for (const rawLine of content.split("\n")) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) {
      continue;
    }
    const full = resolveRelative(u, line);
    if (line.endsWith(".m3u8")) {
      const more = await downloadPlaylistToStore(
        full,
        baseURL,
        st,
        keyPrefix,
        visited,
      );
      keys.push(...more);
    } else if (line.endsWith(".ts")) {
      const data = await downloadBytes(full, maxSegmentBytes);
      const segKey = stripLeadingSlash(
        keyPrefix + "/" + relativePath(baseURL, full),
      );
      await st.put(segKey, data);
      keys.push(segKey);
    }
  }
  return keys;
}

// downloadToStore scrapes a folder listing page (all pagination pages) and
// downloads every HLS video found into st under keyPrefix.
export async function downloadToStore(
  rawURL: string,
  st: Store,
  keyPrefix: string,
): Promise<string[]> {
  const html = await get(rawURL);
  const ids = extractIDs(html);
  for (const purl of extractPaginationURLs(html)) {
    let pu = parseURL(purl);
    if (!pu) {
      continue;
    }
    if (!purl.startsWith("http")) {
      const base = parseURL(rawURL);
      if (!base) {
        continue;
      }
      try {
        pu = new URL(purl, base);
      } catch {
        continue;
      }
    }
    let phtml: string;
    try {
      phtml = await get(pu.toString());
    } catch {
      continue;
    }
    ids.push(...extractIDs(phtml));
  }

  const seen = new Set<string>();
  const allKeys: string[] = [];
  for (const id of ids) {
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    const masterURL = await getMasterM3U8(id);
    if (!masterURL) {
      continue;
    }
    let keys: string[];
    try {
      keys = await downloadPlaylistToStore(
        masterURL,
        masterURL,
        st,
        keyPrefix + "/" + id,
        new Set<string>(),
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`id ${id}: ${msg}`);
    }
    console.log(`Downloaded ${masterURL} -> ${keyPrefix}/${id}`);
    allKeys.push(...keys);
  }
  return allKeys;
}
