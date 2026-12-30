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

interface LibStatCacheEntry {
  mtimeMs: number;
  size: number;
  hash: string;
}

function getLibStatCachePath(projectRoot: string): string {
  return path.join(projectRoot, ".bestudio", "lib-stat-cache.json");
}

function loadLibStatCache(projectRoot: string): Record<string, LibStatCacheEntry> {
  const cachePath = getLibStatCachePath(projectRoot);
  try {
    if (!fs.existsSync(cachePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(cachePath, "utf8"));
    return parsed && typeof parsed === "object" ? (parsed as Record<string, LibStatCacheEntry>) : {};
  } catch {
    return {};
  }
}

function saveLibStatCache(projectRoot: string, entries: Record<string, LibStatCacheEntry>): void {
  const cachePath = getLibStatCachePath(projectRoot);
  try {
    fs.mkdirSync(path.dirname(cachePath), { recursive: true });
    const tmp = `${cachePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(entries), "utf8");
    fs.renameSync(tmp, cachePath);
  } catch {
    // Non-fatal cache write error
  }
}

export function scanLibFiles(projectRoot: string): ScannedLibFile[] {
  const libDir = path.join(projectRoot, "lib");
  if (!fs.existsSync(libDir) || !fs.statSync(libDir).isDirectory()) {
    return [];
  }

  const files: string[] = [];
  walkTsFiles(libDir, files);

  const cached = loadLibStatCache(projectRoot);
  const nextCache: Record<string, LibStatCacheEntry> = {};
  let dirty = Object.keys(cached).length !== files.length;

  const result = files.map((absPath) => {
    const rel = normalizePosixPath(path.relative(projectRoot, absPath));
    const stat = fs.statSync(absPath);
    const content = fs.readFileSync(absPath, "utf8");
    const hit = cached[rel];
    let hash: string;
    if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size && hit.hash) {
      hash = hit.hash;
    } else {
      hash = crypto.createHash("sha256").update(content, "utf8").digest("hex");
      dirty = true;
    }
    nextCache[rel] = { mtimeMs: stat.mtimeMs, size: stat.size, hash };
    return { path: rel, content, hash };
  });

  if (dirty) {
    saveLibStatCache(projectRoot, nextCache);
  }

  return result;
}

export function scanLibFilesMap(projectRoot: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of scanLibFiles(projectRoot)) {
    out[f.path] = f.content;
  }
  return out;
}
