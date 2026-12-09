# Backant Built-in Storage (Cloudflare R2)

Backant includes **zero-config built-in object storage** backed by Cloudflare R2.

## Critical Rules for AI Coding Agents
- **NEVER** ask the user to create a Cloudflare account, R2 bucket, or R2/S3 credentials for normal Backant projects. Built-in storage works automatically out of the box.
- **NEVER** install `@aws-sdk/client-s3` or embed storage keys in a customer frontend.
- **NEVER** proxy large file binaries through custom JSON endpoints when direct presigned uploads are available.
- **Auth vs No-Auth Upload Rule (CRITICAL):**
  - `auth.storage.*` (`/:serverId/:env/storage/*`) **requires an active Application Auth user session (`auth.login()`)** or Platform Owner JWT — unauthenticated browser calls fail with **`401 Authentication required for storage operation`**.
  - If the app **uses Application Auth** (users log in): use `auth.storage.upload(file)` from `@backant-app/auth-sdk` (`>= 0.2.0`) on the frontend (supports up to 1 GB multipart).
  - If the app has **NO login / Application Auth is disabled** (single-user or public tool): **DO NOT** call `auth.storage.*` directly from the browser. Instead, create a backend Action that calls `ctx.assets.getUploadUrl(...)`, have the browser `PUT` the file directly to `ticket.uploadUrl` (up to 100 MB, no Backant token needed), and then call another Action (or `ctx.assets.completeUpload(ticket.uploadId)`) to finalize the asset.
- Always use `@backant-app/auth-sdk` (`>= 0.2.0`) on the frontend (`auth.storage.*`) for authenticated apps, `ctx.assets.*` in Backant actions/flows/jobs, or `backant storage` in the CLI.

## How Direct Frontend-to-R2 Uploads Work (3 Steps)
1. **Presign (Backant BE)**: Frontend sends metadata only (`filename`, `mimeType`, `size`, `visibility`) with the user's `Authorization: Bearer <token>` to Backant BE. Backant verifies auth, MIME safety, and project quota, then returns a short-lived signed `PUT` URL scoped strictly to `tenants/{tenantId}/projects/{serverId}/envs/{env}/assets/{assetId}`.
2. **Direct PUT (Cloudflare R2)**: Browser uploads the binary directly to Cloudflare R2 (automatically split into multipart chunks when `> 10 MB`). File bytes do not pass through the Backant Node.js server.
3. **Complete (Backant BE)**: Frontend calls `/complete`; Backant runs `HEAD` on R2 to verify actual uploaded bytes against quota and registers the `AssetRecord`.

## 1. Frontend Integration (`@backant-app/auth-sdk`)

Install in any frontend project (React, Next.js, Vite, Vue, etc.):

```bash
npm install @backant-app/auth-sdk@latest
```

Usage:

```ts
import { createAuthSDK } from "@backant-app/auth-sdk";

const auth = createAuthSDK({
  baseUrl: "https://api.backant.app",
  serverId: "<serverId>",
  env: "prod", // "dev" | "staging" | "prod"
});

// Ensure user is authenticated (via auth.login / OAuth / magic link)
// Upload a File or Blob (single PUT <= 10 MB, automatic multipart > 10 MB)
const { success, data: asset, error } = await auth.storage.upload(file, {
  visibility: "private", // "private" | "public" | "restricted"
  onProgress: (percent) => console.log(`Upload ${percent}%`),
});

// Get a short-lived signed download URL (direct R2 GET)
const { data: signed } = await auth.storage.getSignedUrl(asset.id, {
  download: true, // true => Content-Disposition: attachment
  expiresInSeconds: 300,
});

// Public assets can also use the stable serve URL (supports HTTP 206 Range streaming for audio/video)
const publicUrl = auth.storage.getAssetServeUrl(asset.id);

// List or delete assets scoped to the signed-in app user / organization
const { data: list } = await auth.storage.list({ type: "image", limit: 50 });
await auth.storage.delete(asset.id);
```

### Runtime HTTP Endpoints (`/:serverId/:env/storage`)
Accepts Application Auth session Bearer tokens (plus optional `x-organization-id`) or Platform Owner JWTs:
- `POST /uploads/presign`, `POST /uploads/:uploadId/complete`
- `POST /uploads/multipart/init`, `POST /uploads/multipart/:uploadId/parts`, `POST /uploads/multipart/:uploadId/complete`, `POST /uploads/multipart/:uploadId/abort`
- `GET /assets`, `GET /assets/:assetId`, `POST /assets/:assetId/signed-url`, `DELETE /assets/:assetId`
- Serve / Range streaming: `GET /api/assets/:assetId` (optional `?download=1` or `?redirect=1`)

## 2. Backend Actions, Flows & Jobs (`ctx.assets`)

Built-in storage is enabled by default — no `assets/storage.json` is needed unless customizing providers:

```ts
const saved = await ctx.assets.create(
  { buffer, mimeType: "image/png" }, // buffer accepts Buffer, Uint8Array, ArrayBuffer, or { buffer: base64Str, encoding: "base64" }
  { visibility: "private", metadata: { filename: "avatar.png" } }
);

const signed = await ctx.assets.getSignedUrl(saved.id, { expiresInSeconds: 300 });
const fileData = await ctx.assets.getBuffer(saved.id); // { buffer, mimeType, size, filename, toBlob(), toFile() }
const ticket = await ctx.assets.getUploadUrl({
  filename: "recording.mp4",
  mimeType: "video/mp4",
  size: 20 * 1024 * 1024,
  visibility: "private",
});
// After client PUT to ticket.uploadUrl:
const completed = await ctx.assets.completeUpload(ticket.uploadId);
const files = await ctx.assets.list({ type: "image", limit: 20 });
await ctx.assets.delete(saved.id);
```

