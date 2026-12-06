import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import type { VerificationCheck, VerificationReport } from "./types.js";

function walkSourceFiles(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkSourceFiles(full, out);
    } else if (entry.name.endsWith(".ts") || entry.name === "package.json") {
      out.push(full);
    }
  }
  return out;
}

export function countBackantDependencies(outDir: string): number {
  let count = 0;
  const pkgPath = path.join(outDir, "package.json");
  if (fs.existsSync(pkgPath)) {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
    const allDeps = {
      ...(pkg.dependencies || {}),
      ...(pkg.devDependencies || {}),
    };
    for (const dep of Object.keys(allDeps)) {
      if (dep.startsWith("@backant-app/") || dep === "backant-cli") {
        count++;
      }
    }
  }

  for (const file of walkSourceFiles(path.join(outDir, "src"))) {
    const content = fs.readFileSync(file, "utf8");
    if (/@backant-app\/|from\s+['"]backant-cli['"]/.test(content)) {
      count++;
    }
  }
  return count;
}

function runCommandSync(cwd: string, cmd: string, args: string[]): { ok: boolean; output: string } {
  const res = spawnSync(cmd, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const output = `${res.stdout || ""}${res.stderr || ""}`.trim();
  return { ok: res.status === 0, output };
}

/**
 * Single bounded deterministic repair pass on generated output ONLY
 * (never modifies the original Backant source project).
 * Handles known TS strictness patterns in exported user actions/jobs.
 */
function attemptDeterministicRepair(outDir: string, buildOutput: string): boolean {
  let repaired = false;
  if (/TS7006|implicitly has an 'any' type/.test(buildOutput)) {
    for (const sub of ["actions", "jobs"]) {
      const dir = path.join(outDir, "src", sub);
      if (!fs.existsSync(dir)) continue;
      for (const name of fs.readdirSync(dir)) {
        if (!name.endsWith(".ts")) continue;
        const filePath = path.join(dir, name);
        const raw = fs.readFileSync(filePath, "utf8");
        const next = raw.replace(
          /export\s+default\s+async\s+function(\s+[a-zA-Z0-9_$]*)?\s*\(\s*ctx\s*\)/,
          "export default async function$1 (ctx: any)"
        );
        if (next !== raw) {
          fs.writeFileSync(filePath, next, "utf8");
          repaired = true;
        }
      }
    }
  }
  return repaired;
}

export function verifyStandaloneExport(
  outDir: string,
  options: { skipInstall?: boolean } = {}
): VerificationReport {
  const checks: VerificationCheck[] = [];
  let repairAttempted = false;
  let repairApplied = false;
  let buildErrors = 0;

  const backantDeps = countBackantDependencies(outDir);
  checks.push({
    name: "Dependency isolation",
    status: backantDeps === 0 ? "passed" : "failed",
    detail:
      backantDeps === 0
        ? "0 Backant runtime dependencies detected"
        : `${backantDeps} Backant dependency reference(s) found`,
  });

  if (options.skipInstall) {
    checks.push(
      { name: "npm install", status: "skipped", detail: "Skipped via --skip-install" },
      { name: "TypeScript compilation", status: "skipped", detail: "Skipped via --skip-install" },
      { name: "Behavioral smoke tests", status: "skipped", detail: "Skipped via --skip-install" }
    );
    return {
      verified: backantDeps === 0,
      repairAttempted,
      repairApplied,
      backantDependencies: backantDeps,
      buildErrors: 0,
      checks,
    };
  }

  const install = runCommandSync(outDir, "npm", ["install", "--no-audit", "--no-fund"]);
  checks.push({
    name: "npm install",
    status: install.ok ? "passed" : "failed",
    detail: install.ok ? "Dependencies installed cleanly" : install.output.slice(0, 400),
  });

  if (!install.ok) {
    checks.push(
      { name: "TypeScript compilation", status: "skipped", detail: "Not run because npm install failed" },
      { name: "Behavioral smoke tests", status: "skipped", detail: "Not run because npm install failed" }
    );
    return {
      verified: false,
      repairAttempted,
      repairApplied,
      backantDependencies: backantDeps,
      buildErrors: 1,
      checks,
    };
  }

  let build = runCommandSync(outDir, "npm", ["run", "build"]);
  if (!build.ok) {
    repairAttempted = true;
    repairApplied = attemptDeterministicRepair(outDir, build.output);
    if (repairApplied) {
      build = runCommandSync(outDir, "npm", ["run", "build"]);
    }
  }

  if (!build.ok) {
    const errMatches = build.output.match(/error TS\d+:/g);
    buildErrors = errMatches ? errMatches.length : 1;
  }

  checks.push({
    name: "TypeScript compilation",
    status: build.ok ? "passed" : "failed",
    detail: build.ok
      ? repairApplied
        ? "Compiled cleanly after 1 deterministic repair pass"
        : "0 TypeScript errors"
      : build.output.slice(0, 500),
  });

  if (!build.ok) {
    checks.push({
      name: "Behavioral smoke tests",
      status: "skipped",
      detail: "Not run because TypeScript compilation failed",
    });
    return {
      verified: false,
      repairAttempted,
      repairApplied,
      backantDependencies: backantDeps,
      buildErrors,
      checks,
    };
  }

  const smoke = runCommandSync(outDir, "npm", ["test"]);
  checks.push({
    name: "Behavioral smoke tests",
    status: smoke.ok ? "passed" : "failed",
    detail: smoke.ok ? "All generated behavioral tests passed" : smoke.output.slice(0, 500),
  });

  const verified = checks.every((c) => c.status === "passed");
  return {
    verified,
    repairAttempted,
    repairApplied,
    backantDependencies: backantDeps,
    buildErrors,
    checks,
  };
}
