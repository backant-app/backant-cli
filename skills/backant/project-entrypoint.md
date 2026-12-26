---
name: backant
description: Use when creating, inspecting, validating, or deploying a Backant project with the backant CLI.
---

# Backant project entrypoint

This project-local skill is intentionally small. Before changing Backant definitions, run `backant skill show` and follow the current workflow and safety instructions printed by the installed CLI.

When changing models or Flows, also run `backant skill show --ref project-definitions`. For auth/email run `backant skill show --ref auth-and-email`, for file uploads / built-in Storage run `backant skill show --ref storage`, and for frontend/client SDKs (`@backant-app/chat-sdk`, `@backant-app/live-sdk`, `@backant-app/auth-sdk`, `@backant-app/flow-sdk`) run `backant skill show --ref sdks`. The CLI output is the current source of truth; do not rely on remembered or invented commands and schemas.

Run `backant validate` after changing project definitions. Fix reported issues and validate again before saying the work is complete. After successful validation, push directly to the linked environment without additional confirmation (`backant push --skip-validate` avoids a second local validation). For production environments (`--env prod`), request explicit confirmation by default unless the user has explicitly authorized production pushes for the current task or workflow. Never infer the target environment.
