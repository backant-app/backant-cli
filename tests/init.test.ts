import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  BACKANT_AGENTS_END,
  BACKANT_AGENTS_START,
} from "../src/commands/init.js";
import { cleanupTempDir, createTempDir, writeText } from "./helpers/fixture-builder.js";

const testFile = fileURLToPath(import.meta.url);
const testDirectory = path.dirname(testFile);
const projectRoot = path.resolve(testDirectory, "../..");
const cliPath = path.join(projectRoot, "bin", "backant.js");

function runInit(workingDirectory: string, name: string): string {
  return execFileSync("node", [cliPath, "init", name], {
    cwd: workingDirectory,
    encoding: "utf8",
  });
}

function countOccurrences(value: string, needle: string): number {
  return value.split(needle).length - 1;
}

describe("backant init agent instructions", () => {
  const temporaryDirectories: string[] = [];

  function makeTemp(): string {
    const directory = createTempDir("bestudio-init-");
    temporaryDirectories.push(directory);
    return directory;
  }

  after(() => {
    while (temporaryDirectories.length > 0) {
      cleanupTempDir(temporaryDirectories.pop()!);
    }
  });

  it("creates AGENTS.md with a marked Backant section in a new project", () => {
    const parent = makeTemp();
    runInit(parent, "new-project");

    const target = path.join(parent, "new-project");
    const agents = fs.readFileSync(path.join(target, "AGENTS.md"), "utf8");
    assert.ok(agents.includes(BACKANT_AGENTS_START));
    assert.ok(agents.includes(BACKANT_AGENTS_END));
    assert.ok(fs.existsSync(path.join(target, "bestudio.config.json")));
    assert.ok(fs.existsSync(path.join(target, "routes", "hello", "route.json")));
    assert.ok(fs.existsSync(path.join(target, "routes", "hello", "action.ts")));
    for (const root of [".agents/skills/bestudio", ".claude/skills/bestudio"]) {
      const entrypoint = fs.readFileSync(path.join(target, root, "SKILL.md"), "utf8");
      assert.ok(entrypoint.includes("backant skill show"));
      assert.ok(entrypoint.includes("backant skill show --ref project-definitions"));
      assert.ok(!fs.existsSync(path.join(target, root, "references")));
    }
    assert.equal(
      fs.readFileSync(path.join(target, ".agents/skills/bestudio/SKILL.md"), "utf8"),
      fs.readFileSync(path.join(target, ".claude/skills/bestudio/SKILL.md"), "utf8")
    );
  });

  it("preserves an existing AGENTS.md and appends the Backant section", () => {
    const parent = makeTemp();
    const target = path.join(parent, "existing-project");
    fs.mkdirSync(target, { recursive: true });
    const originalAgents = "# Existing project instructions\n\nKeep these rules.\n";
    writeText(path.join(target, "AGENTS.md"), originalAgents);
    const originalConfig = '{"name":"keep-this-config"}\n';
    writeText(path.join(target, "bestudio.config.json"), originalConfig);

    runInit(parent, "existing-project");

    const agents = fs.readFileSync(path.join(target, "AGENTS.md"), "utf8");
    assert.ok(agents.startsWith(originalAgents));
    assert.ok(agents.includes(BACKANT_AGENTS_START));
    assert.ok(agents.includes(BACKANT_AGENTS_END));
    assert.equal(fs.readFileSync(path.join(target, "bestudio.config.json"), "utf8"), originalConfig);
    assert.ok(fs.existsSync(path.join(target, "routes", "hello", "route.json")));
  });

  it("does not append a second section when Backant instructions already exist", () => {
    const parent = makeTemp();
    const target = path.join(parent, "marked-project");
    fs.mkdirSync(target, { recursive: true });
    const existingAgents = `# Project instructions\n\n${BACKANT_AGENTS_START}\nExisting Backant guidance.\n${BACKANT_AGENTS_END}\n`;
    writeText(path.join(target, "AGENTS.md"), existingAgents);

    runInit(parent, "marked-project");

    const agents = fs.readFileSync(path.join(target, "AGENTS.md"), "utf8");
    assert.equal(agents, existingAgents);
    assert.equal(countOccurrences(agents, BACKANT_AGENTS_START), 1);
    assert.equal(countOccurrences(agents, BACKANT_AGENTS_END), 1);
  });

  it("is idempotent when init is run again", () => {
    const parent = makeTemp();
    runInit(parent, "repeat-project");
    const target = path.join(parent, "repeat-project");
    const trackedFiles = [
      "AGENTS.md",
      "bestudio.config.json",
      "routes/hello/route.json",
      "routes/hello/action.ts",
      ".agents/skills/bestudio/SKILL.md",
      ".claude/skills/bestudio/SKILL.md",
    ];
    const before = new Map(trackedFiles.map((relativePath) => [
      relativePath,
      fs.readFileSync(path.join(target, relativePath), "utf8"),
    ]));

    runInit(parent, "repeat-project");

    for (const [relativePath, contents] of before) {
      assert.equal(fs.readFileSync(path.join(target, relativePath), "utf8"), contents);
    }
    const agents = fs.readFileSync(path.join(target, "AGENTS.md"), "utf8");
    assert.equal(countOccurrences(agents, BACKANT_AGENTS_START), 1);
    assert.equal(countOccurrences(agents, BACKANT_AGENTS_END), 1);
  });

  it("preserves an existing agent skill instead of replacing user edits", () => {
    const parent = makeTemp();
    const target = path.join(parent, "custom-skill-project");
    const customSkill = "---\nname: bestudio\ndescription: Custom project-specific guidance\n---\n\nKeep this text.\n";
    writeText(path.join(target, ".agents/skills/bestudio/SKILL.md"), customSkill);

    runInit(parent, "custom-skill-project");

    assert.equal(
      fs.readFileSync(path.join(target, ".agents/skills/bestudio/SKILL.md"), "utf8"),
      customSkill
    );
    assert.ok(fs.existsSync(path.join(target, ".claude/skills/bestudio/SKILL.md")));
  });

  it("scaffolds a valid SaaS starter project with --template saas", () => {
    const parent = makeTemp();
    execFileSync("node", [cliPath, "init", "saas-starter", "--template", "saas"], {
      cwd: parent,
      encoding: "utf8",
    });

    const target = path.join(parent, "saas-starter");
    assert.ok(fs.existsSync(path.join(target, "models", "Task", "model.json")));
    assert.ok(fs.existsSync(path.join(target, "routes", "tasks-list", "route.json")));
    assert.ok(fs.existsSync(path.join(target, "routes", "tasks-create", "route.json")));

    const validateOutput = execFileSync("node", [cliPath, "validate"], {
      cwd: target,
      encoding: "utf8",
    });
    assert.ok(validateOutput.includes("valid") || validateOutput.includes("✔"));
  });

});
