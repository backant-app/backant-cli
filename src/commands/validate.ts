import { Command } from "commander";
import fs from "fs";
import path from "path";
import { execSync } from "child_process";
import { scanJobs } from "../utils/job-scanner.js";
import { scanServices, ServicesConfig } from "../utils/services-scanner.js";
import { scanAssets, AssetsConfig } from "../utils/assets-scanner.js";
import { scanModels } from "../utils/model-scanner.js";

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
const warnings: ValidationError[] = [];
const stats = {
  routes: 0,
  actions: 0,
  jobs: 0,
  models: 0,
};

function addError(filePath: string, message: string) {
  errors.push({ path: filePath, message });
}

function addWarning(filePath: string, message: string) {
  warnings.push({ path: filePath, message });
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
      addError(
        "bestudio.config.json",
        "missing required fields: name, version, or schemaVersion"
      );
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
      addError(
        routeJsonPath,
        `invalid method: ${
          routeJson.method
        }. Must be one of: ${validMethods.join(", ")}`
      );
      return null;
    }

    if (
      !routeJson.path ||
      typeof routeJson.path !== "string" ||
      !routeJson.path.startsWith("/")
    ) {
      addError(
        routeJsonPath,
        `invalid path: ${routeJson.path}. Must be a string starting with "/"`
      );
      return null;
    }

    if (!routeJson.action || typeof routeJson.action !== "string") {
      addError(
        routeJsonPath,
        `invalid action: ${routeJson.action}. Must be a string path`
      );
      return null;
    }

    // Validate canvas (required)
    if (!routeJson.canvas || !routeJson.canvas.position) {
      addError(
        routeJsonPath,
        `missing canvas.position. Canvas position is required`
      );
      return null;
    }

    if (
      typeof routeJson.canvas.position.x !== "number" ||
      typeof routeJson.canvas.position.y !== "number"
    ) {
      addError(
        routeJsonPath,
        `invalid canvas.position. x and y must be numbers`
      );
      return null;
    }

    // Validate actionCanvas (required)
    if (!routeJson.actionCanvas || !routeJson.actionCanvas.position) {
      addError(
        routeJsonPath,
        `missing actionCanvas.position. Action canvas position is required`
      );
      return null;
    }

    if (
      typeof routeJson.actionCanvas.position.x !== "number" ||
      typeof routeJson.actionCanvas.position.y !== "number"
    ) {
      addError(
        routeJsonPath,
        `invalid actionCanvas.position. x and y must be numbers`
      );
      return null;
    }

    return routeJson;
  } catch (error: any) {
    addError(routeJsonPath, `JSON parse error: ${error.message}`);
    return null;
  }
}

function validateActionFile(
  actionPath: string,
  routeJsonPath: string
): boolean {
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
    addError(
      actionPath,
      "action file must have default export: export default async function (...) {}"
    );
    return false;
  }

  // Reject named exports
  const namedExportRegex =
    /export\s+(const|let|var|function|async\s+function)\s+\w+\s*=/;
  if (namedExportRegex.test(content) && !defaultExportRegex.test(content)) {
    addError(
      actionPath,
      "action file must use default export, not named export"
    );
    return false;
  }

  // Check for inline function syntax (basic check)
  if (
    content.includes("export default (") ||
    content.includes("export default async (")
  ) {
    addError(
      actionPath,
      "inline function not allowed. Use: export default async function (...) {}"
    );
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
    if (
      errorMessage.includes("command not found") ||
      errorMessage.includes("ENOENT")
    ) {
      console.warn("⚠ TypeScript not available, skipping type check");
    } else {
      const errorOutput =
        error.stdout?.toString() || error.stderr?.toString() || error.message;
      addError("typescript", `TypeScript compilation error:\n${errorOutput}`);
    }
  }
}

function findJobReferences(
  actionPath: string,
  routeJsonPath: string
): string[] {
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

function validateJob(jobPath: string, jobId: string): boolean {
  if (!fs.existsSync(jobPath)) {
    addError(`jobs/${jobId}/job.ts`, "job file not found");
    return false;
  }

  const content = fs.readFileSync(jobPath, "utf-8");

  // Check for default export: export default async function
  const defaultExportRegex = /export\s+default\s+async\s+function/;
  if (!defaultExportRegex.test(content)) {
    addError(
      `jobs/${jobId}/job.ts`,
      "Job must export default async function(ctx)"
    );
    return false;
  }

  // Check for parameter count: (ctx) - single parameter
  // Extract function signature
  const functionSignatureMatch = content.match(
    /export\s+default\s+async\s+function\s*\(([^)]*)\)/
  );
  if (!functionSignatureMatch) {
    addError(
      `jobs/${jobId}/job.ts`,
      "Job must export default async function(ctx)"
    );
    return false;
  }

  const params = functionSignatureMatch[1]
    .split(",")
    .map((p) => p.trim())
    .filter((p) => p);
  if (params.length !== 1) {
    addError(
      `jobs/${jobId}/job.ts`,
      "Job function must have exactly 1 parameter: (ctx). Use ctx.payload to access payload."
    );
    return false;
  }

  // Check that parameter name is 'ctx' (recommended, but not enforced - just validate single param)
  // We allow any single parameter name, but recommend 'ctx'

  // Check for forbidden keywords
  const forbiddenKeywords = ["require", "process", "fs", "global"];
  for (const keyword of forbiddenKeywords) {
    // Use word boundary regex to avoid matching in comments or strings
    const regex = new RegExp(`\\b${keyword}\\b`);
    if (regex.test(content)) {
      addError(
        `jobs/${jobId}/job.ts`,
        `Job contains forbidden keyword: ${keyword}`
      );
      return false;
    }
  }

  return true;
}

