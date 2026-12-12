import { Command } from "commander";
import { spawnSync } from "node:child_process";
import { getCliVersion } from "../utils/package-info.js";
import {
  CLI_PACKAGE_NAME,
  fetchLatestCliVersion,
  isUpdateAvailable,
  writeUpdateCache,
} from "../utils/update-notifier.js";
import { getApplicableBreakingChanges } from "../utils/contract-v2.js";
import { autoSyncOutdatedProjectSkills } from "../utils/skill-installer.js";

function printBreakingChangeNotices(fromVersion: string, toVersion: string): void {
  const notices = getApplicableBreakingChanges(fromVersion, toVersion);
  if (notices.length === 0) return;

  console.log("");
  for (const notice of notices) {
    console.log(`⚠ Breaking Change in v${notice.version}: ${notice.title}`);
    for (const line of notice.summary) {
      console.log(`  • ${line}`);
    }
    console.log(`  → Upgrade existing projects with: ${notice.actionCommand}`);
  }
  console.log("");
}

export interface UpgradeOptions {
  check?: boolean;
  force?: boolean;
  skillSync?: boolean;
}

export function syncGlobalSkillsAfterUpgrade(
  spawnFn: typeof spawnSync = spawnSync,
): boolean {
  const backantCmd = process.platform === "win32" ? "backant.cmd" : "backant";
  console.log("🔄 Syncing global AI coding agent skills...");
  const syncResult = spawnFn(backantCmd, ["skill", "sync", "--global"], {
    stdio: "inherit",
  });
  if (syncResult.status !== 0) {
    console.warn(
      "⚠ CLI upgraded, but global skill sync did not complete. Run `backant skill sync --global` manually.",
    );
    return false;
  }
  try {
    const projectSync = autoSyncOutdatedProjectSkills(process.cwd());
    if (projectSync) {
      console.log(
        `✔ Updated project Backant skills in ${projectSync.projectRoot} (${projectSync.fromVersions.join(", ")} → ${projectSync.toVersion}).`,
      );
    }
  } catch {
    // Project skill auto-sync is best-effort during global upgrade.
  }
  return true;
}

async function runUpgrade(options: UpgradeOptions): Promise<void> {
  const currentVersion = getCliVersion();
  console.log(`🔍 Checking npm registry for ${CLI_PACKAGE_NAME}...`);

  const latestVersion = await fetchLatestCliVersion(5000);
  if (!latestVersion) {
    console.error("✖ Could not reach npm registry to check latest version.");
    console.error(`  Try manually: npm install -g ${CLI_PACKAGE_NAME}@latest`);
    process.exit(1);
  }

  writeUpdateCache(latestVersion);
  const hasUpdate = isUpdateAvailable(currentVersion, latestVersion);

  if (!hasUpdate && !options.force) {
    console.log(`✔ ${CLI_PACKAGE_NAME} v${currentVersion} is already up to date.`);
    if (!options.check && options.skillSync !== false) {
      syncGlobalSkillsAfterUpgrade();
    }
    return;
  }

  if (options.check) {
    console.log(
      `ℹ Update available: ${CLI_PACKAGE_NAME} ${currentVersion} → ${latestVersion}`
    );
    console.log(`  Run: backant upgrade`);
    printBreakingChangeNotices(currentVersion, latestVersion);
    return;
  }

  console.log(
    `⬆ Upgrading ${CLI_PACKAGE_NAME}: ${currentVersion} → ${latestVersion}...`
  );
  const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
  const result = spawnSync(
    npmCmd,
    ["install", "-g", `${CLI_PACKAGE_NAME}@latest`],
    { stdio: "inherit" }
  );

  if (result.status !== 0) {
    console.error(
      `✖ Upgrade failed (exit ${result.status ?? 1}). Try running: npm install -g ${CLI_PACKAGE_NAME}@latest`
    );
    process.exit(result.status ?? 1);
  }

  console.log(`✔ Upgraded ${CLI_PACKAGE_NAME} to v${latestVersion}`);
  printBreakingChangeNotices(currentVersion, latestVersion);

  if (options.skillSync !== false) {
    syncGlobalSkillsAfterUpgrade();
  }
}

export const upgradeCommand = new Command("upgrade")
  .description(
    "Check for and install the latest version of backant-cli from npm (automatically syncs global AI agent skills)",
  )
  .option("--check", "Only check if a newer version is available without installing")
  .option("--force", "Reinstall latest even if already on the newest version")
  .option("--no-skill-sync", "Skip syncing global AI coding agent skills after upgrading")
  .action((options: UpgradeOptions) => runUpgrade(options));
