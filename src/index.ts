import { Command } from "commander";
import { initCommand } from "./commands/init.js";
import { validateCommand } from "./commands/validate.js";
import { snapshotCommand } from "./commands/snapshot.js";
import { loginCommandDefinition } from "./commands/login.js";

const program = new Command();

program
  .name("bestudio")
  .description("BE Studio CLI")
  .version("0.1.0");

program.addCommand(initCommand);
program.addCommand(validateCommand);
program.addCommand(snapshotCommand);
program.addCommand(loginCommandDefinition);

program.parse(process.argv);

