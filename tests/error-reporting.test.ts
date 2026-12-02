import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";

import {
  extractSafeFlagNames,
  redactSensitiveText,
  sanitizeEndpointPath,
  sanitizeStackTrace,
} from "../src/utils/redactor.js";
import { handleApiErrorResponse } from "../src/utils/api-client.js";
import {
  isAutoReportingEnabled,
  readLastError,
  reportApiPlatformError,
  reportCliCrash,
  saveLastError,
  writeTelemetryConfig,
} from "../src/utils/error-reporter.js";
import { syncGlobalSkillsAfterUpgrade } from "../src/commands/upgrade.js";

const execFileAsync = promisify(execFile);
const CLI_BIN = path.resolve(process.cwd(), "bin/backant.js");

function makeTempHome(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "backant-report-test-"));
}

function withTempHome<T>(fn: (home: string) => Promise<T>): Promise<T> {
  const prevHome = process.env.HOME;
  const prevNoReport = process.env.BACKANT_NO_REPORT;
  const home = makeTempHome();
  process.env.HOME = home;
  delete process.env.BACKANT_NO_REPORT;

  return fn(home).finally(() => {
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevNoReport === undefined) delete process.env.BACKANT_NO_REPORT;
    else process.env.BACKANT_NO_REPORT = prevNoReport;
    fs.rmSync(home, { recursive: true, force: true });
  });
}

test("redactor strips JWT, Bearer, API keys, DB URIs, home paths, and flag values", () => {
  const sample =
    "Auth failed Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U " +
    "key sk-proj-abcdef1234567890 aws AKIAIOSFODNN7EXAMPLE gh ghp_1234567890abcdefghijklmnop " +
    "db mongodb+srv://admin:supersecret@cluster.example.com/app " +
    "pg postgres://u:p@db:5432/x redis redis://:rpass@cache:6379 " +
    "password=myPass123 at /Users/furkan/projects/secret-app/index.ts";

  const cleaned = redactSensitiveText(sample);
  assert.doesNotMatch(cleaned, /eyJhbGciOiJIUzI1Ni/);
  assert.doesNotMatch(cleaned, /sk-proj-abcdef/);
  assert.doesNotMatch(cleaned, /AKIAIOSFODNN7EXAMPLE/);
  assert.doesNotMatch(cleaned, /ghp_1234567890/);
  assert.doesNotMatch(cleaned, /supersecret/);
  assert.doesNotMatch(cleaned, /u:p@db/);
  assert.doesNotMatch(cleaned, /rpass/);
  assert.doesNotMatch(cleaned, /myPass123/);
  assert.doesNotMatch(cleaned, /\/Users\/furkan/);
  assert.match(cleaned, /~\/projects\/secret-app\/index\.ts/);

  const flags = extractSafeFlagNames([
    "node",
    "backant",
    "push",
    "--env",
    "prod",
    "--token=super-secret-jwt",
    "--url",
    "https://evil.example.com",
    "positional-secret",
  ]);
  assert.deepEqual(flags, ["--env", "--token", "--url"]);

  assert.equal(
    sanitizeEndpointPath("https://api.backant.app/system/snapshot/push?token=abc&env=prod#frag"),
    "/system/snapshot/push",
  );

  const stack = sanitizeStackTrace(
    "Error: boom at /Users/furkan/secret/file.ts:10\n" + "x".repeat(3000),
    200,
  );
  assert.ok(stack && stack.length <= 200);
  assert.doesNotMatch(stack!, /\/Users\/furkan/);
});

