import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  generatePushSnapshot,
  pushCommand,
} from "../src/commands/push.js";
import { validateProject } from "../src/commands/validate.js";
import { generateProjectTypes } from "../src/lib/typegen.js";
import {
  ALGORITHM_HASH,
  calculateActionsHash,
  calculateFlowsCanonicalHash,
  calculateJobsHash,
  calculateJsonConfigHash,
  calculateModelsFingerprint,
  calculateModelsHash,
  calculateRoutesFingerprint,
  calculateRoutesHash,
  computeLibManifestHash,
  computeViewsManifestHash,
  type AllDomainHashes,
} from "../src/utils/hash-utils.js";
import { getTargetEnvHashes } from "../src/utils/project-registry.js";
import { targetFromApiUrl } from "../src/utils/connection.js";
import {
  cleanupTempDir,
  createSampleProject,
  createTempDir,
  startMockServer,
  writeText,
  type MockServerHandle,
} from "./helpers/fixture-builder.js";

class ExitSignal extends Error {
  constructor(public readonly code: number | undefined) {
    super(`process.exit(${code})`);
  }
}

async function captureCliOutput<T>(
  run: () => Promise<T>
): Promise<{ result: T; stdout: string; stderr: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const origLog = console.log;
  const origWarn = console.warn;
  const origErr = console.error;
  console.log = (...args: any[]) => out.push(args.join(" "));
  console.warn = (...args: any[]) => err.push(args.join(" "));
  console.error = (...args: any[]) => err.push(args.join(" "));
  try {
    const result = await run();
    return { result, stdout: out.join("\n"), stderr: err.join("\n") };
  } finally {
    console.log = origLog;
    console.warn = origWarn;
    console.error = origErr;
  }
}

function buildLiveHashesFromSnapshot(snap: ReturnType<typeof generatePushSnapshot>): AllDomainHashes {
  return {
    routes: calculateRoutesHash(snap.routes || []),
    routesFingerprint: calculateRoutesFingerprint(snap.routes || []),
    actions: calculateActionsHash(snap.actions || []),
    jobs: calculateJobsHash(snap.jobs || []),
    models: calculateModelsHash(snap.models || []),
    modelsFingerprint: calculateModelsFingerprint(snap.models || []),
    flows: calculateFlowsCanonicalHash(snap.flows || []),
    lib: computeLibManifestHash(snap.lib || []),
    views: computeViewsManifestHash(snap.views || []),
    services: calculateJsonConfigHash(snap.services),
    assets: calculateJsonConfigHash(snap.assets),
    applicationAuth: calculateJsonConfigHash(snap.applicationAuth),
    algorithm: ALGORITHM_HASH,
  };
}

