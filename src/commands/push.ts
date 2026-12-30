import { Command } from "commander";
import fs from "fs";
import path from "path";
import { performance } from "node:perf_hooks";
import zlib from "node:zlib";
import { scanJobs } from "../utils/job-scanner.js";
import { scanServices, ServicesConfig } from "../utils/services-scanner.js";
import { scanAssets, AssetsConfig } from "../utils/assets-scanner.js";
import { scanModels, ModelDefinition } from "../utils/model-scanner.js";
import { scanFlows } from "../utils/flow-scanner.js";
import { scanLibFiles, type ScannedLibFile } from "../utils/lib-scanner.js";
import { scanStudioViews, type ScannedStudioView } from "../utils/view-scanner.js";
import { generateLiveModels } from "../utils/live-models-generator.js";
import {
  calculateDomainHash,
  calculateAlgorithmHash,
  calculateEmptyDomainHash,
  calculateFlowsCanonicalHash,
  calculateJsonConfigHash,
  calculateModelsFingerprint,
  calculateRoutesFingerprint,
  computeLibManifestHash,
  computeViewsManifestHash,
  type AllDomainHashes,
} from "../utils/hash-utils.js";
import {
  canonicalizeWorkspace,
  canonicalizeSnapshot,
} from "../utils/format-utils.js";
import { validateProject } from "./validate.js";
import {
  addTargetOptions,
  getServerDashboardUrl,
  targetLabel,
} from "../utils/connection.js";
import {
  type ResolvedAccountConnection,
  resolveProjectConnection,
} from "../utils/accounts-store.js";
import {
  getTargetEnvHashes,
  readProjectTargets,
  registerLocalProject,
  writeProjectTargetLink,
  type TargetHashes,
} from "../utils/project-registry.js";
import { handleApiErrorResponse, type BackantApiError } from "../utils/api-client.js";
import { ensureEnvironmentSecrets, getRequiredEmailSecrets } from "../utils/secret-ensure.js";

// Helper function to scan routes in workspace format (with actionId or flowId)
function scanRoutesForSnapshot(projectRoot: string): Array<{
  id: string;
  method: string;
  path: string;
  file: {
    entry: string;
  };
  actionId?: string;
  flowId?: string;
  metadata?: Record<string, unknown>;
}> {
  const routesDir = path.join(projectRoot, "routes");
  const routes: Array<{
    id: string;
    method: string;
    path: string;
    file: {
      entry: string;
    };
    actionId?: string;
    flowId?: string;
    metadata?: Record<string, unknown>;
  }> = [];

  if (!fs.existsSync(routesDir)) {
    return routes;
  }

  // Recursively collect all route.json files
  const collectRouteJsonFiles = (dir: string): string[] => {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const files: string[] = [];

    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        files.push(...collectRouteJsonFiles(fullPath));
      } else if (entry.isFile() && entry.name === "route.json") {
        files.push(fullPath);
      }
    }

    return files;
  };

  const routeJsonPaths = collectRouteJsonFiles(routesDir);

  for (const routeJsonPath of routeJsonPaths) {
    const routeJson = readRouteJson(routeJsonPath);

    if (
      !routeJson ||
      !routeJson.method ||
      !routeJson.path ||
      (!routeJson.action && !routeJson.flow)
    ) {
      continue;
    }

    // Generate route ID
    const routeId = `${routeJson.method}:${routeJson.path}`;

    const routeJsonRelativePath = path
      .relative(projectRoot, routeJsonPath)
      .replace(/\\/g, "/");

    if (routeJson.flow) {
      routes.push({
        id: routeId,
        method: routeJson.method,
        path: routeJson.path,
        file: {
          entry: routeJsonRelativePath,
        },
        flowId: routeJson.flow,
        ...(routeJson.metadata && { metadata: routeJson.metadata }),
      });
      continue;
    }

    // Generate actionId from route ID
    const actionId = `action-${routeId}`;

    routes.push({
      id: routeId,
      method: routeJson.method,
      path: routeJson.path,
      file: {
        entry: routeJsonRelativePath,
      },
      actionId,
      ...(routeJson.metadata && { metadata: routeJson.metadata }),
    });
  }

  return routes;
}

export interface Config {
  name: string;
  version: string;
  schemaVersion: number;
  autoFormat?: boolean;
  applicationAuth?: Record<string, unknown>;
}

interface RouteJson {
  method: string;
  path: string;
  action?: string;
  flow?: string;
  metadata?: Record<string, unknown>;
}

export interface PushSnapshot {
  project: {
    name: string;
    schemaVersion?: number;
  };
  applicationAuth?: Record<string, unknown>;
  routes: Array<{
    id: string;
    method: string;
    path: string;
    actionId?: string; // Reference to action ID
    flowId?: string; // Reference to flow ID
    metadata?: Record<string, unknown>;
    file: {
      entry: string;
    };
  }>;
  actions?: Array<{
    id: string;
    code: string;
    configCode?: string;
    file: {
      entry: string;
    };
  }>;
  jobs?: Array<{
    id: string;
    code: string;
    file: {
      entry: string;
    };
  }>;
  models?: Array<
    ModelDefinition & {
      file: {
        entry: string;
      };
    }
  >;
  flows?: Array<{
    id: string;
    name: string;
    flow: any;
    file: {
      entry: string;
    };
  }>;
  services?: ServicesConfig;
  assets?: AssetsConfig;
  lib?: ScannedLibFile[];
  views?: ScannedStudioView[];
  createdAt: string;
}

export interface PushResult {
  success?: boolean;
  hash?: string;
  fingerprint?: string;
  unchanged?: boolean;
  conflict?: boolean;
  currentHash?: string;
  reason?: string;
  suggestion?: string;
  error?: string;
}

