import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  listAccounts,
  logoutAccount,
  renameAccount,
  resolveProjectConnection,
  saveAccountSession,
  switchActiveAccount,
} from "../src/utils/accounts-store.js";
import {
  registerLocalProject,
  writeProjectTargetLink,
} from "../src/utils/project-registry.js";
import { buildUnifiedOverview } from "../src/commands/overview.js";
import {
  cleanupTempDir,
  createSampleProject,
  createTempDir,
} from "./helpers/fixture-builder.js";

describe("multi-account store & project-pinned account lock", () => {
  const tempDirs: string[] = [];
  const originalHome = process.env.HOME;
  const originalDisableKeychain = process.env.BESTUDIO_DISABLE_KEYCHAIN;
  const originalBestudioToken = process.env.BESTUDIO_TOKEN;

  function setupIsolatedHome(): string {
    const dir = createTempDir("bestudio-multi-account-");
    tempDirs.push(dir);
    process.env.HOME = dir;
    process.env.BESTUDIO_DISABLE_KEYCHAIN = "1";
    delete process.env.BESTUDIO_TOKEN;
    return dir;
  }

  afterEach(() => {
    process.env.HOME = originalHome;
    if (originalDisableKeychain === undefined) {
      delete process.env.BESTUDIO_DISABLE_KEYCHAIN;
    } else {
      process.env.BESTUDIO_DISABLE_KEYCHAIN = originalDisableKeychain;
    }
    if (originalBestudioToken === undefined) {
      delete process.env.BESTUDIO_TOKEN;
    } else {
      process.env.BESTUDIO_TOKEN = originalBestudioToken;
    }
    while (tempDirs.length > 0) {
      cleanupTempDir(tempDirs.pop()!);
    }
  });

  it("supports multiple accounts per target, switching, renaming, and never leaks tokens in accounts.json", async () => {
    const home = setupIsolatedHome();

    const personal = saveAccountSession({
      target: "cloud",
      apiUrl: "https://api.backant.app",
      accessToken: "secret-personal-jwt-token",
      refreshToken: "secret-personal-refresh",
      email: "personal@example.com",
      userId: "user-personal-1",
      label: "Personal",
    });

    const work = saveAccountSession({
      target: "cloud",
      apiUrl: "https://api.backant.app",
      accessToken: "secret-work-jwt-token",
      refreshToken: "secret-work-refresh",
      email: "work@company.com",
      userId: "user-work-2",
      label: "Work",
    });

    const accounts = listAccounts("cloud");
    assert.equal(accounts.length, 2);
    assert.equal(accounts.find((a) => a.id === work.id)?.isActive, true);
    assert.equal(accounts.find((a) => a.id === personal.id)?.isActive, false);

    // Ensure tokens NEVER appear in ~/.bestudio/accounts.json
    const rawAccountsFile = fs.readFileSync(
      path.join(home, ".bestudio", "accounts.json"),
      "utf8"
    );
    assert.equal(rawAccountsFile.includes("secret-personal-jwt-token"), false);
    assert.equal(rawAccountsFile.includes("secret-work-jwt-token"), false);
    assert.equal(rawAccountsFile.includes("secret-personal-refresh"), false);

    // Switch back to Personal
    switchActiveAccount("Personal", "cloud");
    const afterSwitch = listAccounts("cloud");
    assert.equal(afterSwitch.find((a) => a.id === personal.id)?.isActive, true);
    assert.equal(afterSwitch.find((a) => a.id === work.id)?.isActive, false);

    // Rename Work -> Client A
    const renamed = renameAccount(work.id, "Client A");
    assert.equal(renamed.label, "Client A");

    // Independent logout removes only Client A
    await logoutAccount("Client A", "cloud");
    const remaining = listAccounts("cloud");
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0].id, personal.id);
    assert.equal(remaining[0].isActive, true);
  });

  it("strictly enforces project-pinned accountId with zero silent fallback", async () => {
    setupIsolatedHome();
    const projectRoot = createTempDir("bestudio-pinned-proj-");
    tempDirs.push(projectRoot);
    createSampleProject(projectRoot);

    const personal = saveAccountSession({
      target: "cloud",
      apiUrl: "https://api.backant.app",
      accessToken: "personal-token",
      email: "personal@example.com",
      userId: "u-personal",
      label: "Personal",
    });

    const work = saveAccountSession({
      target: "cloud",
      apiUrl: "https://api.backant.app",
      accessToken: "work-token",
      email: "work@client.io",
      userId: "u-work",
      label: "Work",
    });

    // Set Personal as globally active
    switchActiveAccount(personal.id, "cloud");

    // Unlinked project uses active account (Personal)
    const unlinkedConn = await resolveProjectConnection({
      options: {},
      projectRoot,
    });
    assert.equal(unlinkedConn.accountId, personal.id);
    assert.equal(unlinkedConn.accessToken, "personal-token");

    // Pin project to Work account
    writeProjectTargetLink(projectRoot, "cloud", {
      apiUrl: "https://api.backant.app",
      serverId: "server-client-prod",
      env: "prod",
      accountId: work.id,
      accountLabel: work.label,
      email: work.email,
      userId: work.userId,
    });

    // Even while Personal is active, project MUST resolve to Work!
    const pinnedConn = await resolveProjectConnection({
      options: {},
      projectRoot,
    });
    assert.equal(pinnedConn.accountId, work.id);
    assert.equal(pinnedConn.accountLabel, "Work");
    assert.equal(pinnedConn.accessToken, "work-token");

    // Now sign out of Work — MUST FAIL and refuse to fall back to Personal!
    await logoutAccount(work.id, "cloud");
    await assert.rejects(
      () => resolveProjectConnection({ options: {}, projectRoot }),
      /Refusing to fall back to another account/
    );

    // Explicit --account Personal allows intentional override/relink
    const overrideConn = await resolveProjectConnection({
      options: { account: "Personal" },
      projectRoot,
    });
    assert.equal(overrideConn.accountId, personal.id);
    assert.equal(overrideConn.accessToken, "personal-token");
  });

  it("buildUnifiedOverview surfaces missing pinned account alerts cleanly", async () => {
    setupIsolatedHome();
    const projectRoot = createTempDir("bestudio-overview-proj-");
    tempDirs.push(projectRoot);
    createSampleProject(projectRoot);

    registerLocalProject(projectRoot, {
      target: "local",
      link: {
        apiUrl: "http://localhost:3000",
        serverId: "server-local-1",
        env: "dev",
        accountId: "acc_local_deleted123",
        accountLabel: "Work",
        email: "work@company.com",
      },
    });

    const overview = await buildUnifiedOverview({ cwd: projectRoot });
    assert.ok(overview.cli.installedVersion);
    assert.equal(overview.projects.length, 1);
    assert.equal(overview.projects[0].targets[0].pinnedAccountMissing, true);
    assert.ok(
      overview.alerts.some((a) => a.id.startsWith("missing-acc-"))
    );
  });
});
