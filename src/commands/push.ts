import { Command } from "commander";
import fs from "fs";
import path from "path";
import os from "os";
import { execSync } from "child_process";
import { scanJobs } from "../utils/job-scanner.js";
import { scanServices, ServicesConfig } from "../utils/services-scanner.js";
import { scanAssets, AssetsConfig } from "../utils/assets-scanner.js";
import { scanModels, ModelDefinition } from "../utils/model-scanner.js";
import { generateLiveModels } from "../utils/live-models-generator.js";
import {
  calculateDomainHash,
  calculateAlgorithmHash,
} from "../utils/hash-utils.js";
import {
  canonicalizeWorkspace,
  canonicalizeSnapshot,
} from "../utils/format-utils.js";

// Helper function to scan routes in workspace format (with actionId)
function scanRoutesForSnapshot(projectRoot: string): Array<{
  id: string;
  method: string;
  path: string;
  file: {
    entry: string;
  };
  actionId: string;
}> {
  const routesDir = path.join(projectRoot, "routes");
  const routes: Array<{
    id: string;
    method: string;
    path: string;
    file: {
      entry: string;
    };
    actionId: string;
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
      !routeJson.action
    ) {
      continue;
    }

    // Resolve action path relative to route.json location
    const actionFullPath = path.resolve(
      path.dirname(routeJsonPath),
      routeJson.action
    );
    const actionRelativePath = path
      .relative(projectRoot, actionFullPath)
      .replace(/\\/g, "/");

    // Generate route ID
    const routeId = `${routeJson.method}:${routeJson.path}`;

    // Generate actionId from route ID
    const actionId = `action-${routeId}`;

    const routeJsonRelativePath = path
      .relative(projectRoot, routeJsonPath)
      .replace(/\\/g, "/");

    routes.push({
      id: routeId,
      method: routeJson.method,
      path: routeJson.path,
      file: {
        entry: routeJsonRelativePath,
      },
      actionId,
    });
  }

  return routes;
}

interface Config {
  name: string;
  version: string;
  schemaVersion: number;
  autoFormat?: boolean;
}

interface RouteJson {
  method: string;
  path: string;
  action: string;
}

interface AuthData {
  apiUrl: string;
  accessToken: string;
  userId: string;
  tenantId: string;
  loggedInAt: string;
}

