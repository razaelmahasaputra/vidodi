import { toArrayBuffer } from "../bytes.js";
import { cleanKey, type Store } from "./store.js";

// R2 stores objects in a Cloudflare R2 bucket via its S3-compatible API,
// signed with AWS Signature Version 4 using Web Crypto (works in Workers and Node).

const encoder = new TextEncoder();

function toHex(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) {
    out += b.toString(16).padStart(2, "0");
  }
  return out;
}

async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === "string" ? encoder.encode(data) : data;
  const digest = await crypto.subtle.digest("SHA-256", toArrayBuffer(bytes));
  return toHex(new Uint8Array(digest));
}

async function hmacSHA256(key: Uint8Array, data: string): Promise<Uint8Array> {
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    toArrayBuffer(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", cryptoKey, encoder.encode(data));
  return new Uint8Array(sig);
}

function escapePath(p: string): string {
  return p
    .split("/")
    .map((part) =>
      encodeURIComponent(part).replace(
        /[!'()*]/g,
        (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase(),
      ),
    )
    .join("/");
}

export interface R2Options {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
}

export class R2 implements Store {
  readonly accountId: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly bucket: string;

  constructor(opts: R2Options) {
    this.accountId = opts.accountId;
    this.accessKeyId = opts.accessKeyId;
    this.secretAccessKey = opts.secretAccessKey;
    this.bucket = opts.bucket;
  }

  private host(): string {
    return `${this.accountId}.r2.cloudflarestorage.com`;
  }

  private async sign(
    method: string,
    canonicalURI: string,
    payload: Uint8Array,
  ): Promise<{ auth: string; amzDate: string; payloadHash: string }> {
    const now = new Date();
    const amzDate = now
      .toISOString()
      .replace(/[-:]/g, "")
      .replace(/\.\d{3}/, "");
    const dateStamp = amzDate.slice(0, 8);
    const payloadHash = await sha256Hex(payload);
    const host = this.host();

    const canonicalHeaders =
      "host:" + host + "\n" +
      "x-amz-content-sha256:" + payloadHash + "\n" +
      "x-amz-date:" + amzDate + "\n";
    const signedHeaders = "host;x-amz-content-sha256;x-amz-date";

    const canonicalRequest = [
      method,
      canonicalURI,
      "",
      canonicalHeaders,
      signedHeaders,
      payloadHash,
    ].join("\n");

    const scope = `${dateStamp}/auto/s3/aws4_request`;
    const stringToSign = [
      "AWS4-HMAC-SHA256",
      amzDate,
      scope,
      await sha256Hex(canonicalRequest),
    ].join("\n");

    const kDate = await hmacSHA256(
      encoder.encode("AWS4" + this.secretAccessKey),
      dateStamp,
    );
    const kRegion = await hmacSHA256(kDate, "auto");
    const kService = await hmacSHA256(kRegion, "s3");
    const kSigning = await hmacSHA256(kService, "aws4_request");
    const signature = toHex(await hmacSHA256(kSigning, stringToSign));

    const auth =
      `AWS4-HMAC-SHA256 Credential=${this.accessKeyId}/${scope}, ` +
      `SignedHeaders=${signedHeaders}, Signature=${signature}`;
    return { auth, amzDate, payloadHash };
  }

  private async do(
    method: string,
    rawKey: string,
    body: Uint8Array | null,
  ): Promise<Uint8Array> {
    const key = cleanKey(rawKey);
    const canonicalURI = "/" + escapePath(this.bucket + "/" + key);
    const endpoint = "https://" + this.host() + canonicalURI;
    const payload = body ?? new Uint8Array(0);
    const { auth, amzDate, payloadHash } = await this.sign(
      method,
      canonicalURI,
      payload,
    );

    const headers: Record<string, string> = {
      Authorization: auth,
      "x-amz-date": amzDate,
      "x-amz-content-sha256": payloadHash,
    };
    if (body !== null) {
      headers["Content-Type"] = "application/octet-stream";
    }

    const res = await fetch(endpoint, {
      method,
      headers,
      body: body !== null ? toArrayBuffer(body) : undefined,
      signal: AbortSignal.timeout(120_000),
    });
    const data = new Uint8Array(await res.arrayBuffer());
    if (res.status < 200 || res.status >= 300) {
      throw new Error(
        `R2 ${method} ${key}: status ${res.status}: ${new TextDecoder().decode(data)}`,
      );
    }
    return data;
  }

  async put(key: string, data: Uint8Array): Promise<void> {
    await this.do("PUT", key, data);
  }

  async get(key: string): Promise<Uint8Array> {
    return this.do("GET", key, null);
  }
}

export function newR2(
  accountId: string,
  accessKey: string,
  secretKey: string,
  bucket: string,
): R2 {
  return new R2({
    accountId,
    accessKeyId: accessKey,
    secretAccessKey: secretKey,
    bucket,
  });
}
