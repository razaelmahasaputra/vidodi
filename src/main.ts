import { ApiHandler } from "./api/handler.js";
import { createNodeServer } from "./node-server.js";
import { downloadToStore, isFolderURL } from "./hls/download.js";
import { resolveRedirects } from "./httpclient/client.js";
import { downloadFile } from "./node-download.js";
import { posixBase } from "./paths.js";
import { resolveURL } from "./pocketbase/resolver.js";
import { newLocal, newR2, type Store } from "./store/index.js";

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

function runAPI(outDir: string): void {
  let st: Store;
  const account = process.env.R2_ACCOUNT_ID ?? "";
  const access = process.env.R2_ACCESS_KEY_ID ?? "";
  const secret = process.env.R2_SECRET_ACCESS_KEY ?? "";
  const bucket = process.env.R2_BUCKET ?? "";
  if (account !== "" && access !== "" && secret !== "" && bucket !== "") {
    st = newR2(account, access, secret, bucket);
    console.log("storage: R2 bucket", bucket);
  } else {
    st = newLocal(outDir);
    console.log("storage: local", outDir);
  }
  const handler = new ApiHandler(st, process.env.R2_PUBLIC_URL ?? "");
  const port = process.env.PORT || "10000";
  const server = createNodeServer(handler);
  server.on("error", (err) => {
    console.error(err);
    process.exit(1);
  });
  server.listen(Number(port), "0.0.0.0", () => {
    console.log(`vidodi API listening on :${port}`);
  });
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function main(): Promise<void> {
  let apiMode = false;
  let outDir = "videos";
  const links: string[] = [];

  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "-api" || arg === "--api") {
      apiMode = true;
    } else if (arg === "-o" || arg === "--o") {
      if (i + 1 < args.length) {
        outDir = args[++i];
      }
    } else if (arg.startsWith("-o=")) {
      outDir = arg.slice("-o=".length);
    } else if (arg.startsWith("--o=")) {
      outDir = arg.slice("--o=".length);
    } else {
      links.push(arg);
    }
  }

  if (apiMode) {
    runAPI(outDir);
    return;
  }

  if (links.length === 0) {
    process.stderr.write("usage: vidodi [-api] [-o dir] <link> [<link> ...]\n");
    process.exit(1);
  }

  for (const link of links) {
    let raw = link.trim();
    if (!raw.includes("://")) {
      raw = "https://cdn3.vidoyi.de/" + raw;
    }

    let finalURL: string;
    try {
      finalURL = await resolveRedirects(raw);
    } catch (err) {
      process.stderr.write(`error resolving ${raw}: ${errText(err)}\n`);
      process.exit(1);
    }

    if (isFolderURL(finalURL)) {
      try {
        await downloadToStore(finalURL, newLocal(outDir), "");
      } catch (err) {
        process.stderr.write(
          `error downloading folder ${finalURL}: ${errText(err)}\n`,
        );
        process.exit(1);
      }
      console.log(`Folder ${finalURL} -> ${outDir}`);
      continue;
    }

    let mediaURL: string;
    try {
      mediaURL = await resolveURL(finalURL, new Set<string>());
    } catch (err) {
      process.stderr.write(`error resolving ${finalURL}: ${errText(err)}\n`);
      process.exit(1);
    }

    const out = outputBase(mediaURL);
    try {
      await downloadFile(mediaURL, out);
    } catch (err) {
      process.stderr.write(`error downloading ${mediaURL}: ${errText(err)}\n`);
      process.exit(1);
    }
    console.log(`Downloaded ${mediaURL} -> ${out}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
