import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  getDashboardBaseUrl,
  getServerDashboardUrl,
  targetFromApiUrl,
} from "../src/utils/connection.js";
import {
  discoverBackantProjectsInDir,
  findBackantProjectRoot,
  getTargetEnvHashes,
  readLocalProjectSummary,
  readProjectTargets,
  writeProjectTargetLink,
} from "../src/utils/project-registry.js";
import { createControlCenterServer } from "../src/commands/ui.js";
import { initializeProject } from "../src/commands/init.js";
import {
  compareSemver,
  formatUpdateNotice,
  isUpdateAvailable,
} from "../src/utils/update-notifier.js";

describe("dashboard URL mapping & project target links", () => {
  it("maps Cloud, staging, and local API URLs to their dashboard URLs", () => {
    assert.equal(getDashboardBaseUrl("https://api.backant.app"), "https://app.backant.app");
    assert.equal(
      getDashboardBaseUrl("https://staging-api.backant.app"),
      "https://staging-app.backant.app"
    );
    assert.equal(getDashboardBaseUrl("http://localhost:3000"), "http://localhost:3188");

    assert.equal(targetFromApiUrl("https://api.backant.app"), "cloud");
    assert.equal(targetFromApiUrl("https://staging-api.backant.app"), "staging");
    assert.equal(targetFromApiUrl("http://localhost:3000"), "local");

    const urls = getServerDashboardUrl("https://staging-api.backant.app", "server-abc", "dev");
    assert.equal(urls.detailsUrl, "https://staging-app.backant.app/dashboard/servers/server-abc");
    assert.equal(
      urls.studioUrl,
      "https://staging-app.backant.app/backend-studio/overview?serverId=server-abc&env=dev"
    );
  });

  it("tracks per-target links separately and summarizes local project counts", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "backant-reg-"));
    try {
      const projectDir = initializeProject("demo-app", tmp);
      writeProjectTargetLink(projectDir, "staging", {
        apiUrl: "https://staging-api.backant.app",
        serverId: "server-staging-1",
        env: "dev",
        email: "dev@example.com",
        hashes: { routes: "hash-staging-r" },
      });
      writeProjectTargetLink(projectDir, "cloud", {
        apiUrl: "https://api.backant.app",
        serverId: "server-prod-1",
        env: "prod",
        email: "prod@example.com",
        hashes: { routes: "hash-prod-r" },
      });

      const targets = readProjectTargets(projectDir);
      assert.equal(targets.staging.serverId, "server-staging-1");
      assert.equal(targets.cloud.serverId, "server-prod-1");
      assert.equal(targets.staging.hashes?.routes, "hash-staging-r");
      assert.equal(targets.cloud.hashes?.routes, "hash-prod-r");

      assert.equal(findBackantProjectRoot(projectDir), projectDir);

      const summary = readLocalProjectSummary(projectDir);
      assert.ok(summary);
      assert.equal(summary.name, "demo-app");
      assert.equal(summary.counts.routes, 1);
      assert.equal(summary.targets.length, 2);

      // Same target ("cloud") with multiple envs ("dev" vs "prod") isolates hashes per env
      writeProjectTargetLink(projectDir, "cloud", {
        apiUrl: "https://api.backant.app",
        serverId: "server-prod-1",
        env: "dev",
        hashes: { routes: "hash-cloud-dev-r" },
      });
      assert.equal(getTargetEnvHashes(projectDir, "cloud", "dev")?.routes, "hash-cloud-dev-r");
      assert.equal(getTargetEnvHashes(projectDir, "cloud", "prod")?.routes, "hash-prod-r");

      // Legacy targets.json without `envs` falls back only for matching `link.env || "dev"`
      const legacyTargetsPath = path.join(projectDir, ".bestudio", "targets.json");
      fs.writeFileSync(
        legacyTargetsPath,
        JSON.stringify({
          version: 1,
          targets: {
            cloud: {
              target: "cloud",
              apiUrl: "https://api.backant.app",
              env: "dev",
              hashes: { routes: "legacy-dev-r" },
            },
          },
        })
      );
      assert.equal(getTargetEnvHashes(projectDir, "cloud", "dev")?.routes, "legacy-dev-r");
      assert.equal(getTargetEnvHashes(projectDir, "cloud", "prod"), undefined);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("serves Control Center HTML and validates a project via HTTP API", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "backant-ui-"));
    const projectDir = initializeProject("ui-demo", tmp);
    const server = createControlCenterServer({ cwd: tmp });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const base = `http://127.0.0.1:${address.port}`;

    try {
      const htmlRes = await fetch(`${base}/`);
      assert.equal(htmlRes.status, 200);
      const html = await htmlRes.text();
      assert.ok(html.includes("Backant Control Center"));

      const valRes = await fetch(`${base}/api/projects/validate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: projectDir }),
      });
      assert.equal(valRes.status, 200);
      const valBody = (await valRes.json()) as { ok: boolean; output: string };
      assert.equal(valBody.ok, true);
      assert.ok(valBody.output.includes("Validation passed"));
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("compares semver and detects CLI updates accurately", () => {
    assert.equal(compareSemver("0.2.0", "0.3.0"), -1);
    assert.equal(compareSemver("0.3.0", "0.3.0"), 0);
    assert.equal(compareSemver("1.0.0", "0.9.9"), 1);
    assert.equal(compareSemver("0.3.0-beta.1", "0.3.0"), -1);

    assert.equal(isUpdateAvailable("0.2.0", "0.3.0"), true);
    assert.equal(isUpdateAvailable("0.3.0", "0.3.0"), false);
    assert.equal(isUpdateAvailable("0.3.1", "0.3.0"), false);

    const notice = formatUpdateNotice("0.2.0", "0.3.0");
    assert.ok(notice.includes("0.2.0 → 0.3.0"));
    assert.ok(notice.includes("backant upgrade"));
  });
});
