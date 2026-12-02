import { Command } from "commander";
import fs from "fs";
import path from "path";
import { installProjectSkills } from "../utils/skill-installer.js";
import { registerLocalProject } from "../utils/project-registry.js";

export const BACKANT_AGENTS_START = "<!-- BEGIN BACKANT INSTRUCTIONS -->";
export const BACKANT_AGENTS_END = "<!-- END BACKANT INSTRUCTIONS -->";

const BACKANT_AGENTS_SECTION = `${BACKANT_AGENTS_START}
## Backant project guidance

- Inspect bestudio.config.json and the existing project files before making changes.
- Use the installed Backant skill in .agents/skills/bestudio/ or .claude/skills/bestudio/ when available; rely on CLI help and validate for the installed version's actual behavior.
- Follow the project's existing Backant file structure and supported definitions.
- Run backant validate after changing project definitions.
- Check the target before pushing: Cloud is the default; prefer --staging for day-to-day work. --env selects the environment on that target.
- Use backant <command> --help to check current CLI commands and options.
${BACKANT_AGENTS_END}\n`;

function writeFileIfMissing(filePath: string, contents: string): void {
  if (!fs.existsSync(filePath)) {
    fs.writeFileSync(filePath, contents, { flag: "wx" });
  }
}

function ensureBackantAgentsSection(agentsPath: string): boolean {
  if (!fs.existsSync(agentsPath)) {
    fs.writeFileSync(agentsPath, BACKANT_AGENTS_SECTION, { flag: "wx" });
    return true;
  }

  const stat = fs.lstatSync(agentsPath);
  if (!stat.isFile()) {
    throw new Error("AGENTS.md exists but is not a regular file; refusing to modify it.");
  }

  const existing = fs.readFileSync(agentsPath, "utf8");
  const hasStart = existing.includes(BACKANT_AGENTS_START);
  const hasEnd = existing.includes(BACKANT_AGENTS_END);

  if (hasStart && hasEnd) return false;
  if (hasStart || hasEnd) {
    throw new Error("AGENTS.md contains an incomplete Backant instruction section; refusing to modify it.");
  }

  const newline = existing.includes("\r\n") ? "\r\n" : "\n";
  const separator = existing.length === 0 ? "" : existing.endsWith("\n") ? newline : `${newline}${newline}`;
  const section = BACKANT_AGENTS_SECTION.replace(/\n/g, newline);
  fs.writeFileSync(agentsPath, `${existing}${separator}${section}`);
  return true;
}

export function initializeProject(name: string, workingDirectory: string = process.cwd()): string {
  const target = path.resolve(workingDirectory, name);

  if (fs.existsSync(target) && !fs.statSync(target).isDirectory()) {
    throw new Error(`Project path exists and is not a directory: ${target}`);
  }

  fs.mkdirSync(target, { recursive: true });

  writeFileIfMissing(
    path.join(target, "bestudio.config.json"),
    JSON.stringify(
      {
        name,
        version: "0.1.0",
        schemaVersion: 1,
        autoFormat: true,
      },
      null,
      2
    )
  );

  // Create default route scaffold without replacing files in an existing project.
  const helloRouteDir = path.join(target, "routes", "hello");
  fs.mkdirSync(helloRouteDir, { recursive: true });

  writeFileIfMissing(
    path.join(helloRouteDir, "route.json"),
    JSON.stringify(
      {
        method: "GET",
        path: "/hello",
        action: "./action.ts",
      },
      null,
      2
    )
  );

  writeFileIfMissing(
    path.join(helloRouteDir, "action.ts"),
    `export default async function (req, res) {
  res.json({ hello: "world" });
}
`
  );

  // Create optional directories when they do not already exist.
  const optionalDirs = ["jobs", "services", "assets", "models"];
  for (const dir of optionalDirs) {
    fs.mkdirSync(path.join(target, dir), { recursive: true });
  }

  ensureBackantAgentsSection(path.join(target, "AGENTS.md"));
  installProjectSkills(target, { onlyCreateMissing: true });

  return target;
}

export const initCommand = new Command("init")
  .description("Create a new BE Studio project scaffold")
  .argument("<name>", "project name")
  .addHelpText("after", `
Example:
  backant init my-backend
`)
  .action((name: string) => {
    try {
      const createdPath = initializeProject(name);
      try {
        registerLocalProject(createdPath);
      } catch {
        // Registry tracking is best-effort.
      }
      console.log(`✔ BE Studio project initialized`);
      console.log(`✔ Default route ensured: GET /hello`);
      console.log(`✔ Backant agent instructions ensured: AGENTS.md`);
      console.log(`✔ Backant agent skill ensured: .agents/skills/bestudio and .claude/skills/bestudio`);
    } catch (error) {
      console.error(`✖ ${(error as Error).message || "Project initialization failed"}`);
      process.exitCode = 1;
    }
  });
