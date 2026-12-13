import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import http from "node:http";

const execFileAsync = promisify(execFile);
import { handleMcpMessage, MCP_TOOLS } from "../src/commands/mcp.js";
import { initializeProject } from "../src/commands/init.js";

describe("backant mcp server & backant data export", () => {
  it("handles MCP initialize, ping, tools/list, and backant_skill_read / backant_validate", async () => {
    const initResp = await handleMcpMessage({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2024-11-05" },
    });
    assert.ok(initResp && !initResp.error);
    assert.equal((initResp.result as any).serverInfo.name, "backant-mcp");

    const pingResp = await handleMcpMessage({ jsonrpc: "2.0", id: 2, method: "ping" });
    assert.deepEqual(pingResp?.result, {});

    const notifResp = await handleMcpMessage({
      jsonrpc: "2.0",
      method: "notifications/initialized",
    });
    assert.equal(notifResp, null);

    const listResp = await handleMcpMessage({ jsonrpc: "2.0", id: 3, method: "tools/list" });
    assert.equal((listResp?.result as any).tools.length, MCP_TOOLS.length);

    const skillResp = await handleMcpMessage({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "backant_skill_read", arguments: { reference: "main" } },
    });
    assert.ok(!(skillResp?.result as any).isError);
    assert.match((skillResp?.result as any).content[0].text, /Backant/i);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "backant-mcp-test-"));
    try {
      const projectDir = initializeProject("demo-app", tmpDir, { template: "saas" });

      const validateResp = await handleMcpMessage({
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: { name: "backant_validate", arguments: { projectDir } },
      });
      assert.ok(!(validateResp?.result as any).isError);
      const parsed = JSON.parse((validateResp?.result as any).content[0].text);
      assert.equal(parsed.valid, true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("exports live model records to NDJSON + manifest.json via `backant data export`", async () => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      res.setHeader("Content-Type", "application/json");
      if (url.pathname === "/api/database-explorer/models") {
        res.end(JSON.stringify({ success: true, data: { models: ["Task"] } }));
        return;
      }
      if (url.pathname.startsWith("/api/database-explorer/models/Task/schema")) {
        res.end(
          JSON.stringify({
            success: true,
            data: {
              modelName: "Task",
              fields: [
                { name: "title", type: "string" },
                { name: "apiSecret", type: "string", sensitive: true },
              ],
            },
          })
        );
        return;
      }
      if (url.pathname === "/api/database-explorer/collections/modelData/query") {
        res.end(
          JSON.stringify({
            success: true,
            data: {
              documents: [
                {
                  _id: "65f000000000000000000001",
                  serverId: "server-test-1",
                  env: "dev",
                  modelName: "Task",
                  data: { id: "t1", title: "Ship MCP", apiSecret: "top-secret-value" },
                },
              ],
              pagination: { page: 1, pageSize: 500, total: 1, totalPages: 1 },
            },
          })
        );
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ success: false, error: "Not found" }));
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "backant-export-test-"));
    const outDir = path.join(tmpDir, "dump");

    try {
      const binPath = path.resolve(process.cwd(), "bin/backant.js");
      const { stdout: raw } = await execFileAsync(
        process.execPath,
        [
          binPath,
          "data",
          "export",
          "--server",
          "server-test-1",
          "--env",
          "dev",
          "--url",
          `http://127.0.0.1:${port}`,
          "--token",
          "test-token",
          "--out",
          outDir,
          "--json",
        ],
        { encoding: "utf8", env: { ...process.env, HOME: tmpDir } }
      );

      const summary = JSON.parse(raw);
      assert.equal(summary.totalRecords, 1);
      assert.equal(summary.models.length, 1);
      assert.equal(summary.models[0].name, "Task");

      const ndjson = fs.readFileSync(path.join(outDir, "Task.ndjson"), "utf8").trim();
      const exportedDoc = JSON.parse(ndjson);
      assert.equal(exportedDoc.data.title, "Ship MCP");
      assert.notEqual(exportedDoc.data.apiSecret, "top-secret-value");

      const manifest = JSON.parse(fs.readFileSync(path.join(outDir, "manifest.json"), "utf8"));
      assert.equal(manifest.format, "ndjson");
      assert.equal(manifest.totalRecords, 1);
    } finally {
      server.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("supports backant_inspect_project, backant_logs_list, backant_logs_get, and backant_call_endpoint", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "backant-mcp-tools-"));
    const projectDir = initializeProject("mcp-demo", tmpDir, { template: "saas" });

    let seenEndpointAuth: string | undefined;
    const server = http.createServer((req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      if (url.pathname === "/execution-logs" || url.pathname === "/api/execution-logs") {
        res.setHeader("Content-Type", "application/json");
        res.end(
          JSON.stringify({
            success: true,
            data: [
              {
                executionId: "exec_1",
                actionId: "POST /orders",
                startTime: "2026-12-13T10:00:00.000Z",
                request: { method: "POST", path: "/orders", body: { item: "book" } },
                response: { status: 201, body: { id: "ord_1" } },
              },
            ],
            pagination: { page: 1, pageSize: 50, total: 1, totalPages: 1 },
          })
        );
        return;
      }
      if (url.pathname === "/execution-logs/exec_1" || url.pathname === "/api/execution-logs/exec_1") {
        res.setHeader("Content-Type", "application/json");
        res.end(
          JSON.stringify({
            success: true,
            data: {
              executionId: "exec_1",
              actionId: "POST /orders",
              request: { method: "POST", path: "/orders", body: { item: "book", apiKey: "secret-key" } },
              response: { status: 201, body: { id: "ord_1" } },
            },
          })
        );
        return;
      }
      if (url.pathname === "/server-test-1/dev/orders") {
        seenEndpointAuth = typeof req.headers.authorization === "string" ? req.headers.authorization : undefined;
        let rawBody = "";
        req.on("data", (chunk) => {
          rawBody += chunk;
        });
        req.on("end", () => {
          res.statusCode = 201;
          res.setHeader("Content-Type", "application/json");
          res.setHeader("x-trace-id", "tr_mcp_123");
          res.setHeader("set-cookie", "session=secret-cookie; HttpOnly");
          res.end(
            JSON.stringify({
              ok: true,
              receivedQuery: url.searchParams.get("dryRun"),
              receivedBody: rawBody ? JSON.parse(rawBody) : null,
            })
          );
        });
        return;
      }
      res.statusCode = 404;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ success: false, error: "Not found" }));
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    const apiUrl = `http://127.0.0.1:${port}`;

    try {
      const inspectResp = await handleMcpMessage({
        jsonrpc: "2.0",
        id: 10,
        method: "tools/call",
        params: { name: "backant_inspect_project", arguments: { projectDir } },
      });
      assert.ok(!(inspectResp?.result as any).isError);
      const inspected = JSON.parse((inspectResp?.result as any).content[0].text);
      assert.ok(Array.isArray(inspected.routes) && inspected.routes.length > 0);
      assert.ok(Array.isArray(inspected.models));

      const logsListResp = await handleMcpMessage({
        jsonrpc: "2.0",
        id: 11,
        method: "tools/call",
        params: {
          name: "backant_logs_list",
          arguments: { server: "server-test-1", env: "dev", url: apiUrl, token: "platform-tok" },
        },
      });
      assert.ok(!(logsListResp?.result as any).isError);
      const listData = JSON.parse((logsListResp?.result as any).content[0].text);
      assert.equal(listData.logs.length, 1);
      assert.equal(listData.logs[0].request.body, undefined);
      assert.equal(listData.logs[0].response.body, undefined);

      const logsGetResp = await handleMcpMessage({
        jsonrpc: "2.0",
        id: 12,
        method: "tools/call",
        params: {
          name: "backant_logs_get",
          arguments: { executionId: "exec_1", server: "server-test-1", env: "dev", url: apiUrl, token: "platform-tok" },
        },
      });
      assert.ok(!(logsGetResp?.result as any).isError);
      const getData = JSON.parse((logsGetResp?.result as any).content[0].text);
      assert.equal(getData.log.request.body.item, "book");
      assert.equal(getData.log.request.body.apiKey, "[REDACTED]");
      assert.equal(getData.log.response.body.id, "ord_1");

      const callResp = await handleMcpMessage({
        jsonrpc: "2.0",
        id: 13,
        method: "tools/call",
        params: {
          name: "backant_call_endpoint",
          arguments: {
            method: "POST",
            path: "/orders",
            server: "server-test-1",
            env: "dev",
            query: { dryRun: "1" },
            body: { item: "book" },
            authToken: "app-user-jwt",
            url: apiUrl,
            token: "platform-tok",
          },
        },
      });
      assert.ok(!(callResp?.result as any).isError);
      const callData = JSON.parse((callResp?.result as any).content[0].text);
      assert.equal(callData.status, 201);
      assert.equal(callData.traceId, "tr_mcp_123");
      assert.equal(callData.headers["set-cookie"], "[REDACTED]");
      assert.equal(callData.body.receivedQuery, "1");
      assert.deepEqual(callData.body.receivedBody, { item: "book" });
      assert.equal(seenEndpointAuth, "Bearer app-user-jwt");
    } finally {
      server.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
