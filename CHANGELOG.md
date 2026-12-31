# Changelog

All notable changes to `backant-cli` are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.7.46] - 2026-12-31

### Added
- **Modern Application Auth v2 CLI Flags**: Added `--email-otp`, `--magic-link`, `--passwordless-only`, and `--password-min-length` to `backant auth add`, plus `--email-otp`, `--allowed-base-urls`, `--app-name`, and `--public-base-url-{dev,staging,prod}` to `backant auth email configure`.
- **Sign in with Apple OAuth**: Added `backant auth oauth enable|disable apple` (managed default or custom with `--client-id`, `--team-id`, `--key-id`).
- **Standalone Exporter Parity**: `backant export` now emits `GET /auth/config`, `POST /auth/email-otp/request|verify`, `POST /auth/password`, Apple `form_post` + ES256/JWKS OAuth, `emailVerifiedAt`/`hasPassword`/`authMethods`, `allowedBaseUrls`, `returnTo`, and `passwordEnabled`/`passwordMinLength`.
- **AI Skill & Docs**: Added the **Modern Passwordless + Social-First Auth UX Standard** and `useAuthFlow` reference in `skills/backant/references/auth-and-email.md` and `references/sdks.md`.

## [0.7.45] - 2026-12-31

### Performance
- Lazy-loaded CLI command modules in `src/index.ts` so invocations load only the active command instead of all 30 commands up front (`backant --version` `847ms` -> `124ms`).
- Lazy-loaded `typescript` inside `view-scanner.ts` and added `mtimeMs + size` caches (`.bestudio/view-cache.json`, `.bestudio/lib-stat-cache.json`), cutting warm `backant validate` from `1.29s` to `0.70s` and `backant push` on 300+ unit projects to `0.99s` (`1.63s` wall-clock).

## [0.7.44] - 2026-12-30

### Fixed
- `backant export` (`src/lib/ai.ts`) now forwards `thinking` levels across Gemini 2.5/3 (`thinkingConfig`), Anthropic (`thinking.budget_tokens`), Qwen (`enable_thinking`), OpenRouter (`reasoning: { effort }`), and OpenAI `o`-series/`gpt-5*` (`reasoning_effort`), with deterministic HTTP `400` mandatory-reasoning downgrade (`none` -> `minimal` -> `low`) instead of dropping `thinking: "none"` to unbounded default thinking.

## [0.7.43] - 2026-12-30

### Added
- Persisted content-addressed AST security & dependency-closure bundle parity cache (`.bestudio/ast-cache.json`) across CLI invocations so single-file edits in 300+ unit projects skip redundant `ts.createSourceFile` and `esbuild` passes on untouched units.

## [0.7.42] - 2026-12-30

### Added
- `backant push` performs a live preflight domain-hash handshake (`GET /system/snapshot/status`) against the target server before uploading: unchanged deployments complete as a live-verified no-op in `<0.15s` without uploading multi-MB snapshots, while modified deployments upload only the changed domains with `Content-Encoding: gzip` compression and full remote-drift conflict detection across all 10 domains (including `lib`, `views`, and `flows`).
- `backant validate` persists incremental TypeScript build state (`.bestudio/tsbuildinfo.json`) and content-addressed validation tree fingerprints (`.bestudio/validate-cache.json`) alongside single-pass multi-entry `esbuild` bundle parity checks, cutting repeat and single-file-edit validations on large 300+ unit projects from `~11s` to `~0.03s–1.1s`.

### Fixed
- Persisted `lib`, `views`, `flows`, `services`, `assets`, and `applicationAuth` hashes in `.bestudio/targets.json` and `.bestudio/snapshot.json` across `push` and `pull`, surfaced `lib` and `views` conflicts/errors in `backant push`, unified CLI and Backend onto a single SHA-256-verified canonical hash core, and avoided touching `mtime` on already-canonical `route.json`, `model.json`, and `.bestudio/backant.d.ts` files.

## [0.7.41] - 2026-12-26

### Fixed
- Custom `.tsx` views no longer open blank: their security policy now allows their own compiled component.

### Changed
- The agent skill lists the props a `.tsx` view gets, and says that a caller without login cannot answer a step with a custom `assignee`.

## [0.7.40] - 2026-12-26

### Added
- Bundled `skills/backant/references/sdks.md` (`backant skill show --ref sdks` and MCP `backant_skill_read({ reference: "sdks" })`) covering `@backant-app/chat-sdk`, `@backant-app/live-sdk`, `@backant-app/auth-sdk`, and `@backant-app/flow-sdk`.
- Documented all 4 official SDKs and missing CLI commands (`backant ui`, `types`, `use`, `projects`, `status`, `whoami`, `report`) in `README.md`.

