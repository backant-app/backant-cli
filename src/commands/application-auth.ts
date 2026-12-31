import { Command } from "commander";
import fs from "node:fs";
import path from "node:path";
import { addTargetOptions } from "../utils/connection.js";
import { resolveProjectConfigFilename, resolveProjectConfigPath } from "../utils/project-config.js";
import { ensureEnvironmentSecrets, getRequiredEmailSecrets } from "../utils/secret-ensure.js";
import { request, withServer } from "./data-exploration.js";

function withServerTargetOptions(command: Command): Command {
  return addTargetOptions(
    command
      .option("--server <id-or-name>", "Target server ID or accessible server name")
      .option(
        "--env <environment>",
        "Environment on the selected target (default: BESTUDIO_ENV or dev)"
      )
      .option(
        "--token <token>",
        "Access token for this command; otherwise use saved target credentials"
      )
  );
}

type ProjectConfig = { name: string; applicationAuth?: Record<string, any>; [key: string]: unknown };
function configPath() { return resolveProjectConfigPath(process.cwd()); }
function readConfig(): ProjectConfig {
  const file = configPath();
  const label = resolveProjectConfigFilename(process.cwd());
  if (!fs.existsSync(file)) throw new Error(`${label} not found; run this command from a Backant project.`);
  try { return JSON.parse(fs.readFileSync(file, "utf8")) as ProjectConfig; }
  catch { throw new Error(`${label} contains invalid JSON.`); }
}
function writeConfig(config: ProjectConfig) { fs.writeFileSync(configPath(), `${JSON.stringify(config, null, 2)}\n`, "utf8"); }
function csv(value?: string): string[] { return value ? value.split(",").map((item) => item.trim()).filter(Boolean) : []; }

const auth = new Command("auth").description("Configure application authentication and access");

withServerTargetOptions(
  auth
    .command("token")
    .description("Mint a short-lived test session token for an application user in dev/staging")
)
  .option("--user <email-or-id>", "Target user email or ID (defaults to first active user)")
  .option("--json", "Print structured JSON")
  .action(async (options: { user?: string; server?: string; env?: string; local?: boolean; staging?: boolean; url?: string; token?: string; json?: boolean }) => {
    try {
      const ctx = await withServer(options);
      if (ctx.env === "prod") {
        throw new Error("backant auth token is disabled in prod. Use --env dev or --env staging.");
      }
      const targetUser = options.user?.trim() || "";
      const body = !targetUser
        ? {}
        : targetUser.includes("@")
          ? { email: targetUser }
          : { userId: targetUser };
      const result = await request<any>(
        ctx,
        `/system/servers/${encodeURIComponent(ctx.serverId)}/application-auth/${encodeURIComponent(ctx.env)}/impersonate`,
        {
          method: "POST",
          body: JSON.stringify(body),
        }
      );
      if (options.json) {
        console.log(JSON.stringify({ serverId: ctx.serverId, env: ctx.env, ...result.data }, null, 2));
      } else {
        console.log(`✔ Minted ${ctx.env} session token for ${result.data?.user?.email || result.data?.user?.id} (expires ${result.data?.expiresAt})`);
        console.log(result.data?.token);
      }
    } catch (error: any) {
      console.error(`✖ ${error.message}`);
      process.exitCode = 1;
    }
  });
withServerTargetOptions(auth.command("inspect").description("Read application auth configuration from a live server"))
  .option("--json", "Print structured JSON")
  .action(async (options: { server?: string; env?: string; local?: boolean; staging?: boolean; url?: string; token?: string; json?: boolean }) => {
    try {
      const ctx = await withServer(options);
      const result = await request<any>(ctx, `/system/servers/${encodeURIComponent(ctx.serverId)}/application-auth/${ctx.env}`);
      if (options.json) console.log(JSON.stringify({ serverId: ctx.serverId, env: ctx.env, applicationAuth: result.data }, null, 2));
      else if (!result.data) console.log(`Application auth is not configured for ${ctx.serverId}/${ctx.env}.`);
      else console.log(`${result.data.enabled ? "enabled" : "disabled"} — ${result.data.template}; ${result.data.roles?.length || 0} role(s); ${result.data.profileFields?.length || 0} profile field(s)`);
    } catch (error: any) { console.error(`✖ ${error.message}`); process.exitCode = 1; }
  });

withServerTargetOptions(auth.command("events").description("List recent application auth security events (platform login required)"))
  .option("--limit <number>", "Page size (1–100)", "50")
  .option("--offset <number>", "Zero-based offset", "0")
  .option("--json", "Print structured JSON")
  .action(async (options: { limit: string; offset: string; server?: string; env?: string; local?: boolean; staging?: boolean; url?: string; token?: string; json?: boolean }) => {
    try {
      const limit = Number(options.limit);
      const offset = Number(options.offset);
      if (!Number.isInteger(limit) || limit < 1 || limit > 100 || !Number.isInteger(offset) || offset < 0) {
        throw new Error("limit must be 1–100 and offset must be non-negative.");
      }
      const ctx = await withServer(options);
      const result = await request<any>(
        ctx,
        `/system/servers/${encodeURIComponent(ctx.serverId)}/application-auth/${ctx.env}/events?limit=${limit}&offset=${offset}`,
      );
      if (options.json) {
        console.log(JSON.stringify({ serverId: ctx.serverId, env: ctx.env, ...result.data }, null, 2));
      } else {
        const events = result.data?.events || [];
        const total = result.data?.total ?? events.length;
        console.log(`Application auth events — ${total} total (showing ${events.length})`);
        for (const event of events) {
          const meta = event.meta && Object.keys(event.meta).length > 0 ? `  ${JSON.stringify(event.meta)}` : "";
          console.log(`${event.at}  ${event.type}${meta}`);
        }
      }
    } catch (error: any) {
      console.error(`✖ ${error.message}`);
      process.exitCode = 1;
    }
  });

