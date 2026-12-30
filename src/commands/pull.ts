import { Command } from "commander";
import fs from "fs";
import path from "path";
import { writeSnapshotToWorkspace } from "../utils/snapshot-writer.js";
import { addTargetOptions } from "../utils/connection.js";
import {
  type ResolvedAccountConnection,
  resolveProjectConnection,
} from "../utils/accounts-store.js";
import {
  readProjectTargets,
  registerLocalProject,
  type TargetHashes,
} from "../utils/project-registry.js";
import {
  canonicalizeWorkspace,
  canonicalizeSnapshot,
} from "../utils/format-utils.js";
import { handleApiErrorResponse, type BackantApiError } from "../utils/api-client.js";
import { generateProjectTypes } from "../lib/typegen.js";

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

import { resolveProjectConfigPath } from "../utils/project-config.js";

function loadConfig(projectRoot: string): { autoFormat?: boolean } | null {
  const configPath = resolveProjectConfigPath(projectRoot);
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

export interface PullCommandOptions {
  local?: boolean;
  staging?: boolean;
  env?: string;
  url?: string;
  token?: string;
  account?: string;
  projectRoot?: string;
}

const VALID_ENVS = ["dev", "staging", "prod"] as const;

async function pullDomain(
  apiUrl: string,
  accessToken: string,
  domain: string,
  serverId: string,
  env: string = "dev"
): Promise<NonNullable<PullResponse["data"]>> {
  const url = `${apiUrl.replace(
    /\/+$/,
    ""
  )}/system/snapshot/pull?domain=${domain}&serverId=${serverId}&env=${env}`;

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
    apiResponse = (await response.json()) as PullResponse;
  } catch {
    throw await handleApiErrorResponse({
      response,
      nonJson: true,
      apiUrl,
      accessToken,
      command: "pull",
      method: "GET",
      endpointPath: "/system/snapshot/pull",
      defaultMessage: "Failed to parse response as JSON",
      silentNotice: true,
    });
  }

  if (!response.ok || !apiResponse.success) {
    throw await handleApiErrorResponse({
      response,
      body: apiResponse,
      apiUrl,
      accessToken,
      command: "pull",
      method: "GET",
      endpointPath: "/system/snapshot/pull",
      defaultMessage: "Pull failed",
      silentNotice: true,
    });
  }

  if (!apiResponse.data) {
    throw new Error("Response missing data field");
  }

  return apiResponse.data;
}

