# vidodi

Satu project TypeScript (Node.js) yang bisa dipakai sebagai **CLI** atau **HTTP API**
untuk mengunduh video dari dua pola link:

1. **Shortlink / video tunggal** (vidoyi.de, buaya.me, dll.) → file MP4/WebM.
2. **Folder listing HLS** (vidx4.de → serverhoss.com) → semua video HLS lengkap
   (`master.m3u8`, variant playlist, dan segmen `.ts`).

## Struktur

```
.
├── package.json                  # script build/start
├── tsconfig.json
├── wrangler.toml                 # konfigurasi Cloudflare Workers
├── render.yaml                   # Blueprint Render (free Node web service)
├── Dockerfile                    # opsional, untuk deploy berbasis image
├── src/
│   ├── main.ts                   # entrypoint Node: mode CLI atau -api
│   ├── worker.ts                 # entrypoint Cloudflare Workers
│   ├── node-server.ts            # adapter http.Server Node → ApiHandler
│   ├── node-download.ts          # download file ke disk (khusus Node)
│   ├── paths.ts                  # helper path POSIX (tanpa node:path)
│   ├── bytes.ts                  # helper ArrayBuffer
│   ├── api/handler.ts            # HTTP API netral runtime: POST /download, GET /jobs/:id, /health
│   ├── httpclient/client.ts      # fetch/JSON, redirect, download (Web Fetch)
│   ├── pocketbase/resolver.ts    # shortlink → video record → file URL
│   ├── hls/download.ts           # folder scraping + HLS recursive download
│   └── store/
│       ├── store.ts              # interface Store + cleanKey
│       ├── index.ts              # barrel export
│       ├── local.ts              # implementasi lokal (khusus Node)
│       ├── r2.ts                 # Cloudflare R2 via S3 API (SigV4, Web Crypto)
│       └── r2-binding.ts         # Cloudflare R2 via binding (Workers)
└── README.md
```

## Build

```
npm install
npm run build
```

## Mode CLI

```
node dist/main.js [-o dir] <link> [<link> ...]
```

Contoh:
```
node dist/main.js "https://cdn3.vidoyi.de/242gqyb.mp4"
node dist/main.js akbqqie.mp4
node dist/main.js "https://vidx4.de/f/kccfrum0ydz"
```

## Mode API

```
PORT=10000 node dist/main.js -api
```

Tanpa env R2, hasil disimpan ke folder lokal (`-o`, default `videos/`).
Dengan env R2 di bawah, hasil + status job disimpan ke bucket R2.

### Env vars

| Variable | Wajib untuk R2 | Keterangan |
|---|---|---|
| `PORT` | tidak | default `10000` |
| `R2_ACCOUNT_ID` | ya | Cloudflare account ID |
| `R2_ACCESS_KEY_ID` | ya | R2 API token access key |
| `R2_SECRET_ACCESS_KEY` | ya | R2 API token secret |
| `R2_BUCKET` | ya | nama bucket R2 |
| `R2_PUBLIC_URL` | disarankan | base URL publik bucket (mis. `https://pub-xxx.r2.dev`), supaya file di-redirect langsung dari R2 |

### Endpoints

- `GET /health` → `{"ok":true}`
- `POST /download` body `{"url":"<link>"}` → `202 Accepted` + `{"id":"...","status":"pending"}`
- `GET /jobs/<id>` → status job, daftar `files` dan `urls`
- `GET /f/<key>` → redirect ke R2 publik (atau stream dari storage lokal)

Contoh:

```bash
curl -X POST https://<service>.onrender.com/download \
  -H 'Content-Type: application/json' \
  -d '{"url":"https://vidx4.de/f/kccfrum0ydz"}'

curl https://<service>.onrender.com/jobs/<id>
```

## Deploy ke Cloudflare Workers

### Lewat GitHub Actions (tanpa wrangler lokal, cocok untuk Termux)

1. Buat bucket R2 bernama `vidodi` di dashboard Cloudflare (menu R2).
2. Buat API token di dashboard Cloudflare (My Profile → API Tokens → Edit
   Cloudflare Workers template).
3. Salin Account ID dari dashboard Cloudflare.
4. Di repo GitHub: Settings → Secrets and variables → Actions. Tambah secret
   `CLOUDFLARE_API_TOKEN` dan `CLOUDFLARE_ACCOUNT_ID`.
5. Push ke branch `main` (atau jalankan workflow "Deploy Worker" manual dari tab
   Actions).

Workflow ada di `.github/workflows/deploy-worker.yml`. Jika nama bucket beda,
ubah `bucket_name` di `wrangler.toml`.

### Lewat wrangler lokal (butuh Linux/macOS/Windows, bukan Termux)

```
npm run build
npx wrangler r2 bucket create vidodi
npx wrangler deploy
```

`wrangler.toml` memakai binding R2 bernama `BUCKET`. Worker memakai binding itu
jika ada. Jika tidak ada, Worker memakai S3 API dengan variabel `R2_ACCOUNT_ID`,
`R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, dan `R2_BUCKET` (set sebagai secret
lewat `npx wrangler secret put <NAMA>`).

Hasil job berjalan di latar belakang lewat `ctx.waitUntil`. Karena Workers punya
batas waktu CPU, job yang lama atau besar bisa terhenti. Folder HLS berukuran
besar lebih aman dijalankan di Render/Docker.

## Deploy ke Render

Blueprint `render.yaml` membuat satu **Free Node Web Service** (`plan: free`,
`healthCheckPath: /health`). Isi 5 env var `R2_*` lewat Dashboard Render
(atau MCP) setelah deploy, lalu restart service agar env terbaca.