withServerTargetOptions(auth.command("users").description("List application users without password or session fields"))
  .option("--limit <number>", "Page size (1–100)", "50")
  .option("--offset <number>", "Zero-based offset", "0")
  .option("--json", "Print structured JSON")
  .action(async (options: { limit: string; offset: string; server?: string; env?: string; local?: boolean; staging?: boolean; url?: string; token?: string; json?: boolean }) => {
    try {
      const limit = Number(options.limit);
      const offset = Number(options.offset);
      if (!Number.isInteger(limit) || limit < 1 || limit > 100 || !Number.isInteger(offset) || offset < 0) throw new Error("limit must be 1–100 and offset must be non-negative.");
      const ctx = await withServer(options);
      const result = await request<any>(ctx, `/system/servers/${encodeURIComponent(ctx.serverId)}/application-auth/${ctx.env}/users?limit=${limit}&offset=${offset}`);
      if (options.json) console.log(JSON.stringify({ serverId: ctx.serverId, env: ctx.env, ...result.data }, null, 2));
      else {
        console.log(`Application users — ${result.data.total} total (showing ${result.data.users.length})`);
        for (const user of result.data.users) console.log(`${user._id}  ${user.email}  [${user.status}]  roles: ${(user.roles || []).join(", ") || "none"}`);
      }
    } catch (error: any) { console.error(`✖ ${error.message}`); process.exitCode = 1; }
  });

auth.command("templates").description("List supported application auth templates").action(() => {
  console.log("basic-auth — register, login, logout, sessions, profile");
  console.log("role-based — basic-auth plus configurable roles and permissions");
  console.log("saas — role-based plus organizations, memberships, and organization-scoped data policies");
  console.log("advanced-access-control — SaaS plus deny-by-default model policies and custom authorization policies");
});

auth.command("add <template>").description("Enable an application auth template in this project")
  .option("--force", "replace existing application auth configuration")
  .option("--email-otp", "enable 6-digit passwordless email OTP sign-in")
  .option("--magic-link", "enable passwordless magic-link sign-in")
  .option("--passwordless-only", "disable password auth (requires email OTP, magic link, or OAuth)")
  .option("--password-min-length <n>", "minimum password length (8-72, default 12)")
  .action((template: string, options: { force?: boolean; emailOtp?: boolean; magicLink?: boolean; passwordlessOnly?: boolean; passwordMinLength?: string }) => {
    try {
      const rank: Record<string, number> = { "basic-auth": 0, "role-based": 1, saas: 2, "advanced-access-control": 3 };
      if (!(template in rank)) throw new Error("Supported templates are basic-auth, role-based, saas, and advanced-access-control.");
      const config = readConfig();
      const existing = config.applicationAuth?.enabled && !options.force ? config.applicationAuth : {};
      const previous = typeof existing.template === "string" ? existing.template : "basic-auth";
      const selected = !options.force && rank[previous] > rank[template] ? previous : template;
      const roles = Array.isArray(existing.roles) ? existing.roles : [];
      if (rank[selected] >= 1 && !roles.some((role: any) => role.name === "Admin")) roles.push({ name: "Admin", permissions: ["*"] });
      if (rank[selected] >= 1 && !roles.some((role: any) => role.name === "Member")) roles.push({ name: "Member", permissions: [] });
      let passwordMinLength: number | undefined = existing.passwordMinLength;
      if (options.passwordMinLength !== undefined) {
        const parsed = Number(options.passwordMinLength);
        if (!Number.isInteger(parsed) || parsed < 8 || parsed > 72) {
          throw new Error("--password-min-length must be an integer between 8 and 72.");
        }
        passwordMinLength = parsed;
      }
      const nextEmailOtp = options.emailOtp === true ? true : existing.emailOtpEnabled;
      const nextMagicLink = options.magicLink === true ? true : existing.magicLinkEnabled;
      const nextPasswordEnabled = options.passwordlessOnly === true ? false : existing.passwordEnabled;
      config.applicationAuth = {
        ...existing,
        enabled: true,
        template: selected,
        registrationEnabled: existing.registrationEnabled ?? true,
        ...(nextPasswordEnabled === false && { passwordEnabled: false }),
        ...(passwordMinLength !== undefined && passwordMinLength !== 12 && { passwordMinLength }),
        ...(nextEmailOtp === true && { emailOtpEnabled: true }),
        ...(nextMagicLink === true && { magicLinkEnabled: true }),
        sessionTtlSeconds: existing.sessionTtlSeconds ?? 604800,
        profileFields: existing.profileFields ?? ["displayName", "avatarUrl", "bio"],
        roles,
        ...(rank[selected] >= 1 && { defaultRole: existing.defaultRole ?? "Member" }),
        ...(rank[selected] >= 2 && { organizationsEnabled: true, dataAccessMode: "deny-unconfigured", dataPolicies: existing.dataPolicies ?? {} }),
        ...(rank[selected] >= 3 && { customPolicies: existing.customPolicies ?? {} }),
      };
      writeConfig(config);
      console.log(`✔ ${selected} profile applied to bestudio.config.json. Existing auth settings were preserved; run backant validate, snapshot, then push.`);
      console.log('Tip (Modern UX): run `backant auth oauth enable google --redirect-base-url <url>` and `backant auth email configure --provider resend --from <addr> --email-otp --magic-link --app-name "<App>" --allowed-base-urls <dev,prod>` for social + passwordless-first login.');
    } catch (error: any) { console.error(`✖ ${error.message}`); process.exitCode = 1; }
  });

