import { Command } from "commander";
import fs from "fs";
import path from "path";
import { execSync } from "child_process";
import ts from "typescript";
import { scanJobs } from "../utils/job-scanner.js";
import { scanServices, ServicesConfig } from "../utils/services-scanner.js";
import { scanAssets, AssetsConfig } from "../utils/assets-scanner.js";
import { scanModels } from "../utils/model-scanner.js";
import {
  resolveProjectConfigPath,
} from "../utils/project-config.js";
import { scanFlowsDetailed } from "../utils/flow-scanner.js";
import { scanLibFilesMap } from "../utils/lib-scanner.js";
import { scanStudioViewsWithDiagnostics } from "../utils/view-scanner.js";
import {
  compileSandboxUnitsBatch,
  exportSandboxInspectionCache,
  hydrateSandboxInspectionCache,
  sha256Hex,
  validateSandboxUnitGraph,
  type SandboxCompileWarning,
  type SandboxUnitKind,
  type SourceInspectionResult,
} from "../__generated__/sandbox-compiler/index.js";
import { isCanonical } from "../utils/format-utils.js";
import { generateProjectTypes, runProjectTypeCheck } from "../lib/typegen.js";
import { getProjectSkillVersionInfo } from "../utils/skill-installer.js";
import {
  CONTRACT_V2_DIAGNOSTIC_UNTIL,
  CONTRACT_V2_SCHEMA_VERSION,
  inspectActionContractV2,
  inspectRawDbUsage,
} from "../utils/contract-v2.js";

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
  applicationAuth?: Record<string, any>;
}

interface RouteJson {
  method: string;
  path: string;
  action?: string;
  flow?: string;
  metadata?: Record<string, any>;
}

export interface ValidationIssue {
  path: string;
  message: string;
}

export interface ValidationStats {
  routes: number;
  actions: number;
  jobs: number;
  models: number;
  flows: number;
}

export interface ValidationResult {
  valid: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  stats: ValidationStats;
}

export interface ValidateOptions {
  skipTypeScript?: boolean;
}

interface ValidationContext {
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  stats: ValidationStats;
  projectRoot: string;
  libFiles: Record<string, string>;
}

function createValidationContext(
  projectRoot: string = "",
  libFiles: Record<string, string> = {}
): ValidationContext {
  return {
    errors: [],
    warnings: [],
    stats: {
      routes: 0,
      actions: 0,
      jobs: 0,
      models: 0,
      flows: 0,
    },
    projectRoot,
    libFiles,
  };
}

function addError(ctx: ValidationContext, filePath: string, message: string) {
  ctx.errors.push({ path: filePath, message });
}

function addWarning(
  ctx: ValidationContext,
  filePath: string,
  message: string
) {
  ctx.warnings.push({ path: filePath, message });
}

function validateConfig(
  configPath: string,
  ctx: ValidationContext
): Config | null {
  const configLabel = path.basename(configPath) || "backant.config.json";
  if (!fs.existsSync(configPath)) {
    addError(ctx, configLabel, "config file not found");
    return null;
  }

  try {
    const content = fs.readFileSync(configPath, "utf-8");
    const config = JSON.parse(content) as Config;

    if (!config.name || !config.version || !config.schemaVersion) {
      addError(
        ctx,
        configLabel,
        "missing required fields: name, version, or schemaVersion"
      );
      return null;
    }

    if (
      typeof config.schemaVersion !== "number" ||
      config.schemaVersion < CONTRACT_V2_SCHEMA_VERSION
    ) {
      addError(
        ctx,
        configLabel,
        `[MIGRATE-V2-000] Project uses legacy schemaVersion ${config.schemaVersion}. Backant Contract v2 requires schemaVersion: ${CONTRACT_V2_SCHEMA_VERSION} (diagnostic active until v${CONTRACT_V2_DIAGNOSTIC_UNTIL}). Run 'backant migrate' to upgrade automatically.`
      );
    }

    const applicationAuth = config.applicationAuth;
    if (applicationAuth !== undefined) {
      if (!applicationAuth || typeof applicationAuth !== "object" || Array.isArray(applicationAuth)) {
        addError(ctx, configLabel, "applicationAuth must be an object");
      } else {
        if (!["basic-auth", "role-based", "saas", "advanced-access-control"].includes(applicationAuth.template)) addError(ctx, configLabel, "applicationAuth.template must be basic-auth, role-based, saas, or advanced-access-control");
        if (applicationAuth.enabled !== undefined && typeof applicationAuth.enabled !== "boolean") addError(ctx, configLabel, "applicationAuth.enabled must be boolean");
        if (applicationAuth.profileFields !== undefined && (!Array.isArray(applicationAuth.profileFields) || applicationAuth.profileFields.some((field: unknown) => typeof field !== "string" || !/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(field) || /(password|secret|token|credential|hash|authorization|cookie)/i.test(field)))) addError(ctx, configLabel, "applicationAuth.profileFields contains an invalid or reserved field");
        if (applicationAuth.roles !== undefined && (!Array.isArray(applicationAuth.roles) || applicationAuth.roles.some((role: any) => !role || typeof role.name !== "string" || !Array.isArray(role.permissions) || role.permissions.some((permission: unknown) => typeof permission !== "string" || (permission !== "*" && !/^[A-Za-z0-9][A-Za-z0-9:._*-]{0,127}$/.test(permission)))))) addError(ctx, configLabel, "applicationAuth.roles must contain role names and permission arrays");
        if (applicationAuth.defaultRole !== undefined && !applicationAuth.roles?.some((role: any) => role.name === applicationAuth.defaultRole)) addError(ctx, configLabel, "applicationAuth.defaultRole must refer to a configured role");
        if (applicationAuth.passwordEnabled !== undefined && typeof applicationAuth.passwordEnabled !== "boolean") addError(ctx, configLabel, "applicationAuth.passwordEnabled must be boolean");
        if (applicationAuth.passwordMinLength !== undefined && (!Number.isInteger(applicationAuth.passwordMinLength) || applicationAuth.passwordMinLength < 8 || applicationAuth.passwordMinLength > 72)) addError(ctx, configLabel, "applicationAuth.passwordMinLength must be an integer between 8 and 72");
        if (applicationAuth.emailOtpEnabled !== undefined && typeof applicationAuth.emailOtpEnabled !== "boolean") addError(ctx, configLabel, "applicationAuth.emailOtpEnabled must be boolean");
        if (applicationAuth.emailOtpTtlSeconds !== undefined && (!Number.isInteger(applicationAuth.emailOtpTtlSeconds) || applicationAuth.emailOtpTtlSeconds < 120 || applicationAuth.emailOtpTtlSeconds > 1800)) addError(ctx, configLabel, "applicationAuth.emailOtpTtlSeconds must be an integer between 120 and 1800");
        if (applicationAuth.email !== undefined) {
          if (!applicationAuth.email || typeof applicationAuth.email !== "object" || typeof applicationAuth.email.verificationEnabled !== "boolean" || typeof applicationAuth.email.passwordResetEnabled !== "boolean") {
            addError(ctx, configLabel, "applicationAuth.email requires verificationEnabled and passwordResetEnabled");
          } else {
            const hasBaseUrl = Boolean(
              (typeof applicationAuth.email.publicBaseUrl === "string" && applicationAuth.email.publicBaseUrl.trim()) ||
              (Array.isArray(applicationAuth.email.allowedBaseUrls) && applicationAuth.email.allowedBaseUrls.length > 0) ||
              (applicationAuth.email.publicBaseUrlByEnv && Object.values(applicationAuth.email.publicBaseUrlByEnv).some((v: any) => typeof v === "string" && v.trim())),
            );
            const needsBaseUrl =
              applicationAuth.email.verificationEnabled === true ||
              applicationAuth.email.passwordResetEnabled === true ||
              applicationAuth.magicLinkEnabled === true;
            if (needsBaseUrl && !hasBaseUrl) {
              addError(ctx, configLabel, "applicationAuth.email requires publicBaseUrl (or allowedBaseUrls / publicBaseUrlByEnv) when link-based emails are enabled");
            }
          }
        }
        if (applicationAuth.passwordEnabled === false) {
          const hasAltMethod =
            applicationAuth.magicLinkEnabled === true ||
            applicationAuth.emailOtpEnabled === true ||
            Boolean(applicationAuth.oauth?.google?.enabled !== false && applicationAuth.oauth?.google) ||
            Boolean(applicationAuth.oauth?.github?.enabled !== false && applicationAuth.oauth?.github) ||
            Boolean(applicationAuth.oauth?.apple?.enabled !== false && applicationAuth.oauth?.apple);
          if (!hasAltMethod) {
            addError(ctx, configLabel, "applicationAuth cannot disable passwords without enabling magicLink, emailOtp, or OAuth");
          }
        }
        if (applicationAuth.oauth?.apple && applicationAuth.oauth.apple.enabled !== false) {
          const apple = applicationAuth.oauth.apple;
          if (apple.mode === "custom" || (apple.mode === undefined && apple.clientId)) {
            if (!apple.clientId || !/^[A-Z0-9]{10}$/.test(String(apple.teamId || "").toUpperCase()) || !/^[A-Z0-9]{10}$/.test(String(apple.keyId || "").toUpperCase())) {
              addError(ctx, configLabel, "applicationAuth.oauth.apple custom mode requires clientId, 10-char teamId, and 10-char keyId");
            }
          }
        }
        if ((applicationAuth.template === "saas" || applicationAuth.template === "advanced-access-control") && (applicationAuth.organizationsEnabled !== true || applicationAuth.dataAccessMode !== "deny-unconfigured")) addError(ctx, configLabel, "SaaS and Advanced Access Control require organizationsEnabled and deny-unconfigured data access");
        const needsProjectEmail =
          applicationAuth.email?.verificationEnabled === true ||
          applicationAuth.email?.passwordResetEnabled === true ||
          applicationAuth.magicLinkEnabled === true ||
          applicationAuth.emailOtpEnabled === true ||
          applicationAuth.organizationsEnabled === true;
        if (needsProjectEmail) {
          const emailServicePath = path.join(path.dirname(configPath), "services", "email.json");
          if (!fs.existsSync(emailServicePath)) {
            addError(
              ctx,
              configLabel,
              "Email verification, password reset, magic link, email OTP, or organizations are enabled but services/email.json is missing. Run `backant auth email configure` (BYOP — platform SES is not used for customer projects).",
            );
          }
        }
        if (applicationAuth.customPolicies !== undefined && (!applicationAuth.customPolicies || typeof applicationAuth.customPolicies !== "object" || Array.isArray(applicationAuth.customPolicies))) addError(ctx, configLabel, "applicationAuth.customPolicies must be an object");
        if (applicationAuth.dataPolicies !== undefined && (!applicationAuth.dataPolicies || typeof applicationAuth.dataPolicies !== "object" || Array.isArray(applicationAuth.dataPolicies))) addError(ctx, configLabel, "applicationAuth.dataPolicies must be an object");
        if (applicationAuth.dataPolicies && typeof applicationAuth.dataPolicies === "object") {
          for (const [modelName, policy] of Object.entries(applicationAuth.dataPolicies as Record<string, any>)) {
            if (!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(modelName) || !policy || typeof policy !== "object") { addError(ctx, configLabel, `Invalid model access policy: ${modelName}`); continue; }
            for (const operation of ["read", "create", "update", "delete"]) {
              const rule = policy[operation];
              if (!rule || typeof rule !== "object" || !["deny", "public", "authenticated", "user", "organization"].includes(rule.scope)) addError(ctx, configLabel, `Invalid ${modelName}.${operation} data policy`);
              if (rule?.scope === "user" && typeof rule.ownerField !== "string") addError(ctx, configLabel, `${modelName}.${operation} user scope requires ownerField`);
              if (rule?.scope === "organization" && (applicationAuth.organizationsEnabled !== true || typeof rule.organizationField !== "string")) addError(ctx, configLabel, `${modelName}.${operation} organization scope requires organizationsEnabled and organizationField`);
            }
          }
        }
      }
    }

    return config;
  } catch (error: any) {
    addError(
      ctx,
      configLabel,
      `JSON parse error: ${error.message}`
    );
    return null;
  }
}

