import { Command } from "commander";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  discoverBackantProjectsInDir,
  loadRegisteredProjects,
  readLocalProjectSummary,
  unregisterLocalProject,
} from "../utils/project-registry.js";

function expandHome(inputPath: string): string {
  if (inputPath === "~") return os.homedir();
  if (inputPath.startsWith("~/")) {
    return path.join(os.homedir(), inputPath.slice(2));
  }
  return inputPath;
}

export const projectsCommand = new Command("projects").description(
  "Manage the local Backant project registry (list, scan, remove)"
);

projectsCommand.addCommand(
  new Command("list")
    .description("List registered local Backant projects")
    .option("--json", "Output structured JSON")
    .action((options: { json?: boolean }) => {
      const projects = loadRegisteredProjects()
        .map((p) => readLocalProjectSummary(p.path))
        .filter((p): p is NonNullable<typeof p> => Boolean(p));

      if (options.json) {
        console.log(JSON.stringify({ projects }, null, 2));
        return;
      }

      if (!projects.length) {
        console.log("No local Backant projects registered. Run `backant projects scan <dir>`.");
        return;
      }
      for (const p of projects) {
        const targets = p.targets
          .map((t) => `${t.target}:${t.serverId || "unlinked"}`)
          .join(", ");
        console.log(`• ${p.name} (${p.path})${targets ? ` — ${targets}` : ""}`);
      }
    })
);

projectsCommand.addCommand(
  new Command("scan")
    .description("Scan a directory for Backant projects and register them")
    .argument("<dir>", "Directory to scan")
    .option("--depth <n>", "Maximum directory depth", "4")
    .option("--json", "Output structured JSON")
    .action((dir: string, options: { depth?: string; json?: boolean }) => {
      const resolved = path.resolve(expandHome(dir));
      if (!fs.existsSync(resolved)) {
        if (options.json) {
          console.log(JSON.stringify({ success: false, error: `Path not found: ${resolved}` }));
        } else {
          console.error(`✖ Path not found: ${resolved}`);
        }
        process.exit(1);
      }

      const found = discoverBackantProjectsInDir(
        resolved,
        Number(options.depth) || 4
      );

      if (options.json) {
        console.log(
          JSON.stringify({ success: true, count: found.length, projects: found }, null, 2)
        );
        return;
      }
      console.log(`✔ Registered ${found.length} Backant project(s) from ${resolved}`);
    })
);

projectsCommand.addCommand(
  new Command("remove")
    .description("Remove a project from the local registry (does not delete files)")
    .argument("<path>", "Project directory path")
    .option("--json", "Output structured JSON")
    .action((projectPath: string, options: { json?: boolean }) => {
      const resolved = path.resolve(expandHome(projectPath));
      const removed = unregisterLocalProject(resolved);
      if (options.json) {
        console.log(JSON.stringify({ success: true, removed }, null, 2));
        return;
      }
      console.log(
        removed
          ? `✔ Removed ${resolved} from Backant project registry`
          : `ℹ Project not found in registry: ${resolved}`
      );
    })
);
