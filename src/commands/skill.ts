import { Command } from "commander";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { installProjectSkills } from "../utils/skill-installer.js";

const skillDirectory = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../skills/bestudio"
);

const skillDocuments: Record<string, string> = {
  main: "SKILL.md",
  "project-definitions": path.join("references", "project-definitions.md"),
};

export function readSkillDocument(reference: string = "main"): string {
  const documentPath = skillDocuments[reference];
  if (!documentPath) {
    throw new Error(
      `Unknown skill reference "${reference}". Available references: ${Object.keys(skillDocuments).join(", ")}`
    );
  }

  return fs.readFileSync(path.join(skillDirectory, documentPath), "utf8");
}

const showCommand = new Command("show")
  .description("Print a bundled Backant agent skill document")
  .option("--ref <name>", "Skill document to print (project-definitions)")
  .action((options: { ref?: string }) => {
    try {
      process.stdout.write(readSkillDocument(options.ref ?? "main"));
    } catch (error) {
      console.error(`✖ ${(error as Error).message || "Could not read skill document"}`);
      process.exitCode = 1;
    }
  });

const syncCommand = new Command("sync")
  .description("Install or update project-local Backant agent skills")
  .option("--force", "Replace existing skill files, including user-modified files")
  .action((options: { force?: boolean }) => {
    try {
      const result = installProjectSkills(process.cwd(), { force: options.force });
      if (result.created.length) console.log(`✔ Created: ${result.created.join(", ")}`);
      if (result.updated.length) console.log(`✔ Updated: ${result.updated.join(", ")}`);
      if (result.unchanged.length) console.log(`✔ Already current: ${result.unchanged.join(", ")}`);
      for (const skipped of result.skipped) {
        console.warn(`⚠ Skipped ${skipped}. Use "bestudio skill sync --force" to replace an existing regular file.`);
      }
      if (!result.created.length && !result.updated.length && !result.unchanged.length && !result.skipped.length) {
        console.log("✔ No project skill files found to sync.");
      }
    } catch (error) {
      console.error(`✖ ${(error as Error).message || "Could not sync project skills"}`);
      process.exitCode = 1;
    }
  });

export const skillCommand = new Command("skill")
  .description("Read bundled Backant agent skills")
  .addCommand(showCommand)
  .addCommand(syncCommand);
