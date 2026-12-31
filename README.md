# Backant CLI (`backant-cli`)

> **Any coding agent. Any frontend. One backend standard.**
> **Build with Backant. Own your backend.**

The official CLI for building, validating, deploying, and managing **Backant** backends — designed for human engineers and AI coding agents (Claude Code, Cursor, Antigravity, Codex).

- **Website:** https://backant.app
- **Documentation:** https://backant.app/docs/
- **AI Discovery Map:** https://backant.app/llms.txt · https://backant.app/llms-full.txt
- **OpenAPI 3.1 Spec:** https://backant.app/openapi.json
- **Security Policy:** https://backant.app/docs/security.html

## Requirements

- Node.js v20+

## Quick Install

```bash
npm install -g backant-cli
backant --version
```

## 5-Minute SaaS & AI Agent Quickstart

```bash
# 1. Sign in to Backant Cloud (OAuth 2.1 + PKCE, stored in macOS Keychain / credential store)
backant login

# 2. Install the global Backant AI skill for Claude Code, Cursor, Antigravity & Codex
backant skill sync --global

# 3. Scaffold a Contract v2 SaaS starter backend (Task model + CRUD routes) and link to Cloud
backant init my-saas-backend --template saas --link
cd my-saas-backend

# 4. Watch files, auto-validate, and push to dev on save
backant dev

# 5. Deploy to production when ready
backant push --env prod
```

## Frontend & Full-Stack SDKs

