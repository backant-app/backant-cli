import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Command } from "commander";
import { reportApiPlatformError } from "./error-reporter.js";

export const DEFAULT_API_URL = "https://api.backant.app";
export const STAGING_API_URL = "https://staging-api.backant.app";
export const LOCAL_API_URL = "http://localhost:3000";

export const DEFAULT_DASHBOARD_URL = "https://app.backant.app";
export const STAGING_DASHBOARD_URL = "https://staging-app.backant.app";
export const LOCAL_DASHBOARD_URL = "http://localhost:3188";

export type ConnectionTarget = "local" | "staging" | "cloud" | `custom:${string}`;

export interface AuthProfile {
  apiUrl: string;
  accessToken: string;
  email?: string;
  userId?: string;
  tenantId?: string;
  loggedInAt?: string;
}

export interface SavedAuthProfile extends AuthProfile {
  target: ConnectionTarget;
  label: string;
  dashboardUrl: string;
}

export interface PlatformMeProfile {
  id: string;
  email: string;
  tenantId: string;
  emailVerified?: boolean;
  mfaEnabled?: boolean;
  createdAt?: string;
}

export interface RemoteServerInfo {
  id: string;
  name: string;
  ownerId?: string;
  tenantId?: string;
  createdAt?: string;
}

export interface ConnectionOptions {
  local?: boolean;
  staging?: boolean;
  url?: string;
  token?: string;
}

export function normalizeApiUrl(value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value.trim());
  } catch {
    throw new Error(`Invalid BE Studio API URL: ${value}`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("BE Studio API URL must use HTTP or HTTPS.");
  }

  parsed.search = "";
  parsed.hash = "";
  parsed.pathname = parsed.pathname.replace(/\/+$/, "").replace(/\/api$/i, "");
  return parsed.toString().replace(/\/$/, "");
}

function assertSingleTarget(
  options: Pick<ConnectionOptions, "local" | "staging" | "url">
): void {
  const selected = [options.local, options.staging, Boolean(options.url?.trim())].filter(
    Boolean
  ).length;
  if (selected > 1) {
    throw new Error("Use only one of --local, --staging, or --url.");
  }
}

export function getTargetApiUrl(
  options: Pick<ConnectionOptions, "local" | "staging" | "url"> = {}
): string {
  assertSingleTarget(options);
  if (
    !options.local &&
    !options.staging &&
    !options.url?.trim() &&
    process.env.BESTUDIO_API_URL?.trim()
  ) {
    throw new Error(
      "BESTUDIO_API_URL is no longer used for target selection. Use --staging for staging, --local for local BE Studio, or omit for Cloud (production)."
    );
  }
  if (options.local) return LOCAL_API_URL;
  if (options.staging) return STAGING_API_URL;
  return normalizeApiUrl(options.url?.trim() || DEFAULT_API_URL);
}

export function getConnectionTarget(
  options: Pick<ConnectionOptions, "local" | "staging" | "url"> = {}
): ConnectionTarget {
  const apiUrl = getTargetApiUrl(options);
  if (options.local || apiUrl === normalizeApiUrl(LOCAL_API_URL)) return "local";
  if (options.staging || apiUrl === normalizeApiUrl(STAGING_API_URL)) return "staging";
  if (apiUrl === normalizeApiUrl(DEFAULT_API_URL)) return "cloud";
  return `custom:${apiUrl}`;
}

export function describeConnectionTarget(
  options: Pick<ConnectionOptions, "local" | "staging" | "url"> = {}
): string {
  if (options.local) return "local BE Studio";
  if (options.staging) return "staging";
  if (options.url?.trim()) return "custom API target";
  return "BE Studio Cloud (production)";
}

export function loginCommandHint(
  options: Pick<ConnectionOptions, "local" | "staging" | "url"> = {}
): string {
  if (options.local) return "backant login --local";
  if (options.staging) return "backant login --staging";
  if (options.url?.trim()) return `backant login --url ${options.url.trim()}`;
  return "backant login";
}

/** Shared --staging / --local / --url flags for remote commands. */
export function addTargetOptions(command: Command): Command {
  return command
    .option(
      "--staging",
      `Target staging BE Studio at ${STAGING_API_URL}`
    )
    .option("--local", `Target local BE Studio at ${LOCAL_API_URL}`)
    .option(
      "--url <apiUrl>",
      "API URL for a custom BE Studio instance; cannot be combined with --staging or --local"
    );
}

function authDirectory(): string {
  return path.join(os.homedir(), ".bestudio");
}

function legacyAuthPath(): string {
  return path.join(authDirectory(), "auth.json");
}

function targetProfilePath(target: ConnectionTarget): string {
  const directory = path.join(authDirectory(), "auth");
  if (target === "local" || target === "staging" || target === "cloud") {
    return path.join(directory, `${target}.json`);
  }
  const key = createHash("sha256").update(target).digest("hex");
  return path.join(directory, `${key}.json`);
}

