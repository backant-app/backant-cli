import {
  ALGORITHM_HASH,
  calculateActionsHash,
  calculateAlgorithmHash,
  calculateEmptyDomainHash,
  calculateFlowsCanonicalHash,
  calculateJobsHash,
  calculateJsonConfigHash,
  calculateModelsFingerprint,
  calculateModelsHash,
  calculateRoutesFingerprint,
  calculateRoutesHash,
  computeLibManifestHash,
  computeViewsManifestHash,
  normalizeConfigCode,
  normalizeLineEndings,
  sha256Hex,
  stableJsonStringify,
  type AllDomainHashes,
} from "../__generated__/sandbox-compiler/index.js";

/**
 * Hash Utilities for CLI
 *
 * Delegates directly to the single canonical domain & entity hash core synced
 * from `sandbox-compiler/src/domain-hash.ts` so CLI and Backend can never drift.
 */
export {
  ALGORITHM_HASH,
  calculateActionsHash,
  calculateAlgorithmHash,
  calculateEmptyDomainHash,
  calculateFlowsCanonicalHash,
  calculateJobsHash,
  calculateJsonConfigHash,
  calculateModelsFingerprint,
  calculateModelsHash,
  calculateRoutesFingerprint,
  calculateRoutesHash,
  computeLibManifestHash,
  computeViewsManifestHash,
  normalizeConfigCode,
  normalizeLineEndings,
  sha256Hex,
  stableJsonStringify,
  type AllDomainHashes,
};

export function calculateDomainHash(
  domain: "routes" | "actions" | "jobs" | "models",
  entities: any[]
): string {
  switch (domain) {
    case "routes":
      return calculateRoutesHash(entities);
    case "actions":
      return calculateActionsHash(entities);
    case "jobs":
      return calculateJobsHash(entities);
    case "models":
      return calculateModelsHash(entities);
    default:
      throw new Error(`Unknown domain: ${domain}`);
  }
}
