import { Command } from "commander";
import fs from "fs";
import path from "path";
import { scanJobs } from "../utils/job-scanner.js";
import { scanServices, ServicesConfig } from "../utils/services-scanner.js";
import { scanAssets, AssetsConfig } from "../utils/assets-scanner.js";
import { scanModels, ModelDefinition } from "../utils/model-scanner.js";

interface Config {
  name: string;
  version: string;
  schemaVersion: number;
}

interface RouteJson {
  method: string;
  path: string;
  action: string;
  canvas?: {
    position?: { x: number; y: number };
  };
  actionCanvas?: {
    position?: { x: number; y: number };
  };
}

interface StudioSnapshot {
  version: "1.0";
  project: {
    name: string;
  };
  routes: Array<{
    id: string;
    method: string;
    path: string;
    action: {
      file: string;
      export: "default";
    };
    canvas?: {
      position: { x: number; y: number };
    };
    actionCanvas?: {
      position: { x: number; y: number };
    };
  }>;
  jobs?: Array<{
    id: string;
    code: string;
  }>;
  services?: ServicesConfig;
  assets?: AssetsConfig;
  models?: Array<{
    modelName: string;
    schema: ModelDefinition["schema"];
  }>;
}

function loadConfig(projectRoot: string): Config | null {
  const configPath = path.join(projectRoot, "bestudio.config.json");

  if (!fs.existsSync(configPath)) {
    console.error("✖ bestudio.config.json not found");
    process.exit(1);
  }

  try {
    const content = fs.readFileSync(configPath, "utf-8");
    const config = JSON.parse(content) as Config;

    if (!config.name) {
      console.error("✖ config.name is required");
      process.exit(1);
    }

    return config;
  } catch (error: any) {
    console.error(`✖ Failed to parse bestudio.config.json: ${error.message}`);
    process.exit(1);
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

  // Generate default positions in a grid layout
  const getDefaultRoutePosition = (index: number): { x: number; y: number } => {
    return { x: 100, y: 100 + index * 150 };
  };

  const getDefaultActionPosition = (
    index: number
  ): { x: number; y: number } => {
    return { x: 400, y: 100 + index * 150 };
  };

  for (let index = 0; index < routeJsonPaths.length; index++) {
    const routeJsonPath = routeJsonPaths[index];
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
    const actionRelativePath = getRelativePath(actionFullPath, projectRoot);

    // Generate route ID
    const routeId = `${routeJson.method}:${routeJson.path}`;

    // Auto-generate canvas positions if missing
    const routePosition =
      routeJson.canvas?.position || getDefaultRoutePosition(index);
    const actionPosition =
      routeJson.actionCanvas?.position || getDefaultActionPosition(index);

    routes.push({
      id: routeId,
      method: routeJson.method,
      path: routeJson.path,
      action: {
        file: actionRelativePath,
        export: "default",
      },
      canvas: {
        position: routePosition,
      },
      actionCanvas: {
        position: actionPosition,
      },
    });
  }

  return routes;
}

function generateSnapshot(projectRoot: string): StudioSnapshot {
  const config = loadConfig(projectRoot);

  if (!config) {
    process.exit(1);
  }

  const routes = scanRoutes(projectRoot);
  const jobs = scanJobs(projectRoot);
  const services = scanServices(projectRoot);
  const assets = scanAssets(projectRoot);
  const models = scanModels(projectRoot);

  return {
    version: "1.0",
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
    models:
      models.length > 0
        ? models.map((m) => ({
            modelName: m.modelName,
            schema: m.schema,
          }))
        : undefined,
  };
}

function writeSnapshot(snapshot: StudioSnapshot, outputPath: string): void {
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

  const snapshot = generateSnapshot(projectRoot);

  writeSnapshot(snapshot, outputPath);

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
  console.log(`✔ Snapshot written: ${relativeOutputPath}`);
}

export const snapshotCommand = new Command("snapshot")
  .option("--out <file>", "output file path")
  .description("Generate BE Studio project snapshot")
  .action(runSnapshot);