## [0.7.39] - 2026-12-26

### Changed
- The agent skill explains who can answer a human step through a run link, and when a custom view needs its own approve and reject buttons.

## [0.7.38] - 2026-12-25

### Added
- Types cover `ctx.flows.run`, `cancel` and `continue` for following and steering one run from code.
- `backant flows batches list --before <batchId>` shows older batches.

## [0.7.37] - 2026-12-25

### Added
- `backant flows run --dry-run` shows which steps a start would keep and run and what they cost, without starting it. Types cover `ctx.flows.preview`.
- `backant flows run --keep <steps>` keeps finished steps although something changed, and `--max-cost <usd>` pauses a run before its AI calls cost more. `backant flows runs resume --max-cost <usd>` raises the limit. Types cover `reuse`, `keep` and `maxCostUsd`.
- `backant validate` checks `maxCostUsd` in `flow.json`; `backant export` stops with a clear message when a flow uses it.

## [0.7.36] - 2026-12-25

### Added
- `backant flows batches start|list|get|cancel|retry-failed` manage many runs of a flow as one batch. Types cover `ctx.flows.batch`, `cancelBatch` and `retryFailed`.
- `backant flows runs replay --failed-items` runs only the loop items again that failed and went on through `onError`.

## [0.7.35] - 2026-12-25

### Added
- `backant flows run --only`, `--from` and `--to` run part of a flow; the other steps are recorded as skipped. Types cover the same options on `ctx.flows.start` and `ctx.flows.startMany`.
- `backant validate` checks `onUncertainAiCall` in `flow.json`.
- `backant export` stops with a clear message when a flow uses `onUncertainAiCall: "stop"`, which exported code does not support yet.

### Fixed
- `backant flows run` prints which run is active instead of failing when the flow's singleton rule keeps an earlier run.

## [0.7.34] - 2026-12-25

### Added
- `backant validate` checks the flow start rules `singleton`, `concurrency` and `queuedVersion` in `flow.json`.
- Generated types and the `backant` agent skill cover `ctx.flows.start` and `ctx.flows.startMany`.

### Changed
- `backant export` stops with a clear message when a project uses `singleton`, `concurrency` or `ctx.flows`, which exported code does not support yet.

## [0.7.33] - 2026-12-25

### Fixed
- `backant validate` accepts `config.ts` files that export runtime settings (`secrets`, `secretBindings`, `egress`, `authorization`, `timeoutMs`) as plain values.
- `backant validate` reports a subflow `inputMapping` that has no effect because `ctxPolicy` is not `"subset"`.

## [0.7.32] - 2026-12-25

### Added
- `backant export` supports Google Cloud Text-to-Speech (`google-tts/wavenet`, `google-tts/chirp3-hd`, `google-tts/standard`, `google-tts/neural2`, `google-tts/studio`) through a standalone `src/lib/google-tts.ts`.
- The `backant` agent skill documents the Google Cloud TTS models, voices, and `GOOGLE_TTS_API_KEY`.

## [0.7.31] - 2026-12-25

### Added
- `backant export` supports Amazon Polly speech (`polly/standard`, `polly/neural`, `polly/generative`, `polly/long-form`) through a standalone `src/lib/polly.ts`.
- The `backant` agent skill documents Polly models, voices, and the `POLLY_*` secrets.

### Fixed
- Exported projects now call the ElevenLabs API for `elevenlabs/*` speech instead of sending an OpenAI-shaped request that always failed.

## [0.7.30] - 2026-12-24

### Added
- **Keep finished Flow steps while the rest changes**:
  - `backant flows run --continue` keeps the still-valid steps of an earlier run with the same input and runs only what changed, failed, or follows. It never turns into a full run on its own.
  - `backant flows run --fork-run <runId>` no longer needs `--from-node`; the steps that must run again are picked automatically.
  - `backant_flows_run` (MCP) accepts `reuse: "continue" | "fresh"`.

### Changed
- In `dev`, `backant flows run` no longer silently repeats paid or slow steps that an earlier run with the same input already finished. It starts nothing, returns `started: false` with exit code `3`, and prints the commands to continue or to start over (`--fresh`). `staging` and `prod` runs start as before.
- `backant flows runs replay` stops with `FLOW_STRUCTURE_CHANGED` when the flow's steps or connections changed after the run, instead of executing the old version. Pass `--old-graph` to replay the old version anyway.
- Updated the `backant` agent skill with this workflow, live view previews, SHA-256 upload deduplication, and Flow `===` / `!==` conditions.

## [0.7.29] - 2026-12-21

