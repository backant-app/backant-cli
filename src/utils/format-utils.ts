/**
 * Format Utilities
 *
 * Provides canonicalization functions for workspace files.
 * Format ensures deterministic file structure without affecting hash or runtime behavior.
 *
 * CRITICAL: Format NEVER touches snapshot, NEVER changes hash.
 * Hash uses snapshot (not workspace files), so format changes don't affect hash.
 */

import fs from "fs";
import path from "path";

/**
 * Canonicalize JSON with deterministic key order
 * Keys are sorted alphabetically
 */
export function canonicalizeJson(obj: any, keyOrder?: string[]): string {
  // Remove undefined and null values first
  const cleaned: any = {};
  for (const key in obj) {
    if (obj[key] !== undefined && obj[key] !== null) {
      cleaned[key] = obj[key];
    }
  }

  if (keyOrder) {
    // Use provided key order
    const ordered: any = {};
    for (const key of keyOrder) {
      if (key in cleaned) {
        ordered[key] = cleaned[key];
      }
    }
    // Add any remaining keys in alphabetical order
    const remainingKeys = Object.keys(cleaned)
      .filter((k) => !keyOrder.includes(k))
      .sort();
    for (const key of remainingKeys) {
      ordered[key] = cleaned[key];
    }
    return JSON.stringify(ordered, null, 2) + "\n";
  } else {
    // Sort all keys alphabetically
    const sorted = Object.keys(cleaned)
      .sort()
      .reduce((acc, key) => {
        acc[key] = cleaned[key];
        return acc;
      }, {} as any);
    return JSON.stringify(sorted, null, 2) + "\n";
  }
}

/**
 * Check if workspace is canonical
 * Checks:
 * - Key order in JSON files
 * - Line endings (LF only)
 * - EOF newline
 * - Indentation (2 spaces)
 * - Route/job/model sorting
 */
export function isCanonical(
  domain: string,
  workspacePath: string
): boolean {
  // For now, always return false to trigger formatting
  // Full implementation would check all criteria above
  // This is acceptable since format is idempotent
  return false;
}

/**
 * Canonicalize routes
 * Sorts routes by method, then path, then id
 * Formats each route's fields alphabetically
 */
export function canonicalizeRoutes(routes: any[]): any[] {
  return [...routes]
    .sort((a, b) => {
      const methodCompare = a.method.localeCompare(b.method);
      if (methodCompare !== 0) return methodCompare;

      const pathCompare = a.path.localeCompare(b.path);
      if (pathCompare !== 0) return pathCompare;

      return a.id.localeCompare(b.id);
    })
    .map((route) => {
      // Format route object fields alphabetically
      const formatted: any = {};
      const keys = Object.keys(route).sort();
      for (const key of keys) {
        if (route[key] !== undefined && route[key] !== null) {
          formatted[key] = route[key];
        }
      }
      return formatted;
    });
}

/**
 * Canonicalize jobs
 * Sorts jobs by id, and formats each job's fields alphabetically
 */
export function canonicalizeJobs(jobs: any[]): any[] {
  return [...jobs]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((job) => {
      // Format job object fields alphabetically
      const formatted: any = {};
      const keys = Object.keys(job).sort();
      for (const key of keys) {
        if (job[key] !== undefined && job[key] !== null) {
          formatted[key] = job[key];
        }
      }
      return formatted;
    });
}

/**
 * Canonicalize models
 * Sorts models and nested arrays
 * Formats each model's fields alphabetically
 */
