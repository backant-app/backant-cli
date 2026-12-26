---
name: backant
description: Use whenever the user asks to create, configure, build, inspect, validate, or deploy a backend using Backant, including starting a brand-new Backant project in an empty directory.
---

# Backant global agent skill

The user has Backant installed on this machine. Use the installed `backant` CLI as the authoritative source of truth for commands, project schemas, authentication, and deployment.

## Discover first
1. Before creating or changing Backant definitions, run `backant skill show` and follow the workflow and safety instructions printed by the installed CLI.
2. When creating or editing models, routes, actions, jobs, or Flows, run `backant skill show --ref project-definitions`.
3. When configuring application auth, MFA, OAuth, organizations, or BYOP email, run `backant skill show --ref auth-and-email`.
4. When implementing file uploads, downloads, media assets, presigned/multipart URLs, or built-in Storage (frontend SDK, actions/flows, or CLI), run `backant skill show --ref storage`.
5. When building or connecting a frontend/client application (Auth, Storage, Live Queries, branching/resumable AI Chat with `@backant-app/chat-sdk`, or React Flow debugger with `@backant-app/flow-sdk`), run `backant skill show --ref sdks`.

## Starting in a new or empty folder
- If neither `backant.config.json` nor legacy `bestudio.config.json` exists yet in the target folder, initialize the Backant project with `backant init <project-name>` (or `backant init .` inside an existing directory). <!-- legacy-allow -->
- Check active authentication and target environment with `backant whoami` or `backant status`. Never invent credentials, ask the user to paste secrets into files, or suggest `backant secrets set KEY "value"`.
- When a secret (such as `OPENAI_API_KEY`, `GEMINI_API_KEY`, `EMAIL_RESEND_API_KEY`, or `EMAIL_SES_ACCESS_KEY_ID`) is needed, NEVER invent or guess a dashboard URL manually. ALWAYS run `backant secrets ensure <KEY...> --env <env>` **without `--no-wait`** (letting it run in the background so it polls for confirmation), give the user the exact single Dashboard link printed by the CLI, and wait for the background command to finish automatically once the user saves/links in the browser — do NOT ask the user to reply "done". For CI/automation, use `backant secrets set <KEY> --from-env <VAR> --env <env>`.
- Inside `action.ts`, Flow actions, and `job.ts`, prefer Tier-1 Host-side header injection via `secretBindings` in static `config.ts` (`headers: { Authorization: "Bearer $secret:STRIPE_KEY" }` over HTTPS) or read declared Vault secrets via `ctx.secrets.<KEY>` (e.g. `ctx.secrets.GEMINI_API_KEY`) — NEVER use `process.env` or retired `this.secrets`. <!-- legacy-allow -->
- If an existing project fails validation with `[MIGRATE-V2-*]` (`schemaVersion: 1`, `(req, res)`, `this.*`, or `res.json()`), run `backant migrate` to upgrade it to Contract v2 (`schemaVersion: 2`). <!-- legacy-allow -->

## Validate, export & deploy safely
- Always run `backant validate` after changing Backant project files and fix any reported errors before finishing.
- After successful validation, push directly to the linked environment (`backant push --skip-validate`) without additional confirmation. `--skip-validate` is only for a push that immediately follows a successful `backant validate`.
- For production environments (`--env prod`), request explicit confirmation by default. However, if the user has explicitly authorized production pushes for the current task or workflow, do not ask again.
- Never infer the target environment.
- When the user wants to self-host or graduate off Backant Cloud ("Build with Backant. Own your backend."), run `backant export --out <dir>` to generate and self-verify a standalone Express + TypeScript + MongoDB + Zod + Docker Compose backend with full Auth, RBAC, Live Query SSE, Flows, Jobs, Storage, and Video Worker parity and zero Backant dependencies.

## Error reporting
- Backant API 5xx errors and unexpected CLI crashes are automatically reported by the CLI; do not re-report an error that already printed a report code (e.g. `RPT-...`).
- Use `backant report --type dx --summary "..."` only for DX/documentation gaps not captured automatically, and never include project files, schemas, or secrets without explicit user permission.
