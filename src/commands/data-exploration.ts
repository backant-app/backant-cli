import { Command } from "commander";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

type Environment = "dev" | "staging" | "prod" | "test";
type AuthData = { apiUrl: string; accessToken: string };
export type Options = {
  env?: string;
  server?: string;
  url?: string;
  token?: string;
  json?: boolean;
};
type ApiResponse = { success?: boolean; data?: any; error?: string };

const environments: Environment[] = ["dev", "staging", "prod"];
const sensitiveName = /(password|passwd|secret|token|api.?key|authorization|cookie|email|phone|address|ssn|first.?name|last.?name)/i;

function isSensitiveField(name: string): boolean {
  const normalized = name.replace(/[^a-z0-9]/gi, "").toLowerCase();
  return sensitiveName.test(name) || ["name", "fullname", "firstname", "lastname"].includes(normalized);
}

function loadAuth(): AuthData | null {
  try {
    return JSON.parse(fs.readFileSync(path.join(os.homedir(), ".bestudio", "auth.json"), "utf8"));
  } catch {
    return null;
  }
}

function projectServerId(): string | undefined {
  try {
    const snapshot = JSON.parse(fs.readFileSync(path.join(process.cwd(), ".bestudio", "snapshot.json"), "utf8"));
    return typeof snapshot.serverId === "string" ? snapshot.serverId : undefined;
  } catch {
    return undefined;
  }
}

export function context(options: Options) {
  const env = options.env || process.env.BESTUDIO_ENV || "dev";
  if (!environments.includes(env as Environment)) {
    throw new Error(`Invalid environment "${env}". Choose dev, staging, or prod.`);
  }
  const auth = loadAuth();
  const apiUrl = (options.url || process.env.BESTUDIO_API_URL || auth?.apiUrl || "").replace(/\/+$/, "");
  const token = options.token || process.env.BESTUDIO_TOKEN || auth?.accessToken;
  if (!apiUrl || !token) throw new Error("Not logged in. Run `bestudio login`.");
  let serverId = options.server || projectServerId();
  if (!serverId) throw new Error("No server selected. Pass --server <id-or-name> or run from a project with .bestudio/snapshot.json.");
  return { env: env as Environment, apiUrl: apiUrl.replace(/\/api$/i, ""), token, serverId };
}

export async function request<T = any>(ctx: ReturnType<typeof context>, pathname: string, init?: RequestInit): Promise<T> {
  const url = new URL(`${ctx.apiUrl}${pathname}`);
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      headers: {
        Authorization: `Bearer ${ctx.token}`,
        "Content-Type": "application/json",
        ...init?.headers,
      },
    });
  } catch (error: any) {
    throw new Error(`Network error: ${error?.message || "Failed to connect to BE Studio"}`);
  }
  let body: ApiResponse;
  try { body = await response.json() as ApiResponse; }
  catch { throw new Error(`BE Studio returned a non-JSON response (HTTP ${response.status}).`); }
  if (!response.ok || body.success === false) {
    throw new Error(body.error || `BE Studio request failed (HTTP ${response.status}).`);
  }
  return body as T;
}

async function resolveServer(ctx: ReturnType<typeof context>): Promise<string> {
  // Server IDs in BE Studio are opaque strings; resolve a name via the existing authenticated server list.
  const looksLikeId = /^(server-|[0-9a-f]{8}-[0-9a-f-]{27,})/i.test(ctx.serverId);
  if (looksLikeId) return ctx.serverId;
  const response = await request<ApiResponse>(ctx, "/system/servers");
  const servers = Array.isArray(response.data) ? response.data : response.data?.servers;
  const found = Array.isArray(servers) ? servers.find((item: any) => item?.name === ctx.serverId || item?.id === ctx.serverId || item?._id === ctx.serverId) : undefined;
  if (!found) throw new Error(`Server "${ctx.serverId}" was not found in your accessible server list.`);
  const id = found.id || found._id;
  if (typeof id !== "string") throw new Error(`Server "${ctx.serverId}" did not include a usable ID.`);
  return id;
}

export async function withServer(options: Options) {
  const ctx = context(options);
  ctx.serverId = await resolveServer(ctx);
  return ctx;
}
