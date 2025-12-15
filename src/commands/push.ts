import { Command } from "commander";
import fs from "fs";
import path from "path";
import os from "os";
import { execSync } from "child_process";
import { scanJobs } from "../utils/job-scanner.js";
import { scanServices, ServicesConfig } from "../utils/services-scanner.js";
import { scanAssets, AssetsConfig } from "../utils/assets-scanner.js";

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

    for (const routeDir of routeDirs) {
      const routeJsonPath = path.join(routesDir, routeDir, "route.json");
      const routeJson = readRouteJson(routeJsonPath);

      if (
        !routeJson ||
        !routeJson.method ||
        !routeJson.path ||
        !routeJson.action
      ) {
        continue;
      }

      // Read action source
      const actionSource = readActionSource(routeJson.action, routeJsonPath);
      if (!actionSource) {
        continue;
      }

      // Generate route ID from directory name
      const routeId = routeDir;

      // Validate canvas positions
      if (!routeJson.canvas || !routeJson.canvas.position) {
        console.error(`✖ ${routeJsonPath}: missing canvas.position`);
        process.exit(1);
      }

      if (!routeJson.actionCanvas || !routeJson.actionCanvas.position) {
        console.error(`✖ ${routeJsonPath}: missing actionCanvas.position`);
        process.exit(1);
      }

      routes.push({
        id: routeId,
        method: routeJson.method,
        path: routeJson.path,
        action: {
          source: actionSource,
        },
        canvas: {
          position: routeJson.canvas.position,
        },
        actionCanvas: {
          position: routeJson.actionCanvas.position,
        },
      });
    }
  }

  // Scan jobs, services, assets
  const jobs = scanJobs(projectRoot);
  const services = scanServices(projectRoot);
  const assets = scanAssets(projectRoot);

  return {
    project: {
      name: config.name,
    },
    routes,
    jobs:
      jobs.length > 0
        ? jobs.map((j) => ({ id: j.id, code: j.code }))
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
