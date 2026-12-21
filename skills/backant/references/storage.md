# Backant Built-in Storage (Cloudflare R2)

Backant includes **zero-config built-in object storage** backed by Cloudflare R2.

## Critical Rules for AI Coding Agents
- **NEVER** ask the user to create a Cloudflare account, R2 bucket, or R2/S3 credentials for normal Backant projects. Built-in storage works automatically out of the box.
- **NEVER** install `@aws-sdk/client-s3` or embed storage keys in a customer frontend.
- **NEVER** proxy large file binaries through custom JSON endpoints when direct presigned uploads are available.
- **Auth vs No-Auth Upload Rule (CRITICAL):**
  - `auth.storage.*` (`/:serverId/:env/storage/*`) **requires an active Application Auth user session (`auth.login()`)** or Platform Owner JWT — unauthenticated browser calls fail with **`401 Authentication required for storage operation`**.
  - If the app **uses Application Auth** (users log in): use `auth.storage.upload(file)` from `@backant-app/auth-sdk` (`>= 0.2.0`) on the frontend (supports up to 1 GB multipart).
  - If the app has **NO login / Application Auth is disabled** (single-user or public tool): **DO NOT** call `auth.storage.*` directly from the browser. Instead, create a backend Action that calls `ctx.assets.getUploadUrl(...)`, have the browser `PUT` the file directly to `ticket.uploadUrl` (up to 500 MB, no Backant token needed), and then call another Action (or `ctx.assets.completeUpload(ticket.uploadId)`) to finalize the asset.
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
// Upload a File or Blob (single PUT <= 10 MB with automatic SHA-256 deduplication by default; automatic multipart > 10 MB)
const { success, data: asset, error } = await auth.storage.upload(file, {
  visibility: "private", // "private" | "public" | "restricted"
  // deduplicate: false, // optional: set false to force a fresh copy instead of reusing identical caller-owned SHA-256 asset
  // ttlSeconds: 86400,  // optional: auto-expire unreferenced temporary assets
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
- `POST /uploads/presign`, `POST /uploads/:uploadId/complete` (supports `checksum`, `deduplicate`, and `ttlSeconds`; returns `mode: "deduplicated"` with existing `asset` when matched in the same caller/visibility scope)
- `POST /uploads/multipart/init`, `POST /uploads/multipart/:uploadId/parts`, `POST /uploads/multipart/:uploadId/complete`, `POST /uploads/multipart/:uploadId/abort`
- `GET /assets`, `GET /assets/:assetId`, `POST /assets/:assetId/signed-url`, `DELETE /assets/:assetId`
- Project Owner cleanup: `GET /orphans`, `POST /orphans/purge`, `POST /assets/bulk-delete` (protects assets referenced by `modelData` and active/waiting Durable Flows)
- Serve / Range streaming: `GET /api/assets/:assetId` (optional `?download=1` or `?redirect=1`)

## 2. Backend Actions, Flows & Jobs (`ctx.assets`)

Built-in storage is enabled by default — no `assets/storage.json` is needed unless customizing providers:

```ts
const saved = await ctx.assets.create(
  { buffer, mimeType: "image/png" }, // buffer accepts Buffer, Uint8Array, ArrayBuffer, or { buffer: base64Str, encoding: "base64" }
  { visibility: "private", metadata: { filename: "avatar.png" }, deduplicate: true } // optional: deduplicate, ttlSeconds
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

> **Binary Upload Rule:** Never send PDF, audio, video, or image files as base64 inside `application/json` (capped at `5 MB` → `413 PAYLOAD_TOO_LARGE`). Always use `multipart/form-data` (up to `25 MB`/file) or direct R2 presigned/multipart uploads (`500 MB` single PUT / `1 GB` multipart).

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
- The sidecar is air-gapped, so remote `https://` images and fonts do **not** load. Use `data:` URIs and inline CSS inside the HTML cap, or attach an already-uploaded raster with `files: [{ assetId, filename }]` and `<img src="filename">` (jpeg, png, webp, gif, avif). `http://`, `file://`, and private hosts stay blocked.
- `saveAsAsset` defaults to false and returns `{ buffer, mimeType, size, durationMs }`. `saveAsAsset: true` (or `{ filename, metadata }`) stores the PDF and returns `{ assetId, mimeType, size, durationMs }` with no `buffer`. The first bytes must be `%PDF-`; a non-PDF body is discarded before any asset is created.
- Limits: `2 MB` combined `html` + `headerHtml` + `footerHtml`, `32 MB` total multipart body (Gotenberg's `--api-body-limit`; `PDF_RENDER_INPUT_TOO_LARGE` when the estimate exceeds it), `25 MB` output PDF, `60s` per render (also capped by the enclosing Action/Job deadline).
- For bulk or multi-document generation, render inside `ctx.jobs.run()`; the renderer is concurrency-limited and returns `[PDF_RENDER_BUSY]` under load.
- Stable error codes: `PDF_RENDER_NOT_CONFIGURED`, `PDF_RENDER_INVALID_INPUT`, `PDF_RENDER_INPUT_TOO_LARGE`, `PDF_RENDER_OUTPUT_TOO_LARGE`, `PDF_RENDER_BUSY`, `PDF_RENDER_TIMEOUT`, `PDF_RENDER_FAILED`.
- `ctx.services.pdf.export(...)` is an alias of `render(...)`.

```ts
const pdf = await ctx.services.pdf.render({
  html: `<img src="slide.png" style="width:100%">`,
  files: [{ assetId: slide.id, filename: "slide.png" }],
  saveAsAsset: { filename: "deck.pdf" },
});
// pdf => { assetId, mimeType: "application/pdf", size, durationMs }
```

## Built-in PDF Parse & Page Render (`ctx.services.pdf.parse` / `renderPage`)

Extract structured text, bounding boxes, and font metadata from uploaded PDF assets, or render any page (or clipped region) to an image asset via the air-gapped PyMuPDF sidecar:

```ts
const parsed = await ctx.services.pdf.parse({
  input: { assetId: pdfAssetId },
  pages: "1-3", // optional: number[] or range string
  granularity: "span", // "page" | "block" | "line" | "span" (default "block")
  includeText: true,
});
// parsed => { pageCount, pages: [{ page, width, height, items: [{ text, bbox, font?, size?, bold?, italic?, color? }] }], durationMs }

const pageImg = await ctx.services.pdf.renderPage({
  input: { assetId: pdfAssetId },
  page: 1, // 1-based
  dpi: 150, // capped at 300
  clip: { x: 0, y: 0, width: 300, height: 200 }, // optional PDF points
  format: "png", // "png" | "webp" | "jpeg"
  quality: 85, // optional 1-100
});
// pageImg => { assetId, mimeType, size, width, height, page, format, durationMs }
```

- Both methods accept only `{ input: { assetId } }` (tenant/env ownership and `%PDF-` magic bytes are verified before streaming to the sidecar).
- `renderPage` always writes the rasterized image directly to storage and returns `{ assetId, ... }` with zero raw image bytes in sandbox RAM.
- Stable error codes: `PDF_PARSER_NOT_CONFIGURED`, `PDF_PARSER_INVALID_INPUT`, `PDF_PARSER_ASSET_NOT_FOUND`, `PDF_PARSER_FORBIDDEN`, `PDF_PARSER_LIMIT_EXCEEDED`, `PDF_PARSER_BUSY`, `PDF_PARSER_TIMEOUT`, `PDF_PARSER_ABORTED`, `PDF_PARSER_PROCESSING_FAILED`.

## Built-in PDF Page Assembly (`ctx.services.pdf.{merge, replacePages, deletePages, reorderPages}`)

Assemble, replace, delete, or reorder PDF pages via the same air-gapped PyMuPDF sidecar (`{ assetId }` in, `{ assetId }` out):

```ts
const merged = await ctx.services.pdf.merge({
  inputs: [{ assetId: pdfA }, { assetId: pdfB, pages: "1-3" }],
  saveAsAsset: { filename: "merged.pdf" },
});

const replaced = await ctx.services.pdf.replacePages({
  input: { assetId: masterPdfId },
  replacements: [
    { page: 14, input: { assetId: fixedSlidePdfId }, sourcePage: 1, fitToTarget: false },
  ],
});

const trimmed = await ctx.services.pdf.deletePages({ input: { assetId: masterPdfId }, pages: [2, 5] });
const reordered = await ctx.services.pdf.reorderPages({ input: { assetId: masterPdfId }, pages: [3, 1, 2] });
```

- `replacePages` defaults to `fitToTarget: false` (preserves replacement page's `MediaBox`, `CropBox`, rotation, and annotations). Pass `fitToTarget: true` to scale the replacement page to the target page's dimensions.

## Built-in Entry-Based Archive & Order-Preserving XML (`ctx.services.archive` & `ctx.services.xml`)

Inspect or patch individual entries inside ZIP/OOXML assets (`.pptx`, `.docx`, `.xlsx`, `.zip`) without decompressing untouched media into sandbox RAM:

```ts
const { entries } = await ctx.services.archive.listEntries({ input: { assetId: pptxId } });
const slideXml = await ctx.services.archive.readEntry({ input: { assetId: pptxId }, entry: "ppt/slides/slide14.xml" });
// Or read multiple entries in a single download pass:
const batch = await ctx.services.archive.readEntries({ input: { assetId: pptxId }, entries: ["ppt/slides/slide1.xml", "ppt/slides/slide2.xml"] });

const tree = await ctx.services.xml.parse(slideXml.content); // preserveOrder: true by default
const updatedXml = await ctx.services.xml.stringify(tree);

const patched = await ctx.services.archive.patchEntries({
  input: { assetId: pptxId },
  patches: [{ entry: "ppt/slides/slide14.xml", content: updatedXml }],
  saveAsAsset: { filename: "lecture-fixed.pptx" },
});
```

- `ctx.services.archive` enforces path-traversal rejection, `ARCHIVE_MAX_ENTRIES`, `ARCHIVE_MAX_ENTRY_BYTES`, `ARCHIVE_MAX_COMPRESSION_RATIO`, and `ARCHIVE_MAX_OUTPUT_BYTES`.
- `ctx.services.xml` disables entity expansion (`processEntities: false`) and enforces `XML_MAX_CHARS`, `XML_MAX_NODES`, and `XML_MAX_DEPTH`.

## Built-in Office Conversion (`ctx.services.office.convert`)

Convert Office documents (`.pptx`, `.ppt`, `.odp`, `.docx`, `.doc`, `.xlsx`, `.xls`, `.ods`, `.rtf`) to PDF via the air-gapped LibreOffice headless sidecar (`{ assetId }` in, `{ assetId }` out):

```ts
const pdf = await ctx.services.office.convert({
  input: { assetId: presentationAssetId },
  outputFormat: "pdf",
  saveAsAsset: { filename: "lecture.pdf" },
});
// pdf => { assetId, mimeType: "application/pdf", size, durationMs }
```

- Slice, reorder, or replace individual pages in the resulting PDF with `ctx.services.pdf.{replacePages, deletePages, reorderPages, merge}`.
- Stable error codes: `OFFICE_NOT_CONFIGURED`, `OFFICE_INVALID_INPUT`, `OFFICE_UNSUPPORTED_FORMAT`, `OFFICE_ENCRYPTED_FILE`, `OFFICE_ASSET_NOT_FOUND`, `OFFICE_FORBIDDEN`, `OFFICE_LIMIT_EXCEEDED`, `OFFICE_BUSY`, `OFFICE_TIMEOUT`, `OFFICE_ABORTED`, `OFFICE_PROCESSING_FAILED`.

## Built-in Image Transform (`ctx.services.image.transform` / `probe`)

Raster processing uses the same air-gapped `studio-media` sidecar as audio (`sharp` / libvips). It is not `ctx.services.image.generate` (that remains the AI provider call) and it is not attached to `ctx.services.get("image")`.

```ts
const slide = await ctx.services.image.transform({
  input: { assetId: upload.id },
  crop: { left: 0, top: 0, width: 1080, height: 1920 },
  resize: { width: 1080, height: 1920, fit: "cover", position: "centre" },
  rotate: 0,
  format: "webp",
  quality: 80,
});
// slide => { assetId, mimeType, size, width, height, format, durationMs }

const meta = await ctx.services.image.probe({ input: { assetId: slide.assetId } });
```

- Input is only `{ assetId }`. The return is only an asset id plus dimensions. There is no `output: "buffer"` and no sandbox `Buffer` input. Read bytes later with `ctx.assets.getBuffer(assetId)` when you actually need them.
- Pipeline order: EXIF auto-orient, then `crop` in that oriented pixel space, then `resize`, then `rotate` (`0 | 90 | 180 | 270`), then `flip` / `flop`.
- Inputs: jpeg, png, webp, avif, gif (first frame). SVG and TIFF are rejected.
- `stripExif` defaults to `true` (EXIF/XMP dropped). `stripIcc` defaults to `false` (ICC profile kept).
- `IMAGE_MAX_INPUT_PIXELS` defaults to `16777216` (4096×4096). `resize.position` is an allowlist (`centre`, compass points, `entropy`, `attention`).
- Image transform and `ctx.services.media` share one concurrency semaphore on the sidecar.
- `backant export` emits in-process `sharp` for `.transform` / `.probe` and does not require `OPENAI_API_KEY` unless the project also calls `.generate`.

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

# Clone prod -> dev safely (preserves dev test users, anonymizes PII, streams assets)
backant data clone --from prod --to dev --dry-run
backant data clone --from prod --to dev --where '{"workspaceId":"ws_1"}' --include-related

# Sync seed/content model records and their referenced assets between environments (e.g. dev -> prod)
backant data sync --from dev --to prod --models TopicLesson,Course --dry-run
backant data sync --from dev --to prod --models TopicLesson,Course
```

> **Never persist presigned URLs in database records:** Store only `assetId` in your models and call `ctx.assets.getSignedUrl(assetId)` on read; presigned URLs expire (default 24h, max 7d) and are scoped to their source environment.

Platform admins can inspect global R2 status and run safe legacy migrations via `backant admin storage status|health|cors-sync|migrate`.
