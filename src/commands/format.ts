import { Command } from "commander";
import fs from "fs";
import path from "path";
import { isCanonical } from "../utils/format-utils.js";

/**
 * Format command
 *
 * Canonicalizes workspace files for better diff readability.
 * Does NOT touch snapshot, does NOT change hash.
 */
async function formatCommand(domain?: string) {
  const projectRoot = process.cwd();

  if (domain) {
    // Format specific domain
    if (domain !== "routes" && domain !== "actions" && domain !== "jobs" && domain !== "models") {
      console.error("✖ Domain must be one of: routes, actions, jobs, models");
      process.exit(1);
    }

    // TODO: Implement domain-specific formatting
    // For now, just check canonical status
    const canonical = isCanonical(domain, projectRoot);
    if (canonical) {
      console.log(`✔ ${domain}: Already canonical`);
    } else {
      console.log(`ℹ ${domain}: Formatting not yet fully implemented`);
      console.log(`  Workspace structure will be canonicalized in future update`);
    }
  } else {
    // Format all domains
    console.log("📝 Formatting workspace...");

    const routesCanonical = isCanonical("routes", projectRoot);
    const actionsCanonical = isCanonical("actions", projectRoot);
    const jobsCanonical = isCanonical("jobs", projectRoot);
    const modelsCanonical = isCanonical("models", projectRoot);

    if (routesCanonical && actionsCanonical && jobsCanonical && modelsCanonical) {
      console.log("✔ Workspace is already canonical");
    } else {
      console.log("ℹ Formatting not yet fully implemented");
      console.log("  Workspace structure will be canonicalized in future update");
      console.log("  Hash calculation is unaffected (uses snapshot, not workspace)");
    }
  }
}

export const formatCommandDefinition = new Command("format")
  .description("Format workspace files to canonical structure")
  .argument("[domain]", "Domain to format: routes, actions, jobs, or models (optional)")
  .action(formatCommand);

