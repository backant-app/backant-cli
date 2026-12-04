import { Command } from "commander";
import path from "node:path";
import { setProjectActiveSelection } from "../utils/project-registry.js";
import type { ConnectionTarget } from "../utils/connection.js";

function normalizeTargetArg(raw: string): ConnectionTarget {
  const val = raw.trim().toLowerCase();
  if (val === "cloud" || val === "prod" || val === "production") return "cloud";
  if (val === "staging" || val === "stage") return "staging";
  if (val === "local") return "local";
  throw new Error(`Invalid target "${raw}". Expected one of: cloud, staging, local`);
}

export const useCommand = new Command("use")
  .description("Set the active target (cloud, staging, local) and environment for a Backant project")
  .argument("<target>", "Target stack: cloud (or prod), staging, local")
  .option("--env <environment>", "Environment: dev, staging, prod")
  .option("--path <dir>", "Project directory (defaults to current working directory)")
  .option("--json", "Output JSON")
  .action((rawTarget: string, options: { env?: string; path?: string; json?: boolean }) => {
    try {
      const target = normalizeTargetArg(rawTarget);
      const env = options.env?.trim().toLowerCase();
      if (env && !["dev", "staging", "prod"].includes(env)) {
        throw new Error(`Invalid environment "${options.env}". Expected dev, staging, or prod.`);
      }
      const projectDir = path.resolve(options.path || process.cwd());
      const entry = setProjectActiveSelection(projectDir, target, env);
      const effectiveEnv = entry.activeEnv || (target === "cloud" ? "dev" : "dev");
      if (options.json) {
        console.log(
          JSON.stringify(
            {
              ok: true,
              path: entry.path,
              activeTarget: entry.activeTarget,
              activeEnv: effectiveEnv,
            },
            null,
            2
          )
        );
      } else {
        const label = target === "cloud" ? "Cloud" : target === "staging" ? "Staging" : "Local";
        console.log(`✔ Active target for ${entry.name}: ${label} (${effectiveEnv})`);
      }
    } catch (error: any) {
      console.error("✖ " + (error?.message || "Failed to set active target"));
      process.exitCode = 1;
    }
  });
