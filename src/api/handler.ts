import { downloadToStore, isFolderURL } from "../hls/download.js";
import { downloadBytes, resolveRedirects } from "../httpclient/client.js";
import { resolveURL } from "../pocketbase/resolver.js";
import { cleanKey, type Store } from "../store/store.js";
import { posixBase } from "../paths.js";
import { toArrayBuffer } from "../bytes.js";

const maxFileBytes = 256 << 20; // 256 MiB per single video

export interface Job {
  id: string;
  status: string; // pending | running | done | error
  url: string;
  files?: string[];
  urls?: string[];
  error?: string;
  updated_at: string;
}

// Background runs a job promise after the response is sent (waitUntil on Workers).
export type Background = (promise: Promise<void>) => void;

function newJobID(): string {
  const b = new Uint8Array(12);
  crypto.getRandomValues(b);
  let out = "";
  for (const x of b) {
    out += x.toString(16).padStart(2, "0");
  }
  return out;
}

function outputBase(mediaURL: string): string {
  let pathname: string;
  try {
    pathname = new URL(mediaURL).pathname;
  } catch {
    return "video.mp4";
  }
  const base = posixBase(pathname);
  if (base === "" || base === "/" || base === "." || base === "..") {
    return "video.mp4";
  }
  return base;
}

function writeJSON(status: number, v: unknown): Response {
  return new Response(JSON.stringify(v) + "\n", {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// ApiHandler is the runtime-neutral HTTP API. It works with Node and Workers.
export class ApiHandler {
  private readonly store: Store;
  private readonly publicURL: string;
  private readonly background: Background;

  constructor(store: Store, publicURL: string, background?: Background) {
    this.store = store;
    this.publicURL = publicURL;
    this.background = background ?? ((p) => void p);
  }

  private publicURLForKey(key: string): string {
    if (this.publicURL !== "") {
      return this.publicURL.replace(/\/+$/, "") + "/" + key;
    }
    return "/f/" + key;
  }

  private async saveStatus(job: Job): Promise<void> {
    const toSave: Job = {
      ...job,
      updated_at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    };
    const data = new TextEncoder().encode(
      JSON.stringify(toSave, null, 2) + "\n",
    );
    await this.store.put(`jobs/${job.id}/status.json`, data);
  }

  private persist(job: Job): Promise<void> {
    return this.saveStatus(job).catch(() => undefined);
  }

  async handle(req: Request): Promise<Response> {
    let pathname: string;
    try {
      pathname = decodeURIComponent(new URL(req.url).pathname);
    } catch {
      pathname = new URL(req.url).pathname;
    }

    try {
      if (pathname === "/health") {
        return writeJSON(200, { ok: true });
      }
      if (pathname === "/download") {
        return await this.handleDownload(req);
      }
      if (pathname.startsWith("/jobs/")) {
        return await this.handleJob(pathname);
      }
      if (pathname.startsWith("/f/")) {
        return await this.handleFile(pathname);
      }
      return writeJSON(200, {
        service: "vidodi",
        usage: 'POST /download {"url":"..."} -> GET /jobs/<id>',
      });
    } catch (err) {
      return writeJSON(500, { error: errorMessage(err) });
    }
  }

  private async handleDownload(req: Request): Promise<Response> {
    if (req.method !== "POST") {
      return writeJSON(405, { error: "method not allowed" });
    }
    let reqURL = "";
    try {
      const body = await req.text();
      const parsed: unknown = JSON.parse(body);
      if (parsed && typeof parsed === "object") {
        const u = (parsed as { url?: unknown }).url;
        if (typeof u === "string") {
          reqURL = u;
        } else if (u !== undefined) {
          throw new Error("bad url field");
        }
      } else {
        throw new Error("bad body");
      }
    } catch {
      return writeJSON(400, { error: "invalid JSON" });
    }
    let target = reqURL.trim();
    if (!target.includes("://")) {
      target = "https://cdn3.vidoyi.de/" + target;
    }
    let valid = false;
    try {
      const u = new URL(target);
      valid = u.protocol === "http:" || u.protocol === "https:";
    } catch {
      valid = false;
    }
    if (!valid) {
      return writeJSON(400, { error: "invalid url" });
    }

    const job: Job = {
      id: newJobID(),
      status: "pending",
      url: target,
      updated_at: "",
    };
    try {
      await this.saveStatus(job);
    } catch (err) {
      return writeJSON(500, { error: errorMessage(err) });
    }
    this.background(this.runJob(job));
    return writeJSON(202, job);
  }

  private async handleJob(pathname: string): Promise<Response> {
    let id: string;
    try {
      id = cleanKey(pathname.slice("/jobs/".length));
    } catch {
      return writeJSON(400, { error: "invalid job id" });
    }
    if (id.includes("/")) {
      return writeJSON(400, { error: "invalid job id" });
    }
    let data: Uint8Array;
    try {
      data = await this.store.get(`jobs/${id}/status.json`);
    } catch {
      return writeJSON(404, { error: "job not found" });
    }
    return new Response(toArrayBuffer(data), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  private async handleFile(pathname: string): Promise<Response> {
    let key: string;
    try {
      key = cleanKey(pathname.slice("/f/".length));
    } catch {
      return writeJSON(400, { error: "invalid key" });
    }
    if (this.publicURL !== "") {
      return new Response(null, {
        status: 302,
        headers: { Location: this.publicURLForKey(key) },
      });
    }
    let data: Uint8Array;
    try {
      data = await this.store.get(key);
    } catch {
      return writeJSON(404, { error: "file not found" });
    }
    return new Response(toArrayBuffer(data), {
      status: 200,
      headers: { "Content-Type": "application/octet-stream" },
    });
  }

  private async runJob(job: Job): Promise<void> {
    try {
      job.status = "running";
      await this.persist(job);

      console.log(`job ${job.id}: resolving ${job.url}`);
      let finalURL: string;
      try {
        finalURL = await resolveRedirects(job.url);
      } catch (err) {
        await this.failJob(job, err);
        return;
      }

      let keys: string[] = [];
      const prefix = `jobs/${job.id}/files`;
      console.log(`job ${job.id}: finalURL ${finalURL}`);
      if (isFolderURL(finalURL)) {
        try {
          keys = await downloadToStore(finalURL, this.store, prefix);
        } catch (err) {
          await this.failJob(job, err);
          return;
        }
      } else {
        let mediaURL = "";
        let err: unknown = null;
        try {
          mediaURL = await resolveURL(finalURL, new Set<string>());
        } catch (e) {
          err = e;
        }
        console.log(`job ${job.id}: mediaURL ${mediaURL} err=${String(err)}`);
        if (err === null) {
          try {
            const data = await downloadBytes(mediaURL, maxFileBytes);
            console.log(
              `job ${job.id}: downloaded ${data.length} bytes err=null`,
            );
            const key = prefix + "/" + outputBase(mediaURL);
            await this.store.put(key, data);
            keys = [key];
          } catch (e) {
            console.log(
              `job ${job.id}: downloaded 0 bytes err=${errorMessage(e)}`,
            );
            await this.failJob(job, e);
            return;
          }
        } else {
          await this.failJob(job, err);
          return;
        }
      }

      job.status = "done";
      job.files = keys;
      job.urls = keys.map((k) => this.publicURLForKey(k));
      await this.persist(job);
    } catch (err) {
      await this.failJob(job, err);
    }
  }

  private async failJob(job: Job, err: unknown): Promise<void> {
    job.status = "error";
    job.error = errorMessage(err);
    await this.persist(job);
  }
}
