import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import { execFileSync, execFile } from "child_process";
import { promisify } from "util";
import { fileURLToPath } from "url";

const execFileAsync = promisify(execFile);
import {
  createTempDir,
  cleanupTempDir,
  createSampleProject,
  startMockServer,
  MockServerHandle,
} from "./helpers/fixture-builder.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
// From dist-test/tests/cli-smoke.test.js -> project root is ../..
const CLI_ROOT = path.resolve(__dirname, "../..");
const BIN_PATH = path.join(CLI_ROOT, "bin", "backant.js");

describe("cli-smoke (compiled bin/backant.js)", () => {
  const tempDirs: string[] = [];
  const servers: MockServerHandle[] = [];

  function makeTemp(): string {
    const dir = createTempDir("bestudio-smoke-");
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()!.close();
    }
    while (tempDirs.length > 0) {
      cleanupTempDir(tempDirs.pop()!);
    }
  });

  it("runs --help, validate, snapshot --out, and push --url/--token/--env against local mock server with isolated HOME", async () => {
    const root = makeTemp();
    const emptyHome = makeTemp();
    createSampleProject(root);

    const isolatedEnv = {
      ...process.env,
      HOME: emptyHome,
      USERPROFILE: emptyHome,
    };

    const helpOut = execFileSync("node", [BIN_PATH, "--help"], {
      cwd: root,
      env: isolatedEnv,
      encoding: "utf-8",
    });
    assert.match(helpOut, /Usage: backant/);
    assert.match(helpOut, /Backant CLI/);
    assert.match(helpOut, /validate/);
    assert.match(helpOut, /snapshot/);
    assert.match(helpOut, /push/);

    const validateOut = execFileSync("node", [BIN_PATH, "validate"], {
      cwd: root,
      env: isolatedEnv,
      encoding: "utf-8",
    });
    assert.match(validateOut, /Flows validated: 1/);
    assert.match(validateOut, /Validation successful/);

    const customOutPath = path.join(root, ".bestudio", "custom-snap.json");
    execFileSync(
      "node",
      [BIN_PATH, "snapshot", "--out", ".bestudio/custom-snap.json"],
      {
        cwd: root,
        env: isolatedEnv,
        encoding: "utf-8",
      }
    );
    const snapJson = JSON.parse(fs.readFileSync(customOutPath, "utf-8"));
    assert.equal(snapJson.flows.length, 1);

    const server = await startMockServer((_req, res) => {
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          success: true,
          data: { serverId: "smoke-srv-1", version: 1 },
          results: {
            routes: { success: true },
            actions: { success: true },
            jobs: { success: true },
            models: { success: true },
            flows: { success: true },
            services: { success: true },
            assets: { success: true },
          },
        })
      );
    });
    servers.push(server);

    const { stdout: pushOut } = await execFileAsync(
      "node",
      [
        BIN_PATH,
        "push",
        "--url",
        server.url,
        "--token",
        "smoke-tok",
        "--env",
        "staging",
        "--force",
      ],
      {
        cwd: root,
        env: isolatedEnv,
        encoding: "utf-8",
      }
    );
    assert.match(pushOut, /Push completed successfully/);
    assert.equal(server.requests.length, 1);
    assert.equal(server.requests[0].bodyJson.env, "staging");
    assert.equal(
      server.requests[0].bodyJson.domains.flows.snapshot[0].id,
      "welcome-user"
    );
  });
});
