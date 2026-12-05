# Model, Route, Action, and Flow definitions

Use this reference when creating or changing a model, HTTP route, action, job, or Flow. Prefer valid examples already present in the project; `backant validate` is the final structural check.

## Routes & Actions

- Store each route in `routes/<route-folder>/route.json` with `method` (`GET`, `POST`, `PUT`, `PATCH`, `DELETE`), `path` (starting with `/`), and either `action` (e.g. `"./action.ts"`) or `flow` (a flow folder ID).
- Store HTTP action handlers in `.ts` files (typically `routes/<route-folder>/action.ts`) using a **named or anonymous default function export**: `export default async function (ctx) { ... }` (or `(req, res)` for legacy Express-style handlers).
- Inline arrow default exports (`export default async (ctx) => ...`) and named-only exports (`export const handler = ...`) are rejected by `backant validate`.
- TypeScript type annotations (`: any`, `interface`, `type`, `as const`), top-level `const` declarations, and helper functions above `export default async function` are supported and transpiled for the sandbox.
- **Sandbox restrictions:** Do not use runtime `import` statements (other than `import type`), `import()`, `require()`, `process.`, `fs.`, `global.`, `eval()`, `Function()`, `child_process`, `__dirname`, or `__filename`. Use `ctx.db`, `ctx.services`, `ctx.assets`, `ctx.jobs`, and `fetch()` (`25 MB` max response; `fetch()` inherits the enclosing Action or Job deadline `AbortSignal` rather than a separate 30s cutoff; `Blob`, `File`, and `FormData` are available in both Action and Job sandboxes).
- **Execution Timeouts & Sync vs Background Jobs:** Synchronous HTTP actions are for interactive requests (`60s` default; exceptionally override up to `90000ms` via `config.ts` using `export const timeoutMs = { value: 90000, options: { type: "number", label: "Action Timeout (ms)" } }`). For slow LLM/TTS/vision/batch work that may exceed `35-45s` — and **mandatorily** for anything over `90s` — enqueue a Background Job via `ctx.jobs.run(jobId, payload)` (fire-and-forget returning `{ jobId }`, then track via job status / realtime; jobs have a `300s` default / `600s` max deadline budget). Avoid blocking HTTP actions with `ctx.jobs.run(..., { wait: true })` for slow workloads.
- **Multipart uploads:** Custom routes automatically parse `multipart/form-data` (default: `25 MB` per file, `50 MB` total, `5` files max). Text fields populate `req.body` and uploaded files populate `req.files` with `{ fieldname, originalname, mimetype, size, buffer, toBlob(), toFile() }`.

## Models

- Store each model in `models/<model-folder>/model.json`.
- `modelName` is required, starts with an uppercase letter, and contains only letters and numbers.
- The folder name must match `modelName` case-insensitively. For example, `ShortsProject` belongs in `models/shortsproject/` under the current validator.
- `fields` must be a non-empty array. Each field needs `name`, `type`, and a `rules` array (which can be empty).
- Supported field types are `string`, `number`, `boolean`, `date`, `object`, `array`, and `objectId`.
- Indexes are optional; each index needs a non-empty `fields` array.

### Models Runtime API (`this.models.<Model>` / `ctx.models.<Model>`)

In Route actions (`this.models.<Model>` or `ctx.models.<Model>`), Flow actions (`ctx.models.<Model>`), and Jobs (`ctx.models.<Model>`), each defined model exposes:

- `validate(data)` → `{ valid: boolean, errors?: Array<{ field, message, value? }> }`
- `find(query?, options?)` → `Promise<any[]>` (`options`: `{ sort?, limit?, skip?, projection? }`)
- `findOne(query, options?)` → `Promise<any | null>`
- `findOneById(id)` → `Promise<any | null>`
- `count(query?)` → `Promise<number>`
- `create(data)` → `Promise<{ success: boolean, data?: any, error?: string, validation?: ... }>`
- `createMany(items)` → `Promise<{ success: boolean, data?: any[], errors?: Array<{ index, error }> }>`
- `updateOne(query, update)` → `Promise<{ success: boolean, data?: any, error?: string, validation?: ..., count?: number }>`
- `updateMany(query, update)` → `Promise<{ success: boolean, error?: string, validation?: ..., count?: number }>`
- `delete(query)` / `deleteOne(query)` → `Promise<{ success: boolean, error?: string }>`
- `deleteMany(query)` → `Promise<{ success: boolean, error?: string, count?: number }>`

Important runtime rules:
- `updateOne(query, update)` and `updateMany(query, update)` accept a **plain partial object** (e.g. `{ status: "approved" }`) or MongoDB update operators (`{ $set: { status: "approved" } }`).
- `createdAt` and `updatedAt` are **server-managed** (`updatedAt` is overwritten with the server's `new Date()` on every update). Always check `result.success` to verify an operation succeeded — never compare `result.data.updatedAt` against a client-computed timestamp.
- Write/delete methods return a `{ success, data?, error?, count? }` envelope, whereas `find`/`findOne`/`findOneById` return the model data object(s) directly.

## Flows

- Store each Flow in `flows/<flow-id>/flow.json`.
- The root object needs a non-empty `entry` node ID and a `nodes` object. The entry value must be a key in `nodes`.
- Each node’s `id` must match its key. `nodeName` must be unique within the Flow and match `/^[a-zA-Z][a-zA-Z0-9_]*$/`.
- Supported node types are `trigger`, `action`, `if`, `switch`, `loop`, `parallel`, `retry`, `delay`, `subflow`, and `human`.
- A node transition uses an object such as `"next": { "nodeId": "saveProject" }`; the referenced node must exist.
- An `action` needs non-empty code using the `(ctx, input)` signature. The Flow runtime exposes model operations through `ctx.models`.
- An `if` node needs a non-empty `condition` and a valid `then` reference; `else` is optional.

For less common node types, inspect a working project example and the detailed errors from `backant validate`. Do not infer runtime behavior from structural validity alone.