function validateRouteJson(
  routeJsonPath: string,
  ctx: ValidationContext
): RouteJson | null {
  if (!fs.existsSync(routeJsonPath)) {
    addError(ctx, routeJsonPath, "route.json file not found");
    return null;
  }

  try {
    const content = fs.readFileSync(routeJsonPath, "utf-8");
    const routeJson = JSON.parse(content) as RouteJson;

    const validMethods = ["GET", "POST", "PUT", "DELETE", "PATCH"];
    if (!routeJson.method || !validMethods.includes(routeJson.method)) {
      addError(
        ctx,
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
        ctx,
        routeJsonPath,
        `invalid path: ${routeJson.path}. Must be a string starting with "/"`
      );
      return null;
    }

    if (!routeJson.action && !routeJson.flow) {
      addError(
        ctx,
        routeJsonPath,
        `invalid route definition: must specify either "action" or "flow"`
      );
      return null;
    }

    if (routeJson.metadata !== undefined) {
      if (!routeJson.metadata || typeof routeJson.metadata !== "object" || Array.isArray(routeJson.metadata)) {
        addError(ctx, routeJsonPath, "metadata must be an object");
      } else if (routeJson.metadata.auth !== undefined) {
        const auth = routeJson.metadata.auth;
        if (!auth || typeof auth !== "object" || Array.isArray(auth)) addError(ctx, routeJsonPath, "metadata.auth must be an object");
        else {
          if (auth.required !== undefined && typeof auth.required !== "boolean") addError(ctx, routeJsonPath, "metadata.auth.required must be boolean");
          for (const key of ["roles", "permissions", "scopes", "organizationRoles", "organizationPermissions", "policies"]) if (auth[key] !== undefined && (!Array.isArray(auth[key]) || auth[key].some((value: unknown) => typeof value !== "string"))) addError(ctx, routeJsonPath, `metadata.auth.${key} must be a string array`);
          if (auth.organizationRequired !== undefined && typeof auth.organizationRequired !== "boolean") addError(ctx, routeJsonPath, "metadata.auth.organizationRequired must be boolean");
        }
      }
    }

    return routeJson;
  } catch (error: any) {
    addError(ctx, routeJsonPath, `JSON parse error: ${error.message}`);
    return null;
  }
}

