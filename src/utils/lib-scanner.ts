import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { normalizePosixPath } from "../__generated__/sandbox-compiler/index.js";

export interface ScannedLibFile {
  path: string;
  content: string;
  hash: string;
}

function walkTsFiles(dir: string, out: string[]): void {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkTsFiles(full, out);
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      out.push(full);
    }
  }
}

export function scanLibFiles(projectRoot: string): ScannedLibFile[] {
  const libDir = path.join(projectRoot, "lib");
  if (!fs.existsSync(libDir) || !fs.statSync(libDir).isDirectory()) {
    return [];
  }

  const files: string[] = [];
  walkTsFiles(libDir, files);

  return files.map((absPath) => {
    const rel = normalizePosixPath(path.relative(projectRoot, absPath));
    const content = fs.readFileSync(absPath, "utf8");
    const hash = crypto.createHash("sha256").update(content, "utf8").digest("hex");
    return { path: rel, content, hash };
  });
}

export function scanLibFilesMap(projectRoot: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of scanLibFiles(projectRoot)) {
    out[f.path] = f.content;
  }
  return out;
}