describe("CLI preflight hash handshake, anti-silent-skip drift guard, delta/gzip push & incremental TS cache", () => {
  const tempDirs: string[] = [];
  const servers: MockServerHandle[] = [];
  const originalHome = process.env.HOME;

  function makeTemp(): string {
    const dir = createTempDir("backant-preflight-");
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

  it("performs 0-upload preflight no-op when live server matches, sends ONLY changed domains on edit, gzips >64KB payloads, and NEVER silently skips remote server drift", async () => {
    const root = makeTemp();
    const emptyHome = makeTemp();
    process.env.HOME = emptyHome;
    createSampleProject(root);

    // Add a >70 KB shared lib module so initial push exercises Content-Encoding: gzip
    const largeComment = "// " + "x".repeat(72 * 1024) + "\n";
    writeText(
      path.join(root, "lib", "shared-helper.ts"),
      `${largeComment}export function formatGreeting(v: string) { return "hello:" + v; }\n`
    );
    writeText(
      path.join(root, "routes", "hello", "action.ts"),
      `import { formatGreeting } from "../../lib/shared-helper";\nexport default async function (ctx) {\n  return { msg: formatGreeting(String(ctx.env)) };\n}\n`
    );

    let serverExists = false;
    let serverVersion = 0;
    let liveServerHashes: AllDomainHashes | null = null;
    let simulateRemoteLibConflict = false;

    const server = await startMockServer((req, res) => {
      res.setHeader("Content-Type", "application/json");
      if (req.method === "GET" && req.url.startsWith("/system/snapshot/status")) {
        if (!serverExists || !liveServerHashes) {
          res.end(
            JSON.stringify({
              success: true,
              data: {
                exists: false,
                env: "prod",
                version: 0,
                algorithmHash: ALGORITHM_HASH,
                hashes: null,
              },
            })
          );
          return;
        }
        res.end(
          JSON.stringify({
            success: true,
            data: {
              exists: true,
              serverId: "srv-fast-1",
              env: "prod",
              version: serverVersion,
              algorithmHash: ALGORITHM_HASH,
              hashes: liveServerHashes,
              counts: {
                routes: 2,
                actions: 1,
                jobs: 1,
                models: 1,
                flows: 1,
                lib: 1,
                views: 0,
                hasServices: true,
                hasAssets: true,
                hasApplicationAuth: false,
              },
            },
          })
        );
        return;
      }

      if (req.method === "POST" && req.url === "/system/snapshot/push") {
        if (simulateRemoteLibConflict && req.bodyJson?.domains?.lib) {
          res.end(
            JSON.stringify({
              success: true,
              data: { serverId: "srv-fast-1", version: serverVersion },
              results: {
                lib: {
                  conflict: true,
                  currentHash: liveServerHashes?.lib,
                  reason: "hash_mismatch",
                  suggestion: "Run: backant pull && backant push",
                },
              },
            })
          );
          return;
        }

        serverExists = true;
        serverVersion += 1;
        const currentLocalSnap = generatePushSnapshot(root, {
          name: "sample-api",
          version: "0.1.0",
          schemaVersion: 2,
        });
        liveServerHashes = buildLiveHashesFromSnapshot(currentLocalSnap);

        const results: Record<string, any> = {};
        for (const key of Object.keys(req.bodyJson?.domains || {})) {
          results[key] = {
            success: true,
            hash: (liveServerHashes as any)[key],
          };
        }
        res.end(
          JSON.stringify({
            success: true,
            data: { serverId: "srv-fast-1", version: serverVersion },
            results,
          })
        );
        return;
      }

      res.statusCode = 404;
      res.end(JSON.stringify({ success: false, error: "Not found" }));
    });
    servers.push(server);

    // 1. Initial push: server doesn't exist yet -> sends full gzipped snapshot (>64 KB)
    await captureCliOutput(() =>
      pushCommand({
        projectRoot: root,
        url: server.url,
        token: "tok-fast",
        env: "prod",
      })
    );

    const postRequestsAfterFirst = server.requests.filter(
      (r) => r.method === "POST"
    );
    assert.equal(postRequestsAfterFirst.length, 1);
    assert.equal(
      postRequestsAfterFirst[0]!.headers["content-encoding"],
      "gzip",
      "Expected >64KB initial push payload to use Content-Encoding: gzip"
    );
    assert.ok(postRequestsAfterFirst[0]!.bodyJson.domains.lib);
    assert.ok(postRequestsAfterFirst[0]!.bodyJson.domains.actions);

    // Verify ALL domain hashes (including lib, views, flows!) were saved to targets.json
    const target = targetFromApiUrl(server.url);
    const savedAfterFirst = getTargetEnvHashes(root, target, "prod");
    assert.ok(savedAfterFirst?.lib, "Expected lib hash persisted in targets.json");
    assert.ok(savedAfterFirst?.flows, "Expected flows hash persisted in targets.json");
    assert.ok(savedAfterFirst?.views, "Expected views hash persisted in targets.json");

    // 2. Second push with ZERO changes -> Preflight verifies live server match -> 0 POST requests!
    const secondRun = await captureCliOutput(() =>
      pushCommand({
        projectRoot: root,
        url: server.url,
        token: "tok-fast",
        env: "prod",
      })
    );
    assert.match(secondRun.stdout, /already up to date/i);
    assert.equal(
      server.requests.filter((r) => r.method === "POST").length,
      1,
      "Expected 0 POST /system/snapshot/push uploads when preflight confirms live server parity"
    );

    // 3. Edit ONLY 1 action file -> Delta push sends ONLY `actions` (omits 72KB `lib`, `routes`, `models`, `flows`, `jobs`!)
    writeText(
      path.join(root, "routes", "hello", "action.ts"),
      `import { formatGreeting } from "../../lib/shared-helper";\nexport default async function (ctx) {\n  return { msg: formatGreeting("v2-" + String(ctx.env)) };\n}\n`
    );
    await captureCliOutput(() =>
      pushCommand({
        projectRoot: root,
        url: server.url,
        token: "tok-fast",
        env: "prod",
      })
    );

    const postRequestsAfterEdit = server.requests.filter(
      (r) => r.method === "POST"
    );
    assert.equal(postRequestsAfterEdit.length, 2);
    const deltaDomainsSent = Object.keys(
      postRequestsAfterEdit[1]!.bodyJson.domains
    );
    assert.deepEqual(
      deltaDomainsSent,
      ["actions"],
      `Expected only changed 'actions' domain in delta upload, got: ${deltaDomainsSent.join(",")}`
    );

    // 4. Anti-Silent-Skip Guardrail: local files do NOT change, but another agent/Studio UI mutates `lib` on server!
    // CLI MUST detect `localHashes.lib !== preflight.hashes.lib`, push `lib` with `lastKnownHash`, and exit 1 on conflict!
    liveServerHashes = {
      ...liveServerHashes!,
      lib: "f".repeat(64),
    };
    simulateRemoteLibConflict = true;

    const origExit = process.exit;
    try {
      process.exit = ((code?: number) => {
        throw new ExitSignal(code);
      }) as any;

      await assert.rejects(
        () =>
          captureCliOutput(() =>
            pushCommand({
              projectRoot: root,
              url: server.url,
              token: "tok-fast",
              env: "prod",
            })
          ),
        (err: any) => err instanceof ExitSignal && err.code === 1
      );
    } finally {
      process.exit = origExit;
    }

    const postRequestsAfterRemoteDrift = server.requests.filter(
      (r) => r.method === "POST"
    );
    assert.equal(
      postRequestsAfterRemoteDrift.length,
      3,
      "CLI must NOT silently skip when live server hash drifted from local files"
    );
    assert.deepEqual(
      Object.keys(postRequestsAfterRemoteDrift[2]!.bodyJson.domains),
      ["lib"]
    );
  });

  it("persists incremental .tsbuildinfo + validate-cache.json and immediately catches new TypeScript errors on edit", () => {
    const root = makeTemp();
    createSampleProject(root);
    generateProjectTypes(root);

    const v1 = validateProject(root);
    assert.equal(v1.valid, true, JSON.stringify(v1.errors));
    assert.ok(
      fs.existsSync(path.join(root, ".bestudio", "tsbuildinfo.json")),
      "Expected incremental .bestudio/tsbuildinfo.json to be emitted"
    );
    assert.ok(
      fs.existsSync(path.join(root, ".bestudio", "validate-cache.json")),
      "Expected .bestudio/validate-cache.json to be persisted"
    );

    // Warm unchanged validate hits cache cleanly
    const v2 = validateProject(root);
    assert.equal(v2.valid, true);

    // Introduce a real TS type error -> cache invalidates by content SHA-256 and incremental BuilderProgram catches TS2322!
    writeText(
      path.join(root, "routes", "hello", "action.ts"),
      `export default async function (ctx: BackantContext) {\n  const brokenCount: number = "not-a-number";\n  return { brokenCount, env: ctx.env };\n}\n`
    );
    const vBroken = validateProject(root);
    assert.equal(vBroken.valid, false);
    assert.ok(
      vBroken.errors.some((e) => e.path === "typescript" && /TS2322/.test(e.message)),
      `Expected TS2322 diagnostic, got: ${JSON.stringify(vBroken.errors)}`
    );

    // Fix the type error -> passes again cleanly
    writeText(
      path.join(root, "routes", "hello", "action.ts"),
      `export default async function (ctx: BackantContext) {\n  const fixedCount: number = 42;\n  return { fixedCount, env: ctx.env };\n}\n`
    );
    const vFixed = validateProject(root);
    assert.equal(vFixed.valid, true, JSON.stringify(vFixed.errors));
  });
});
