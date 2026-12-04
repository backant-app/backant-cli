import { Command } from "commander";
import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { hasProjectConfig } from "../utils/project-config.js";
import {
  DEFAULT_API_URL,
  LOCAL_API_URL,
  STAGING_API_URL,
  fetchPlatformMe,
  fetchRemoteServers,
  getDashboardBaseUrl,
  getServerDashboardUrl,
  listSavedAuthProfiles,
  loadAuthForTarget,
  loginCommandHint,
  targetLabel,
  updateSavedProfileEmail,
  type ConnectionTarget,
  type RemoteServerInfo,
} from "../utils/connection.js";
import {
  discoverBackantProjectsInDir,
  findBackantProjectRoot,
  loadRegisteredProjects,
  readLocalProjectSummary,
  registerLocalProject,
  unregisterLocalProject,
} from "../utils/project-registry.js";
import { validateProject } from "./validate.js";
import { renderControlCenterHtml } from "../ui/control-center-html.js";
import { getCliVersion } from "../utils/package-info.js";
import { checkForUpdate } from "../utils/update-notifier.js";

const execFileAsync = promisify(execFile);

interface RunningProcessInfo {
  pid: number;
  port: number;
  label: string;
  command: string;
  cwd?: string;
  matchedProjectName?: string;
  matchedProjectPath?: string;
}

interface TargetOverview {
  target: ConnectionTarget;
  label: string;
  apiUrl: string;
  dashboardUrl: string;
  loggedIn: boolean;
  email?: string;
  userId?: string;
  tenantId?: string;
  status: "online" | "expired" | "error" | "unauthenticated";
  statusDetail?: string;
  loginHint?: string;
  serverCount: number;
}

interface RemoteServerView extends RemoteServerInfo {
  target: ConnectionTarget;
  label: string;
  apiUrl: string;
  email?: string;
  detailsUrl: string;
  studioUrl: string;
  localProjectPath?: string;
}

function classifyProcessLabel(command: string): string {
  const lower = command.toLowerCase();
  if (lower.includes("vite")) return "Vite Dev Server";
  if (lower.includes("next")) return "Next.js Dev Server";
  if (lower.includes("be-studio-backend")) return "Local Backant Backend";
  if (lower.includes("tsx") || lower.includes("ts-node")) return "TypeScript Server";
  if (lower.includes("node")) return "Node Server";
  return "Local Server";
}

