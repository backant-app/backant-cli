import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import {
  scanFlows,
  scanFlowsDetailed,
} from "../src/utils/flow-scanner.js";
import {
  createTempDir,
  cleanupTempDir,
  createWelcomeUserFlowJson,
  writeJson,
  writeText,
} from "./helpers/fixture-builder.js";

describe("flow-scanner", () => {
  const tempDirs: string[] = [];

  function makeTemp(): string {
    const dir = createTempDir("bestudio-flow-scanner-");
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    while (tempDirs.length > 0) {
      cleanupTempDir(tempDirs.pop()!);
    }
  });

  it("scans valid flows/welcome-user/flow.json cleanly", () => {
    const root = makeTemp();
    const flowJson = createWelcomeUserFlowJson();
    writeJson(path.join(root, "flows", "welcome-user", "flow.json"), flowJson);

    const detailed = scanFlowsDetailed(root);
    assert.equal(detailed.errors.length, 0);
    assert.equal(detailed.warnings.length, 0);
    assert.equal(detailed.flows.length, 1);
    assert.equal(detailed.flows[0].id, "welcome-user");
    assert.equal(detailed.flows[0].name, "welcome-user");
    assert.equal(detailed.flows[0].filePath, "flows/welcome-user/flow.json");
    assert.equal(detailed.flows[0].flow.entry, "triggerNode");

    const compat = scanFlows(root);
    assert.equal(compat.length, 1);
    assert.equal(compat[0].id, "welcome-user");
  });

  it("returns empty arrays when flows/ directory is missing or is a regular file", () => {
    const rootMissing = makeTemp();
    const resMissing = scanFlowsDetailed(rootMissing);
    assert.deepEqual(resMissing, { flows: [], errors: [], warnings: [] });
    assert.deepEqual(scanFlows(rootMissing), []);

    const rootFile = makeTemp();
    writeText(path.join(rootFile, "flows"), "not-a-directory");
    const resFile = scanFlowsDetailed(rootFile);
    assert.deepEqual(resFile, { flows: [], errors: [], warnings: [] });
  });

  it("warns and skips subdirectories missing flow.json and ignores top-level files", () => {
    const root = makeTemp();
    fs.mkdirSync(path.join(root, "flows", "empty-dir"), { recursive: true });
    writeText(path.join(root, "flows", "README.txt"), "notes");

    const detailed = scanFlowsDetailed(root);
    assert.equal(detailed.flows.length, 0);
    assert.equal(detailed.errors.length, 0);
    assert.equal(detailed.warnings.length, 1);
    assert.equal(detailed.warnings[0].path, "flows/empty-dir/");
    assert.match(detailed.warnings[0].message, /flow\.json not found/);
  });

  it("reports malformed JSON, non-object JSON, missing entry, and missing/invalid nodes as errors and omits from flows", () => {
    const root = makeTemp();
    writeText(path.join(root, "flows", "bad-json", "flow.json"), "{ invalid");
    writeText(path.join(root, "flows", "null-json", "flow.json"), "null");
    writeJson(path.join(root, "flows", "array-json", "flow.json"), []);
    writeJson(path.join(root, "flows", "missing-entry", "flow.json"), {
      nodes: {},
    });
    writeJson(path.join(root, "flows", "missing-nodes", "flow.json"), {
      entry: "start",
    });

    const detailed = scanFlowsDetailed(root);
    assert.equal(detailed.flows.length, 0);
    assert.equal(detailed.errors.length, 5);
    assert.ok(
      detailed.errors.some(
        (e) =>
          e.path === "flows/bad-json/flow.json" &&
          /JSON parse error/.test(e.message)
      )
    );
    assert.ok(
      detailed.errors.some(
        (e) =>
          e.path === "flows/null-json/flow.json" &&
          /root must be a JSON object/.test(e.message)
      )
    );
    assert.ok(
      detailed.errors.some(
        (e) =>
          e.path === "flows/array-json/flow.json" &&
          /root must be a JSON object/.test(e.message)
      )
    );
    assert.ok(
      detailed.errors.some(
        (e) =>
          e.path === "flows/missing-entry/flow.json" &&
          /missing entry/.test(e.message)
      )
    );
    assert.ok(
      detailed.errors.some(
        (e) =>
          e.path === "flows/missing-nodes/flow.json" &&
          /missing or invalid nodes/.test(e.message)
      )
    );

    const compat = scanFlows(root);
    assert.equal(compat.length, 0);
  });
});
