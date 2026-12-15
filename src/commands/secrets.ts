import { Command } from "commander";
import { addTargetOptions } from "../utils/connection.js";
import { ensureEnvironmentSecrets } from "../utils/secret-ensure.js";
import { request, withServer } from "./data-exploration.js";

const secrets = new Command("secrets")
  .description("Manage encrypted server environment secrets")
  .addHelpText(
    "after",
    [
      "",
      "Recommended workflow (interactive & AI agents):",
      '  Run "backant secrets ensure <KEY> --env <env>" to verify a secret and, if missing,',
      "  print a browser dashboard link (Account Vault or manual entry) and wait for confirmation.",
      '  Reserve "secrets set --from-env" for CI/automation where the value is already in a local env var.',
    ].join("\n")
  );
const targetOptions = (command: Command) =>
  addTargetOptions(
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

targetOptions(
  secrets
    .command("list")
    .description("List configured secret names and sources (values are never returned)")
).action(async (options: { server?: string; env?: string; local?: boolean; staging?: boolean; url?: string; token?: string }) => {
  try {
    const ctx = await withServer(options);
    const result = await request<any>(ctx, `/system/servers/${encodeURIComponent(ctx.serverId)}/environments/${ctx.env}/secrets`);
    const secretsList = (result.data?.secrets || []).map((item: any) => ({
      name: item.name,
      configured: item.configured,
      source: item.source === "vault" ? `vault:${item.vaultAlias || "default"}` : (item.source || "env"),
    }));
    console.log(
      JSON.stringify(
        {
          env: ctx.env,
          secrets: secretsList,
          hint: `Use "backant secrets ensure <KEY> --env ${ctx.env}" to configure a missing secret via dashboard link.`,
        },
        null,
        2
      )
    );
  } catch (error: any) { console.error("✖ " + error.message); process.exitCode = 1; }
});

targetOptions(
  secrets
    .command("set <name>")
    .description("CI/automation: upload a secret from a local env var (--from-env); prefer 'ensure' for interactive/agent flows")
    .requiredOption("--from-env <variable>", "Read the secret from this local environment variable")
).action(async (name: string, options: { fromEnv: string; server?: string; env?: string; local?: boolean; staging?: boolean; url?: string; token?: string }) => {
  try {
    const value = process.env[options.fromEnv];
    if (!value) throw new Error("The requested environment variable is not set or empty.");
    const ctx = await withServer(options);
    const result = await request<any>(ctx, `/system/servers/${encodeURIComponent(ctx.serverId)}/environments/${ctx.env}/secrets`, {
      method: "PUT", body: JSON.stringify({ secrets: { [name]: value } }),
    });
    console.log("✔ Secret stored for " + ctx.env + ": " + result.data.configured.join(", "));
  } catch (error: any) { console.error("✖ " + error.message); process.exitCode = 1; }
});

targetOptions(
  secrets
    .command("link <name>")
    .description("Link an existing secret from your Account Vault to this environment")
    .option("--alias <alias>", "Account Vault label/alias to link (default: default)")
).action(async (name: string, options: { alias?: string; server?: string; env?: string; local?: boolean; staging?: boolean; url?: string; token?: string }) => {
  try {
    const ctx = await withServer(options);
    const result = await request<any>(ctx, `/system/servers/${encodeURIComponent(ctx.serverId)}/environments/${ctx.env}/secrets/link`, {
      method: "POST",
      body: JSON.stringify({ items: [{ name, ...(options.alias ? { alias: options.alias } : {}) }] }),
    });
    const linkedInfo = (result.data?.items || []).map((it: any) => `${it.name} (${it.alias})`).join(", ") || result.data?.linked?.join(", ");
    console.log("✔ Linked from Account Vault for " + ctx.env + ": " + linkedInfo);
  } catch (error: any) { console.error("✖ " + error.message); process.exitCode = 1; }
});

targetOptions(
  secrets
    .command("ensure <names...>")
    .description("Recommended: check if secret(s) exist; if missing, print a dashboard link to add/link them and wait for confirmation")
    .option("--no-wait", "Print the dashboard link and exit immediately without polling")
    .option("--timeout <seconds>", "Maximum seconds to wait for browser confirmation", "300")
).action(async (names: string[], options: { wait?: boolean; timeout?: string; server?: string; env?: string; local?: boolean; staging?: boolean; url?: string; token?: string }) => {
  try {
    const ctx = await withServer(options);
    await ensureEnvironmentSecrets(ctx, names, {
      wait: options.wait,
      timeoutSeconds: Number(options.timeout) || 300,
    });
  } catch (error: any) { console.error("✖ " + error.message); process.exitCode = 1; }
});

targetOptions(
  secrets
    .command("unset <name>")
    .description("Remove a secret from this environment")
).action(async (name: string, options: { server?: string; env?: string; local?: boolean; staging?: boolean; url?: string; token?: string }) => {
  try {
    const ctx = await withServer(options);
    await request<any>(ctx, `/system/servers/${encodeURIComponent(ctx.serverId)}/environments/${ctx.env}/secrets/${encodeURIComponent(name)}`, { method: "DELETE" });
    console.log("✔ Secret removed for " + ctx.env + ": " + name);
  } catch (error: any) { console.error("✖ " + error.message); process.exitCode = 1; }
});

export { secrets as secretsCommand };