function readMatchingProfile(filePath: string, apiUrl: string): AuthProfile | null {
  try {
    const value = JSON.parse(fs.readFileSync(filePath, "utf8")) as AuthProfile;
    if (
      typeof value.apiUrl !== "string" ||
      normalizeApiUrl(value.apiUrl) !== apiUrl ||
      typeof value.accessToken !== "string" ||
      value.accessToken.length === 0
    ) {
      return null;
    }
    return { ...value, apiUrl };
  } catch {
    return null;
  }
}

export function loadAuthForTarget(target: ConnectionTarget, apiUrl: string): AuthProfile | null {
  const normalizedUrl = normalizeApiUrl(apiUrl);
  const profile = readMatchingProfile(targetProfilePath(target), normalizedUrl);
  if (profile) return profile;

  // Backward compatibility: reuse the old single auth.json only for its own
  // recorded API URL. Never send its token to a different target.
  return readMatchingProfile(legacyAuthPath(), normalizedUrl);
}

export function saveAuthProfile(
  target: ConnectionTarget,
  apiUrl: string,
  profile: Omit<AuthProfile, "apiUrl">
): void {
  const normalizedUrl = normalizeApiUrl(apiUrl);
  const directory = path.join(authDirectory(), "auth");
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(directory, 0o700);
  } catch {
    // Some filesystems do not support chmod; the profile file is still private.
  }

  const filePath = targetProfilePath(target);
  const temporaryPath = `${filePath}.${process.pid}.tmp`;
  const contents =
    JSON.stringify(
      { ...profile, apiUrl: normalizedUrl },
      null,
      2
    ) + "\n";
  fs.writeFileSync(temporaryPath, contents, { encoding: "utf8", mode: 0o600 });
  fs.renameSync(temporaryPath, filePath);
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // Keep login working on filesystems that do not expose POSIX permissions.
  }
}

export function resolveConnection(options: ConnectionOptions = {}) {
  const apiUrl = getTargetApiUrl(options);
  const target = getConnectionTarget(options);
  const explicitToken = options.token?.trim();

  if (!explicitToken && process.env.BESTUDIO_TOKEN?.trim()) {
    throw new Error(
      "BESTUDIO_TOKEN is not used because tokens are scoped to an API URL. Run `backant login` for the selected target."
    );
  }

  const auth = loadAuthForTarget(target, apiUrl);
  const accessToken = explicitToken || auth?.accessToken;
  if (!accessToken) {
    throw new Error(
      `Not logged in to ${describeConnectionTarget(options)}. Run \`${loginCommandHint(options)}\` first.`
    );
  }

  return { ...auth, apiUrl, accessToken, target };
}

export function getDashboardBaseUrl(apiUrl: string): string {
  const normalized = normalizeApiUrl(apiUrl);
  if (normalized === normalizeApiUrl(DEFAULT_API_URL)) return DEFAULT_DASHBOARD_URL;
  if (normalized === normalizeApiUrl(STAGING_API_URL)) return STAGING_DASHBOARD_URL;
  if (normalized === normalizeApiUrl(LOCAL_API_URL)) return LOCAL_DASHBOARD_URL;
  try {
    const parsed = new URL(normalized);
    if (parsed.hostname.startsWith("api.")) {
      return `${parsed.protocol}//app.${parsed.hostname.slice(4)}`;
    }
    if (parsed.hostname.startsWith("staging-api.")) {
      return `${parsed.protocol}//staging-app.${parsed.hostname.slice(12)}`;
    }
  } catch {
    // fallback below
  }
  return normalized;
}

export function getServerDashboardUrl(
  apiUrl: string,
  serverId: string,
  env = "dev"
): { detailsUrl: string; studioUrl: string; dashboardUrl: string } {
  const base = getDashboardBaseUrl(apiUrl);
  return {
    dashboardUrl: `${base}/dashboard`,
    detailsUrl: `${base}/dashboard/servers/${encodeURIComponent(serverId)}`,
    studioUrl: `${base}/backend-studio/overview?serverId=${encodeURIComponent(
      serverId
    )}&env=${encodeURIComponent(env)}`,
  };
}

export function targetLabel(target: ConnectionTarget): string {
  if (target === "cloud") return "Cloud (Production)";
  if (target === "staging") return "Staging";
  if (target === "local") return "Local";
  return `Custom (${target.slice("custom:".length)})`;
}

export function targetFromApiUrl(apiUrl: string): ConnectionTarget {
  const normalized = normalizeApiUrl(apiUrl);
  if (normalized === normalizeApiUrl(DEFAULT_API_URL)) return "cloud";
  if (normalized === normalizeApiUrl(STAGING_API_URL)) return "staging";
  if (normalized === normalizeApiUrl(LOCAL_API_URL)) return "local";
  return `custom:${normalized}`;
}

