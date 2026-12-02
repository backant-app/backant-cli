import { Command } from "commander";
import { spawnSync } from "node:child_process";
import { getCliVersion } from "../utils/package-info.js";
import {
  CLI_PACKAGE_NAME,
  fetchLatestCliVersion,
  isUpdateAvailable,
  writeUpdateCache,
} from "../utils/update-notifier.js";

async function runUpgrade(options: {
  check?: boolean;
  force?: boolean;
}): Promise<void> {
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
    return;
  }

  if (options.check) {
    console.log(
      `ℹ Update available: ${CLI_PACKAGE_NAME} ${currentVersion} → ${latestVersion}`
    );
    console.log(`  Run: backant upgrade`);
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
}

export const upgradeCommand = new Command("upgrade")
  .description("Check for and install the latest version of backant-cli from npm")
  .option("--check", "Only check if a newer version is available without installing")
  .option("--force", "Reinstall latest even if already on the newest version")
  .action((options: { check?: boolean; force?: boolean }) => runUpgrade(options));
