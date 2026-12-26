import { Command } from "commander";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import {
  getGlobalSkillStatus,
  installGlobalSkills,
  installProjectSkills,
} from "../utils/skill-installer.js";

const skillDirPrimary = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../skills/backant"
);
const skillDirectory = fs.existsSync(skillDirPrimary)
  ? skillDirPrimary
  : path.join(path.dirname(fileURLToPath(import.meta.url)), "../../../skills/backant");

const skillDocuments: Record<string, string> = {
  main: "SKILL.md",
  "project-definitions": path.join("references", "project-definitions.md"),
  "auth-and-email": path.join("references", "auth-and-email.md"),
  storage: path.join("references", "storage.md"),
  sdks: path.join("references", "sdks.md"),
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

function runSkillSync(options: { global?: boolean; force?: boolean; json?: boolean }) {
  try {
    if (options.global) {
      const result = installGlobalSkills(os.homedir(), { force: options.force });
      if (options.json) {
        console.log(
          JSON.stringify(
            {
              success: true,
              scope: "global",
              cliVersion: result.cliVersion,
              created: result.created,
              updated: result.updated,
              unchanged: result.unchanged,
              skipped: result.skipped,
              agents: result.agents,
            },
            null,
            2
          )
        );
        return;
      }

      if (result.created.length) console.log(`✔ Installed global skill: ${result.created.join(", ")}`);
      if (result.updated.length) console.log(`✔ Updated global skill: ${result.updated.join(", ")}`);
      if (result.unchanged.length) console.log(`✔ Already current: ${result.unchanged.join(", ")}`);
      for (const skipped of result.skipped) {
        console.warn(`⚠ Skipped ${skipped}. Use "backant skill sync --global --force" to overwrite.`);
      }
      console.log(
        `✔ Connected ${result.agents.filter((a) => a.installed).length}/${result.agents.length} AI coding agents (Claude Code, Cursor, Antigravity, Codex).`
      );
      return;
    }

    const result = installProjectSkills(process.cwd(), { force: options.force });
    if (options.json) {
      console.log(
        JSON.stringify(
          {
            success: true,
            scope: "project",
            created: result.created,
            updated: result.updated,
            unchanged: result.unchanged,
            skipped: result.skipped,
          },
          null,
          2
        )
      );
      return;
    }

    if (result.created.length) console.log(`✔ Created: ${result.created.join(", ")}`);
    if (result.updated.length) console.log(`✔ Updated: ${result.updated.join(", ")}`);
    if (result.unchanged.length) console.log(`✔ Already current: ${result.unchanged.join(", ")}`);
    for (const skipped of result.skipped) {
      console.warn(`⚠ Skipped ${skipped}. Use "backant skill sync --force" to replace an existing regular file.`);
    }
    if (!result.created.length && !result.updated.length && !result.unchanged.length && !result.skipped.length) {
      console.log("✔ No project skill files found to sync.");
    }
  } catch (error) {
    const message = (error as Error).message || "Could not sync skills";
    if (options.json) {
      console.log(JSON.stringify({ success: false, error: message }));
    } else {
      console.error(`✖ ${message}`);
    }
    process.exitCode = 1;
  }
}

const showCommand = new Command("show")
  .description("Print a bundled Backant agent skill document")
  .option("--ref <name>", "Skill document to print (project-definitions, auth-and-email, storage, sdks)")
  .action((options: { ref?: string }) => {
    try {
      process.stdout.write(readSkillDocument(options.ref ?? "main"));
    } catch (error) {
      console.error(`✖ ${(error as Error).message || "Could not read skill document"}`);
      process.exitCode = 1;
    }
  });

const syncCommand = new Command("sync")
  .description("Install or update Backant agent skills (project-local by default, or --global for all AI agents)")
  .option("-g, --global", "Install globally for Claude Code, Cursor, Antigravity, and Codex/Shared Agents")
  .option("--force", "Replace existing skill files, including user-modified files")
  .option("--json", "Output structured JSON")
  .action((options: { global?: boolean; force?: boolean; json?: boolean }) => {
    runSkillSync(options);
  });

const installCommand = new Command("install")
  .description("Install Backant agent skills (defaults to --global unless --project is passed)")
  .option("-g, --global", "Install globally for Claude Code, Cursor, Antigravity, and Codex/Shared Agents")
  .option("-p, --project", "Install into the current project directory only")
  .option("--force", "Replace existing skill files, including user-modified files")
  .option("--json", "Output structured JSON")
  .action((options: { global?: boolean; project?: boolean; force?: boolean; json?: boolean }) => {
    const useGlobal = options.project ? false : true;
    runSkillSync({ global: useGlobal, force: options.force, json: options.json });
  });

const statusCommand = new Command("status")
  .description("Show global AI agent skill connection status (Claude Code, Cursor, Antigravity, Codex)")
  .option("--json", "Output structured JSON")
  .action((options: { json?: boolean }) => {
    try {
      const summary = getGlobalSkillStatus(os.homedir());
      if (options.json) {
        console.log(JSON.stringify(summary, null, 2));
        return;
      }

      console.log(
        `Backant Global AI Agent Skills (CLI v${summary.cliVersion}): ${summary.installedCount}/${summary.totalCount} connected`
      );
      for (const agent of summary.agents) {
        const badge = !agent.installed
          ? "✖ Not installed"
          : agent.upToDate
            ? `✔ Connected (v${agent.version})`
            : agent.modified
              ? "⚠ Custom modified"
              : `⚠ Outdated (v${agent.version ?? "?"} → v${summary.cliVersion})`;
        console.log(`  ${agent.name.padEnd(22)} ${badge}  (${agent.path})`);
      }
      if (!summary.allCurrent) {
        console.log("\nRun `backant skill sync --global` to connect/update all AI coding agents.");
      }
    } catch (error) {
      const message = (error as Error).message || "Could not check skill status";
      if (options.json) {
        console.log(JSON.stringify({ success: false, error: message }));
      } else {
        console.error(`✖ ${message}`);
      }
      process.exitCode = 1;
    }
  });

export const skillCommand = new Command("skill")
  .description("Manage bundled Backant AI agent skills (project-local and global)")
  .addCommand(showCommand)
  .addCommand(syncCommand)
  .addCommand(installCommand)
  .addCommand(statusCommand);
