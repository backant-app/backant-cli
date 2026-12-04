import { Command } from "commander";
import {
  fetchPlatformMe,
  fetchRemoteServers,
  getServerDashboardUrl,
  targetLabel,
} from "../utils/connection.js";
import {
  getValidSecretForAccount,
  listAccounts,
  updateAccountEmail,
} from "../utils/accounts-store.js";
import {
  findBackantProjectRoot,
  readLocalProjectSummary,
  registerLocalProject,
} from "../utils/project-registry.js";

interface StatusOptions {
  offline?: boolean;
  json?: boolean;
  path?: string;
}

async function runStatus(options: StatusOptions): Promise<void> {
  const projectRoot = findBackantProjectRoot(options.path || process.cwd());
  if (!projectRoot) {
    console.error("✖ No Backant project found in current directory.");
    console.error("  Run this command inside a project containing backant.config.json (or bestudio.config.json).");
    process.exit(1);
  }

  registerLocalProject(projectRoot);
  const summary = readLocalProjectSummary(projectRoot);
  if (!summary) {
    console.error("✖ Could not read project config (backant.config.json / bestudio.config.json).");
    process.exit(1);
  }

  const savedAccounts = listAccounts();
  const remoteMatches: Array<{
    target: string;
    label: string;
    apiUrl: string;
    accountId: string;
    accountLabel: string;
    email?: string;
    userId?: string;
    serverId: string;
    serverName: string;
    detailsUrl: string;
    studioUrl: string;
    linkedLocally: boolean;
  }> = [];

  if (!options.offline) {
    await Promise.all(
      savedAccounts.map(async (acc) => {
        const secret = await getValidSecretForAccount(acc);
        if (!secret?.accessToken) return;

        const [meRes, serversRes] = await Promise.all([
          fetchPlatformMe(acc.apiUrl, secret.accessToken),
          fetchRemoteServers(acc.apiUrl, secret.accessToken),
        ]);

        const email = meRes.ok ? meRes.profile?.email || acc.email : acc.email;
        if (meRes.ok && meRes.profile?.email) {
          updateAccountEmail(acc.id, meRes.profile.email);
        }

        if (serversRes.ok && serversRes.servers) {
          for (const srv of serversRes.servers) {
            const linked = summary.targets.some(
              (t) => t.serverId === srv.id && t.target === acc.target
            );
            const nameMatch = srv.name === summary.name;
            if (linked || nameMatch) {
              const urls = getServerDashboardUrl(acc.apiUrl, srv.id, "dev");
              remoteMatches.push({
                target: acc.target,
                label: targetLabel(acc.target),
                apiUrl: acc.apiUrl,
                accountId: acc.id,
                accountLabel: acc.label,
                email,
                userId: meRes.profile?.id || acc.userId,
                serverId: srv.id,
                serverName: srv.name,
                detailsUrl: urls.detailsUrl,
                studioUrl: urls.studioUrl,
                linkedLocally: linked,
              });
            }
          }
        }
      })
    );
  }

  if (options.json) {
    console.log(
      JSON.stringify(
        {
          project: summary,
          remoteMatches,
        },
        null,
        2
      )
    );
    return;
  }

  console.log(`Project: ${summary.name} (v${summary.version})`);
  console.log(`Path:    ${summary.path}`);
  console.log(
    `Auth:    ${
      summary.applicationAuth.enabled
        ? `enabled (${summary.applicationAuth.template || "custom"})`
        : "disabled"
    }`
  );
  console.log(
    `Items:   ${summary.counts.routes} route(s), ${summary.counts.models} model(s), ${summary.counts.flows} flow(s), ${summary.counts.jobs} job(s), ${summary.counts.services} service(s)`
  );

  console.log("\nLinked Targets:");
  if (summary.targets.length === 0) {
    console.log("  (none yet — run `backant push` or `backant push --staging`)");
  } else {
    for (const t of summary.targets) {
      const pinned = t.accountId
        ? savedAccounts.find((a) => a.id === t.accountId)
        : savedAccounts.find((a) => a.target === t.target && a.isActive) ||
          savedAccounts.find((a) => a.target === t.target);
      const labelPrefix = t.accountLabel || pinned?.label;
      const emailOrId = t.email || pinned?.email || t.userId || pinned?.userId;
      const account = labelPrefix
        ? `${labelPrefix}${emailOrId ? ` (${emailOrId})` : ""}`
        : emailOrId || "unknown account";
      const missingWarning =
        t.accountId && !pinned ? " [pinned account signed out]" : "";

      console.log(`  • ${t.label} (${t.apiUrl})`);
      console.log(`    Server ID: ${t.serverId || "unlinked"}`);
      console.log(`    Env:       ${t.env || "dev"}`);
      console.log(`    Account:   ${account}${missingWarning}`);
      if (t.pushedAt) {
        console.log(`    Last Push: ${t.pushedAt}`);
      }
      if (t.studioUrl) {
        console.log(`    Studio:    ${t.studioUrl}`);
      }
      if (t.detailsUrl) {
        console.log(`    Dashboard: ${t.detailsUrl}`);
      }
    }
  }

  if (!options.offline) {
    console.log("\nLive Remote Servers Matching This Project:");
    if (remoteMatches.length === 0) {
      console.log("  (no matching servers found on your logged-in targets)");
    } else {
      for (const match of remoteMatches) {
        console.log(
          `  ✔ ${match.label}: ${match.serverName} (${match.serverId})`
        );
        console.log(
          `    Account: ${match.accountLabel}${match.email ? ` (${match.email})` : ""}`
        );
        console.log(`    Studio:  ${match.studioUrl}`);
      }
    }
  }
}

export const statusCommand = new Command("status")
  .description(
    "Show current Backant project info, linked targets (Cloud/staging/local), owner account, and dashboard links"
  )
  .option("--path <dir>", "Project directory to inspect (defaults to cwd)")
  .option("--offline", "Skip live remote server lookups")
  .option("--json", "Output structured JSON")
  .action((options: StatusOptions) => runStatus(options));
