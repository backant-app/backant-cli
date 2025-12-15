import { Command } from "commander";
import fs from "fs";
import path from "path";
import { execSync } from "child_process";

interface Config {
  name: string;
  version: string;
  schemaVersion: number;
  services?: {
    tts?: { enabled: boolean };
    [key: string]: any;
  };
  assets?: {
    enabled: boolean;
  };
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

interface ValidationError {
  path: string;
  message: string;
}

const errors: ValidationError[] = [];
const stats = {
  routes: 0,
  actions: 0,
  jobs: 0,
};

function addError(filePath: string, message: string) {
  errors.push({ path: filePath, message });
}

function validateConfig(configPath: string): Config | null {
  if (!fs.existsSync(configPath)) {
    addError("bestudio.config.json", "config file not found");
    return null;
  }

  try {
    const content = fs.readFileSync(configPath, "utf-8");
    const config = JSON.parse(content) as Config;

    if (!config.name || !config.version || !config.schemaVersion) {
      addError("bestudio.config.json", "missing required fields: name, version, or schemaVersion");
      return null;
    }

    return config;
  } catch (error: any) {
    addError("bestudio.config.json", `JSON parse error: ${error.message}`);
    return null;
  }
}

function validateRouteJson(routeJsonPath: string): RouteJson | null {
  if (!fs.existsSync(routeJsonPath)) {
    addError(routeJsonPath, "route.json file not found");
    return null;
  }

  try {
    const content = fs.readFileSync(routeJsonPath, "utf-8");
    const routeJson = JSON.parse(content) as RouteJson;

    const validMethods = ["GET", "POST", "PUT", "DELETE", "PATCH"];
    if (!routeJson.method || !validMethods.includes(routeJson.method)) {
      addError(routeJsonPath, `invalid method: ${routeJson.method}. Must be one of: ${validMethods.join(", ")}`);
      return null;
    }

    if (!routeJson.path || typeof routeJson.path !== "string" || !routeJson.path.startsWith("/")) {
      addError(routeJsonPath, `invalid path: ${routeJson.path}. Must be a string starting with "/"`);
      return null;
    }

    if (!routeJson.action || typeof routeJson.action !== "string") {
      addError(routeJsonPath, `invalid action: ${routeJson.action}. Must be a string path`);
      return null;
    }

    // Validate canvas (required)
    if (!routeJson.canvas || !routeJson.canvas.position) {
      addError(routeJsonPath, `missing canvas.position. Canvas position is required`);
      return null;
    }

    if (
      typeof routeJson.canvas.position.x !== "number" ||
      typeof routeJson.canvas.position.y !== "number"
    ) {
      addError(routeJsonPath, `invalid canvas.position. x and y must be numbers`);
      return null;
    }

    // Validate actionCanvas (required)
    if (!routeJson.actionCanvas || !routeJson.actionCanvas.position) {
      addError(routeJsonPath, `missing actionCanvas.position. Action canvas position is required`);
      return null;
    }

    if (
      typeof routeJson.actionCanvas.position.x !== "number" ||
      typeof routeJson.actionCanvas.position.y !== "number"
    ) {
      addError(routeJsonPath, `invalid actionCanvas.position. x and y must be numbers`);
      return null;
    }

    return routeJson;
  } catch (error: any) {
    addError(routeJsonPath, `JSON parse error: ${error.message}`);
    return null;
  }
}

function validateActionFile(actionPath: string, routeJsonPath: string): boolean {
  const fullPath = path.resolve(path.dirname(routeJsonPath), actionPath);

  if (!fs.existsSync(fullPath)) {
    addError(actionPath, "action file not found");
    return false;
  }

  if (!fullPath.endsWith(".ts")) {
    addError(actionPath, "action file must have .ts extension");
    return false;
  }

  const content = fs.readFileSync(fullPath, "utf-8");

  // Check for default export
  const defaultExportRegex = /export\s+default\s+(async\s+)?function/;
  if (!defaultExportRegex.test(content)) {
    addError(actionPath, "action file must have default export: export default async function (...) {}");
    return false;
  }

  // Reject named exports
  const namedExportRegex = /export\s+(const|let|var|function|async\s+function)\s+\w+\s*=/;
  if (namedExportRegex.test(content) && !defaultExportRegex.test(content)) {
    addError(actionPath, "action file must use default export, not named export");
    return false;
  }

  // Check for inline function syntax (basic check)
  if (content.includes("export default (") || content.includes("export default async (")) {
    addError(actionPath, "inline function not allowed. Use: export default async function (...) {}");
    return false;
  }

  return true;
}

function validateTypeScript(projectRoot: string): void {
  try {
    // Try tsc --noEmit for syntax checking
    execSync("tsc --noEmit", {
      cwd: projectRoot,
      stdio: "pipe",
      encoding: "utf-8",
    });
  } catch (error: any) {
    const errorMessage = error.message?.toString() || "";
    if (errorMessage.includes("command not found") || errorMessage.includes("ENOENT")) {
      console.warn("⚠ TypeScript not available, skipping type check");
    } else {
      const errorOutput = error.stdout?.toString() || error.stderr?.toString() || error.message;
      addError("typescript", `TypeScript compilation error:\n${errorOutput}`);
    }
  }
}

function findJobReferences(actionPath: string, routeJsonPath: string): string[] {
  const fullPath = path.resolve(path.dirname(routeJsonPath), actionPath);
  if (!fs.existsSync(fullPath)) {
    return [];
  }

  const content = fs.readFileSync(fullPath, "utf-8");
  const jobRunRegex = /job\.run\(["']([^"']+)["']\)/g;
  const jobs: string[] = [];
  let match;

  while ((match = jobRunRegex.exec(content)) !== null) {
    jobs.push(match[1]);
  }

  return jobs;
}

function validateJob(jobName: string, projectRoot: string): boolean {
  const jobPath = path.join(projectRoot, "jobs", `${jobName}.job.ts`);

  if (!fs.existsSync(jobPath)) {
    addError(`jobs/${jobName}.job.ts`, "job file not found");
    return false;
  }

  const content = fs.readFileSync(jobPath, "utf-8");

  // Check for default export
  const defaultExportRegex = /export\s+default\s+(async\s+)?function/;
  if (!defaultExportRegex.test(content)) {
    addError(`jobs/${jobName}.job.ts`, "job file must have default export: export default async function (...) {}");
    return false;
  }

  return true;
}

function checkServiceUsage(actionPath: string, routeJsonPath: string, config: Config): void {
  const fullPath = path.resolve(path.dirname(routeJsonPath), actionPath);
  if (!fs.existsSync(fullPath)) {
    return;
  }

  const content = fs.readFileSync(fullPath, "utf-8");

  // Check for services.tts usage
  if (content.includes("services.tts")) {
    if (!config.services?.tts?.enabled) {
      addError(actionPath, "uses services.tts but tts service is not enabled in config");
    }
  }

  // Check for assets.create usage
  if (content.includes("assets.create")) {
    if (!config.assets?.enabled) {
      addError(actionPath, "uses assets.create but assets service is not enabled in config");
    }
  }
}

function validateRoutes(projectRoot: string, config: Config): void {
  const routesDir = path.join(projectRoot, "routes");

  if (!fs.existsSync(routesDir)) {
    return;
  }

  const routeDirs = fs.readdirSync(routesDir, { withFileTypes: true })
    .filter(dirent => dirent.isDirectory())
    .map(dirent => dirent.name);

  for (const routeDir of routeDirs) {
    const routeJsonPath = path.join(routesDir, routeDir, "route.json");
    const routeJson = validateRouteJson(routeJsonPath);

    if (!routeJson) {
      continue;
    }

    stats.routes++;

    // Validate action file (resolve relative to route.json location)
    const actionRelativePath = routeJson.action;
    const actionValid = validateActionFile(actionRelativePath, routeJsonPath);

    if (actionValid) {
      stats.actions++;

      // Check job references
      const jobRefs = findJobReferences(actionRelativePath, routeJsonPath);
      for (const jobName of jobRefs) {
        if (validateJob(jobName, projectRoot)) {
          stats.jobs++;
        }
      }

      // Check service/asset usage
      checkServiceUsage(actionRelativePath, routeJsonPath, config);
    }
  }
}

export const validateCommand = new Command("validate")
  .description("Validate BE Studio project structure")
  .action(() => {
    const projectRoot = process.cwd();
    const configPath = path.join(projectRoot, "bestudio.config.json");

    console.log("🔍 Validating BE Studio project...\n");

    // 1. Validate config
    const config = validateConfig(configPath);
    if (!config) {
      printResults();
      process.exit(1);
    }

    // 2. Validate routes and actions
    validateRoutes(projectRoot, config);

    // 3. TypeScript validation (light check - warning if tsc not available)
    validateTypeScript(projectRoot);

    // 4. Print results
    printResults();
  });

function printResults() {
  if (errors.length === 0) {
    console.log("✔ Project structure valid");
    console.log("✔ Routes validated");
    console.log("✔ Actions resolved");
    console.log("✔ Validation successful");
    process.exit(0);
  } else {
    console.log("\nValidation errors:\n");
    for (const error of errors) {
      console.log(`✖ ${error.path} → ${error.message}`);
    }
    console.log("\nValidation failed ❌");
    process.exit(1);
  }
}

