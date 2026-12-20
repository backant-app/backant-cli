# Application auth and email (Backant CLI)

## Templates

Use `backant auth templates` or `backant auth add <template>` where template is `basic-auth`, `role-based`, `saas`, or `advanced-access-control`.

## Local config vs live server

| Task | Command |
| --- | --- |
| Edit roles, policies, templates in git | `backant.config.json` + `backant validate` + `backant push` |
| Read live config | `backant auth inspect` |
| Sync server config into the project | `backant pull applicationAuth` |
| Live Studio save (server owner) | `PUT /system/servers/:id/application-auth/:env` |

## Email (BYOP)

```sh
backant auth email configure --provider resend --from noreply@example.com --public-base-url https://app.example.com --verification --password-reset --env dev
backant push --env dev
backant auth email test --to you@example.com --env dev
```

When linked to a server, `backant auth email configure` and `backant push` automatically check required provider secrets, print a single `/connect/secret` dashboard link if any are missing, and wait for browser confirmation (use `--no-wait` for non-interactive runs). Platform SES is **not** used for customer application mail. `validate` fails if verification, password reset, or organizations are enabled without `services/email.json`.

## OAuth (Google Out-of-the-Box or Custom, GitHub)

```sh
# Zero-config Google Login (uses Backant's managed Google OAuth app; no Google Cloud setup needed)
backant auth oauth enable google --redirect-base-url https://app.example.com --allowed-redirect-urls https://dev.app.pages.dev,https://app.example.com

# Custom Google or GitHub OAuth (prompts via /connect/secret for GOOGLE_OAUTH_CLIENT_SECRET / GITHUB_OAUTH_CLIENT_SECRET)
backant auth oauth enable google --client-id <google-client-id> --redirect-base-url https://app.example.com
```

## Organizations

**Admin** (platform login, server owner):

```sh
backant auth org list
backant auth org create --name "Acme" --slug acme --owner-user-id <appUserId>
backant auth org members <orgId>
backant auth org member-role <orgId> <userId> --roles Member
backant auth org invite <orgId> --email user@example.com --roles Member
```

**Runtime only** — end users accept or reject invites while logged in as application users (`POST .../auth/invitations/:id/accept` with token). Do not implement accept on the admin API.

## User Management & Self-Service Deletion

- **Admin (platform login):** `backant auth users`, `backant auth user-access <userId> --roles ... --status active|disabled`, `backant auth user-delete <userId>` (`DELETE /system/servers/:id/application-auth/:env/users/:userId`)
- **Non-Prod Test Session (dev/staging only):** `backant auth token [--user <email-or-id>] --env dev` (or pass `asUser: "auto"` / email / userId to `backant_call_endpoint` in `backant mcp`) mints a short-lived 15-minute test session token using your platform developer credentials so AI agents can test auth-protected `dev` routes/flows end-to-end without manual browser clicks (strictly blocked in `prod`).
- **End-user (app session):** `GET / PATCH / DELETE .../auth/me` (or `auth.deleteAccount()` in `@backant-app/auth-sdk`). Deletion removes sessions, challenges, and memberships, and is blocked with `409` if the user owns an active organization.

## Policies

- `backant auth data-policy <model>` — model CRUD scopes in `applicationAuth.dataPolicies`
- `backant auth policy add <name>` — `applicationAuth.customPolicies`

Reference template-specific rules in `be-studio-backend/docs/application-user-management.md`.