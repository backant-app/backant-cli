import fs from "fs";
import path from "path";

/**
 * Model Schema Definition (ModelCanonicalFormat without serverId/env)
 * These fields are added during backend import
 */
export interface ModelDefinition {
  modelName: string; // Klasör ismi (models/<modelName>/)
  schema: {
    modelName: string;
    fields: Array<{
      name: string;
      type:
        | "string"
        | "number"
        | "boolean"
        | "date"
        | "object"
        | "array"
        | "objectId";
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
      appliesTo?: "all" | "new";
    }>;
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
    };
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
    canvas?: {
      position: { x: number; y: number };
      collapsed?: boolean;
      width?: number;
      height?: number;
    };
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

      // Validate that modelName in schema matches directory name
      if (schema.modelName && schema.modelName !== modelDir) {
        console.warn(
          `⚠ models/${modelDir}/model.json\n  → modelName mismatch: schema.modelName="${schema.modelName}" but directory="${modelDir}", using directory name`
        );
      }

      models.push({
        modelName: modelDir, // Use directory name as source of truth
        schema: {
          ...schema,
          modelName: modelDir, // Ensure modelName matches directory
        },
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
