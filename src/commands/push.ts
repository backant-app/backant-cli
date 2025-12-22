import { Command } from "commander";
import fs from "fs";
import path from "path";
import os from "os";
import { execSync } from "child_process";
import { scanJobs } from "../utils/job-scanner.js";
import { scanServices, ServicesConfig } from "../utils/services-scanner.js";
import { scanAssets, AssetsConfig } from "../utils/assets-scanner.js";
import { scanModels } from "../utils/model-scanner.js";
import { generateLiveModels } from "../utils/live-models-generator.js";

interface Config {
  name: string;
  version: string;
  schemaVersion: number;
}

interface RouteJson {
  method: string;
  path: string;
  action: string;
  canvas: {
    position: { x: number; y: number };
  };
  actionCanvas: {
    position: { x: number; y: number };
  };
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
    action: {
      source: string;
      configCode?: string; // Optional config.ts content
    };
    canvas: {
      position: { x: number; y: number };
    };
    actionCanvas: {
      position: { x: number; y: number };
    };
  }>;
  jobs?: Array<{
    id: string;
    code: string;
  }>;
  models?: Array<{
    modelName: string;
    schema: any;
  }>;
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

    // Auto-generate canvas positions if missing (aligned with backend snapshot import defaults)
    const getDefaultRoutePosition = (
      index: number
    ): { x: number; y: number } => ({ x: 100, y: 100 + index * 150 });

    const getDefaultActionPosition = (
      index: number
    ): { x: number; y: number } => ({ x: 400, y: 100 + index * 150 });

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

      // Determine canvas positions (snapshot can override, otherwise auto-generate)
      const routePosition =
        routeJson.canvas?.position || getDefaultRoutePosition(index);
      const actionPosition =
        routeJson.actionCanvas?.position || getDefaultActionPosition(index);

      routes.push({
        id: routeId,
        method: routeJson.method,
        path: routeJson.path,
        action: {
          source: actionSource,
          ...(configCode && { configCode }), // Include configCode if it exists
        },
        canvas: {
          position: routePosition,
        },
        actionCanvas: {
          position: actionPosition,
        },
      });
    });
  }

  // Scan jobs, services, assets, models
  const jobs = scanJobs(projectRoot);
  const services = scanServices(projectRoot);
  const assets = scanAssets(projectRoot);
  const models = scanModels(projectRoot);

  return {
    project: {
      name: config.name,
    },
    routes,
    jobs:
      jobs.length > 0
        ? jobs.map((j) => ({ id: j.id, code: j.code }))
        : undefined,
    models:
      models.length > 0
        ? models.map((m) => ({
            modelName: m.modelName,
            schema: m.schema,
          }))
        : undefined,
    services: services || undefined,
    assets: assets || undefined,
    createdAt: new Date().toISOString(),
  };
}

async function pushSnapshot(
  apiUrl: string,
  accessToken: string,
  snapshot: PushSnapshot
): Promise<{ serverId: string; version: number }> {
  const url = `${apiUrl}/system/snapshot/import`;

  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        snapshot,
        source: "cli",
      }),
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

  if (!apiResponse.data) {
    throw new Error("Response missing data field");
  }

  return apiResponse.data;
}

async function pushCommand() {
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

  // 3. Run validation
  console.log("🔍 Validating project...");
  const isValid = runValidate();
  if (!isValid) {
    console.error("✖ Validation failed. Fix errors before push.");
    process.exit(1);
  }

  // 4. Generate snapshot
  console.log("📦 Generating snapshot...");
  const snapshot = generatePushSnapshot(projectRoot, config);

  // 5. Push to backend
  console.log("🚀 Pushing to BE Studio...");
  try {
    const result = await pushSnapshot(auth.apiUrl, auth.accessToken, snapshot);

    console.log("✔ Snapshot pushed successfully");
    console.log(`✔ Server ID: ${result.serverId}`);
    console.log(`✔ Version: ${result.version}`);

    // 6. Save snapshot to file (after successful push)
    const snapshotPath = path.join(projectRoot, ".bestudio", "snapshot.json");
    const snapshotDir = path.dirname(snapshotPath);

    if (!fs.existsSync(snapshotDir)) {
      fs.mkdirSync(snapshotDir, { recursive: true });
    }

    // Convert PushSnapshot to file format (add version info)
    const snapshotToSave = {
      ...snapshot,
      version: result.version,
      serverId: result.serverId,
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

    // 7. Generate LiveModels if models exist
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

      const liveModelsContent = generateLiveModels(
        snapshot.models,
        result.serverId,
        baseUrl
      );

      fs.writeFileSync(liveModelsPath, liveModelsContent, "utf-8");

      const liveModelsRelativePath = path
        .relative(projectRoot, liveModelsPath)
        .replace(/\\/g, "/");
      console.log(`✔ LiveModels generated: ${liveModelsRelativePath}`);
    }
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
  .action(pushCommand);