auth.command("disable").description("Disable application authentication for the next push").action(() => {
  try {
    const config = readConfig();
    if (!config.applicationAuth) throw new Error("This project has no application auth configuration.");
    config.applicationAuth.enabled = false;
    writeConfig(config);
    console.log("✔ Application auth disabled in bestudio.config.json. Push the project to apply it.");
  } catch (error: any) { console.error(`✖ ${error.message}`); process.exitCode = 1; }
});

const roles = auth.command("role").description("Manage role definitions in bestudio.config.json");
roles.command("add <name>").description("Add a role to the project configuration")
  .option("--permissions <list>", "Comma-separated permission names")
  .action((name: string, options: { permissions?: string }) => {
    try {
      const config = readConfig();
      if (!config.applicationAuth?.enabled) throw new Error("Enable application auth first with backant auth add.");
      const all = Array.isArray(config.applicationAuth.roles) ? config.applicationAuth.roles : [];
      if (all.some((role: any) => String(role.name).toLowerCase() === name.toLowerCase())) throw new Error(`Role ${name} already exists.`);
      all.push({ name, permissions: csv(options.permissions) });
      config.applicationAuth.roles = all;
      writeConfig(config);
      console.log(`✔ Role ${name} added. Push the project to apply it.`);
    } catch (error: any) { console.error(`✖ ${error.message}`); process.exitCode = 1; }
  });

roles.command("remove <name>").description("Remove a role from the project configuration").action((name: string) => {
  try {
    const config = readConfig();
    const authConfig = config.applicationAuth;
    if (!authConfig?.enabled || !Array.isArray(authConfig.roles)) throw new Error("Application roles are not configured.");
    if (authConfig.defaultRole === name) throw new Error("Remove or change the defaultRole before removing it.");
    const next = authConfig.roles.filter((role: any) => role.name !== name);
    if (next.length === authConfig.roles.length) throw new Error(`Role ${name} was not found.`);
    authConfig.roles = next;
    writeConfig(config);
    console.log(`✔ Role ${name} removed from project config. Push the project to apply it.`);
  } catch (error: any) { console.error(`✖ ${error.message}`); process.exitCode = 1; }
});

const policies = auth.command("policy").description("Manage named application authorization policies");
policies.command("add <name>")
  .description("Add an application authorization policy")
  .option("--roles <list>", "Allowed application roles")
  .option("--permissions <list>", "Required application permissions")
  .option("--organization-roles <list>", "Allowed organization roles")
  .option("--organization-permissions <list>", "Required organization permissions")
  .option("--organization-required", "Require a selected active organization membership")
  .action((name: string, options: { roles?: string; permissions?: string; organizationRoles?: string; organizationPermissions?: string; organizationRequired?: boolean }) => {
    try {
      const config = readConfig();
      if (!config.applicationAuth?.enabled) throw new Error("Enable application auth first.");
      if (!/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(name)) throw new Error("Policy name is invalid.");
      const current = config.applicationAuth.customPolicies || {};
      if (current[name]) throw new Error(`Policy ${name} already exists.`);
      config.applicationAuth.customPolicies = {
        ...current,
        [name]: {
          ...(options.roles && { roles: csv(options.roles) }),
          ...(options.permissions && { permissions: csv(options.permissions) }),
          ...(options.organizationRoles && { organizationRoles: csv(options.organizationRoles) }),
          ...(options.organizationPermissions && { organizationPermissions: csv(options.organizationPermissions) }),
          ...(options.organizationRequired && { organizationRequired: true }),
        },
      };
      writeConfig(config);
      console.log(`✔ Policy ${name} added. Reference it from route metadata.auth.policies, Action config authorization.policies, or model data policies, then push.`);
    } catch (error: any) { console.error(`✖ ${error.message}`); process.exitCode = 1; }
  });

