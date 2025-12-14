import { Command } from "commander";
import fs from "fs";
import path from "path";

interface Config {
  name: string;
  version: string;
  schemaVersion: number;
}

interface RouteJson {
  method: string;
  path: string;
  action: string;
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

function scanRoutes(projectRoot: string): StudioSnapshot["routes"] {
  const routesDir = path.join(projectRoot, "routes");
  const routes: StudioSnapshot["routes"] = [];

  if (!fs.existsSync(routesDir)) {
    return routes;
  }

  const routeDirs = fs.readdirSync(routesDir, { withFileTypes: true })
    .filter(dirent => dirent.isDirectory())
    .map(dirent => dirent.name);

  for (const routeDir of routeDirs) {
    const routeJsonPath = path.join(routesDir, routeDir, "route.json");
    const routeJson = readRouteJson(routeJsonPath);

    if (!routeJson || !routeJson.method || !routeJson.path || !routeJson.action) {
      continue;
    }

    // Resolve action path relative to route.json location
    const actionFullPath = path.resolve(path.dirname(routeJsonPath), routeJson.action);
    const actionRelativePath = getRelativePath(actionFullPath, projectRoot);

    // Generate route ID
    const routeId = `${routeJson.method}:${routeJson.path}`;

    routes.push({
      id: routeId,
      method: routeJson.method,
      path: routeJson.path,
      action: {
        file: actionRelativePath,
        export: "default",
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

  return {
    version: "1.0",
    project: {
      name: config.name,
    },
    routes,
  };
}

function writeSnapshot(snapshot: StudioSnapshot, outputPath: string): void {
  const outputDir = path.dirname(outputPath);

  // Create .bestudio directory if it doesn't exist
  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
  }

  fs.writeFileSync(
    outputPath,
    JSON.stringify(snapshot, null, 2),
    "utf-8"
  );
}

function runSnapshot(options: { out?: string }) {
  const projectRoot = process.cwd();
  const outputPath = options.out
    ? path.resolve(projectRoot, options.out)
    : path.join(projectRoot, ".bestudio", "snapshot.json");

  console.log("📦 Generating snapshot...");

  const snapshot = generateSnapshot(projectRoot);

  writeSnapshot(snapshot, outputPath);

  const relativeOutputPath = path.relative(projectRoot, outputPath).replace(/\\/g, "/");

  console.log(`✔ Routes scanned: ${snapshot.routes.length}`);
  console.log(`✔ Snapshot written: ${relativeOutputPath}`);
}

export const snapshotCommand = new Command("snapshot")
  .option("--out <file>", "output file path")
  .description("Generate BE Studio project snapshot")
  .action(runSnapshot);

