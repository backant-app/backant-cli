import { Command } from "commander";
import { initCommand } from "./commands/init.js";

const program = new Command();

program
  .name("bestudio")
  .description("BE Studio CLI")
  .version("0.1.0");

program.addCommand(initCommand);

program.parse(process.argv);