auth.command("data-policy <model>")
  .description("Set server-enforced model access rules")
  .option("--read <scope>", "Read scope: deny, public, authenticated, user, organization", "deny")
  .option("--create <scope>", "Create scope", "deny")
  .option("--update <scope>", "Update scope", "deny")
  .option("--delete <scope>", "Delete scope", "deny")
  .option("--owner-field <field>", "Ownership field for user scope", "userId")
  .option("--organization-field <field>", "Organization field for organization scope", "organizationId")
  .option("--roles <list>", "Required application roles")
  .option("--permissions <list>", "Required application permissions")
  .option("--policies <list>", "Required named custom policies")
  .action((model: string, options: { read: string; create: string; update: string; delete: string; ownerField: string; organizationField: string; roles?: string; permissions?: string; policies?: string }) => {
    try {
      const config = readConfig();
      const authConfig = config.applicationAuth;
      if (!authConfig?.enabled) throw new Error("Enable application auth first.");
      if (!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(model)) throw new Error("Model name is invalid.");
      const accessRule = (scope: string) => {
        if (!["deny", "public", "authenticated", "user", "organization"].includes(scope)) throw new Error(`Invalid access scope: ${scope}`);
        if (scope === "organization" && authConfig.organizationsEnabled !== true) throw new Error("Apply the SaaS template before using organization scope.");
        return {
          scope,
          ...(scope === "user" && { ownerField: options.ownerField }),
          ...(scope === "organization" && { organizationField: options.organizationField }),
          ...(options.roles && { roles: csv(options.roles) }),
          ...(options.permissions && { permissions: csv(options.permissions) }),
          ...(options.policies && { policies: csv(options.policies) }),
        };
      };
      const dataPolicies = authConfig.dataPolicies || {};
      dataPolicies[model] = { read: accessRule(options.read), create: accessRule(options.create), update: accessRule(options.update), delete: accessRule(options.delete) };
      authConfig.dataPolicies = dataPolicies;
      writeConfig(config);
      console.log(`✔ Data policy for ${model} saved. Push the project to enforce it in model CRUD.`);
    } catch (error: any) { console.error(`✖ ${error.message}`); process.exitCode = 1; }
  });

const authEmail = auth.command("email").description("Configure and test application auth email delivery");

