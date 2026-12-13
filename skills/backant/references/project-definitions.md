# Model, Route, Action, and Flow definitions (Contract v2 — `schemaVersion: 2`)

Use this reference when creating or changing a model, HTTP route, action, job, or Flow. Prefer valid examples already present in the project; `backant validate` is the final structural check. If an existing project still uses `schemaVersion: 1` or legacy `(req, res)` / `this.*` syntax, run `backant migrate` first. <!-- legacy-allow -->

## Routes & Actions (`routes/<route-folder>/`)

- Store each route in `routes/<route-folder>/route.json` with `method` (`GET`, `POST`, `PUT`, `PATCH`, `DELETE`), `path` (starting with `/`), and either `action` (e.g. `"./action.ts"`) or `flow` (a flow folder ID).
- Store HTTP action handlers in `.ts` files (typically `routes/<route-folder>/action.ts`) using a **named or anonymous default function export with a single `(ctx)` parameter**:
  `export default async function (ctx) { ... }`
- Inline arrow default exports (`export default async (ctx) => ...`), named-only exports (`export const handler = ...`), multi-parameter `(req, res)` signatures, `this.*` bindings, `res.json()`, and raw `ctx.db.collection()` calls are rejected by `backant validate` (`[MIGRATE-V2-*]`). <!-- legacy-allow -->
- **Request & Response on `ctx`:**
  - Read request inputs from `ctx.req`: `ctx.req.body`, `ctx.req.params`, `ctx.req.query`, `ctx.req.headers`, `ctx.req.files`, `ctx.req.user`, `ctx.req.method`, `ctx.req.path`.
  - Return JSON (`200 OK`) by returning a plain serializable object: `return { ok: true, items };`.
  - Return a custom HTTP status or response headers with `return ctx.json({ error: "Not found" }, 404)` or `return ctx.json({ data: created }, 201, { "x-request-mode": "created" })`.
  - Stream SSE, NDJSON, or chunked HTTP responses directly from Route Actions by returning a Web-standard `Response(readableStream, { status: 200, headers: { "Content-Type": "text/event-stream" } })` or `ReadableStream` (supports real-time `fetch().body` upstream streaming, bidirectional backpressure, `ctx.signal` client-disconnect abort, and 1:1 `backant export` parity; Flow actions and Jobs cannot return `Response`/`ReadableStream`).
  - Raise deterministic HTTP errors from anywhere in the handler via `ctx.error(400, "TITLE_REQUIRED", "Title is required")`.
- **Unified Ecosystem Capabilities on `ctx` (Routes, Flows, and Jobs):**
  - `ctx.models.<Model>` — Validated Model CRUD API (enforces Zod schemas and `applicationAuth.dataPolicies`).
  - `ctx.services` — Platform services (`llm`, `tts`, `stt`, `image`, `pdf`, `csv`, `json`, `video`, `email`, `alignment`). Built-in, always-on: `ctx.services.stt.transcribe()`, `ctx.services.pdf.render()` (HTML → PDF, optional `files` + `saveAsAsset`), `ctx.services.pdf.parse()` / `renderPage()` (PyMuPDF text/bbox extraction & page-to-image), and `ctx.services.image.transform()` / `probe()` (asset id in, asset id out). `ctx.services.image.generate()` is the separate AI image call. See `references/storage.md`.
  - `ctx.assets` — Built-in Cloudflare R2 object storage (`getUploadUrl`, `completeUpload`, `getSignedUrl`, `getBuffer`, `create`, `list`, `delete`).
  - `ctx.jobs` — Durable BullMQ background job queue (`await ctx.jobs.run(jobId, payload)`). `maxAttempts` defaults to `1`. A value above `1` retries an application failure with BullMQ backoff: the job returns to `pending` between attempts and becomes `failed` only on the last attempt. A graceful worker shutdown releases the in-flight attempt for reconciliation instead of marking it failed. A runner child crash is stored and returned as `errorCode: "RUNNER_WORKER_CRASHED"` with `cause.kind` of `exit`, `signal`, `oom`, or `ipc` (exit code, signal, redacted stderr tail, V8 heap evidence). A wall-clock backstop is `EXECUTION_TIMEOUT` with `cause.kind: "timeout"`. A normal `throw` stays that application error (its own code, such as `TITLE_REQUIRED`, is kept) and is not relabeled as a runner crash or replaced with `"Job execution failed"`.
  - `ctx.secrets` — Frozen environment & Account Vault secrets (`ctx.secrets.GEMINI_API_KEY`).
  - `ctx.env` (`"dev" | "staging" | "prod"` in Routes; `{ serverId, env, userId?, tenantId? }` in Flows), `ctx.signal` (`AbortSignal`), `ctx.config` (`config.ts` exports).
