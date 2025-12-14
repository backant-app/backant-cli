import { Command } from "commander";
import fs from "fs";
import path from "path";

export const initCommand = new Command("init")
  .argument("<name>", "project name")
  .action((name: string) => {
    const target = path.resolve(process.cwd(), name);

    if (fs.existsSync(target)) {
      console.error("Folder already exists");
      process.exit(1);
    }

    fs.mkdirSync(target, { recursive: true });

    fs.writeFileSync(
      path.join(target, "bestudio.config.json"),
      JSON.stringify(
        {
          name,
          version: "0.1.0",
          schemaVersion: 1,
        },
        null,
        2
      )
    );

    console.log(`✔ Project created: ${name}`);
  });
