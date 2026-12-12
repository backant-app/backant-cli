import { createHash } from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import { getCliVersion } from "./package-info.js";
import { hasProjectConfig } from "./project-config.js";

const SKILL_NAME = "backant";
const LEGACY_SKILL_NAME = "bestudio";
const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = findCliPackageRoot(moduleDirectory);
const skillDirectory = path.join(packageRoot, "skills", SKILL_NAME);
const entrypointPath = path.join(skillDirectory, "project-entrypoint.md");
const globalEntrypointPath = path.join(skillDirectory, "global-entrypoint.md");
const markerPattern = /^(---\r?\n[\s\S]*?\r?\n---\r?\n)<!-- managed-by: backant \| version: ([^ |]+) \| sha256: ([a-f0-9]{64}) -->\r?\n/;

function findCliPackageRoot(startDirectory: string): string {
  let directory = startDirectory;
  while (true) {
    const packageJsonPath = path.join(directory, "package.json");
    try {
      const metadata = JSON.parse(fs.readFileSync(packageJsonPath, "utf8")) as { name?: unknown };
      if (metadata.name === "backant-cli") return directory;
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

export type GlobalAiAgentId = "claude" | "cursor" | "antigravity" | "agents";

export interface GlobalAiAgentTarget {
  id: GlobalAiAgentId;
  name: string;
  skillRoot: string[];
}

export interface GlobalAiAgentStatus {
  id: GlobalAiAgentId;
  name: string;
  path: string;
  installed: boolean;
  version: string | null;
  upToDate: boolean;
  modified: boolean;
}

export interface GlobalAiAgentsSummary {
  cliVersion: string;
  installedCount: number;
  totalCount: number;
  allCurrent: boolean;
  agents: GlobalAiAgentStatus[];
}

export interface GlobalSkillSyncResult extends SkillSyncResult {
  cliVersion: string;
  agents: GlobalAiAgentStatus[];
}

export const GLOBAL_AI_AGENT_TARGETS: GlobalAiAgentTarget[] = [
  { id: "claude", name: "Claude Code", skillRoot: [".claude", "skills"] },
  { id: "cursor", name: "Cursor", skillRoot: [".cursor", "skills"] },
  { id: "antigravity", name: "Antigravity", skillRoot: [".gemini", "antigravity", "skills"] },
  { id: "agents", name: "Codex / Shared Agents", skillRoot: [".agents", "skills"] },
];

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function renderTemplateEntrypoint(templateFilePath: string): string {
  const template = fs.readFileSync(templateFilePath, "utf8");
  const frontmatterMatch = /^(---\r?\n[\s\S]*?\r?\n---\r?\n)([\s\S]*)$/.exec(template);
  if (!frontmatterMatch) {
    throw new Error(`The Backant skill entrypoint must start with YAML frontmatter (${templateFilePath})`);
  }
  const [, frontmatter, body] = frontmatterMatch;
  const marker = `<!-- managed-by: backant | version: ${getCliVersion()} | sha256: ${sha256(`${frontmatter}${body}`)} -->`;
  return `${frontmatter}${marker}\n${body}`;
}

function renderEntrypoint(): string {
  return renderTemplateEntrypoint(entrypointPath);
}

function renderGlobalEntrypoint(): string {
  const sourcePath = fs.existsSync(globalEntrypointPath) ? globalEntrypointPath : entrypointPath;
  return renderTemplateEntrypoint(sourcePath);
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

function ensureSafeSkillDirectory(baseDirectory: string, skillRoot: string[]): string | null {
  let currentDirectory = baseDirectory;
  for (const segment of [...skillRoot, SKILL_NAME]) {
    currentDirectory = path.join(currentDirectory, segment);
    const stat = readStat(currentDirectory);
    if (stat?.isSymbolicLink()) return `Refusing to follow symbolic link: ${currentDirectory}`;
    if (stat && !stat.isDirectory()) return `Expected a directory at ${currentDirectory}`;
    if (!stat) fs.mkdirSync(currentDirectory);
  }
  return null;
}

/**
 * Removes an unmodified CLI-managed legacy `bestudio` skill directory after
 * migrating to `backant`, preventing duplicate/conflicting skills for AI agents.
 */
function cleanupLegacyManagedSkill(
  baseDirectory: string,
  skillRoot: string[],
  force: boolean = false
): void {
  const legacyDir = path.join(baseDirectory, ...skillRoot, LEGACY_SKILL_NAME);
  const legacyFile = path.join(legacyDir, "SKILL.md");
  const stat = readStat(legacyFile);
  if (!stat || !stat.isFile() || stat.isSymbolicLink()) return;

  try {
    const contents = fs.readFileSync(legacyFile, "utf8");
    if (!force && !isUnmodifiedManagedEntrypoint(contents)) return;
    fs.unlinkSync(legacyFile);
    const remaining = fs.readdirSync(legacyDir);
    if (remaining.length === 0) {
      fs.rmdirSync(legacyDir);
    }
  } catch {
    // Best-effort cleanup; never fail skill sync over legacy removal.
  }
}

function syncSkillTargets(
  baseDirectory: string,
  targets: string[][],
  nextEntrypoint: string,
  options: SkillSyncOptions = {}
): SkillSyncResult {
  const result: SkillSyncResult = { created: [], updated: [], unchanged: [], skipped: [] };

  for (const skillRoot of targets) {
    const relativePath = path.join(...skillRoot, SKILL_NAME, "SKILL.md");
    const directoryError = ensureSafeSkillDirectory(baseDirectory, skillRoot);
    if (directoryError) {
      result.skipped.push(`${relativePath}: ${directoryError}`);
      continue;
    }

    const destination = path.join(baseDirectory, relativePath);
    const stat = readStat(destination);
    if (stat?.isSymbolicLink() || (stat && !stat.isFile())) {
      result.skipped.push(`${relativePath}: existing path is not a regular file`);
      continue;
    }

    if (!stat) {
      fs.writeFileSync(destination, nextEntrypoint, { flag: "wx" });
      result.created.push(relativePath);
      cleanupLegacyManagedSkill(baseDirectory, skillRoot, Boolean(options.force));
      continue;
    }

    const currentEntrypoint = fs.readFileSync(destination, "utf8");
    if (currentEntrypoint === nextEntrypoint) {
      result.unchanged.push(relativePath);
      cleanupLegacyManagedSkill(baseDirectory, skillRoot, Boolean(options.force));
      continue;
    }

    if (options.onlyCreateMissing) {
      result.skipped.push(`${relativePath}: already exists`);
      continue;
    }

    if (options.force || isUnmodifiedManagedEntrypoint(currentEntrypoint)) {
      fs.writeFileSync(destination, nextEntrypoint);
      result.updated.push(relativePath);
      cleanupLegacyManagedSkill(baseDirectory, skillRoot, Boolean(options.force));
      continue;
    }

    result.skipped.push(`${relativePath}: user-modified or unrecognized content`);
  }

  return result;
}

export function installProjectSkills(
  projectDirectory: string,
  options: SkillSyncOptions = {}
): SkillSyncResult {
  if (!fs.existsSync(entrypointPath)) {
    throw new Error(`Bundled Backant project skill entrypoint was not found at ${entrypointPath}`);
  }

  return syncSkillTargets(
    projectDirectory,
    [[".agents", "skills"], [".claude", "skills"]],
    renderEntrypoint(),
    options
  );
}

export function getGlobalSkillStatus(
  homeDirectory: string = os.homedir()
): GlobalAiAgentsSummary {
  const cliVersion = getCliVersion();
  const expectedContents = renderGlobalEntrypoint();
  const agents: GlobalAiAgentStatus[] = [];

  for (const target of GLOBAL_AI_AGENT_TARGETS) {
    const skillPath = path.join(homeDirectory, ...target.skillRoot, SKILL_NAME, "SKILL.md");
    const stat = readStat(skillPath);

    if (!stat || !stat.isFile() || stat.isSymbolicLink()) {
      agents.push({
        id: target.id,
        name: target.name,
        path: skillPath,
        installed: false,
        version: null,
        upToDate: false,
        modified: false,
      });
      continue;
    }

    const contents = fs.readFileSync(skillPath, "utf8");
    const match = markerPattern.exec(contents);
    if (!match) {
      agents.push({
        id: target.id,
        name: target.name,
        path: skillPath,
        installed: true,
        version: null,
        upToDate: false,
        modified: true,
      });
      continue;
    }

    const body = contents.slice(match[0].length);
    const unmodified = sha256(`${match[1]}${body}`) === match[3];
    const installedVersion = match[2];
    const upToDate = contents === expectedContents;

    agents.push({
      id: target.id,
      name: target.name,
      path: skillPath,
      installed: true,
      version: installedVersion,
      upToDate,
      modified: !unmodified,
    });
  }

  const installedCount = agents.filter((a) => a.installed).length;
  const allCurrent = agents.length > 0 && agents.every((a) => a.installed && (a.upToDate || a.modified));

  return {
    cliVersion,
    installedCount,
    totalCount: agents.length,
    allCurrent,
    agents,
  };
}

export function installGlobalSkills(
  homeDirectory: string = os.homedir(),
  options: SkillSyncOptions = {}
): GlobalSkillSyncResult {
  const syncResult = syncSkillTargets(
    homeDirectory,
    GLOBAL_AI_AGENT_TARGETS.map((t) => t.skillRoot),
    renderGlobalEntrypoint(),
    options
  );
  const status = getGlobalSkillStatus(homeDirectory);
  return {
    ...syncResult,
    cliVersion: status.cliVersion,
    agents: status.agents,
  };
}

export function getProjectSkillVersionInfo(projectDirectory: string): string[] {
  const currentVersion = getCliVersion();
  const installedVersions = new Set<string>();

  for (const skillRoot of [[".agents", "skills"], [".claude", "skills"]]) {
    for (const skillName of [SKILL_NAME, LEGACY_SKILL_NAME]) {
      const relativePath = path.join(...skillRoot, skillName, "SKILL.md");
      const skillPath = path.join(projectDirectory, relativePath);
      const stat = readStat(skillPath);
      if (!stat?.isFile() || stat.isSymbolicLink()) continue;

      const contents = fs.readFileSync(skillPath, "utf8");
      const match = markerPattern.exec(contents);
      if (!match) continue;

      const body = contents.slice(match[0].length);
      if (sha256(`${match[1]}${body}`) !== match[3] || (skillName === SKILL_NAME && match[2] === currentVersion)) {
        continue;
      }
      installedVersions.add(match[2]);
    }
  }

  return [...installedVersions].map((version) =>
    `Local skill version (${version}) differs from CLI (${currentVersion}). Run 'backant skill sync' to update.`
  );
}

export interface AutoSyncProjectSkillsResult {
  projectRoot: string;
  fromVersions: string[];
  toVersion: string;
  result: SkillSyncResult;
}

/**
 * Walks up from `startDirectory` to locate the nearest Backant project root
 * (`backant.config.json` or `bestudio.config.json`), or returns `null`.
 */
export function findBackantProjectRoot(startDirectory: string = process.cwd()): string | null {
  let directory = path.resolve(startDirectory);
  while (true) {
    if (hasProjectConfig(directory)) {
      return directory;
    }
    const parent = path.dirname(directory);
    if (parent === directory) {
      return null;
    }
    directory = parent;
  }
}

/**
 * Automatically updates unmodified Backant-managed project skills when the
 * installed local skill version differs from the running CLI version.
 * Never overwrites user-modified skill files or creates skills in projects
 * that have no managed Backant skill files installed.
 */
export function autoSyncOutdatedProjectSkills(
  startDirectory: string = process.cwd()
): AutoSyncProjectSkillsResult | null {
  const projectRoot = findBackantProjectRoot(startDirectory);
  if (!projectRoot || !fs.existsSync(entrypointPath)) {
    return null;
  }

  const currentVersion = getCliVersion();
  const outdatedVersions = new Set<string>();

  for (const skillRoot of [[".agents", "skills"], [".claude", "skills"]]) {
    for (const skillName of [SKILL_NAME, LEGACY_SKILL_NAME]) {
      const skillPath = path.join(projectRoot, ...skillRoot, skillName, "SKILL.md");
      const stat = readStat(skillPath);
      if (!stat?.isFile() || stat.isSymbolicLink()) continue;

      const contents = fs.readFileSync(skillPath, "utf8");
      const match = markerPattern.exec(contents);
      if (!match) continue;

      const body = contents.slice(match[0].length);
      if (sha256(`${match[1]}${body}`) !== match[3]) {
        continue;
      }
      if (skillName === SKILL_NAME && match[2] === currentVersion) {
        continue;
      }
      outdatedVersions.add(match[2]);
    }
  }

  if (outdatedVersions.size === 0) {
    return null;
  }

  const result = installProjectSkills(projectRoot);
  if (result.updated.length === 0 && result.created.length === 0) {
    return null;
  }

  return {
    projectRoot,
    fromVersions: [...outdatedVersions],
    toVersion: currentVersion,
    result,
  };
}
