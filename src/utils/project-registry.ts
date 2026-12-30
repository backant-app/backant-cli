import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { hasProjectConfig, resolveProjectConfigPath } from "./project-config.js";
import {
  type ConnectionTarget,
  getServerDashboardUrl,
  normalizeApiUrl,
  targetFromApiUrl,
  targetLabel,
} from "./connection.js";

export interface TargetHashes {
  routes?: string;
  routesFingerprint?: string;
  actions?: string;
  jobs?: string;
  models?: string;
  modelsFingerprint?: string;
  flows?: string;
  lib?: string;
  views?: string;
  services?: string;
  assets?: string;
  applicationAuth?: string;
  applicationAuthLocal?: string;
  algorithm?: string;
}

export interface ProjectTargetEnvState {
  serverId?: string;
  pushedAt?: string;
  pulledAt?: string;
  hashes?: TargetHashes;
}

export interface ProjectTargetLink {
  target: ConnectionTarget;
  apiUrl: string;
  serverId?: string;
  env?: string;
  accountId?: string;
  accountLabel?: string;
  userId?: string;
  tenantId?: string;
  email?: string;
  pushedAt?: string;
  pulledAt?: string;
  hashes?: TargetHashes;
  envs?: Record<string, ProjectTargetEnvState>;
}

export interface RegisteredProjectEntry {
  path: string;
  name: string;
  lastSeenAt: string;
  activeTarget?: ConnectionTarget;
  activeEnv?: string;
  targets?: Record<string, ProjectTargetLink>;
}

interface GlobalRegistryFile {
  version: 1;
  projects: RegisteredProjectEntry[];
}

export interface LocalProjectSummary {
  path: string;
  name: string;
  version: string;
  exists: boolean;
  applicationAuth: {
    enabled: boolean;
    template?: string;
  };
  counts: {
    routes: number;
    models: number;
    flows: number;
    jobs: number;
    services: number;
  };
  activeTarget?: ConnectionTarget;
  activeEnv?: string;
  targets: Array<
    ProjectTargetLink & {
      label: string;
      dashboardUrl?: string;
      detailsUrl?: string;
      studioUrl?: string;
    }
  >;
  lastSnapshotPushedAt?: string;
}

function registryDir(): string {
  return path.join(os.homedir(), ".bestudio");
}

function registryFilePath(): string {
  return path.join(registryDir(), "projects.json");
}

function projectTargetsFilePath(projectRoot: string): string {
  return path.join(projectRoot, ".bestudio", "targets.json");
}

function atomicWriteJson(filePath: string, data: unknown, mode = 0o600): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tempPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(data, null, 2) + "\n", {
    encoding: "utf8",
    mode,
  });
  fs.renameSync(tempPath, filePath);
}

export function findBackantProjectRoot(
  startDir: string = process.cwd()
): string | null {
  const resolved = path.resolve(startDir);

  if (hasProjectConfig(resolved)) {
    return resolved;
  }

  // Common monorepo layout: <repo>/backend/(backant|bestudio).config.json
  const backendSubdir = path.join(resolved, "backend");
  if (hasProjectConfig(backendSubdir)) {
    return backendSubdir;
  }

  // Walk upward up to 4 levels
  let current = resolved;
  for (let i = 0; i < 4; i += 1) {
    const parent = path.dirname(current);
    if (parent === current) break;
    if (hasProjectConfig(parent)) {
      return parent;
    }
    current = parent;
  }

  return null;
}

export function readProjectTargets(
  projectRoot: string
): Record<string, ProjectTargetLink> {
  try {
    const raw = JSON.parse(
      fs.readFileSync(projectTargetsFilePath(projectRoot), "utf8")
    ) as { targets?: Record<string, ProjectTargetLink> };
    return raw?.targets && typeof raw.targets === "object" ? raw.targets : {};
  } catch {
    return {};
  }
}

/**
 * Resolve the last known domain hashes for a specific (target, env) pair.
 * Falls back to legacy top-level `link.hashes` only when it belongs to the same env.
 */