interface BackendApiResponse {
  success: boolean;
  noop?: boolean;
  data?: {
    serverId: string;
    version: number;
    noop?: boolean;
    mutatedDomains?: string[];
  };
  error?: string;
  results?: {
    routes?: PushResult;
    actions?: PushResult;
    jobs?: PushResult;
    models?: PushResult;
    flows?: PushResult;
    services?: PushResult;
    assets?: PushResult;
    lib?: PushResult;
    views?: PushResult;
    applicationAuth?: PushResult;
  };
}

interface PreflightStatusResponse {
  exists: boolean;
  serverId?: string;
  env: PushEnv;
  version: number;
  algorithmHash: string;
  hashes: AllDomainHashes | null;
  counts?: {
    routes: number;
    actions: number;
    jobs: number;
    models: number;
    flows: number;
    lib: number;
    views: number;
    hasServices: boolean;
    hasAssets: boolean;
    hasApplicationAuth: boolean;
  };
}

export interface PushTransportOptions {
  includedDomains?: Set<string>;
  includeApplicationAuth?: boolean;
  clientHashes?: TargetHashes;
  disableGzip?: boolean;
}

export type PushEnv = "dev" | "staging" | "prod";

const VALID_ENVS: readonly PushEnv[] = ["dev", "staging", "prod"];

function assertValidEnv(env: string): asserts env is PushEnv {
  if (!VALID_ENVS.includes(env as PushEnv)) {
    throw new Error(
      `Invalid environment "${env}". Must be one of: ${VALID_ENVS.join(", ")}`
    );
  }
}

export interface PushCommandOptions {
  force?: boolean;
  skipValidate?: boolean;
  local?: boolean;
  staging?: boolean;
  env?: string;
  url?: string;
  token?: string;
  account?: string;
  projectRoot?: string;
}

export interface PushCommandDeps {
  pushSnapshot?: typeof pushSnapshot;
  validateProject?: typeof validateProject;
}

import { resolveProjectConfigPath } from "../utils/project-config.js";

function loadConfig(projectRoot: string): Config | null {
  const configPath = resolveProjectConfigPath(projectRoot);

  if (!fs.existsSync(configPath)) {
    return null;
  }

  try {
    const content = fs.readFileSync(configPath, "utf-8");
    const config = JSON.parse(content) as Config;

    if (!config.name) {
      return null;
    }

    return config;
  } catch {
    return null;
  }
}

function runValidate(
  projectRoot: string,
  validateFn: typeof validateProject = validateProject
): boolean {
  const result = validateFn(projectRoot);
  if (result.warnings.length > 0) {
    for (const warning of result.warnings) {
      console.log(`⚠ ${warning.path}\n  → ${warning.message}`);
    }
  }
  if (!result.valid) {
    for (const error of result.errors) {
      console.error(`✖ ${error.path}\n  → ${error.message}`);
    }
    return false;
  }
  return true;
}

function readRouteJson(routeJsonPath: string): RouteJson | null {
  if (!fs.existsSync(routeJsonPath)) {
    return null;
  }

  try {
    const content = fs.readFileSync(routeJsonPath, "utf-8");
    return JSON.parse(content) as RouteJson;
  } catch {
    return null;
  }
}

function readActionSource(
  actionPath: string,
  routeJsonPath: string
): string | null {
  const fullPath = path.resolve(path.dirname(routeJsonPath), actionPath);

  if (!fs.existsSync(fullPath)) {
    return null;
  }

  try {
    return fs.readFileSync(fullPath, "utf-8");
  } catch {
    return null;
  }
}

function readActionConfig(
  actionPath: string,
  routeJsonPath: string
): string | null {
  // config.ts should be in the same directory as the action file
  const actionDir = path.dirname(
    path.resolve(path.dirname(routeJsonPath), actionPath)
  );
  const configPath = path.join(actionDir, "config.ts");

  if (!fs.existsSync(configPath)) {
    return null;
  }

  try {
    return fs.readFileSync(configPath, "utf-8");
  } catch {
    return null;
  }
}

