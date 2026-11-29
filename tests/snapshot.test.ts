import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import path from "path";
import { generateSnapshot } from "../src/commands/snapshot.js";
import { calculateAlgorithmHash } from "../src/utils/hash-utils.js";
import {
  createTempDir,
  cleanupTempDir,
  createSampleProject,
  writeJson,
} from "./helpers/fixture-builder.js";

const EXPECTED_ALGORITHM_HASH =
  "5a5bc9eb50631ba6b6b944eaa703e7133fa17fc3031ef23e214bb311bfdbeaf9";

describe("snapshot & hash-utils", () => {
  const tempDirs: string[] = [];

  function makeTemp(): string {
    const dir = createTempDir("bestudio-snapshot-");
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    while (tempDirs.length > 0) {
      cleanupTempDir(tempDirs.pop()!);
    }
  });

  it("keeps ALGORITHM_HASH exact for backend wire compatibility", () => {
    assert.equal(calculateAlgorithmHash(), EXPECTED_ALGORITHM_HASH);
  });

  it("generates deterministic snapshot with flows, flow routes without actionId, actions, jobs, models, services, assets", () => {
    const root = makeTemp();
    createSampleProject(root);

    // Pre-existing .bestudio/snapshot.json metadata should be preserved
    writeJson(path.join(root, ".bestudio", "snapshot.json"), {
      snapshotFormatVersion: 1,
      serverId: "srv-existing-1",
      version: 3,
      createdAt: "2026-01-01T00:00:00.000Z",
      pushedAt: "2026-01-02T00:00:00.000Z",
    });

    const snap1 = generateSnapshot(root);
    const snap2 = generateSnapshot(root);

    assert.equal(snap1.project.name, "sample-api");
    assert.equal(snap1.flows?.length, 1);
    assert.equal(snap1.flows?.[0].id, "welcome-user");
    assert.equal(snap1.flows?.[0].file.entry, "flows/welcome-user/flow.json");
    assert.equal(snap1.flows?.[0].flow.entry, "triggerNode");

    const flowRoute = snap1.routes.find((r) => r.path === "/welcome-user");
    assert.ok(flowRoute);
    assert.equal(flowRoute.flowId, "welcome-user");
    assert.equal(flowRoute.actionId, undefined);

    const actionRoute = snap1.routes.find((r) => r.path === "/hello");
    assert.ok(actionRoute);
    assert.equal(actionRoute.actionId, "action-GET:/hello");

    assert.equal(snap1.actions?.length, 1);
    assert.equal(snap1.jobs?.length, 1);
    assert.equal(snap1.models?.length, 1);
    assert.ok(snap1.services?.tts);
    assert.ok(snap1.assets?.enabled);

    assert.equal(snap1.hashes?.algorithm, EXPECTED_ALGORITHM_HASH);
    assert.deepEqual(snap1.hashes, snap2.hashes);

    // Preserved metadata
    assert.equal(snap1.serverId, "srv-existing-1");
    assert.equal(snap1.version, 3);
    assert.equal(snap1.createdAt, "2026-01-01T00:00:00.000Z");
    assert.equal(snap1.pushedAt, "2026-01-02T00:00:00.000Z");
  });

  it("throws Error when bestudio.config.json is missing instead of exiting", () => {
    const root = makeTemp();
    assert.throws(() => generateSnapshot(root), /bestudio\.config\.json not found/);
  });
});
