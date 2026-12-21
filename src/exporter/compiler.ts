import fs from "node:fs";
import path from "node:path";
import type { StudioSnapshot } from "../commands/snapshot.js";
import type { ExportArchitecture, GeneratedFile, ProjectAnalysis } from "./types.js";
import { emitModels } from "./emitters/models.js";
import { emitFlows } from "./emitters/flows.js";
import { emitJobsAndServices } from "./emitters/jobs-and-services.js";
import { emitRuntime } from "./emitters/runtime.js";
import { emitInfraAndTests } from "./emitters/infra-and-tests.js";
import { emitAuth } from "./emitters/auth.js";
import { emitLiveQuery } from "./emitters/live-query.js";
import { emitVideoWorker } from "./emitters/video-worker.js";
import { emitAiService } from "./emitters/ai.js";
import { emitStreams } from "./emitters/streams.js";

export function compileStandaloneFiles(
  snapshot: StudioSnapshot,
  analysis: ProjectAnalysis,
  arch: ExportArchitecture
): GeneratedFile[] {
  const files: GeneratedFile[] = [
    ...emitModels(snapshot.models || []),
    ...emitFlows(snapshot.flows || [], analysis.capabilities.usesFlowExpressions),
    ...emitJobsAndServices(snapshot, arch),
    ...emitAiService(arch),
    ...emitStreams(arch),
    ...emitAuth(snapshot, arch),
    ...emitLiveQuery(arch),
    ...emitVideoWorker(arch),
    ...emitRuntime(snapshot, arch),
    ...emitInfraAndTests(snapshot, analysis, arch),
  ];

  // Emit user-authored shared TypeScript modules (lib/**/*.ts -> src/lib/**/*.ts)
  const existingPaths = new Set(files.map((f) => f.path));
  for (const libFile of snapshot.lib || []) {
    const targetPath = `src/${libFile.path.replace(/^\/+/, "")}`;
    if (!existingPaths.has(targetPath)) {
      files.push({
        path: targetPath,
        content: libFile.content.endsWith("\n") ? libFile.content : `${libFile.content}\n`,
      });
      existingPaths.add(targetPath);
    }
  }

  // Guarantee strict deterministic ordering
  files.sort((a, b) => a.path.localeCompare(b.path));
  return files;
}

export function assertSafeOutputDir(outDir: string, force: boolean): void {
  if (!fs.existsSync(outDir)) return;
  const stat = fs.statSync(outDir);
  if (!stat.isDirectory()) {
    throw new Error(`Output path exists and is not a directory: ${outDir}`);
  }
  const entries = fs.readdirSync(outDir);
  if (entries.length > 0 && !force) {
    throw new Error(
      `Output directory "${outDir}" is not empty. Pass --force to overwrite or choose another --out path.`
    );
  }
}

export function writeGeneratedFiles(outDir: string, files: GeneratedFile[], force: boolean): string[] {
  assertSafeOutputDir(outDir, force);
  if (force && fs.existsSync(outDir)) {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
  fs.mkdirSync(outDir, { recursive: true });

  const written: string[] = [];
  for (const file of files) {
    const absPath = path.join(outDir, file.path);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, file.content, "utf8");
    written.push(file.path);
  }
  return written;
}
