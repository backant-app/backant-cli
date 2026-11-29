import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import {
  writeRoutesFromSnapshot,
  writeFlowsFromSnapshot,
  writeSnapshotToWorkspace,
} from "../src/utils/snapshot-writer.js";
import { pullCommand } from "../src/commands/pull.js";
import {
  createTempDir,
  cleanupTempDir,
  createWelcomeUserFlowJson,
  writeJson,
  startMockServer,
  MockServerHandle,
} from "./helpers/fixture-builder.js";

describe("snapshot-writer & pull", () => {
  const tempDirs: string[] = [];
  const servers: MockServerHandle[] = [];
  const originalHome = process.env.HOME;

  function makeTemp(): string {
    const dir = createTempDir("bestudio-pull-");
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    process.env.HOME = originalHome;
    while (servers.length > 0) {
      await servers.pop()!.close();
    }
    while (tempDirs.length > 0) {
      cleanupTempDir(tempDirs.pop()!);
    }
  });

  it("writeRoutesFromSnapshot preserves flow routes and writes action routes properly", () => {
    const root = makeTemp();

    // Existing disk route.json without flowId in pulled snapshot fallback test
    writeJson(path.join(root, "routes", "legacy-flow", "route.json"), {
      method: "POST",
      path: "/legacy-flow",
      flow: "welcome-user",
    });

    writeRoutesFromSnapshot(
      {
        routes: [
          {
            id: "GET:/hello",
            method: "GET",
            path: "/hello",
            actionId: "action-GET:/hello",
            file: { entry: "routes/hello/route.json" },
          },
          {
            id: "POST:/welcome-user",
            method: "POST",
            path: "/welcome-user",
            flowId: "welcome-user",
            file: { entry: "routes/welcome-user/route.json" },
          },
          {
            id: "POST:/legacy-flow",
            method: "POST",
            path: "/legacy-flow",
            file: { entry: "routes/legacy-flow/route.json" },
          },
        ],
      },
      root
    );

    const actionRoute = JSON.parse(
      fs.readFileSync(path.join(root, "routes", "hello", "route.json"), "utf-8")
    );
    assert.deepEqual(actionRoute, {
      method: "GET",
      path: "/hello",
      action: "./action.ts",
    });

    const flowRoute = JSON.parse(
      fs.readFileSync(
        path.join(root, "routes", "welcome-user", "route.json"),
        "utf-8"
      )
    );
    assert.deepEqual(flowRoute, {
      method: "POST",
      path: "/welcome-user",
      flow: "welcome-user",
    });
    assert.equal("action" in flowRoute, false);

    const legacyFlowRoute = JSON.parse(
      fs.readFileSync(
        path.join(root, "routes", "legacy-flow", "route.json"),
        "utf-8"
      )
    );
    assert.deepEqual(legacyFlowRoute, {
      method: "POST",
      path: "/legacy-flow",
      flow: "welcome-user",
    });
  });

  it("writeFlowsFromSnapshot and writeSnapshotToWorkspace write flows and block path traversal", () => {
    const root = makeTemp();
    const flowJson = createWelcomeUserFlowJson();

    writeSnapshotToWorkspace(
      {
        flows: [
          {
            id: "welcome-user",
            name: "welcome-user",
            flow: flowJson,
            file: { entry: "flows/welcome-user/flow.json" },
          },
          {
            id: "evil",
            name: "evil",
            flow: flowJson,
            file: { entry: "../outside-flow.json" },
          },
        ],
      },
      root,
      "flows"
    );

    const written = JSON.parse(
      fs.readFileSync(
        path.join(root, "flows", "welcome-user", "flow.json"),
        "utf-8"
      )
    );
    assert.equal(written.entry, "triggerNode");
    assert.equal(
      fs.existsSync(path.resolve(root, "../outside-flow.json")),
      false
    );
  });

  it("pullCommand supports --env/--url/--token, handles flows gracefully on older 400 backends, and preserves flows/services/assets", async () => {
    const root = makeTemp();
    const emptyHome = makeTemp();
    process.env.HOME = emptyHome;

    const flowJson = createWelcomeUserFlowJson();
    writeJson(path.join(root, "bestudio.config.json"), {
      name: "pull-test",
      version: "0.1.0",
      schemaVersion: 1,
      autoFormat: true,
    });
    writeJson(path.join(root, ".bestudio", "snapshot.json"), {
      snapshotFormatVersion: 1,
      serverId: "srv-pull-1",
      project: { name: "pull-test" },
      routes: [],
      actions: [],
      jobs: [],
      models: [],
      flows: [{ id: "welcome-user", name: "welcome-user", flow: flowJson }],
      services: { tts: { enabled: true } },
      assets: { enabled: true },
    });

    const server = await startMockServer((req, res) => {
      const parsed = new URL(req.url, "http://127.0.0.1");
      const domain = parsed.searchParams.get("domain");
      res.setHeader("Content-Type", "application/json");

      if (domain === "flows") {
        res.statusCode = 400;
        res.end(
          JSON.stringify({
            success: false,
            error: "Domain must be one of: routes, actions, jobs, models",
          })
        );
        return;
      }

      const snapshotData =
        domain === "routes"
          ? [
              {
                id: "POST:/welcome-user",
                method: "POST",
                path: "/welcome-user",
                flowId: "welcome-user",
                file: { entry: "routes/welcome-user/route.json" },
              },
            ]
          : [];

      res.end(
        JSON.stringify({
          success: true,
          data: {
            domain,
            snapshot: snapshotData,
            currentHash: `hash-${domain}`,
            algorithmHash: "algo",
          },
        })
      );
    });
    servers.push(server);

    await pullCommand(undefined, {
      projectRoot: root,
      url: server.url,
      token: "pull-token",
      env: "staging",
    });

    assert.ok(server.requests.every((r) => r.url.includes("env=staging")));
    const updatedRoute = JSON.parse(
      fs.readFileSync(
        path.join(root, "routes", "welcome-user", "route.json"),
        "utf-8"
      )
    );
    assert.deepEqual(updatedRoute, {
      method: "POST",
      path: "/welcome-user",
      flow: "welcome-user",
    });

    const updatedSnapshot = JSON.parse(
      fs.readFileSync(path.join(root, ".bestudio", "snapshot.json"), "utf-8")
    );
    assert.equal(updatedSnapshot.flows.length, 1);
    assert.equal(updatedSnapshot.services.tts.enabled, true);
    assert.equal(updatedSnapshot.assets.enabled, true);
  });
});