function validateJobs(projectRoot: string): void {
  const jobs = scanJobs(projectRoot);

  for (const job of jobs) {
    const jobPath = path.join(projectRoot, "jobs", job.id, "job.ts");
    if (validateJob(jobPath, job.id)) {
      stats.jobs++;
    }
  }
}

function validateServices(projectRoot: string): boolean {
  try {
    const services = scanServices(projectRoot);
    if (!services) {
      return true; // No services config is valid
    }

    const serviceNames = Object.keys(services);
    for (const serviceName of serviceNames) {
      const service = (services as any)[serviceName];
      const servicePath = `services/${serviceName}.json`;

      // Enabled check
      if (service.enabled !== true) {
        addError(servicePath, "Service must have enabled: true");
        continue;
      }

      // Providers check
      if (!service.providers || Object.keys(service.providers).length === 0) {
        addError(servicePath, "Service must have at least one provider");
        continue;
      }

      // DefaultProvider check
      if (service.defaultProvider) {
        if (!service.providers[service.defaultProvider]) {
          addError(
            servicePath,
            `defaultProvider "${service.defaultProvider}" not found in providers`
          );
        }
      }

      // ENV:XYZ format check (pattern only, don't resolve)
      const envPattern = /^ENV:[A-Z_][A-Z0-9_]*$/;

      // Check for raw secrets in config
      const checkForSecrets = (obj: any, path: string = ""): void => {
        if (typeof obj === "string") {
          // Check if it looks like a secret but not ENV: format
          const secretPatterns = [
            "apiKey",
            "secret",
            "key",
            "token",
            "password",
          ];
          if (
            secretPatterns.some((pattern) =>
              path.toLowerCase().includes(pattern)
            )
          ) {
            if (!envPattern.test(obj) && obj.length > 10) {
              addWarning(
                servicePath,
                `Potential hardcoded secret in ${path} (consider using ENV:VAR_NAME)`
              );
            }
          }
        } else if (typeof obj === "object" && obj !== null) {
          for (const key in obj) {
            checkForSecrets(obj[key], path ? `${path}.${key}` : key);
          }
        }
      };

      // Check all provider configs
      for (const providerName in service.providers) {
        const provider = service.providers[providerName];
        if (provider.configByEnv) {
          for (const env in provider.configByEnv) {
            const envConfig =
              provider.configByEnv[env as keyof typeof provider.configByEnv];
            if (envConfig) {
              checkForSecrets(envConfig, `${providerName}.configByEnv.${env}`);
            }
          }
        }
      }
    }

    return true;
  } catch (error: any) {
    // Handle duplicate service errors with proper file path
    if (error.message.includes("Duplicate service definition")) {
      const match = error.message.match(/Duplicate service definition: (\w+)/);
      if (match) {
        addError(`services/${match[1]}.json`, error.message);
      } else {
        addError("services", error.message);
      }
    } else {
      addError("services", error.message);
    }
    return false;
  }
}

function validateAssets(projectRoot: string): boolean {
  try {
    const assets = scanAssets(projectRoot);
    if (!assets) {
      return true; // No assets config is valid
    }

    // Enabled check
    if (assets.enabled !== true) {
      addError("assets/storage.json", "Assets must have enabled: true");
      return false;
    }

    // Providers check
    if (!assets.providers || Object.keys(assets.providers).length === 0) {
      addError("assets/storage.json", "Assets must have at least one provider");
      return false;
    }

    // DefaultProvider check
    if (assets.defaultProvider) {
      if (!assets.providers[assets.defaultProvider]) {
        addError(
          "assets/storage.json",
          `defaultProvider "${assets.defaultProvider}" not found in providers`
        );
        return false;
      }
    }

    // Provider type check
    for (const providerName in assets.providers) {
      const provider = assets.providers[providerName];
      if (
        !provider.type ||
        !["internal", "s3", "custom"].includes(provider.type)
      ) {
        addError(
          "assets/storage.json",
          `Provider "${providerName}" must have type: "internal" | "s3" | "custom"`
        );
        return false;
      }
    }

    return true;
  } catch (error: any) {
    addError("assets/storage.json", error.message);
    return false;
  }
}