export function generatePushSnapshot(
  projectRoot: string,
  config: Config
): PushSnapshot {
  const routesDir = path.join(projectRoot, "routes");
  const routes: PushSnapshot["routes"] = [];
  const actionsMap = new Map<
    string,
    { id: string; code: string; configCode?: string; file: { entry: string } }
  >();

  // Scan routes
  if (fs.existsSync(routesDir)) {
    const routeDirs = fs
      .readdirSync(routesDir, { withFileTypes: true })
      .filter((dirent) => dirent.isDirectory())
      .map((dirent) => dirent.name);

    // Recursively collect all route.json files under routes/*
    const collectRouteJsonFiles = (dir: string): string[] => {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      const files: string[] = [];

      for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          files.push(...collectRouteJsonFiles(fullPath));
        } else if (entry.isFile() && entry.name === "route.json") {
          files.push(fullPath);
        }
      }

      return files;
    };

    const routeJsonPaths: string[] = [];
    for (const routeDir of routeDirs) {
      const baseDir = path.join(routesDir, routeDir);
      routeJsonPaths.push(...collectRouteJsonFiles(baseDir));
    }

    routeJsonPaths.forEach((routeJsonPath, index) => {
      const routeJson = readRouteJson(routeJsonPath);

      if (
        !routeJson ||
        !routeJson.method ||
        !routeJson.path ||
        (!routeJson.action && !routeJson.flow)
      ) {
        return;
      }

      // Generate route ID from method + path (stable identifier)
      const routeId = `${routeJson.method}:${routeJson.path}`;

      // Calculate file paths
      const routeJsonRelativePath = path
        .relative(projectRoot, routeJsonPath)
        .replace(/\\/g, "/");

      if (routeJson.flow) {
        routes.push({
          id: routeId,
          method: routeJson.method,
          path: routeJson.path,
          flowId: routeJson.flow,
          file: {
            entry: routeJsonRelativePath,
          },
          ...(routeJson.metadata && { metadata: routeJson.metadata }),
        });
        return;
      }

      // Read action source
      const actionSource = readActionSource(routeJson.action!, routeJsonPath);
      if (!actionSource) {
        return;
      }

      // Read action config (config.ts) if it exists
      const configCode = readActionConfig(routeJson.action!, routeJsonPath);

      // Generate action ID from route ID (for now, can be improved later)
      const actionId = `action-${routeId}`;

      const actionFullPath = path.resolve(
        path.dirname(routeJsonPath),
        routeJson.action!
      );
      const actionRelativePath = path
        .relative(projectRoot, actionFullPath)
        .replace(/\\/g, "/");

      // Add action to map (deduplicate by actionId)
      if (!actionsMap.has(actionId)) {
        actionsMap.set(actionId, {
          id: actionId,
          code: actionSource,
          ...(configCode && { configCode }),
          file: {
            entry: actionRelativePath,
          },
        });
      }

      // Add route with actionId reference and file.entry
      routes.push({
        id: routeId,
        method: routeJson.method,
        path: routeJson.path,
        actionId,
        file: {
          entry: routeJsonRelativePath,
        },
        ...(routeJson.metadata && { metadata: routeJson.metadata }),
      });
    });
  }

  // Scan jobs, services, assets, models, flows
  const jobs = scanJobs(projectRoot);
  const services = scanServices(projectRoot);
  const assets = scanAssets(projectRoot);
  const libFiles = scanLibFiles(projectRoot);
  const studioViews = scanStudioViews(projectRoot);
  const models = scanModels(projectRoot);
  const flowsRaw = scanFlows(projectRoot);
  const flows = flowsRaw.map((f) => ({
    id: f.id,
    name: f.name,
    flow: f.flow,
    file: {
      entry: f.filePath,
    },
  }));

  const actions =
    actionsMap.size > 0
      ? Array.from(actionsMap.values()).sort((a, b) => a.id.localeCompare(b.id))
      : undefined;

  return {
    project: {
      name: config.name,
      schemaVersion: config.schemaVersion,
    },
    ...(config.applicationAuth && { applicationAuth: config.applicationAuth }),
    routes,
    actions,
    flows: flows.length > 0 ? flows : undefined,
    jobs:
      jobs.length > 0
        ? jobs.map((j) => ({
            id: j.id,
            code: j.code,
            file: {
              entry: j.filePath,
            },
          }))
        : undefined,
    models:
      models.length > 0
        ? models.map((m) => {
            const { filePath, ...modelWithoutFilePath } = m;
            return {
              ...modelWithoutFilePath,
              file: {
                entry: filePath,
              },
            } as any; // Type assertion: filePath removed, file.entry added
          })
        : undefined,
    services: services || undefined,
    assets: assets || undefined,
    lib: libFiles.length > 0 ? libFiles : undefined,
    views: studioViews.length > 0 ? studioViews : undefined,
    createdAt: new Date().toISOString(),
  };
}

function loadSnapshotFile(projectRoot: string): any | null {
  const snapshotPath = path.join(projectRoot, ".bestudio", "snapshot.json");
  if (!fs.existsSync(snapshotPath)) {
    return null;
  }

  try {
    const content = fs.readFileSync(snapshotPath, "utf-8");
    return JSON.parse(content);
  } catch {
    return null;
  }
}

const GZIP_BODY_THRESHOLD_BYTES = 64 * 1024;

function computeLocalSnapshotHashes(
  snapshot: PushSnapshot,
  algorithmHash: string
): Required<Omit<TargetHashes, "applicationAuth">> {
  return {
    routes: calculateDomainHash("routes", snapshot.routes || []),
    routesFingerprint: calculateRoutesFingerprint(snapshot.routes || []),
    actions: snapshot.actions
      ? calculateDomainHash("actions", snapshot.actions)
      : calculateEmptyDomainHash(),
    jobs: snapshot.jobs
      ? calculateDomainHash("jobs", snapshot.jobs)
      : calculateEmptyDomainHash(),
    models: snapshot.models
      ? calculateDomainHash("models", snapshot.models)
      : calculateEmptyDomainHash(),
    modelsFingerprint: calculateModelsFingerprint(snapshot.models || []),
    flows: calculateFlowsCanonicalHash(snapshot.flows || []),
    lib: computeLibManifestHash(snapshot.lib || []),
    views: computeViewsManifestHash(snapshot.views || []),
    services: calculateJsonConfigHash(snapshot.services),
    assets: calculateJsonConfigHash(snapshot.assets),
    applicationAuthLocal: calculateJsonConfigHash(snapshot.applicationAuth),
    algorithm: algorithmHash,
  };
}

