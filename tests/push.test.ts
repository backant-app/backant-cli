import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import {
  generatePushSnapshot,
  pushSnapshot,
  pushCommand,
} from "../src/commands/push.js";
import { calculateAlgorithmHash } from "../src/utils/hash-utils.js";
import {
  createTempDir,
  cleanupTempDir,
  createSampleProject,
  startMockServer,
  MockServerHandle,
} from "./helpers/fixture-builder.js";

class ExitSignal extends Error {
  constructor(public readonly code: number | undefined) {
    super(`process.exit(${code})`);
  }
}

async function withoutCliOutput<T>(run: () => Promise<T>): Promise<T> {
  const originalLog = console.log;
  const originalWarn = console.warn;
  const originalError = console.error;
  console.log = () => {};
  console.warn = () => {};
  console.error = () => {};
  try {
    return await run();
  } finally {
    console.log = originalLog;
    console.warn = originalWarn;
    console.error = originalError;
  }
}

describe("push", () => {
  const tempDirs: string[] = [];
  const servers: MockServerHandle[] = [];
  const originalHome = process.env.HOME;
  const originalUrl = process.env.BESTUDIO_API_URL;
  const originalToken = process.env.BESTUDIO_TOKEN;
  const originalEnv = process.env.BESTUDIO_ENV;

  function makeTemp(): string {
    const dir = createTempDir("bestudio-push-");
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    process.env.HOME = originalHome;
    if (originalUrl === undefined) delete process.env.BESTUDIO_API_URL;
    else process.env.BESTUDIO_API_URL = originalUrl;
    if (originalToken === undefined) delete process.env.BESTUDIO_TOKEN;
    else process.env.BESTUDIO_TOKEN = originalToken;
    if (originalEnv === undefined) delete process.env.BESTUDIO_ENV;
    else process.env.BESTUDIO_ENV = originalEnv;

    while (servers.length > 0) {
      await servers.pop()!.close();
    }
    while (tempDirs.length > 0) {
      cleanupTempDir(tempDirs.pop()!);
    }
  });

  it("generatePushSnapshot produces flows, flow routes without actionId, actions, jobs, models, services, and assets", () => {
    const root = makeTemp();
    createSampleProject(root);

    const snap = generatePushSnapshot(root, {
      name: "sample-api",
      version: "0.1.0",
      schemaVersion: 2,
      autoFormat: true,
    });

    assert.equal(snap.project.name, "sample-api");
    assert.equal(snap.project.schemaVersion, 2);
    assert.equal(snap.flows?.length, 1);
    assert.equal(snap.flows?.[0].id, "welcome-user");

    const flowRoute = snap.routes.find((r) => r.path === "/welcome-user");
    assert.ok(flowRoute);
    assert.equal(flowRoute.flowId, "welcome-user");
    assert.equal(flowRoute.actionId, undefined);
    assert.equal("actionId" in flowRoute, false);

    assert.equal(snap.actions?.length, 1);
    assert.equal(snap.jobs?.length, 1);
    assert.equal(snap.models?.length, 1);
    assert.ok(snap.services?.tts);
    assert.ok(snap.assets?.enabled);
  });

  it("pushSnapshot defaults to env='dev' for 5-arg callers, supports custom env, rejects invalid env, and attaches non-enumerable __meta", async () => {
    const root = makeTemp();
    createSampleProject(root);
    const snap = generatePushSnapshot(root, {
      name: "sample-api",
      version: "0.1.0",
      schemaVersion: 2,
    });
    const algoHash = calculateAlgorithmHash();

    const server = await startMockServer((_req, res) => {
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          success: true,
          data: { serverId: "srv-123", version: 2 },
          results: {
            routes: { success: true, hash: "r-hash" },
            flows: { success: true },
          },
        })
      );
    });
    servers.push(server);

    // 5-arg backward-compatible call
    const resDefault = await pushSnapshot(
      server.url,
      "tok-1",
      snap,
      algoHash,
      {}
    );
    assert.equal(server.requests[0].headers.authorization, "Bearer tok-1");
    assert.equal(server.requests[0].bodyJson.env, "dev");
    assert.equal(
      server.requests[0].bodyJson.domains.flows.snapshot[0].id,
      "welcome-user"
    );
    assert.deepEqual(Object.keys(resDefault || {}), ["routes", "flows"]);
    assert.equal((resDefault as any).__meta.serverId, "srv-123");
    assert.equal((resDefault as any).__meta.version, 2);

    // 6-arg custom env call
    await pushSnapshot(server.url, "tok-2", snap, algoHash, {}, "staging");
    assert.equal(server.requests[1].bodyJson.env, "staging");

    // Invalid env throws
    await assert.rejects(
      () =>
        pushSnapshot(
          server.url,
          "tok-3",
          snap,
          algoHash,
          {},
          "invalid-env" as any
        ),
      /Invalid environment/
    );
  });

  it("pushCommand works with explicit options and captures serverId", async () => {
    const root = makeTemp();
    const emptyHome = makeTemp();
    createSampleProject(root);
    process.env.HOME = emptyHome;

    const server = await startMockServer((_req, res) => {
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          success: true,
          data: { serverId: "srv-captured-99", version: 1 },
          results: {
            routes: { success: true, hash: "r-h" },
            actions: { success: true, hash: "a-h" },
            jobs: { success: true, hash: "j-h" },
            models: { success: true, hash: "m-h" },
            flows: { success: true },
            services: { success: true },
            assets: { success: true },
          },
        })
      );
    });
    servers.push(server);

    // 1. Explicit options
    await withoutCliOutput(() => pushCommand({
      projectRoot: root,
      url: server.url,
      token: "flag-token",
      env: "prod",
      force: true,
    }));

    assert.equal(server.requests.length, 1);
    assert.equal(server.requests[0].bodyJson.env, "prod");
    assert.equal(server.requests[0].headers.authorization, "Bearer flag-token");

    const savedSnapshot = JSON.parse(
      fs.readFileSync(path.join(root, ".bestudio", "snapshot.json"), "utf-8")
    );
    assert.equal(savedSnapshot.serverId, "srv-captured-99");
    assert.equal(savedSnapshot.version, 1);
    const savedFlowRoute = savedSnapshot.routes.find(
      (r: any) => r.path === "/welcome-user"
    );
    assert.ok(savedFlowRoute);
    assert.equal(savedFlowRoute.flowId, "welcome-user");
    assert.equal("actionId" in savedFlowRoute, false);

    const liveModels = fs.readFileSync(
      path.join(root, ".bestudio", "live-models.ts"),
      "utf-8"
    );
    assert.match(liveModels, /export const SERVER_ID = "srv-captured-99";/);
    assert.ok(liveModels.includes(`export const BASE_URL = "${server.url}";`));
  });

  it("pushCommand surfaces conflict and error on flows, services, and assets and exits 1", async () => {
    const root = makeTemp();
    const emptyHome = makeTemp();
    createSampleProject(root);
    process.env.HOME = emptyHome;

    const origExit = process.exit;
    try {
      process.exit = ((code?: number) => {
        throw new ExitSignal(code);
      }) as any;

      await withoutCliOutput(async () => {
        // Case 1: flows conflict
        await assert.rejects(
          () =>
            pushCommand(
              {
                projectRoot: root,
                url: "http://127.0.0.1:1",
                token: "t",
                env: "dev",
              },
              {
                pushSnapshot: async () => ({
                  routes: { success: true },
                  flows: { conflict: true, reason: "Flow modified remotely" },
                }),
              }
            ),
          (err: any) => err instanceof ExitSignal && err.code === 1
        );

        // Case 2: services error
        await assert.rejects(
          () =>
            pushCommand(
              {
                projectRoot: root,
                url: "http://127.0.0.1:1",
                token: "t",
                env: "dev",
              },
              {
                pushSnapshot: async () => ({
                  routes: { success: true },
                  services: { success: false, error: "Invalid service schema" },
                }),
              }
            ),
          (err: any) => err instanceof ExitSignal && err.code === 1
        );

        // Case 3: assets error
        await assert.rejects(
          () =>
            pushCommand(
              {
                projectRoot: root,
                url: "http://127.0.0.1:1",
                token: "t",
                env: "dev",
              },
              {
                pushSnapshot: async () => ({
                  routes: { success: true },
                  assets: { success: false, error: "Assets quota exceeded" },
                }),
              }
            ),
          (err: any) => err instanceof ExitSignal && err.code === 1
        );
      });
    } finally {
      process.exit = origExit;
    }
  });
});
