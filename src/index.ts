import { Command } from "commander";
import path from "path";
import { getCliVersion } from "./utils/package-info.js";
import { initUpdateNotifier } from "./utils/update-notifier.js";
import {
  DEFAULT_API_URL,
  LOCAL_API_URL,
  STAGING_API_URL,
  type ConnectionTarget,
} from "./utils/connection.js";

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
      const [{ getActiveAccount, getValidSecretForAccount }, { reportCliCrash }] = await Promise.all([
        import("./utils/accounts-store.js"),
        import("./utils/error-reporter.js"),
      ]);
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

type CommandLoader = () => Promise<Command | Command[]>;

const COMMAND_LOADERS: Record<string, CommandLoader> = {
  init: async () => (await import("./commands/init.js")).initCommand,
  dev: async () => (await import("./commands/dev.js")).devCommand,
  validate: async () => (await import("./commands/validate.js")).validateCommand,
  snapshot: async () => (await import("./commands/snapshot.js")).snapshotCommand,
  login: async () => (await import("./commands/login.js")).loginCommandDefinition,
  push: async () => (await import("./commands/push.js")).pushCommandDefinition,
  pull: async () => (await import("./commands/pull.js")).pullCommandDefinition,
  format: async () => (await import("./commands/format.js")).formatCommandDefinition,
  inspect: async () => (await import("./commands/data-exploration.js")).dataExplorationCommand,
  data: async () => (await import("./commands/data-exploration.js")).liveDataCommand,
  logs: async () => (await import("./commands/logs.js")).logsCommand,
  auth: async () => (await import("./commands/application-auth.js")).applicationAuthCommand,
  secrets: async () => (await import("./commands/secrets.js")).secretsCommand,
  skill: async () => (await import("./commands/skill.js")).skillCommand,
  whoami: async () => (await import("./commands/whoami.js")).whoamiCommand,
  accounts: async () => (await import("./commands/accounts.js")).accountsCommand,
  overview: async () => (await import("./commands/overview.js")).overviewCommand,
  use: async () => (await import("./commands/use.js")).useCommand,
  projects: async () => (await import("./commands/projects.js")).projectsCommand,
  status: async () => (await import("./commands/status.js")).statusCommand,
  types: async () =>
    new Command("types")
      .description("Generate .bestudio/backant.d.ts and tsconfig.json from project models and jobs")
      .action(async () => {
        const { generateProjectTypes } = await import("./lib/typegen.js");
        const res = generateProjectTypes(process.cwd());
        console.log(
          `✔ Generated ${path.relative(process.cwd(), res.dtsPath)} (${res.modelCount} model(s), ${res.jobCount} job(s))${res.tsconfigCreated ? " + tsconfig.json" : ""}`
        );
      }),
  ui: async () => (await import("./commands/ui.js")).uiCommand,
  upgrade: async () => (await import("./commands/upgrade.js")).upgradeCommand,
  report: async () => (await import("./commands/report.js")).reportCommand,
  admin: async () => (await import("./commands/admin.js")).adminCommand,
  storage: async () => (await import("./commands/storage.js")).storageCommand,
  migrate: async () => (await import("./commands/migrate.js")).migrateCommand,
  mcp: async () => (await import("./commands/mcp.js")).mcpCommand,
  export: async () => (await import("./commands/export.js")).exportCommand,
  ai: async () => (await import("./commands/ai.js")).aiCommand(),
  flows: async () => (await import("./commands/flows.js")).flowsCommand(),
};

function addLoadedCommand(loaded: Command | Command[]): void {
  if (Array.isArray(loaded)) {
    for (const cmd of loaded) program.addCommand(cmd);
  } else {
    program.addCommand(loaded);
  }
}

async function registerCommandsForArgv(argv: string[]): Promise<void> {
  const firstArg = argv[2];
  if (firstArg === "--version" || firstArg === "-V") {
    return;
  }
  if (firstArg && !firstArg.startsWith("-") && Object.prototype.hasOwnProperty.call(COMMAND_LOADERS, firstArg)) {
    const loaded = await COMMAND_LOADERS[firstArg]();
    addLoadedCommand(loaded);
    return;
  }
  const all = await Promise.all(Object.values(COMMAND_LOADERS).map((load) => load()));
  for (const loaded of all) {
    addLoadedCommand(loaded);
  }
}

await registerCommandsForArgv(process.argv);

const SKIP_AUTO_SKILL_SYNC_COMMANDS = new Set([
  "mcp",
  "skill",
  "upgrade",
  "init",
  "validate",
]);

program.hook("preAction", async (_thisCommand, actionCommand) => {
  if (
    process.env.BACKANT_NO_AUTO_SKILL_SYNC === "1" ||
    process.argv.includes("--json") ||
    SKIP_AUTO_SKILL_SYNC_COMMANDS.has(actionCommand.name())
  ) {
    return;
  }
  try {
    const { autoSyncOutdatedProjectSkills } = await import("./utils/skill-installer.js");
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