### Added
- **Interactive Flow Studio Workbench, `generateImage`, Sandboxed `views/` & `backant flows` CLI/MCP**:
  - Added `backant flows` command group (`list`, `run`, `--fork-run`, `eval-export`, `runs list/get/replay/select-attempt/resume/cancel`) and matching `backant_flow_*` MCP tools.
  - Added `views/*.html` and `views/*.tsx` scanner/compiler (`importmap` + strict CSP) with `backant push` / `backant pull` / `backant validate` support.
  - Added `ctx.services.ai.generateImage` and upgraded `HumanNode` (`inputMapping`, `decisionSchema`, wildcard `"studio"` assignee) in `backant export` and `backant` agent skill docs.

## [0.7.28] - 2026-12-21

### Added
- **Unified AI Transcription (`ctx.services.ai.transcribe`), Multi-Turn `thoughtSignature` Fidelity & Dataset Evaluation (`backant ai eval`)**:
  - Added `backant ai eval --dataset <file.jsonl|file.json> --models <m1,m2,...>` (and `backant_ai_eval` in `backant mcp`) for dataset-driven regression testing with JSON Schema validation, deterministic assertions (`contains`, `notContains`, `regex`, `equals`), optional LLM-as-judge rubric scoring, latency/cost summaries, and `--min-pass-rate` CI gating.
  - Updated `backant types` (`.bestudio/backant.d.ts`) and `backant export` (`src/lib/ai.ts`) with `ctx.services.ai.transcribe(...)` (`groq/*`, `openai/*`, `gemini/*` fallback, R2 `{ assetId }` & base64 inputs, domain vocabulary `prompt`, `timestamps`) and multi-turn `toolCallId` + Gemini thinking `thoughtSignature` preservation.

## [0.7.27] - 2026-12-21

### Added
- **Flow Error Recovery (`onError`), Scheduled Cron & Webhook Triggers Export Parity**:
  - Compiled `onError` branches on `action`, `retry`, and `subflow` nodes to idiomatic `try { ... } catch (__err) { ... }` TypeScript blocks in `backant export`.
  - Emitted `registerScheduledFlows` (BullMQ `upsertJobScheduler`) and `createFlowWebhookRouter` (Express webhook ingress with timing-safe secret check) in `src/flows/index.ts`.
  - Updated `backant` agent skill docs for `onError`, `triggerType: "schedule" | "webhook"`, and connector templates.

## [0.7.26] - 2026-12-21

### Added
- **Non-Prod Agent Test Sessions (`backant auth token` & `backant_call_endpoint` `asUser`)**:
  - Added `backant auth token [--user <email-or-id>] --env dev|staging` to mint a short-lived (15m) application session token using platform developer credentials (strictly blocked in `prod`).
  - Added `asUser` (`"auto"` or email/userId) to `backant_call_endpoint` in `backant mcp` so AI coding agents can test auth-protected `dev` routes and flows end-to-end without manual browser clicks.

## [0.7.25] - 2026-12-21

### Added
- **AI Model Compare & AI Logs (CLI + MCP)**:
  - `backant ai compare --run-id <runId> --span-id <spanId> --models <m1,m2,...>` replays a recorded FlowRun `AICallSpan` against multiple models in parallel (side-effect-free) and compares latency, token usage, cache hits, USD cost, and JSON Schema validity.
  - `backant logs ai [--since 24h] [--errors] [--model <filter>]` inspects AI model calls, token usage, cache hits, and USD costs from execution logs.
  - Added `backant_ai_compare` and `backant_logs_ai` tools to `backant mcp`.

## [0.7.24] - 2026-12-21

### Added
- **Unified AI Runtime (`ctx.services.ai`), `ctx.step`, & Standalone AI Exporter**:
  - `backant types` now generates full TypeScript declarations for `ctx.services.ai` (`generateText`, `generateObject` with compile-time `InferJsonSchema<TSchema>`, `streamText`, sectioned pop-free `speech`, `embed`, multimodal `{ assetId }` parts, `fallback`, and `cache`) and sub-node `ctx.step(name, fn)`.
  - `backant export` now emits standalone `src/lib/ai.ts` (`createAiAdapter` with provider routing, cost calculation, Redis/in-memory prompt cache hashing, `generateObject` JSON Schema repair, and sectioned PCM16 raised-cosine fade + silence speech stitching).
  - Updated `skills/backant/` agent instructions with `ctx.services.ai.*`, `ctx.step`, and Studio Workflows AI X-Ray & Replay-with-Override workflows.

## [0.7.23] - 2026-12-20

