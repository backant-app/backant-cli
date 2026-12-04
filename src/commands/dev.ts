import { Command } from "commander";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { addTargetOptions, type ConnectionOptions } from "../utils/connection.js";
import { PROJECT_CONFIG_FILENAMES, resolveProjectConfigPath } from "../utils/project-config.js";
import { validateProject } from "./validate.js";

interface DevOptions extends ConnectionOptions {
  env?: string;
  account?: string;
  force?: boolean;
  debounce?: string;
}

const WATCH_ROOTS = [
  "routes",
  "models",
  "flows",
  "jobs",
  "services",
  "assets",
  ...PROJECT_CONFIG_FILENAMES,
  "application-auth.json",
];

function resolveCliEntry(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, "../../bin/backant.js");
}

function buildPushArgs(options: DevOptions): string[] {
  const args = ["push", "--env", options.env || "dev"];
  if (options.staging) args.push("--staging");
  if (options.local) args.push("--local");
  if (options.url) args.push("--url", options.url);
  if (options.account) args.push("--account", options.account);
  if (options.token) args.push("--token", options.token);
  if (options.force) args.push("--force");
  return args;
}

function runValidateAndPush(projectRoot: string, options: DevOptions): void {
  const stamp = new Date().toLocaleTimeString();
  console.log(`\n[${stamp}] Validating project...`);

  const validation = validateProject(projectRoot);
  if (!validation.valid) {
    console.error(`✖ Validation failed (${validation.errors.length} error(s)):`);
    for (const err of validation.errors) {
      console.error(`  • ${err}`);
    }
    console.log("  Fix the errors above and save — backant dev will retry automatically.");
    return;
  }

  console.log(`✔ Validation passed. Pushing to --env ${options.env || "dev"}...`);
  const cliBin = resolveCliEntry();
  const res = spawnSync(process.execPath, [cliBin, ...buildPushArgs(options)], {
    cwd: projectRoot,
    stdio: "inherit",
  });

  if (res.status === 0) {
    console.log(`[${new Date().toLocaleTimeString()}] ✔ Watching for changes... (Ctrl+C to stop)`);
  } else {
    console.error(
      `[${new Date().toLocaleTimeString()}] ✖ Push exited with code ${res.status ?? 1}. Waiting for next file change...`
    );
  }
}

export const devCommand = addTargetOptions(
  new Command("dev")
    .description("Watch project files, auto-validate, and push to dev on save")
    .option("--env <env>", "Target environment (default: dev)", "dev")
    .option("--account <account>", "Account ID, label, or email")
    .option("--token <token>", "Access token for push")
    .option("--force", "Bypass canonical format check during push")
    .option("--debounce <ms>", "Debounce delay in milliseconds", "450")
)
  .addHelpText(
    "after",
    `
Examples:
  backant dev
  backant dev --staging
  backant dev --env dev
`
  )
  .action((options: DevOptions) => {
    const projectRoot = process.cwd();
    const configPath = resolveProjectConfigPath(projectRoot);
    if (!fs.existsSync(configPath)) {
      console.error(
        "✖ backant.config.json (or bestudio.config.json) not found in current directory. Run `backant init <name>` or `cd` into a Backant project."
      );
      process.exitCode = 1;
      return;
    }

    const env = options.env || "dev";
    if (env === "prod") {
      console.error(
        "✖ Refusing to run watch-mode `backant dev` directly against --env prod. Use `backant push --env prod` explicitly."
      );
      process.exitCode = 1;
      return;
    }

    const debounceMs = Math.max(150, Number(options.debounce) || 450);
    console.log(`🚀 Backant Dev Mode — watching ${projectRoot} (env: ${env})`);

    // Initial validate & push
    runValidateAndPush(projectRoot, options);

    const watchers: fs.FSWatcher[] = [];
    let timer: NodeJS.Timeout | null = null;
    let running = false;
    let pending = false;

    const triggerSync = (changedPath: string) => {
      if (
        changedPath.includes("node_modules") ||
        changedPath.includes(".git") ||
        changedPath.includes(".be-studio") ||
        changedPath.includes(".backant")
      ) {
        return;
      }

      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        if (running) {
          pending = true;
          return;
        }
        running = true;
        try {
          console.log(`\n↻ Change detected: ${changedPath}`);
          runValidateAndPush(projectRoot, options);
        } finally {
          running = false;
          if (pending) {
            pending = false;
            triggerSync("queued changes");
          }
        }
      }, debounceMs);
    };

    for (const rel of WATCH_ROOTS) {
      const abs = path.join(projectRoot, rel);
      if (!fs.existsSync(abs)) continue;
      try {
        const stat = fs.statSync(abs);
        const watcher = fs.watch(
          abs,
          { recursive: stat.isDirectory() },
          (_eventType, filename) => {
            const label = filename ? path.join(rel, String(filename)) : rel;
            triggerSync(label);
          }
        );
        watchers.push(watcher);
      } catch {
        // Fallback silently for platforms without recursive fs.watch on a specific target
      }
    }

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      for (const w of watchers) {
        try {
          w.close();
        } catch {
          // ignore
        }
      }
      console.log("\nStopped Backant dev watcher.");
      process.exit(0);
    };

    process.on("SIGINT", cleanup);
    process.on("SIGTERM", cleanup);
  });
