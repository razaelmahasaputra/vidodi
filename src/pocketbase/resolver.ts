import { posixBase } from "../paths.js";
import { getJSON } from "../httpclient/client.js";

export const PlatformBase = "https://buaya.me/hcgi/platform";
export const AVBase = "https://buaya.me/hcgi/api/av";

// ShortlinkHosts are the domains that serve shortlink slugs via the SPA.
export const ShortlinkHosts = new Set<string>([
  "cdn3.vidoyi.de",
  "cdn2.vidoyi.de",
  "cdn3.videyll.de",
  "cdn2.videyll.de",
  "cdn4.videyll.de",
  "cdn5.videyll.de",
]);

export interface Shortlink {
  id: string;
  slug: string;
  link_type: string;
  original_url: string;
  video: string;
}

export interface VideoRecord {
  id: string;
  collectionId: string;
  file: string;
  source_url: string;
  filename: string;
}

export interface AVItem {
  id: string;
}

export interface AVList {
  items: AVItem[];
}

export async function getShortlink(
  host: string,
  slug: string,
): Promise<Shortlink> {
  const params = new URLSearchParams();
  params.set("filter", `slug="${slug}"`);
  params.set("skipTotal", "1");
  params.set("perPage", "1");
  const u = `https://${host}/hcgi/platform/api/collections/shortlinks/records?${params.toString()}`;
  const res = await getJSON<{ items?: Shortlink[] }>(u);
  const items = res.items ?? [];
  if (items.length === 0) {
    throw new Error(`shortlink ${slug} not found`);
  }
  return items[0];
}

export async function getVideoRecord(id: string): Promise<VideoRecord> {
  const u = `${PlatformBase}/api/collections/videos/records/${id}`;
  return getJSON<VideoRecord>(u);
}

export function videoFileURL(v: VideoRecord): string {
  if (v.source_url) {
    return v.source_url;
  }
  if (!v.file || !v.id || !v.collectionId) {
    throw new Error("video record has no source_url or file");
  }
  return `${PlatformBase}/api/files/${v.collectionId}/${v.id}/${v.file}`;
}

function parseURL(raw: string): URL | null {
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

export function extractVideoID(rawURL: string): string {
  const u = parseURL(rawURL);
  if (!u) {
    return "";
  }
  const parts = u.pathname.replace(/^\/+|\/+$/g, "").split("/");
  if (parts.length >= 2 && parts[0] === "video" && parts[1] !== "") {
    return parts[1];
  }
  return "";
}

// resolveListing returns the first video from an /av/<handle> listing.
export async function resolveListing(handle: string): Promise<string> {
  const u = `${AVBase}/${handle}?page=1&perPage=1&sort=latest`;
  const list = await getJSON<AVList>(u);
  const items = list.items ?? [];
  if (items.length === 0) {
    throw new Error(`no videos found for handle ${handle}`);
  }
  const v = await getVideoRecord(items[0].id);
  return videoFileURL(v);
}

// resolveURL resolves a shortlink, video page, listing, or direct media URL
// down to the final media URL.
export async function resolveURL(
  raw: string,
  visited: Set<string>,
): Promise<string> {
  if (visited.has(raw)) {
    throw new Error(`cycle detected at ${raw}`);
  }
  visited.add(raw);

  const u = parseURL(raw);
  if (!u) {
    throw new Error(`invalid URL ${raw}`);
  }
  const host = u.hostname;
  if (ShortlinkHosts.has(host)) {
    const slug = posixBase(u.pathname);
    if (slug === "" || slug === "/" || slug === "." || slug === "..") {
      throw new Error(`cannot extract slug from ${raw}`);
    }
    let sl: Shortlink | null = null;
    try {
      sl = await getShortlink(host, slug);
    } catch {
      sl = null;
    }
    if (sl) {
      if (sl.link_type === "video") {
        let vid = sl.video;
        if (!vid) {
          vid = extractVideoID(sl.original_url);
        }
        if (vid) {
          const v = await getVideoRecord(vid);
          return videoFileURL(v);
        }
      }
      if (sl.original_url) {
        return resolveURL(sl.original_url, visited);
      }
    }
  }
  const vid = extractVideoID(u.toString());
  if (vid) {
    const v = await getVideoRecord(vid);
    return videoFileURL(v);
  }
  if (u.pathname.includes("/av/")) {
    const parts = u.pathname.replace(/^\/+|\/+$/g, "").split("/");
    for (let i = 0; i < parts.length; i++) {
      if (parts[i] === "av" && i + 1 < parts.length) {
        return resolveListing(parts[i + 1]);
      }
    }
  }
  return raw;
}