test("auto-reports HTTP 500, 502, 503 and non-JSON 5xx; never reports 4xx", async () => {
  await withTempHome(async () => {
    const sentPayloads: any[] = [];
    const mockFetch = (async (_url: any, init: any) => {
      sentPayloads.push(JSON.parse(String(init?.body || "{}")));
      return new Response(
        JSON.stringify({
          success: true,
          data: { code: `RPT-${sentPayloads.length}`, deduplicated: false, occurrenceCount: 1 },
        }),
        { status: 201, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    // 500 with X-Backant-Trace-Id header
    const res500 = new Response(JSON.stringify({ success: false, error: "Boom 500" }), {
      status: 500,
      headers: { "Content-Type": "application/json", "X-Backant-Trace-Id": "tr_header_12345678" },
    });
    const err500 = await handleApiErrorResponse({
      response: res500,
      body: { success: false, error: "Boom 500" },
      apiUrl: "https://api.backant.app",
      accessToken: "tok_test",
      target: "cloud",
      command: "push",
      method: "POST",
      endpointPath: "/system/snapshot/push",
      argv: ["node", "backant", "push", "--env", "prod", "--token=secretVal"],
      silentNotice: true,
      fetchImpl: mockFetch,
    });
    assert.equal(err500.status, 500);
    assert.equal(err500.traceId, "tr_header_12345678");
    assert.equal(err500.autoReportedCode, "RPT-1");

    // 502 with JSON body traceId fallback
    const res502 = new Response(JSON.stringify({ error: "Bad Gateway", traceId: "tr_body_87654321" }), {
      status: 502,
      headers: { "Content-Type": "application/json" },
    });
    const err502 = await handleApiErrorResponse({
      response: res502,
      body: { error: "Bad Gateway", traceId: "tr_body_87654321" },
      apiUrl: "https://api.backant.app",
      accessToken: "tok_test",
      target: "cloud",
      command: "pull",
      method: "GET",
      endpointPath: "/system/snapshot/pull",
      silentNotice: true,
      fetchImpl: mockFetch,
    });
    assert.equal(err502.traceId, "tr_body_87654321");
    assert.equal(err502.autoReportedCode, "RPT-2");

    // 503 non-JSON gateway HTML page
    const res503 = new Response("<html>503 Service Unavailable</html>", {
      status: 503,
      headers: { "Content-Type": "text/html" },
    });
    const err503 = await handleApiErrorResponse({
      response: res503,
      nonJson: true,
      apiUrl: "https://api.backant.app",
      accessToken: "tok_test",
      target: "cloud",
      command: "logs",
      method: "GET",
      endpointPath: "/execution-logs",
      silentNotice: true,
      fetchImpl: mockFetch,
    });
    assert.equal(err503.status, 503);
    assert.equal(err503.autoReportedCode, "RPT-3");

    assert.equal(sentPayloads.length, 3);
    assert.deepEqual(sentPayloads[0].flags, ["--env", "--token"]);
    assert.equal(JSON.stringify(sentPayloads[0]).includes("secretVal"), false);

    // 4xx statuses must NEVER trigger auto-reports
    for (const status of [400, 401, 403, 404, 422, 429]) {
      const res4xx = new Response(JSON.stringify({ error: `Client error ${status}` }), {
        status,
        headers: { "Content-Type": "application/json" },
      });
      const err4xx = await handleApiErrorResponse({
        response: res4xx,
        body: { error: `Client error ${status}` },
        apiUrl: "https://api.backant.app",
        accessToken: "tok_test",
        target: "cloud",
        command: "push",
        method: "POST",
        endpointPath: "/system/snapshot/push",
        silentNotice: true,
        fetchImpl: mockFetch,
      });
      assert.equal(err4xx.status, status);
      assert.equal(err4xx.autoReportedCode, undefined);
    }
    assert.equal(sentPayloads.length, 3);
  });
});

test("enforces local dedup (15m), custom target block, telemetry disable, and timeout isolation", async () => {
  await withTempHome(async () => {
    let callCount = 0;
    const mockFetch = (async () => {
      callCount += 1;
      return new Response(
        JSON.stringify({ success: true, data: { code: "RPT-10" } }),
        { status: 201, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    // 1. Custom URL must never receive automatic token/report
    const customRes = await reportApiPlatformError({
      apiUrl: "https://custom.example.com",
      accessToken: "tok_secret",
      target: "custom:https://custom.example.com",
      command: "push",
      method: "POST",
      endpointPath: "/system/snapshot/push",
      httpStatus: 500,
      errorMessage: "Custom error",
      silentNotice: true,
      fetchImpl: mockFetch,
    });
    assert.equal(customRes.sent, false);
    assert.equal(customRes.skippedReason, "unverified_target");
    assert.equal(callCount, 0);

    // 2. First cloud 500 sends; identical second hit within 15 min is locally deduplicated
    const first = await reportApiPlatformError({
      apiUrl: "https://api.backant.app",
      accessToken: "tok_ok",
      target: "cloud",
      command: "push",
      method: "POST",
      endpointPath: "/system/snapshot/push",
      httpStatus: 500,
      errorMessage: "Duplicate error",
      silentNotice: true,
      fetchImpl: mockFetch,
    });
    assert.equal(first.sent, true);
    assert.equal(callCount, 1);

    const second = await reportApiPlatformError({
      apiUrl: "https://api.backant.app",
      accessToken: "tok_ok",
      target: "cloud",
      command: "push",
      method: "POST",
      endpointPath: "/system/snapshot/push",
      httpStatus: 500,
      errorMessage: "Duplicate error",
      silentNotice: true,
      fetchImpl: mockFetch,
    });
    assert.equal(second.sent, false);
    assert.equal(second.deduplicatedLocal, true);
    assert.equal(callCount, 1);

    // 3. Telemetry disabled via config or env stops sending
    writeTelemetryConfig({ autoReport: false });
    assert.equal(isAutoReportingEnabled(), false);
    const disabledRes = await reportApiPlatformError({
      apiUrl: "https://api.backant.app",
      accessToken: "tok_ok",
      target: "cloud",
      command: "pull",
      method: "GET",
      endpointPath: "/system/snapshot/pull",
      httpStatus: 500,
      errorMessage: "Different error",
      silentNotice: true,
      fetchImpl: mockFetch,
    });
    assert.equal(disabledRes.sent, false);
    assert.equal(disabledRes.skippedReason, "telemetry_disabled");
    assert.equal(callCount, 1);

    writeTelemetryConfig({ autoReport: true });
    process.env.BACKANT_NO_REPORT = "1";
    assert.equal(isAutoReportingEnabled(), false);
    delete process.env.BACKANT_NO_REPORT;

    // 4. Slow / timing-out reporter never throws or breaks caller flow
    const slowFetch = ((_url: any, init: any) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          const abortErr = new Error("Timeout");
          abortErr.name = "TimeoutError";
          reject(abortErr);
        });
      })) as typeof fetch;

    const timedOut = await reportApiPlatformError({
      apiUrl: "https://api.backant.app",
      accessToken: "tok_ok",
      target: "cloud",
      command: "pull",
      method: "GET",
      endpointPath: "/system/snapshot/pull",
      httpStatus: 503,
      errorMessage: "Timeout isolation test",
      silentNotice: true,
      timeoutMs: 50,
      fetchImpl: slowFetch,
    });
    assert.equal(timedOut.sent, false);
    assert.equal(timedOut.skippedReason, "network_or_api_error");

    // 5. Expected user error (ENOENT) is NOT reported as CLI crash
    const enoent = Object.assign(new Error("no such file"), { code: "ENOENT" });
    const crashSkip = await reportCliCrash({
      error: enoent,
      apiUrl: "https://api.backant.app",
      accessToken: "tok_ok",
      target: "cloud",
      silentNotice: true,
      fetchImpl: mockFetch,
    });
    assert.equal(crashSkip.sent, false);
    assert.equal(crashSkip.skippedReason, "expected_user_error");
  });
});

test("CLI commands: `report --dry-run --json`, `report config`, `--from-last-error`, and `admin reports`", async () => {
  await withTempHome(async (home) => {
    // 1. `backant report config --disable` / `--status` / `--enable`
    const cfgDisable = await execFileAsync(process.execPath, [
      CLI_BIN,
      "report",
      "config",
      "--disable",
      "--json",
    ], { env: { ...process.env, HOME: home } });
    const parsedCfg = JSON.parse(cfgDisable.stdout);
    assert.equal(parsedCfg.success, true);
    assert.equal(parsedCfg.autoReport, false);
    assert.equal(parsedCfg.effectiveEnabled, false);

    // 2. `backant report --type dx --summary ... --dry-run --json` produces clean JSON on stdout
    const dryRun = await execFileAsync(process.execPath, [
      CLI_BIN,
      "report",
      "--type",
      "dx",
      "--summary",
      "Docs unclear with sk-proj-secret1234567890",
      "--dry-run",
      "--json",
    ], { env: { ...process.env, HOME: home } });
    const parsedDry = JSON.parse(dryRun.stdout);
    assert.equal(parsedDry.success, true);
    assert.equal(parsedDry.dryRun, true);
    assert.equal(parsedDry.payload.category, "dx_issue");
    assert.equal(parsedDry.payload.source, "cli-manual");
    assert.doesNotMatch(parsedDry.payload.summary, /sk-proj-secret/);

    // 3. `--from-last-error --dry-run --json` reads sanitized last-error.json
    saveLastError({
      category: "platform_error",
      target: "cloud",
      command: "push",
      endpoint: "POST /system/snapshot/push",
      httpStatus: 500,
      traceId: "tr_last_12345678",
      errorMessage: "Push crashed",
      recordedAt: new Date().toISOString(),
    });
    assert.ok(readLastError());
    const fromLast = await execFileAsync(process.execPath, [
      CLI_BIN,
      "report",
      "--from-last-error",
      "--dry-run",
      "--json",
    ], { env: { ...process.env, HOME: home } });
    const parsedFromLast = JSON.parse(fromLast.stdout);
    assert.equal(parsedFromLast.payload.traceId, "tr_last_12345678");
    assert.equal(parsedFromLast.payload.httpStatus, 500);

    // 4. `backant admin reports list / show / resolve --json` against mock HTTP server
    const server = http.createServer((req, res) => {
      res.setHeader("Content-Type", "application/json");
      if (req.method === "GET" && req.url?.startsWith("/system/reports?")) {
        res.end(
          JSON.stringify({
            success: true,
            data: {
              reports: [
                {
                  id: "rep-1",
                  code: "RPT-42",
                  category: "platform_error",
                  source: "cli-auto",
                  status: "open",
                  occurrenceCount: 2,
                  affectedUserCount: 1,
                  reporterEmail: "friend@example.com",
                  target: "cloud",
                  summary: "Push 500",
                  latestTraceId: "tr_11223344",
                  firstSeenAt: "2026-12-02T00:00:00.000Z",
                  lastSeenAt: "2026-12-02T00:05:00.000Z",
                },
              ],
            },
          }),
        );
        return;
      }
      if (req.method === "GET" && req.url === "/system/reports/RPT-42") {
        res.end(
          JSON.stringify({
            success: true,
            data: {
              report: {
                id: "rep-1",
                code: "RPT-42",
                category: "platform_error",
                source: "cli-auto",
                status: "open",
                occurrenceCount: 2,
                affectedUserCount: 1,
                affectedUsers: ["friend@example.com"],
                reporterEmail: "friend@example.com",
                target: "cloud",
                summary: "Push 500",
                latestTraceId: "tr_11223344",
                firstSeenAt: "2026-12-02T00:00:00.000Z",
                lastSeenAt: "2026-12-02T00:05:00.000Z",
                serverError: {
                  traceId: "tr_11223344",
                  method: "POST",
                  path: "/system/snapshot/push",
                  statusCode: 500,
                  errorMessage: "DB timeout",
                  stack: "Error: DB timeout\n    at snapshot.controller.ts:899",
                  createdAt: "2026-12-02T00:05:00.000Z",
                },
              },
            },
          }),
        );
        return;
      }
      if (req.method === "PATCH" && req.url === "/system/reports/RPT-42") {
        res.end(
          JSON.stringify({
            success: true,
            data: {
              report: {
                id: "rep-1",
                code: "RPT-42",
                status: "resolved",
                resolutionNote: "Fixed in v0.5.1",
              },
            },
          }),
        );
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ success: false, error: "Not found" }));
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const listOut = await execFileAsync(process.execPath, [
        CLI_BIN,
        "admin",
        "reports",
        "list",
        "--status",
        "open",
        "--url",
        baseUrl,
        "--token",
        "admin_tok",
        "--json",
      ], { env: { ...process.env, HOME: home } });
      const listParsed = JSON.parse(listOut.stdout);
      assert.equal(listParsed.data.reports[0].code, "RPT-42");

      const showOut = await execFileAsync(process.execPath, [
        CLI_BIN,
        "admin",
        "reports",
        "show",
        "RPT-42",
        "--url",
        baseUrl,
        "--token",
        "admin_tok",
        "--json",
      ], { env: { ...process.env, HOME: home } });
      const showParsed = JSON.parse(showOut.stdout);
      assert.equal(showParsed.data.report.serverError.traceId, "tr_11223344");

      const resolveOut = await execFileAsync(process.execPath, [
        CLI_BIN,
        "admin",
        "reports",
        "resolve",
        "RPT-42",
        "--note",
        "Fixed in v0.5.1",
        "--url",
        baseUrl,
        "--token",
        "admin_tok",
        "--json",
      ], { env: { ...process.env, HOME: home } });
      const resolveParsed = JSON.parse(resolveOut.stdout);
      assert.equal(resolveParsed.data.report.status, "resolved");
    } finally {
      server.close();
    }
  });
});

test("syncGlobalSkillsAfterUpgrade invokes `backant skill sync --global` and handles success/failure gracefully", () => {
  const calls: Array<{ cmd: string; args: string[] }> = [];
  const ok = syncGlobalSkillsAfterUpgrade(((cmd: string, args: string[]) => {
    calls.push({ cmd, args });
    return { status: 0 };
  }) as any);
  assert.equal(ok, true);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args, ["skill", "sync", "--global"]);

  const failed = syncGlobalSkillsAfterUpgrade((() => ({ status: 1 })) as any);
  assert.equal(failed, false);
});
