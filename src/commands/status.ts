import { Command } from "commander";
import {
  fetchPlatformMe,
  fetchRemoteServers,
  getServerDashboardUrl,
  listSavedAuthProfiles,
  targetLabel,
  updateSavedProfileEmail,
} from "../utils/connection.js";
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
    console.error("  Run this command inside a project containing bestudio.config.json.");
    process.exit(1);
  }

  registerLocalProject(projectRoot);
  const summary = readLocalProjectSummary(projectRoot);
  if (!summary) {
    console.error("✖ Could not read bestudio.config.json.");
    process.exit(1);
  }

  const savedProfiles = listSavedAuthProfiles();
  const remoteMatches: Array<{
    target: string;
    label: string;
    apiUrl: string;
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
      savedProfiles.map(async (profile) => {
        const [meRes, serversRes] = await Promise.all([
          fetchPlatformMe(profile.apiUrl, profile.accessToken),
          fetchRemoteServers(profile.apiUrl, profile.accessToken),
        ]);

        const email = meRes.ok ? meRes.profile?.email || profile.email : profile.email;
        if (meRes.ok && meRes.profile?.email) {
          updateSavedProfileEmail(profile.target, profile.apiUrl, meRes.profile.email);
        }

        if (serversRes.ok && serversRes.servers) {
          for (const srv of serversRes.servers) {
            const linked = summary.targets.some(
              (t) => t.serverId === srv.id && t.target === profile.target
            );
            const nameMatch = srv.name === summary.name;
            if (linked || nameMatch) {
              const urls = getServerDashboardUrl(profile.apiUrl, srv.id, "dev");
              remoteMatches.push({
                target: profile.target,
                label: targetLabel(profile.target),
                apiUrl: profile.apiUrl,
                email,
                userId: meRes.profile?.id || profile.userId,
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
      const profile = savedProfiles.find((p) => p.target === t.target);
      const account =
        t.email || profile?.email || t.userId || profile?.userId || "unknown account";
      console.log(`  • ${t.label} (${t.apiUrl})`);
      console.log(`    Server ID: ${t.serverId || "unlinked"}`);
      console.log(`    Env:       ${t.env || "dev"}`);
      console.log(`    Account:   ${account}`);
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
          `    Account: ${match.email || match.userId || "unknown"}`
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
