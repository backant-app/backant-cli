# Application auth and email (Backant CLI)

## Templates

Use `backant auth templates` or `backant auth add <template>` where template is `basic-auth`, `role-based`, `saas`, or `advanced-access-control`.

## Local config vs live server

| Task | Command |
| --- | --- |
| Edit roles, policies, templates in git | `bestudio.config.json` + `backant validate` + `backant push` |
| Read live config | `backant auth inspect` |
| Sync server config into the project | `backant pull applicationAuth` |
| Live Studio save (server owner) | `PUT /system/servers/:id/application-auth/:env` |

## Email (BYOP)

```sh
backant auth email configure --provider resend --from noreply@example.com --public-base-url https://app.example.com --verification --password-reset
backant secrets set EMAIL_RESEND_API_KEY --from-env RESEND_API_KEY --env dev
```

Platform SES is **not** used for customer application mail. `validate` fails if verification, password reset, or organizations are enabled without `services/email.json`.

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

## Policies

- `backant auth data-policy <model>` — model CRUD scopes in `applicationAuth.dataPolicies`
- `backant auth policy add <name>` — `applicationAuth.customPolicies`

Reference template-specific rules in `be-studio-backend/docs/application-user-management.md`.