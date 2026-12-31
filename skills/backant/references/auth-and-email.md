# Application auth and email (Backant CLI)

## Modern Passwordless + Social-First Auth UX Standard

When building login/signup UI for a Backant app, **do not** build separate `Sign In / Sign Up` tabs with a password wall and buried recovery links. Use the unified flow powered by `GET /:serverId/:env/auth/config` and `@backant-app/auth-sdk/react` (`useAuthFlow`):

1. **Social buttons on top** (`Google`, `Apple`, `GitHub` — driven live by `config.oauth`). One click handles both first-time signup and returning sign-in across devices.
2. **One unified email box ("Continue with email")** — prioritize **6-digit Email OTP** (best for phone → tablet/iPad handoff), then **Magic Link** (one-click email link), keeping password as an optional/secondary link. Both OTP and Magic Link auto-create verified accounts when `registrationEnabled: true`.
3. **Preserve `returnTo` deep links** — pass relative `returnTo` (e.g. `/invite/abc`) to `getOAuthStartUrl`, `requestEmailOtp`, `requestMagicLink`, and `register`. Backant persists `returnTo` server-side on the challenge (survives new tabs & mail apps) and returns it in the session response.
4. **Never leak secrets or drift across preview/prod** — `@backant-app/auth-sdk` automatically sends `window.location.origin` as `redirectBaseUrl` on OAuth and email-link requests; allowlist preview + prod origins with `--allowed-base-urls`.
5. **Offer clear recovery** — if a password fails or an email link is delayed, prompt users to continue with Google/Apple or resend the 6-digit code.

## Templates

Use `backant auth templates` or `backant auth add <template>` where template is `basic-auth`, `role-based`, `saas`, or `advanced-access-control`.

Optional flags on `backant auth add`:
- `--email-otp` — enable 6-digit passwordless Email OTP sign-in
- `--magic-link` — enable passwordless Magic Link sign-in
- `--passwordless-only` — disable password auth (requires Email OTP, Magic Link, or OAuth)
- `--password-min-length <n>` — configure minimum password length (`8–72`, default `12`)

## Local config vs live server

| Task | Command |
| --- | --- |
| Edit roles, policies, templates in git | `backant.config.json` + `backant validate` + `backant push` |
| Read live config | `backant auth inspect` |
| Sync server config into the project | `backant pull applicationAuth` |
| Live Studio save (server owner) | `PUT /system/servers/:id/application-auth/:env` |

## Email (BYOP) & Passwordless (Email OTP / Magic Link)

```sh
backant auth email configure \
  --provider resend \
  --from noreply@example.com \
  --app-name "Acme Academy" \
  --public-base-url https://app.example.com \
  --allowed-base-urls https://dev.app.pages.dev,https://app.example.com \
  --email-otp \
  --magic-link \
  --verification \
  --password-reset \
  --env dev
backant push --env dev
backant auth email test --to you@example.com --env dev
```

- Use `--public-base-url-dev`, `--public-base-url-staging`, `--public-base-url-prod` for per-environment default link origins.
- `--public-base-url` is optional if **only** `--email-otp` is enabled without link-based email flows.
- Default auth emails render clean, responsive **HTML + plain-text** templates (with `appName`, large 6-digit OTP box, or CTA button + fallback URL). Custom `applicationAuth.email.templates.<kind>.html` is also supported (`{{url}}`, `{{code}}`, `{{appName}}`, `{{organizationName}}`, `{{expiresMinutes}}`).
- Platform SES is **not** used for customer application mail. `validate` fails if verification, password reset, magic link, email OTP, or organizations are enabled without `services/email.json`.
- When linked to a server, `backant auth email configure` and `backant push` automatically check required provider secrets, print a single `/connect/secret` dashboard link if any are missing, and wait for confirmation (use `--no-wait` for non-interactive runs).

## OAuth (Google / Apple Out-of-the-Box or Custom, GitHub)

```sh
# Zero-config Google Login (uses Backant's managed Google OAuth app; no Google Cloud setup needed)
backant auth oauth enable google --redirect-base-url https://app.example.com --allowed-redirect-urls https://dev.app.pages.dev,https://app.example.com

# Sign in with Apple (managed mode when host credentials are configured, or custom Services ID)
backant auth oauth enable apple --client-id com.example.web --team-id TEAM123456 --key-id KEY1234567 --redirect-base-url https://app.example.com

# Custom Google or GitHub OAuth (prompts via /connect/secret for GOOGLE_OAUTH_CLIENT_SECRET / GITHUB_OAUTH_CLIENT_SECRET / APPLE_OAUTH_PRIVATE_KEY)
backant auth oauth enable google --client-id <google-client-id> --redirect-base-url https://app.example.com
```

Verified OAuth, Email OTP, and Magic Link logins automatically mark `emailVerifiedAt`, record `authMethods`, and safely claim unverified `pending` accounts (replacing any unverified password hash to prevent pre-hijacking).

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
- **End-user (app session):** `GET / PATCH / DELETE .../auth/me` (or `auth.deleteAccount()` in `@backant-app/auth-sdk`), plus `POST .../auth/password` (`auth.setPassword()`) to set an initial password on a passwordless account or change an existing password. Deletion removes sessions, challenges, and memberships, and is blocked with `409` if the user owns an active organization.

## Policies

- `backant auth data-policy <model>` — model CRUD scopes in `applicationAuth.dataPolicies`
- `backant auth policy add <name>` — `applicationAuth.customPolicies`

Reference template-specific rules in `be-studio-backend/docs/application-user-management.md`.
