import { Command } from "commander";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  fetchPlatformMe,
  fetchRemoteServers,
  getDashboardBaseUrl,
  getServerDashboardUrl,
  loginCommandHint,
  targetLabel,
  type ConnectionTarget,
  type RemoteServerInfo,
} from "../utils/connection.js";
import {
  getAllKnownTargets,
  getValidSecretForAccount,
  listAccounts,
  updateAccountEmail,
} from "../utils/accounts-store.js";
import { getPreferredCredentialBackend } from "../utils/keychain.js";
import { getCliVersion } from "../utils/package-info.js";
import {
  findBackantProjectRoot,
  getProjectActiveSelection,
  loadRegisteredProjects,
  readLocalProjectSummary,
  registerLocalProject,
} from "../utils/project-registry.js";
import { checkForUpdate } from "../utils/update-notifier.js";
import { getGlobalSkillStatus } from "../utils/skill-installer.js";

const execFileAsync = promisify(execFile);

export interface OverviewRunningProcess {
  pid: number;
  port: number;
  label: string;
  command: string;
  cwd?: string;
  matchedProjectName?: string;
  matchedProjectPath?: string;
}

function classifyProcess(command: string): string {
  const lower = command.toLowerCase();
  if (lower.includes("vite")) return "Vite";
  if (lower.includes("next")) return "Next.js";
  if (lower.includes("be-studio-backend")) return "Backant BE";
  if (lower.includes("tsx") || lower.includes("ts-node")) return "TS Server";
  return "Node";
}

async function detectRunningLocalProcesses(): Promise<OverviewRunningProcess[]> {
  if (process.platform !== "darwin" && process.platform !== "linux") {
    return [];
  }

  try {
    const { stdout } = await execFileAsync(
      "lsof",
      ["-nP", "-iTCP", "-sTCP:LISTEN", "-F", "pcn"],
      { timeout: 1800, maxBuffer: 1024 * 1024 }
    );

    const pidPorts = new Map<number, { name: string; ports: Set<number> }>();
    let curPid = 0;
    let curName = "";

    for (const line of stdout.split("\n")) {
      if (!line) continue;
      const prefix = line[0];
      const val = line.slice(1);
      if (prefix === "p") {
        curPid = Number(val) || 0;
        curName = "";
      } else if (prefix === "c") {
        curName = val;
      } else if (prefix === "n" && curPid && curPid !== process.pid) {
        const m = val.match(/:(\d+)$/);
        if (!m) continue;
        const port = Number(m[1]);
        if (!port || port < 1024) continue;
        if (!["node", "bun", "deno", "python", "python3"].includes(curName.toLowerCase())) {
          continue;
        }
        if (!pidPorts.has(curPid)) {
          pidPorts.set(curPid, { name: curName, ports: new Set() });
        }
        pidPorts.get(curPid)!.ports.add(port);
      }
    }

    if (pidPorts.size === 0) return [];
    const pids = [...pidPorts.keys()];

    const { stdout: psOut } = await execFileAsync(
      "ps",
      ["-p", pids.join(","), "-o", "pid=,command="],
      { timeout: 1500, maxBuffer: 1024 * 1024 }
    );
    const cmdByPid = new Map<number, string>();
    for (const line of psOut.split("\n")) {
      const m = line.trim().match(/^(\d+)\s+(.+)$/);
      if (m) cmdByPid.set(Number(m[1]), m[2]);
    }

    const cwdByPid = new Map<number, string>();
    try {
      const { stdout: cwdOut } = await execFileAsync(
        "lsof",
        ["-a", "-p", pids.join(","), "-d", "cwd", "-F", "pn"],
        { timeout: 1500, maxBuffer: 1024 * 1024 }
      );
      let p = 0;
      for (const line of cwdOut.split("\n")) {
        if (line.startsWith("p")) p = Number(line.slice(1)) || 0;
        else if (line.startsWith("n") && p) cwdByPid.set(p, line.slice(1));
      }
    } catch {
      // best-effort
    }

    const results: OverviewRunningProcess[] = [];
    for (const [pid, info] of pidPorts.entries()) {
      const cmd = cmdByPid.get(pid) || info.name;
      if (cmd.includes("backant") && cmd.includes(" ui")) continue;
      const cwd = cwdByPid.get(pid);
      for (const port of info.ports) {
        if (port === 4111 && cmd.toLowerCase().includes("backant")) continue;
        results.push({
          pid,
          port,
          label: classifyProcess(cmd),
          command: cmd,
          cwd,
        });
      }
    }
    results.sort((a, b) => a.port - b.port);
    return results;
  } catch {
    return [];
  }
}

