import { Command } from "commander";
import fs from "fs";
import path from "path";
import {
  isCanonical,
  canonicalizeWorkspace,
  canonicalizeSnapshot,
} from "../utils/format-utils.js";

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
    if (
      domain !== "routes" &&
      domain !== "actions" &&
      domain !== "jobs" &&
      domain !== "models"
    ) {
      console.error("✖ Domain must be one of: routes, actions, jobs, models");
      process.exit(1);
    }

    const canonical = isCanonical(domain, projectRoot);
    if (canonical) {
      console.log(`✔ ${domain}: Already canonical`);
    } else {
      // Format workspace files
      canonicalizeWorkspace(domain, projectRoot);

      // Format snapshot
      const snapshotPath = path.join(projectRoot, ".bestudio", "snapshot.json");
      if (fs.existsSync(snapshotPath)) {
        const snapshotContent = fs.readFileSync(snapshotPath, "utf-8");
        const snapshot = JSON.parse(snapshotContent);
        const formattedSnapshot = canonicalizeSnapshot(snapshot, domain);
        fs.writeFileSync(
          snapshotPath,
          JSON.stringify(formattedSnapshot, null, 2) + "\n",
          "utf-8"
        );
      }

      console.log(`✔ ${domain}: Formatted`);
    }
  } else {
    // Format all domains
    console.log("📝 Formatting workspace...");

    const routesCanonical = isCanonical("routes", projectRoot);
    const actionsCanonical = isCanonical("actions", projectRoot);
    const jobsCanonical = isCanonical("jobs", projectRoot);
    const modelsCanonical = isCanonical("models", projectRoot);

    if (
      routesCanonical &&
      actionsCanonical &&
      jobsCanonical &&
      modelsCanonical
    ) {
      console.log("✔ Workspace is already canonical");
    } else {
      // Format all domains
      for (const domainToFormat of ["routes", "actions", "jobs", "models"]) {
        canonicalizeWorkspace(domainToFormat, projectRoot);
      }

      // Format snapshot
      const snapshotPath = path.join(projectRoot, ".bestudio", "snapshot.json");
      if (fs.existsSync(snapshotPath)) {
        const snapshotContent = fs.readFileSync(snapshotPath, "utf-8");
        const snapshot = JSON.parse(snapshotContent);
        const formattedSnapshot = canonicalizeSnapshot(snapshot);
        fs.writeFileSync(
          snapshotPath,
          JSON.stringify(formattedSnapshot, null, 2) + "\n",
          "utf-8"
        );
      }

      console.log("✔ Workspace formatted");
    }
  }
}

export const formatCommandDefinition = new Command("format")
  .description("Format workspace files to canonical structure")
  .argument(
    "[domain]",
    "Domain to format: routes, actions, jobs, or models (optional)"
  )
  .addHelpText("after", `
Examples:
  bestudio format
  bestudio format models
`)
  .action(formatCommand);