export function getTargetEnvHashes(
  projectRoot: string,
  target: ConnectionTarget,
  env: string
): TargetHashes | undefined {
  const link = readProjectTargets(projectRoot)[target];
  if (!link) return undefined;

  const envHashes = link.envs?.[env]?.hashes;
  if (envHashes) return envHashes;

  // Legacy targets.json before per-env tracking: top-level hashes belong to `link.env || "dev"`.
  const legacyEnv = link.env || "dev";
  if (link.hashes && legacyEnv === env) {
    return link.hashes;
  }

  return undefined;
}

export function writeProjectTargetLink(
  projectRoot: string,
  target: ConnectionTarget,
  link: Partial<ProjectTargetLink> & { apiUrl: string }
): ProjectTargetLink {
  const existing = readProjectTargets(projectRoot);
  const prev = existing[target];
  const nextEnvs: Record<string, ProjectTargetEnvState> | undefined =
    prev?.envs || link.envs ? { ...(prev?.envs || {}), ...(link.envs || {}) } : undefined;

  let resolvedEnvs = nextEnvs;
  const targetEnv = link.env;
  let mergedTopHashes = link.hashes
    ? { ...(prev?.env === targetEnv || !prev?.env ? prev?.hashes : undefined), ...link.hashes }
    : prev?.hashes;

  if (targetEnv) {
    const prevEnvState = resolvedEnvs?.[targetEnv];
    const legacyFallbackHashes =
      !prevEnvState?.hashes && prev?.hashes && (prev.env || "dev") === targetEnv
        ? prev.hashes
        : undefined;
    const baseEnvHashes = prevEnvState?.hashes || legacyFallbackHashes;
    const nextEnvHashes = link.hashes
      ? { ...baseEnvHashes, ...link.hashes }
      : baseEnvHashes;

    resolvedEnvs = {
      ...(resolvedEnvs || {}),
      [targetEnv]: {
        ...prevEnvState,
        ...(link.serverId !== undefined && { serverId: link.serverId }),
        ...(link.pushedAt !== undefined && { pushedAt: link.pushedAt }),
        ...(link.pulledAt !== undefined && { pulledAt: link.pulledAt }),
        ...(nextEnvHashes && { hashes: nextEnvHashes }),
      },
    };
    mergedTopHashes = nextEnvHashes;
  }

  const merged: ProjectTargetLink = {
    ...prev,
    ...link,
    target,
    apiUrl: normalizeApiUrl(link.apiUrl),
    ...(mergedTopHashes ? { hashes: mergedTopHashes } : {}),
    ...(resolvedEnvs ? { envs: resolvedEnvs } : {}),
  };
  existing[target] = merged;
  atomicWriteJson(
    projectTargetsFilePath(projectRoot),
    { version: 1, targets: existing },
    0o644
  );
  return merged;
}

function readGlobalRegistry(): GlobalRegistryFile {
  try {
    const parsed = JSON.parse(
      fs.readFileSync(registryFilePath(), "utf8")
    ) as GlobalRegistryFile;
    if (Array.isArray(parsed?.projects)) {
      return { version: 1, projects: parsed.projects };
    }
  } catch {
    // ignore missing/corrupt file
  }
  return { version: 1, projects: [] };
}

function writeGlobalRegistry(registry: GlobalRegistryFile): void {
  atomicWriteJson(registryFilePath(), registry, 0o600);
}

export function loadRegisteredProjects(): RegisteredProjectEntry[] {
  return readGlobalRegistry().projects;
}

export function getProjectActiveSelection(
  projectRoot: string
): { activeTarget?: ConnectionTarget; activeEnv?: string } {
  const resolved = path.resolve(projectRoot);
  const entry = readGlobalRegistry().projects.find((p) => p.path === resolved);
  return {
    activeTarget: entry?.activeTarget,
    activeEnv: entry?.activeEnv,
  };
}