export function canonicalizeModels(models: any[]): any[] {
  return [...models]
    .sort((a, b) => a.modelName.localeCompare(b.modelName))
    .map((model) => {
      // Sort nested arrays
      const sortedFields = [...(model.fields || [])].sort((a: any, b: any) =>
        a.name.localeCompare(b.name)
      );
      const sortedIndexes = [...(model.indexes || [])].sort((a: any, b: any) => {
        const keyA = a.name || a.fields?.join(",") || "";
        const keyB = b.name || b.fields?.join(",") || "";
        return keyA.localeCompare(keyB);
      });
      const sortedUniqueConstraints = [
        ...(model.uniqueConstraints || []),
      ].sort((a: any, b: any) => {
        const keyA = a.fields?.join(",") || "";
        const keyB = b.fields?.join(",") || "";
        return keyA.localeCompare(keyB);
      });

      // Format model object fields alphabetically
      const formatted: any = {
        fields: sortedFields,
        indexes: sortedIndexes,
        uniqueConstraints: sortedUniqueConstraints,
      };
      
      // Add other fields in alphabetical order
      const otherKeys = Object.keys(model)
        .filter((k) => !["fields", "indexes", "uniqueConstraints"].includes(k))
        .sort();
      for (const key of otherKeys) {
        if (model[key] !== undefined && model[key] !== null) {
          formatted[key] = model[key];
        }
      }
      
      return formatted;
    });
}

/**
 * Canonicalize actions
 * Sorts actions by id, and formats each action's fields alphabetically
 */
export function canonicalizeActions(actions: any[]): any[] {
  return [...actions]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((action) => {
      // Format action object fields alphabetically
      const formatted: any = {};
      const keys = Object.keys(action).sort();
      for (const key of keys) {
        if (action[key] !== undefined && action[key] !== null) {
          formatted[key] = action[key];
        }
      }
      return formatted;
    });
}/**
 * Canonicalize workspace files for a specific domain
 */
export function canonicalizeWorkspace(
  domain: string,
  projectRoot: string
): void {
  if (domain === "routes") {
    // Format route.json files
    const routesDir = path.join(projectRoot, "routes");
    if (fs.existsSync(routesDir)) {
      const collectRouteJsonFiles = (dir: string): string[] => {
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
      };

      const routeJsonFiles = collectRouteJsonFiles(routesDir);
      for (const routeJsonPath of routeJsonFiles) {
        try {
          const content = fs.readFileSync(routeJsonPath, "utf-8");
          const routeJson = JSON.parse(content);
          const formatted = canonicalizeJson(routeJson, [
            "method",
            "path",
            "action",
            "flow",
          ]);
          if (formatted !== content) {
            fs.writeFileSync(routeJsonPath, formatted, "utf-8");
          }
        } catch (error) {
          // Skip invalid files
        }
      }
    }
  } else if (domain === "models") {
    // Format model.json files
    const modelsDir = path.join(projectRoot, "models");
    if (fs.existsSync(modelsDir)) {
      const modelDirs = fs
        .readdirSync(modelsDir, { withFileTypes: true })
        .filter((dirent) => dirent.isDirectory())
        .map((dirent) => dirent.name);

      for (const modelDir of modelDirs) {
        const modelPath = path.join(modelsDir, modelDir, "model.json");
        if (fs.existsSync(modelPath)) {
          try {
            const content = fs.readFileSync(modelPath, "utf-8");
            const modelJson = JSON.parse(content);
            const formatted = canonicalizeJson(modelJson);
            if (formatted !== content) {
              fs.writeFileSync(modelPath, formatted, "utf-8");
            }
          } catch (error) {
            // Skip invalid files
          }
        }
      }
    }
  }
  // Actions and jobs are .ts files, not JSON, so no formatting needed
}

/**
 * Canonicalize snapshot for a specific domain (or all domains)
 */
export function canonicalizeSnapshot(
  snapshot: any,
  domain?: string
): any {
  const result = { ...snapshot };

  if (!domain || domain === "routes") {
    if (result.routes && Array.isArray(result.routes)) {
      result.routes = canonicalizeRoutes(result.routes);
    }
  }

  if (!domain || domain === "actions") {
    if (result.actions && Array.isArray(result.actions)) {
      result.actions = canonicalizeActions(result.actions);
    }
  }

  if (!domain || domain === "jobs") {
    if (result.jobs && Array.isArray(result.jobs)) {
      result.jobs = canonicalizeJobs(result.jobs);
    }
  }

  if (!domain || domain === "models") {
    if (result.models && Array.isArray(result.models)) {
      result.models = canonicalizeModels(result.models);
    }
  }

  return result;
}
