import { Command } from "commander";
import { initCommand } from "./commands/init.js";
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
import { statusCommand } from "./commands/status.js";
import { uiCommand } from "./commands/ui.js";
import { upgradeCommand } from "./commands/upgrade.js";
import { accountsCommand } from "./commands/accounts.js";
import { overviewCommand } from "./commands/overview.js";
import { projectsCommand } from "./commands/projects.js";
import { getCliVersion } from "./utils/package-info.js";
import { initUpdateNotifier } from "./utils/update-notifier.js";

const cliVersion = getCliVersion();
initUpdateNotifier(cliVersion);

const program = new Command();

program
  .name("backant")
  .description("Backant CLI")
  .version(cliVersion)
  .showHelpAfterError()
  .addHelpText("after", `
Common workflow:
  backant init <name>              Create a project scaffold
  cd <name>                        Enter the new project directory
  backant login                    Sign in to Cloud (production)
  backant validate                 Check the current project
  backant push --env prod          Push to production

Target selection:
  Cloud / production is the default (https://api.backant.app).
  Use --staging only when you need an isolated stack.
  --local is optional for a Mac BE. --env selects dev/staging/prod
  on that target; it does not select Cloud vs staging.

Run "backant <command> --help" for command-specific options and examples.
`);

program.addCommand(initCommand);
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
program.addCommand(projectsCommand);
program.addCommand(statusCommand);
program.addCommand(uiCommand);
program.addCommand(upgradeCommand);

program.parse(process.argv);

