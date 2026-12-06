import path from "node:path";
import { Command } from "commander";
import { validateProject } from "./validate.js";
import { generateSnapshot } from "./snapshot.js";
import { analyzeSnapshot, selectArchitecture } from "../exporter/analyzer.js";
import { compileStandaloneFiles, writeGeneratedFiles } from "../exporter/compiler.js";
import { verifyStandaloneExport } from "../exporter/verifier.js";
import type { ExportResult } from "../exporter/types.js";

export interface ExportCommandOptions {
  project?: string;
  out?: string;
  force?: boolean;
  skipInstall?: boolean;
  json?: boolean;
}

export function exportProject(
  projectRoot: string,
  options: ExportCommandOptions = {}
): ExportResult {
  const absProject = path.resolve(projectRoot);
  const outDir = path.resolve(options.out || path.join(absProject, "standalone"));

  const validation = validateProject(absProject, { skipTypeScript: true });
  if (!validation.valid) {
    const details = validation.errors.map((e) => `  - ${e.path}: ${e.message}`).join("\n");
    throw new Error(`Project validation failed before export:\n${details}`);
  }

  const snapshot = generateSnapshot(absProject);
  const analysis = analyzeSnapshot(snapshot);
  const architecture = selectArchitecture(analysis);

  if (analysis.blockers.length > 0) {
    const details = analysis.blockers
      .map((b) => `  - [${b.code}] ${b.path}: ${b.message}`)
      .join("\n");
    throw new Error(
      `Export stopped to prevent semantic/security loss:\n${details}`
    );
  }

  const files = compileStandaloneFiles(snapshot, analysis, architecture);
  const generatedFiles = writeGeneratedFiles(outDir, files, Boolean(options.force));
  const verification = verifyStandaloneExport(outDir, {
    skipInstall: Boolean(options.skipInstall),
  });

  return {
    success: verification.verified,
    outDir,
    analysis,
    architecture,
    generatedFiles,
    verification,
  };
}

function printHumanSummary(result: ExportResult): void {
  const { analysis, architecture, generatedFiles, verification } = result;
  console.log(`\nBackant Export — ${analysis.projectName}\n`);
  console.log("Analyzed project:");
  console.log(`  ✓ ${analysis.counts.models} model(s)`);
  console.log(`  ✓ ${analysis.counts.routes} route(s) (${analysis.counts.actions} action(s))`);
  console.log(`  ✓ ${analysis.counts.flows} flow(s)`);
  console.log(`  ✓ ${analysis.counts.jobs} background job(s)`);

  console.log("\nSelected architecture:");
  console.log("  ✓ Express + TypeScript");
  console.log("  ✓ MongoDB + Zod");
  if (architecture.queue !== "none") console.log("  ✓ BullMQ + Redis");
  if (architecture.storage !== "none") console.log("  ✓ S3 / Cloudflare R2 (@aws-sdk/client-s3)");
  if (architecture.pdf !== "none") console.log("  ✓ Gotenberg HTML → PDF");
  if (architecture.stt !== "none") console.log("  ✓ Whisper HTTP STT");
  if (architecture.auth !== "none") console.log("  ✓ Standalone Auth (JWT + scrypt + RBAC + TOTP MFA + Organizations)");
  if (architecture.liveQuery !== "none") console.log("  ✓ Standalone Live Query SSE (/api/live-query/*)");
  if (architecture.services.length > 0) console.log(`  ✓ Services: ${architecture.services.join(", ")}`);

  if (analysis.warnings.length > 0) {
    console.log("\nWarnings (manual review recommended):");
    for (const w of analysis.warnings) {
      console.log(`  ⚠ [${w.code}] ${w.path}: ${w.message}`);
    }
  }

  console.log("\nVerification checks:");
  for (const c of verification.checks) {
    const icon = c.status === "passed" ? "✓" : c.status === "skipped" ? "○" : "✖";
    console.log(`  ${icon} ${c.name} [${c.status}] — ${c.detail}`);
  }

  console.log("\nSummary:");
  console.log(`  Generated files:      ${generatedFiles.length}`);
  console.log(`  Build errors:         ${verification.buildErrors}`);
  console.log(`  Backant dependencies: ${verification.backantDependencies}`);
  console.log(`  Output:               ${result.outDir}`);

  const skippedCount = verification.checks.filter((c) => c.status === "skipped").length;
  if (result.success && skippedCount === 0) {
    console.log(`\n✔ Export verified. Next steps:\n  cd ${result.outDir}\n  docker compose up --build\n`);
  } else if (result.success) {
    console.log(`\n✔ Export generated (${skippedCount} check(s) skipped). Run npm install && npm run build && npm test inside ${result.outDir}.\n`);
  } else {
    console.error(`\n✖ Export generated with verification failures. Inspect the checks above.\n`);
  }
}

export const exportCommand = new Command("export")
  .description("Export a Contract v2 Backant project into a self-verified standalone Express + TypeScript backend")
  .option("--project <dir>", "Path to Backant project directory (defaults to current working directory)")
  .option("--out <dir>", "Target output directory (default: ./standalone)")
  .option("--force", "Overwrite an existing non-empty output directory", false)
  .option("--skip-install", "Skip npm install, tsc build, and behavioral smoke tests (marks them skipped)", false)
  .option("--json", "Output machine-readable JSON export & verification report", false)
  .action((options: ExportCommandOptions) => {
    try {
      const result = exportProject(options.project || process.cwd(), options);
      if (options.json) {
        console.log(JSON.stringify(result, null, 2));
      } else {
        printHumanSummary(result);
      }
      if (!result.success) {
        process.exitCode = 1;
      }
    } catch (error: any) {
      if (options.json) {
        console.log(JSON.stringify({ success: false, error: error?.message || String(error) }, null, 2));
      } else {
        console.error(`✖ ${error?.message || String(error)}`);
      }
      process.exitCode = 1;
    }
  });
