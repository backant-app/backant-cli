import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULT_API_URL = "https://api.backant.app";
export const LOCAL_API_URL = "http://localhost:3000";

export type ConnectionTarget = "local" | "cloud" | `custom:${string}`;

export interface AuthProfile {
  apiUrl: string;
  accessToken: string;
  userId?: string;
  tenantId?: string;
  loggedInAt?: string;
}

export interface ConnectionOptions {
  local?: boolean;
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

export function getTargetApiUrl(options: Pick<ConnectionOptions, "local" | "url"> = {}): string {
  if (options.local && options.url?.trim()) {
    throw new Error("Use either --local or --url, not both.");
  }
  if (!options.local && !options.url?.trim() && process.env.BESTUDIO_API_URL?.trim()) {
    throw new Error("BESTUDIO_API_URL is no longer used for target selection. Use --local for local BE Studio or omit it for Cloud.");
  }
  if (options.local) return LOCAL_API_URL;
  return normalizeApiUrl(options.url?.trim() || DEFAULT_API_URL);
}

export function getConnectionTarget(options: Pick<ConnectionOptions, "local" | "url"> = {}): ConnectionTarget {
  const apiUrl = getTargetApiUrl(options);
  if (options.local || apiUrl === normalizeApiUrl(LOCAL_API_URL)) return "local";
  if (apiUrl === normalizeApiUrl(DEFAULT_API_URL)) return "cloud";
  return `custom:${apiUrl}`;
}

function authDirectory(): string {
  return path.join(os.homedir(), ".bestudio");
}

function legacyAuthPath(): string {
  return path.join(authDirectory(), "auth.json");
}

function targetProfilePath(target: ConnectionTarget): string {
  const directory = path.join(authDirectory(), "auth");
  if (target === "local" || target === "cloud") {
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

export function saveAuthProfile(target: ConnectionTarget, apiUrl: string, profile: Omit<AuthProfile, "apiUrl">): void {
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
  const contents = JSON.stringify(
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
      "BESTUDIO_TOKEN is not used because tokens are scoped to an API URL. Run `bestudio login` for the selected target."
    );
  }

  const auth = loadAuthForTarget(target, apiUrl);
  const accessToken = explicitToken || auth?.accessToken;
  if (!accessToken) {
    throw new Error(
      `Not logged in to ${options.local ? "local" : options.url ? "custom API target" : "BE Studio Cloud"}. Run \`bestudio login${options.local ? " --local" : options.url ? ` --url ${options.url}` : ""}\` first.`
    );
  }

  return { ...auth, apiUrl, accessToken, target };
}
