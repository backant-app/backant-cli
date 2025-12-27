import { Command } from "commander";
import fs from "fs";
import path from "path";
import os from "os";
import { writeSnapshotToWorkspace } from "../utils/snapshot-writer.js";
import {
  canonicalizeWorkspace,
  canonicalizeSnapshot,
} from "../utils/format-utils.js";

interface AuthData {
  apiUrl: string;
  accessToken: string;
  userId: string;
  tenantId: string;
  loggedInAt: string;
}

interface PullResponse {
  success: boolean;
  data?: {
    domain: string;
    snapshot: any[];
    currentHash: string;
    algorithmHash: string;
  };
  error?: string;
}

function getAuthPath(): string {
  const homeDir = os.homedir();
  return path.join(homeDir, ".bestudio", "auth.json");
}

function loadAuth(): AuthData | null {
  const authPath = getAuthPath();

  if (!fs.existsSync(authPath)) {
    return null;
  }

  try {
    const content = fs.readFileSync(authPath, "utf-8");
    return JSON.parse(content) as AuthData;
  } catch {
    return null;
  }
}

function loadSnapshotFile(projectRoot: string): any | null {
  const snapshotPath = path.join(projectRoot, ".bestudio", "snapshot.json");
  if (!fs.existsSync(snapshotPath)) {
    return null;
  }

  try {
    const content = fs.readFileSync(snapshotPath, "utf-8");
    return JSON.parse(content);
  } catch {
    return null;
  }
}

function loadConfig(projectRoot: string): { autoFormat?: boolean } | null {
  const configPath = path.join(projectRoot, "bestudio.config.json");
  if (!fs.existsSync(configPath)) {
    return null;
  }

  try {
    const content = fs.readFileSync(configPath, "utf-8");
    return JSON.parse(content);
  } catch {
    return null;
  }
}

async function pullDomain(
  apiUrl: string,
  accessToken: string,
  domain: string,
  serverId: string,
  env: string = "dev"
): Promise<NonNullable<PullResponse["data"]>> {
  const url = `${apiUrl}/system/snapshot/pull?domain=${domain}&serverId=${serverId}&env=${env}`;

  let response: Response;
  try {
    response = await fetch(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
    });
  } catch (error: any) {
    throw new Error(
      `Network error: ${error.message || "Failed to connect to server"}`
    );
  }

  let apiResponse: PullResponse;
  try {
    apiResponse = await response.json();
  } catch (error: any) {
    throw new Error("Failed to parse response as JSON");
  }

  if (!response.ok || !apiResponse.success) {
    const errorMessage =
      apiResponse.error || response.statusText || "Pull failed";
    throw new Error(errorMessage);
  }

  if (!apiResponse.data) {
    throw new Error("Response missing data field");
  }

  return apiResponse.data;
}

async function pullCommand(domain?: string) {
  // 1. Check login
  const auth = loadAuth();
  if (!auth) {
    console.error("✖ Not logged in. Run `bestudio login`");
    process.exit(1);
  }

  // 2. Check project
  const projectRoot = process.cwd();
  const snapshotFile = loadSnapshotFile(projectRoot);

  if (!snapshotFile || !snapshotFile.serverId) {
    console.error("✖ No snapshot file found or missing serverId");
    console.error("  Run `bestudio push` first to create snapshot");
    process.exit(1);
  }

  // 3. Determine domains to pull
  const allDomains = ["routes", "actions", "jobs", "models"];
  const domainsToPull: string[] = domain ? [domain] : allDomains;

  // 4. Validate domain(s)
  for (const dom of domainsToPull) {
    if (!allDomains.includes(dom)) {
      console.error("✖ Domain must be one of: routes, actions, jobs, models");
      process.exit(1);
    }
  }

  // 5. Pull each domain
  const snapshotPath = path.join(projectRoot, ".bestudio", "snapshot.json");
  const snapshotDir = path.dirname(snapshotPath);

  if (!fs.existsSync(snapshotDir)) {
    fs.mkdirSync(snapshotDir, { recursive: true });
  }

  // Load existing snapshot
  let existingSnapshot = snapshotFile || {
    snapshotFormatVersion: 1,
    project: snapshotFile?.project || { name: "" },
    routes: [],
    actions: [],
    jobs: [],
    models: [],
  };

  const config = loadConfig(projectRoot);
  const autoFormat = config?.autoFormat !== false; // Default to true

  let hasErrors = false;

  for (const dom of domainsToPull) {
    try {
      console.log(`📥 Pulling ${dom} domain...`);

      const result = await pullDomain(
        auth.apiUrl,
        auth.accessToken,
        dom,
        snapshotFile.serverId,
        "dev" // Default to dev for now
      );

      // Update snapshot for this domain
      existingSnapshot = {
        ...existingSnapshot,
        snapshotFormatVersion: existingSnapshot.snapshotFormatVersion || 1,
        [dom]: result.snapshot,
        hashes: {
          ...existingSnapshot.hashes,
          [dom]: result.currentHash,
          algorithm: result.algorithmHash,
        },
      };

      // Write workspace files for this domain
      writeSnapshotToWorkspace(existingSnapshot, projectRoot, dom);
      console.log(`✔ Workspace files updated for ${dom} domain`);

      // Apply autoFormat if enabled (for this domain)
      if (autoFormat) {
        canonicalizeWorkspace(dom, projectRoot);
      }

      console.log(`✔ Pulled ${dom} domain`);
    } catch (error: any) {
      console.error(`✖ Failed to pull ${dom} domain`);
      if (error.message) {
        console.error(`  ${error.message}`);
      }
      hasErrors = true;
    }
  }

  // Write snapshot file once after all domains are processed
  if (autoFormat) {
    const formattedSnapshot = canonicalizeSnapshot(existingSnapshot);
    fs.writeFileSync(
      snapshotPath,
      JSON.stringify(formattedSnapshot, null, 2) + "\n",
      "utf-8"
    );
  } else {
    fs.writeFileSync(
      snapshotPath,
      JSON.stringify(existingSnapshot, null, 2) + "\n",
      "utf-8"
    );
  }

  const relativePath = path
    .relative(projectRoot, snapshotPath)
    .replace(/\\/g, "/");
  console.log(`✔ Snapshot updated: ${relativePath}`);

  if (hasErrors) {
    process.exit(1);
  }
}

export const pullCommandDefinition = new Command("pull")
  .description("Pull domain snapshot from BE Studio")
  .argument(
    "[domain]",
    "Domain to pull: routes, actions, jobs, or models (optional, pulls all if omitted)"
  )
  .action(pullCommand);