export function listSavedAuthProfiles(): SavedAuthProfile[] {
  const results: SavedAuthProfile[] = [];
  const seen = new Set<string>();
  const authDir = path.join(authDirectory(), "auth");

  const standardTargets: Array<{ target: ConnectionTarget; apiUrl: string }> = [
    { target: "cloud", apiUrl: DEFAULT_API_URL },
    { target: "staging", apiUrl: STAGING_API_URL },
    { target: "local", apiUrl: LOCAL_API_URL },
  ];

  for (const item of standardTargets) {
    const profile = loadAuthForTarget(item.target, item.apiUrl);
    if (profile) {
      seen.add(normalizeApiUrl(profile.apiUrl));
      results.push({
        ...profile,
        target: item.target,
        label: targetLabel(item.target),
        dashboardUrl: `${getDashboardBaseUrl(profile.apiUrl)}/dashboard`,
      });
    }
  }

  if (fs.existsSync(authDir)) {
    for (const file of fs.readdirSync(authDir)) {
      if (!file.endsWith(".json")) continue;
      if (["cloud.json", "staging.json", "local.json"].includes(file)) continue;
      try {
        const raw = JSON.parse(
          fs.readFileSync(path.join(authDir, file), "utf8")
        ) as AuthProfile;
        if (!raw.apiUrl || !raw.accessToken) continue;
        const normalized = normalizeApiUrl(raw.apiUrl);
        if (seen.has(normalized)) continue;
        seen.add(normalized);
        const target = targetFromApiUrl(normalized);
        results.push({
          ...raw,
          apiUrl: normalized,
          target,
          label: targetLabel(target),
          dashboardUrl: `${getDashboardBaseUrl(normalized)}/dashboard`,
        });
      } catch {
        // ignore unreadable profile
      }
    }
  }

  return results;
}

export function updateSavedProfileEmail(
  target: ConnectionTarget,
  apiUrl: string,
  email: string
): void {
  const existing = loadAuthForTarget(target, apiUrl);
  if (!existing || existing.email === email) return;
  const { apiUrl: _ignored, ...rest } = existing;
  saveAuthProfile(target, apiUrl, { ...rest, email });
}

export async function fetchPlatformMe(
  apiUrl: string,
  accessToken: string,
  timeoutMs = 5000
): Promise<{
  ok: boolean;
  status?: number;
  profile?: PlatformMeProfile;
  error?: string;
}> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${normalizeApiUrl(apiUrl)}/auth/me`, {
      method: "GET",
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: controller.signal,
    });
    const body = (await response.json().catch(() => ({}))) as {
      success?: boolean;
      data?: PlatformMeProfile;
      error?: string;
      traceId?: string;
    };
    if (!response.ok || body.success === false || !body.data) {
      const errorMsg =
        typeof body.error === "string" ? body.error : `HTTP ${response.status}`;
      if (response.status >= 500) {
        const traceId =
          response.headers.get("x-backant-trace-id")?.trim() ||
          (typeof body.traceId === "string" ? body.traceId : undefined);
        await reportApiPlatformError({
          apiUrl,
          accessToken,
          target: targetFromApiUrl(apiUrl),
          command: process.argv[2] || "whoami",
          method: "GET",
          endpointPath: "/auth/me",
          httpStatus: response.status,
          traceId,
          errorMessage: errorMsg,
        });
      }
      return {
        ok: false,
        status: response.status,
        error: errorMsg,
      };
    }
    return { ok: true, status: response.status, profile: body.data };
  } catch (error: any) {
    return {
      ok: false,
      error:
        error?.name === "AbortError"
          ? "Request timed out"
          : error?.message || "Unreachable",
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchRemoteServers(
  apiUrl: string,
  accessToken: string,
  timeoutMs = 5000
): Promise<{
  ok: boolean;
  status?: number;
  servers?: RemoteServerInfo[];
  error?: string;
}> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${normalizeApiUrl(apiUrl)}/system/servers`, {
      method: "GET",
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: controller.signal,
    });
    const body = (await response.json().catch(() => ({}))) as {
      success?: boolean;
      data?: RemoteServerInfo[];
      error?: string;
      traceId?: string;
    };
    if (!response.ok || body.success === false) {
      const errorMsg =
        typeof body.error === "string" ? body.error : `HTTP ${response.status}`;
      if (response.status >= 500) {
        const traceId =
          response.headers.get("x-backant-trace-id")?.trim() ||
          (typeof body.traceId === "string" ? body.traceId : undefined);
        await reportApiPlatformError({
          apiUrl,
          accessToken,
          target: targetFromApiUrl(apiUrl),
          command: process.argv[2] || "projects",
          method: "GET",
          endpointPath: "/system/servers",
          httpStatus: response.status,
          traceId,
          errorMessage: errorMsg,
        });
      }
      return {
        ok: false,
        status: response.status,
        error: errorMsg,
      };
    }
    return {
      ok: true,
      status: response.status,
      servers: Array.isArray(body.data) ? body.data : [],
    };
  } catch (error: any) {
    return {
      ok: false,
      error:
        error?.name === "AbortError"
          ? "Request timed out"
          : error?.message || "Unreachable",
    };
  } finally {
    clearTimeout(timer);
  }
}