function validateModel(
  modelPath: string,
  modelName: string,
  schema: any
): boolean {
  // Validate modelName
  if (!schema.modelName || typeof schema.modelName !== "string") {
    addError(
      `models/${modelName}/model.json`,
      "modelName is required and must be a string"
    );
    return false;
  }

  // Validate fields (required, must be array)
  if (!schema.fields || !Array.isArray(schema.fields)) {
    addError(
      `models/${modelName}/model.json`,
      "fields is required and must be an array"
    );
    return false;
  }

  // Validate at least one field
  if (schema.fields.length === 0) {
    addError(
      `models/${modelName}/model.json`,
      "fields array must contain at least one field"
    );
    return false;
  }

  // Validate each field
  const validFieldTypes = [
    "string",
    "number",
    "boolean",
    "date",
    "object",
    "array",
    "objectId",
  ];

  for (let i = 0; i < schema.fields.length; i++) {
    const field = schema.fields[i];
    const fieldPath = `models/${modelName}/model.json (field[${i}])`;

    // Field name required
    if (!field.name || typeof field.name !== "string") {
      addError(fieldPath, "field.name is required and must be a string");
      return false;
    }

    // Field type required
    if (!field.type || !validFieldTypes.includes(field.type)) {
      addError(
        fieldPath,
        `field.type is required and must be one of: ${validFieldTypes.join(
          ", "
        )}`
      );
      return false;
    }

    // Rules required (but can be empty array)
    if (!field.hasOwnProperty("rules")) {
      addError(fieldPath, `field.rules is required (can be empty array [])`);
      return false;
    }

    if (!Array.isArray(field.rules)) {
      addError(fieldPath, "field.rules must be an array");
      return false;
    }

    // Validate each rule (if not empty)
    for (let j = 0; j < field.rules.length; j++) {
      const rule = field.rules[j];
      const rulePath = `models/${modelName}/model.json (field[${i}].rules[${j}])`;

      if (!rule.type || typeof rule.type !== "string") {
        addError(rulePath, "rule.type is required and must be a string");
        return false;
      }

      if (!rule.errorMessage || typeof rule.errorMessage !== "string") {
        addError(
          rulePath,
          "rule.errorMessage is required and must be a string"
        );
        return false;
      }

      if (!rule.errorCode || typeof rule.errorCode !== "string") {
        addError(rulePath, "rule.errorCode is required and must be a string");
        return false;
      }

      if (!rule.errorStatus || typeof rule.errorStatus !== "number") {
        addError(rulePath, "rule.errorStatus is required and must be a number");
        return false;
      }
    }
  }

  // Validate indexes (optional, but if present must be array)
  if (schema.indexes !== undefined) {
    if (!Array.isArray(schema.indexes)) {
      addError(
        `models/${modelName}/model.json`,
        "indexes must be an array if provided"
      );
      return false;
    }

    for (let i = 0; i < schema.indexes.length; i++) {
      const index = schema.indexes[i];
      const indexPath = `models/${modelName}/model.json (indexes[${i}])`;

      if (!index.fields || !Array.isArray(index.fields)) {
        addError(indexPath, "index.fields is required and must be an array");
        return false;
      }

      if (index.unique !== undefined && typeof index.unique !== "boolean") {
        addError(indexPath, "index.unique must be a boolean if provided");
        return false;
      }
    }
  }

  // Validate uniqueConstraints (optional, but if present must be array)
  if (schema.uniqueConstraints !== undefined) {
    if (!Array.isArray(schema.uniqueConstraints)) {
      addError(
        `models/${modelName}/model.json`,
        "uniqueConstraints must be an array if provided"
      );
      return false;
    }
  }

  // Validate options (optional, but if present must be object)
  if (schema.options !== undefined) {
    if (typeof schema.options !== "object" || schema.options === null) {
      addError(
        `models/${modelName}/model.json`,
        "options must be an object if provided"
      );
      return false;
    }

    if (
      schema.options.timestamps !== undefined &&
      typeof schema.options.timestamps !== "boolean"
    ) {
      addError(
        `models/${modelName}/model.json`,
        "options.timestamps must be a boolean if provided"
      );
      return false;
    }

    if (
      schema.options.softDelete !== undefined &&
      typeof schema.options.softDelete !== "boolean"
    ) {
      addError(
        `models/${modelName}/model.json`,
        "options.softDelete must be a boolean if provided"
      );
      return false;
    }

    if (
      schema.options.strict !== undefined &&
      typeof schema.options.strict !== "boolean"
    ) {
      addError(
        `models/${modelName}/model.json`,
        "options.strict must be a boolean if provided"
      );
      return false;
    }
  }

  // Validate metadata (optional, but if present must be object)
  if (schema.metadata !== undefined) {
    if (typeof schema.metadata !== "object" || schema.metadata === null) {
      addError(
        `models/${modelName}/model.json`,
        "metadata must be an object if provided"
      );
      return false;
    }
  }

  // Validate canvas (optional, but if present must have position)
  if (schema.canvas !== undefined) {
    if (typeof schema.canvas !== "object" || schema.canvas === null) {
      addError(
        `models/${modelName}/model.json`,
        "canvas must be an object if provided"
      );
      return false;
    }

    if (!schema.canvas.position) {
      addError(
        `models/${modelName}/model.json`,
        "canvas.position is required if canvas is provided"
      );
      return false;
    }

    if (
      typeof schema.canvas.position.x !== "number" ||
      typeof schema.canvas.position.y !== "number"
    ) {
      addError(
        `models/${modelName}/model.json`,
        "canvas.position.x and canvas.position.y must be numbers"
      );
      return false;
    }
  }

  return true;
}

