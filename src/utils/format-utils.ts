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
  if (keyOrder) {
    // Use provided key order
    const ordered: any = {};
    for (const key of keyOrder) {
      if (key in obj) {
        ordered[key] = obj[key];
      }
    }
    // Add any remaining keys in alphabetical order
    const remainingKeys = Object.keys(obj)
      .filter((k) => !keyOrder.includes(k))
      .sort();
    for (const key of remainingKeys) {
      ordered[key] = obj[key];
    }
    return JSON.stringify(ordered, null, 2) + "\n";
  } else {
    // Sort all keys alphabetically
    const sorted = Object.keys(obj)
      .sort()
      .reduce((acc, key) => {
        acc[key] = obj[key];
        return acc;
      }, {} as any);
    return JSON.stringify(sorted, null, 2) + "\n";
  }
}

/**
 * Check if workspace is canonical
 * This is a placeholder - full implementation would check:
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
  // TODO: Implement full canonical check
  // For now, return true (format system can be enhanced incrementally)
  return true;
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