> **Binary Upload Rule:** Never send PDF, audio, video, or image files as base64 inside `application/json` (capped at `5 MB` → `413 PAYLOAD_TOO_LARGE`). Always use `multipart/form-data` (up to `25 MB`/file) or direct R2 presigned/multipart uploads (`100 MB` single PUT / `1 GB` multipart).

Custom HTTP routes also support `multipart/form-data` uploads up to 25 MB per file (50 MB total, 5 files max by default):

```ts
export default async function (ctx) {
  const file = ctx.req.files?.[0]; // { fieldname, originalname, mimetype, size, buffer, toBlob(), toFile() }
  if (!file) return ctx.json({ error: "No file uploaded" }, 400);

  // Use file.toBlob() or file.toFile() when forwarding via FormData + fetch
  const form = new FormData();
  form.append("file", file.toFile());
  return { filename: file.originalname, size: file.size };
}
```

For Speech-to-Text (Groq / OpenAI Whisper with automatic 429 retry), use `ctx.services.stt.transcribe`:

```ts
const transcript = await ctx.services.stt.transcribe({
  assetId: saved.id, // or buffer: file.buffer
  provider: "groq", // "groq" | "openai"
  language: "tr",
  prompt: "Previous sentence context for terminology consistency.",
});
// transcript => { text, segments, words, duration, provider, model }
```

For server-side HTML → PDF (invoices, receipts, contracts, reports, tickets), use the built-in `ctx.services.pdf.render` (isolated headless-Chromium sidecar; no npm import, no external PDF SaaS needed). Works in Actions, Flow actions, and Jobs:

```ts
export default async function (ctx) {
  const order = await ctx.models.Order.findOneById(ctx.req.params.id);
  const pdf = await ctx.services.pdf.render({
    html: `<!doctype html><html><head><meta charset="utf-8"><style>
      body { font-family: sans-serif; } h1 { color: #111; }
    </style></head><body><h1>Invoice #${order.number}</h1></body></html>`,
    format: "A4",            // "A3" | "A4" | "A5" | "Letter" | "Legal" | "Tabloid"
    landscape: false,
    margin: { top: "15mm", bottom: "15mm", left: 12, right: 12 }, // number = mm
    footerHtml: `<html><body style="font-size:8px;width:100%;text-align:center">
      <span class="pageNumber"></span> / <span class="totalPages"></span></body></html>`,
  });
  // pdf => { buffer, mimeType: "application/pdf", size, durationMs }
  const saved = await ctx.assets.create(
    { buffer: pdf.buffer, mimeType: pdf.mimeType },
    { visibility: "private", metadata: { filename: `invoice-${order.number}.pdf` } }
  );
  const signed = await ctx.assets.getSignedUrl(saved.id, { expiresInSeconds: 300 });
  return { assetId: saved.id, url: signed?.url };
}
```

PDF rules:
- **JavaScript is disabled** in the renderer: build the final HTML server-side (template literals); `<script>`, charts drawn by JS, and client frameworks will not run. Use inline SVG for charts/QR codes.
- Only **public `https://`** images/fonts, `data:` URIs, and inline CSS load. `http://`, `file://`, `localhost`, and private-network hosts are blocked.
- Limits: `2 MB` combined `html` + `headerHtml` + `footerHtml`, `25 MB` output PDF, `30s` per render (also capped by the enclosing Action/Job deadline). Reference large images by URL instead of base64-inlining them.
- For bulk or multi-document generation, render inside `ctx.jobs.run()`; the renderer is concurrency-limited and returns `[PDF_RENDER_BUSY]` under load.
- Stable error codes: `PDF_RENDER_NOT_CONFIGURED`, `PDF_RENDER_INVALID_INPUT`, `PDF_RENDER_INPUT_TOO_LARGE`, `PDF_RENDER_OUTPUT_TOO_LARGE`, `PDF_RENDER_BUSY`, `PDF_RENDER_TIMEOUT`, `PDF_RENDER_FAILED`.
- `ctx.services.pdf.export(...)` is an alias of `render(...)`.

## 4. Built-in Media Service (`ctx.services.media` — FFmpeg Sidecar)

For audio concatenation, codec transcoding (`opus`, `ogg`, `mp3`, `wav`, `aac`, `flac`), and media probing (`ffprobe`), use `ctx.services.media` in Actions, Flow actions, and Jobs:

```ts
// Concatenate heterogeneous audio inputs and save as compressed Opus asset in R2
const merged = await ctx.services.media.concat({
  inputs: [{ assetId: chunk1Id }, { assetId: chunk2Id }],
  output: { format: "opus", bitrate: "48k", sampleRate: 48000, channels: 1 },
});

// Transcode an existing R2 asset
const mp3 = await ctx.services.media.transcode({
  input: { assetId: merged.assetId },
  output: { format: "mp3", bitrate: "128k" },
});

// Probe duration, codec, sampleRate, channels, and optional video metadata
const meta = await ctx.services.media.probe({ input: { assetId: mp3.assetId } });
```

- Prefer `{ assetId }` inputs for large files so bytes stream directly between R2 and the isolated `studio-media` sidecar without crossing worker RPC.
- For merging homogeneous PCM `.wav` chunks (identical sample rate, channels, and bit depth), pure TypeScript in `lib/audio/wav.ts` avoids sidecar overhead.

## 3. CLI Commands (`backant storage`)

```bash
backant storage list --env prod
backant storage upload ./photo.png --env dev --visibility private
backant storage signed-url <assetId> --env prod --download
backant storage download <assetId> --env prod -o ./out.png
backant storage quota --env prod
backant storage delete <assetId> --env dev
```

Platform admins can inspect global R2 status and run safe legacy migrations via `backant admin storage status|health|cors-sync|migrate`.