export function setProjectActiveSelection(
  projectRoot: string,
  target: ConnectionTarget,
  env?: string
): RegisteredProjectEntry {
  const resolved = path.resolve(projectRoot);
  const registry = readGlobalRegistry();
  const idx = registry.projects.findIndex((p) => p.path === resolved);
  const now = new Date().toISOString();
  const normalizedEnv = env && ["dev", "staging", "prod"].includes(env) ? env : undefined;

  if (idx >= 0) {
    registry.projects[idx] = {
      ...registry.projects[idx],
      activeTarget: target,
      ...(normalizedEnv ? { activeEnv: normalizedEnv } : {}),
      lastSeenAt: now,
    };
    writeGlobalRegistry(registry);
    return registry.projects[idx];
  }

  const summary = readLocalProjectSummary(resolved);
  const entry: RegisteredProjectEntry = {
    path: resolved,
    name: summary?.name || path.basename(resolved),
    lastSeenAt: now,
    activeTarget: target,
    ...(normalizedEnv ? { activeEnv: normalizedEnv } : {}),
  };
  registry.projects.push(entry);
  writeGlobalRegistry(registry);
  return entry;
}

function countMatchingFiles(dir: string, filename: string): number {
  if (!fs.existsSync(dir)) return 0;
  let count = 0;
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile() && entry.name === filename) {
        count += 1;
      }
    }
  }
  return count;
}

function countJsonFilesInDir(dir: string): number {
  if (!fs.existsSync(dir)) return 0;
  try {
    return fs
      .readdirSync(dir)
      .filter((name) => name.endsWith(".json") && !name.startsWith("."))
      .length;
  } catch {
    return 0;
  }
}

function inferApiUrlFromLiveModels(projectRoot: string): string | null {
  const liveModelsPath = path.join(projectRoot, ".bestudio", "live-models.ts");
  if (!fs.existsSync(liveModelsPath)) return null;
  try {
    const text = fs.readFileSync(liveModelsPath, "utf8");
    const match = text.match(/https?:\/\/[A-Za-z0-9.-]+(?::\d+)?/);
    return match ? normalizeApiUrl(match[0]) : null;
  } catch {
    return null;
  }
}

export function readLocalProjectSummary(
  projectRoot: string
): LocalProjectSummary | null {
  const resolved = path.resolve(projectRoot);
  const configPath = resolveProjectConfigPath(resolved);
  if (!fs.existsSync(configPath)) {
    return null;
  }

  let config: Record<string, any> = {};
  try {
    config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  } catch {
    return null;
  }

  const name =
    typeof config.name === "string" && config.name.trim()
      ? config.name.trim()
      : path.basename(resolved);
  const version =
    typeof config.version === "string" ? config.version : "0.1.0";

  const appAuth = config.applicationAuth as
    | { enabled?: boolean; template?: string }
    | undefined;

  const targetMap: Record<string, ProjectTargetLink> = {
    ...readProjectTargets(resolved),
  };

  let lastSnapshotPushedAt: string | undefined;
  const snapshotPath = path.join(resolved, ".bestudio", "snapshot.json");
  if (fs.existsSync(snapshotPath)) {
    try {
      const snap = JSON.parse(fs.readFileSync(snapshotPath, "utf8")) as {
        serverId?: string;
        pushedAt?: string;
        hashes?: TargetHashes;
      };
      lastSnapshotPushedAt = snap.pushedAt;
      if (snap.serverId) {
        const alreadyRecorded = Object.values(targetMap).some(
          (t) => t.serverId === snap.serverId
        );
        if (!alreadyRecorded) {
          const inferredApiUrl =
            inferApiUrlFromLiveModels(resolved) || "https://api.backant.app";
          const inferredTarget = targetFromApiUrl(inferredApiUrl);
          if (!targetMap[inferredTarget]) {
            targetMap[inferredTarget] = {
              target: inferredTarget,
              apiUrl: inferredApiUrl,
              serverId: snap.serverId,
              pushedAt: snap.pushedAt,
              hashes: snap.hashes,
            };
          }
        }
      }
    } catch {
      // ignore invalid snapshot.json
    }
  }

  const targets = Object.values(targetMap).map((t) => {
    const urls = t.serverId
      ? getServerDashboardUrl(t.apiUrl, t.serverId, t.env || "dev")
      : undefined;
    return {
      ...t,
      label: targetLabel(t.target),
      dashboardUrl: urls?.dashboardUrl,
      detailsUrl: urls?.detailsUrl,
      studioUrl: urls?.studioUrl,
    };
  });

  return {
    path: resolved,
    name,
    version,
    exists: true,
    applicationAuth: {
      enabled: appAuth?.enabled === true,
      template: appAuth?.template,
    },
    counts: {
      routes: countMatchingFiles(path.join(resolved, "routes"), "route.json"),
      models: countMatchingFiles(path.join(resolved, "models"), "model.json"),
      flows: countMatchingFiles(path.join(resolved, "flows"), "flow.json"),
      jobs: countMatchingFiles(path.join(resolved, "jobs"), "job.json"),
      services: countJsonFilesInDir(path.join(resolved, "services")),
    },
    targets,
    lastSnapshotPushedAt,
  };
}