### Added
- **Flow Concurrency & Rate-Limit Validation/Export + Replay Parity**:
  - `backant validate` now validates `maxConcurrency` and `rateLimit` (`{ maxRequests, perMs }`) on `loop` and `parallel` nodes with full backend parity.
  - `backant export` now emits `runWithConcurrencyAndPacing`, lexically isolated `loop`/`parallel` iteration scopes, and `POST /flows/runs/:runId/replay` in standalone `src/lib/flow-engine.ts`.
  - Synced `skills/backant/` documentation for step-level Flow replay, `loop`/`parallel` concurrency & rate-limit policies, and execution waterfall spans.

## [0.7.22] - 2026-12-20

### Added
- **User ID Remapping (`--map-user`, `--no-auto-map-users`)**:
  - `backant data clone` now defaults `autoMapUsers: true`, automatically remapping `prod` user IDs (e.g. `ownerUserId`) to matching-email `dev` accounts when `users: preserve` is active, and supports explicit `--map-user <fromId>=<toId>`.

### Fixed
- **Content `name` Display in `backant data list/query`**:
  - Removed bare `name` from `isSensitiveField()` in `data-exploration` so `Workspace.name`, `Course.name`, and `Topic.name` are no longer displayed as `[REDACTED]`.

## [0.7.21] - 2026-12-20

