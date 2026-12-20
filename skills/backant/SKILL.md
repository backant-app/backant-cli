---
name: backant
description: Use when creating, inspecting, validating, or deploying a Backant project with the backant CLI.
---

# Work with Backant projects

Backant is a backend platform whose project definitions can be managed as files and deployed with the `backant` CLI. Follow the project’s existing structure and let the CLI validate changes before reporting them complete.

## Discover before changing

- Read the project’s `AGENTS.md` and `backant.config.json` (or legacy `bestudio.config.json` in older projects), then inspect the files related to the requested change. <!-- legacy-allow -->
- Start with `backant --help`; use `backant <command> --help` before relying on unfamiliar arguments or options.
- The installed CLI is authoritative for available commands. Do not assume a command exists because another platform has it.
- Reuse valid project examples where available. If the project has no relevant example, consult `references/project-definitions.md` for the supported model and flow basics.
- For application auth templates, BYOP email, organizations, data/custom policies, and admin vs runtime APIs, use `references/auth-and-email.md` and `be-studio-backend/docs/application-user-management.md`.
- For zero-config built-in Storage (Cloudflare R2 presigned/multipart uploads, `auth.storage`, `ctx.assets`, and `backant storage`), use `references/storage.md`.

## Make focused changes

- Keep edits within the requested project area and preserve unrelated files and user instructions.
- Do not invent schemas, fields, node types, or runtime APIs. Use existing definitions, the reference file, and validation errors as evidence.
- For Route actions (`routes/*/action.ts`), always use the Contract v2 single-parameter signature `export default async function (ctx)` — never `(req, res)`, `this.*`, `res.json()`, `ctx.db`, or inline arrow exports — and follow the sandbox rules in `references/project-definitions.md`. Read request data via `ctx.req.{body,params,query,headers,files,user}` and return JSON (`return data` or `return ctx.json(data, status, headers)`) or stream SSE/NDJSON/chunked responses via `return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } })` / `ReadableStream` (including real-time upstream `fetch().body` streaming). If an older project uses `schemaVersion: 1` or `(req, res)`, run `backant migrate`. <!-- legacy-allow -->
- Custom routes automatically parse `multipart/form-data` into `ctx.req.files` (default `25 MB`/file, `50 MB` total; use `file.toFile()` / `file.toBlob()` with `FormData`). JSON/form request bodies are capped at `5 MB` (`413 PAYLOAD_TOO_LARGE`) — never send PDF/audio/video/image files as base64 JSON; use `multipart/form-data` or direct R2 presigned upload (`ctx.assets.getUploadUrl()` -> `PUT` -> `ctx.assets.completeUpload()`).
- Actions, Flows, and Jobs execute inside Backant's air-gapped `gVisor` (`runsc`) runner and share unified `ctx` + Web-standard capabilities: `fetch()` (inherits the enclosing Action/Job/Flow `AbortSignal` deadline and `config.ts` `timeoutMs`; `headersTimeoutMs` scales dynamically to remaining execution budget), `Headers`, `Request`, `Response`, `Blob`, `File`, `FormData`, `URL`, `URLSearchParams`, `TextEncoder`/`TextDecoder`, `AbortController`, `crypto.randomUUID()`, `crypto.subtle` (use for SHA-256/HMAC instead of Node `import crypto`), `ctx.models`, `ctx.services`, `ctx.assets`, `ctx.jobs`, and `ctx.secrets` (or Tier-1 Host-side `"$secret:KEY"` header injection via `secretBindings` in static `config.ts`). Shared project-local TypeScript modules live under `lib/**/*.ts` and can be imported via static relative paths from Routes, Jobs, and Flow Actions (bundled per unit at compile time; preserved unbundled on `backant export`). For slow LLM/TTS/batch tasks, prefer `ctx.jobs.run()`.
- **Built-in PDF:** Server-side HTML → PDF is built in via `ctx.services.pdf.render({ html, format, landscape, margin, headerHtml, footerHtml, files, saveAsAsset })`. The default return is `{ buffer, mimeType, size, durationMs }`. `saveAsAsset: true` returns `{ assetId, mimeType, size, durationMs }` and no buffer. The renderer is an isolated Chromium sidecar with JavaScript disabled. Remote `https://` images do not load (the sidecar cannot reach the network); pass raster assets as `files: [{ assetId, filename }]` and reference `<img src="filename">`. `data:` URIs still work inside the `2 MB` HTML cap. The combined multipart body must stay within Gotenberg's `32 MB` body limit (`PDF_RENDER_INPUT_TOO_LARGE`). Output cap is `25 MB`, per-render deadline `60s`. Do not add Puppeteer or an external PDF SaaS. For reading/parsing existing PDFs, rendering PDF pages to images, or assembling PDFs, use `ctx.services.pdf.parse({ input: { assetId }, pages, granularity, includeText, includeOutline })`, `ctx.services.pdf.renderPage({ input: { assetId }, page, dpi, clip, format, quality })`, and `ctx.services.pdf.{merge, replacePages, deletePages, reorderPages}` (air-gapped PyMuPDF sidecar; `{ assetId }` in, `{ assetId }` out). For entry-level ZIP/OOXML inspection and patching (`.pptx`, `.docx`, `.xlsx`, `.zip`) without loading media into RAM, use `ctx.services.archive.{listEntries, readEntry, patchEntries}` paired with `ctx.services.xml.{parse, stringify}` (order-preserving `preserveOrder: true` by default). For converting Office files (`.pptx`, `.ppt`, `.odp`, `.docx`, `.doc`, `.xlsx`, `.xls`, `.ods`, `.rtf`) to PDF, use `ctx.services.office.convert({ input: { assetId }, outputFormat: "pdf" })` (air-gapped LibreOffice headless sidecar with metric-compatible fonts). See `references/storage.md`.
- **Built-in Image Transform (`ctx.services.image.transform` / `probe`):** Raster resize, crop, rotate (`0|90|180|270`), flip, and flop run in the air-gapped `studio-media` sidecar (`sharp`). Call `ctx.services.image.transform({ input: { assetId } })` — it returns only `{ assetId, mimeType, size, width, height, format, durationMs }`. There is no `output: "buffer"` and no sandbox buffer input. `ctx.services.image.generate` stays the AI image call and is not the same method. Input allowlist: jpeg, png, webp, avif, gif (first frame). SVG and TIFF are rejected. Defaults: `stripExif: true`, `stripIcc: false`. See `references/storage.md`.
- **Built-in Media Service (`ctx.services.media`):** Server-side audio concatenation, transcoding, and metadata probing are built in via `ctx.services.media.{concat, transcode, probe}` (isolated FFmpeg/FFprobe sidecar supporting `opus`, `ogg`, `mp3`, `wav`, `aac`, `flac`; prefer `{ assetId }` inputs so outputs stream directly to R2 and return `{ assetId, mimeType, size, durationSec? }`; image transform shares that sidecar's concurrency semaphore; for homogeneous PCM `.wav` chunk merging, pure TypeScript in `lib/audio/wav.ts` avoids sidecar overhead). See `references/storage.md`.
- **Storage Auth Rule:** `auth.storage.*` requires an active `auth.login()` session (`401` otherwise). For no-auth/single-user apps without login, issue presigned R2 URLs via backend Action `ctx.assets.getUploadUrl()` -> browser `PUT` -> `ctx.assets.completeUpload(uploadId)` instead of calling `auth.storage.*` directly.
- For `models.<Model>` operations in actions, flows, and jobs, follow the exact `Models Runtime API` contract in `references/project-definitions.md` (do not guess Mongoose/Mongo driver signatures).
- **Common Pitfalls (Avoid These):**
  - **Never store `ctx.assets.getSignedUrl()` URLs in DB models:** Presigned URLs expire (default 24h, max 7d) and are env-scoped. Persist only `assetId` and call `ctx.assets.getSignedUrl(assetId)` on read (always handle `null` when an asset is missing/unauthorized rather than silently returning stale URLs).
  - **Never use `process.env.*` inside Actions, Flows, or Jobs:** The sandbox has an empty `process.env`; use `await ctx.secrets.get("KEY")` or `"$secret:KEY"` in `config.ts` `secretBindings`.
  - **Never hardcode `localhost` or `/envs/dev/assets/` URLs:** Use relative paths, `ctx.assets.getSignedUrl(assetId)`, or environment secrets.
  - **Never use `_id` on `ctx.models.*`:** Models return and query by `id` (e.g. `created.data.id`, `findOneById(id)`), never MongoDB `_id`.
  - **Promoting seed data & assets (`dev -> prod`):** `backant push` / `snapshot promote` only deploys definitions (models, routes, flows, jobs, settings), not DB records or R2 binaries. Use `backant data sync --from dev --to prod --models ModelA,ModelB` to copy seed records and automatically copy/remap referenced `asset-*` files.
- For Flow action code, follow the `(ctx, input)` interface described in `references/project-definitions.md`. Flow triggers execute as **durable asynchronous `FlowRun`s** on BullMQ workers (`202 Accepted` with `{ runId, status: "queued", statusUrl }`; inspect/cancel/resume/replay via `/:serverId/:env/flows/runs/:runId[/cancel|/resume|/replay]`, or pass `?wait=true` for bounded sync wait) with per-node checkpoints (`flow_node_runs`), step-level replay from failed nodes (`fromLogicalPath` / `fromNodeId`), opt-in `loop`/`parallel` `maxConcurrency` & `rateLimit`, gap-compressed execution waterfall spans (`trace.spans`), retry-stable `ctx.idempotencyKey`, worker-releasing `delay`/`human` waits, and independent per-node `timeoutMs` vs Flow `flowDeadlineMs`.
- Do not expose credentials, tokens, or secret values in files, command output, or the final response.

## Validate in a closed loop

1. Run `backant validate` after making project definition changes.
2. If it reports errors, inspect the named file and message, fix the cause, and run validation again.
3. Continue until validation succeeds. Report any remaining warning or limitation accurately.
4. Do not claim the project is valid based only on successfully writing files.

## Standalone Export (Zero Lock-In — Build with Backant. Own your backend.)

- Run `backant export [--out <dir>] [--force] [--skip-install] [--json]` to deterministically compile a Contract v2 (`schemaVersion: 2`) project into a self-contained **Express + TypeScript + MongoDB + Zod** repository with **zero Backant runtime dependencies**.
- The exported backend preserves full standalone runtime parity for every capability the project uses: **Models & Zod CRUD** (with per-request `modelAccess` tenant isolation & immutable ownership), **Application Auth** (JWT + scrypt + RBAC/wildcard policies + TOTP MFA + recovery codes + Google/GitHub OAuth + magic-link/password-reset + Organizations), **Live Query SSE** (`/api/live-query/*`), **Flow DAG** (all 10 node types), **BullMQ + Redis Jobs**, **S3/Cloudflare R2 Storage**, **Services** (Gotenberg PDF, Whisper STT, OpenAI/Groq LLM, Resend/SMTP Email, TTS, Image, CSV, JSON, Audio Alignment), and **Chromium + FFmpeg Canvas Video Render Worker** (`Dockerfile.video-worker` + `docker-compose.yml`).
- Unused services and dependencies are omitted automatically, existing non-empty output folders are protected unless `--force` is passed, secret values are never written to `.env.example`, and the CLI self-verifies dependency isolation, `npm install`, `tsc`, and generated behavioral smoke tests before reporting success.

## Push & deploy policy

- After successful validation, push directly to the linked environment (`backant push`) without additional confirmation. If `backant validate` already succeeded in this session, pass `--skip-validate` so push does not run that local validation a second time.
- For production environments (`--env prod`), request explicit confirmation by default. However, if the user has explicitly authorized production pushes for the current task or workflow, do not ask again.
- Never infer the target environment. `--env` selects the environment; it does not select the server.
- The CLI defaults to Backant Cloud. Check `backant push --help` for the current options before pushing.
- After pushing, report the selected environment and the CLI result.

## Error Reporting

- Backant API 5xx errors and unexpected CLI crashes are automatically reported when telemetry is enabled.
- Never manually report an error that was already automatically reported.
- Use `backant report --type dx` for undocumented DX or documentation problems not captured by the CLI.
- Never attach project files, schemas, environment variables, or secrets without explicit user permission.
- To triage failed action requests (`5xx` or `traceId: "tr_..."`) or inspect action inputs/outputs, use `backant logs list --errors --since 24h` or `backant logs list --trace <traceId>` (list omits bodies), then `backant logs get <executionId>` to inspect `httpCalls` (including `errorCode` / `errorCause` on transport failures), `dbOperations`, `consoleLogs`, and (in `dev`) redacted `request.body` / `response.body` — or use the corresponding `backant_logs_list`, `backant_logs_get`, `backant_call_endpoint`, and `backant_inspect_project` tools via `backant mcp`.

## Flow Debugger SDK (`@backant-app/flow-sdk`)
Use `@backant-app/flow-sdk` (`BackantFlowViewer` + `@backant-app/flow-sdk/styles.css`) when embedding a read-only Flow Debugger, schema-driven parameter inspector (`nodeParamSchemas`), isolated node testing (`onRunNode`), or step-by-step breakpoint controls (`breakpoints`, `onToggleBreakpoint`) in a React frontend.