async function detectRunningLocalProcesses(): Promise<RunningProcessInfo[]> {
  if (process.platform !== "darwin" && process.platform !== "linux") {
    return [];
  }

  try {
    const { stdout } = await execFileAsync(
      "lsof",
      ["-nP", "-iTCP", "-sTCP:LISTEN", "-F", "pcn"],
      { timeout: 1500, maxBuffer: 1024 * 1024 }
    );

    const pidPorts = new Map<number, { commandName: string; ports: Set<number> }>();
    let currentPid = 0;
    let currentName = "";

    for (const line of stdout.split("\n")) {
      if (!line) continue;
      const prefix = line[0];
      const value = line.slice(1);
      if (prefix === "p") {
        currentPid = Number(value) || 0;
        currentName = "";
      } else if (prefix === "c") {
        currentName = value;
      } else if (prefix === "n" && currentPid && currentPid !== process.pid) {
        const portMatch = value.match(/:(\d+)$/);
        if (!portMatch) continue;
        const port = Number(portMatch[1]);
        if (!port || port < 1024) continue;
        const lowerName = currentName.toLowerCase();
        if (!["node", "bun", "deno", "python", "python3"].includes(lowerName)) {
          continue;
        }
        if (!pidPorts.has(currentPid)) {
          pidPorts.set(currentPid, {
            commandName: currentName,
            ports: new Set(),
          });
        }
        pidPorts.get(currentPid)!.ports.add(port);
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
      const trimmed = line.trim();
      if (!trimmed) continue;
      const match = trimmed.match(/^(\d+)\s+(.+)$/);
      if (match) {
        cmdByPid.set(Number(match[1]), match[2]);
      }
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
      // cwd lookup is best-effort
    }

    const results: RunningProcessInfo[] = [];
    for (const [pid, info] of pidPorts.entries()) {
      const command = cmdByPid.get(pid) || info.commandName;
      if (command.includes("backant") && command.includes(" ui")) continue;
      const cwd = cwdByPid.get(pid);
      for (const port of info.ports) {
        results.push({
          pid,
          port,
          label: classifyProcessLabel(command),
          command,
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

function expandHome(inputPath: string): string {
  if (inputPath.startsWith("~/") || inputPath === "~") {
    return path.join(os.homedir(), inputPath.slice(1));
  }
  return inputPath;
}

export async function buildControlCenterOverview(cwd: string = process.cwd()) {
  // Auto-register cwd project if we're launched inside one
  const cwdProject = findBackantProjectRoot(cwd);
  if (cwdProject) {
    try {
      registerLocalProject(cwdProject);
    } catch {
      // ignore
    }
  }

  const saved = listSavedAuthProfiles();
  const targetDefs: Array<{ target: ConnectionTarget; apiUrl: string }> = [
    { target: "cloud", apiUrl: DEFAULT_API_URL },
    { target: "staging", apiUrl: STAGING_API_URL },
    { target: "local", apiUrl: LOCAL_API_URL },
  ];
  for (const s of saved) {
    if (!targetDefs.some((t) => t.target === s.target)) {
      targetDefs.push({ target: s.target, apiUrl: s.apiUrl });
    }
  }

  const remoteServers: RemoteServerView[] = [];
  const targets: TargetOverview[] = await Promise.all(
    targetDefs.map(async ({ target, apiUrl }) => {
      const profile = loadAuthForTarget(target, apiUrl);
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

      if (!profile) {
        return {
          target,
          label: targetLabel(target),
          apiUrl,
          dashboardUrl,
          loggedIn: false,
          status: "unauthenticated" as const,
          loginHint: hint,
          serverCount: 0,
        };
      }

      const [meRes, serversRes] = await Promise.all([
        fetchPlatformMe(profile.apiUrl, profile.accessToken, 4000),
        fetchRemoteServers(profile.apiUrl, profile.accessToken, 4000),
      ]);

      const email =
        (meRes.ok ? meRes.profile?.email : undefined) || profile.email;
      if (meRes.ok && meRes.profile?.email) {
        updateSavedProfileEmail(target, profile.apiUrl, meRes.profile.email);
      }

      const servers = serversRes.ok && serversRes.servers ? serversRes.servers : [];
      for (const srv of servers) {
        const urls = getServerDashboardUrl(profile.apiUrl, srv.id, "dev");
        remoteServers.push({
          ...srv,
          target,
          label: targetLabel(target),
          apiUrl: profile.apiUrl,
          email,
          detailsUrl: urls.detailsUrl,
          studioUrl: urls.studioUrl,
        });
      }

      const expired =
        meRes.status === 401 ||
        meRes.status === 403 ||
        serversRes.status === 401 ||
        serversRes.status === 403;
      const online = meRes.ok || serversRes.ok;

      return {
        target,
        label: targetLabel(target),
        apiUrl: profile.apiUrl,
        dashboardUrl,
        loggedIn: true,
        email,
        userId: meRes.profile?.id || profile.userId,
        tenantId: meRes.profile?.tenantId || profile.tenantId,
        status: online
          ? ("online" as const)
          : expired
            ? ("expired" as const)
            : ("error" as const),
        statusDetail: !online
          ? serversRes.error || meRes.error || "Unreachable"
          : undefined,
        loginHint: hint,
        serverCount: servers.length,
      };
    })
  );

  const runningProcesses = await detectRunningLocalProcesses();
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

      // Enrich target links with live account email & live remote confirmation
      const enrichedTargets = summary.targets.map((t) => {
        const targetInfo = targets.find((x) => x.target === t.target);
        const matchingRemote = remoteServers.find(
          (srv) => srv.target === t.target && srv.id === t.serverId
        );
        if (matchingRemote) {
          matchingRemote.localProjectPath = summary.path;
        }
        return {
          ...t,
          email: t.email || targetInfo?.email,
          userId: t.userId || targetInfo?.userId,
          remoteConfirmed: Boolean(matchingRemote),
          remoteMissing:
            Boolean(t.serverId) &&
            targetInfo?.status === "online" &&
            !matchingRemote,
        };
      });

      // Also show remote servers matching by project name even if not yet in targets.json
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
            email: srv.email,
            userId: srv.ownerId,
            label: srv.label,
            dashboardUrl: `${getDashboardBaseUrl(srv.apiUrl)}/dashboard`,
            detailsUrl: srv.detailsUrl,
            studioUrl: srv.studioUrl,
            remoteConfirmed: true,
            remoteMissing: false,
          });
        }
      }

      return {
        ...summary,
        targets: enrichedTargets,
        runningProcesses: matchedProcs,
      };
    })
    .filter((p): p is NonNullable<typeof p> => Boolean(p));

  const cliUpdate = await checkForUpdate(getCliVersion(), { timeoutMs: 1500 });

  return {
    generatedAt: new Date().toISOString(),
    defaultScanDir: path.dirname(cwdProject ? path.dirname(cwdProject) : cwd),
    cli: cliUpdate,
    targets,
    projects,
    remoteServers,
    runningProcesses,
  };
}

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, any>> {
  return new Promise((resolve) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += String(chunk);
      if (raw.length > 64 * 1024) req.destroy();
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(raw || "{}"));
      } catch {
        resolve({});
      }
    });
    req.on("error", () => resolve({}));
  });
}

function sendJson(
  res: http.ServerResponse,
  status: number,
  payload: unknown
): void {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(payload));
}