function validateModels(projectRoot: string): void {
  try {
    const models = scanModels(projectRoot);

    // Check for duplicate modelNames
    const modelNames = new Set<string>();
    for (const model of models) {
      if (modelNames.has(model.modelName)) {
        addError(
          `models/${model.modelName}/model.json`,
          `Duplicate modelName: "${model.modelName}"`
        );
        return;
      }
      modelNames.add(model.modelName);
    }

    // Validate each model
    for (const model of models) {
      const modelPath = path.join(projectRoot, model.filePath);

      if (!fs.existsSync(modelPath)) {
        addError(
          model.filePath,
          "model.json file not found (scanned but file missing)"
        );
        continue;
      }

      try {
        const content = fs.readFileSync(modelPath, "utf-8");
        const schema = JSON.parse(content);

        const isValid = validateModel(modelPath, model.modelName, schema);
        if (isValid) {
          stats.models++;
        }
      } catch (error: any) {
        if (error instanceof SyntaxError) {
          addError(model.filePath, `JSON parse error: ${error.message}`);
        } else {
          addError(model.filePath, `Failed to read file: ${error.message}`);
        }
      }
    }
  } catch (error: any) {
    addError("models", error.message);
  }
}

function checkServiceUsage(
  actionPath: string,
  routeJsonPath: string,
  config: Config
): void {
  const fullPath = path.resolve(path.dirname(routeJsonPath), actionPath);
  if (!fs.existsSync(fullPath)) {
    return;
  }

  const content = fs.readFileSync(fullPath, "utf-8");

  // Check for services.tts usage
  if (content.includes("services.tts")) {
    if (!config.services?.tts?.enabled) {
      addError(
        actionPath,
        "uses services.tts but tts service is not enabled in config"
      );
    }
  }

  // Check for assets.create usage
  if (content.includes("assets.create")) {
    if (!config.assets?.enabled) {
      addError(
        actionPath,
        "uses assets.create but assets service is not enabled in config"
      );
    }
  }
}

function validateRoutes(projectRoot: string, config: Config): void {
  const routesDir = path.join(projectRoot, "routes");

  if (!fs.existsSync(routesDir)) {
    return;
  }

  const routeDirs = fs
    .readdirSync(routesDir, { withFileTypes: true })
    .filter((dirent) => dirent.isDirectory())
    .map((dirent) => dirent.name);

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

      // Job references are now validated separately via validateJobs()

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

    // 3. Validate jobs
    validateJobs(projectRoot);

    // 4. Validate services
    validateServices(projectRoot);

    // 5. Validate assets
    validateAssets(projectRoot);

    // 6. Validate models
    validateModels(projectRoot);

    // 7. TypeScript validation (light check - warning if tsc not available)
    validateTypeScript(projectRoot);

    // 8. Print results
    printResults();
  });

function printResults() {
  // Print warnings first
  if (warnings.length > 0) {
    console.log("\nValidation warnings:\n");
    for (const warning of warnings) {
      console.log(`⚠ ${warning.path}\n  → ${warning.message}`);
    }
  }

  if (errors.length === 0) {
    console.log("\n✔ Project structure valid");
    console.log(`✔ Routes validated: ${stats.routes}`);
    console.log(`✔ Actions resolved: ${stats.actions}`);
    console.log(`✔ Jobs validated: ${stats.jobs}`);
    console.log(`✔ Models validated: ${stats.models}`);
    console.log("✔ Validation successful");
    process.exit(0);
  } else {
    console.log("\nValidation errors:\n");
    for (const error of errors) {
      console.log(`✖ ${error.path}\n  → ${error.message}`);
    }
    console.log("\nValidation failed ❌");
    process.exit(1);
  }
}
