import { request, withServer } from "../commands/data-exploration.js";

export type SecretTargetContext = Awaited<ReturnType<typeof withServer>>;

export type EmailProviderName = "resend" | "smtp" | "ses";

const EMAIL_PROVIDER_SECRETS: Record<EmailProviderName, string[]> = {
  resend: ["EMAIL_RESEND_API_KEY"],
  smtp: ["EMAIL_SMTP_USERNAME", "EMAIL_SMTP_PASSWORD"],
  ses: ["EMAIL_SES_ACCESS_KEY_ID", "EMAIL_SES_SECRET_ACCESS_KEY"],
};

export function getRequiredEmailSecrets(provider: string | undefined): string[] {
  if (provider === "resend" || provider === "smtp" || provider === "ses") {
    return EMAIL_PROVIDER_SECRETS[provider];
  }
  return [];
}

export function resolveDashboardBaseUrl(apiUrl: string): string {
  if (apiUrl.includes("staging")) return "https://staging-app.backant.app";
  if (apiUrl.includes("localhost") || apiUrl.includes("127.0.0.1")) return "http://localhost:3000";
  return "https://app.backant.app";
}

export function buildConnectSecretUrl(ctx: SecretTargetContext, names: string[]): string {
  const appBase = resolveDashboardBaseUrl(ctx.apiUrl);
  const query = new URLSearchParams({
    serverId: ctx.serverId,
    env: ctx.env,
  });
  if (names.length === 1) {
    query.set("key", names[0]);
  } else {
    query.set("keys", names.join(","));
  }
  return `${appBase}/connect/secret?${query.toString()}`;
}

export async function listConfiguredSecretNames(ctx: SecretTargetContext): Promise<Set<string>> {
  const res = await request<any>(
    ctx,
    `/system/servers/${encodeURIComponent(ctx.serverId)}/environments/${ctx.env}/secrets`,
  );
  const items: Array<{ name: string; configured: boolean }> = res.data?.secrets || [];
  return new Set(items.filter((item) => item.configured).map((item) => item.name));
}

export interface EnsureSecretsOptions {
  wait?: boolean;
  timeoutSeconds?: number;
  silentIfConfigured?: boolean;
}

/**
 * Checks whether all requested environment secrets are configured.
 * If any are missing, prints a single dashboard link (supporting Account Vault or manual entry)
 * and polls until they are configured unless wait === false.
 */
export async function ensureEnvironmentSecrets(
  ctx: SecretTargetContext,
  rawNames: string[],
  options: EnsureSecretsOptions = {},
): Promise<{ configured: boolean; missing: string[] }> {
  const names = Array.from(new Set(rawNames.map((n) => n.trim().toUpperCase()).filter(Boolean)));
  if (names.length === 0) {
    return { configured: true, missing: [] };
  }

  let configuredSet = await listConfiguredSecretNames(ctx);
  let missing = names.filter((n) => !configuredSet.has(n));
  if (missing.length === 0) {
    if (!options.silentIfConfigured) {
      console.log(`✔ Secret${names.length > 1 ? "s" : ""} already configured for ${ctx.env}: ${names.join(", ")}`);
    }
    return { configured: true, missing: [] };
  }

  const link = buildConnectSecretUrl(ctx, missing);
  console.log(`Missing secret${missing.length > 1 ? "s" : ""} for ${ctx.env}: ${missing.join(", ")}`);
  console.log(`Open this link to connect from your Account Vault or enter them:\n  ${link}`);

  if (options.wait === false) {
    return { configured: false, missing };
  }

  const timeoutMs = Math.max(10, options.timeoutSeconds ?? 300) * 1000;
  const deadline = Date.now() + timeoutMs;
  console.log("Waiting for confirmation in the dashboard...");
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 2500));
    configuredSet = await listConfiguredSecretNames(ctx);
    missing = names.filter((n) => !configuredSet.has(n));
    if (missing.length === 0) {
      console.log(`✔ Connected for ${ctx.env}: ${names.join(", ")}`);
      return { configured: true, missing: [] };
    }
  }
  throw new Error(`Timed out waiting for ${missing.join(", ")} to be configured.`);
}
