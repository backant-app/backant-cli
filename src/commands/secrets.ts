import { Command } from "commander";
import { addTargetOptions } from "../utils/connection.js";
import { request, withServer } from "./data-exploration.js";

const secrets = new Command("secrets").description("Manage encrypted server environment secrets");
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

targetOptions(secrets.command("list")).action(async (options: { server?: string; env?: string; local?: boolean; staging?: boolean; url?: string; token?: string }) => {
  try {
    const ctx = await withServer(options);
    const result = await request<any>(ctx, `/system/servers/${encodeURIComponent(ctx.serverId)}/environments/${ctx.env}/secrets`);
    console.log(JSON.stringify({ env: ctx.env, secrets: result.data.secrets }, null, 2));
  } catch (error: any) { console.error("✖ " + error.message); process.exitCode = 1; }
});

targetOptions(secrets.command("set <name>").requiredOption("--from-env <variable>", "Read the secret from this local environment variable")).action(async (name: string, options: { fromEnv: string; server?: string; env?: string; local?: boolean; staging?: boolean; url?: string; token?: string }) => {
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

targetOptions(secrets.command("link <name>")).action(async (name: string, options: { server?: string; env?: string; local?: boolean; staging?: boolean; url?: string; token?: string }) => {
  try {
    const ctx = await withServer(options);
    const result = await request<any>(ctx, `/system/servers/${encodeURIComponent(ctx.serverId)}/environments/${ctx.env}/secrets/link`, {
      method: "POST", body: JSON.stringify({ names: [name] }),
    });
    console.log("✔ Linked from Account Vault for " + ctx.env + ": " + result.data.linked.join(", "));
  } catch (error: any) { console.error("✖ " + error.message); process.exitCode = 1; }
});

targetOptions(
  secrets
    .command("ensure <name>")
    .option("--no-wait", "Print the dashboard link and exit immediately without polling")
    .option("--timeout <seconds>", "Maximum seconds to wait for browser confirmation", "300")
).action(async (name: string, options: { wait?: boolean; timeout?: string; server?: string; env?: string; local?: boolean; staging?: boolean; url?: string; token?: string }) => {
  try {
    const ctx = await withServer(options);
    const check = async () => {
      const res = await request<any>(ctx, `/system/servers/${encodeURIComponent(ctx.serverId)}/environments/${ctx.env}/secrets`);
      const items: Array<{ name: string; configured: boolean }> = res.data?.secrets || [];
      return items.some((item) => item.name === name && item.configured);
    };
    if (await check()) {
      console.log(`✔ Secret ${name} is already configured for ${ctx.env}.`);
      return;
    }

    const appBase = ctx.apiUrl.includes("staging")
      ? "https://staging-app.backant.app"
      : ctx.apiUrl.includes("localhost") || ctx.apiUrl.includes("127.0.0.1")
        ? "http://localhost:3000"
        : "https://app.backant.app";
    const link = `${appBase}/backend-studio/settings?serverId=${encodeURIComponent(ctx.serverId)}&env=${encodeURIComponent(ctx.env)}&tab=email-secrets&missing=${encodeURIComponent(name)}`;
    console.log(`Secret ${name} is not configured for ${ctx.env}.`);
    console.log(`Open this link to link from your Account Vault or add it:\n  ${link}`);

    if (options.wait === false) return;

    const timeoutMs = Math.max(10, Number(options.timeout) || 300) * 1000;
    const deadline = Date.now() + timeoutMs;
    console.log("Waiting for confirmation in the dashboard...");
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 2500));
      if (await check()) {
        console.log(`✔ Secret ${name} is now configured for ${ctx.env}.`);
        return;
      }
    }
    throw new Error(`Timed out waiting for ${name} to be configured.`);
  } catch (error: any) { console.error("✖ " + error.message); process.exitCode = 1; }
});

targetOptions(secrets.command("unset <name>")).action(async (name: string, options: { server?: string; env?: string; local?: boolean; staging?: boolean; url?: string; token?: string }) => {
  try {
    const ctx = await withServer(options);
    await request<any>(ctx, `/system/servers/${encodeURIComponent(ctx.serverId)}/environments/${ctx.env}/secrets/${encodeURIComponent(name)}`, { method: "DELETE" });
    console.log("✔ Secret removed for " + ctx.env + ": " + name);
  } catch (error: any) { console.error("✖ " + error.message); process.exitCode = 1; }
});

export { secrets as secretsCommand };