function validateActionFile(
  actionPath: string,
  routeJsonPath: string,
  ctx: ValidationContext
): boolean {
  const fullPath = path.resolve(path.dirname(routeJsonPath), actionPath);

  if (!fs.existsSync(fullPath)) {
    addError(ctx, actionPath, "action file not found");
    return false;
  }

  if (!fullPath.endsWith(".ts")) {
    addError(ctx, actionPath, "action file must have .ts extension");
    return false;
  }

  const content = fs.readFileSync(fullPath, "utf-8");

  // Check for inline function syntax (basic check)
  if (
    content.includes("export default (") ||
    content.includes("export default async (") ||
    /export\s+default\s+(async\s+)?\(/.test(content)
  ) {
    addError(
      ctx,
      actionPath,
      "inline function not allowed. Use: export default async function (...) {}"
    );
    return false;
  }

  // Check for default export
  const defaultExportRegex = /export\s+default\s+(async\s+)?function/;
  if (!defaultExportRegex.test(content)) {
    addError(
      ctx,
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
      ctx,
      actionPath,
      "action file must use default export, not named export"
    );
    return false;
  }

  const relEntryPath = ctx.projectRoot
    ? path.relative(ctx.projectRoot, fullPath).replace(/\\/g, "/")
    : fullPath.replace(/\\/g, "/");
  const graphCheck = validateSandboxUnitGraph({
    entryPath: relEntryPath,
    entryCode: content,
    libFiles: ctx.libFiles,
    wrapBareExpression: true,
  });
  if (!graphCheck.ok) {
    const msg =
      graphCheck.errorCode === "EXTERNAL_IMPORT_FORBIDDEN"
        ? `action file contains forbidden sandbox pattern: import (${graphCheck.error})`
        : graphCheck.error || "action file failed sandbox dependency validation";
    addError(ctx, actionPath, msg);
    return false;
  }

  const v2Violations = inspectActionContractV2(content);
  if (v2Violations.length > 0) {
    for (const violation of v2Violations) {
      addError(ctx, actionPath, violation.message);
    }
    return false;
  }

  checkRuntimePitfalls(content, actionPath, ctx);

  return true;
}

function checkRuntimePitfalls(
  code: string,
  filePath: string,
  ctx: ValidationContext
): void {
  if (/\bctx\.assets\.getSignedUrl\s*\([^)]*\{[^}]*\bexpiresIn\s*:/.test(code)) {
    addError(
      ctx,
      filePath,
      "ctx.assets.getSignedUrl() expects `{ expiresInSeconds }`, not `expiresIn`."
    );
  }
  if (/\bctx\.assets\.getSignedUrl\b/.test(code) && /\.signedUrl\b/.test(code)) {
    addError(
      ctx,
      filePath,
      "ctx.assets.getSignedUrl() returns `{ url, expiresAt, mode } | null`, not `.signedUrl`."
    );
  }
  if (/\bctx\.models\./.test(code) && /\._id\b/.test(code)) {
    addError(
      ctx,
      filePath,
      "Backant models return `id` (string), never `_id` (e.g. use `created.data.id`)."
    );
  }
  if (
    /\bctx\.models\.\w+\.(?:find|findOne|updateOne|updateMany|deleteOne|deleteMany)\s*\(\s*\{\s*_id\s*:/.test(
      code
    )
  ) {
    addError(
      ctx,
      filePath,
      "Backant models query by `id` (or `findOneById(id)`), not MongoDB `_id`."
    );
  }
  if (/\bctx\.jobs\.run\b/.test(code) && /\b(?:job|jobResult|runResult)\.(?:id|jobRunId)\b/.test(code)) {
    addError(
      ctx,
      filePath,
      "ctx.jobs.run() returns `{ jobId, status?, result? }`, not `.id` or `.jobRunId`."
    );
  }
  if (
    /\bctx\.assets\.getSignedUrl\b/.test(code) &&
    /\bctx\.models\.\w+\.(?:create|createMany|updateOne|updateMany)\b/.test(code) &&
    /\b[a-zA-Z0-9_]*[sS]ignedUrl\b/.test(code)
  ) {
    addWarning(
      ctx,
      filePath,
      "Avoid persisting ctx.assets.getSignedUrl() URLs in database models — presigned URLs expire (default 24h, max 7d) and are env-scoped. Store only `assetId` and call ctx.assets.getSignedUrl(assetId) on read."
    );
  }
  const envMatch = code.match(/\bprocess\.env\.([A-Za-z_][A-Za-z0-9_]*)\b/);
  if (envMatch && envMatch[1] !== "NODE_ENV") {
    addWarning(
      ctx,
      filePath,
      `process.env.${envMatch[1]} is empty inside Backant's sandbox. Use ctx.secrets.get("${envMatch[1]}") (or "$secret:${envMatch[1]}" in config.ts secretBindings).`
    );
  }
  if (/https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?\b|\/envs\/dev\/assets\//.test(code)) {
    addWarning(
      ctx,
      filePath,
      "Hardcoded localhost or `/envs/dev/assets/` URL detected; this will fail in staging/prod. Use relative paths, ctx.assets.getSignedUrl(assetId), or env secrets."
    );
  }
}

/** Runtime settings `config.ts` exports as plain values instead of `{ value, options }` fields. */
const RUNTIME_SETTING_EXPORTS = new Set([
  "secrets",
  "secretBindings",
  "egress",
  "authorization",
  "timeoutMs",
]);

function unwrapExpression(node: ts.Expression | undefined): ts.Expression | undefined {
  let current = node;
  while (
    current &&
    (ts.isAsExpression(current) ||
      ts.isSatisfiesExpression(current) ||
      ts.isParenthesizedExpression(current))
  ) {
    current = current.expression;
  }
  return current;
}

function isRuntimeSetting(declaration: ts.VariableDeclaration): boolean {
  if (
    !ts.isIdentifier(declaration.name) ||
    !RUNTIME_SETTING_EXPORTS.has(declaration.name.text)
  ) {
    return false;
  }
  const value = unwrapExpression(declaration.initializer);
  if (!value || !ts.isObjectLiteralExpression(value)) return true;
  const keys = value.properties.map((p) => p.name?.getText().replace(/["']/g, ""));
  return !(keys.includes("value") && keys.includes("options"));
}

/** Drop runtime setting exports, leaving the `{ value, options }` fields to check. */
function withoutRuntimeSettings(content: string): { rest: string; removed: boolean } {
  const source = ts.createSourceFile(
    "config.ts",
    content,
    ts.ScriptTarget.ES2022,
    true
  );
  let removed = false;
  const kept = source.statements.filter((statement) => {
    const isSetting =
      ts.isVariableStatement(statement) &&
      statement.declarationList.declarations.every(isRuntimeSetting);
    removed ||= isSetting;
    return !isSetting;
  });
  return { rest: kept.map((s) => s.getText(source)).join("\n"), removed };
}

function validateConfigFile(
  actionPath: string,
  routeJsonPath: string,
  ctx: ValidationContext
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

  const { rest: content, removed: hasRuntimeSettings } = withoutRuntimeSettings(
    fs.readFileSync(configPath, "utf-8")
  );

  // 1. Check for export const pattern
  const exportConstRegex = /export\s+const\s+\w+\s*=/;
  if (hasRuntimeSettings && !/\bexport\b/.test(content)) {
    return true;
  }
  if (!exportConstRegex.test(content)) {
    addError(
      ctx,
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
      ctx,
      configPath,
      "config fields must have { value, options } structure"
    );
    return false;
  }

  // 3. Check for options.type
  const typePattern = /options\s*:\s*\{[^}]*type\s*:/;
  if (!typePattern.test(content)) {
    addError(ctx, configPath, "config fields must have options.type");
    return false;
  }

  // 4. Check for options.label
  const labelPattern = /options\s*:\s*\{[^}]*label\s*:/;
  if (!labelPattern.test(content)) {
    addError(ctx, configPath, "config fields must have options.label");
    return false;
  }

  // 5. Check for valid type values
  const validTypes = ["number", "string", "boolean", "select"];
  const typeMatches = content.matchAll(/type\s*:\s*["']([^"']+)["']/g);
  for (const match of typeMatches) {
    const typeValue = match[1];
    if (!validTypes.includes(typeValue)) {
      addError(
        ctx,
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
          ctx,
          configPath,
          `Field "${fieldName}": value must be a number when options.type is "number"`
        );
        return false;
      }
    } else if (typeValue === "string") {
      if (!valueStr.startsWith('"') && !valueStr.startsWith("'")) {
        addError(
          ctx,
          configPath,
          `Field "${fieldName}": value must be a string when options.type is "string"`
        );
        return false;
      }
    } else if (typeValue === "boolean") {
      if (valueStr !== "true" && valueStr !== "false") {
        addError(
          ctx,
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

function validateTypeScript(
  projectRoot: string,
  ctx: ValidationContext
): void {
  if (resolveProjectConfigPath(projectRoot)) {
    try {
      generateProjectTypes(projectRoot);
    } catch {
      // ignore if project config/models unreadable
    }
  }
  if (!fs.existsSync(path.join(projectRoot, "tsconfig.json"))) {
    return;
  }

  const diagnostics = runProjectTypeCheck(projectRoot);
  if (diagnostics.length > 0) {
    addError(ctx, "typescript", `TypeScript compilation error:\n${diagnostics.join("\n")}`);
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
  const jobRunRegex = /\bjobs?\.run\(["']([^"']+)["']/g;
  const jobs: string[] = [];
  let match;

  while ((match = jobRunRegex.exec(content)) !== null) {
    jobs.push(match[1]);
  }

  return jobs;
}

function validateJob(
  jobPath: string,
  jobId: string,
  ctx: ValidationContext
): boolean {
  if (!fs.existsSync(jobPath)) {
    addError(ctx, `jobs/${jobId}/job.ts`, "job file not found");
    return false;
  }

  const content = fs.readFileSync(jobPath, "utf-8");

  // Check for default export: export default async function
  const defaultExportRegex = /export\s+default\s+async\s+function/;
  if (!defaultExportRegex.test(content)) {
    addError(
      ctx,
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
      ctx,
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
      ctx,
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
        ctx,
        `jobs/${jobId}/job.ts`,
        `Job contains forbidden keyword: ${keyword}`
      );
      return false;
    }
  }

  const rawDbViolation = inspectRawDbUsage(content);
  if (rawDbViolation) {
    addError(ctx, `jobs/${jobId}/job.ts`, rawDbViolation.message);
    return false;
  }

  checkRuntimePitfalls(content, `jobs/${jobId}/job.ts`, ctx);

  return true;
}

function validateJobs(
  projectRoot: string,
  config: Config,
  servicesConfig: ServicesConfig | null,
  assetsConfig: AssetsConfig | null,
  ctx: ValidationContext
): void {
  const jobs = scanJobs(projectRoot);

  for (const job of jobs) {
    const jobPath = path.join(projectRoot, "jobs", job.id, "job.ts");
    if (validateJob(jobPath, job.id, ctx)) {
      ctx.stats.jobs++;
      checkCodeServiceUsage(
        `jobs/${job.id}/job.ts`,
        job.code,
        config,
        servicesConfig,
        assetsConfig,
        ctx
      );
    }
  }
}

function validateServices(
  projectRoot: string,
  ctx: ValidationContext
): boolean {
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
        addError(ctx, servicePath, "Service must have enabled: true");
        continue;
      }

      if (serviceName === "email") {
        if (!["resend", "smtp", "ses"].includes(service.defaultProvider)) addError(ctx, servicePath, "Email defaultProvider must be resend, smtp, or ses");
        for (const [providerName, provider] of Object.entries(service.providers || {}) as Array<[string, any]>) {
          if (!["resend", "smtp", "ses"].includes(providerName)) addError(ctx, servicePath, "Email supports only resend, smtp, and ses providers");
          for (const [envName, envConfig] of Object.entries(provider?.configByEnv || {}) as Array<[string, any]>) {
            if (!["dev", "staging", "prod"].includes(envName)) addError(ctx, servicePath, `Invalid email environment: ${envName}`);
            const allowed =
              providerName === "smtp"
                ? ["from", "host", "port", "secure"]
                : providerName === "ses"
                  ? ["from", "region", "fromName", "configurationSet"]
                  : ["from"];
            if (!envConfig || typeof envConfig !== "object" || Object.keys(envConfig).some((key) => !allowed.includes(key))) addError(ctx, servicePath, "Email provider config contains an unsupported or secret field");
            if (typeof envConfig?.from !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(envConfig.from)) addError(ctx, servicePath, "Email sender address must be valid");
            if (providerName === "smtp" && (typeof envConfig?.host !== "string" || !envConfig.host || !Number.isInteger(envConfig.port) || envConfig.port < 1 || envConfig.port > 65535 || typeof envConfig.secure !== "boolean")) addError(ctx, servicePath, "SMTP requires host, valid port, and secure boolean");
            if (providerName === "ses" && (typeof envConfig?.region !== "string" || !envConfig.region.trim() || /\s/.test(envConfig.region))) addError(ctx, servicePath, "SES requires a valid AWS region");
          }
        }
      }

      // Providers check
      if (!service.providers || Object.keys(service.providers).length === 0) {
        addError(ctx, servicePath, "Service must have at least one provider");
        continue;
      }

      // DefaultProvider check
      if (service.defaultProvider) {
        if (!service.providers[service.defaultProvider]) {
          addError(
            ctx,
            servicePath,
            `defaultProvider "${service.defaultProvider}" not found in providers`
          );
        }
      }

      // ENV:XYZ format check (pattern only, don't resolve)
      const envPattern = /^ENV:[A-Z_][A-Z0-9_]*$/;

      // Check for raw secrets in config
      const checkForSecrets = (obj: any, objPath: string = ""): void => {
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
              objPath.toLowerCase().includes(pattern)
            )
          ) {
            if (!envPattern.test(obj) && obj.length > 10) {
              addWarning(
                ctx,
                servicePath,
                `Potential hardcoded secret in ${objPath} (consider using ENV:VAR_NAME)`
              );
            }
          }
        } else if (typeof obj === "object" && obj !== null) {
          for (const key in obj) {
            checkForSecrets(obj[key], objPath ? `${objPath}.${key}` : key);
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
        addError(ctx, `services/${match[1]}.json`, error.message);
      } else {
        addError(ctx, "services", error.message);
      }
    } else {
      addError(ctx, "services", error.message);
    }
    return false;
  }
}

function validateAssets(
  projectRoot: string,
  ctx: ValidationContext
): boolean {
  try {
    const assets = scanAssets(projectRoot);
    if (!assets) {
      return true; // No assets config is valid
    }

    // Enabled check
    if (assets.enabled !== true) {
      addError(ctx, "assets/storage.json", "Assets must have enabled: true");
      return false;
    }

    // Providers check
    if (!assets.providers || Object.keys(assets.providers).length === 0) {
      addError(
        ctx,
        "assets/storage.json",
        "Assets must have at least one provider"
      );
      return false;
    }

    // DefaultProvider check
    if (assets.defaultProvider) {
      if (!assets.providers[assets.defaultProvider]) {
        addError(
          ctx,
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
        !["internal", "backant", "r2", "s3", "custom"].includes(provider.type)
      ) {
        addError(
          ctx,
          "assets/storage.json",
          `Provider "${providerName}" must have type: "internal" | "backant" | "r2" | "s3" | "custom"`
        );
        return false;
      }
    }

    return true;
  } catch (error: any) {
    addError(ctx, "assets/storage.json", error.message);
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
  depth: number,
  ctx: ValidationContext
): boolean {
  const MAX_DEPTH = 10;
  if (depth > MAX_DEPTH) {
    addError(
      ctx,
      fieldPath,
      `Field nesting depth exceeds maximum (${MAX_DEPTH})`
    );
    return false;
  }

  let isValid = true;

  // Validate field.name
  if (!field.name || typeof field.name !== "string") {
    addError(ctx, fieldPath, "field.name is required and must be a string");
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
    "asset",
  ];
  if (!field.type || !validFieldTypes.includes(field.type)) {
    addError(
      ctx,
      fieldPath,
      `field.type is required and must be one of: ${validFieldTypes.join(", ")}`
    );
    isValid = false;
  }

  // Validate rules (required, but can be empty array)
  if (!field.hasOwnProperty("rules")) {
    addError(ctx, fieldPath, `field.rules is required (can be empty array [])`);
    isValid = false;
  } else if (!Array.isArray(field.rules)) {
    addError(ctx, fieldPath, "field.rules must be an array");
    isValid = false;
  } else {
    // Validate each rule
    for (let j = 0; j < field.rules.length; j++) {
      const rule = field.rules[j];
      const rulePath = `${fieldPath}.rules[${j}]`;

      // rule.type is REQUIRED
      if (!rule.type || typeof rule.type !== "string") {
        addError(ctx, rulePath, "rule.type is required and must be a string");
        isValid = false;
        continue;
      }

      // Warn if unknown rule type (but don't fail - backend may support more)
      if (!KNOWN_RULE_TYPES.includes(rule.type)) {
        addWarning(
          ctx,
          rulePath,
          `Unknown rule type "${rule.type}" (backend may support it, but it's not in known types)`
        );
      }

      // errorMessage, errorCode, errorStatus are OPTIONAL (backend has defaults)
      if (
        rule.errorMessage !== undefined &&
        typeof rule.errorMessage !== "string"
      ) {
        addError(ctx, rulePath, "rule.errorMessage must be a string if provided");
        isValid = false;
      }

      if (rule.errorCode !== undefined && typeof rule.errorCode !== "string") {
        addError(ctx, rulePath, "rule.errorCode must be a string if provided");
        isValid = false;
      }

      if (
        rule.errorStatus !== undefined &&
        typeof rule.errorStatus !== "number"
      ) {
        addError(ctx, rulePath, "rule.errorStatus must be a number if provided");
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
            ctx,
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
            ctx,
            rulePath,
            "rule.value must be a non-empty array for rule type 'enum'"
          );
          isValid = false;
        }

        if (rule.type === "pattern" && typeof rule.value !== "string") {
          addError(
            ctx,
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
        ctx,
        fieldPath,
        "field.default must be a string when field.type is 'string'"
      );
      isValid = false;
    } else if (fieldType === "number" && typeof field.default !== "number") {
      addError(
        ctx,
        fieldPath,
        "field.default must be a number when field.type is 'number'"
      );
      isValid = false;
    } else if (fieldType === "boolean" && typeof field.default !== "boolean") {
      addError(
        ctx,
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
          ctx,
          fieldPath,
          "field.default for date type must be a string (ISO date), number (timestamp), or Date object"
        );
        isValid = false;
      }
    } else if (fieldType === "array" && !Array.isArray(field.default)) {
      addError(
        ctx,
        fieldPath,
        "field.default must be an array when field.type is 'array'"
      );
      isValid = false;
    } else if (fieldType === "object" && typeof field.default !== "object") {
      addError(
        ctx,
        fieldPath,
        "field.default must be an object when field.type is 'object'"
      );
      isValid = false;
    } else if (fieldType === "objectId" && typeof field.default !== "string") {
      addError(
        ctx,
        fieldPath,
        "field.default must be a string (ObjectId) when field.type is 'objectId'"
      );
      isValid = false;
    } else if (fieldType === "asset" && typeof field.default !== "string") {
      addError(
        ctx,
        fieldPath,
        "field.default must be a string (assetId) when field.type is 'asset'"
      );
      isValid = false;
    }
  }

  // Validate transformations (optional)
  if (field.transformations !== undefined) {
    if (!Array.isArray(field.transformations)) {
      addError(
        ctx,
        fieldPath,
        "field.transformations must be an array if provided"
      );
      isValid = false;
    } else {
      for (let k = 0; k < field.transformations.length; k++) {
        const transformation = field.transformations[k];
        const transPath = `${fieldPath}.transformations[${k}]`;

        if (typeof transformation === "string") {
          // Legacy format: string (e.g., "trim")
          if (!["trim", "lowercase", "uppercase"].includes(transformation)) {
            addError(
              ctx,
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
              ctx,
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
              ctx,
              transPath,
              `transformation.apply must be either "beforeValidation" or "afterValidation"`
            );
            isValid = false;
          }
        } else {
          addError(
            ctx,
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
        ctx,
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
        ctx,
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
          ctx,
          fieldPath,
          "field.uniqueConstraint.fields is required and must be an array"
        );
        isValid = false;
      } else if (field.uniqueConstraint.fields.length === 0) {
        addError(
          ctx,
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
          ctx,
          fieldPath,
          "field.uniqueConstraint.scopeFields must be an array if provided"
        );
        isValid = false;
      }
    }
  }

  // Validate ref and onDelete
  if (field.ref !== undefined) {
    if (typeof field.ref !== "string" || field.ref.trim().length === 0) {
      addError(ctx, fieldPath, "field.ref must be a non-empty string if provided");
      isValid = false;
    } else if (field.type !== "objectId" && field.type !== "string") {
      addError(
        ctx,
        fieldPath,
        `field.ref is only supported on 'objectId' or 'string' fields (got '${field.type}')`
      );
      isValid = false;
    }
  }

  if (field.onDelete !== undefined) {
    const validOnDelete = ["cascade", "setNull", "restrict"];
    if (!validOnDelete.includes(field.onDelete)) {
      addError(
        ctx,
        fieldPath,
        `field.onDelete must be one of: ${validOnDelete.join(", ")}`
      );
      isValid = false;
    } else if (!field.ref) {
      addError(
        ctx,
        fieldPath,
        "field.onDelete requires field.ref to be specified"
      );
      isValid = false;
    } else if (
      field.onDelete === "setNull" &&
      Array.isArray(field.rules) &&
      field.rules.some((r: any) => r?.type === "required")
    ) {
      addError(
        ctx,
        fieldPath,
        "field.onDelete='setNull' cannot be used on a required field"
      );
      isValid = false;
    }
  }

  // Reject nested array-of-arrays with ref/onDelete (ambiguous positional update)
  if (field.type === "array" && field.items?.type === "array") {
    const hasNestedRef = JSON.stringify(field.items).includes('"onDelete"');
    if (hasNestedRef) {
      addError(
        ctx,
        fieldPath,
        "onDelete inside nested array-of-arrays is not supported (ambiguous reference path)"
      );
      isValid = false;
    }
  }

  // Recursive validation for nested structures
  if (field.type === "array" && field.items) {
    const itemsPath = `${fieldPath}.items`;
    if (
      !validateFieldRecursive(
        field.items,
        itemsPath,
        modelName,
        depth + 1,
        ctx
      )
    ) {
      isValid = false;
    }
  }

  if (field.type === "object" && field.schema) {
    if (!Array.isArray(field.schema)) {
      addError(
        ctx,
        fieldPath,
        "field.schema must be an array when field.type is 'object'"
      );
      isValid = false;
    } else {
      for (let k = 0; k < field.schema.length; k++) {
        const nestedField = field.schema[k];
        const nestedPath = `${fieldPath}.schema[${k}]`;
        if (
          !validateFieldRecursive(
            nestedField,
            nestedPath,
            modelName,
            depth + 1,
            ctx
          )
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
  schema: any,
  ctx: ValidationContext
): boolean {
  // Validate modelName
  if (!schema.modelName || typeof schema.modelName !== "string") {
    addError(
      ctx,
      `models/${modelName}/model.json`,
      "modelName is required and must be a string"
    );
    return false;
  }

  // Validate modelName format (must start with uppercase letter, alphanumeric only)
  const modelNameTrimmed = schema.modelName.trim();
  if (!/^[A-Z][a-zA-Z0-9]*$/.test(modelNameTrimmed)) {
    addError(
      ctx,
      `models/${modelName}/model.json`,
      "modelName must start with uppercase letter and contain only alphanumeric characters"
    );
    return false;
  }

  // Validate that directory name (lowercase) matches modelName (lowercase)
  if (modelName.toLowerCase() !== schema.modelName.toLowerCase()) {
    addError(
      ctx,
      `models/${modelName}/model.json`,
      `modelName mismatch: directory name "${modelName}" (lowercase) must match schema.modelName "${schema.modelName}" (lowercase)`
    );
    return false;
  }

  // Validate fields (required, must be array)
  if (!schema.fields || !Array.isArray(schema.fields)) {
    addError(
      ctx,
      `models/${modelName}/model.json`,
      "fields is required and must be an array"
    );
    return false;
  }

  // Validate at least one field
  if (schema.fields.length === 0) {
    addError(
      ctx,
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
    if (!validateFieldRecursive(field, fieldPath, modelName, 0, ctx)) {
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
        ctx,
        `models/${modelName}/model.json`,
        "indexes must be an array if provided"
      );
      return false;
    }

    for (let i = 0; i < schema.indexes.length; i++) {
      const index = schema.indexes[i];
      const indexPath = `models/${modelName}/model.json (indexes[${i}])`;

      if (!index.fields || !Array.isArray(index.fields)) {
        addError(
          ctx,
          indexPath,
          "index.fields is required and must be an array"
        );
        return false;
      }

      if (index.fields.length === 0) {
        addError(
          ctx,
          indexPath,
          "index.fields must contain at least one field name"
        );
        return false;
      }

      if (index.unique !== undefined && typeof index.unique !== "boolean") {
        addError(ctx, indexPath, "index.unique must be a boolean if provided");
        return false;
      }

      if (index.name !== undefined && typeof index.name !== "string") {
        addError(ctx, indexPath, "index.name must be a string if provided");
        return false;
      }
    }
  }

  // Validate uniqueConstraints (optional, but if present must be array)
  if (schema.uniqueConstraints !== undefined) {
    if (!Array.isArray(schema.uniqueConstraints)) {
      addError(
        ctx,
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
          ctx,
          constraintPath,
          "uniqueConstraint.fields is required and must be an array"
        );
        return false;
      }

      if (constraint.fields.length === 0) {
        addError(
          ctx,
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
          ctx,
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
          ctx,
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
          ctx,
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
          ctx,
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
        ctx,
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
        ctx,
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
        ctx,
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
        ctx,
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
        ctx,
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
        ctx,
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
        ctx,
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
        ctx,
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
        ctx,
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
        ctx,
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
        ctx,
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
        ctx,
        `models/${modelName}/model.json`,
        "metadata.color must be a string if provided"
      );
      return false;
    }
  }

  return true;
}

function validateModels(projectRoot: string, ctx: ValidationContext): void {
  try {
    const models = scanModels(projectRoot);

    // Check for duplicate modelNames
    const modelNames = new Set<string>();
    for (const model of models) {
      if (modelNames.has(model.modelName)) {
        addError(
          ctx,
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
          ctx,
          model.filePath,
          "model.json file not found (scanned but file missing)"
        );
        continue;
      }

      try {
        const content = fs.readFileSync(modelPath, "utf-8");
        const schema = JSON.parse(content);

        const isValid = validateModel(modelPath, model.modelName, schema, ctx);
        if (isValid) {
          ctx.stats.models++;
        }
      } catch (error: any) {
        if (error instanceof SyntaxError) {
          addError(ctx, model.filePath, `JSON parse error: ${error.message}`);
        } else {
          addError(ctx, model.filePath, `Failed to read file: ${error.message}`);
        }
      }
    }

    // Validate cross-model ref targets and optional hooks.ts files
    for (const model of models) {
      const checkRefs = (fields: any[], prefix = "") => {
        for (const f of fields || []) {
          if (f.ref && typeof f.ref === "string" && !modelNames.has(f.ref)) {
            addError(
              ctx,
              model.filePath,
              `Field "${prefix}${f.name || "items"}" references unknown model "${f.ref}"`
            );
          }
          if (f.type === "array" && f.items) checkRefs([f.items], `${prefix}${f.name}.items.`);
          if (f.type === "object" && Array.isArray(f.schema)) checkRefs(f.schema, `${prefix}${f.name}.`);
        }
      };
      checkRefs(model.fields);

      if (model.hooksCode !== undefined && model.hooksFilePath) {
        const violations = inspectActionContractV2(model.hooksCode);
        for (const v of violations) {
          addError(ctx, model.hooksFilePath, `[${v.code}] ${v.message}`);
        }
      }
    }
  } catch (error: any) {
    addError(ctx, "models", error.message);
  }
}

function isServiceOrProviderEnabled(
  name: string,
  config: Config,
  servicesConfig: ServicesConfig | null
): boolean {
  if ((servicesConfig as any)?.[name]?.enabled === true) {
    return true;
  }
  if (config.services?.[name]?.enabled === true) {
    return true;
  }
  if (servicesConfig) {
    for (const svcKey of Object.keys(servicesConfig)) {
      const svcObj = (servicesConfig as any)[svcKey];
      if (
        svcObj?.enabled === true &&
        svcObj.providers &&
        Object.prototype.hasOwnProperty.call(svcObj.providers, name)
      ) {
        const provider = svcObj.providers[name];
        if (provider && provider.enabled !== false) {
          return true;
        }
      }
    }
  }
  return false;
}

function checkCodeServiceUsage(
  fileLabel: string,
  code: string,
  config: Config,
  servicesConfig: ServicesConfig | null,
  assetsConfig: AssetsConfig | null,
  ctx: ValidationContext
): void {
  const checkedServices = new Set<string>();
  const servicePropRegex = /\bservices\.(tts|llm|image|pdf|csv|json|video|email)\b/g;
  let match: RegExpExecArray | null;

  while ((match = servicePropRegex.exec(code)) !== null) {
    const svc = match[1];
    if (checkedServices.has(svc)) continue;
    checkedServices.add(svc);

    const isEnabled =
      (servicesConfig as any)?.[svc]?.enabled === true ||
      config.services?.[svc]?.enabled === true;
    if (!isEnabled) {
      addError(
        ctx,
        fileLabel,
        `uses services.${svc} but ${svc} service is not enabled in config`
      );
    }
  }

  const checkedDynamicServices = new Set<string>();
  const serviceGetRegex = /\bservices\.get\(\s*['"]([^'"]+)['"]\s*\)/g;
  while ((match = serviceGetRegex.exec(code)) !== null) {
    const targetName = match[1];
    if (checkedDynamicServices.has(targetName)) continue;
    checkedDynamicServices.add(targetName);

    if (!isServiceOrProviderEnabled(targetName, config, servicesConfig)) {
      addError(
        ctx,
        fileLabel,
        `uses services.get('${targetName}') but "${targetName}" service/provider is not enabled in config`
      );
    }
  }

  const assetsMatch = code.match(/\bassets\.(create|get|getBuffer|getUrl|getSignedUrl|getUploadUrl|completeUpload|getMetadata|delete|list)\b/);
  if (assetsMatch) {
    // Built-in storage is enabled by default unless explicitly disabled
    const explicitlyDisabled =
      assetsConfig?.enabled === false || config.assets?.enabled === false;
    if (explicitlyDisabled) {
      addError(
        ctx,
        fileLabel,
        `uses assets.${assetsMatch[1]} but assets service is disabled in config`
      );
    }
  }
}

function checkServiceUsage(
  actionPath: string,
  routeJsonPath: string,
  config: Config,
  servicesConfig: ServicesConfig | null,
  assetsConfig: AssetsConfig | null,
  ctx: ValidationContext
): void {
  const fullPath = path.resolve(path.dirname(routeJsonPath), actionPath);
  if (!fs.existsSync(fullPath)) {
    return;
  }

  const content = fs.readFileSync(fullPath, "utf-8");
  checkCodeServiceUsage(
    actionPath,
    content,
    config,
    servicesConfig,
    assetsConfig,
    ctx
  );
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

function validateRoutes(
  projectRoot: string,
  config: Config,
  servicesConfig: ServicesConfig | null,
  assetsConfig: AssetsConfig | null,
  ctx: ValidationContext
): void {
  const routesDir = path.join(projectRoot, "routes");

  if (!fs.existsSync(routesDir)) {
    return;
  }

  const routeJsonPaths = collectRouteJsonFiles(routesDir);

  for (const routeJsonPath of routeJsonPaths) {
    const routeJson = validateRouteJson(routeJsonPath, ctx);

    if (!routeJson) {
      continue;
    }

    ctx.stats.routes++;

    // If route points to a flow, validate flow reference
    if (routeJson.flow) {
      const flowPath = path.join(projectRoot, "flows", routeJson.flow, "flow.json");
      if (!fs.existsSync(flowPath)) {
        addError(
          ctx,
          routeJsonPath,
          `referenced flow "${routeJson.flow}" not found at flows/${routeJson.flow}/flow.json`
        );
      }
      continue;
    }

    // Validate action file (resolve relative to route.json location)
    const actionRelativePath = routeJson.action!;
    const actionValid = validateActionFile(
      actionRelativePath,
      routeJsonPath,
      ctx
    );

    if (actionValid) {
      ctx.stats.actions++;

      // Validate config.ts if it exists (optional, but must be valid if present)
      validateConfigFile(actionRelativePath, routeJsonPath, ctx);

      // Job references are now validated separately via validateJobs()

      // Check service/asset usage
      checkServiceUsage(
        actionRelativePath,
        routeJsonPath,
        config,
        servicesConfig,
        assetsConfig,
        ctx
      );
    }
  }
}

const VALID_FLOW_NODE_TYPES = new Set([
  "trigger",
  "action",
  "if",
  "switch",
  "loop",
  "parallel",
  "retry",
  "delay",
  "subflow",
  "human",
]);

const FLOW_ACTION_FORBIDDEN_PATTERNS = [
  "require(",
  "import(",
  "process.",
  "global.",
  "__dirname",
  "__filename",
  "eval(",
  "Function(",
  "child_process",
  "fs.",
];

const STATIC_RUNTIME_IMPORT_REGEX = /^\s*import\s+(?!type\b)(?:[\w*{]|["'])/m;

function findSandboxForbiddenPattern(code: string): string | null {
  for (const pattern of FLOW_ACTION_FORBIDDEN_PATTERNS) {
    if (code.includes(pattern)) {
      return pattern;
    }
  }
  if (STATIC_RUNTIME_IMPORT_REGEX.test(code)) {
    return "import (runtime module imports are not supported in sandbox)";
  }
  return null;
}

const FLOW_ACTION_HTTP_PATTERNS = [
  /\(\s*req\s*,\s*res\s*\)/,
  /\(\s*req\s*:\s*\w+\s*,\s*res\s*:\s*\w+\s*\)/,
];

const FLOW_ACTION_PURE_FUNCTION_PATTERNS = [
  /^\s*(async\s+)?\(\s*ctx\s*,\s*input\s*\)\s*=>/,
  /^\s*(async\s+)?function\s+\w*\s*\(\s*ctx\s*,\s*input\s*\)/,
  /^\s*(async\s+)?function\s+\w*\s*\(\s*ctx\s*:\s*FlowCtx\s*,\s*input\s*:\s*any\s*\)/,
  /module\.exports\s*=\s*(async\s+)?\(\s*ctx\s*,\s*input\s*\)/,
  /module\.exports\s*=\s*(async\s+)?function\s*\(\s*ctx\s*,\s*input\s*\)/,
  /export\s+default\s+(async\s+)?\(\s*ctx\s*,\s*input\s*\)/,
  /export\s+default\s+(async\s+)?function\s*\(\s*ctx\s*,\s*input\s*\)/,
];

function isPlainObject(val: unknown): val is Record<string, any> {
  return Boolean(val) && typeof val === "object" && !Array.isArray(val);
}

function validateFlowActionCode(
  code: unknown,
  nodeLabel: string,
  ctx: ValidationContext
): boolean {
  if (typeof code !== "string" || code.trim() === "") {
    addError(ctx, nodeLabel, "action node missing non-empty code");
    return false;
  }

  const trimmed = code.trim();

  const flowFileRel = nodeLabel.split(" ")[0] || "flows/flow/flow.json";
  const graphCheck = validateSandboxUnitGraph({
    entryPath: flowFileRel,
    entryCode: trimmed,
    libFiles: ctx.libFiles,
    wrapBareExpression: true,
  });
  if (!graphCheck.ok) {
    const rawErr = graphCheck.error || "action code failed sandbox dependency validation";
    const msg = rawErr.includes("contains forbidden sandbox pattern:")
      ? rawErr.replace("contains forbidden sandbox pattern:", "contains forbidden pattern:")
      : rawErr;
    addError(ctx, nodeLabel, msg);
    return false;
  }

  for (const httpPattern of FLOW_ACTION_HTTP_PATTERNS) {
    if (httpPattern.test(trimmed)) {
      addError(
        ctx,
        nodeLabel,
        "FlowAction code must use (ctx, input) signature, not (req, res)"
      );
      return false;
    }
  }

  const hasPureFunction = FLOW_ACTION_PURE_FUNCTION_PATTERNS.some((pattern) =>
    pattern.test(trimmed)
  );
  const hasCtxAndInput = trimmed.includes("ctx") && trimmed.includes("input");
  if (!hasPureFunction && !hasCtxAndInput) {
    addError(
      ctx,
      nodeLabel,
      "action code must contain a function with (ctx, input) parameters"
    );
    return false;
  }

  checkRuntimePitfalls(trimmed, nodeLabel, ctx);

  const rawDbViolation = inspectRawDbUsage(trimmed);
  if (rawDbViolation) {
    addError(ctx, nodeLabel, rawDbViolation.message);
    return false;
  }

  return true;
}

function collectFlowOutgoingNodeIds(node: Record<string, any>): string[] {
  const targets: string[] = [];
  const pushTarget = (nodeId: unknown) => {
    if (typeof nodeId === "string" && nodeId.trim() !== "") {
      targets.push(nodeId);
    }
  };

  if (node.next !== undefined) {
    if (Array.isArray(node.next)) {
      for (const ref of node.next) pushTarget(ref?.nodeId);
    } else if (isPlainObject(node.next)) {
      pushTarget(node.next.nodeId);
    }
  }

  if (node.type === "if") {
    if (isPlainObject(node.then)) pushTarget(node.then.nodeId);
    if (isPlainObject(node.else)) pushTarget(node.else.nodeId);
  } else if (node.type === "switch") {
    if (Array.isArray(node.cases)) {
      for (const c of node.cases) {
        if (isPlainObject(c?.next)) pushTarget(c.next.nodeId);
      }
    }
    if (isPlainObject(node.default)) pushTarget(node.default.nodeId);
  } else if (node.type === "human" && typeof node.onTimeout === "string") {
    pushTarget(node.onTimeout);
  }

  return targets;
}

function validateAcyclicFlowNodes(
  nodes: Record<string, any>,
  entry: string,
  contextLabel: string,
  ctx: ValidationContext
): void {
  const state = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];
  let reportedCycle = false;

  const dfs = (nodeId: string) => {
    if (reportedCycle) return;
    state.set(nodeId, 1);
    stack.push(nodeId);

    const node = nodes[nodeId];
    if (isPlainObject(node)) {
      for (const nextId of collectFlowOutgoingNodeIds(node)) {
        if (!Object.prototype.hasOwnProperty.call(nodes, nextId)) continue;
        const nextState = state.get(nextId) ?? 0;
        if (nextState === 1) {
          const cycleStart = stack.indexOf(nextId);
          const cyclePath = [...stack.slice(cycleStart), nextId].join(" -> ");
          addError(
            ctx,
            contextLabel,
            `[FLOW-DAG-001] Cycle detected in flow graph (${cyclePath}). Flows must be Directed Acyclic Graphs (DAGs) to guarantee deterministic execution and TypeScript code export; use a "loop" or "retry" node for iteration.`
          );
          reportedCycle = true;
          break;
        }
        if (nextState === 0) {
          dfs(nextId);
          if (reportedCycle) break;
        }
      }
    }

    stack.pop();
    state.set(nodeId, 2);
  };

  if (Object.prototype.hasOwnProperty.call(nodes, entry)) {
    dfs(entry);
  }
  for (const nodeId of Object.keys(nodes)) {
    if (!reportedCycle && (state.get(nodeId) ?? 0) === 0) {
      dfs(nodeId);
    }
  }
}

function validateFlowStartRules(
  flow: Record<string, any>,
  filePath: string,
  ctx: ValidationContext
): void {
  const { singleton, concurrency, queuedVersion, onUncertainAiCall, maxCostUsd } = flow;
  const isPlaceCount = (value: unknown) => Number.isInteger(value) && Number(value) >= 1;
  if (
    singleton !== undefined &&
    (typeof singleton?.key !== "string" || singleton.key.trim() === "")
  ) {
    addError(
      ctx,
      filePath,
      'singleton.key must be a non-empty expression, e.g. "trigger.orderId"'
    );
  }
  if (
    concurrency !== undefined &&
    (!isPlaceCount(concurrency?.limit) ||
      (concurrency.single !== undefined && !isPlaceCount(concurrency.single)))
  ) {
    addError(
      ctx,
      filePath,
      "concurrency.limit and concurrency.single must be whole numbers of at least 1"
    );
  }
  if (queuedVersion !== undefined && !["pinned", "latest"].includes(queuedVersion)) {
    addError(ctx, filePath, 'queuedVersion must be "pinned" or "latest"');
  }
  if (onUncertainAiCall !== undefined && !["retry", "stop"].includes(onUncertainAiCall)) {
    addError(ctx, filePath, 'onUncertainAiCall must be "retry" or "stop"');
  }
  if (maxCostUsd !== undefined && !(Number.isFinite(maxCostUsd) && maxCostUsd > 0)) {
    addError(ctx, filePath, "maxCostUsd must be a number above 0, in US dollars");
  }
}

function validateFlowGraph(
  nodes: Record<string, any>,
  contextLabel: string,
  knownFlowIds: Set<string>,
  projectRoot: string,
  config: Config,
  servicesConfig: ServicesConfig | null,
  assetsConfig: AssetsConfig | null,
  ctx: ValidationContext
): void {
  const seenNodeNames = new Set<string>();

  const validateNextRef = (
    nextRef: any,
    edgeLabel: string,
    nodeLabel: string
  ) => {
    if (
      !isPlainObject(nextRef) ||
      typeof nextRef.nodeId !== "string" ||
      nextRef.nodeId.trim() === ""
    ) {
      addError(
        ctx,
        nodeLabel,
        `${edgeLabel} must be an object with a non-empty nodeId`
      );
      return;
    }
    if (!Object.prototype.hasOwnProperty.call(nodes, nextRef.nodeId)) {
      addError(
        ctx,
        nodeLabel,
        `${edgeLabel} references missing nodeId "${nextRef.nodeId}"`
      );
    }
  };

  const validateSubgraph = (
    subgraph: unknown,
    subgraphLabel: string
  ) => {
    if (!isPlainObject(subgraph)) {
      addError(ctx, subgraphLabel, "subgraph must be an object with entry and nodes");
      return;
    }
    if (typeof subgraph.entry !== "string" || subgraph.entry.trim() === "") {
      addError(ctx, subgraphLabel, "subgraph missing non-empty entry node id");
      return;
    }
    if (!isPlainObject(subgraph.nodes)) {
      addError(ctx, subgraphLabel, "subgraph missing nodes object");
      return;
    }
    if (
      !Object.prototype.hasOwnProperty.call(subgraph.nodes, subgraph.entry)
    ) {
      addError(
        ctx,
        subgraphLabel,
        `subgraph entry node "${subgraph.entry}" not found in nodes`
      );
    }
    validateFlowGraph(
      subgraph.nodes,
      subgraphLabel,
      knownFlowIds,
      projectRoot,
      config,
      servicesConfig,
      assetsConfig,
      ctx
    );
    validateAcyclicFlowNodes(subgraph.nodes, subgraph.entry, subgraphLabel, ctx);
  };

  const validateConcurrencyAndRateLimitProps = (
    vCtx: ValidationContext,
    nodeObj: Record<string, any>,
    label: string
  ) => {
    if (nodeObj.maxConcurrency !== undefined) {
      if (
        typeof nodeObj.maxConcurrency !== "number" ||
        !Number.isInteger(nodeObj.maxConcurrency) ||
        nodeObj.maxConcurrency < 1
      ) {
        addError(
          vCtx,
          label,
          "maxConcurrency must be a positive integer (>= 1)"
        );
      }
    }
    if (nodeObj.rateLimit !== undefined) {
      if (!isPlainObject(nodeObj.rateLimit)) {
        addError(
          vCtx,
          label,
          "rateLimit must be an object with maxRequests and perMs"
        );
      } else {
        if (
          typeof nodeObj.rateLimit.maxRequests !== "number" ||
          !Number.isInteger(nodeObj.rateLimit.maxRequests) ||
          nodeObj.rateLimit.maxRequests < 1
        ) {
          addError(
            vCtx,
            label,
            "rateLimit.maxRequests must be a positive integer (>= 1)"
          );
        }
        if (
          typeof nodeObj.rateLimit.perMs !== "number" ||
          !Number.isFinite(nodeObj.rateLimit.perMs) ||
          nodeObj.rateLimit.perMs < 1
        ) {
          addError(
            vCtx,
            label,
            "rateLimit.perMs must be a positive finite number (>= 1)"
          );
        }
      }
    }
  };

  for (const [nodeId, node] of Object.entries(nodes)) {
    const nodeLabel = `${contextLabel} (node "${nodeId}")`;

    if (!isPlainObject(node)) {
      addError(ctx, nodeLabel, "node must be an object");
      continue;
    }

    if (typeof node.id !== "string" || node.id !== nodeId) {
      addError(
        ctx,
        nodeLabel,
        `node.id "${node.id}" must match node key "${nodeId}"`
      );
    }

    if (
      typeof node.type !== "string" ||
      !VALID_FLOW_NODE_TYPES.has(node.type)
    ) {
      addError(
        ctx,
        nodeLabel,
        `invalid node.type "${node.type}". Must be one of: ${Array.from(
          VALID_FLOW_NODE_TYPES
        ).join(", ")}`
      );
    }

    if (
      typeof node.nodeName !== "string" ||
      !/^[a-zA-Z][a-zA-Z0-9_]*$/.test(node.nodeName)
    ) {
      addError(
        ctx,
        nodeLabel,
        `invalid node.nodeName "${node.nodeName}". Must match /^[a-zA-Z][a-zA-Z0-9_]*$/`
      );
    } else if (seenNodeNames.has(node.nodeName)) {
      addError(
        ctx,
        nodeLabel,
        `duplicate node.nodeName "${node.nodeName}"`
      );
    } else {
      seenNodeNames.add(node.nodeName);
    }

    if (node.next !== undefined) {
      if (Array.isArray(node.next)) {
        node.next.forEach((ref: any, idx: number) => {
          validateNextRef(ref, `next[${idx}]`, nodeLabel);
        });
      } else {
        validateNextRef(node.next, "next", nodeLabel);
      }
    }

    switch (node.type) {
      case "action": {
        if (validateFlowActionCode(node.code, nodeLabel, ctx)) {
          checkCodeServiceUsage(
            nodeLabel,
            node.code,
            config,
            servicesConfig,
            assetsConfig,
            ctx
          );
        }
        break;
      }
      case "if": {
        if (
          typeof node.condition !== "string" ||
          node.condition.trim() === ""
        ) {
          addError(ctx, nodeLabel, "if node missing non-empty condition");
        }
        validateNextRef(node.then, "if.then", nodeLabel);
        if (node.else !== undefined) {
          validateNextRef(node.else, "if.else", nodeLabel);
        }
        break;
      }
      case "switch": {
        if (
          typeof node.expression !== "string" ||
          node.expression.trim() === ""
        ) {
          addError(ctx, nodeLabel, "switch node missing non-empty expression");
        }
        if (!Array.isArray(node.cases) || node.cases.length === 0) {
          addError(
            ctx,
            nodeLabel,
            "switch node must have non-empty cases array"
          );
        } else {
          node.cases.forEach((switchCase: any, idx: number) => {
            validateNextRef(
              switchCase?.next,
              `switch.cases[${idx}].next`,
              nodeLabel
            );
          });
        }
        if (node.default !== undefined) {
          validateNextRef(node.default, "switch.default", nodeLabel);
        }
        break;
      }
      case "loop": {
        if (typeof node.over !== "string" || node.over.trim() === "") {
          addError(ctx, nodeLabel, "loop node missing non-empty over");
        }
        validateConcurrencyAndRateLimitProps(ctx, node, nodeLabel);
        validateSubgraph(node.body, `${nodeLabel}.body`);
        break;
      }
      case "retry": {
        if (
          typeof node.attempts !== "number" ||
          !Number.isFinite(node.attempts) ||
          node.attempts <= 0
        ) {
          addError(
            ctx,
            nodeLabel,
            "retry node attempts must be a number greater than 0"
          );
        }
        if (
          typeof node.delayMs !== "number" ||
          !Number.isFinite(node.delayMs) ||
          node.delayMs < 0
        ) {
          addError(
            ctx,
            nodeLabel,
            "retry node delayMs must be a non-negative number"
          );
        }
        validateSubgraph(node.body, `${nodeLabel}.body`);
        break;
      }
      case "parallel": {
        if (
          !isPlainObject(node.branches) ||
          Object.keys(node.branches).length === 0
        ) {
          addError(
            ctx,
            nodeLabel,
            "parallel node must have non-empty branches object"
          );
        } else {
          validateConcurrencyAndRateLimitProps(ctx, node, nodeLabel);
          for (const [branchName, branchGraph] of Object.entries(
            node.branches
          )) {
            validateSubgraph(
              branchGraph,
              `${nodeLabel}.branches.${branchName}`
            );
          }
        }
        break;
      }
      case "delay": {
        if (
          typeof node.delayMs !== "number" ||
          !Number.isFinite(node.delayMs) ||
          node.delayMs < 0
        ) {
          addError(
            ctx,
            nodeLabel,
            "delay node delayMs must be a non-negative number"
          );
        }
        break;
      }
      case "subflow": {
        if (typeof node.flowId !== "string" || node.flowId.trim() === "") {
          addError(ctx, nodeLabel, "subflow node missing non-empty flowId");
        } else if (
          !knownFlowIds.has(node.flowId) &&
          !fs.existsSync(
            path.join(projectRoot, "flows", node.flowId, "flow.json")
          )
        ) {
          addError(
            ctx,
            nodeLabel,
            `subflow node references unknown flowId "${node.flowId}"`
          );
        }
        if (
          node.ctxPolicy !== undefined &&
          !["inherit", "clone", "subset"].includes(node.ctxPolicy)
        ) {
          addError(
            ctx,
            nodeLabel,
            `subflow node ctxPolicy "${node.ctxPolicy}" must be one of: inherit, clone, subset`
          );
        } else if (node.inputMapping !== undefined && node.ctxPolicy !== "subset") {
          addError(
            ctx,
            nodeLabel,
            'subflow node inputMapping only takes effect with ctxPolicy "subset"; add it or remove inputMapping'
          );
        }
        break;
      }
      case "human": {
        if (
          node.assignee !== undefined &&
          (typeof node.assignee !== "string" || node.assignee.trim() === "")
        ) {
          addError(
            ctx,
            nodeLabel,
            "human node assignee must be a non-empty string when specified"
          );
        }
        if (typeof node.varName !== "string" || node.varName.trim() === "") {
          addError(ctx, nodeLabel, "human node missing non-empty varName");
        }
        if (node.onTimeout !== undefined) {
          if (
            typeof node.onTimeout !== "string" ||
            !Object.prototype.hasOwnProperty.call(nodes, node.onTimeout)
          ) {
            addError(
              ctx,
              nodeLabel,
              `human.onTimeout references missing nodeId "${node.onTimeout}"`
            );
          }
        }
        break;
      }
      case "trigger":
      default:
        break;
    }
  }
}

function validateFlows(
  projectRoot: string,
  config: Config,
  servicesConfig: ServicesConfig | null,
  assetsConfig: AssetsConfig | null,
  ctx: ValidationContext
): void {
  const scanResult = scanFlowsDetailed(projectRoot);

  for (const warning of scanResult.warnings) {
    addWarning(ctx, warning.path, warning.message);
  }
  for (const error of scanResult.errors) {
    addError(ctx, error.path, error.message);
  }

  const knownFlowIds = new Set(scanResult.flows.map((f) => f.id));

  for (const flowDef of scanResult.flows) {
    const errorsBefore = ctx.errors.length;

    if (!isPlainObject(flowDef.flow)) {
      addError(ctx, flowDef.filePath, "invalid flow.json format");
      continue;
    }
    if (
      typeof flowDef.flow.entry !== "string" ||
      flowDef.flow.entry.trim() === ""
    ) {
      addError(ctx, flowDef.filePath, "flow.json missing entry node id");
      continue;
    }
    if (!isPlainObject(flowDef.flow.nodes)) {
      addError(ctx, flowDef.filePath, "flow.json missing nodes object");
      continue;
    }
    if (
      !Object.prototype.hasOwnProperty.call(
        flowDef.flow.nodes,
        flowDef.flow.entry
      )
    ) {
      addError(
        ctx,
        flowDef.filePath,
        `entry node "${flowDef.flow.entry}" not found in nodes`
      );
      continue;
    }

    validateFlowStartRules(flowDef.flow, flowDef.filePath, ctx);
    validateFlowGraph(
      flowDef.flow.nodes,
      flowDef.filePath,
      knownFlowIds,
      projectRoot,
      config,
      servicesConfig,
      assetsConfig,
      ctx
    );
    validateAcyclicFlowNodes(
      flowDef.flow.nodes,
      flowDef.flow.entry,
      flowDef.filePath,
      ctx
    );

    if (ctx.errors.length === errorsBefore) {
      ctx.stats.flows++;
    }
  }
}

const VALIDATE_CACHE_SCHEMA_VERSION = 1;
const VALIDATE_WATCH_DIRS = [
  "routes",
  "jobs",
  "models",
  "flows",
  "services",
  "assets",
  "lib",
  "views",
] as const;

interface StoredValidateCache {
  schema: number;
  contractVersion: number;
  treeHash: string;
  includesTypeScript: boolean;
  bundleParityChecked: boolean;
  result: ValidationResult;
}

function computeProjectValidationTreeHash(projectRoot: string): string {
  const entries: Array<[string, Buffer]> = [];
  const rootFiles = [
    "backant.config.json",
    "bestudio.config.json",
    "tsconfig.json",
  ];
  for (const rf of rootFiles) {
    const full = path.join(projectRoot, rf);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      entries.push([rf, fs.readFileSync(full)]);
    }
  }

  const walk = (dir: string) => {
    let dirents: fs.Dirent[];
    try {
      dirents = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    dirents.sort((a, b) => a.name.localeCompare(b.name));
    for (const d of dirents) {
      if (d.name === "node_modules" || d.name === ".git" || d.name === ".bestudio") {
        continue;
      }
      const full = path.join(dir, d.name);
      if (d.isDirectory()) {
        walk(full);
      } else if (d.isFile()) {
        const rel = path.relative(projectRoot, full).replace(/\\/g, "/");
        entries.push([rel, fs.readFileSync(full)]);
      }
    }
  };

  for (const sub of VALIDATE_WATCH_DIRS) {
    const subDir = path.join(projectRoot, sub);
    if (fs.existsSync(subDir)) {
      walk(subDir);
    }
  }

  entries.sort((a, b) => a[0].localeCompare(b[0]));
  const chunks: string[] = [
    `schema=${VALIDATE_CACHE_SCHEMA_VERSION}|v2=${CONTRACT_V2_SCHEMA_VERSION}`,
  ];
  for (const [rel, buf] of entries) {
    chunks.push(`${rel}:${sha256Hex(buf.toString("utf8"))}`);
  }
  return sha256Hex(chunks.join("\n"));
}

function readValidateCache(projectRoot: string): StoredValidateCache | null {
  const cachePath = path.join(projectRoot, ".bestudio", "validate-cache.json");
  if (!fs.existsSync(cachePath)) return null;
  try {
    const parsed = JSON.parse(
      fs.readFileSync(cachePath, "utf8")
    ) as StoredValidateCache;
    if (
      parsed?.schema === VALIDATE_CACHE_SCHEMA_VERSION &&
      parsed?.contractVersion === CONTRACT_V2_SCHEMA_VERSION &&
      parsed?.result?.valid === true
    ) {
      return parsed;
    }
  } catch {
    // ignore corrupt cache
  }
  return null;
}

function writeValidateCache(
  projectRoot: string,
  payload: StoredValidateCache
): void {
  const bestudioDir = path.join(projectRoot, ".bestudio");
  if (!fs.existsSync(bestudioDir)) return;
  try {
    const cachePath = path.join(bestudioDir, "validate-cache.json");
    fs.writeFileSync(cachePath, JSON.stringify(payload), "utf8");
  } catch {
    // best-effort cache persistence
  }
}

interface StoredAstAndBundleCache {
  schema: number;
  inspection: Record<string, SourceInspectionResult>;
  verifiedClosures: Record<string, SandboxCompileWarning[]>;
}

const AST_CACHE_SCHEMA_VERSION = 1;

function readAstAndBundleCache(projectRoot: string): StoredAstAndBundleCache | null {
  const p = path.join(projectRoot, ".bestudio", "ast-cache.json");
  if (!fs.existsSync(p)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(p, "utf8")) as StoredAstAndBundleCache;
    if (
      parsed?.schema === AST_CACHE_SCHEMA_VERSION &&
      parsed.inspection &&
      typeof parsed.inspection === "object"
    ) {
      return {
        schema: AST_CACHE_SCHEMA_VERSION,
        inspection: parsed.inspection,
        verifiedClosures:
          parsed.verifiedClosures && typeof parsed.verifiedClosures === "object"
            ? parsed.verifiedClosures
            : {},
      };
    }
  } catch {
    // ignore corrupt cache
  }
  return null;
}

function writeAstAndBundleCache(
  projectRoot: string,
  verifiedClosures: Record<string, SandboxCompileWarning[]>
): void {
  const bestudioDir = path.join(projectRoot, ".bestudio");
  if (!fs.existsSync(bestudioDir)) return;
  try {
    const p = path.join(bestudioDir, "ast-cache.json");
    const payload: StoredAstAndBundleCache = {
      schema: AST_CACHE_SCHEMA_VERSION,
      inspection: exportSandboxInspectionCache(),
      verifiedClosures,
    };
    fs.writeFileSync(p, JSON.stringify(payload), "utf8");
  } catch {
    // best-effort persistence
  }
}

export function validateProject(
  projectRoot: string = process.cwd(),
  options?: ValidateOptions
): ValidationResult {
  const wantsTypeScript = !options?.skipTypeScript;
  const existingCache = readValidateCache(projectRoot);
  let treeHash: string | null = null;

  if (existingCache && (!wantsTypeScript || existingCache.includesTypeScript)) {
    treeHash = computeProjectValidationTreeHash(projectRoot);
    if (existingCache.treeHash === treeHash) {
      return {
        valid: true,
        errors: [],
        warnings: existingCache.result.warnings.map((w) => ({ ...w })),
        stats: { ...existingCache.result.stats },
      };
    }
  }

  const storedAstCache = readAstAndBundleCache(projectRoot);
  if (storedAstCache) {
    hydrateSandboxInspectionCache(storedAstCache.inspection);
  }

  const libFiles = scanLibFilesMap(projectRoot);
  const ctx = createValidationContext(projectRoot, libFiles);
  const configPath = resolveProjectConfigPath(projectRoot);

  // 1. Validate config
  const config = validateConfig(configPath, ctx);
  if (!config) {
    return {
      valid: false,
      errors: ctx.errors,
      warnings: ctx.warnings,
      stats: ctx.stats,
    };
  }

  let servicesConfig: ServicesConfig | null = null;
  try {
    servicesConfig = scanServices(projectRoot);
  } catch {
    // Handled by validateServices
  }

  let assetsConfig: AssetsConfig | null = null;
  try {
    assetsConfig = scanAssets(projectRoot);
  } catch {
    // Handled by validateAssets
  }

  // 2. Validate routes and actions
  validateRoutes(projectRoot, config, servicesConfig, assetsConfig, ctx);

  // 3. Validate jobs
  validateJobs(projectRoot, config, servicesConfig, assetsConfig, ctx);

  // 4. Validate services
  validateServices(projectRoot, ctx);

  // 5. Validate assets
  validateAssets(projectRoot, ctx);

  // 6. Validate models
  validateModels(projectRoot, ctx);

  // 7. Validate flows
  validateFlows(projectRoot, config, servicesConfig, assetsConfig, ctx);

  // 7.5 Validate sandboxed Studio Views (`views/*.html` & `views/*.tsx`)
  const scannedViews = scanStudioViewsWithDiagnostics(projectRoot);
  for (const issue of scannedViews.issues) {
    addError(ctx, issue.path, issue.message);
  }

  // 8. TypeScript validation (incremental via .bestudio/tsbuildinfo.json)
  if (wantsTypeScript) {
    validateTypeScript(projectRoot, ctx);
  }

  const finalResult: ValidationResult = {
    valid: ctx.errors.length === 0,
    errors: ctx.errors,
    warnings: ctx.warnings,
    stats: ctx.stats,
  };

  if (finalResult.valid && fs.existsSync(path.join(projectRoot, ".bestudio"))) {
    const computedHash = treeHash ?? computeProjectValidationTreeHash(projectRoot);
    writeValidateCache(projectRoot, {
      schema: VALIDATE_CACHE_SCHEMA_VERSION,
      contractVersion: CONTRACT_V2_SCHEMA_VERSION,
      treeHash: computedHash,
      includesTypeScript: wantsTypeScript,
      bundleParityChecked: false,
      result: finalResult,
    });
    writeAstAndBundleCache(projectRoot, storedAstCache?.verifiedClosures ?? {});
  }

  return finalResult;
}

export const validateCommand = new Command("validate")
  .description("Validate Backant project structure and Contract v2 definitions")
  .action(async () => {
    const projectRoot = process.cwd();
    console.log("🔍 Validating Backant project...\n");
    const result = validateProject(projectRoot);
    if (result.valid) {
      await runBundleParityChecks(projectRoot, result);
    }
    for (const info of getProjectSkillVersionInfo(projectRoot)) {
      console.log(`ℹ ${info}`);
    }
    printResults(projectRoot, result);
  });

async function runBundleParityChecks(
  projectRoot: string,
  result: ValidationResult
): Promise<void> {
  const existingCache = readValidateCache(projectRoot);
  const currentTreeHash = existingCache
    ? computeProjectValidationTreeHash(projectRoot)
    : null;
  if (
    existingCache &&
    currentTreeHash &&
    existingCache.treeHash === currentTreeHash &&
    existingCache.bundleParityChecked
  ) {
    return;
  }

  const libFiles = scanLibFilesMap(projectRoot);
  const units: Array<{
    entryPath: string;
    entryCode: string;
    unitKind: SandboxUnitKind;
    wrapBareExpression: boolean;
  }> = [];

  const routesDir = path.join(projectRoot, "routes");
  if (fs.existsSync(routesDir)) {
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name === "action.ts") {
          units.push({
            entryPath: path.relative(projectRoot, full).replace(/\\/g, "/"),
            entryCode: fs.readFileSync(full, "utf8"),
            unitKind: "route",
            wrapBareExpression: true,
          });
        }
      }
    };
    walk(routesDir);
  }

  for (const job of scanJobs(projectRoot)) {
    units.push({
      entryPath: job.filePath.replace(/\\/g, "/"),
      entryCode: job.code,
      unitKind: "job",
      wrapBareExpression: true,
    });
  }

  const flowRes = scanFlowsDetailed(projectRoot);
  const collectFlowNodes = (
    flowPath: string,
    nodesObj: Record<string, any> | undefined
  ) => {
    if (!nodesObj || typeof nodesObj !== "object") return;
    for (const n of Object.values(nodesObj)) {
      if (!n || typeof n !== "object") continue;
      if (n.type === "action" && typeof n.code === "string") {
        units.push({
          entryPath: flowPath,
          entryCode: n.code,
          unitKind: "flow",
          wrapBareExpression: true,
        });
      }
      if (n.body?.nodes) collectFlowNodes(flowPath, n.body.nodes);
      if (n.subgraph?.nodes) collectFlowNodes(flowPath, n.subgraph.nodes);
      if (Array.isArray(n.branches)) {
        for (const b of n.branches) if (b?.nodes) collectFlowNodes(flowPath, b.nodes);
      }
      if (n.cases && typeof n.cases === "object") {
        for (const c of Object.values(n.cases)) {
          if ((c as any)?.nodes) collectFlowNodes(flowPath, (c as any).nodes);
        }
      }
    }
  };
  for (const f of flowRes.flows) {
    collectFlowNodes(f.filePath.replace(/\\/g, "/"), f.flow?.nodes);
  }

  const storedAstCache = readAstAndBundleCache(projectRoot);
  if (storedAstCache) {
    hydrateSandboxInspectionCache(storedAstCache.inspection);
  }
  const verifiedClosures: Record<string, SandboxCompileWarning[]> = {
    ...(storedAstCache?.verifiedClosures ?? {}),
  };

  const unitsToCompile: Array<{
    origIndex: number;
    closureKey?: string;
    unit: {
      entryPath: string;
      entryCode: string;
      unitKind: SandboxUnitKind;
      wrapBareExpression: boolean;
    };
  }> = [];

  for (let i = 0; i < units.length; i++) {
    const u = units[i]!;
    const graph = validateSandboxUnitGraph({
      entryPath: u.entryPath,
      entryCode: u.entryCode,
      libFiles,
      wrapBareExpression: u.wrapBareExpression,
    });
    if (!graph.ok) {
      result.errors.push({
        path: u.entryPath,
        message: graph.error || "Sandbox graph validation failed",
      });
      result.valid = false;
      continue;
    }
    if (graph.closureKey && Object.prototype.hasOwnProperty.call(verifiedClosures, graph.closureKey)) {
      const cachedWarnings = verifiedClosures[graph.closureKey] || [];
      for (const w of cachedWarnings) {
        const dup = result.warnings.some(
          (ew) => ew.path === (w.path || u.entryPath) && ew.message === w.message
        );
        if (!dup) {
          result.warnings.push({ path: w.path || u.entryPath, message: w.message });
        }
      }
      continue;
    }
    unitsToCompile.push({ origIndex: i, closureKey: graph.closureKey, unit: u });
  }

  if (unitsToCompile.length > 0) {
    const batch = await compileSandboxUnitsBatch(
      unitsToCompile.map((item) => item.unit),
      libFiles
    );
    for (let k = 0; k < unitsToCompile.length; k++) {
      const item = unitsToCompile[k]!;
      const u = item.unit;
      const compiled = batch.results[k];
      if (!compiled) continue;
      if (!compiled.success) {
        result.errors.push({
          path: u.entryPath,
          message: compiled.error || "Sandbox bundle failed",
        });
        result.valid = false;
      } else if (item.closureKey) {
        verifiedClosures[item.closureKey] = compiled.warnings;
      }
      for (const w of compiled.warnings) {
        const dup = result.warnings.some(
          (ew) => ew.path === (w.path || u.entryPath) && ew.message === w.message
        );
        if (!dup) {
          result.warnings.push({ path: w.path || u.entryPath, message: w.message });
        }
      }
    }
  }

  if (result.valid && fs.existsSync(path.join(projectRoot, ".bestudio"))) {
    const hashToSave =
      currentTreeHash ?? computeProjectValidationTreeHash(projectRoot);
    writeValidateCache(projectRoot, {
      schema: VALIDATE_CACHE_SCHEMA_VERSION,
      contractVersion: CONTRACT_V2_SCHEMA_VERSION,
      treeHash: hashToSave,
      includesTypeScript: existingCache?.includesTypeScript ?? true,
      bundleParityChecked: true,
      result,
    });
    writeAstAndBundleCache(projectRoot, verifiedClosures);
  }
}

function printResults(projectRoot: string, result: ValidationResult) {
  const { warnings, errors, stats } = result;

  // Print warnings first
  if (warnings.length > 0) {
    console.log("\nValidation warnings:\n");
    for (const warning of warnings) {
      console.log(`⚠ ${warning.path}\n  → ${warning.message}`);
    }
  }

  // Check canonical format (read-only check)
  const routesCanonical = isCanonical("routes", projectRoot);
  const jobsCanonical = isCanonical("jobs", projectRoot);
  const modelsCanonical = isCanonical("models", projectRoot);

  if (errors.length === 0) {
    console.log("\n✔ Project structure valid");
    console.log(`✔ Routes validated: ${stats.routes}`);
    console.log(`✔ Actions resolved: ${stats.actions}`);
    console.log(`✔ Jobs validated: ${stats.jobs}`);
    console.log(`✔ Models validated: ${stats.models}`);
    console.log(`✔ Flows validated: ${stats.flows}`);

    // Canonical format check
    if (routesCanonical && jobsCanonical && modelsCanonical) {
      console.log("✔ Canonical format: ok");
    } else {
      console.log("ℹ Canonical format: check not fully implemented");
    }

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