withServerTargetOptions(
  authEmail
    .command("configure")
    .description("Configure the runtime email provider used for auth messages (BYOP — not platform SES)")
    .requiredOption("--provider <provider>", "Email provider: resend, smtp, or ses")
    .requiredOption("--from <address>", "Verified sender address")
    .option("--public-base-url <url>", "Default application frontend base URL (required for link-based emails)")
    .option("--allowed-base-urls <urls>", "Comma-separated allowlisted frontend origins for email links (e.g. dev + prod)")
    .option("--public-base-url-dev <url>", "Environment-specific default email link base URL for dev")
    .option("--public-base-url-staging <url>", "Environment-specific default email link base URL for staging")
    .option("--public-base-url-prod <url>", "Environment-specific default email link base URL for prod")
    .option("--app-name <name>", "App display name shown in default HTML/text auth emails")
    .option("--smtp-host <host>", "SMTP hostname (required for smtp)")
    .option("--smtp-port <port>", "SMTP port (default 587)")
    .option("--smtp-secure", "Use implicit TLS (typically port 465)")
    .option("--aws-region <region>", "AWS region for customer SES (required for ses)")
    .option("--from-name <name>", "Optional display name for SES From header")
    .option("--configuration-set <name>", "Optional SES configuration set name")
    .option("--verification", "Enable email verification")
    .option("--password-reset", "Enable password reset email")
    .option("--magic-link", "Enable passwordless magic-link sign-in")
    .option("--email-otp", "Enable passwordless 6-digit email OTP sign-in")
    .option("--no-wait", "Print the dashboard link for missing secrets and exit without waiting")
).action(async (options: {
  provider: string;
  from: string;
  publicBaseUrl?: string;
  allowedBaseUrls?: string;
  publicBaseUrlDev?: string;
  publicBaseUrlStaging?: string;
  publicBaseUrlProd?: string;
  appName?: string;
  smtpHost?: string;
  smtpPort?: string;
  smtpSecure?: boolean;
  awsRegion?: string;
  fromName?: string;
  configurationSet?: string;
  verification?: boolean;
  passwordReset?: boolean;
  magicLink?: boolean;
  emailOtp?: boolean;
  wait?: boolean;
  server?: string;
  env?: string;
  local?: boolean;
  staging?: boolean;
  url?: string;
  token?: string;
}) => {
    try {
      if (options.provider !== "resend" && options.provider !== "smtp" && options.provider !== "ses") throw new Error("Provider must be resend, smtp, or ses.");
      const parseHttpsOrLocal = (raw: string, label: string): URL => {
        const parsed = new URL(raw.trim());
        if (parsed.protocol !== "https:" && parsed.hostname !== "localhost" && parsed.hostname !== "127.0.0.1") {
          throw new Error(`${label} must use HTTPS (except localhost).`);
        }
        return parsed;
      };
      const baseUrl = options.publicBaseUrl ? parseHttpsOrLocal(options.publicBaseUrl, "Public base URL") : undefined;
      const allowedBaseUrls: string[] = [];
      if (options.allowedBaseUrls) {
        for (const raw of csv(options.allowedBaseUrls)) {
          const origin = parseHttpsOrLocal(raw, "Allowed base URL").origin;
          if (!allowedBaseUrls.includes(origin)) allowedBaseUrls.push(origin);
        }
      }
      const publicBaseUrlByEnv: Record<string, string> = {};
      if (options.publicBaseUrlDev) publicBaseUrlByEnv.dev = parseHttpsOrLocal(options.publicBaseUrlDev, "--public-base-url-dev").toString().replace(/\/$/, "");
      if (options.publicBaseUrlStaging) publicBaseUrlByEnv.staging = parseHttpsOrLocal(options.publicBaseUrlStaging, "--public-base-url-staging").toString().replace(/\/$/, "");
      if (options.publicBaseUrlProd) publicBaseUrlByEnv.prod = parseHttpsOrLocal(options.publicBaseUrlProd, "--public-base-url-prod").toString().replace(/\/$/, "");

      const needsLinkBase = options.verification === true || options.passwordReset === true || options.magicLink === true;
      if (needsLinkBase && !baseUrl && allowedBaseUrls.length === 0 && Object.keys(publicBaseUrlByEnv).length === 0) {
        throw new Error("--public-base-url (or --allowed-base-urls / --public-base-url-*) is required for verification, password reset, or magic link.");
      }
      if (options.appName !== undefined && (!options.appName.trim() || options.appName.trim().length > 80 || /[\r\n]/.test(options.appName))) {
        throw new Error("--app-name must be 1–80 characters without newlines.");
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(options.from) || /[\r\n]/.test(options.from)) throw new Error("Sender must be a valid email address.");
      if (options.provider === "smtp" && !options.smtpHost) throw new Error("--smtp-host is required for SMTP.");
      if (options.provider === "ses" && (!options.awsRegion || /\s/.test(options.awsRegion))) throw new Error("--aws-region is required for customer SES.");
      const project = readConfig();
      if (!project.applicationAuth?.enabled) throw new Error("Enable application auth first with backant auth add.");
      const servicesDir = path.join(process.cwd(), "services");
      fs.mkdirSync(servicesDir, { recursive: true });
      const providerConfig =
        options.provider === "resend"
          ? { configByEnv: { dev: { from: options.from }, staging: { from: options.from }, prod: { from: options.from } } }
          : options.provider === "ses"
            ? {
                configByEnv: Object.fromEntries(
                  ["dev", "staging", "prod"].map((env) => [
                    env,
                    {
                      from: options.from,
                      region: options.awsRegion,
                      ...(options.fromName && { fromName: options.fromName }),
                      ...(options.configurationSet && { configurationSet: options.configurationSet }),
                    },
                  ]),
                ),
              }
            : {
                configByEnv: Object.fromEntries(
                  ["dev", "staging", "prod"].map((env) => [
                    env,
                    {
                      from: options.from,
                      host: options.smtpHost,
                      port: Number(options.smtpPort || 587),
                      secure: options.smtpSecure === true,
                    },
                  ]),
                ),
              };
      fs.writeFileSync(path.join(servicesDir, "email.json"), JSON.stringify({ enabled: true, defaultProvider: options.provider, providers: { [options.provider]: providerConfig } }, null, 2) + "\n");
      project.applicationAuth.email = {
        ...(project.applicationAuth.email || {}),
        ...(options.appName && { appName: options.appName.trim() }),
        ...(baseUrl && { publicBaseUrl: baseUrl.toString().replace(/\/$/, "") }),
        ...(allowedBaseUrls.length > 0 && { allowedBaseUrls }),
        ...(Object.keys(publicBaseUrlByEnv).length > 0 && { publicBaseUrlByEnv }),
        verificationEnabled: options.verification === true,
        passwordResetEnabled: options.passwordReset === true,
      };
      if (options.magicLink === true) project.applicationAuth.magicLinkEnabled = true;
      if (options.emailOtp === true) project.applicationAuth.emailOtpEnabled = true;
      writeConfig(project);

      const requiredSecrets = getRequiredEmailSecrets(options.provider);
      console.log(`✔ ${options.provider} email configured (BYOP).`);
      let ctx: Awaited<ReturnType<typeof withServer>> | null = null;
      try {
        ctx = await withServer(options);
      } catch {
        ctx = null;
      }

      if (ctx) {
        await ensureEnvironmentSecrets(ctx, requiredSecrets, {
          wait: options.wait !== false && process.env.CI !== "true",
        });
        console.log(`Next: run "backant push --env ${ctx.env}" and test with "backant auth email test --env ${ctx.env}".`);
      } else {
        console.log(`Required secrets: ${requiredSecrets.join(", ")}`);
        console.log('Run "backant push" to deploy and automatically connect missing secrets via dashboard link.');
      }
    } catch (error: any) { console.error("✖ " + error.message); process.exitCode = 1; }
  });

withServerTargetOptions(
  authEmail
    .command("test")
    .description("Send a test email using this environment's BYOP configuration")
    .option("--to <email>", "Recipient email address (defaults to your platform account email)")
).action(async (options: { to?: string; server?: string; env?: string; local?: boolean; staging?: boolean; url?: string; token?: string }) => {
  try {
    const ctx = await withServer(options);
    const result = await request<any>(
      ctx,
      `/system/servers/${encodeURIComponent(ctx.serverId)}/environments/${ctx.env}/email/test`,
      {
        method: "POST",
        body: JSON.stringify(options.to ? { to: options.to } : {}),
      },
    );
    console.log(`✔ Test email sent (${ctx.env}) to ${result.data?.to || options.to || "account email"}.`);
  } catch (error: any) { console.error("✖ " + error.message); process.exitCode = 1; }
});

