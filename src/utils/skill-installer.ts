import { createHash } from "crypto";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { getCliVersion } from "./package-info.js";

const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = findCliPackageRoot(moduleDirectory);
const skillDirectory = path.join(packageRoot, "skills", "bestudio");
const entrypointPath = path.join(skillDirectory, "project-entrypoint.md");
const markerPattern = /^(---\r?\n[\s\S]*?\r?\n---\r?\n)<!-- managed-by: bestudio-cli \| version: ([^ |]+) \| sha256: ([a-f0-9]{64}) -->\r?\n/;

function findCliPackageRoot(startDirectory: string): string {
  let directory = startDirectory;
  while (true) {
    const packageJsonPath = path.join(directory, "package.json");
    try {
      const metadata = JSON.parse(fs.readFileSync(packageJsonPath, "utf8")) as { name?: unknown };
      if (metadata.name === "be-studio-cli") return directory;
    } catch {
      // Keep walking until the CLI package root is found.
    }

    const parent = path.dirname(directory);
    if (parent === directory) {
      throw new Error("Could not locate the BE Studio CLI package root");
    }
    directory = parent;
  }
}

export interface SkillSyncOptions {
  force?: boolean;
  onlyCreateMissing?: boolean;
}

export interface SkillSyncResult {
  created: string[];
  updated: string[];
  unchanged: string[];
  skipped: string[];
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function renderEntrypoint(): string {
  const template = fs.readFileSync(entrypointPath, "utf8");
  const frontmatterMatch = /^(---\r?\n[\s\S]*?\r?\n---\r?\n)([\s\S]*)$/.exec(template);
  if (!frontmatterMatch) {
    throw new Error("The Backant project skill entrypoint must start with YAML frontmatter");
  }
  const [, frontmatter, body] = frontmatterMatch;
  const marker = `<!-- managed-by: bestudio-cli | version: ${getCliVersion()} | sha256: ${sha256(`${frontmatter}${body}`)} -->`;
  return `${frontmatter}${marker}\n${body}`;
}

function isUnmodifiedManagedEntrypoint(contents: string): boolean {
  const match = markerPattern.exec(contents);
  if (!match) return false;

  const body = contents.slice(match[0].length);
  return sha256(`${match[1]}${body}`) === match[3];
}

function readStat(filePath: string): fs.Stats | null {
  try {
    return fs.lstatSync(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function ensureSafeSkillDirectory(projectDirectory: string, skillRoot: string[]): string | null {
  let currentDirectory = projectDirectory;
  for (const segment of [...skillRoot, "bestudio"]) {
    currentDirectory = path.join(currentDirectory, segment);
    const stat = readStat(currentDirectory);
    if (stat?.isSymbolicLink()) return `Refusing to follow symbolic link: ${currentDirectory}`;
    if (stat && !stat.isDirectory()) return `Expected a directory at ${currentDirectory}`;
    if (!stat) fs.mkdirSync(currentDirectory);
  }
  return null;
}

export function installProjectSkills(
  projectDirectory: string,
  options: SkillSyncOptions = {}
): SkillSyncResult {
  if (!fs.existsSync(entrypointPath)) {
    throw new Error(`Bundled Backant project skill entrypoint was not found at ${entrypointPath}`);
  }

  const nextEntrypoint = renderEntrypoint();
  const result: SkillSyncResult = { created: [], updated: [], unchanged: [], skipped: [] };

  for (const skillRoot of [[".agents", "skills"], [".claude", "skills"]]) {
    const relativePath = path.join(...skillRoot, "bestudio", "SKILL.md");
    const directoryError = ensureSafeSkillDirectory(projectDirectory, skillRoot);
    if (directoryError) {
      result.skipped.push(`${relativePath}: ${directoryError}`);
      continue;
    }

    const destination = path.join(projectDirectory, relativePath);
    const stat = readStat(destination);
    if (stat?.isSymbolicLink() || (stat && !stat.isFile())) {
      result.skipped.push(`${relativePath}: existing path is not a regular file`);
      continue;
    }

    if (!stat) {
      fs.writeFileSync(destination, nextEntrypoint, { flag: "wx" });
      result.created.push(relativePath);
      continue;
    }

    const currentEntrypoint = fs.readFileSync(destination, "utf8");
    if (currentEntrypoint === nextEntrypoint) {
      result.unchanged.push(relativePath);
      continue;
    }

    if (options.onlyCreateMissing) {
      result.skipped.push(`${relativePath}: already exists`);
      continue;
    }

    if (options.force || isUnmodifiedManagedEntrypoint(currentEntrypoint)) {
      fs.writeFileSync(destination, nextEntrypoint);
      result.updated.push(relativePath);
      continue;
    }

    result.skipped.push(`${relativePath}: user-modified or unrecognized content`);
  }

  return result;
}

export function getProjectSkillVersionInfo(projectDirectory: string): string[] {
  const currentVersion = getCliVersion();
  const installedVersions = new Set<string>();

  for (const skillRoot of [[".agents", "skills"], [".claude", "skills"]]) {
    const relativePath = path.join(...skillRoot, "bestudio", "SKILL.md");
    const skillPath = path.join(projectDirectory, relativePath);
    const stat = readStat(skillPath);
    if (!stat?.isFile() || stat.isSymbolicLink()) continue;

    const contents = fs.readFileSync(skillPath, "utf8");
    const match = markerPattern.exec(contents);
    if (!match) continue;

    const body = contents.slice(match[0].length);
    if (sha256(`${match[1]}${body}`) !== match[3] || match[2] === currentVersion) continue;
    installedVersions.add(match[2]);
  }

  return [...installedVersions].map((version) =>
    `Local skill version (${version}) differs from CLI (${currentVersion}). Run 'bestudio skill sync' to update.`
  );
}