- TypeScript type annotations (`: any`, `interface`, `type`, `as const`), top-level `const` declarations, and helper functions above `export default async function` are supported and transpiled for the sandbox.
- **Sandbox restrictions & Web globals:** Handlers execute inside Backant's air-gapped `gVisor` (`runsc`) runner with single-use disposable workers. Do not use runtime external/npm `import` statements, `import()`, `require()`, `process.`, `fs.`, `global.`, `globalThis.`, `eval()`, `Function()`, `child_process`, `__dirname`, `__filename`, or raw `ctx.db`. Use `ctx.models`, `ctx.services`, `ctx.assets`, `ctx.jobs`, `ctx.secrets`, `fetch()` (`256 MB` default max response configurable via `EGRESS_MAX_RESPONSE_BYTES`; inherits the enclosing Action/Job/Flow `AbortSignal` deadline with `headersTimeoutMs` scaled to remaining execution budget), and uniform Web-standard globals across Routes, Flows, and Jobs: `Headers`, `Request`, `Response`, `Blob`, `File`, `FormData`, `URL`, `URLSearchParams`, `TextEncoder`, `TextDecoder`, `AbortController`, `AbortSignal`, `crypto.randomUUID()`, and `crypto.subtle` (use Web Crypto `crypto.subtle` for SHA-256 / HMAC signatures rather than importing Node `crypto`). <!-- legacy-allow -->
- **Shared TypeScript Modules (`lib/**/*.ts`):** Place reusable domain helpers and types under `lib/**/*.ts` and import them via static relative imports (`import { buildWav } from "../../lib/audio/wav"`) or `import type` from Route Actions, Jobs, Flow Action `node.code`, and other `lib/` files. Backant validates the entire transitive dependency graph recursively, bundles each unit independently at compile/push time via `@backant-app/sandbox-compiler` (shared code, zero shared runtime state), and preserves original modular `src/lib/**/*.ts` files on `backant export`. Cross-imports between `routes/`, `jobs/`, and `flows/` are forbidden, and `config.ts` remains a strict static AST manifest (no `lib/` imports). Bundles over `512 KB` emit an advisory warning without blocking deployment.
- **Execution Timeouts, Resource Freedom & Multi-Tenant Traffic Isolation:** Synchronous HTTP actions, Background Jobs, and Flows have no arbitrary platform ceilings on DB operations, outbound HTTP calls, job enqueues, step counts, or execution duration—time/resource bounds are governed by project/route configuration (`timeoutMs` in `config.ts`), `AbortSignal` / Redis lease liveness, and real infrastructure capacity (cgroup dynamic RAM & disk-backed streaming). Per-`(serverId, env)` active concurrency + bounded admission queueing (`429 EXECUTION_QUEUE_FULL` with `Retry-After` and `X-Backant-Limit-Scope: project-concurrency`) and per-`(serverId, ip)` HTTP rate limits (`OPTIONS` preflights exempted) isolate tenant traffic without blocking legitimate workloads. For slow/long-running LLM, TTS, video, or batch work, prefer a Background Job via `ctx.jobs.run(jobId, payload)` or durable Flow rather than holding an HTTP connection open.
- **Static `config.ts` Manifests, Scoped Secrets & Outbound Egress Policy:** `config.ts` files are parsed statically via TypeScript AST (never executed as arbitrary JS; dynamic calls, `process.env`, and spreads fail with `CONFIG_MUST_BE_STATIC_MANIFEST`). Prefer **Tier-1 Host-Side Secret Injection** via `export const secretBindings = { STRIPE_KEY: { allowedHosts: ["api.stripe.com"], headerName: "Authorization" } } as const;` and pass `headers: { Authorization: "Bearer $secret:STRIPE_KEY" }` to `fetch()` so secret plaintext stays on the Host (`$secret:KEY` is permitted once per allowed HTTPS header value, rejected in URLs/bodies or conflicting case-insensitive headers with `SECRET_HEADER_CONFLICT`, and stripped on redirects). When raw string access on `ctx.secrets` is required (e.g. webhook HMAC verification), declare `export const secrets = ["STRIPE_WEBHOOK_SECRET"] as const;` and optional `export const egress = ["api.stripe.com"] as const;`. Outbound `fetch()` blocks internal/private/metadata IPs (DNS-pinned), enforces `256 MB` default wire and decompressed stream caps (`EGRESS_MAX_RESPONSE_BYTES` / `EGRESS_MAX_DECOMPRESSED_BYTES`, `EGRESS_DECOMPRESSION_LIMIT_EXCEEDED`), and strips sensitive headers across cross-origin redirects.
- **Multipart uploads:** Custom routes automatically parse `multipart/form-data` (default: `25 MB` per file, `50 MB` total, `5` files max). Text fields populate `ctx.req.body` and uploaded files populate `ctx.req.files` with `{ fieldname, originalname, mimetype, size, buffer, toBlob(), toFile() }`.

