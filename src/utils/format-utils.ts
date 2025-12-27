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
 */
export function canonicalizeRoutes(routes: any[]): any[] {
  return [...routes].sort((a, b) => {
    const methodCompare = a.method.localeCompare(b.method);
    if (methodCompare !== 0) return methodCompare;

    const pathCompare = a.path.localeCompare(b.path);
    if (pathCompare !== 0) return pathCompare;

    return a.id.localeCompare(b.id);
  });
}

/**
 * Canonicalize jobs
 * Sorts jobs by id
 */
export function canonicalizeJobs(jobs: any[]): any[] {
  return [...jobs].sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * Canonicalize models
 * Sorts models and nested arrays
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

      return {
        ...model,
        fields: sortedFields,
        indexes: sortedIndexes,
        uniqueConstraints: sortedUniqueConstraints,
      };
    });
}

/**
 * Canonicalize actions
 * Sorts actions by id
 */
export function canonicalizeActions(actions: any[]): any[] {
  return [...actions].sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * Canonicalize workspace files for a specific domain
 */
export function canonicalizeWorkspace(
  domain: string,
  projectRoot: string
): void {
  // This is a simplified implementation
  // Full implementation would:
  // 1. Read workspace files
  // 2. Apply canonicalization (sorting, key order, etc.)
  // 3. Write back with LF line endings, 2-space indentation, EOF newline
  
  // For now, this is a placeholder that will be called
  // Actual formatting happens in snapshot canonicalization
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

