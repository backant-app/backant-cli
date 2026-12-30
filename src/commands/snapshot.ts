import { Command } from "commander";
import fs from "fs";
import path from "path";
import { scanJobs } from "../utils/job-scanner.js";
import { scanServices, ServicesConfig } from "../utils/services-scanner.js";
import { scanAssets, AssetsConfig } from "../utils/assets-scanner.js";
import { scanModels, ModelDefinition } from "../utils/model-scanner.js";
import { scanFlows } from "../utils/flow-scanner.js";
import { scanLibFiles, type ScannedLibFile } from "../utils/lib-scanner.js";
import { computeLibManifestHash } from "../__generated__/sandbox-compiler/index.js";
import {
  calculateDomainHash,
  calculateAlgorithmHash,
} from "../utils/hash-utils.js";
import {
  canonicalizeRoutes,
  canonicalizeJobs,
  canonicalizeModels,
  canonicalizeActions,
} from "../utils/format-utils.js";
import {
  resolveProjectConfigFilename,
  resolveProjectConfigPath,
} from "../utils/project-config.js";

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

export interface StudioSnapshot {
  snapshotFormatVersion: number;
  project: {
    name: string;
    schemaVersion?: number;
  };
  applicationAuth?: Record<string, unknown>;
  routes: Array<{
    id: string;
    method: string;
    path: string;
    file: {
      entry: string;
    };
    actionId?: string;
    flowId?: string;
    metadata?: Record<string, unknown>;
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
  services?: ServicesConfig;
  assets?: AssetsConfig;
  models?: ModelDefinition[];
  flows?: Array<{
    id: string;
    name: string;
    flow: any;
    file: { entry: string };
  }>;
  lib?: ScannedLibFile[];
  hashes?: {
    routes?: string;
    actions?: string;
    jobs?: string;
    models?: string;
    lib?: string;
    algorithm?: string;
  };
}

function loadConfig(projectRoot: string): Config {
  const configFilename = resolveProjectConfigFilename(projectRoot);
  const configPath = resolveProjectConfigPath(projectRoot);

  if (!fs.existsSync(configPath)) {
    throw new Error(`${configFilename} not found`);
  }

  let config: Config;
  try {
    const content = fs.readFileSync(configPath, "utf-8");
    config = JSON.parse(content) as Config;
  } catch (error: any) {
    throw new Error(`Failed to parse ${configFilename}: ${error.message}`);
  }

  if (!config.name) {
    throw new Error("config.name is required");
  }

  return config;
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

function getRelativePath(fullPath: string, projectRoot: string): string {
  return path.relative(projectRoot, fullPath).replace(/\\/g, "/");
}

function collectRouteJsonFiles(dir: string): string[] {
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
}

function scanRoutes(projectRoot: string): StudioSnapshot["routes"] {
  const routesDir = path.join(projectRoot, "routes");
  const routes: StudioSnapshot["routes"] = [];

  if (!fs.existsSync(routesDir)) {
    return routes;
  }

  const routeJsonPaths = collectRouteJsonFiles(routesDir);

  for (let index = 0; index < routeJsonPaths.length; index++) {
    const routeJsonPath = routeJsonPaths[index];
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

    // Calculate route.json relative path
    const routeJsonRelativePath = getRelativePath(routeJsonPath, projectRoot);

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

    // Resolve action path relative to route.json location
    const actionFullPath = path.resolve(
      path.dirname(routeJsonPath),
      routeJson.action!
    );
    const actionRelativePath = getRelativePath(actionFullPath, projectRoot);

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

function scanActions(projectRoot: string): StudioSnapshot["actions"] {
  const routesDir = path.join(projectRoot, "routes");
  const actionsMap = new Map<
    string,
    { id: string; code: string; configCode?: string; file: { entry: string } }
  >();

  if (!fs.existsSync(routesDir)) {
    return undefined;
  }

  const routeJsonPaths = collectRouteJsonFiles(routesDir);

  for (const routeJsonPath of routeJsonPaths) {
    const routeJson = readRouteJson(routeJsonPath);

    if (
      !routeJson ||
      !routeJson.method ||
      !routeJson.path ||
      !routeJson.action
    ) {
      continue;
    }

    // Resolve action path relative to route.json location
    const actionFullPath = path.resolve(
      path.dirname(routeJsonPath),
      routeJson.action
    );

    if (!fs.existsSync(actionFullPath)) {
      continue;
    }

    // Generate route ID and action ID
    const routeId = `${routeJson.method}:${routeJson.path}`;
    const actionId = `action-${routeId}`;

    // Read action source
    const actionSource = fs.readFileSync(actionFullPath, "utf-8");

    // Try to read config.ts if it exists
    const actionDir = path.dirname(actionFullPath);
    const configPath = path.join(actionDir, "config.ts");
    const configCode = fs.existsSync(configPath)
      ? fs.readFileSync(configPath, "utf-8")
      : undefined;

    // Calculate action.ts relative path
    const actionRelativePath = getRelativePath(actionFullPath, projectRoot);

    // Add action to map (deduplicate by actionId)
    if (!actionsMap.has(actionId)) {
      actionsMap.set(actionId, {
        id: actionId,
        code: actionSource,
        file: {
          entry: actionRelativePath,
        },
        ...(configCode && { configCode }),
      });
    }
  }

  return actionsMap.size > 0
    ? Array.from(actionsMap.values()).sort((a, b) => a.id.localeCompare(b.id))
    : undefined;
}

export function generateSnapshot(projectRoot: string): StudioSnapshot & {
  serverId?: string;
  version?: number;
  pushedAt?: string;
  createdAt?: string;
} {
  const config = loadConfig(projectRoot);

  // Load existing snapshot to preserve metadata fields
  const existingSnapshotPath = path.join(
    projectRoot,
    ".bestudio",
    "snapshot.json"
  );
  let existingSnapshot: any = null;
  if (fs.existsSync(existingSnapshotPath)) {
    try {
      const content = fs.readFileSync(existingSnapshotPath, "utf-8");
      existingSnapshot = JSON.parse(content);
    } catch {
      // Parse error - ignore and continue
    }
  }

  const routes = scanRoutes(projectRoot);
  const actions = scanActions(projectRoot);
  const jobsRaw = scanJobs(projectRoot);
  const services = scanServices(projectRoot);
  const assets = scanAssets(projectRoot);
  const modelsRaw = scanModels(projectRoot);
  const flowsRaw = scanFlows(projectRoot);
  const libFiles = scanLibFiles(projectRoot);
  const libHash = libFiles.length > 0 ? computeLibManifestHash(libFiles) : undefined;

  // Add file.entry to flows
  const flows = flowsRaw.map((f) => ({
    id: f.id,
    name: f.name,
    flow: f.flow,
    file: {
      entry: f.filePath,
    },
  }));

  // Add file.entry to jobs
  const jobs = jobsRaw.map((job) => ({
    id: job.id,
    code: job.code,
    file: {
      entry: job.filePath,
    },
  }));

  // Add file.entry to models
  const models = modelsRaw.map((model) => ({
    ...model,
    file: {
      entry: model.filePath,
    },
  }));

  // Convert routes to hash format (with actionId instead of action.file)
  // For hash calculation, we need routes with actionId references
  const routesForHash = routes.map((route) => {
    // For flow routes, actionId is empty
    const actionId = route.flowId ? "" : (route.actionId || `action-${route.id}`);
    return {
      id: route.id,
      method: route.method,
      path: route.path,
      actionId,
      file: route.file,
    };
  });

  // Calculate hashes
  // Routes hash includes only route metadata (method, path, actionId)
  const routesHash = calculateDomainHash("routes", routesForHash);

  // Actions hash includes action code
  const actionsHash = actions
    ? calculateDomainHash("actions", actions)
    : undefined;

  // Jobs hash (include file.entry)
  const jobsHash =
    jobs.length > 0 ? calculateDomainHash("jobs", jobs) : undefined;

  // Models hash
  const modelsHash =
    models.length > 0 ? calculateDomainHash("models", models) : undefined;

  const algorithmHash = calculateAlgorithmHash();

  const snapshot: StudioSnapshot & {
    serverId?: string;
    version?: number;
    pushedAt?: string;
    createdAt?: string;
  } = {
    snapshotFormatVersion: 1,
    project: {
      name: config.name,
      schemaVersion: config.schemaVersion,
    },
    ...(config.applicationAuth && { applicationAuth: config.applicationAuth }),
    routes: canonicalizeRoutes(routes),
    actions: actions ? canonicalizeActions(actions) : undefined,
    jobs: jobs.length > 0 ? canonicalizeJobs(jobs) : undefined,
    services: services || undefined,
    assets: assets || undefined,
    models: models.length > 0 ? canonicalizeModels(models) : undefined,
    flows: flows.length > 0 ? flows : undefined,
    lib: libFiles.length > 0 ? libFiles : undefined,
    hashes: {
      routes: routesHash,
      ...(actionsHash && { actions: actionsHash }),
      ...(jobsHash && { jobs: jobsHash }),
      ...(modelsHash && { models: modelsHash }),
      ...(libHash && { lib: libHash }),
      algorithm: algorithmHash,
    },
  };

  // Preserve metadata fields from existing snapshot
  if (existingSnapshot) {
    if (existingSnapshot.serverId) {
      snapshot.serverId = existingSnapshot.serverId;
    }
    if (existingSnapshot.version !== undefined) {
      snapshot.version = existingSnapshot.version;
    }
    if (existingSnapshot.pushedAt) {
      snapshot.pushedAt = existingSnapshot.pushedAt;
    }
    if (existingSnapshot.createdAt) {
      snapshot.createdAt = existingSnapshot.createdAt;
    }
  }

  return snapshot;
}

function writeSnapshot(
  snapshot: StudioSnapshot & {
    serverId?: string;
    version?: number;
    pushedAt?: string;
    createdAt?: string;
  },
  outputPath: string
): void {
  const outputDir = path.dirname(outputPath);

  // Create .bestudio directory if it doesn't exist
  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
  }

  fs.writeFileSync(outputPath, JSON.stringify(snapshot, null, 2), "utf-8");
}

function runSnapshot(options: { out?: string }) {
  const projectRoot = process.cwd();
  const outputPath = options.out
    ? path.resolve(projectRoot, options.out)
    : path.join(projectRoot, ".bestudio", "snapshot.json");

  console.log("📦 Generating snapshot...");

  let snapshot: ReturnType<typeof generateSnapshot>;
  try {
    snapshot = generateSnapshot(projectRoot);
    writeSnapshot(snapshot, outputPath);
  } catch (error: any) {
    console.error(`✖ ${error.message || "Failed to generate snapshot"}`);
    process.exit(1);
  }

  const relativeOutputPath = path
    .relative(projectRoot, outputPath)
    .replace(/\\/g, "/");

  console.log(`✔ Routes scanned: ${snapshot.routes.length}`);
  console.log(`✔ Jobs scanned: ${snapshot.jobs?.length || 0}`);
  if (snapshot.services) {
    const serviceNames = Object.keys(snapshot.services);
    console.log(
      `✔ Services scanned: ${serviceNames.length} (${serviceNames.join(", ")})`
    );
  }
  if (snapshot.assets) {
    console.log(`✔ Assets config scanned`);
  }
  console.log(`✔ Models scanned: ${snapshot.models?.length || 0}`);
  console.log(`✔ Flows scanned: ${snapshot.flows?.length || 0}`);
  console.log(`✔ Snapshot written: ${relativeOutputPath}`);
}

export const snapshotCommand = new Command("snapshot")
  .option("--out <file>", "Output file path (default: .bestudio/snapshot.json)")
  .description("Generate BE Studio project snapshot")
  .addHelpText("after", `
Example:
  backant snapshot --out .bestudio/snapshot.json
`)
  .action(runSnapshot);
