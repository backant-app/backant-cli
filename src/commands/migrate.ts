import { Command } from "commander";
import fs from "fs";
import path from "path";
import {
  LEGACY_PROJECT_CONFIG_FILENAME,
  PRIMARY_PROJECT_CONFIG_FILENAME,
  hasProjectConfig,
  resolveProjectConfigPath,
} from "../utils/project-config.js";
import {
  CONTRACT_V2_SCHEMA_VERSION,
  migrateActionSourceToV2,
} from "../utils/contract-v2.js";
import { installProjectSkills } from "../utils/skill-installer.js";
import { validateProject } from "./validate.js";

export interface MigrateOptions {
  dryRun?: boolean;
  project?: string;
}

export interface MigrateSummary {
  configUpdated: boolean;
  configRenamed: boolean;
  actionsMigrated: string[];
  skillsSynced: boolean;
  manualNotes: Array<{ path: string; message: string }>;
}

function collectRouteJsonFiles(dir: string): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectRouteJsonFiles(full));
    } else if (entry.name === "route.json") {
      results.push(full);
    }
  }
  return results;
}

export function migrateProjectToContractV2(
  projectRoot: string = process.cwd(),
  options: { dryRun?: boolean } = {}
): MigrateSummary {
  const dryRun = Boolean(options.dryRun);
  const resolvedRoot = path.resolve(projectRoot);

  if (!hasProjectConfig(resolvedRoot)) {
    throw new Error(
      `No ${PRIMARY_PROJECT_CONFIG_FILENAME} found in ${resolvedRoot}. Run inside a Backant project directory.`
    );
  }

  const summary: MigrateSummary = {
    configUpdated: false,
    configRenamed: false,
    actionsMigrated: [],
    skillsSynced: false,
    manualNotes: [],
  };

  // 1. Upgrade config filename + schemaVersion -> 2
  const currentConfigPath = resolveProjectConfigPath(resolvedRoot);
  const primaryConfigPath = path.join(resolvedRoot, PRIMARY_PROJECT_CONFIG_FILENAME);
  const legacyConfigPath = path.join(resolvedRoot, LEGACY_PROJECT_CONFIG_FILENAME);
  const rawConfig = JSON.parse(fs.readFileSync(currentConfigPath, "utf-8"));

  const shouldRenameConfig =
    path.basename(currentConfigPath) === LEGACY_PROJECT_CONFIG_FILENAME &&
    !fs.existsSync(primaryConfigPath);
  const shouldBumpSchema =
    typeof rawConfig.schemaVersion !== "number" ||
    rawConfig.schemaVersion < CONTRACT_V2_SCHEMA_VERSION;

  if (shouldBumpSchema) {
    rawConfig.schemaVersion = CONTRACT_V2_SCHEMA_VERSION;
    summary.configUpdated = true;
  }

  if (shouldRenameConfig) {
    summary.configRenamed = true;
    summary.configUpdated = true;
    if (!dryRun) {
      fs.writeFileSync(primaryConfigPath, JSON.stringify(rawConfig, null, 2) + "\n", "utf-8");
      fs.unlinkSync(legacyConfigPath);
    }
  } else if (summary.configUpdated && !dryRun) {
    fs.writeFileSync(currentConfigPath, JSON.stringify(rawConfig, null, 2) + "\n", "utf-8");
  }

  // 2. Migrate HTTP route action.ts files
  const routesDir = path.join(resolvedRoot, "routes");
  const routeFiles = collectRouteJsonFiles(routesDir);
  const visitedActions = new Set<string>();

  for (const routeJsonPath of routeFiles) {
    let routeJson: { action?: string };
    try {
      routeJson = JSON.parse(fs.readFileSync(routeJsonPath, "utf-8"));
    } catch {
      continue;
    }
    if (!routeJson.action) continue;

    const actionFullPath = path.resolve(path.dirname(routeJsonPath), routeJson.action);
    if (visitedActions.has(actionFullPath) || !fs.existsSync(actionFullPath)) {
      continue;
    }
    visitedActions.add(actionFullPath);

    const relActionPath = path.relative(resolvedRoot, actionFullPath);
    const source = fs.readFileSync(actionFullPath, "utf-8");
    const migrated = migrateActionSourceToV2(source);

    if (migrated.changed) {
      summary.actionsMigrated.push(relActionPath);
      if (!dryRun) {
        fs.writeFileSync(actionFullPath, migrated.code, "utf-8");
      }
    }

    for (const note of migrated.manualNotes) {
      summary.manualNotes.push({ path: relActionPath, message: note });
    }
  }

  // 3. Refresh local project AI agent skill files if present
  const hasLocalSkills =
    fs.existsSync(path.join(resolvedRoot, ".agents", "skills")) ||
    fs.existsSync(path.join(resolvedRoot, ".claude", "skills"));
  if (hasLocalSkills) {
    summary.skillsSynced = true;
    if (!dryRun) {
      installProjectSkills(resolvedRoot, { force: true });
    }
  }

  return summary;
}

export const migrateCommand = new Command("migrate")
  .description(
    "Upgrade a Backant project to Contract v2 (schemaVersion: 2, unified ctx action handlers, and updated project skills)"
  )
  .option("--dry-run", "Preview changes without writing files")
  .option("--project <dir>", "Path to Backant project directory (defaults to cwd)")
  .action((options: MigrateOptions) => {
    const targetRoot = path.resolve(options.project || process.cwd());
    const modeLabel = options.dryRun ? " (dry-run)" : "";
    console.log(`🔧 Migrating Backant project to Contract v2${modeLabel}: ${targetRoot}\n`);

    const summary = migrateProjectToContractV2(targetRoot, {
      dryRun: options.dryRun,
    });

    if (summary.configRenamed) {
      console.log(
        `✔ Renamed ${LEGACY_PROJECT_CONFIG_FILENAME} → ${PRIMARY_PROJECT_CONFIG_FILENAME} (schemaVersion: ${CONTRACT_V2_SCHEMA_VERSION})`
      );
    } else if (summary.configUpdated) {
      console.log(
        `✔ Updated ${PRIMARY_PROJECT_CONFIG_FILENAME} to schemaVersion: ${CONTRACT_V2_SCHEMA_VERSION}`
      );
    } else {
      console.log(`ℹ Config already at schemaVersion: ${CONTRACT_V2_SCHEMA_VERSION}`);
    }

    if (summary.actionsMigrated.length > 0) {
      console.log(`✔ Migrated ${summary.actionsMigrated.length} route action file(s):`);
      for (const rel of summary.actionsMigrated) {
        console.log(`  • ${rel}`);
      }
    } else {
      console.log("ℹ All route action files already match Contract v2");
    }

    if (summary.skillsSynced) {
      console.log("✔ Synced project AI agent skills to Contract v2");
    }

    if (summary.manualNotes.length > 0) {
      console.log("\n⚠ Remaining manual migration items:");
      for (const item of summary.manualNotes) {
        console.log(`  • ${item.path}: ${item.message}`);
      }
    }

    if (!options.dryRun) {
      const validation = validateProject(targetRoot, { skipTypeScript: true });
      if (validation.valid) {
        console.log("\n✔ Post-migration validation passed! Ready to deploy with `backant push`.");
      } else {
        console.log("\n✖ Post-migration validation reported issues:");
        for (const err of validation.errors) {
          console.log(`  • ${err.path}: ${err.message}`);
        }
        process.exit(1);
      }
    }
  });