function orgAdminBase(ctx: { serverId: string; env: string }) {
  return `/system/servers/${encodeURIComponent(ctx.serverId)}/application-auth/${ctx.env}/organizations`;
}

const org = auth.command("org").description(
  "Manage SaaS organizations via the platform admin API (invitation accept/reject stays on runtime /auth)"
);

withServerTargetOptions(org.command("list").description("List organizations in the target environment"))
  .option("--limit <number>", "Page size (1–100)", "50")
  .option("--offset <number>", "Zero-based offset", "0")
  .option("--json", "Print structured JSON")
  .action(async (options: { limit: string; offset: string; server?: string; env?: string; local?: boolean; staging?: boolean; url?: string; token?: string; json?: boolean }) => {
    try {
      const limit = Number(options.limit);
      const offset = Number(options.offset);
      if (!Number.isInteger(limit) || limit < 1 || limit > 100 || !Number.isInteger(offset) || offset < 0) {
        throw new Error("limit must be 1–100 and offset must be non-negative.");
      }
      const ctx = await withServer(options);
      const result = await request<any>(ctx, `${orgAdminBase(ctx)}?limit=${limit}&offset=${offset}`);
      if (options.json) console.log(JSON.stringify({ serverId: ctx.serverId, env: ctx.env, ...result.data }, null, 2));
      else {
        console.log(`Organizations — ${result.data.total} total`);
        for (const item of result.data.organizations) console.log(`${item.id}  ${item.slug}  owner: ${item.ownerUserId}`);
      }
    } catch (error: any) { console.error(`✖ ${error.message}`); process.exitCode = 1; }
  });

withServerTargetOptions(org.command("create").description("Create an organization owned by an existing application user"))
  .requiredOption("--name <name>", "Organization display name")
  .requiredOption("--slug <slug>", "Unique slug within the server environment")
  .requiredOption("--owner-user-id <userId>", "Existing application user ID")
  .option("--json", "Print structured JSON")
  .action(async (options: { name: string; slug: string; ownerUserId: string; server?: string; env?: string; local?: boolean; staging?: boolean; url?: string; token?: string; json?: boolean }) => {
    try {
      const ctx = await withServer(options);
      const result = await request<any>(ctx, orgAdminBase(ctx), {
        method: "POST",
        body: JSON.stringify({ name: options.name, slug: options.slug, ownerUserId: options.ownerUserId }),
      });
      if (options.json) console.log(JSON.stringify(result.data, null, 2));
      else console.log(`✔ Organization ${result.data.id} created (${result.data.slug}).`);
    } catch (error: any) { console.error(`✖ ${error.message}`); process.exitCode = 1; }
  });

withServerTargetOptions(org.command("members <organizationId>").description("List organization members"))
  .option("--limit <number>", "Page size (1–100)", "50")
  .option("--offset <number>", "Zero-based offset", "0")
  .option("--json", "Print structured JSON")
  .action(async (organizationId: string, options: { limit: string; offset: string; server?: string; env?: string; local?: boolean; staging?: boolean; url?: string; token?: string; json?: boolean }) => {
    try {
      const ctx = await withServer(options);
      const result = await request<any>(ctx, `${orgAdminBase(ctx)}/${encodeURIComponent(organizationId)}/members?limit=${options.limit}&offset=${options.offset}`);
      if (options.json) console.log(JSON.stringify(result.data, null, 2));
      else {
        console.log(`Members — ${result.data.total} total`);
        for (const member of result.data.memberships) console.log(`${member.userId}  roles: ${(member.roles || []).join(", ")}`);
      }
    } catch (error: any) { console.error(`✖ ${error.message}`); process.exitCode = 1; }
  });

withServerTargetOptions(org.command("member-role <organizationId> <userId>").description("Update organization member roles"))
  .requiredOption("--roles <list>", "Comma-separated organization roles")
  .action(async (organizationId: string, userId: string, options: { roles: string; server?: string; env?: string; local?: boolean; staging?: boolean; url?: string; token?: string }) => {
    try {
      const ctx = await withServer(options);
      await request<any>(ctx, `${orgAdminBase(ctx)}/${encodeURIComponent(organizationId)}/members/${encodeURIComponent(userId)}`, {
        method: "PATCH",
        body: JSON.stringify({ roles: csv(options.roles) }),
      });
      console.log(`✔ Updated roles for member ${userId}.`);
    } catch (error: any) { console.error(`✖ ${error.message}`); process.exitCode = 1; }
  });

withServerTargetOptions(org.command("member-remove <organizationId> <userId>").description("Remove a member from an organization"))
  .action(async (organizationId: string, userId: string, options: { server?: string; env?: string; local?: boolean; staging?: boolean; url?: string; token?: string }) => {
    try {
      const ctx = await withServer(options);
      await request<any>(ctx, `${orgAdminBase(ctx)}/${encodeURIComponent(organizationId)}/members/${encodeURIComponent(userId)}`, { method: "DELETE" });
      console.log(`✔ Removed member ${userId}.`);
    } catch (error: any) { console.error(`✖ ${error.message}`); process.exitCode = 1; }
  });