See the full [Official SDKs Guide](https://backant.app/docs/sdks.html):

```bash
npm install @backant-app/auth-sdk @backant-app/live-sdk @backant-app/chat-sdk @backant-app/flow-sdk
```

- **`@backant-app/auth-sdk`** — Application auth, MFA, OAuth, organizations, and R2 `auth.storage.*` uploads.
- **`@backant-app/live-sdk`** — Type-safe realtime SSE Live Queries (`useLive`) and `watchFlowRun`.
- **`@backant-app/chat-sdk`** — Headless tree/DAG AI chat (`useChat`), F5-safe resumable streams, HITL `suspend`/`artifact` tools, and `createChatEngine` (`@backant-app/chat-sdk/server`).
- **`@backant-app/flow-sdk`** — Read-only React Flow DAG debugger (`BackantFlowViewer`), traces, parameter inspector, and breakpoints.

```ts
import { createAuthSDK } from "@backant-app/auth-sdk";

export const auth = createAuthSDK({
  baseUrl: "https://api.backant.app",
  serverId: "<your-server-id>",
  env: "dev",
});
```

## Core Workflow

### Create & Validate a Project

```bash
# Minimal Contract v2 starter (schemaVersion: 2)
backant init my-backend

# SaaS starter (Task model + GET/POST /tasks routes) + link remote server
backant init my-saas --template saas --link

# Validate schemas, Contract v2 handler signatures, and strict acyclic Flow DAGs locally
backant validate
```

`backant init` scaffolds `backant.config.json`, `routes/`, `models/`, `jobs/`, `services/`, `assets/`, `AGENTS.md`, and local agent skill entrypoints under `.agents/skills/backant/` and `.claude/skills/backant/` without overwriting existing files.

### Watch & Auto-Push (`backant dev`)

```bash
backant dev              # watches project files, validates, and pushes to --env dev
backant dev --staging    # watches and pushes against staging stack
```

> `backant dev` intentionally blocks `--env prod`; use `backant push --env prod` explicitly for production deployments.

### AI Coding Agent Skills & Built-in MCP Server

```bash
backant skill sync --global              # install/update global skill for AI coding agents
backant skill sync                       # sync project-local AGENTS.md & skill entrypoints
backant skill show                       # print bundled SKILL.md
backant skill show --ref project-definitions
backant mcp                              # run built-in stdio MCP server (shares local Keychain auth)
```

Connect any MCP-compatible client (Claude Code, Cursor, Antigravity, Codex):

```json
{
  "mcpServers": {
    "backant": {
      "command": "npx",
      "args": ["-y", "backant-cli", "mcp"]
    }
  }
}
```

User-edited sections outside the managed markers are preserved unless `--force` is passed.

### Target Environments & Multi-Account Safety

```bash
backant login                            # Cloud / production target (https://api.backant.app)
backant login --staging                  # Staging stack (https://staging-api.backant.app)
backant login --local                    # Local backend stack
backant accounts list                    # Inspect stored accounts and active selection
```

- `--local` / `--staging` selects the **server target**.
- `--env <dev|staging|prod>` selects the **application environment** on that server.
- Cloud, staging, and local credentials are isolated, and projects pin their account in `.bestudio/targets.json`.

### Standalone Backend Export (`backant export`) — Build with Backant. Own your backend.

```bash
backant export                           # compile & self-verify standalone backend into ./standalone
backant export --out ./my-standalone     # custom output directory (protects existing files without --force)
backant export --json                    # machine-readable export & verification report
```

`backant export` deterministically compiles any Contract v2 (`schemaVersion: 2`) project into an idiomatic, self-contained **Express + TypeScript + MongoDB + Zod + Docker Compose** repository with **zero Backant runtime dependencies** and full standalone runtime parity:

- **Application Auth & RBAC:** JWT + scrypt, wildcard policies, per-request `modelAccess` tenant isolation, immutable ownership guards, TOTP MFA + recovery codes, Google/GitHub OAuth, magic-link & password-reset lifecycles, Organizations & invitations.
- **Realtime & Orchestration:** Live Query SSE (`/api/live-query/*`), Durable Flow DAG Engine (all 10 node types backed by MongoDB `flow_runs` / `flow_node_runs` / transactional `flow_outbox` + BullMQ `flow-execution-queue`, visual `onError` recovery branches, `schedule` cron & `webhook` triggers, fencing tokens, retry-stable `ctx.idempotencyKey`, declarative `loop`/`parallel` `maxConcurrency` & `rateLimit`, worker-releasing `delay`/`human` waits, and `/flows/runs/:runId` inspection/cancel/resume/replay), and BullMQ + Redis background jobs.
- **Storage, Media, AI & Services:** Unified AI, Speech & Transcription (`ctx.services.ai.{generateText, generateObject, streamText, speech, transcribe, embed}` with R2 `{ assetId }` multimodal, multi-turn `thoughtSignature` tool-call fidelity, context caching, model fallback, and `usage.costUsd`), S3/Cloudflare R2 (`@aws-sdk/client-s3`), Gotenberg HTML→PDF, PyMuPDF Parser, LibreOffice Convert, ZIP/XML Archive, Sharp Image, FFmpeg Media, OpenAI/Groq LLM, Whisper STT, TTS, Image, Resend/SMTP Email, CSV/JSON, Audio Alignment, and Chromium + FFmpeg Canvas Video Render Worker (`Dockerfile.video-worker`).
- **Self-Verifying:** Runs dependency isolation (`0` Backant deps), `npm install`, `tsc`, and generated behavioral smoke tests automatically before completing. Unused capabilities are omitted cleanly.

### Push, Pull, Format & Snapshot

```bash
backant push                             # live preflight handshake, incremental validate, and delta/gzip deploy (<0.1s no-op if unchanged)
backant push --env prod                  # deploy to production environment
backant push --env dev --skip-validate   # skip the second local validate after `backant validate`
backant pull [domain]                    # pull Studio changes back to Git (routes|actions|jobs|models|flows|lib|views|applicationAuth)
backant format [domain]                  # format definitions into canonical Backant layout
backant snapshot --out snapshot.json     # compile a single-file JSON definition snapshot
```

### Secrets & Account Vault

Manage AES-256 encrypted environment secrets without leaking keys into shell history or `.env` files:

- `backant secrets ensure <KEY...> --env <dev|staging|prod> [--no-wait]`: Generates a single browser consent link (`app.backant.app/connect/secret`) if any requested secrets are missing and waits for confirmation.
- `backant auth email test [--to <email>] --env <dev|staging|prod>`: Sends a test email using the environment's configured BYOP provider and secrets.
- `backant auth email configure --provider resend --from <addr> --app-name "<App>" --allowed-base-urls <dev,prod> --email-otp --magic-link`: Configures BYOP email with branded HTML+text auth emails, multi-origin allowlisting, 6-digit Email OTP, and Magic Link sign-in.
- `backant auth oauth enable <google|apple|github> [--client-id <id>] [--team-id <id>] [--key-id <id>] [--redirect-base-url <url>]`: Enables Google/Apple OAuth (managed out-of-the-box when `--client-id` is omitted) or custom Google/Apple/GitHub OAuth.
- `backant secrets link <KEY> [--alias <label>] --env <env>`: Links a secret from your Account Vault to the target environment.
- `backant secrets list --env <env>`: Lists environment secrets and their source (`env` or `vault:<alias>`).
- `backant secrets set <KEY> --from-env <VAR> --env <env>`: Sets a secret from a local environment variable (CI/automation).
- `backant secrets unset <KEY> --env <env>`: Removes a secret or Account Vault link from an environment.

### Logs & Trace Correlation

- `backant logs list --since 24h --errors`: Lists uncaught errors and `5xx` responses.
- `backant logs list --trace <traceId>`: Looks up the execution log matching a client `traceId` (`tr_...`).
- `backant logs get <executionId>`: Inspects `httpCalls` (including network `errorCode` / `errorCause`), `dbOperations`, masked `consoleLogs`, and (in `dev`) redacted `request.body` / `response.body`.

## Command Reference

| Command | Description |
|---------|-------------|
| `backant init <name>` | Scaffold a new Contract v2 project (`schemaVersion: 2`) |
| `backant validate` | Validate models, Contract v2 handlers, and strict acyclic Flow DAGs |
| `backant migrate [--dry-run]` | Upgrade legacy Contract v1 (`schemaVersion: 1` / `(req, res)`) projects to Contract v2 | <!-- legacy-allow -->
| `backant login [--staging\|--local]` | Authenticate via OAuth 2.1 + PKCE |
| `backant accounts` | List, switch, rename, or log out of multiple accounts |
| `backant overview [--json]` | Report CLI state, accounts, local projects, remote servers, and active ports |
| `backant ui [--port 4111]` | Launch the local Backant Control Center web UI (`127.0.0.1`) |
| `backant projects` | List, scan, or remove locally registered Backant projects |
| `backant use` | Select the active project, server, or environment target |
| `backant status` / `backant whoami` | Print current authentication session and linked target details |
| `backant types` | Generate `.bestudio/backant.d.ts` and `tsconfig.json` from project models and jobs |
| `backant dev` | Watch local project files, validate, and push to `dev` on save |
| `backant push [options]` | Compile definition snapshot and deploy |
| `backant pull [domain]` | Synchronize Studio edits back into local Git files |
| `backant format [domain]` | Format project definitions into canonical Backant structure |
| `backant snapshot [--out <file>]` | Compile a single-file JSON definition snapshot |
| `backant export [--out <dir>]` | Deterministically compile & self-verify a standalone Express + TypeScript + MongoDB + Zod backend (zero Backant runtime deps) |
| `backant inspect` / `backant data` | Inspect live model schemas, query records, clone/sync models & assets across envs with PII anonymization (`backant data clone` / `sync`), and export NDJSON (`backant data export`) |
| `backant ai` | Compare recorded AI spans across models (`backant ai compare`) and run JSONL/JSON dataset regression & LLM-as-judge evaluations (`backant ai eval`) |
| `backant flows` | Manage & inspect durable Flow runs (`list`, `run` with `--continue` to keep finished steps or `--fresh` to start over, `run --fork-run`, `runs get/replay/select-attempt/resume/cancel`, `eval-export`) and `operatorUrl` handoffs |
| `backant mcp` | Run the built-in stdio MCP server (`backant_overview`, `backant_validate`, `backant_snapshot`, `backant_inspect_project`, `backant_skill_read`, `backant_inspect_models`, `backant_data_query`, `backant_logs_list`, `backant_logs_get`, `backant_logs_ai`, `backant_ai_compare`, `backant_ai_eval`, `backant_call_endpoint`, `backant_flow_*`) |
| `backant logs` | Stream and filter action/flow/AI execution logs (`backant logs list`, `get`, `ai`) and trace IDs |
| `backant auth` | Configure application auth templates, BYOP email, and organizations |
| `backant storage` | Manage Cloudflare R2 presigned/multipart uploads and asset records |
| `backant secrets` | Manage encrypted environment secrets and Account Vault links |
| `backant skill` | Install, sync, or print bundled AI coding agent skills |
| `backant report` | Submit a DX/documentation feedback report (`--type dx`) |
| `backant upgrade [--check]` | Upgrade `backant-cli` from npm and sync global agent skills |

## Standard Project Layout

```text
my-backend/
├── backant.config.json       # Project configuration (schemaVersion: 2)
├── AGENTS.md                 # Managed AI agent entrypoint
├── routes/                   # HTTP routes & Contract v2 handlers
├── models/                   # Typed MongoDB model definitions & policies
├── flows/                    # Strict acyclic Flow DAG definitions
├── jobs/                     # BullMQ background job handlers
├── services/                 # BYOP service configurations
├── assets/                   # Asset & storage configurations
└── .bestudio/                # CLI-managed targets, snapshots & generated types
```

## Contributing & Local Development

```bash
git clone https://github.com/backant-app/backant-cli.git
cd backant-cli
npm install
npm run build
npm test
npm run check:docs
```

To run the CLI from source during development:

```bash
npm run dev -- validate
```

## Security & License

- **Security:** See [SECURITY.md](./SECURITY.md) and https://backant.app/docs/security.html.
- **Changelog:** See [CHANGELOG.md](./CHANGELOG.md).
- **License:** MIT — see [LICENSE](./LICENSE).
