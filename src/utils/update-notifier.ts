import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const CLI_PACKAGE_NAME = "backant-cli";
const REGISTRY_LATEST_URL = `https://registry.npmjs.org/${CLI_PACKAGE_NAME}/latest`;
const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000; // 24 hours

export interface UpdateCache {
  checkedAt: string;
  latestVersion: string;
}

export interface UpdateInfo {
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
}

function parseVersion(version: string): {
  major: number;
  minor: number;
  patch: number;
  prerelease: string;
} | null {
  const cleaned = version.trim().replace(/^v/i, "");
  const match = cleaned.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] || "",
  };
}

export function compareSemver(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return 0;

  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1;
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1;
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1;

  if (pa.prerelease === pb.prerelease) return 0;
  if (!pa.prerelease) return 1; // stable > prerelease
  if (!pb.prerelease) return -1;
  return pa.prerelease < pb.prerelease ? -1 : 1;
}

export function isUpdateAvailable(
  currentVersion: string,
  latestVersion: string | null | undefined
): boolean {
  if (!latestVersion) return false;
  return compareSemver(currentVersion, latestVersion) < 0;
}

function cacheFilePath(): string {
  return path.join(os.homedir(), ".bestudio", "update-check.json");
}

export function readUpdateCache(): UpdateCache | null {
  try {
    const raw = JSON.parse(
      fs.readFileSync(cacheFilePath(), "utf8")
    ) as UpdateCache;
    if (
      typeof raw?.checkedAt === "string" &&
      typeof raw?.latestVersion === "string" &&
      raw.latestVersion.trim().length > 0
    ) {
      return raw;
    }
  } catch {
    // ignore missing/corrupt cache
  }
  return null;
}

export function writeUpdateCache(latestVersion: string): void {
  try {
    const file = cacheFilePath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    const payload: UpdateCache = {
      checkedAt: new Date().toISOString(),
      latestVersion,
    };
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2) + "\n", "utf8");
    fs.renameSync(tmp, file);
  } catch {
    // best-effort cache write
  }
}

export async function fetchLatestCliVersion(
  timeoutMs = 2000
): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  if (typeof timer.unref === "function") timer.unref();

  try {
    const res = await fetch(REGISTRY_LATEST_URL, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { version?: string };
    return typeof body?.version === "string" ? body.version.trim() : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function getCachedUpdateInfo(currentVersion: string): UpdateInfo {
  const cache = readUpdateCache();
  const latestVersion = cache?.latestVersion || null;
  return {
    currentVersion,
    latestVersion,
    updateAvailable: isUpdateAvailable(currentVersion, latestVersion),
  };
}

export async function checkForUpdate(
  currentVersion: string,
  options: { force?: boolean; timeoutMs?: number } = {}
): Promise<UpdateInfo> {
  const cache = readUpdateCache();
  const ageMs = cache
    ? Date.now() - Date.parse(cache.checkedAt || "0")
    : Number.POSITIVE_INFINITY;

  if (!options.force && cache && Number.isFinite(ageMs) && ageMs < CHECK_INTERVAL_MS) {
    return {
      currentVersion,
      latestVersion: cache.latestVersion,
      updateAvailable: isUpdateAvailable(currentVersion, cache.latestVersion),
    };
  }

  const latest = await fetchLatestCliVersion(options.timeoutMs ?? 2000);
  if (latest) {
    writeUpdateCache(latest);
    return {
      currentVersion,
      latestVersion: latest,
      updateAvailable: isUpdateAvailable(currentVersion, latest),
    };
  }

  return getCachedUpdateInfo(currentVersion);
}

function shouldSuppressNotice(argv: string[]): boolean {
  if (process.env.BACKANT_NO_UPDATE_NOTIFIER === "1") return true;
  if (process.env.CI === "true" || process.env.CI === "1") return true;
  if (!process.stderr.isTTY) return true;
  if (argv.includes("--json")) return true;
  if (argv.includes("upgrade")) return true;
  return false;
}

export function formatUpdateNotice(
  currentVersion: string,
  latestVersion: string
): string {
  return [
    "",
    `ℹ Update available: ${CLI_PACKAGE_NAME} ${currentVersion} → ${latestVersion}`,
    `  Run: backant upgrade  (or: npm install -g ${CLI_PACKAGE_NAME}@latest)`,
  ].join("\n");
}

export function initUpdateNotifier(
  currentVersion: string,
  argv: string[] = process.argv
): void {
  if (shouldSuppressNotice(argv)) return;

  const cache = readUpdateCache();
  let noticeToPrint: string | null =
    cache && isUpdateAvailable(currentVersion, cache.latestVersion)
      ? formatUpdateNotice(currentVersion, cache.latestVersion)
      : null;

  const ageMs = cache
    ? Date.now() - Date.parse(cache.checkedAt || "0")
    : Number.POSITIVE_INFINITY;

  // Refresh cache in the background without blocking command execution
  if (!cache || !Number.isFinite(ageMs) || ageMs >= CHECK_INTERVAL_MS) {
    void fetchLatestCliVersion(1500).then((latest) => {
      if (latest) {
        writeUpdateCache(latest);
        if (isUpdateAvailable(currentVersion, latest)) {
          noticeToPrint = formatUpdateNotice(currentVersion, latest);
        }
      }
    });
  }

  let printed = false;
  process.on("exit", () => {
    if (printed || !noticeToPrint) return;
    printed = true;
    try {
      process.stderr.write(`${noticeToPrint}\n`);
    } catch {
      // ignore stderr errors on exit
    }
  });
}