async function fetchSnapshotStatus(
  apiUrl: string,
  accessToken: string,
  projectName: string,
  env: PushEnv,
  serverId?: string
): Promise<PreflightStatusResponse | null> {
  const base = apiUrl.replace(/\/+$/, "");
  const params = new URLSearchParams({
    project: projectName,
    env,
    ...(serverId ? { serverId } : {}),
  });
  const url = `${base}/system/snapshot/status?${params.toString()}`;
  try {
    const response = await fetch(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as {
      success?: boolean;
      data?: PreflightStatusResponse;
    };
    if (!body?.success || !body.data) return null;
    if (body.data.exists === false) {
      return body.data;
    }
    if (
      body.data.exists === true &&
      body.data.hashes &&
      typeof body.data.hashes.routes === "string" &&
      body.data.algorithmHash === calculateAlgorithmHash()
    ) {
      return body.data;
    }
    return null;
  } catch {
    return null;
  }
}

export async function pushSnapshot(
  apiUrl: string,
  accessToken: string,
  snapshot: PushSnapshot,
  algorithmHash: string,
  lastKnownHashes: TargetHashes,
  env: PushEnv = "dev",
  transportOptions?: PushTransportOptions
): Promise<BackendApiResponse["results"]> {
  assertValidEnv(env);
  const url = `${apiUrl.replace(/\/+$/, "")}/system/snapshot/push`;
  const included = transportOptions?.includedDomains;
  const clientHashes = transportOptions?.clientHashes;
  const includeAppAuth =
    transportOptions?.includeApplicationAuth !== undefined
      ? transportOptions.includeApplicationAuth
      : Boolean(snapshot.applicationAuth);

  const shouldInclude = (domain: string, defaultCondition: boolean): boolean => {
    if (included) {
      return included.has(domain);
    }
    return defaultCondition;
  };

  // Build domain-based push request
  const pushRequest: any = {
    snapshot: {
      project: snapshot.project,
      ...(includeAppAuth &&
        snapshot.applicationAuth && {
          applicationAuth: snapshot.applicationAuth,
        }),
    },
    domains: {},
    algorithmHash,
    env,
  };

  if (
    includeAppAuth &&
    snapshot.applicationAuth &&
    lastKnownHashes.applicationAuth
  ) {
    pushRequest.domains.applicationAuth = {
      lastKnownHash: lastKnownHashes.applicationAuth,
    };
  }

  // Add routes domain
  if (
    shouldInclude(
      "routes",
      Boolean((snapshot.routes && snapshot.routes.length > 0) || lastKnownHashes.routes)
    )
  ) {
    pushRequest.domains.routes = {
      snapshot: snapshot.routes || [],
      ...(lastKnownHashes.routes && { lastKnownHash: lastKnownHashes.routes }),
      ...(lastKnownHashes.routesFingerprint && {
        lastKnownFingerprint: lastKnownHashes.routesFingerprint,
      }),
      ...(clientHashes?.routes && { clientHash: clientHashes.routes }),
    };
  }

  // Add actions domain
  if (
    shouldInclude(
      "actions",
      Boolean(
        (snapshot.actions && snapshot.actions.length > 0) ||
          lastKnownHashes.actions
      )
    )
  ) {
    pushRequest.domains.actions = {
      snapshot: snapshot.actions || [],
      ...(lastKnownHashes.actions && {
        lastKnownHash: lastKnownHashes.actions,
      }),
      ...(clientHashes?.actions && { clientHash: clientHashes.actions }),
    };
  }

  // Add jobs domain
  if (
    shouldInclude(
      "jobs",
      Boolean((snapshot.jobs && snapshot.jobs.length > 0) || lastKnownHashes.jobs)
    )
  ) {
    pushRequest.domains.jobs = {
      snapshot: snapshot.jobs || [],
      ...(lastKnownHashes.jobs && { lastKnownHash: lastKnownHashes.jobs }),
      ...(clientHashes?.jobs && { clientHash: clientHashes.jobs }),
    };
  }

  // Add models domain
  if (
    shouldInclude(
      "models",
      Boolean(
        (snapshot.models && snapshot.models.length > 0) || lastKnownHashes.models
      )
    )
  ) {
    pushRequest.domains.models = {
      snapshot: snapshot.models || [],
      ...(lastKnownHashes.models && { lastKnownHash: lastKnownHashes.models }),
      ...(lastKnownHashes.modelsFingerprint && {
        lastKnownFingerprint: lastKnownHashes.modelsFingerprint,
      }),
      ...(clientHashes?.models && { clientHash: clientHashes.models }),
    };
  }

  // Add flows domain
  if (
    shouldInclude(
      "flows",
      Boolean(
        (snapshot.flows && snapshot.flows.length > 0) || lastKnownHashes.flows
      )
    )
  ) {
    pushRequest.domains.flows = {
      snapshot: snapshot.flows || [],
      ...(lastKnownHashes.flows && { lastKnownHash: lastKnownHashes.flows }),
      ...(clientHashes?.flows && { clientHash: clientHashes.flows }),
    };
  }

  // Add services domain
  if (
    shouldInclude(
      "services",
      Boolean(snapshot.services && Object.keys(snapshot.services).length > 0)
    ) &&
    snapshot.services
  ) {
    pushRequest.domains.services = {
      snapshot: snapshot.services,
      ...(clientHashes?.services && { clientHash: clientHashes.services }),
    };
  }

  // Add assets domain
  if (
    shouldInclude(
      "assets",
      Boolean(snapshot.assets && Object.keys(snapshot.assets).length > 0)
    ) &&
    snapshot.assets
  ) {
    pushRequest.domains.assets = {
      snapshot: snapshot.assets,
      ...(clientHashes?.assets && { clientHash: clientHashes.assets }),
    };
  }

  // Add lib domain
  if (
    shouldInclude(
      "lib",
      Boolean((snapshot.lib && snapshot.lib.length > 0) || lastKnownHashes.lib)
    )
  ) {
    pushRequest.domains.lib = {
      snapshot: snapshot.lib || [],
      ...(lastKnownHashes.lib && { lastKnownHash: lastKnownHashes.lib }),
      ...(clientHashes?.lib && { clientHash: clientHashes.lib }),
    };
  }

  // Add views domain (`views/**/*.{html,tsx}` — sync additions, updates, and deletions)
  if (
    shouldInclude(
      "views",
      Boolean(
        (snapshot.views && snapshot.views.length > 0) || lastKnownHashes.views
      )
    )
  ) {
    pushRequest.domains.views = {
      snapshot: snapshot.views || [],
      ...(lastKnownHashes.views && { lastKnownHash: lastKnownHashes.views }),
      ...(clientHashes?.views && { clientHash: clientHashes.views }),
    };
  }

  const rawJson = JSON.stringify(pushRequest);
  const rawBytes = Buffer.byteLength(rawJson, "utf8");
  const useGzip =
    !transportOptions?.disableGzip && rawBytes > GZIP_BODY_THRESHOLD_BYTES;
  const requestBody: string | Uint8Array = useGzip
    ? new Uint8Array(zlib.gzipSync(Buffer.from(rawJson, "utf8")))
    : rawJson;

  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        ...(useGzip ? { "Content-Encoding": "gzip" } : {}),
      },
      body: requestBody as any,
    });
  } catch (error: any) {
    throw new Error(
      `Network error: ${error.message || "Failed to connect to server"}`
    );
  }

  let apiResponse: BackendApiResponse;
  try {
    apiResponse = (await response.json()) as BackendApiResponse;
  } catch {
    throw await handleApiErrorResponse({
      response,
      nonJson: true,
      apiUrl,
      accessToken,
      command: "push",
      method: "POST",
      endpointPath: "/system/snapshot/push",
      defaultMessage: "Failed to parse response as JSON",
      silentNotice: true,
    });
  }

  if (!response.ok || !apiResponse.success) {
    throw await handleApiErrorResponse({
      response,
      body: apiResponse,
      apiUrl,
      accessToken,
      command: "push",
      method: "POST",
      endpointPath: "/system/snapshot/push",
      defaultMessage: "Push failed",
      silentNotice: true,
    });
  }

  const results = apiResponse.results || {};
  if (apiResponse.data) {
    Object.defineProperty(results, "__meta", {
      value: apiResponse.data,
      enumerable: false,
      configurable: true,
    });
  }

  return results;
}

