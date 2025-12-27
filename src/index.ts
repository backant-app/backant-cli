import { Command } from "commander";
import { initCommand } from "./commands/init.js";
import { validateCommand } from "./commands/validate.js";
import { snapshotCommand } from "./commands/snapshot.js";
import { loginCommandDefinition } from "./commands/login.js";
import { pushCommandDefinition } from "./commands/push.js";
import { pullCommandDefinition } from "./commands/pull.js";
import { formatCommandDefinition } from "./commands/format.js";

const program = new Command();

program
  .name("bestudio")
  .description("BE Studio CLI")
  .version("0.1.0");

program.addCommand(initCommand);
program.addCommand(validateCommand);
program.addCommand(snapshotCommand);
program.addCommand(loginCommandDefinition);
program.addCommand(pushCommandDefinition);
program.addCommand(pullCommandDefinition);
program.addCommand(formatCommandDefinition);

program.parse(process.argv);