interface PushSnapshot {
  project: {
    name: string;
  };
  routes: Array<{
    id: string;
    method: string;
    path: string;
    actionId?: string; // Reference to action ID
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
  services?: ServicesConfig;
  assets?: AssetsConfig;
  createdAt: string;
}

interface BackendApiResponse {
  success: boolean;
  data?: {
    serverId: string;
    version: number;
  };
  error?: string;
  results?: {
    routes?: {
      success?: boolean;
      hash?: string;
      conflict?: boolean;
      currentHash?: string;
      reason?: string;
      suggestion?: string;
    };
    actions?: {
      success?: boolean;
      hash?: string;
      conflict?: boolean;
      currentHash?: string;
      reason?: string;
      suggestion?: string;
    };
    jobs?: {
      success?: boolean;
      hash?: string;
      conflict?: boolean;
      currentHash?: string;
      reason?: string;
      suggestion?: string;
    };
    models?: {
      success?: boolean;
      hash?: string;
      conflict?: boolean;
      currentHash?: string;
      reason?: string;
      suggestion?: string;
    };
  };
}

function getAuthPath(): string {
  const homeDir = os.homedir();
  return path.join(homeDir, ".bestudio", "auth.json");
}

function loadAuth(): AuthData | null {
  const authPath = getAuthPath();

  if (!fs.existsSync(authPath)) {
    return null;
  }

  try {
    const content = fs.readFileSync(authPath, "utf-8");
    return JSON.parse(content) as AuthData;
  } catch {
    return null;
  }
}

function loadConfig(projectRoot: string): Config | null {
  const configPath = path.join(projectRoot, "bestudio.config.json");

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

function runValidate(): boolean {
  try {
    // Run validate command and capture output
    execSync("bestudio validate", {
      stdio: "pipe",
      cwd: process.cwd(),
    });
    return true;
  } catch (error: any) {
    // Validation failed
    const output = error.stdout?.toString() || error.stderr?.toString() || "";
    console.log(output);
    return false;
  }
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

function generatePushSnapshot(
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
        !routeJson.action
      ) {
        return;
      }

      // Read action source
      const actionSource = readActionSource(routeJson.action, routeJsonPath);
      if (!actionSource) {
        return;
      }

      // Read action config (config.ts) if it exists
      const configCode = readActionConfig(routeJson.action, routeJsonPath);

      // Generate route ID from method + path (stable identifier)
      const routeId = `${routeJson.method}:${routeJson.path}`;

      // Generate action ID from route ID (for now, can be improved later)
      const actionId = `action-${routeId}`;

      // Calculate file paths
      const routeJsonRelativePath = path
        .relative(projectRoot, routeJsonPath)
        .replace(/\\/g, "/");
      const actionFullPath = path.resolve(
        path.dirname(routeJsonPath),
        routeJson.action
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
      });
    });
  }

  // Scan jobs, services, assets, models
  const jobs = scanJobs(projectRoot);
  const services = scanServices(projectRoot);
  const assets = scanAssets(projectRoot);
  const models = scanModels(projectRoot);

  const actions =
    actionsMap.size > 0
      ? Array.from(actionsMap.values()).sort((a, b) => a.id.localeCompare(b.id))
      : undefined;

  return {
    project: {
      name: config.name,
    },
    routes,
    actions,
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

async function pushSnapshot(
  apiUrl: string,
  accessToken: string,
  snapshot: PushSnapshot,
  algorithmHash: string,
  lastKnownHashes: {
    routes?: string;
    actions?: string;
    jobs?: string;
    models?: string;
  }
): Promise<BackendApiResponse["results"]> {
  const url = `${apiUrl}/system/snapshot/push`;

  // Build domain-based push request
  const pushRequest: any = {
    snapshot: {
      project: snapshot.project,
    },
    domains: {},
    algorithmHash,
    env: "dev", // Default to dev for now
  };

  // Add routes domain
  if (snapshot.routes && snapshot.routes.length > 0) {
    pushRequest.domains.routes = {
      snapshot: snapshot.routes,
      ...(lastKnownHashes.routes && { lastKnownHash: lastKnownHashes.routes }),
    };
  }

  // Add actions domain
  if (snapshot.actions && snapshot.actions.length > 0) {
    pushRequest.domains.actions = {
      snapshot: snapshot.actions,
      ...(lastKnownHashes.actions && {
        lastKnownHash: lastKnownHashes.actions,
      }),
    };
  }

  // Add jobs domain
  if (snapshot.jobs && snapshot.jobs.length > 0) {
    pushRequest.domains.jobs = {
      snapshot: snapshot.jobs,
      ...(lastKnownHashes.jobs && { lastKnownHash: lastKnownHashes.jobs }),
    };
  }

  // Add models domain
  if (snapshot.models && snapshot.models.length > 0) {
    pushRequest.domains.models = {
      snapshot: snapshot.models,
      ...(lastKnownHashes.models && { lastKnownHash: lastKnownHashes.models }),
    };
  }

  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(pushRequest),
    });
  } catch (error: any) {
    throw new Error(
      `Network error: ${error.message || "Failed to connect to server"}`
    );
  }

  let apiResponse: BackendApiResponse;
  try {
    apiResponse = await response.json();
  } catch (error: any) {
    throw new Error("Failed to parse response as JSON");
  }

  if (!response.ok || !apiResponse.success) {
    const errorMessage =
      apiResponse.error || response.statusText || "Push failed";
    throw new Error(errorMessage);
  }

  return apiResponse.results || {};
}

