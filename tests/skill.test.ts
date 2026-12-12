import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { getCliVersion } from "../src/utils/package-info.js";
import {
  autoSyncOutdatedProjectSkills,
  getGlobalSkillStatus,
  getProjectSkillVersionInfo,
  installGlobalSkills,
  installProjectSkills,
} from "../src/utils/skill-installer.js";
import { cleanupTempDir, createTempDir } from "./helpers/fixture-builder.js";

const testFile = fileURLToPath(import.meta.url);
const testDirectory = path.dirname(testFile);
const projectRoot = path.resolve(testDirectory, "../..");
const cliPath = path.join(projectRoot, "bin", "backant.js");
const skillDirectory = path.join(projectRoot, "skills", "backant");
const temporaryDirectories: string[] = [];

function makeTemp(): string {
  const directory = createTempDir("bestudio-skill-");
  temporaryDirectories.push(directory);
  return directory;
}

function runCli(cwd: string, ...args: string[]) {
  return spawnSync("node", [cliPath, ...args], { cwd, encoding: "utf8" });
}

after(() => {
  while (temporaryDirectories.length > 0) cleanupTempDir(temporaryDirectories.pop()!);
});

describe("backant skill commands", () => {
  it("prints bundled documents from outside the CLI installation directory", () => {
    const cwd = makeTemp();
    const main = execFileSync("node", [cliPath, "skill", "show"], {
      cwd,
      encoding: "utf8",
    });
    const definitions = execFileSync(
      "node",
      [cliPath, "skill", "show", "--ref", "project-definitions"],
      { cwd, encoding: "utf8" }
    );

    assert.equal(main, fs.readFileSync(path.join(skillDirectory, "SKILL.md"), "utf8"));
    assert.equal(
      definitions,
      fs.readFileSync(path.join(skillDirectory, "references", "project-definitions.md"), "utf8")
    );

    const unknown = runCli(cwd, "skill", "show", "--ref", "not-a-reference");
    assert.equal(unknown.status, 1);
    assert.match(unknown.stderr, /Available references: main, project-definitions/);
  });

  it("installs, updates only unmodified managed files, and preserves custom edits unless forced", () => {
    const project = makeTemp();
    const managedPaths = [
      ".agents/skills/backant/SKILL.md",
      ".claude/skills/backant/SKILL.md",
    ];

    const first = installProjectSkills(project);
    assert.deepEqual(first.created, managedPaths);
    for (const relativePath of managedPaths) {
      const contents = fs.readFileSync(path.join(project, relativePath), "utf8");
      assert.match(contents, /^---\nname: backant/);
      assert.match(contents, new RegExp(`managed-by: backant \\| version: ${getCliVersion()} \\| sha256: [a-f0-9]{64}`));
    }

    const repeated = installProjectSkills(project);
    assert.deepEqual(repeated.unchanged, managedPaths);

    const firstSkillPath = path.join(project, managedPaths[0]);
    fs.appendFileSync(firstSkillPath, "\nUser-specific addition.\n");
    const safeSync = installProjectSkills(project);
    assert.deepEqual(safeSync.skipped, [`${managedPaths[0]}: user-modified or unrecognized content`]);
    assert.equal(fs.readFileSync(firstSkillPath, "utf8").includes("User-specific addition."), true);

    const secondSkillPath = path.join(project, managedPaths[1]);
    fs.writeFileSync(secondSkillPath, fs.readFileSync(secondSkillPath, "utf8").replace("name: backant", "name: custom-skill"));
    const frontmatterSync = installProjectSkills(project);
    assert.deepEqual(frontmatterSync.skipped, [
      `${managedPaths[0]}: user-modified or unrecognized content`,
      `${managedPaths[1]}: user-modified or unrecognized content`,
    ]);

    const forcedSync = installProjectSkills(project, { force: true });
    assert.deepEqual(forcedSync.updated, managedPaths);
    assert.equal(fs.readFileSync(firstSkillPath, "utf8").includes("User-specific addition."), false);
  });

  it("reports a non-blocking version hint for managed skills from an older CLI", () => {
    const project = makeTemp();
    installProjectSkills(project);
    const skillPath = path.join(project, ".agents/skills/backant/SKILL.md");
    const contents = fs.readFileSync(skillPath, "utf8");
    const older = contents.replace(
      `version: ${getCliVersion()}`,
      "version: 0.0.0"
    );
    fs.writeFileSync(skillPath, older);

    const info = getProjectSkillVersionInfo(project);
    assert.deepEqual(info, [
      `Local skill version (0.0.0) differs from CLI (${getCliVersion()}). Run 'backant skill sync' to update.`,
    ]);

    fs.writeFileSync(path.join(project, "backant.config.json"), JSON.stringify({
      name: "skill-version-test",
      version: "0.1.0",
      schemaVersion: 2,
    }));
    const validate = runCli(project, "validate");
    assert.equal(validate.status, 0, validate.stdout + validate.stderr);
    assert.match(validate.stdout, /Local skill version \(0\.0\.0\) differs from CLI/);
  });

  it("installs and tracks global AI agent skills for Claude Code, Cursor, Antigravity, and Codex", () => {
    const fakeHome = makeTemp();
    const before = getGlobalSkillStatus(fakeHome);
    assert.equal(before.installedCount, 0);
    assert.equal(before.totalCount, 4);
    assert.equal(before.allCurrent, false);

    const installed = installGlobalSkills(fakeHome);
    assert.equal(installed.created.length, 4);
    assert.equal(installed.agents.filter((a) => a.installed && a.upToDate).length, 4);

    const after = getGlobalSkillStatus(fakeHome);
    assert.equal(after.installedCount, 4);
    assert.equal(after.allCurrent, true);

    // Preserve user modification unless force is enabled
    const claudePath = path.join(fakeHome, ".claude", "skills", "backant", "SKILL.md");
    fs.appendFileSync(claudePath, "\nCustom user note\n");
    const safeResync = installGlobalSkills(fakeHome);
    assert.equal(safeResync.skipped.length, 1);
    assert.equal(fs.readFileSync(claudePath, "utf8").includes("Custom user note"), true);

    const forced = installGlobalSkills(fakeHome, { force: true });
    assert.equal(forced.updated.length, 1);
    assert.equal(fs.readFileSync(claudePath, "utf8").includes("Custom user note"), false);

    // CLI end-to-end JSON commands against isolated HOME
    const cliSync = spawnSync("node", [cliPath, "skill", "sync", "--global", "--json"], {
      cwd: fakeHome,
      env: { ...process.env, HOME: fakeHome },
      encoding: "utf8",
    });
    assert.equal(cliSync.status, 0, cliSync.stderr);
    const parsedSync = JSON.parse(cliSync.stdout);
    assert.equal(parsedSync.success, true);
    assert.equal(parsedSync.scope, "global");
    assert.equal(parsedSync.agents.length, 4);

    const cliStatus = spawnSync("node", [cliPath, "skill", "status", "--json"], {
      cwd: fakeHome,
      env: { ...process.env, HOME: fakeHome },
      encoding: "utf8",
    });
    assert.equal(cliStatus.status, 0, cliStatus.stderr);
    const parsedStatus = JSON.parse(cliStatus.stdout);
    assert.equal(parsedStatus.installedCount, 4);
    assert.equal(parsedStatus.allCurrent, true);

    const authDoc = execFileSync("node", [cliPath, "skill", "show", "--ref", "auth-and-email"], {
      cwd: fakeHome,
      encoding: "utf8",
    });
    assert.equal(
      authDoc,
      fs.readFileSync(path.join(skillDirectory, "references", "auth-and-email.md"), "utf8")
    );
  });

  it("cleans up unmodified legacy managed bestudio skill when syncing to backant", () => {
    const fakeHome = makeTemp();
    installGlobalSkills(fakeHome);

    // Simulate a legacy unmodified managed bestudio skill alongside custom-modified cursor skill
    const claudeBackant = fs.readFileSync(
      path.join(fakeHome, ".claude", "skills", "backant", "SKILL.md"),
      "utf8"
    );
    const legacyClaudeDir = path.join(fakeHome, ".claude", "skills", "bestudio");
    fs.mkdirSync(legacyClaudeDir, { recursive: true });
    fs.writeFileSync(path.join(legacyClaudeDir, "SKILL.md"), claudeBackant);

    const legacyCursorDir = path.join(fakeHome, ".cursor", "skills", "bestudio");
    fs.mkdirSync(legacyCursorDir, { recursive: true });
    fs.writeFileSync(path.join(legacyCursorDir, "SKILL.md"), claudeBackant + "\n# custom note\n");

    installGlobalSkills(fakeHome);

    // Unmodified managed legacy skill should be removed; user-modified legacy skill should be preserved
    assert.equal(fs.existsSync(legacyClaudeDir), false);
    assert.equal(fs.existsSync(path.join(legacyCursorDir, "SKILL.md")), true);
  });

  it("auto-syncs unmodified outdated project skills from project root or subdirectory without overwriting user edits", () => {
    const emptyDir = makeTemp();
    assert.equal(autoSyncOutdatedProjectSkills(emptyDir), null);

    const project = makeTemp();
    fs.writeFileSync(path.join(project, "backant.config.json"), JSON.stringify({
      name: "auto-sync-test",
      version: "0.1.0",
      schemaVersion: 2,
    }));
    // No skills installed yet -> should not create skills unexpectedly
    assert.equal(autoSyncOutdatedProjectSkills(project), null);

    installProjectSkills(project);
    // Already up-to-date -> null
    assert.equal(autoSyncOutdatedProjectSkills(project), null);

    // Simulate older CLI version with valid integrity hash on .agents/skills, and user-modified .claude/skills
    const agentsSkill = path.join(project, ".agents/skills/backant/SKILL.md");
    const claudeSkill = path.join(project, ".claude/skills/backant/SKILL.md");
    fs.writeFileSync(
      agentsSkill,
      fs.readFileSync(agentsSkill, "utf8").replace(`version: ${getCliVersion()}`, "version: 0.7.2")
    );
    fs.appendFileSync(claudeSkill, "\n# custom team note\n");

    const nestedDir = path.join(project, "routes", "hello");
    fs.mkdirSync(nestedDir, { recursive: true });
    const synced = autoSyncOutdatedProjectSkills(nestedDir);
    assert.ok(synced);
    assert.equal(synced.projectRoot, path.resolve(project));
    assert.deepEqual(synced.fromVersions, ["0.7.2"]);
    assert.equal(synced.toVersion, getCliVersion());
    assert.equal(synced.result.updated.includes(".agents/skills/backant/SKILL.md"), true);
    assert.equal(fs.readFileSync(agentsSkill, "utf8").includes(`version: ${getCliVersion()}`), true);
    assert.equal(fs.readFileSync(claudeSkill, "utf8").includes("# custom team note"), true);

    // Running again after sync is a no-op
    assert.equal(autoSyncOutdatedProjectSkills(nestedDir), null);
  });
});
