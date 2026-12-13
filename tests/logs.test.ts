import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { cleanupTempDir, createTempDir, startMockServer, type MockServerHandle } from "./helpers/fixture-builder.js";

const execFileAsync = promisify(execFile);
const dirname = path.dirname(fileURLToPath(import.meta.url));
const cliRoot = path.resolve(dirname, "../..");
const bin = path.join(cliRoot, "bin", "backant.js");

describe("logs CLI commands", () => {
  const temporary: string[] = [];
  const servers: MockServerHandle[] = [];
  afterEach(async () => {
    while (servers.length) await servers.pop()!.close();
    while (temporary.length) cleanupTempDir(temporary.pop()!);
  });

  it("uses the selected server/environment for list and scoped get, keeping bodies out of list and redacted in get", async () => {
    const log = {
      executionId: "exec-123",
      actionId: "action-1",
      startTime: "2026-11-28T10:00:00.000Z",
      request: { method: "POST", path: "/hello", body: { density: "high", password: "secret" } },
      response: { status: 200, body: { segmentCount: 3, token: "secret-token" } },
    };
    const server = await startMockServer((req, res) => {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ success: true, data: req.url?.includes("exec-123") ? log : [log], pagination: { page: 1, pageSize: 50, total: 1, totalPages: 1 } }));
    });
    servers.push(server);
    const home = createTempDir("bestudio-logs-home-");
    temporary.push(home);
    const env = { ...process.env, HOME: home, USERPROFILE: home };
    const shared = ["--url", server.url, "--token", "test-token", "--server", "server-test-123", "--env", "dev", "--json"];

    const listed = await execFileAsync("node", [bin, "logs", "list", "--since", "1h", ...shared], { env, encoding: "utf8" });
    const listJson = JSON.parse(listed.stdout);
    assert.equal(listJson.logs[0].executionId, "exec-123");
    assert.equal(listJson.logs[0].request.body, undefined);
    assert.equal(listJson.logs[0].response.body, undefined);
    assert.match(server.requests[0].url, /since=1h/);
    assert.match(server.requests[0].url, /serverId=server-test-123/);
    assert.match(server.requests[0].url, /env=dev/);

    await execFileAsync("node", [bin, "logs", "list", "--since", "7d", "--errors", "--status", "500", "--trace", "tr_5191c4e08c0002ba", ...shared], { env, encoding: "utf8" });
    assert.match(server.requests[1].url, /since=7d/);
    assert.match(server.requests[1].url, /errors=true/);
    assert.match(server.requests[1].url, /status=500/);
    assert.match(server.requests[1].url, /traceId=tr_5191c4e08c0002ba/);

    const fetched = await execFileAsync("node", [bin, "logs", "get", "exec-123", ...shared], { env, encoding: "utf8" });
    const getJson = JSON.parse(fetched.stdout);
    assert.equal(getJson.log.executionId, "exec-123");
    assert.deepEqual(getJson.log.request.body, { density: "high", password: "[REDACTED]" });
    assert.deepEqual(getJson.log.response.body, { segmentCount: 3, token: "[REDACTED]" });
    assert.match(server.requests[2].url, /execution-logs\/exec-123\?serverId=server-test-123/);
  });
});