## Models

- Store each model in `models/<model-folder>/model.json`.
- `modelName` is required, starts with an uppercase letter, and contains only letters and numbers.
- The folder name must match `modelName` case-insensitively. For example, `ShortsProject` belongs in `models/shortsproject/` under the current validator.
- `fields` must be a non-empty array. Each field needs `name`, `type`, and a `rules` array (which can be empty).
- Supported field types are `string`, `number`, `boolean`, `date`, `object`, `array`, `objectId`, and `asset` (stored as an asset ID string; automatically reference-counted and cleaned up from R2/S3 on hard delete across active and soft-deleted records).
- Relation fields (`ref: "<TargetModel>"`) support `onDelete: "cascade" | "setNull" | "restrict"` (`setNull` updates scalar/nested/object-array refs to `null` and removes primitive array refs via `$pull`; `restrict` runs synchronously before hooks and queues, returning `409 RESTRICTED_DELETE`).
- Models also support `options.asyncCascade: true` (BullMQ `cascade-cleanup-queue` with `cascade_jobs` status tracking) and Contract v2 lifecycle hooks in `models/<model-folder>/hooks.ts` (`beforeCreate`, `beforeUpdate`, `beforeDelete`, `afterDelete`, `beforeRestore`, `afterRestore`).
- Indexes are optional; each index needs a non-empty `fields` array.

### Models Runtime API (`ctx.models.<Model>`)

In Route actions (`ctx.models.<Model>`), Flow actions (`ctx.models.<Model>`), and Jobs (`ctx.models.<Model>`), each defined model exposes:

- `validate(data)` → `{ valid: boolean, errors?: Array<{ field, message, value? }> }`
- `find(query?, options?)` → `Promise<any[]>` (`options`: `{ sort?, limit?, skip?, projection? }`)
- `findOne(query, options?)` → `Promise<any | null>`
- `findOneById(id)` → `Promise<any | null>`
- `count(query?)` → `Promise<number>`
- `create(data)` → `Promise<{ success: boolean, data?: any, error?: string, validation?: ... }>`
- `createMany(items)` → `Promise<{ success: boolean, data?: any[], errors?: Array<{ index, error }> }>`
- `updateOne(query, update)` → `Promise<{ success: boolean, data?: any, error?: string, validation?: ..., count?: number }>`
- `updateMany(query, update)` → `Promise<{ success: boolean, error?: string, validation?: ..., count?: number }>`
- `delete(query, opts?)` / `deleteOne(query, opts?)` → `Promise<{ success: boolean, error?: string, cascadeJobId?: string }>` (`opts`: `{ force?: boolean, asyncCascade?: boolean }`)
- `deleteMany(query, opts?)` → `Promise<{ success: boolean, error?: string, count?: number, cascadeJobId?: string }>`
- `restore(query)` / `restoreOne(query)` / `restoreMany(query)` → `Promise<{ success: boolean, error?: string, count?: number, restoredCount?: number }>` (restores soft-deleted parent and `_cascadeDeleteId`-matched children only)
- `ctx.models.getCascadeStatus(cascadeJobId)` → `Promise<CascadeJobRecord | null>`