function findExecutablePath(name: string): string | null {
  const dirs = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const candidate = path.join(dir, name);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // continue
    }
  }
  return null;
}

export async function buildUnifiedOverview(options: {
  cwd?: string;
  forceRefresh?: boolean;
} = {}) {
  const cwd = options.cwd || process.cwd();
  const cwdProject = findBackantProjectRoot(cwd);
  if (cwdProject) {
    try {
      registerLocalProject(cwdProject);
    } catch {
      // ignore
    }
  }

  const cliVersion = getCliVersion();
  const [cliUpdate, runningProcesses] = await Promise.all([
    checkForUpdate(cliVersion, { force: Boolean(options.forceRefresh), timeoutMs: 2500 }),
    detectRunningLocalProcesses(),
  ]);

  const savedAccounts = listAccounts();
  const knownTargets = getAllKnownTargets();

  const remoteServers: Array<
    RemoteServerInfo & {
      accountId: string;
      accountLabel: string;
      target: ConnectionTarget;
      targetLabel: string;
      apiUrl: string;
      email?: string;
      detailsUrl: string;
      studioUrl: string;
      localProjectPath?: string;
    }
  > = [];

  // Live verify every saved account in parallel
  const accountsOverview = await Promise.all(
    savedAccounts.map(async (acc) => {
      const secret = await getValidSecretForAccount(acc);
      if (!secret?.accessToken) {
        return {
          ...acc,
          status: "expired" as const,
          statusDetail: "Credentials missing — please sign in again",
          serverCount: 0,
        };
      }

      const [meRes, srvRes] = await Promise.all([
        fetchPlatformMe(acc.apiUrl, secret.accessToken, 4500),
        fetchRemoteServers(acc.apiUrl, secret.accessToken, 4500),
      ]);

      const email =
        (meRes.ok ? meRes.profile?.email : undefined) || acc.email;
      if (meRes.ok && meRes.profile?.email) {
        updateAccountEmail(acc.id, meRes.profile.email);
      }

      const servers = srvRes.ok && srvRes.servers ? srvRes.servers : [];
      for (const srv of servers) {
        const urls = getServerDashboardUrl(acc.apiUrl, srv.id, "dev");
        remoteServers.push({
          ...srv,
          accountId: acc.id,
          accountLabel: acc.label,
          target: acc.target,
          targetLabel: acc.targetLabel,
          apiUrl: acc.apiUrl,
          email,
          detailsUrl: urls.detailsUrl,
          studioUrl: urls.studioUrl,
        });
      }

      const online = srvRes.ok;
      const expired =
        meRes.status === 401 ||
        meRes.status === 403 ||
        srvRes.status === 401 ||
        srvRes.status === 403;
      const degraded =
        (srvRes.status ?? 0) >= 500 || (meRes.status ?? 0) >= 500;

      const status = online
        ? ("online" as const)
        : expired
          ? ("expired" as const)
          : degraded
            ? ("degraded" as const)
            : ("offline" as const);

      const statusDetail = online
        ? undefined
        : expired
          ? "Session expired — sign in again"
          : degraded
            ? `API error (${srvRes.status ?? meRes.status ?? 500}): ${srvRes.error || meRes.error || "Server error"}`
            : acc.target === "local"
              ? "Local backend not running"
              : srvRes.error || meRes.error || "Unreachable";

      return {
        ...acc,
        email,
        userId: meRes.profile?.id || acc.userId,
        tenantId: meRes.profile?.tenantId || acc.tenantId,
        status,
        statusDetail,
        serverCount: servers.length,
      };
    })
  );

  // Target-level summary (reflects active account for each stack)
  const targets = knownTargets.map(({ target, apiUrl }) => {
    const forTarget = accountsOverview.filter((a) => a.target === target);
    const active = forTarget.find((a) => a.isActive) || forTarget[0];
    const dashboardUrl = `${getDashboardBaseUrl(apiUrl)}/dashboard`;
    const hint = loginCommandHint(
      target === "staging"
        ? { staging: true }
        : target === "local"
          ? { local: true }
          : target === "cloud"
            ? {}
            : { url: apiUrl }
    );

    if (!active) {
      return {
        target,
        label: targetLabel(target),
        apiUrl,
        dashboardUrl,
        loggedIn: false,
        accountCount: 0,
        status: "unauthenticated" as const,
        loginHint: hint,
        serverCount: 0,
      };
    }

    return {
      target,
      label: targetLabel(target),
      apiUrl: active.apiUrl,
      dashboardUrl,
      loggedIn: true,
      accountCount: forTarget.length,
      activeAccountId: active.id,
      activeAccountLabel: active.label,
      email: active.email,
      userId: active.userId,
      tenantId: active.tenantId,
      status: active.status,
      statusDetail: active.statusDetail,
      loginHint: hint,
      serverCount: active.serverCount,
    };
  });

  // Projects enriched with pinned account, remote confirmation, and live ports
  const registered = loadRegisteredProjects();
  const projects = registered
    .map((entry) => {
      const summary = readLocalProjectSummary(entry.path);
      if (!summary) return null;

      const workspaceRoot =
        path.basename(summary.path) === "backend"
          ? path.dirname(summary.path)
          : summary.path;

      const matchedProcs = runningProcesses.filter((proc) => {
        const hay = `${proc.cwd || ""} ${proc.command}`;
        return hay.includes(workspaceRoot) || hay.includes(summary.path);
      });
      for (const proc of matchedProcs) {
        proc.matchedProjectName = summary.name;
        proc.matchedProjectPath = summary.path;
      }

      const enrichedTargets = summary.targets.map((t) => {
        const pinnedAcc = t.accountId
          ? accountsOverview.find((a) => a.id === t.accountId)
          : accountsOverview.find((a) => a.target === t.target && a.isActive) ||
            accountsOverview.find((a) => a.target === t.target);
        const matchingRemote = remoteServers.find(
          (srv) => srv.target === t.target && srv.id === t.serverId
        );
        if (matchingRemote) {
          matchingRemote.localProjectPath = summary.path;
        }
        return {
          ...t,
          accountId: t.accountId || pinnedAcc?.id,
          accountLabel: t.accountLabel || pinnedAcc?.label,
          email: t.email || pinnedAcc?.email,
          userId: t.userId || pinnedAcc?.userId,
          pinnedAccountMissing:
            Boolean(t.accountId) &&
            !accountsOverview.some((a) => a.id === t.accountId),
          remoteConfirmed: Boolean(matchingRemote),
          remoteMissing:
            Boolean(t.serverId) &&
            pinnedAcc?.status === "online" &&
            !matchingRemote,
        };
      });

      // Also link remote servers matching by name
      for (const srv of remoteServers) {
        if (
          srv.name === summary.name &&
          !enrichedTargets.some(
            (t) => t.target === srv.target && t.serverId === srv.id
          )
        ) {
          srv.localProjectPath = summary.path;
          enrichedTargets.push({
            target: srv.target,
            apiUrl: srv.apiUrl,
            serverId: srv.id,
            env: "dev",
            accountId: srv.accountId,
            accountLabel: srv.accountLabel,
            email: srv.email,
            userId: srv.ownerId,
            label: srv.targetLabel,
            dashboardUrl: `${getDashboardBaseUrl(srv.apiUrl)}/dashboard`,
            detailsUrl: srv.detailsUrl,
            studioUrl: srv.studioUrl,
            pinnedAccountMissing: false,
            remoteConfirmed: true,
            remoteMissing: false,
          });
        }
      }

      const rank = (t: string) =>
        t === "cloud" ? 0 : t === "staging" ? 1 : t === "local" ? 2 : 3;
      enrichedTargets.sort((a, b) => rank(a.target) - rank(b.target));

      const selection = getProjectActiveSelection(summary.path);
      const fallbackTarget = enrichedTargets[0]?.target;
      const activeTarget = selection.activeTarget || fallbackTarget;
      const matchedTarget = enrichedTargets.find((t) => t.target === activeTarget);
      const activeEnv = selection.activeEnv || matchedTarget?.env || "dev";

      return {
        ...summary,
        activeTarget,
        activeEnv,
        targets: enrichedTargets,
        runningProcesses: matchedProcs,
      };
    })
    .filter((p): p is NonNullable<typeof p> => Boolean(p));

  // Actionable alerts
  const alerts: Array<{
    id: string;
    severity: "update" | "warning" | "error";
    title: string;
    subtitle: string;
    actionTitle?: string;
    actionType?: "upgradeCli" | "syncAiAgents" | "login" | "refresh" | "openUrl";
    actionTarget?: string;
  }> = [];

  const aiAgents = getGlobalSkillStatus(os.homedir());

  if (cliUpdate.updateAvailable && cliUpdate.latestVersion) {
    alerts.push({
      id: `cli-update-${cliUpdate.latestVersion}`,
      severity: "update",
      title: `Backant CLI v${cliUpdate.latestVersion} available`,
      subtitle: `Installed v${cliVersion} → v${cliUpdate.latestVersion}`,
      actionTitle: "Upgrade CLI",
      actionType: "upgradeCli",
    });
  }

  if (!aiAgents.allCurrent) {
    alerts.push({
      id: `ai-agents-sync-${cliVersion}`,
      severity: "update",
      title:
        aiAgents.installedCount === 0
          ? "Connect AI coding agents to Backant"
          : `Sync AI coding agent skills (${aiAgents.installedCount}/${aiAgents.totalCount} ready)`,
      subtitle:
        "Install global Backant skill for Claude Code, Cursor, Antigravity, and Codex so any new project works immediately.",
      actionTitle: "Connect AI Agents",
      actionType: "syncAiAgents",
    });
  }

  for (const acc of accountsOverview) {
    if (acc.status === "expired") {
      alerts.push({
        id: `expired-${acc.id}`,
        severity: "error",
        title: `${acc.label} (${acc.targetLabel}) session expired`,
        subtitle: acc.email || acc.id,
        actionTitle: "Sign In",
        actionType: "login",
        actionTarget: acc.target,
      });
    } else if (
      acc.status === "degraded" &&
      (acc.target === "cloud" || acc.target === "staging")
    ) {
      alerts.push({
        id: `degraded-${acc.target}`,
        severity: "error",
        title: `${acc.targetLabel} API error`,
        subtitle: acc.statusDetail || "Backend returned 5xx",
        actionTitle: "Retry",
        actionType: "refresh",
      });
    }
  }

  for (const proj of projects) {
    for (const link of proj.targets) {
      if (link.pinnedAccountMissing) {
        alerts.push({
          id: `missing-acc-${proj.name}-${link.target}`,
          severity: "warning",
          title: `${proj.name} pinned account signed out`,
          subtitle: `Linked to ${link.accountLabel || link.email || link.accountId} on ${link.label}`,
          actionTitle: "Sign In",
          actionType: "login",
          actionTarget: link.target,
        });
      }
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    cli: {
      installedVersion: cliVersion,
      latestVersion: cliUpdate.latestVersion,
      updateAvailable: cliUpdate.updateAvailable,
      binaryPath: findExecutablePath("backant") || process.argv[1],
      nodeVersion: process.version,
      nodePath: process.execPath,
      npmPath: findExecutablePath("npm"),
      credentialStore: getPreferredCredentialBackend(),
      homeDir: os.homedir(),
    },
    aiAgents,
    accounts: accountsOverview,
    targets,
    projects,
    remoteServers,
    runningProcesses,
    alerts,
  };
}

export const overviewCommand = new Command("overview")
  .description(
    "Return unified Backant workspace overview (CLI, accounts, targets, projects, remote servers, running ports, alerts)"
  )
  .option("--json", "Output structured JSON (used by Backant Desktop and AI agents)")
  .option("--refresh", "Force live npm update check")
  .action(async (options: { json?: boolean; refresh?: boolean }) => {
    const overview = await buildUnifiedOverview({
      cwd: process.cwd(),
      forceRefresh: Boolean(options.refresh),
    });

    if (options.json) {
      console.log(JSON.stringify(overview, null, 2));
      return;
    }

    console.log(
      `Backant CLI v${overview.cli.installedVersion} (${overview.cli.credentialStore})`
    );
    console.log(
      `Accounts: ${overview.accounts.length} · Projects: ${overview.projects.length} · Remote Servers: ${overview.remoteServers.length} · Running Ports: ${overview.runningProcesses.length}`
    );
    if (overview.alerts.length > 0) {
      console.log("\nAlerts:");
      for (const a of overview.alerts) {
        console.log(`  ! ${a.title} — ${a.subtitle}`);
      }
    }
  });
