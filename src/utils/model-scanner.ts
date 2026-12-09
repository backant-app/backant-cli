import fs from "fs";
import path from "path";

/**
 * Model Schema Definition (ModelCanonicalFormat without serverId/env/_id/createdAt/updatedAt)
 * These fields are added during backend import
 */
export type ModelOnDeleteAction = "cascade" | "setNull" | "restrict";

export interface ModelFieldDefinition {
  name: string;
  type:
    | "string"
    | "number"
    | "boolean"
    | "date"
    | "object"
    | "array"
    | "objectId"
    | "asset";
  rules: Array<{
    type: string;
    value?: any;
    errorMessage: string;
    errorCode: string;
    errorStatus: number;
  }>;
  uniqueConstraint?: {
    fields: string[];
    scopeFields?: string[];
    message?: string;
    code?: string;
    status?: number;
  };
  default?: any;
  transformations?: Array<{
    type: "trim" | "lowercase" | "uppercase";
    apply: "beforeValidation" | "afterValidation";
  }>;
  items?: any;
  schema?: any;
  ref?: string;
  onDelete?: ModelOnDeleteAction;
  appliesTo?: "all" | "new";
}

export interface ModelDefinition {
  modelName: string;
  fields: ModelFieldDefinition[];
  indexes?: Array<{
    fields: string[];
    unique?: boolean;
    name?: string;
  }>;
  uniqueConstraints?: Array<{
    fields: string[];
    scopeFields?: string[];
    message?: string;
    code?: string;
    status?: number;
  }>;
  options?: {
    timestamps?: boolean;
    softDelete?: boolean;
    strict?: boolean;
    asyncCascade?: boolean;
  };
  hooksCode?: string;
  hooksFilePath?: string;
  hooks?: {
    beforeCreate?: string;
    beforeUpdate?: string;
    beforeDelete?: string;
  };
  metadata?: {
    description?: string;
    icon?: string;
    color?: string;
  };
  filePath: string; // Relative path (models/<modelName>/model.json)
}

/**
 * Scan models directory and return all model definitions
 */
export function scanModels(projectRoot: string): ModelDefinition[] {
  const modelsDir = path.join(projectRoot, "models");
  const models: ModelDefinition[] = [];

  if (!fs.existsSync(modelsDir)) {
    return models;
  }

  const modelDirs = fs
    .readdirSync(modelsDir, { withFileTypes: true })
    .filter((dirent) => dirent.isDirectory())
    .map((dirent) => dirent.name);

  for (const modelDir of modelDirs) {
    const modelFilePath = path.join(modelsDir, modelDir, "model.json");
    const relativePath = path
      .relative(projectRoot, modelFilePath)
      .replace(/\\/g, "/");

    if (!fs.existsSync(modelFilePath)) {
      console.warn(`⚠ models/${modelDir}/\n  → model.json not found, skipping`);
      continue;
    }

    try {
      const content = fs.readFileSync(modelFilePath, "utf-8");
      const schema = JSON.parse(content);

      // Use schema.modelName as source of truth (no fallback)
      if (!schema.modelName) {
        console.warn(
          `⚠ models/${modelDir}/model.json\n  → modelName is missing in schema, skipping`
        );
        continue;
      }

      const hooksFilePath = path.join(modelsDir, modelDir, "hooks.ts");
      const hasHooksFile = fs.existsSync(hooksFilePath);
      const hooksCode = hasHooksFile ? fs.readFileSync(hooksFilePath, "utf-8") : undefined;
      const hooksRelativePath = hasHooksFile
        ? path.relative(projectRoot, hooksFilePath).replace(/\\/g, "/")
        : undefined;

      models.push({
        ...schema,
        ...(hooksCode !== undefined ? { hooksCode, hooksFilePath: hooksRelativePath } : {}),
        filePath: relativePath,
      });
    } catch (error: any) {
      console.warn(
        `⚠ models/${modelDir}/model.json\n  → Failed to read/parse file: ${error.message}`
      );
    }
  }

  return models;
}
