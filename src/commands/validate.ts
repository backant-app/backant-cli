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

    // Canvas is optional - will be auto-generated in snapshot if missing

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

function validateConfigFile(
  actionPath: string,
  routeJsonPath: string
): boolean {
  // config.ts should be in the same directory as the action file
  const actionDir = path.dirname(
    path.resolve(path.dirname(routeJsonPath), actionPath)
  );
  const configPath = path.join(actionDir, "config.ts");

  // Config is optional - no error if missing
  if (!fs.existsSync(configPath)) {
    return true;
  }

  const content = fs.readFileSync(configPath, "utf-8");

  // 1. Check for export const pattern
  const exportConstRegex = /export\s+const\s+\w+\s*=/;
  if (!exportConstRegex.test(content)) {
    addError(
      configPath,
      "config.ts must use 'export const' format (e.g., export const total_chars = { value: 3500, options: {...} })"
    );
    return false;
  }

  // 2. Check for { value, options } pattern (more flexible regex)
  // Look for object with both value and options properties
  const hasValueAndOptions =
    /value\s*[:=]/.test(content) && /options\s*[:=]/.test(content);
  if (!hasValueAndOptions) {
    addError(
      configPath,
      "config fields must have { value, options } structure"
    );
    return false;
  }

  // 3. Check for options.type
  const typePattern = /options\s*:\s*\{[^}]*type\s*:/;
  if (!typePattern.test(content)) {
    addError(configPath, "config fields must have options.type");
    return false;
  }

  // 4. Check for options.label
  const labelPattern = /options\s*:\s*\{[^}]*label\s*:/;
  if (!labelPattern.test(content)) {
    addError(configPath, "config fields must have options.label");
    return false;
  }

  // 5. Check for valid type values
  const validTypes = ["number", "string", "boolean", "select"];
  const typeMatches = content.matchAll(/type\s*:\s*["']([^"']+)["']/g);
  for (const match of typeMatches) {
    const typeValue = match[1];
    if (!validTypes.includes(typeValue)) {
      addError(
        configPath,
        `options.type must be one of: ${validTypes.join(
          ", "
        )}. Found: "${typeValue}"`
      );
      return false;
    }
  }

  // 6. Check for value type consistency (basic check)
  // If type is "number", value should be a number
  // If type is "string", value should be a string
  // If type is "boolean", value should be a boolean
  // If type is "select", value should be in choices array
  const configFields = content.matchAll(
    /export\s+const\s+(\w+)\s*=\s*\{[^}]*value\s*:\s*([^,}]+)[^}]*options\s*:\s*\{[^}]*type\s*:\s*["']([^"']+)["']/gs
  );
  for (const match of configFields) {
    const fieldName = match[1];
    const valueStr = match[2].trim();
    const typeValue = match[3];

    // Basic type checking
    if (typeValue === "number") {
      const numValue = parseFloat(valueStr);
      if (isNaN(numValue)) {
        addError(
          configPath,
          `Field "${fieldName}": value must be a number when options.type is "number"`
        );
        return false;
      }
    } else if (typeValue === "string") {
      if (!valueStr.startsWith('"') && !valueStr.startsWith("'")) {
        addError(
          configPath,
          `Field "${fieldName}": value must be a string when options.type is "string"`
        );
        return false;
      }
    } else if (typeValue === "boolean") {
      if (valueStr !== "true" && valueStr !== "false") {
        addError(
          configPath,
          `Field "${fieldName}": value must be true or false when options.type is "boolean"`
        );
        return false;
      }
    }
    // select type validation is more complex (needs choices array), skip for now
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

// Known rule types (for warning purposes, not strict validation)
// Backend may support additional rule types - unknown types will generate warning but not error
const KNOWN_RULE_TYPES = [
  "required",
  "minLength",
  "maxLength",
  "pattern",
  "enum",
  "min",
  "max",
  "minDate",
  "maxDate",
  "minItems",
  "maxItems",
  "custom",
];

// Recursive field validation helper
function validateFieldRecursive(
  field: any,
  fieldPath: string,
  modelName: string,
  depth: number = 0
): boolean {
  const MAX_DEPTH = 10;
  if (depth > MAX_DEPTH) {
    addError(fieldPath, `Field nesting depth exceeds maximum (${MAX_DEPTH})`);
    return false;
  }

  let isValid = true;

  // Validate field.name
  if (!field.name || typeof field.name !== "string") {
    addError(fieldPath, "field.name is required and must be a string");
    isValid = false;
  }

  // Validate field.type
  const validFieldTypes = [
    "string",
    "number",
    "boolean",
    "date",
    "object",
    "array",
    "objectId",
  ];
  if (!field.type || !validFieldTypes.includes(field.type)) {
    addError(
      fieldPath,
      `field.type is required and must be one of: ${validFieldTypes.join(", ")}`
    );
    isValid = false;
  }

  // Validate rules (required, but can be empty array)
  if (!field.hasOwnProperty("rules")) {
    addError(fieldPath, `field.rules is required (can be empty array [])`);
    isValid = false;
  } else if (!Array.isArray(field.rules)) {
    addError(fieldPath, "field.rules must be an array");
    isValid = false;
  } else {
    // Validate each rule
    for (let j = 0; j < field.rules.length; j++) {
      const rule = field.rules[j];
      const rulePath = `${fieldPath}.rules[${j}]`;

      // rule.type is REQUIRED
      if (!rule.type || typeof rule.type !== "string") {
        addError(rulePath, "rule.type is required and must be a string");
        isValid = false;
        continue;
      }

      // Warn if unknown rule type (but don't fail - backend may support more)
      if (!KNOWN_RULE_TYPES.includes(rule.type)) {
        addWarning(
          rulePath,
          `Unknown rule type "${rule.type}" (backend may support it, but it's not in known types)`
        );
      }

      // errorMessage, errorCode, errorStatus are OPTIONAL (backend has defaults)
      if (
        rule.errorMessage !== undefined &&
        typeof rule.errorMessage !== "string"
      ) {
        addError(rulePath, "rule.errorMessage must be a string if provided");
        isValid = false;
      }

      if (rule.errorCode !== undefined && typeof rule.errorCode !== "string") {
        addError(rulePath, "rule.errorCode must be a string if provided");
        isValid = false;
      }

      if (
        rule.errorStatus !== undefined &&
        typeof rule.errorStatus !== "number"
      ) {
        addError(rulePath, "rule.errorStatus must be a number if provided");
        isValid = false;
      }

      // Validate rule.value based on rule type (if present)
      if (rule.value !== undefined) {
        if (
          [
            "minLength",
            "maxLength",
            "min",
            "max",
            "minItems",
            "maxItems",
          ].includes(rule.type) &&
          typeof rule.value !== "number"
        ) {
          addError(
            rulePath,
            `rule.value must be a number for rule type '${rule.type}'`
          );
          isValid = false;
        }

        if (
          rule.type === "enum" &&
          (!Array.isArray(rule.value) || rule.value.length === 0)
        ) {
          addError(
            rulePath,
            "rule.value must be a non-empty array for rule type 'enum'"
          );
          isValid = false;
        }

        if (rule.type === "pattern" && typeof rule.value !== "string") {
          addError(
            rulePath,
            "rule.value must be a string (regex pattern) for rule type 'pattern'"
          );
          isValid = false;
        }
      }
    }
  }

  // Validate default value (type checking - flexible for dates)
  if (field.default !== undefined) {
    const fieldType = field.type;
    if (fieldType === "string" && typeof field.default !== "string") {
      addError(
        fieldPath,
        "field.default must be a string when field.type is 'string'"
      );
      isValid = false;
    } else if (fieldType === "number" && typeof field.default !== "number") {
      addError(
        fieldPath,
        "field.default must be a number when field.type is 'number'"
      );
      isValid = false;
    } else if (fieldType === "boolean" && typeof field.default !== "boolean") {
      addError(
        fieldPath,
        "field.default must be a boolean when field.type is 'boolean'"
      );
      isValid = false;
    } else if (fieldType === "date") {
      // Date defaults: string (ISO), Date object, or number (timestamp) - all valid
      if (
        typeof field.default !== "string" &&
        typeof field.default !== "number" &&
        !(field.default instanceof Date)
      ) {
        addError(
          fieldPath,
          "field.default for date type must be a string (ISO date), number (timestamp), or Date object"
        );
        isValid = false;
      }
    } else if (fieldType === "array" && !Array.isArray(field.default)) {
      addError(
        fieldPath,
        "field.default must be an array when field.type is 'array'"
      );
      isValid = false;
    } else if (fieldType === "object" && typeof field.default !== "object") {
      addError(
        fieldPath,
        "field.default must be an object when field.type is 'object'"
      );
      isValid = false;
    } else if (fieldType === "objectId" && typeof field.default !== "string") {
      addError(
        fieldPath,
        "field.default must be a string (ObjectId) when field.type is 'objectId'"
      );
      isValid = false;
    }
  }

  // Validate transformations (optional)
  if (field.transformations !== undefined) {
    if (!Array.isArray(field.transformations)) {
      addError(fieldPath, "field.transformations must be an array if provided");
      isValid = false;
    } else {
      for (let k = 0; k < field.transformations.length; k++) {
        const transformation = field.transformations[k];
        const transPath = `${fieldPath}.transformations[${k}]`;

        if (typeof transformation === "string") {
          // Legacy format: string (e.g., "trim")
          if (!["trim", "lowercase", "uppercase"].includes(transformation)) {
            addError(
              transPath,
              `transformation must be one of: trim, lowercase, uppercase`
            );
            isValid = false;
          }
        } else if (
          typeof transformation === "object" &&
          transformation !== null
        ) {
          // Canonical format: object with type and apply
          if (
            !["trim", "lowercase", "uppercase"].includes(transformation.type)
          ) {
            addError(
              transPath,
              `transformation.type must be one of: trim, lowercase, uppercase`
            );
            isValid = false;
          }
          if (
            transformation.apply !== "beforeValidation" &&
            transformation.apply !== "afterValidation"
          ) {
            addError(
              transPath,
              `transformation.apply must be either "beforeValidation" or "afterValidation"`
            );
            isValid = false;
          }
        } else {
          addError(
            transPath,
            "transformation must be a string or object with type and apply"
          );
          isValid = false;
        }
      }
    }
  }

  // Validate appliesTo (optional)
  if (field.appliesTo !== undefined) {
    if (field.appliesTo !== "all" && field.appliesTo !== "new") {
      addError(
        fieldPath,
        "field.appliesTo must be either 'all' or 'new' if provided"
      );
      isValid = false;
    }
  }

  // Validate uniqueConstraint (optional)
  if (field.uniqueConstraint !== undefined) {
    if (
      typeof field.uniqueConstraint !== "object" ||
      field.uniqueConstraint === null
    ) {
      addError(
        fieldPath,
        "field.uniqueConstraint must be an object if provided"
      );
      isValid = false;
    } else {
      if (
        !field.uniqueConstraint.fields ||
        !Array.isArray(field.uniqueConstraint.fields)
      ) {
        addError(
          fieldPath,
          "field.uniqueConstraint.fields is required and must be an array"
        );
        isValid = false;
      } else if (field.uniqueConstraint.fields.length === 0) {
        addError(
          fieldPath,
          "field.uniqueConstraint.fields must contain at least one field name"
        );
        isValid = false;
      }

      if (
        field.uniqueConstraint.scopeFields !== undefined &&
        !Array.isArray(field.uniqueConstraint.scopeFields)
      ) {
        addError(
          fieldPath,
          "field.uniqueConstraint.scopeFields must be an array if provided"
        );
        isValid = false;
      }
    }
  }

  // Validate ref (optional, for objectId)
  if (field.ref !== undefined) {
    if (typeof field.ref !== "string") {
      addError(fieldPath, "field.ref must be a string if provided");
      isValid = false;
    }
  }

  // Recursive validation for nested structures
  if (field.type === "array" && field.items) {
    const itemsPath = `${fieldPath}.items`;
    if (!validateFieldRecursive(field.items, itemsPath, modelName, depth + 1)) {
      isValid = false;
    }
  }

  if (field.type === "object" && field.schema) {
    if (!Array.isArray(field.schema)) {
      addError(
        fieldPath,
        "field.schema must be an array when field.type is 'object'"
      );
      isValid = false;
    } else {
      for (let k = 0; k < field.schema.length; k++) {
        const nestedField = field.schema[k];
        const nestedPath = `${fieldPath}.schema[${k}]`;
        if (
          !validateFieldRecursive(nestedField, nestedPath, modelName, depth + 1)
        ) {
          isValid = false;
        }
      }
    }
  }

  return isValid;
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

  // Validate modelName format (must start with uppercase letter, alphanumeric only)
  const modelNameTrimmed = schema.modelName.trim();
  if (!/^[A-Z][a-zA-Z0-9]*$/.test(modelNameTrimmed)) {
    addError(
      `models/${modelName}/model.json`,
      "modelName must start with uppercase letter and contain only alphanumeric characters"
    );
    return false;
  }

  // Validate that directory name (lowercase) matches modelName (lowercase)
  if (modelName.toLowerCase() !== schema.modelName.toLowerCase()) {
    addError(
      `models/${modelName}/model.json`,
      `modelName mismatch: directory name "${modelName}" (lowercase) must match schema.modelName "${schema.modelName}" (lowercase)`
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

  // Validate each field (using recursive helper)
  let isValid = true;
  for (let i = 0; i < schema.fields.length; i++) {
    const field = schema.fields[i];
    const fieldPath = `models/${modelName}/model.json (field[${i}] "${
      field.name || "?"
    }")`;
    if (!validateFieldRecursive(field, fieldPath, modelName, 0)) {
      isValid = false;
    }
  }

  if (!isValid) {
    return false;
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

      if (index.fields.length === 0) {
        addError(
          indexPath,
          "index.fields must contain at least one field name"
        );
        return false;
      }

      if (index.unique !== undefined && typeof index.unique !== "boolean") {
        addError(indexPath, "index.unique must be a boolean if provided");
        return false;
      }

      if (index.name !== undefined && typeof index.name !== "string") {
        addError(indexPath, "index.name must be a string if provided");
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

    for (let i = 0; i < schema.uniqueConstraints.length; i++) {
      const constraint = schema.uniqueConstraints[i];
      const constraintPath = `models/${modelName}/model.json (uniqueConstraints[${i}])`;

      if (!constraint.fields || !Array.isArray(constraint.fields)) {
        addError(
          constraintPath,
          "uniqueConstraint.fields is required and must be an array"
        );
        return false;
      }

      if (constraint.fields.length === 0) {
        addError(
          constraintPath,
          "uniqueConstraint.fields must contain at least one field name"
        );
        return false;
      }

      if (
        constraint.scopeFields !== undefined &&
        !Array.isArray(constraint.scopeFields)
      ) {
        addError(
          constraintPath,
          "uniqueConstraint.scopeFields must be an array if provided"
        );
        return false;
      }

      if (
        constraint.message !== undefined &&
        typeof constraint.message !== "string"
      ) {
        addError(
          constraintPath,
          "uniqueConstraint.message must be a string if provided"
        );
        return false;
      }

      if (
        constraint.code !== undefined &&
        typeof constraint.code !== "string"
      ) {
        addError(
          constraintPath,
          "uniqueConstraint.code must be a string if provided"
        );
        return false;
      }

      if (
        constraint.status !== undefined &&
        (typeof constraint.status !== "number" ||
          constraint.status < 100 ||
          constraint.status > 599)
      ) {
        addError(
          constraintPath,
          "uniqueConstraint.status must be a valid HTTP status code (100-599) if provided"
        );
        return false;
      }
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

  // Validate hooks (optional, but if present must be object)
  if (schema.hooks !== undefined) {
    if (typeof schema.hooks !== "object" || schema.hooks === null) {
      addError(
        `models/${modelName}/model.json`,
        "hooks must be an object if provided"
      );
      return false;
    }

    if (
      schema.hooks.beforeCreate !== undefined &&
      typeof schema.hooks.beforeCreate !== "string"
    ) {
      addError(
        `models/${modelName}/model.json`,
        "hooks.beforeCreate must be a string (action ID) if provided"
      );
      return false;
    }

    if (
      schema.hooks.beforeUpdate !== undefined &&
      typeof schema.hooks.beforeUpdate !== "string"
    ) {
      addError(
        `models/${modelName}/model.json`,
        "hooks.beforeUpdate must be a string (action ID) if provided"
      );
      return false;
    }

    if (
      schema.hooks.beforeDelete !== undefined &&
      typeof schema.hooks.beforeDelete !== "string"
    ) {
      addError(
        `models/${modelName}/model.json`,
        "hooks.beforeDelete must be a string (action ID) if provided"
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

    if (
      schema.metadata.description !== undefined &&
      typeof schema.metadata.description !== "string"
    ) {
      addError(
        `models/${modelName}/model.json`,
        "metadata.description must be a string if provided"
      );
      return false;
    }

    if (
      schema.metadata.icon !== undefined &&
      typeof schema.metadata.icon !== "string"
    ) {
      addError(
        `models/${modelName}/model.json`,
        "metadata.icon must be a string if provided"
      );
      return false;
    }

    if (
      schema.metadata.color !== undefined &&
      typeof schema.metadata.color !== "string"
    ) {
      addError(
        `models/${modelName}/model.json`,
        "metadata.color must be a string if provided"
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

    if (
      schema.canvas.collapsed !== undefined &&
      typeof schema.canvas.collapsed !== "boolean"
    ) {
      addError(
        `models/${modelName}/model.json`,
        "canvas.collapsed must be a boolean if provided"
      );
      return false;
    }

    if (
      schema.canvas.width !== undefined &&
      typeof schema.canvas.width !== "number"
    ) {
      addError(
        `models/${modelName}/model.json`,
        "canvas.width must be a number if provided"
      );
      return false;
    }

    if (
      schema.canvas.height !== undefined &&
      typeof schema.canvas.height !== "number"
    ) {
      addError(
        `models/${modelName}/model.json`,
        "canvas.height must be a number if provided"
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

function validateRoutes(projectRoot: string, config: Config): void {
  const routesDir = path.join(projectRoot, "routes");

  if (!fs.existsSync(routesDir)) {
    return;
  }

  const routeJsonPaths = collectRouteJsonFiles(routesDir);

  for (const routeJsonPath of routeJsonPaths) {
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

      // Validate config.ts if it exists (optional, but must be valid if present)
      validateConfigFile(actionRelativePath, routeJsonPath);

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
