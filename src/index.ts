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
import { getCliVersion } from "./utils/package-info.js";

const program = new Command();

program
  .name("bestudio")
  .description("BE Studio CLI")
  .version(getCliVersion())
  .showHelpAfterError()
  .addHelpText("after", `
Common workflow:
  bestudio init <name>             Create a project scaffold
  cd <name>                        Enter the new project directory
  bestudio login                   Sign in to BE Studio Cloud
  bestudio validate                Check the current project
  bestudio push --env dev          Push to Cloud's dev environment

Target selection:
  Cloud is the default target. Use --local on supported commands to target
  a local BE Studio instance (http://localhost:3000). --env selects the
  environment on that target; it does not select Cloud or local.

Run "bestudio <command> --help" for command-specific options and examples.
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

program.parse(process.argv);

