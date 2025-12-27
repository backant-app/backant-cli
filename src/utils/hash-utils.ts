import { createHash } from "crypto";
import { ModelDefinition } from "./model-scanner.js";

/**
 * Hash Utilities for CLI
 *
 * Provides deterministic hash calculation for domains (routes, jobs, models)
 * Hash is calculated from snapshot data, not workspace files directly.
 */

/**
 * Normalize line endings: Convert \r\n → \n
 * This ensures cross-platform consistency
 */
export function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n/g, "\n");
}

/**
 * Normalize configCode: Convert undefined → ""
 * This ensures optional fields don't cause hash variance
 */
export function normalizeConfigCode(code?: string): string {
  return code ?? "";
}

/**
 * Calculate algorithm hash
 * This represents the hash algorithm specification itself
 * CLI calculates at runtime, BE uses constant
 */
export function calculateAlgorithmHash(): string {
  const algorithmSpec =
    "domains:" +
    "routes=id,method,path,actionId|" +
    "actions=id,code,configCode|" +
    "jobs=id,code|" +
    "models=modelName,schema|" +
    "sort:routes(method,path,id),actions(id),jobs(id),models(modelName)|" +
    "tuple:key:value|sha256";

  return sha256(algorithmSpec);
}

/**
 * Calculate hash for empty domain
 * Returns sha256("EMPTY") to distinguish [] from undefined
 */
export function calculateEmptyDomainHash(): string {
  return sha256("EMPTY");
}

/**
 * Project route entity for hashing
 * Only includes fields that affect runtime behavior
 * Routes now reference actions by actionId, not inline source
 */
function projectRoute(route: {
  id: string;
  method: string;
  path: string;
  actionId?: string;
  file?: { entry: string };
}): Array<[string, string]> {
  return [
    ["id", route.id],
    ["method", route.method],
    ["path", route.path],
    ["actionId", route.actionId || ""],
    ["file.entry", route.file?.entry || ""],
  ];
}

/**
 * Project action entity for hashing
 * Actions are now a separate domain
 */
function projectAction(action: {
  id: string;
  code: string;
  configCode?: string;
  file?: { entry: string };
}): Array<[string, string]> {
  const normalizedCode = normalizeLineEndings(action.code);
  const normalizedConfigCode = normalizeConfigCode(action.configCode);

  return [
    ["id", action.id],
    ["code", normalizedCode],
    ["configCode", normalizedConfigCode],
    ["file.entry", action.file?.entry || ""],
  ];
}

/**
 * Project job entity for hashing
 */
function projectJob(job: {
  id: string;
  code: string;
  file?: { entry: string };
}): Array<[string, string]> {
  const normalizedCode = normalizeLineEndings(job.code);

  return [
    ["id", job.id],
    ["code", normalizedCode],
    ["file.entry", job.file?.entry || ""],
  ];
}

/**
 * Sort model schema fields by name
 */
function sortModelFields(fields: any[]): any[] {
  return [...fields].sort((a, b) => {
    const nameA = a.name || "";
    const nameB = b.name || "";
    return nameA.localeCompare(nameB);
  });
}

/**
 * Sort model indexes by name (or fields.join(",") if no name)
 */
function sortModelIndexes(indexes: any[]): any[] {
  return [...indexes].sort((a, b) => {
    const keyA = a.name || a.fields?.join(",") || "";
    const keyB = b.name || b.fields?.join(",") || "";
    return keyA.localeCompare(keyB);
  });
}

/**
 * Sort model uniqueConstraints by fields.join(",")
 */
function sortModelUniqueConstraints(constraints: any[]): any[] {
  return [...constraints].sort((a, b) => {
    const keyA = a.fields?.join(",") || "";
    const keyB = b.fields?.join(",") || "";
    return keyA.localeCompare(keyB);
  });
}

/**
 * Project model entity for hashing
 * Includes nested array sorting
 */
function projectModel(model: ModelDefinition): Array<[string, string]> {
  // Sort nested arrays
  const sortedFields = model.fields ? sortModelFields(model.fields) : [];
  const sortedIndexes = model.indexes ? sortModelIndexes(model.indexes) : [];
  const sortedUniqueConstraints = model.uniqueConstraints
    ? sortModelUniqueConstraints(model.uniqueConstraints)
    : [];

  // Create schema object with sorted arrays
  const schema = {
    fields: sortedFields,
    indexes: sortedIndexes,
    uniqueConstraints: sortedUniqueConstraints,
  };

  // Convert schema to deterministic string
  const schemaString = JSON.stringify(schema);

  return [
    ["modelName", model.modelName],
    ["schema", schemaString],
    ["file.entry", (model as any).file?.entry || ""],
  ];
}

/**
 * Convert entity tuple array to hash string
 * Format: "key:value|key:value|..."
 */
function tupleArrayToString(tuples: Array<[string, string]>): string {
  return tuples.map(([key, value]) => `${key}:${value}`).join("|");
}

/**
 * Sort routes by method, then path, then id
 */
function sortRoutes(
  routes: Array<{
    id: string;
    method: string;
    path: string;
    actionId?: string;
  }>
): typeof routes {
  return [...routes].sort((a, b) => {
    // First by method
    const methodCompare = a.method.localeCompare(b.method);
    if (methodCompare !== 0) return methodCompare;

    // Then by path
    const pathCompare = a.path.localeCompare(b.path);
    if (pathCompare !== 0) return pathCompare;

    // Finally by id
    return a.id.localeCompare(b.id);
  });
}

/**
 * Sort actions by id
 */
function sortActions(
  actions: Array<{
    id: string;
    code: string;
    configCode?: string;
  }>
): typeof actions {
  return [...actions].sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * Sort jobs by id
 */
function sortJobs(jobs: Array<{ id: string; code: string }>): typeof jobs {
  return [...jobs].sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * Sort models by modelName
 */
function sortModels(models: ModelDefinition[]): ModelDefinition[] {
  return [...models].sort((a, b) => a.modelName.localeCompare(b.modelName));
}

/**
 * Calculate domain hash
 * @param domain - Domain name: "routes", "actions", "jobs", or "models"
 * @param entities - Array of entities for the domain
 */
export function calculateDomainHash(
  domain: "routes" | "actions" | "jobs" | "models",
  entities: any[]
): string {
  // Empty domain handling
  if (entities.length === 0) {
    return calculateEmptyDomainHash();
  }

  let sortedEntities: any[];
  let projectFn: (entity: any) => Array<[string, string]>;

  switch (domain) {
    case "routes":
      sortedEntities = sortRoutes(entities);
      projectFn = projectRoute;
      break;
    case "actions":
      sortedEntities = sortActions(entities);
      projectFn = projectAction;
      break;
    case "jobs":
      sortedEntities = sortJobs(entities);
      projectFn = projectJob;
      break;
    case "models":
      sortedEntities = sortModels(entities);
      projectFn = projectModel;
      break;
    default:
      throw new Error(`Unknown domain: ${domain}`);
  }

  // Project each entity to tuple array, then to string
  const entityStrings = sortedEntities.map((entity) => {
    const tuples = projectFn(entity);
    return tupleArrayToString(tuples);
  });

  // Join all entity strings
  const combined = entityStrings.join("\n");

  // Hash the combined string
  return sha256(combined);
}

/**
 * SHA256 hash function
 */
function sha256(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}