export function registerLocalProject(
  projectRoot: string,
  targetUpdate?: {
    target: ConnectionTarget;
    link: Partial<ProjectTargetLink> & { apiUrl: string };
  }
): RegisteredProjectEntry | null {
  const resolved = path.resolve(projectRoot);
  if (!hasProjectConfig(resolved)) {
    return null;
  }

  if (targetUpdate) {
    writeProjectTargetLink(resolved, targetUpdate.target, targetUpdate.link);
  }

  const summary = readLocalProjectSummary(resolved);
  if (!summary) return null;

  const registry = readGlobalRegistry();
  const now = new Date().toISOString();
  const targetsRecord: Record<string, ProjectTargetLink> = {};
  for (const t of summary.targets) {
    targetsRecord[t.target] = {
      target: t.target,
      apiUrl: t.apiUrl,
      serverId: t.serverId,
      env: t.env,
      accountId: t.accountId,
      accountLabel: t.accountLabel,
      userId: t.userId,
      tenantId: t.tenantId,
      email: t.email,
      pushedAt: t.pushedAt,
      pulledAt: t.pulledAt,
    };
  }

  const entry: RegisteredProjectEntry = {
    path: resolved,
    name: summary.name,
    lastSeenAt: now,
    targets: targetsRecord,
  };

  const existingIndex = registry.projects.findIndex((p) => p.path === resolved);
  if (existingIndex >= 0) {
    registry.projects[existingIndex] = {
      ...registry.projects[existingIndex],
      ...entry,
      targets: {
        ...(registry.projects[existingIndex].targets || {}),
        ...targetsRecord,
      },
    };
  } else {
    registry.projects.push(entry);
  }

  writeGlobalRegistry(registry);
  return entry;
}

export function unregisterLocalProject(projectRoot: string): boolean {
  const resolved = path.resolve(projectRoot);
  const registry = readGlobalRegistry();
  const before = registry.projects.length;
  registry.projects = registry.projects.filter((p) => p.path !== resolved);
  if (registry.projects.length !== before) {
    writeGlobalRegistry(registry);
    return true;
  }
  return false;
}

const IGNORED_SCAN_DIRS = new Set([
  "node_modules",
  ".git",
  ".next",
  "dist",
  "dist-test",
  "build",
  "coverage",
  ".cache",
  ".turbo",
]);

export function discoverBackantProjectsInDir(
  rootDir: string,
  maxDepth = 4
): RegisteredProjectEntry[] {
  const resolvedRoot = path.resolve(rootDir);
  if (!fs.existsSync(resolvedRoot)) return [];

  const found: RegisteredProjectEntry[] = [];
  const queue: Array<{ dir: string; depth: number }> = [
    { dir: resolvedRoot, depth: 0 },
  ];

  while (queue.length > 0) {
    const { dir, depth } = queue.shift()!;
    if (hasProjectConfig(dir)) {
      const reg = registerLocalProject(dir);
      if (reg) found.push(reg);
      continue;
    }

    if (depth >= maxDepth) continue;

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith(".") || IGNORED_SCAN_DIRS.has(entry.name)) {
        continue;
      }
      queue.push({ dir: path.join(dir, entry.name), depth: depth + 1 });
    }
  }

  return found;
}
