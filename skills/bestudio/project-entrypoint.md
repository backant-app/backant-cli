---
name: bestudio
description: Use when creating, inspecting, validating, or deploying a BE Studio (Backant) project with the bestudio CLI.
---

# Backant project entrypoint

This project-local skill is intentionally small. Before changing Backant definitions, run `bestudio skill show` and follow the current workflow and safety instructions printed by the installed CLI.

When changing models or Flows, also run `bestudio skill show --ref project-definitions` and follow the supported structures there. The CLI output is the current source of truth; do not rely on remembered or invented commands and schemas.

Run `bestudio validate` after changing project definitions. Fix reported issues and validate again before saying the work is complete. Do not push or deploy unless the user explicitly requests it.