function runValidateCaptured(projectPath: string): {
  ok: boolean;
  output: string;
} {
  try {
    const result = validateProject(projectPath);
    const lines: string[] = [];
    if (result.valid) {
      lines.push(
        `✔ Validation passed (${result.stats.routes} routes, ${result.stats.actions} actions, ${result.stats.models} models, ${result.stats.flows} flows, ${result.stats.jobs} jobs)`
      );
    } else {
      lines.push(`✖ Validation failed with ${result.errors.length} error(s):`);
      for (const err of result.errors) {
        lines.push(`  - ${err.message}${err.path ? ` (${err.path})` : ""}`);
      }
    }
    if (result.warnings.length > 0) {
      lines.push(`⚠ ${result.warnings.length} warning(s):`);
      for (const warn of result.warnings) {
        lines.push(`  - ${warn.message}${warn.path ? ` (${warn.path})` : ""}`);
      }
    }
    return { ok: result.valid, output: lines.join("\n") };
  } catch (error: any) {
    return {
      ok: false,
      output: error?.message || "Validation failed",
    };
  }
}

export function createControlCenterServer(options: {
  cwd?: string;
} = {}): http.Server {
  const cwd = options.cwd || process.cwd();
  let cachedOverview: Awaited<ReturnType<typeof buildControlCenterOverview>> | null = null;
  let cachedAt = 0;

  async function getOverview(force: boolean) {
    if (!force && cachedOverview && Date.now() - cachedAt < 10_000) {
      return cachedOverview;
    }
    cachedOverview = await buildControlCenterOverview(cwd);
    cachedAt = Date.now();
    return cachedOverview;
  }

  return http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");

    if (req.method === "GET" && url.pathname === "/") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(renderControlCenterHtml());
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/overview") {
      const overview = await getOverview(false);
      sendJson(res, 200, overview);
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/refresh") {
      const overview = await getOverview(true);
      sendJson(res, 200, overview);
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/projects/register") {
      const body = await readJsonBody(req);
      const rawPath = typeof body.path === "string" ? body.path.trim() : "";
      if (!rawPath) {
        sendJson(res, 400, { ok: false, error: "Path is required" });
        return;
      }
      const resolved = path.resolve(expandHome(rawPath));
      if (!fs.existsSync(resolved)) {
        sendJson(res, 404, { ok: false, error: `Path not found: ${resolved}` });
        return;
      }

      const discovered = discoverBackantProjectsInDir(resolved, 4);
      cachedOverview = null;
      sendJson(res, 200, {
        ok: true,
        count: discovered.length,
        projects: discovered,
      });
      return;
    }

    if (req.method === "DELETE" && url.pathname === "/api/projects") {
      const body = await readJsonBody(req);
      const rawPath = typeof body.path === "string" ? body.path.trim() : "";
      const removed = rawPath ? unregisterLocalProject(rawPath) : false;
      cachedOverview = null;
      sendJson(res, 200, { ok: true, removed });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/projects/validate") {
      const body = await readJsonBody(req);
      const rawPath = typeof body.path === "string" ? body.path.trim() : "";
      if (!rawPath || !hasProjectConfig(rawPath)) {
        sendJson(res, 400, {
          ok: false,
          output: "Invalid Backant project path",
        });
        return;
      }
      const result = runValidateCaptured(rawPath);
      sendJson(res, 200, result);
      return;
    }

    sendJson(res, 404, { ok: false, error: "Not found" });
  });
}

function openBrowser(url: string): void {
  const cmd =
    process.platform === "darwin"
      ? "open"
      : process.platform === "win32"
        ? "cmd"
        : "xdg-open";
  const args =
    process.platform === "win32" ? ["/c", "start", "", url] : [url];
  execFile(cmd, args, () => {
    // ignore browser launch errors
  });
}

async function runUiCommand(options: {
  port?: string;
  open?: boolean;
  scan?: string;
}): Promise<void> {
  const port = Number(options.port) || 4111;
  if (options.scan) {
    const resolved = path.resolve(expandHome(options.scan));
    const found = discoverBackantProjectsInDir(resolved, 4);
    console.log(`✔ Scanned ${resolved}: found ${found.length} Backant project(s)`);
  }

  const server = createControlCenterServer({ cwd: process.cwd() });

  server.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code === "EADDRINUSE") {
      console.error(`✖ Port ${port} is already in use. Try \`backant ui --port ${port + 1}\`.`);
    } else {
      console.error(`✖ Failed to start Control Center: ${error.message}`);
    }
    process.exit(1);
  });

  server.listen(port, "127.0.0.1", () => {
    const url = `http://127.0.0.1:${port}`;
    console.log(`✔ Backant Control Center running at ${url}`);
    console.log("  Shows all signed-in accounts, Cloud/staging/local servers, registered projects, and live local ports.");
    console.log("  Press Ctrl+C to stop.");
    if (options.open !== false) {
      openBrowser(url);
    }
  });
}

export const uiCommand = new Command("ui")
  .description(
    "Launch the local Backant Control Center UI to manage multiple projects, accounts, targets, and running dev servers"
  )
  .option("-p, --port <port>", "Local port to bind on 127.0.0.1", "4111")
  .option("--scan <dir>", "Scan a directory on startup to register Backant projects")
  .option("--no-open", "Do not automatically open the browser")
  .addHelpText(
    "after",
    `
Examples:
  backant ui
  backant ui --scan ~/Desktop/my-projects
  backant ui --port 4200 --no-open
`
  )
  .action((options) => runUiCommand(options));