withServerTargetOptions(org.command("invite <organizationId>").description("Invite a user by email (accept via runtime auth only)"))
  .requiredOption("--email <email>", "Invitee email address")
  .requiredOption("--roles <list>", "Comma-separated organization roles to grant on accept")
  .option("--json", "Print structured JSON")
  .action(async (organizationId: string, options: { email: string; roles: string; server?: string; env?: string; local?: boolean; staging?: boolean; url?: string; token?: string; json?: boolean }) => {
    try {
      const ctx = await withServer(options);
      const result = await request<any>(ctx, `${orgAdminBase(ctx)}/${encodeURIComponent(organizationId)}/invitations`, {
        method: "POST",
        body: JSON.stringify({ email: options.email, roles: csv(options.roles) }),
      });
      if (options.json) console.log(JSON.stringify(result.data, null, 2));
      else console.log(`✔ Invitation sent to ${options.email}. End users accept through runtime /auth/invitations/:id/accept.`);
    } catch (error: any) { console.error(`✖ ${error.message}`); process.exitCode = 1; }
  });

withServerTargetOptions(org.command("invitations <organizationId>").description("List pending organization invitations"))
  .option("--json", "Print structured JSON")
  .action(async (organizationId: string, options: { server?: string; env?: string; local?: boolean; staging?: boolean; url?: string; token?: string; json?: boolean }) => {
    try {
      const ctx = await withServer(options);
      const result = await request<any>(ctx, `${orgAdminBase(ctx)}/${encodeURIComponent(organizationId)}/invitations`);
      if (options.json) console.log(JSON.stringify(result.data, null, 2));
      else for (const item of result.data) console.log(`${item.id}  ${item.email}  roles: ${item.roles.join(", ")}`);
    } catch (error: any) { console.error(`✖ ${error.message}`); process.exitCode = 1; }
  });

withServerTargetOptions(org.command("revoke-invite <organizationId> <invitationId>").description("Revoke a pending organization invitation"))
  .action(async (organizationId: string, invitationId: string, options: { server?: string; env?: string; local?: boolean; staging?: boolean; url?: string; token?: string }) => {
    try {
      const ctx = await withServer(options);
      await request<any>(ctx, `${orgAdminBase(ctx)}/${encodeURIComponent(organizationId)}/invitations/${encodeURIComponent(invitationId)}`, { method: "DELETE" });
      console.log(`✔ Invitation ${invitationId} revoked.`);
    } catch (error: any) { console.error(`✖ ${error.message}`); process.exitCode = 1; }
  });

withServerTargetOptions(
  auth
    .command("user-access <userId>")
    .description("Grant configured roles and direct permissions to an application user")
    .requiredOption(
      "--roles <list>",
      "Comma-separated role names; use an empty string to clear roles"
    )
    .option("--permissions <list>", "Comma-separated direct permissions")
    .option("--status <status>", "Set account status: active or disabled")
).action(async (userId: string, options: { roles: string; permissions?: string; status?: "active" | "disabled"; server?: string; env?: string; local?: boolean; staging?: boolean; url?: string; token?: string }) => {
    try {
      const ctx = await withServer(options);
      const result = await request<any>(ctx, `/system/servers/${encodeURIComponent(ctx.serverId)}/application-auth/${ctx.env}/users/${encodeURIComponent(userId)}/access`, {
        method: "PUT",
        body: JSON.stringify({ roles: csv(options.roles), permissions: csv(options.permissions), ...(options.status && { status: options.status }) }),
      });
      console.log(`✔ Access updated for application user ${result.data?.userId || userId}.`);
    } catch (error: any) { console.error(`✖ ${error.message}`); process.exitCode = 1; }
  });

withServerTargetOptions(
  auth
    .command("user-delete <userId>")
    .description("Permanently delete an application user, their sessions, and memberships")
).action(async (userId: string, options: { server?: string; env?: string; local?: boolean; staging?: boolean; url?: string; token?: string }) => {
    try {
      const ctx = await withServer(options);
      await request<any>(ctx, `/system/servers/${encodeURIComponent(ctx.serverId)}/application-auth/${ctx.env}/users/${encodeURIComponent(userId)}`, {
        method: "DELETE",
      });
      console.log(`✔ Application user ${userId} deleted.`);
    } catch (error: any) { console.error(`✖ ${error.message}`); process.exitCode = 1; }
  });

const authOAuth = auth.command("oauth").description("Configure OAuth social login (Google/Apple out-of-the-box or custom, GitHub)");