async function pushCommand(options: { force?: boolean }) {
  // 1. Check login
  const auth = loadAuth();
  if (!auth) {
    console.error("✖ Not logged in. Run `bestudio login`");
    process.exit(1);
  }

  // 2. Check project
  const projectRoot = process.cwd();
  const config = loadConfig(projectRoot);
  if (!config) {
    console.error("✖ Not a BE Studio project");
    process.exit(1);
  }

  // 3. Canonical format check (unless --force)
  if (!options.force) {
    const { isCanonical } = await import("../utils/format-utils.js");
    const routesCanonical = isCanonical("routes", projectRoot);
    const jobsCanonical = isCanonical("jobs", projectRoot);
    const modelsCanonical = isCanonical("models", projectRoot);

    if (!routesCanonical || !jobsCanonical || !modelsCanonical) {
      // For now, canonical check is basic - format system can be enhanced
      // We don't fail here since format is not fully implemented
      // console.error("✖ Workspace is not canonical");
      // console.error("  Run: bestudio format");
      // console.error("  Or use --force to bypass (not recommended)");
      // process.exit(1);
    }
  }

  // 4. Run validation
  console.log("🔍 Validating project...");
  const isValid = runValidate();
  if (!isValid) {
    console.error("✖ Validation failed. Fix errors before push.");
    process.exit(1);
  }

  // 5. Generate snapshot
  console.log("📦 Generating snapshot...");
  const snapshot = generatePushSnapshot(projectRoot, config);

  // 6. Calculate hashes
  const algorithmHash = calculateAlgorithmHash();

  // Calculate domain hashes for current snapshot
  const routesHash = calculateDomainHash("routes", snapshot.routes);
  const actionsHash = snapshot.actions
    ? calculateDomainHash("actions", snapshot.actions)
    : undefined;
  const jobsHash = snapshot.jobs
    ? calculateDomainHash("jobs", snapshot.jobs)
    : undefined;
  const modelsHash = snapshot.models
    ? calculateDomainHash("models", snapshot.models)
    : undefined;

  // 7. Load last known hashes from snapshot file
  const snapshotFile = loadSnapshotFile(projectRoot);
  const lastKnownHashes: {
    routes?: string;
    actions?: string;
    jobs?: string;
    models?: string;
  } = {};

  if (snapshotFile?.hashes) {
    if (snapshotFile.hashes.routes) {
      lastKnownHashes.routes = snapshotFile.hashes.routes;
    }
    if (snapshotFile.hashes.actions) {
      lastKnownHashes.actions = snapshotFile.hashes.actions;
    }
    if (snapshotFile.hashes.jobs) {
      lastKnownHashes.jobs = snapshotFile.hashes.jobs;
    }
    if (snapshotFile.hashes.models) {
      lastKnownHashes.models = snapshotFile.hashes.models;
    }
  }

  // 8. Push to backend
  console.log("🚀 Pushing to BE Studio...");
  try {
    const results = await pushSnapshot(
      auth.apiUrl,
      auth.accessToken,
      snapshot,
      algorithmHash,
      lastKnownHashes
    );

    // 9. Handle results (partial success)
    if (!results) {
      console.error("✖ Push failed: No results returned");
      process.exit(1);
    }

    let hasConflicts = false;
    let hasSuccess = false;

    if (results.routes) {
      if (results.routes.conflict) {
        hasConflicts = true;
        console.error("✖ Routes: Conflict detected");
        console.error(`  Current hash: ${results.routes.currentHash}`);
        if (results.routes.suggestion) {
          console.error(`  ${results.routes.suggestion}`);
        }
      } else if (results.routes.success) {
        hasSuccess = true;
        console.log("✔ Routes: Pushed successfully");
      }
    }

    if (results.actions) {
      if (results.actions.conflict) {
        hasConflicts = true;
        console.error("✖ Actions: Conflict detected");
        console.error(`  Current hash: ${results.actions.currentHash}`);
        if (results.actions.suggestion) {
          console.error(`  ${results.actions.suggestion}`);
        }
      } else if (results.actions.success) {
        hasSuccess = true;
        console.log("✔ Actions: Pushed successfully");
      }
    }

    if (results.jobs) {
      if (results.jobs.conflict) {
        hasConflicts = true;
        console.error("✖ Jobs: Conflict detected");
        console.error(`  Current hash: ${results.jobs.currentHash}`);
        if (results.jobs.suggestion) {
          console.error(`  ${results.jobs.suggestion}`);
        }
      } else if (results.jobs.success) {
        hasSuccess = true;
        console.log("✔ Jobs: Pushed successfully");
      }
    }

    if (results.models) {
      if (results.models.conflict) {
        hasConflicts = true;
        console.error("✖ Models: Conflict detected");
        console.error(`  Current hash: ${results.models.currentHash}`);
        if (results.models.suggestion) {
          console.error(`  ${results.models.suggestion}`);
        }
      } else if (results.models.success) {
        hasSuccess = true;
        console.log("✔ Models: Pushed successfully");
      }
    }

    // 10. Update snapshot file with new hashes (even if conflicts exist)
    // This ensures snapshot.json has the latest currentHash values for next push
    const snapshotPath = path.join(projectRoot, ".bestudio", "snapshot.json");
    const snapshotDir = path.dirname(snapshotPath);

    if (!fs.existsSync(snapshotDir)) {
      fs.mkdirSync(snapshotDir, { recursive: true });
    }

    // Load existing snapshot or create new
    const existingSnapshot = snapshotFile || {
      snapshotFormatVersion: 1,
      project: snapshot.project,
      routes: [],
      actions: [],
      jobs: [],
      models: [],
    };

    // Convert routes to workspace format (with actionId)
    // This ensures snapshot file format consistency with snapshot command
    const routesInWorkspaceFormat = scanRoutesForSnapshot(projectRoot);

    // Update with new data and hashes
    // For conflicts, keep existing hash (don't update) so user must pull first
    const snapshotToSave = {
      snapshotFormatVersion: 1,
      project: snapshot.project,
      routes: routesInWorkspaceFormat,
      actions: snapshot.actions
        ? [...snapshot.actions].sort((a, b) => a.id.localeCompare(b.id))
        : [],
      jobs: snapshot.jobs || [],
      models: snapshot.models || [],
      services: snapshot.services,
      assets: snapshot.assets,
      hashes: {
        routes:
          results?.routes?.hash ||
          (results?.routes?.conflict
            ? existingSnapshot.hashes?.routes
            : undefined) ||
          routesHash,
        // Success: use new hash, Conflict: keep existing hash, Neither: use local hash
        actions:
          results?.actions?.hash ||
          (results?.actions?.conflict
            ? existingSnapshot.hashes?.actions
            : undefined) ||
          actionsHash,
        jobs:
          results?.jobs?.hash ||
          (results?.jobs?.conflict
            ? existingSnapshot.hashes?.jobs
            : undefined) ||
          jobsHash,
        models:
          results?.models?.hash ||
          (results?.models?.conflict
            ? existingSnapshot.hashes?.models
            : undefined) ||
          modelsHash,
        algorithm: algorithmHash,
      },
      ...(existingSnapshot.serverId && { serverId: existingSnapshot.serverId }),
      ...(existingSnapshot.version && { version: existingSnapshot.version }),
      ...(existingSnapshot.createdAt && {
        createdAt: existingSnapshot.createdAt,
      }),
      pushedAt: new Date().toISOString(),
    };

    fs.writeFileSync(
      snapshotPath,
      JSON.stringify(snapshotToSave, null, 2),
      "utf-8"
    );

    const relativePath = path
      .relative(projectRoot, snapshotPath)
      .replace(/\\/g, "/");
    console.log(`✔ Snapshot saved: ${relativePath}`);

    // 11. Generate LiveModels if models exist
    if (snapshot.models && snapshot.models.length > 0) {
      console.log("📝 Generating LiveModels...");

      const liveModelsPath = path.join(
        projectRoot,
        ".bestudio",
        "live-models.ts"
      );

      // Extract base URL from apiUrl (remove /api suffix if exists)
      let baseUrl = auth.apiUrl;
      if (baseUrl.endsWith("/api")) {
        baseUrl = baseUrl.slice(0, -4);
      }

      const serverId = existingSnapshot.serverId || "unknown";
      const liveModelsContent = generateLiveModels(
        snapshot.models,
        serverId,
        baseUrl
      );

      fs.writeFileSync(liveModelsPath, liveModelsContent, "utf-8");

      const liveModelsRelativePath = path
        .relative(projectRoot, liveModelsPath)
        .replace(/\\/g, "/");
      console.log(`✔ LiveModels generated: ${liveModelsRelativePath}`);
    }

    // 12. Check conflicts after saving snapshot
    if (hasConflicts) {
      console.error("\n✖ Push completed with conflicts");
      console.error("  Resolve conflicts and push again");
      process.exit(1);
    }

    if (!hasSuccess) {
      console.error("✖ No domains were pushed");
      process.exit(1);
    }

    // Apply autoFormat if enabled
    const autoFormat = config.autoFormat !== false; // Default to true
    if (autoFormat) {
      // Format workspace files for all domains
      for (const domainToFormat of ["routes", "actions", "jobs", "models"]) {
        canonicalizeWorkspace(domainToFormat, projectRoot);
      }

      // Format snapshot
      const snapshotPath = path.join(projectRoot, ".bestudio", "snapshot.json");
      if (fs.existsSync(snapshotPath)) {
        const snapshotContent = fs.readFileSync(snapshotPath, "utf-8");
        const snapshot = JSON.parse(snapshotContent);
        const formattedSnapshot = canonicalizeSnapshot(snapshot);
        fs.writeFileSync(
          snapshotPath,
          JSON.stringify(formattedSnapshot, null, 2) + "\n",
          "utf-8"
        );
      }
    }

    console.log("\n✔ Push completed successfully");
  } catch (error: any) {
    console.error("✖ Push failed");
    if (error.message) {
      console.error(`  ${error.message}`);
    }
    process.exit(1);
  }
}

export const pushCommandDefinition = new Command("push")
  .description("Push project snapshot to BE Studio")
  .option("--force", "Bypass canonical format check")
  .action(pushCommand);
