import { Command } from "commander";
import { initCommand } from "./commands/init.js";
import { devCommand } from "./commands/dev.js";
import { validateCommand } from "./commands/validate.js";
import { snapshotCommand } from "./commands/snapshot.js";
import { loginCommandDefinition } from "./commands/login.js";
import { pushCommandDefinition } from "./commands/push.js";
import { pullCommandDefinition } from "./commands/pull.js";
import { formatCommandDefinition } from "./commands/format.js";
import { dataExplorationCommand, liveDataCommand } from "./commands/data-exploration.js";
import { logsCommand } from "./commands/logs.js";
import { applicationAuthCommand } from "./commands/application-auth.js";
import { secretsCommand } from "./commands/secrets.js";
import { skillCommand } from "./commands/skill.js";
import { whoamiCommand } from "./commands/whoami.js";
import path from "path";
import { statusCommand } from "./commands/status.js";
import { generateProjectTypes } from "./lib/typegen.js";
import { uiCommand } from "./commands/ui.js";
import { upgradeCommand } from "./commands/upgrade.js";
import { accountsCommand } from "./commands/accounts.js";
import { overviewCommand } from "./commands/overview.js";
import { useCommand } from "./commands/use.js";
import { projectsCommand } from "./commands/projects.js";
import { reportCommand } from "./commands/report.js";
import { adminCommand } from "./commands/admin.js";
import { storageCommand } from "./commands/storage.js";
import { migrateCommand } from "./commands/migrate.js";
import { mcpCommand } from "./commands/mcp.js";
import { exportCommand } from "./commands/export.js";
import { aiCommand } from "./commands/ai.js";
import { flowsCommand } from "./commands/flows.js";
import { getCliVersion } from "./utils/package-info.js";
import { initUpdateNotifier } from "./utils/update-notifier.js";
import {
  getActiveAccount,
  getValidSecretForAccount,
} from "./utils/accounts-store.js";
import {
  DEFAULT_API_URL,
  LOCAL_API_URL,
  STAGING_API_URL,
  type ConnectionTarget,
} from "./utils/connection.js";
import { reportCliCrash } from "./utils/error-reporter.js";
import { autoSyncOutdatedProjectSkills } from "./utils/skill-installer.js";

const cliVersion = getCliVersion();
initUpdateNotifier(cliVersion);

let crashHandlingInProgress = false;

function inferTargetFromArgv(argv: string[]): { target: ConnectionTarget; apiUrl: string } {
  const args = argv.slice(2);
  if (args.includes("--url") || args.some((a) => a.startsWith("--url="))) {
    return { target: "custom:cli-arg", apiUrl: DEFAULT_API_URL };
  }
  if (args.includes("--local")) {
    return { target: "local", apiUrl: LOCAL_API_URL };
  }
  if (args.includes("--staging")) {
    return { target: "staging", apiUrl: STAGING_API_URL };
  }
  return { target: "cloud", apiUrl: DEFAULT_API_URL };
}

async function handleFatalCliCrash(error: unknown): Promise<never> {
  if (crashHandlingInProgress) {
    process.exit(1);
  }
  crashHandlingInProgress = true;

  const errObj = error instanceof Error ? error : new Error(String(error));
  process.stderr.write(`✖ Unexpected CLI error: ${errObj.message}\n`);
  if (errObj.stack && process.env.DEBUG) {
    process.stderr.write(`${errObj.stack}\n`);
  }

  try {
    const inferred = inferTargetFromArgv(process.argv);
    if (inferred.target === "cloud" || inferred.target === "staging" || inferred.target === "local") {
      const account = getActiveAccount(inferred.target);
      const secret = account ? await getValidSecretForAccount(account).catch(() => null) : null;
      await reportCliCrash({
        error,
        command: process.argv[2],
        argv: process.argv,
        apiUrl: account?.apiUrl || inferred.apiUrl,
        accessToken: secret?.accessToken,
        target: inferred.target,
      });
    }
  } catch {
    // Reporting must never mask the crash exit code.
  }

  process.exit(1);
}

process.on("uncaughtException", (error) => {
  void handleFatalCliCrash(error);
});

process.on("unhandledRejection", (reason) => {
  void handleFatalCliCrash(reason);
});

const program = new Command();

program
  .name("backant")
  .description("Backant CLI")
  .version(cliVersion)
  .showHelpAfterError()
  .addHelpText("after", `
Common workflow:
  backant init <name> --template saas --link   Create & link a SaaS starter backend
  cd <name>                                    Enter the new project directory
  backant login                                Sign in to Backant Cloud
  backant skill sync --global                  Connect Claude Code / Cursor / Antigravity
  backant dev                                  Watch, validate & auto-push to dev
  backant push --env prod                      Deploy to production

Target selection:
  Cloud / production is the default (https://api.backant.app).
  Use --staging only when you need an isolated stack.
  --local is optional for a Mac BE. --env selects dev/staging/prod
  on that target; it does not select Cloud vs staging.

Run "backant <command> --help" for command-specific options and examples.
`);

program.addCommand(initCommand);
program.addCommand(devCommand);
program.addCommand(validateCommand);
program.addCommand(snapshotCommand);
program.addCommand(loginCommandDefinition);
program.addCommand(pushCommandDefinition);
program.addCommand(pullCommandDefinition);
program.addCommand(formatCommandDefinition);
program.addCommand(dataExplorationCommand);
program.addCommand(liveDataCommand);
program.addCommand(logsCommand);
program.addCommand(applicationAuthCommand);
program.addCommand(secretsCommand);
program.addCommand(skillCommand);
program.addCommand(whoamiCommand);
program.addCommand(accountsCommand);
program.addCommand(overviewCommand);
program.addCommand(useCommand);
program.addCommand(projectsCommand);
program.addCommand(statusCommand);
program
  .command("types")
  .description("Generate .bestudio/backant.d.ts and tsconfig.json from project models and jobs")
  .action(() => {
    const res = generateProjectTypes(process.cwd());
    console.log(
      `✔ Generated ${path.relative(process.cwd(), res.dtsPath)} (${res.modelCount} model(s), ${res.jobCount} job(s))${res.tsconfigCreated ? " + tsconfig.json" : ""}`
    );
  });
program.addCommand(uiCommand);
program.addCommand(upgradeCommand);
program.addCommand(reportCommand);
program.addCommand(adminCommand);
program.addCommand(storageCommand);
program.addCommand(migrateCommand);
program.addCommand(mcpCommand);
program.addCommand(exportCommand);
program.addCommand(aiCommand());
program.addCommand(flowsCommand());

const SKIP_AUTO_SKILL_SYNC_COMMANDS = new Set([
  "mcp",
  "skill",
  "upgrade",
  "init",
  "validate",
]);

program.hook("preAction", (_thisCommand, actionCommand) => {
  if (
    process.env.BACKANT_NO_AUTO_SKILL_SYNC === "1" ||
    process.argv.includes("--json") ||
    SKIP_AUTO_SKILL_SYNC_COMMANDS.has(actionCommand.name())
  ) {
    return;
  }
  try {
    const synced = autoSyncOutdatedProjectSkills(process.cwd());
    if (synced) {
      process.stderr.write(
        `ℹ Synced project Backant skills (${synced.fromVersions.join(", ")} → ${synced.toVersion}).\n`
      );
    }
  } catch {
    // Auto-sync must never block CLI command execution.
  }
});

await program.parseAsync(process.argv).catch((error) => {
  if (error && typeof error === "object" && "exitCode" in error) {
    process.exit(Number((error as { exitCode?: number }).exitCode ?? 1));
  }
  return handleFatalCliCrash(error);
});