Important runtime rules:
- `updateOne(query, update)` and `updateMany(query, update)` accept a **plain partial object** (e.g. `{ status: "approved" }`) or MongoDB update operators (`{ $set: { status: "approved" } }`).
- `createdAt` and `updatedAt` are **server-managed** (`updatedAt` is overwritten with the server's `new Date()` on every update). Always check `result.success` to verify an operation succeeded — never compare `result.data.updatedAt` against a client-computed timestamp.
- Write/delete methods return a `{ success, data?, error?, count? }` envelope, whereas `find`/`findOne`/`findOneById` return the model data object(s) directly.
- `ModelQueryPolicy` exposes strictly these 11 typed CRUD methods (`aggregate()`, `distinct()`, `$where`, `$function`, and `$expr` are intentionally excluded) with no arbitrary `find()` or `createMany()` row caps (respects MongoDB's physical `16 MB` BSON single-document ceiling and `maxFilterDepth <= 64` stack-overflow guard), while enforcing strict query/update operator allowlists, prototype-key stripping, and linear-time PCRE2+RE2 safe `$regex` patterns (`i`/`m`/`s` flags only, no nested quantifiers `(a+)+`, no lookarounds/backreferences, and no multiple unbounded `.*` wildcards -> `400 UNSAFE_REGEX_PATTERN`).

## Flows (`flows/<flow-id>/flow.json`)

- Store each Flow in `flows/<flow-id>/flow.json`.
- The root object needs a non-empty `entry` node ID and a `nodes` object. The entry value must be a key in `nodes`.
- Each node’s `id` must match its key. `nodeName` must be unique within the Flow and match `/^[a-zA-Z][a-zA-Z0-9_]*$/`.
- Supported node types are `trigger`, `action`, `if`, `switch`, `loop`, `parallel`, `retry`, `delay`, `subflow`, and `human`.
- **Strict DAG Invariant (`[FLOW-DAG-001]`):** Every Flow graph (and every `loop`, `retry`, and `parallel` subgraph) must be a **Directed Acyclic Graph (DAG)** with zero back-edge cycles. Always express iteration using `loop` or `retry` nodes so Flows remain deterministically executable and compilable to structured TypeScript.
- A node transition uses an object such as `"next": { "nodeId": "saveProject" }`; the referenced node must exist.
- An `action` node needs non-empty code using the `(ctx, input)` signature (`export default async function (ctx, input) { ... }`) and supports an optional independent `timeoutMs` (`FLOW_NODE_DEFAULT_TIMEOUT_MS=300000` default). The Flow runtime exposes `ctx.models`, `ctx.services`, `ctx.assets`, `ctx.jobs`, `ctx.secrets`, `ctx.signal` (`AbortSignal`), `ctx.idempotencyKey` (stable `${executionId}_${logicalNodePath}` across retry attempts, with attempt counter in `ctx.meta.nodeAttempt`), `ctx.vars`, `ctx.results`, and `ctx.trigger`.
- **Durable Execution, Triggers & Run API:** Flow execution is decoupled from the HTTP request lifecycle (`flow_runs`, `flow_node_runs`, and transactional `flow_outbox` on MongoDB + BullMQ `flow-execution-queue` with fencing tokens and lease heartbeats). HTTP Flow routes return `202 Accepted` (`{ success: true, runId, executionId, flowId, status: "queued", statusUrl }`) by default — client disconnects never abort the Flow (pass `?wait=true` or route `metadata.executionMode: "sync"` for an optional bounded sync wait). `delay` and `human` nodes release worker slots (`status: "waiting"`), exclude wait duration from `flowDeadlineMs` (`7200000ms` / 2h default active budget), and resume atomically. Inspect, cancel, or resume runs at `GET /:serverId/:env/flows/runs/:runId`, `POST .../cancel`, and `POST .../resume`.
- An `if` node needs a non-empty `condition` and a valid `then` reference; `else` is optional.

For less common node types, inspect a working project example and the detailed errors from `backant validate`. Do not infer runtime behavior from structural validity alone.