### Fixed
- **`backant data clone` Asset Flag Handling (`--no-assets`)**:
  - Fixed `TypeError: options.assets.split is not a function` when running `backant data clone` with assets enabled (Commander's `--no-assets` sets `options.assets = true` by default).

## [0.7.20] - 2026-12-20

### Added
- **`backant data clone` & Extended `backant data sync`**:
  - Added `backant data clone` (defaults `--from prod --to dev --mode replace --users preserve --anonymize`) and extended `backant data sync` with `--where`, `--exclude-models`, `--include-related`, `--anonymize` / `--no-anonymize`, `--anonymize-fields`, `--users <preserve|anonymize|sync>`, `--async` job polling, and two-step backend `--approval-token` / exit code `3` handshake.

## [0.7.19] - 2026-12-20

### Fixed
- Synced `package-lock.json` (`@backant-app/sandbox-compiler@0.1.1`) for clean `npm ci` release builds.

## [0.7.18] - 2026-12-20

### Added
- **`backant auth user-delete <userId>` & Standalone `DELETE /auth/me`**:
  - Added `backant auth user-delete <userId>` to permanently delete an application user, their sessions, auth challenges, and organization memberships.
  - Added `DELETE /auth/me` to the exported standalone Express auth router for 1-to-1 parity with the Backant runtime.
- **`backant push --skip-validate`**:
  - Added `--skip-validate` flag to `backant push` to skip the redundant second local `validateProject()` pass when `backant validate` was already run.

### Changed
- **Parallel Sandbox Validation (`backant validate`)**:
  - Updated `runBundleParityChecks` to compile units with bounded concurrency (`6`) via `@backant-app/sandbox-compiler` (`^0.1.1`, which also memoizes `lib/` AST security/import inspection) while preserving deterministic warning/error ordering.

## [0.7.17] - 2026-12-15

### Added
- **Environment Data & Asset Sync (`backant data sync`)**:
  - Added `backant data sync --from <env> --to <env> --models <names>` (with `--all-models`, `--assets`, `--all-assets`, `--no-assets`, `--mode upsert|insert_missing|replace`, and `--dry-run`) to copy seed/content records and referenced `asset-*` files across environments with automatic asset ID remapping.
- **Expanded Runtime & Deploy Pitfall Checks (`backant validate` & `SKILL.md`)**:
  - Extended `checkRuntimePitfalls()` to routes, jobs, and flow action nodes: catches `{ _id: ... }` query filters as errors and warns on persisting `ctx.assets.getSignedUrl()` URLs in DB models, hardcoded `localhost` / `/envs/dev/assets/` URLs, and `process.env.*` usage inside sandboxed code.
  - Added the **Common Pitfalls (Avoid These)** checklist to `skills/backant/SKILL.md` and `references/storage.md`.

## [0.7.16] - 2026-12-15

### Fixed
- **Generated `tsconfig.json` & `backant.d.ts` Polish**:
  - Excluded `**/*.test.ts` and `**/*.spec.ts` from generated `tsconfig.json` so Node test files do not require `@types/node` during `backant validate`.
  - Declared ambient `Buffer` / `process` in `.bestudio/backant.d.ts` and fixed `ctx.assets.delete()` return type (`Promise<boolean>`).

## [0.7.15] - 2026-12-15

### Added
- **Typed `BackantContext` Generation (`backant types` & `.bestudio/backant.d.ts`)**:
  - `backant init`, `backant pull`, `backant validate`, and the new `backant types` command generate `.bestudio/backant.d.ts` (and `tsconfig.json` if missing) from `models/*/model.json` and `jobs/*/job.json`, typing `ctx.models`, `ctx.assets`, `ctx.services`, `ctx.jobs`, and `ctx.req`.
  - `backant validate` now runs programmatic TypeScript checking (`typescript` compiler API) plus static pitfall guards catching `_id` on model results, `expiresIn` instead of `expiresInSeconds`, and `.signedUrl` instead of `.url` on `ctx.assets.getSignedUrl`.
  - Updated `skills/backant/references/project-definitions.md` to explicitly document `id` vs `_id`, `id` vs `assetId`, and `getSignedUrl` contracts.

## [0.7.14] - 2026-12-15

### Added
- **PDF Page Assembly, Entry-Based Archive, Order-Preserving XML & Office → PDF (`backant export` & AI Skills)**:
  - Added `backant export` parity for `ctx.services.pdf.{merge, replacePages, deletePages, reorderPages}`, `ctx.services.archive.{listEntries, readEntry, patchEntries}` (`yauzl`/`yazl`), `ctx.services.xml.{parse, stringify}` (`fast-xml-parser` with `preserveOrder: true`), and `ctx.services.office.convert` (`office-sidecar` + `OFFICE_URL`).
  - Updated bundled AI coding agent skills (`skills/backant/SKILL.md`, `references/storage.md`, `references/project-definitions.md`).

## [0.7.13] - 2026-12-15

### Added
- **Out-of-the-Box Google OAuth & Multi-Origin Redirects**: Added `backant auth oauth enable|disable` (with `--allowed-redirect-urls` for preview + prod origins and zero-config managed Google OAuth by default).
- **Zero-Friction BYOP Email & Multi-Key Secret Flow**: `backant auth email configure` and `backant push` automatically check required provider/OAuth secrets, print a single `/connect/secret?...&keys=...` link, and wait for browser confirmation; added `backant auth email test` for live delivery verification.

## [0.7.12] - 2026-12-14

### Improved
- **`backant secrets --help` & `ensure` Discoverability**: Added clear descriptions to all `secrets` subcommands (`list`, `set`, `link`, `ensure`, `unset`), documented `backant secrets ensure <KEY> --env <env>` as the recommended interactive/agent workflow in `--help` and `secrets list` output, and updated BYOP email setup guidance in `backant auth email configure` to recommend `secrets ensure`.

## [0.7.11] - 2026-12-13

### Added
- **Expanded MCP Server (`backant mcp`)**: Added `backant_logs_list`, `backant_logs_get`, `backant_call_endpoint`, and `backant_inspect_project` so MCP-connected agents can inspect project resources, invoke live runtime routes, capture `traceId`s, and debug full execution traces (including redacted `dev` request/response bodies).

## [0.7.10] - 2026-12-13

### Changed
- **`backant logs get <executionId>`**: Preserves redacted `request.body` and `response.body` returned for `dev` execution logs while keeping `backant logs list` body-free and redacting sensitive keys.

## [0.7.9] - 2026-12-13

### Fixed
- **NPM Clean Install (`@backant-app/sandbox-compiler@^0.1.0`)**: Replaced `file:vendor/...` dependency with published `@backant-app/sandbox-compiler@^0.1.0` so `npm install -g backant-cli@latest` installs cleanly across all platforms without `ENOENT`.

## [0.7.8] - 2026-12-13

### Fixed
- **NPM Tarball Packaging**: Included `vendor/` (`vendor/backant-app-sandbox-compiler-0.1.0.tgz`) in `package.json` `"files"` and enforced `file:` dependency tarball presence in `check:package` so `npm install -g backant-cli@latest` installs cleanly without `ENOENT`.

## [0.7.7] - 2026-12-13

### Fixed
- **`backant storage migrate` & `list` Filters**: Added `--created-by` (e.g. `--created-by __anonymous__`) and `--from-visibility` filters, made `--from` optional when `--created-by`, `--from-visibility`, or `--asset-ids` is provided, and exposed `tenantId` in `backant storage list --json` output.

## [0.7.6] - 2026-12-13

### Added
- **`backant storage migrate`**: Added `backant storage migrate --from __public__ --to <tenantId> [--visibility public|private] [--dry-run]` to safely migrate legacy `__public__` assets to a real user tenant or `public` visibility.
- **Updated PDF & Storage Skill References**: Documented `ctx.services.pdf.render` `32 MB` body limit / `60s` timeout and `ctx.services.pdf.parse` `includeOutline: true` support.

## [0.7.5] - 2026-12-13

### Added
- **Built-in PDF Parsing & Page Rendering (`ctx.services.pdf.{parse, renderPage}`) Parity (`backant export` & AI Agent Skills)**:
  - `backant export` now detects `ctx.services.pdf.{parse, renderPage}` (`usesPdfParser`) independently of Gotenberg (`usesPdf`), emits `src/lib/pdf-parser.ts`, adds the `pdf-parser` sidecar service to `docker-compose.yml` + `PDF_PARSER_URL` to `.env.example`, and merges `parse`/`renderPage` onto `ctx.services.pdf` when both are used.
  - Updated bundled AI coding agent skills (`skills/backant/SKILL.md`, `skills/backant/references/storage.md`, `skills/backant/references/project-definitions.md`) with `ctx.services.pdf.parse` and `ctx.services.pdf.renderPage` contracts and error codes.

## [0.7.4] - 2026-12-12

### Added
- **Automatic Project-Local Skill Sync (`backant upgrade` & Project Commands)**:
  - `backant upgrade` and project-scoped CLI commands now automatically update unmodified Backant-managed project skills (`.agents/skills/backant`, `.claude/skills/backant`) when their installed version differs from the running CLI version, while preserving user-modified files and skipping `--json`, `mcp`, `skill`, `init`, and `validate`.

## [0.7.3] - 2026-12-12

### Added
- **Built-in Image Processing (`ctx.services.image.{transform, probe}`) & Direct-to-Bucket PDF (`saveAsAsset`, `files`) Parity (`backant export` & AI Agent Skills)**:
  - `backant export` now detects `ctx.services.image.{transform, probe}` separately from `ctx.services.image.generate` (`usesImageTransform`) and emits standalone `src/lib/image.ts` with `sharp` in `package.json`, plus `files` and `saveAsAsset` support in `src/lib/pdf.ts`.
  - Updated bundled AI coding agent skills (`skills/backant/SKILL.md`, `skills/backant/references/storage.md`, `skills/backant/references/project-definitions.md`) with `ctx.services.image.{transform, probe}` and `ctx.services.pdf.render` `{ files, saveAsAsset }` guidance.

## [0.7.2] - 2026-12-12

### Added
- **End-to-End HTTP Streaming (`Response` / `ReadableStream` / SSE) Parity (`backant export` & AI Agent Skills)**:
  - `backant export` now supports Web-standard `Response` and `ReadableStream` returns in exported Express route handlers (`Readable.fromWeb`, `X-Accel-Buffering: no`, SSE `: ok\n\n` flush, and client-disconnect `ctx.signal` abort).
  - Updated bundled AI coding agent skills (`skills/backant/SKILL.md`, `skills/backant/references/project-definitions.md`) to document HTTP Route streaming and real-time `fetch().body` streaming.
- **Durable At-Least-Once Flow Execution Engine Parity (`backant export` & AI Agent Skills)**:
  - Standalone `backant export` now emits `src/lib/flow-engine.ts` with 1:1 MongoDB + BullMQ durable Flow parity (`flow_runs`, `flow_node_runs`, transactional `flow_outbox`, `flow-execution-queue` worker, monotonic `fencingToken` leases, retry-stable `ctx.idempotencyKey`, colon-free BullMQ job IDs, reconciler, and `/flows/runs/:runId` status/cancel/resume endpoints).
  - Updated bundled AI coding agent skills (`skills/backant/SKILL.md`, `skills/backant/references/project-definitions.md`) and `README.md` for decoupled `202 Accepted` Flow triggers, wait-excluded `flowDeadlineMs` (`2h`) vs per-node `timeoutMs` (`5m` default), and binary/base64 `ctx.assets.create` payloads.

## [0.7.1] - 2026-12-06

### Added
- Updated bundled AI coding agent skills (`skills/backant/SKILL.md`, `skills/backant/references/project-definitions.md`) for multi-tenant traffic isolation (`(serverId, ip)` rate-limit buckets, `X-Backant-Limit-Scope`, `Retry-After`) and reserved interactive HTTP/Flow `studio-runner` slots (`RUNNER_MAX_JOB_CHILDREN = 2`).

## [0.7.0] - 2026-12-06

### Added
- **Zero-Friction, Self-Verifying Standalone Backend Export (`backant export`) — *"Build with Backant. Own your backend."***:
  - Deterministically compiles any Contract v2 (`schemaVersion: 2`) project into a standalone **Express + TypeScript + MongoDB + Zod + Docker Compose** repository with **zero Backant runtime dependencies**.
  - Full standalone runtime parity for every used capability: Models & Zod CRUD with per-request `modelAccess` tenant isolation & immutable ownership guards, Application Auth (JWT + scrypt + RBAC/wildcards + TOTP MFA/recovery codes + Google/GitHub OAuth + magic-link/password-reset + Organizations), Live Query SSE (`/api/live-query/*` with heartbeat, dedup, tenant isolation, disconnect/reconnect), all 10 Flow DAG node types, BullMQ + Redis background jobs, S3/Cloudflare R2 storage (`@aws-sdk/client-s3` with AWS SDK v3.729+ R2/MinIO/SeaweedFS checksum compatibility), Gotenberg HTML→PDF, OpenAI/Groq LLM, Whisper STT, TTS, Image, Resend/SMTP Email, CSV/JSON, Audio Alignment, and Chromium + FFmpeg Canvas Video Render Worker (`Dockerfile.video-worker`).
  - Automatically omits unused dependencies, protects non-empty output directories unless `--force` is passed, never leaks secret values into `.env.example`, and self-verifies dependency isolation, `npm install`, `tsc`, and generated behavioral smoke tests.
- Updated bundled AI coding agent skills (`skills/backant/SKILL.md`, `skills/backant/global-entrypoint.md`) and `README.md` with `backant export` guidance.

## [0.6.0] - 2026-12-06

### Added
- Platform milestone alignment for Backant's live **Zero-Trust Execution Plane** (`studio-runner` under Google `gVisor runsc`, `vm2` permanently removed): updated bundled AI coding agent skills (`SKILL.md`, `global-entrypoint.md`, `references/project-definitions.md`) with uniform Web-standard globals (`Headers`, `Request`, `Response`, `Blob`, `File`, `FormData`, `URL`, `URLSearchParams`, `TextEncoder`/`TextDecoder`, `AbortController`, `crypto.randomUUID()`, `crypto.subtle`), static AST `config.ts` manifests, Tier-1 Host-side `"$secret:KEY"` header injection (`secretBindings`), DNS-pinned SSRF/stream-capped Egress Guard, pre-operation Host quotas (`200` DB / `30` HTTP / `10` Job), and 11-method `ModelQueryPolicy` + PCRE2/RE2 safe-regex boundaries.
- Added `retired-vm2-sandbox` documentation hygiene gate (`npm run check:docs`) to prevent stale `vm2` / `NodeVM` references in agent skills.
- Added standalone OIDC Official MCP Registry publisher workflow (`publish-mcp-registry.yml`).

## [0.5.25] - 2026-12-06

### Fixed
- Wait for npm registry `mcpName` propagation before running `mcp-publisher publish` in GitHub Actions OIDC workflow.

## [0.5.24] - 2026-12-06

### Added
- Automated Official MCP Registry (`io.github.backant-app/backant-cli`) publishing via GitHub Actions OIDC on every `v*` CLI release.

## [0.5.23] - 2026-12-06

### Added
- Official MCP Registry (`server.json` + `mcpName` in `package.json`), Smithery (`smithery.yaml`), and Glama (`glama.json`) manifests plus enriched npm discovery keywords for `backant-cli`.

## [0.5.22] - 2026-12-06

### Added
- Built-in Model Context Protocol (MCP) stdio server (`backant mcp`) exposing `backant_overview`, `backant_validate`, `backant_snapshot`, `backant_skill_read`, `backant_inspect_models`, and `backant_data_query` using local CLI OAuth/Keychain credentials.
- Single-command live database export (`backant data export --out <dir>`) writing standard NDJSON files per model plus `manifest.json` (with automatic sensitive-field redaction by default, or `--include-sensitive` for full backups).
- Repository governance files: `LICENSE` (MIT), `SECURITY.md`, and `CHANGELOG.md`.

### Fixed
- Fixed `@backant-app/auth-sdk` quickstart import in `README.md` (`createAuthSDK`), fixed broken code fence, and unified README language to English.

## [0.5.21] - 2026-12-05

### Added
- Contract v2 (`schemaVersion: 2`) symmetric pure handler validation (`ctx.req`, `ctx.models`, `ctx.services`, `ctx.assets`, `ctx.jobs`, `ctx.secrets`, `ctx.json()`, `ctx.error()`) and `backant migrate` codemod.
- Strict acyclic Flow DAG validation (`[FLOW-DAG-001]`).
- Built-in HTML-to-PDF rendering documentation (`ctx.services.pdf.render`) in bundled AI agent skills (`skills/backant/references/storage.md`).
- Unified Action (`60s` default / `90s` max) and Job (`300s` default / `600s` max) `AbortSignal` deadline documentation and hygiene checks.

## [0.5.20] - 2026-12-05

### Changed
- **Breaking (`schemaVersion: 2`)**: Introduced Contract v2 symmetric `(ctx)` action/flow/job handler contract, `backant migrate` AST codemod (converting legacy `this.*`, optional-chained `req`, and helper calls), `[MIGRATE-V2-*]` and `[FLOW-DAG-001]` validator diagnostics, and `backant upgrade` breaking-change notices.

## [0.5.19] - 2026-12-05

### Added
- Documented unified `AbortSignal` Action (`60s`/`90s`) and Job (`300s`/`600s`) deadline budgets, `413` upload limits, and `ctx.jobs.run` background delegation rules in bundled skills.
- Added automated `npm run check:docs` hygiene gate and cleaned up legacy brand terminology.

## [0.5.18] - 2026-12-05

### Added
- Documented `backant logs list --trace`, `--errors` (`status >= 500`), and `httpCalls` `errorCode` / `errorCause` diagnostics across CLI help and agent skills.

## [0.5.17] - 2026-12-05

### Added
- Added `--trace <traceId>` correlation filter to `backant logs list`.

## [0.5.16] - 2026-12-05

### Fixed
- Clarified authenticated (`auth.storage.*`) vs unauthenticated Action presign storage upload rules in bundled skills and recognized `ctx.assets.getBuffer` / `completeUpload` in `backant validate`.

## [0.5.15] - 2026-12-05

### Added
- Documented multipart `req.files` uploads, `ctx.assets.getBuffer` / `completeUpload`, and built-in Whisper speech-to-text (`ctx.services.stt.transcribe`) in bundled agent skills.

## [0.5.14] - 2026-12-04

### Added
- Added `backant use` project/environment target switcher and exposed `activeTarget` / `activeEnv` in `backant overview --json`.

## [0.5.13] - 2026-12-04

### Added
- Documented runtime Vault secret reading inside Action handlers in bundled agent skills.

## [0.5.12] - 2026-12-04

### Added
- Added `--alias` support to `backant secrets link`, displayed Vault linkage source in `backant secrets list`, documented Account Vault CLI workflows in `README.md`, and aligned package metadata with the `backant-app` GitHub organization.

## [0.5.11] - 2026-12-04

### Changed
- Pointed `backant secrets ensure` human-in-the-loop browser deep-links to the focused `/connect/secret` page.

## [0.5.10] - 2026-12-04

### Fixed
- Fixed Account Vault deep-link URLs to target `app.backant.app` directly and updated skill guidance to forbid URL guessing.

## [0.5.9] - 2026-12-04

### Changed
- Migrated bundled AI coding agent skill directory to `skills/backant` and added first-class `backant.config.json` project configuration support.

## [0.5.8] - 2026-12-04

### Added
- Added `backant secrets ensure` and `backant secrets link` commands for Account Vault secret management and updated bundled AI agent skills.

## [0.5.7] - 2026-12-04

### Changed
- Enabled CLI update availability notices during non-TTY AI coding agent invocations.

## [0.5.6] - 2026-12-04

### Added
- Documented Models and Actions runtime APIs in bundled skill references and added sandbox import validation to `backant validate`.

## [0.5.5] - 2026-12-03

### Added
- Registered `--ref storage` in `backant skill show` and wired storage references into global and project skill entrypoints.

## [0.5.4] - 2026-12-03

### Added
- Added `backant storage` and `backant admin storage` commands for Cloudflare R2 presigned and multipart uploads along with the storage AI skill reference.

## [0.5.3] - 2026-12-03

### Added
- Added `backant init --template saas`, `--link` remote project linking, `backant dev` file-watch auto-push mode, and SaaS-first onboarding skill guidance.

## [0.5.2] - 2026-12-03

### Added
- Automatically run `backant skill sync --global` after `backant upgrade` so local AI coding agents stay aligned with the installed CLI version.

## [0.5.1] - 2026-12-03

### Added
- Automatic 5xx API and fatal CLI crash reporting, manual `backant report` feedback submission, and `backant admin reports` triage commands.

## [0.5.0] - 2026-12-02

### Added
- Global AI coding agent skill installer (`backant skill sync --global`) for Claude Code, Cursor, Antigravity, and Codex, plus `aiAgents` status reporting in `backant overview` and `backant status`.

## [0.4.0] - 2026-12-02

### Added
- Unified CLI engine featuring OAuth 2.1 + PKCE (`S256`) browser sign-in, macOS Keychain multi-account credential storage, per-project pinned account locks (`.bestudio/targets.json`), and `backant overview --json` for Backant Desktop.

## [0.3.0] - 2026-12-02

### Added
- Added `backant whoami`, `backant status`, local web Control Center (`backant ui`), background npm update notifier, `backant upgrade`, and per-target remote links.

## [0.2.0] - 2026-12-02

### Added
- Added `--staging` target support across CLI commands, customer SES/BYOP email configuration, `applicationAuth` sync in `backant pull`, `backant auth events`, and `backant admin` organization commands.

## [0.1.0] - 2026-11-29

### Added
- Initial public `backant-cli` package and `backant` executable (`init`, `validate`, `snapshot`, `push`, `pull`, `format`, `logs`, `data`, Application Auth management commands, and bundled AI agent skill templates).
