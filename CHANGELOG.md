# Changelog

All notable changes to `backant-cli` are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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

## [0.5.x] - Early Access

### Added
- OAuth 2.1 + PKCE (`S256`) browser login with macOS Keychain credential storage and multi-account pinning (`.bestudio/targets.json`).
- Global AI coding agent skill installation (`backant skill sync --global`) for Claude Code, Cursor, Antigravity, and Codex.
- Bidirectional CLI ↔ Studio sync (`backant push` / `backant pull`), `backant dev` watch mode, Account Vault secrets (`backant secrets`), R2 storage (`backant storage`), and trace-correlated logs (`backant logs`).
