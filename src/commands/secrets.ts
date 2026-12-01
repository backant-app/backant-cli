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

targetOptions(secrets.command("unset <name>")).action(async (name: string, options: { server?: string; env?: string; local?: boolean; staging?: boolean; url?: string; token?: string }) => {
  try {
    const ctx = await withServer(options);
    await request<any>(ctx, `/system/servers/${encodeURIComponent(ctx.serverId)}/environments/${ctx.env}/secrets/${encodeURIComponent(name)}`, { method: "DELETE" });
    console.log("✔ Secret removed for " + ctx.env + ": " + name);
  } catch (error: any) { console.error("✖ " + error.message); process.exitCode = 1; }
});

export { secrets as secretsCommand };