export async function pullCommand(
  domain?: string,
  options: PullCommandOptions = {}
) {
  const resolvedEnv = options.env || process.env.BESTUDIO_ENV || "dev";
  if (!VALID_ENVS.includes(resolvedEnv as any)) {
    console.error(
      `✖ Invalid environment "${resolvedEnv}". Must be one of: ${VALID_ENVS.join(
        ", "
      )}`
    );
    process.exit(1);
  }

  const projectRoot = options.projectRoot || process.cwd();

  let connection: ResolvedAccountConnection;
  let apiUrl: string;
  let accessToken: string;
  try {
    connection = await resolveProjectConnection({ options, projectRoot });
    apiUrl = connection.apiUrl;
    accessToken = connection.accessToken;
  } catch (error: any) {
    console.error(`✖ ${error.message || "Connection could not be resolved"}`);
    process.exit(1);
  }

  // 2. Check project
  const snapshotFile = loadSnapshotFile(projectRoot);
  const targetLink = readProjectTargets(projectRoot)[connection.target];
  const targetServerId =
    targetLink?.envs?.[resolvedEnv]?.serverId ||
    targetLink?.serverId ||
    snapshotFile?.serverId;

  if (!targetServerId) {
    console.error("✖ No snapshot file found or missing serverId");
    console.error("  Run `backant push` first to create snapshot");
    process.exit(1);
  }

  // 3. Determine domains to pull
  const allDomains = ["routes", "actions", "jobs", "models", "flows", "lib", "views", "applicationAuth"];
  const domainsToPull: string[] = domain ? [domain] : allDomains;

  // 4. Validate domain(s)
  for (const dom of domainsToPull) {
    if (!allDomains.includes(dom)) {
      console.error(
        "✖ Domain must be one of: routes, actions, jobs, models, flows, lib, views, applicationAuth"
      );
      process.exit(1);
    }
  }

  // 5. Pull each domain
  const snapshotPath = path.join(projectRoot, ".bestudio", "snapshot.json");
  const snapshotDir = path.dirname(snapshotPath);

  if (!fs.existsSync(snapshotDir)) {
    fs.mkdirSync(snapshotDir, { recursive: true });
  }

  // Load existing snapshot (preserves flows, services, assets, etc.)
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
  const pulledHashes: TargetHashes = {};

  for (const dom of domainsToPull) {
    try {
      console.log(`📥 Pulling ${dom} domain...`);

      const result = await pullDomain(
        apiUrl,
        accessToken,
        dom,
        targetServerId,
        resolvedEnv
      );

      if (
        (dom === "routes" ||
          dom === "actions" ||
          dom === "jobs" ||
          dom === "models" ||
          dom === "flows" ||
          dom === "lib" ||
          dom === "views" ||
          dom === "applicationAuth") &&
        result.currentHash
      ) {
        (pulledHashes as any)[dom] = result.currentHash;
      }
      if (result.algorithmHash) {
        pulledHashes.algorithm = result.algorithmHash;
      }

      // Update snapshot for this domain
      existingSnapshot = {
        ...existingSnapshot,
        snapshotFormatVersion: existingSnapshot.snapshotFormatVersion || 1,
        env: resolvedEnv,
        ...(dom === "applicationAuth"
          ? {
              applicationAuth: Array.isArray(result.snapshot) && result.snapshot.length > 0 ? result.snapshot[0] : undefined,
            }
          : { [dom]: result.snapshot }),
        hashes: {
          ...((existingSnapshot as any).env === resolvedEnv ? existingSnapshot.hashes : undefined),
          ...(result.currentHash ? { [dom]: result.currentHash } : {}),
          algorithm: result.algorithmHash,
        },
      };

      // Write workspace files for this domain
      if (dom === "applicationAuth") {
        writeSnapshotToWorkspace(
          { applicationAuth: Array.isArray(result.snapshot) ? result.snapshot : [] },
          projectRoot,
          dom
        );
      } else {
        writeSnapshotToWorkspace(existingSnapshot, projectRoot, dom);
      }
      console.log(`✔ Workspace files updated for ${dom} domain`);

      // Apply autoFormat if enabled (for this domain)
      if (autoFormat) {
        canonicalizeWorkspace(dom, projectRoot);
      }

      console.log(`✔ Pulled ${dom} domain`);
    } catch (error: any) {
      // Allow graceful skip of "flows", "lib", or "views" on older backends that return 400 when pulling all domains
      if (!domain && (dom === "flows" || dom === "lib" || dom === "views") && error.status === 400) {
        console.warn(
          `⚠ Skipping ${dom} domain pull (backend does not support pulling ${dom})`
        );
        continue;
      }

      const apiErr = error as BackantApiError;
      const statusSuffix = apiErr?.status ? ` (HTTP ${apiErr.status})` : "";
      console.error(`✖ Failed to pull ${dom} domain${statusSuffix}`);
      if (error.message) {
        console.error(`  ${error.message}`);
      }
      if (apiErr?.traceId) {
        console.error(`  Trace ID: ${apiErr.traceId}`);
      }
      if (apiErr?.autoReportedCode) {
        console.error(`\n📨 Automatically reported to Backant (${apiErr.autoReportedCode})`);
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
  try {
    generateProjectTypes(projectRoot);
  } catch {
    // Non-fatal if models/jobs are malformed during pull
  }

  try {
    registerLocalProject(projectRoot, {
      target: connection.target,
      link: {
        apiUrl,
        serverId: targetServerId,
        env: resolvedEnv,
        accountId: connection.accountId,
        accountLabel: connection.accountLabel,
        userId: connection.userId,
        tenantId: connection.tenantId,
        email: connection.email,
        pulledAt: new Date().toISOString(),
        ...(Object.keys(pulledHashes).length > 0 ? { hashes: pulledHashes } : {}),
      },
    });
  } catch {
    // Registry update is best-effort.
  }

  if (hasErrors) {
    process.exit(1);
  }
}

export const pullCommandDefinition = addTargetOptions(
  new Command("pull")
    .description("Pull domain snapshot from BE Studio")
    .argument(
      "[domain]",
      "Domain to pull: routes, actions, jobs, models, flows, or applicationAuth (optional, pulls all if omitted)"
    )
    .option(
      "--env <env>",
      "Environment on the selected target (default: BESTUDIO_ENV or dev)"
    )
    .option(
      "--account <account>",
      "Account ID, label (e.g. Work), or email to use for this pull"
    )
    .option(
      "--token <token>",
      "Access token for this command; otherwise use saved target credentials"
    )
)
  .addHelpText(
    "after",
    `
Examples:
  backant pull
  backant pull flows --staging --env dev
  backant pull flows --env prod
`
  )
  .action((domain, options) => pullCommand(domain, options));
