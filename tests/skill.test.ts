import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { getCliVersion } from "../src/utils/package-info.js";
import {
  getProjectSkillVersionInfo,
  installProjectSkills,
} from "../src/utils/skill-installer.js";
import { cleanupTempDir, createTempDir } from "./helpers/fixture-builder.js";

const testFile = fileURLToPath(import.meta.url);
const testDirectory = path.dirname(testFile);
const projectRoot = path.resolve(testDirectory, "../..");
const cliPath = path.join(projectRoot, "bin", "bestudio.js");
const skillDirectory = path.join(projectRoot, "skills", "bestudio");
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

describe("bestudio skill commands", () => {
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
      ".agents/skills/bestudio/SKILL.md",
      ".claude/skills/bestudio/SKILL.md",
    ];

    const first = installProjectSkills(project);
    assert.deepEqual(first.created, managedPaths);
    for (const relativePath of managedPaths) {
      const contents = fs.readFileSync(path.join(project, relativePath), "utf8");
      assert.match(contents, /^---\nname: bestudio/);
      assert.match(contents, new RegExp(`managed-by: bestudio-cli \\| version: ${getCliVersion()} \\| sha256: [a-f0-9]{64}`));
    }

    const repeated = installProjectSkills(project);
    assert.deepEqual(repeated.unchanged, managedPaths);

    const firstSkillPath = path.join(project, managedPaths[0]);
    fs.appendFileSync(firstSkillPath, "\nUser-specific addition.\n");
    const safeSync = installProjectSkills(project);
    assert.deepEqual(safeSync.skipped, [`${managedPaths[0]}: user-modified or unrecognized content`]);
    assert.equal(fs.readFileSync(firstSkillPath, "utf8").includes("User-specific addition."), true);

    const secondSkillPath = path.join(project, managedPaths[1]);
    fs.writeFileSync(secondSkillPath, fs.readFileSync(secondSkillPath, "utf8").replace("name: bestudio", "name: custom-skill"));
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
    const skillPath = path.join(project, ".agents/skills/bestudio/SKILL.md");
    const contents = fs.readFileSync(skillPath, "utf8");
    const older = contents.replace(
      `version: ${getCliVersion()}`,
      "version: 0.0.0"
    );
    fs.writeFileSync(skillPath, older);

    const info = getProjectSkillVersionInfo(project);
    assert.deepEqual(info, [
      `Local skill version (0.0.0) differs from CLI (${getCliVersion()}). Run 'bestudio skill sync' to update.`,
    ]);

    fs.writeFileSync(path.join(project, "bestudio.config.json"), JSON.stringify({
      name: "skill-version-test",
      version: "0.1.0",
      schemaVersion: 1,
    }));
    const validate = runCli(project, "validate");
    assert.equal(validate.status, 0, validate.stdout + validate.stderr);
    assert.match(validate.stdout, /Local skill version \(0\.0\.0\) differs from CLI/);
  });
});