export async function pushCommand(
  options: PushCommandOptions = {},
  deps?: PushCommandDeps
): Promise<void> {
  // 1. Resolve environment
  const resolvedEnv = options.env || process.env.BESTUDIO_ENV || "dev";
  try {
    assertValidEnv(resolvedEnv);
  } catch (error: any) {
    console.error(`✖ ${error.message}`);
    process.exit(1);
  }

  // 2. Check project before resolving credentials so project-pinned accountId is enforced
  const projectRoot = options.projectRoot || process.cwd();
  const config = loadConfig(projectRoot);
  if (!config) {
    console.error("✖ Not a BE Studio project");
    process.exit(1);
  }

  // 3. Resolve target & account (enforces project-pinned accountId with zero silent fallback)
  let connection: ResolvedAccountConnection;
  let apiUrl: string;
  let accessToken: string;
  try {
    connection = await resolveProjectConnection({ options, projectRoot });
    apiUrl = connection.apiUrl;
    accessToken = connection.accessToken;
  } catch (error: any) {
    console.error(`✖ ${error.message || "Connection could not be resolved"}`);
    process.exit(1);
  }

  const pushTotalStartMs = performance.now();

  // Display Deployment Target banner so humans & AI agents always see exact destination
  const accountDisplay = connection.accountLabel
    ? `${connection.accountLabel}${connection.email ? ` (${connection.email})` : ""}`
    : connection.email || "Explicit token";
  console.log("Deployment target:");
  console.log(`  Account:     ${accountDisplay}`);
  console.log(`  Project:     ${config.name}`);
  console.log(`  Target:      ${targetLabel(connection.target)} (${apiUrl})`);
  console.log(`  Environment: ${resolvedEnv}`);
  console.log("");

  // Load saved target/env state upfront so preflight & hash comparison run in parallel with local snapshot scan
  const snapshotFile = loadSnapshotFile(projectRoot);
  const targetLink = readProjectTargets(projectRoot)[connection.target];
  const targetSavedHashes = getTargetEnvHashes(
    projectRoot,
    connection.target,
    resolvedEnv
  );
  const snapshotEnvMatches = (snapshotFile as any)?.env
    ? (snapshotFile as any).env === resolvedEnv
    : resolvedEnv === "dev";
  const sourceHashes: TargetHashes | undefined =
    targetSavedHashes ||
    (!targetLink && snapshotEnvMatches ? snapshotFile?.hashes : undefined);

  const knownServerId =
    targetLink?.envs?.[resolvedEnv]?.serverId ||
    targetLink?.serverId ||
    snapshotFile?.serverId;

  // 4. Generate snapshot + run lightweight server preflight hash handshake in parallel
  console.log("📦 Scanning project & checking remote status...");
  const scanStartMs = performance.now();
  const [snapshot, preflight] = await Promise.all([
    Promise.resolve().then(() => generatePushSnapshot(projectRoot, config)),
    !options.force && !deps?.pushSnapshot
      ? fetchSnapshotStatus(
          apiUrl,
          accessToken,
          config.name,
          resolvedEnv,
          knownServerId
        )
      : Promise.resolve(null),
  ]);
  const scanMs = Math.round(performance.now() - scanStartMs);

  const algorithmHash = calculateAlgorithmHash();
  const localHashes = computeLocalSnapshotHashes(snapshot, algorithmHash);

  const lastKnownHashes: TargetHashes = {};
  if (sourceHashes) {
    for (const k of [
      "routes",
      "routesFingerprint",
      "actions",
      "jobs",
      "models",
      "modelsFingerprint",
      "flows",
      "lib",
      "views",
      "services",
      "assets",
      "applicationAuth",
      "applicationAuthLocal",
    ] as const) {
      if (sourceHashes[k]) {
        lastKnownHashes[k] = sourceHashes[k];
      }
    }
  }

  // Compare local hashes against LIVE server hashes (never trust local targets.json alone!)
  let changedDomains: Set<string> | undefined;
  let appAuthChanged = Boolean(snapshot.applicationAuth);
  if (preflight?.exists === true && preflight.hashes) {
    const serverHashes = preflight.hashes;
    changedDomains = new Set<string>();

    if (
      localHashes.routes !== serverHashes.routes ||
      localHashes.routesFingerprint !== serverHashes.routesFingerprint
    ) {
      changedDomains.add("routes");
    }
    if (localHashes.actions !== serverHashes.actions) {
      changedDomains.add("actions");
    }
    if (localHashes.jobs !== serverHashes.jobs) {
      changedDomains.add("jobs");
    }
    if (
      localHashes.models !== serverHashes.models ||
      localHashes.modelsFingerprint !== serverHashes.modelsFingerprint
    ) {
      changedDomains.add("models");
    }
    if (localHashes.flows !== serverHashes.flows) {
      changedDomains.add("flows");
    }
    if (localHashes.lib !== serverHashes.lib) {
      changedDomains.add("lib");
    }
    if (localHashes.views !== serverHashes.views) {
      changedDomains.add("views");
    }
    if (
      snapshot.services &&
      Object.keys(snapshot.services).length > 0 &&
      localHashes.services !== serverHashes.services
    ) {
      changedDomains.add("services");
    }
    if (
      snapshot.assets &&
      Object.keys(snapshot.assets).length > 0 &&
      localHashes.assets !== serverHashes.assets
    ) {
      changedDomains.add("assets");
    }

    const noAppAuthAnywhere =
      !snapshot.applicationAuth && !preflight.counts?.hasApplicationAuth;
    const appAuthSyncedWithServer =
      Boolean(snapshot.applicationAuth) &&
      sourceHashes?.applicationAuthLocal === localHashes.applicationAuthLocal &&
      sourceHashes?.applicationAuth === serverHashes.applicationAuth;
    appAuthChanged = !(noAppAuthAnywhere || appAuthSyncedWithServer);
  }

  // 5. Run local validation (uses .bestudio/validate-cache.json + incremental .tsbuildinfo)
  let validateMs = 0;
  if (options.skipValidate) {
    console.log("⏭ Skipping local validation (--skip-validate)");
  } else {
    console.log("🔍 Validating project...");
    const vStart = performance.now();
    const isValid = runValidate(
      projectRoot,
      deps?.validateProject ?? validateProject
    );
    validateMs = Math.round(performance.now() - vStart);
    if (!isValid) {
      console.error("✖ Validation failed. Fix errors before push.");
      process.exit(1);
    }
  }

  const persistLocalSyncState = (
    resolvedServerId: string | undefined,
    resolvedVersion: number | undefined,
    resolvedHashes: TargetHashes
  ) => {
    const snapshotPath = path.join(projectRoot, ".bestudio", "snapshot.json");
    const snapshotDir = path.dirname(snapshotPath);
    if (!fs.existsSync(snapshotDir)) {
      fs.mkdirSync(snapshotDir, { recursive: true });
    }

    const existingSnapshot = snapshotFile || {
      snapshotFormatVersion: 1,
      project: snapshot.project,
      routes: [],
      actions: [],
      jobs: [],
      models: [],
    };

    // Reuse already-scanned routes directly in workspace format (zero extra disk scan)
    const routesInWorkspaceFormat = snapshot.routes.map((r) => ({
      id: r.id,
      method: r.method,
      path: r.path,
      file: r.file,
      ...(r.actionId ? { actionId: r.actionId } : {}),
      ...(r.flowId ? { flowId: r.flowId } : {}),
      ...(r.metadata ? { metadata: r.metadata } : {}),
    }));

    const snapshotToSave = {
      snapshotFormatVersion: 1,
      project: snapshot.project,
      ...(snapshot.applicationAuth && {
        applicationAuth: snapshot.applicationAuth,
      }),
      routes: routesInWorkspaceFormat,
      actions: snapshot.actions
        ? [...snapshot.actions].sort((a, b) => a.id.localeCompare(b.id))
        : [],
      jobs: snapshot.jobs || [],
      models: snapshot.models || [],
      flows: snapshot.flows || [],
      services: snapshot.services,
      assets: snapshot.assets,
      hashes: resolvedHashes,
      env: resolvedEnv,
      ...(resolvedServerId && { serverId: resolvedServerId }),
      ...(resolvedVersion !== undefined && { version: resolvedVersion }),
      ...(existingSnapshot.createdAt && {
        createdAt: existingSnapshot.createdAt,
      }),
      pushedAt: new Date().toISOString(),
    };

    const autoFormat = config.autoFormat !== false;
    const finalSnapshotObj = autoFormat
      ? canonicalizeSnapshot(snapshotToSave)
      : snapshotToSave;

    fs.writeFileSync(
      snapshotPath,
      JSON.stringify(finalSnapshotObj, null, 2) + "\n",
      "utf-8"
    );

    try {
      const linkPayload = {
        apiUrl,
        serverId: resolvedServerId,
        env: resolvedEnv,
        accountId: connection.accountId,
        accountLabel: connection.accountLabel,
        userId: connection.userId,
        tenantId: connection.tenantId,
        email: connection.email,
        pushedAt: snapshotToSave.pushedAt,
        hashes: resolvedHashes,
      };
      if (deps) {
        writeProjectTargetLink(projectRoot, connection.target, linkPayload);
      } else {
        registerLocalProject(projectRoot, {
          target: connection.target,
          link: linkPayload,
        });
      }
    } catch {
      // Target link / registry update is best-effort.
    }

    if (snapshot.models && snapshot.models.length > 0) {
      const liveModelsPath = path.join(
        projectRoot,
        ".bestudio",
        "live-models.ts"
      );
      let baseUrl = apiUrl;
      if (baseUrl.endsWith("/api")) {
        baseUrl = baseUrl.slice(0, -4);
      }
      const serverId = resolvedServerId || "unknown";
      const liveModelsContent = generateLiveModels(
        snapshot.models,
        serverId,
        baseUrl
      );
      const existingLive = fs.existsSync(liveModelsPath)
        ? fs.readFileSync(liveModelsPath, "utf-8")
        : null;
      if (existingLive !== liveModelsContent) {
        fs.writeFileSync(liveModelsPath, liveModelsContent, "utf-8");
      }
    }

    if (autoFormat) {
      for (const domainToFormat of ["routes", "models"]) {
        canonicalizeWorkspace(domainToFormat, projectRoot);
      }
    }
  };

  const runPostPushSecretCheck = async (resolvedServerId: string | undefined) => {
    if (!resolvedServerId) return;
    const missingCheckSecrets: string[] = [];
    if (snapshot.services?.email?.enabled === true) {
      missingCheckSecrets.push(
        ...getRequiredEmailSecrets(snapshot.services.email.defaultProvider)
      );
    }
    const oauthCfg = snapshot.applicationAuth?.oauth as
      | Record<string, any>
      | undefined;
    if (
      oauthCfg?.google?.enabled !== false &&
      oauthCfg?.google?.clientId &&
      oauthCfg?.google?.mode !== "managed"
    ) {
      missingCheckSecrets.push("GOOGLE_OAUTH_CLIENT_SECRET");
    }
    if (oauthCfg?.github?.enabled !== false && oauthCfg?.github?.clientId) {
      missingCheckSecrets.push("GITHUB_OAUTH_CLIENT_SECRET");
    }
    if (missingCheckSecrets.length > 0) {
      try {
        await ensureEnvironmentSecrets(
          {
            apiUrl,
            token: accessToken,
            serverId: resolvedServerId,
            env: resolvedEnv,
          },
          missingCheckSecrets,
          {
            wait:
              (options as { wait?: boolean }).wait !== false &&
              process.env.CI !== "true",
            silentIfConfigured: true,
          }
        );
      } catch (secretErr: any) {
        console.warn(
          `⚠ ${secretErr?.message || "Environment secret check incomplete."}`
        );
      }
    }
  };

  // 6. Live-server-verified No-Op short-circuit: 0 bytes uploaded, 0 duplicate snapshots, 0 drift risk!
  if (
    preflight?.exists === true &&
    preflight.hashes &&
    changedDomains &&
    changedDomains.size === 0 &&
    !appAuthChanged
  ) {
    const syncedHashes: TargetHashes = {
      ...localHashes,
      applicationAuth: preflight.hashes.applicationAuth,
    };
    persistLocalSyncState(preflight.serverId, preflight.version, syncedHashes);
    await runPostPushSecretCheck(preflight.serverId);

    const totalSec = ((performance.now() - pushTotalStartMs) / 1000).toFixed(2);
    console.log(
      `\n✔ Push completed successfully — already up to date (v${preflight.version}, 0 changes in ${totalSec}s; scan ${scanMs}ms, validate ${validateMs}ms)`
    );
    if (preflight.serverId) {
      const urls = getServerDashboardUrl(
        apiUrl,
        preflight.serverId,
        resolvedEnv
      );
      console.log(`  Studio: ${urls.studioUrl}`);
    }
    return;
  }

  // 7. Push changed domains (or full snapshot on first push / --force) to backend
  if (changedDomains) {
    const deltaLabels = [
      ...changedDomains,
      ...(appAuthChanged && snapshot.applicationAuth ? ["applicationAuth"] : []),
    ];
    console.log(
      `🚀 Pushing ${deltaLabels.length} changed domain(s) [${deltaLabels.join(", ")}] to Backant...`
    );
  } else {
    console.log("🚀 Pushing to Backant...");
  }

  try {
    const pushFn = deps?.pushSnapshot ?? pushSnapshot;
    const uploadStartMs = performance.now();
    const results = deps?.pushSnapshot
      ? await pushFn(
          apiUrl,
          accessToken,
          snapshot,
          algorithmHash,
          lastKnownHashes,
          resolvedEnv
        )
      : await pushFn(
          apiUrl,
          accessToken,
          snapshot,
          algorithmHash,
          lastKnownHashes,
          resolvedEnv,
          {
            ...(changedDomains ? { includedDomains: changedDomains } : {}),
            includeApplicationAuth: appAuthChanged,
            clientHashes: localHashes,
          }
        );
    const uploadMs = Math.round(performance.now() - uploadStartMs);

    // 8. Handle results (partial success across ALL 10 domains including lib & views!)
    if (!results) {
      console.error("✖ Push failed: No results returned");
      process.exit(1);
    }

    const domainEntries: Array<
      [keyof NonNullable<BackendApiResponse["results"]>, string]
    > = [
      ["routes", "Routes"],
      ["actions", "Actions"],
      ["jobs", "Jobs"],
      ["models", "Models"],
      ["flows", "Flows"],
      ["lib", "Lib"],
      ["views", "Views"],
      ["services", "Services"],
      ["assets", "Assets"],
      ["applicationAuth", "Application auth"],
    ];

    let hasConflicts = false;
    let hasErrors = false;
    let hasSuccess = false;

    for (const [domainKey, label] of domainEntries) {
      const domainResult = results[domainKey];
      if (!domainResult) continue;

      if (domainResult.conflict) {
        hasConflicts = true;
        console.error(`✖ ${label}: Conflict detected`);
        if (domainResult.currentHash) {
          console.error(`  Current hash: ${domainResult.currentHash}`);
        }
        if (domainResult.reason) {
          console.error(`  ${domainResult.reason}`);
        }
        if (domainResult.suggestion) {
          console.error(`  ${domainResult.suggestion}`);
        }
      } else if (domainResult.error || domainResult.success === false) {
        hasErrors = true;
        console.error(
          `✖ ${label}: ${
            domainResult.error || domainResult.reason || "Push failed"
          }`
        );
      } else if (domainResult.success) {
        hasSuccess = true;
        const suffix = domainResult.unchanged ? " (unchanged)" : "";
        console.log(`✔ ${label}: Pushed successfully${suffix}`);
      }
    }

    // 9. Update snapshot & target registry with complete domain hashes
    const existingSnapshot = snapshotFile || {};
    const meta = (results as any)?.__meta as
      | BackendApiResponse["data"]
      | undefined;
    const resolvedServerId =
      meta?.serverId || preflight?.serverId || existingSnapshot.serverId;
    const resolvedVersion =
      meta?.version ?? preflight?.version ?? existingSnapshot.version;

    const resolveDomainHash = (
      domainKey:
        | "routes"
        | "actions"
        | "jobs"
        | "models"
        | "flows"
        | "lib"
        | "views"
        | "services"
        | "assets",
      localHash: string
    ): string | undefined => {
      const domainResult = results?.[domainKey];
      if (domainResult?.hash) {
        return domainResult.hash;
      }
      if (
        domainResult?.conflict ||
        domainResult?.error ||
        domainResult?.success === false
      ) {
        return targetSavedHashes?.[domainKey];
      }
      if (changedDomains && !changedDomains.has(domainKey) && preflight?.hashes) {
        return preflight.hashes[domainKey];
      }
      return localHash;
    };

    const appAuthResult = results?.applicationAuth;
    const resolvedAppAuthHash = appAuthResult?.hash
      ? appAuthResult.hash
      : appAuthResult?.conflict ||
          appAuthResult?.error ||
          appAuthResult?.success === false
        ? targetSavedHashes?.applicationAuth
        : !appAuthChanged && preflight?.hashes
          ? preflight.hashes.applicationAuth
          : targetSavedHashes?.applicationAuth;

    const resolvedHashes: TargetHashes = {
      routes: resolveDomainHash("routes", localHashes.routes),
      routesFingerprint:
        results?.routes?.conflict || results?.routes?.success === false
          ? targetSavedHashes?.routesFingerprint
          : results?.routes?.fingerprint || localHashes.routesFingerprint,
      actions: resolveDomainHash("actions", localHashes.actions),
      jobs: resolveDomainHash("jobs", localHashes.jobs),
      models: resolveDomainHash("models", localHashes.models),
      modelsFingerprint:
        results?.models?.conflict || results?.models?.success === false
          ? targetSavedHashes?.modelsFingerprint
          : results?.models?.fingerprint || localHashes.modelsFingerprint,
      flows: resolveDomainHash("flows", localHashes.flows),
      lib: resolveDomainHash("lib", localHashes.lib),
      views: resolveDomainHash("views", localHashes.views),
      services: resolveDomainHash("services", localHashes.services),
      assets: resolveDomainHash("assets", localHashes.assets),
      ...(resolvedAppAuthHash && { applicationAuth: resolvedAppAuthHash }),
      ...(snapshot.applicationAuth &&
        !appAuthResult?.conflict &&
        appAuthResult?.success !== false && {
          applicationAuthLocal: localHashes.applicationAuthLocal,
        }),
      algorithm: algorithmHash,
    };

    persistLocalSyncState(resolvedServerId, resolvedVersion, resolvedHashes);
    console.log("✔ Snapshot saved: .bestudio/snapshot.json");

    if (snapshot.models && snapshot.models.length > 0) {
      console.log("✔ LiveModels synced: .bestudio/live-models.ts");
    }

    // 10. Check conflicts / errors after saving snapshot
    if (hasConflicts) {
      console.error("\n✖ Push completed with conflicts");
      console.error("  Resolve conflicts and push again");
      process.exit(1);
    }

    if (hasErrors) {
      console.error("\n✖ Push completed with errors");
      process.exit(1);
    }

    if (!hasSuccess) {
      console.error("✖ No domains were pushed");
      process.exit(1);
    }

    await runPostPushSecretCheck(resolvedServerId);

    const totalSec = ((performance.now() - pushTotalStartMs) / 1000).toFixed(2);
    console.log(
      `\n✔ Push completed successfully in ${totalSec}s (scan ${scanMs}ms, validate ${validateMs}ms, push ${uploadMs}ms)`
    );
    if (resolvedServerId) {
      const urls = getServerDashboardUrl(apiUrl, resolvedServerId, resolvedEnv);
      console.log(`  Studio: ${urls.studioUrl}`);
    }
  } catch (error: any) {
    const apiErr = error as BackantApiError;
    const statusSuffix = apiErr?.status ? ` (HTTP ${apiErr.status})` : "";
    console.error(`✖ Push failed${statusSuffix}`);
    if (error?.message) {
      console.error(`  ${error.message}`);
    }
    if (apiErr?.traceId) {
      console.error(`  Trace ID: ${apiErr.traceId}`);
    }
    if (apiErr?.autoReportedCode) {
      console.error(`\n📨 Automatically reported to Backant (${apiErr.autoReportedCode})`);
    }
    process.exit(1);
  }
}

export const pushCommandDefinition = addTargetOptions(
  new Command("push")
    .description(
      "Push project snapshot to BE Studio Cloud by default; use --staging for day-to-day development"
    )
    .option("--force", "Bypass canonical format check")
    .option(
      "--skip-validate",
      "Skip local validation (e.g. when backant validate was already run)"
    )
    .option(
      "--env <env>",
      "Environment on the selected target (default: BESTUDIO_ENV or dev)"
    )
    .option(
      "--account <account>",
      "Account ID, label (e.g. Work), or email to use / relink for this push"
    )
    .option(
      "--token <token>",
      "Access token for this command; otherwise use saved target credentials"
    )
    .option(
      "--no-wait",
      "Print missing secret dashboard links and exit without waiting"
    )
)
  .addHelpText(
    "after",
    `
Examples:
  backant validate
  backant push --env prod
  backant push --env dev --skip-validate
  backant push --staging --env dev

Cloud (production) is the default target.
--env selects dev, staging, or prod within the selected server; it does not
select Cloud vs staging.
`
  )
  .action((options) => pushCommand(options));