withServerTargetOptions(
  authOAuth
    .command("enable <provider>")
    .description("Enable Google or Apple (managed out-of-the-box by default, or custom with --client-id) or GitHub OAuth")
    .option("--client-id <id>", "Custom OAuth client ID / Apple Services ID (optional for google/apple; required for github)")
    .option("--team-id <id>", "Apple 10-character Team ID (required for custom apple OAuth)")
    .option("--key-id <id>", "Apple 10-character Key ID (required for custom apple OAuth)")
    .option("--redirect-base-url <url>", "Frontend HTTPS base URL for /oauth/callback (optional if email publicBaseUrl is set)")
    .option("--allowed-redirect-urls <urls>", "Comma-separated additional allowlisted frontend URLs (e.g. preview + prod)")
    .option("--no-wait", "Print the dashboard link for custom client secret and exit without waiting")
).action(async (provider: string, options: { clientId?: string; teamId?: string; keyId?: string; redirectBaseUrl?: string; allowedRedirectUrls?: string; wait?: boolean; server?: string; env?: string; local?: boolean; staging?: boolean; url?: string; token?: string }) => {
  try {
    if (provider !== "google" && provider !== "github" && provider !== "apple") {
      throw new Error("Provider must be google, apple, or github.");
    }
    const project = readConfig();
    if (!project.applicationAuth?.enabled) throw new Error("Enable application auth first with backant auth add.");

    let normalizedRedirect: string | undefined;
    if (options.redirectBaseUrl) {
      const parsed = new URL(options.redirectBaseUrl);
      if (parsed.protocol !== "https:" && parsed.hostname !== "localhost" && parsed.hostname !== "127.0.0.1") {
        throw new Error("Redirect base URL must use HTTPS.");
      }
      normalizedRedirect = parsed.toString().replace(/\/$/, "");
    }

    const oauth = { ...(project.applicationAuth.oauth || {}) };
    if (normalizedRedirect) oauth.redirectBaseUrl = normalizedRedirect;
    if (options.allowedRedirectUrls) {
      const parsedAllowed: string[] = [];
      for (const raw of csv(options.allowedRedirectUrls)) {
        const parsed = new URL(raw);
        if (parsed.protocol !== "https:" && parsed.hostname !== "localhost" && parsed.hostname !== "127.0.0.1") {
          throw new Error("Allowed redirect URLs must use HTTPS (except localhost).");
        }
        if (!parsedAllowed.includes(parsed.origin)) parsedAllowed.push(parsed.origin);
      }
      if (parsedAllowed.length > 0) oauth.allowedRedirectBaseUrls = parsedAllowed;
    }

    const customClientId = options.clientId?.trim();
    if (provider === "github" && !customClientId) {
      throw new Error("--client-id is required for github OAuth.");
    }

    if ((provider === "google" || provider === "apple") && !customClientId) {
      oauth[provider] = { enabled: true, mode: "managed" };
      project.applicationAuth.oauth = oauth;
      writeConfig(project);
      const label = provider === "google" ? "Google" : "Apple";
      console.log(`✔ ${label} OAuth enabled (Out-of-the-Box / Backant Managed).`);
      if (!oauth.redirectBaseUrl && !project.applicationAuth.email?.publicBaseUrl) {
        console.log('Note: Set --redirect-base-url <https://your-app.com> (or configure email publicBaseUrl) before pushing.');
      }
      console.log("Next: run \"backant push\" to deploy.");
      return;
    }

    if (provider === "apple") {
      const teamId = options.teamId?.trim().toUpperCase() || "";
      const keyId = options.keyId?.trim().toUpperCase() || "";
      if (!/^[A-Z0-9]{10}$/.test(teamId)) throw new Error("--team-id must be a 10-character Apple Team ID.");
      if (!/^[A-Z0-9]{10}$/.test(keyId)) throw new Error("--key-id must be a 10-character Apple Key ID.");
      oauth.apple = { enabled: true, mode: "custom", clientId: customClientId, teamId, keyId };
    } else {
      oauth[provider] = { enabled: true, mode: "custom", clientId: customClientId };
    }
    project.applicationAuth.oauth = oauth;
    writeConfig(project);

    const secretKey =
      provider === "google"
        ? "GOOGLE_OAUTH_CLIENT_SECRET"
        : provider === "apple"
          ? "APPLE_OAUTH_PRIVATE_KEY"
          : "GITHUB_OAUTH_CLIENT_SECRET";
    console.log(`✔ ${provider} OAuth enabled (custom clientId).`);
    let ctx: Awaited<ReturnType<typeof withServer>> | null = null;
    try {
      ctx = await withServer(options);
    } catch {
      ctx = null;
    }
    if (ctx) {
      await ensureEnvironmentSecrets(ctx, [secretKey], {
        wait: options.wait !== false && process.env.CI !== "true",
      });
      console.log(`Next: run "backant push --env ${ctx.env}".`);
    } else {
      console.log(`Required secret: ${secretKey}`);
      console.log('Run "backant push" to deploy and connect the missing secret via dashboard link.');
    }
  } catch (error: any) { console.error(`✖ ${error.message}`); process.exitCode = 1; }
});

authOAuth
  .command("disable <provider>")
  .description("Disable an OAuth provider (google, apple, or github)")
  .action((provider: string) => {
    try {
      if (provider !== "google" && provider !== "github" && provider !== "apple") throw new Error("Provider must be google, apple, or github.");
      const project = readConfig();
      if (!project.applicationAuth?.oauth?.[provider]) {
        console.log(`${provider} OAuth is already disabled.`);
        return;
      }
      const oauth = { ...project.applicationAuth.oauth };
      delete oauth[provider];
      if (!oauth.google && !oauth.github && !oauth.apple) {
        delete project.applicationAuth.oauth;
      } else {
        project.applicationAuth.oauth = oauth;
      }
      writeConfig(project);
      console.log(`✔ ${provider} OAuth disabled. Run "backant push" to update the server.`);
    } catch (error: any) { console.error(`✖ ${error.message}`); process.exitCode = 1; }
  });

export { auth as applicationAuthCommand };
