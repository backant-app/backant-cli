import { Command } from "commander";
import {
  addTargetOptions,
  type ConnectionOptions,
  fetchPlatformMe,
  fetchRemoteServers,
  getConnectionTarget,
  getDashboardBaseUrl,
  getTargetApiUrl,
  listSavedAuthProfiles,
  loadAuthForTarget,
  loginCommandHint,
  targetLabel,
  updateSavedProfileEmail,
} from "../utils/connection.js";

interface WhoamiOptions extends ConnectionOptions {
  offline?: boolean;
  json?: boolean;
}

interface WhoamiEntry {
  target: string;
  label: string;
  apiUrl: string;
  dashboardUrl: string;
  loggedIn: boolean;
  email?: string;
  userId?: string;
  tenantId?: string;
  emailVerified?: boolean;
  mfaEnabled?: boolean;
  loggedInAt?: string;
  status: "online" | "offline" | "expired" | "unauthenticated" | "error";
  statusDetail?: string;
}

async function inspectTarget(
  target: ReturnType<typeof getConnectionTarget>,
  apiUrl: string,
  offline: boolean
): Promise<WhoamiEntry> {
  const profile = loadAuthForTarget(target, apiUrl);
  const dashboardUrl = `${getDashboardBaseUrl(apiUrl)}/dashboard`;

  if (!profile) {
    return {
      target,
      label: targetLabel(target),
      apiUrl,
      dashboardUrl,
      loggedIn: false,
      status: "unauthenticated",
      statusDetail: `Run \`${loginCommandHint(
        target === "staging"
          ? { staging: true }
          : target === "local"
            ? { local: true }
            : target === "cloud"
              ? {}
              : { url: apiUrl }
      )}\``,
    };
  }

  const base: WhoamiEntry = {
    target,
    label: targetLabel(target),
    apiUrl: profile.apiUrl,
    dashboardUrl,
    loggedIn: true,
    email: profile.email,
    userId: profile.userId,
    tenantId: profile.tenantId,
    loggedInAt: profile.loggedInAt,
    status: offline ? "offline" : "online",
  };

  if (offline) {
    return base;
  }

  const me = await fetchPlatformMe(profile.apiUrl, profile.accessToken);
  if (me.ok && me.profile) {
    if (me.profile.email) {
      updateSavedProfileEmail(target, profile.apiUrl, me.profile.email);
    }
    return {
      ...base,
      email: me.profile.email || base.email,
      userId: me.profile.id || base.userId,
      tenantId: me.profile.tenantId || base.tenantId,
      emailVerified: me.profile.emailVerified,
      mfaEnabled: me.profile.mfaEnabled,
      status: "online",
    };
  }

  if (me.status === 401 || me.status === 403) {
    return {
      ...base,
      status: "expired",
      statusDetail: me.error || "Session expired — login again",
    };
  }

  // Fallback for older backend stacks that do not expose /auth/me yet
  if (me.status === 400 || me.status === 404) {
    const srv = await fetchRemoteServers(profile.apiUrl, profile.accessToken);
    if (srv.ok) {
      return {
        ...base,
        status: "online",
        statusDetail: `${srv.servers?.length ?? 0} server(s) · /auth/me not yet deployed on this target`,
      };
    }
    if (srv.status === 401 || srv.status === 403) {
      return {
        ...base,
        status: "expired",
        statusDetail: srv.error || "Session expired — login again",
      };
    }
  }

  return {
    ...base,
    status: "error",
    statusDetail: me.error || "Could not verify session",
  };
}

async function runWhoami(options: WhoamiOptions): Promise<void> {
  const hasExplicitTarget = Boolean(
    options.local || options.staging || options.url?.trim()
  );

  let entries: WhoamiEntry[];
  if (hasExplicitTarget) {
    const apiUrl = getTargetApiUrl(options);
    const target = getConnectionTarget(options);
    entries = [await inspectTarget(target, apiUrl, Boolean(options.offline))];
  } else {
    const saved = listSavedAuthProfiles();
    const targetsToCheck: Array<{
      target: ReturnType<typeof getConnectionTarget>;
      apiUrl: string;
    }> = [
      { target: "cloud", apiUrl: "https://api.backant.app" },
      { target: "staging", apiUrl: "https://staging-api.backant.app" },
      { target: "local", apiUrl: "http://localhost:3000" },
    ];
    for (const s of saved) {
      if (!targetsToCheck.some((t) => t.target === s.target)) {
        targetsToCheck.push({ target: s.target, apiUrl: s.apiUrl });
      }
    }
    entries = await Promise.all(
      targetsToCheck.map((item) =>
        inspectTarget(item.target, item.apiUrl, Boolean(options.offline))
      )
    );
  }

  if (options.json) {
    console.log(JSON.stringify({ targets: entries }, null, 2));
    return;
  }

  console.log("Backant accounts across targets:\n");
  for (const entry of entries) {
    const icon =
      entry.status === "online"
        ? "✔"
        : entry.status === "offline"
          ? "•"
          : entry.status === "unauthenticated"
            ? "○"
            : "✖";

    console.log(`${icon} ${entry.label} (${entry.apiUrl})`);
    if (!entry.loggedIn) {
      console.log(`  Not logged in — ${entry.statusDetail}`);
    } else {
      const identity = entry.email
        ? `${entry.email} (userId: ${entry.userId || "unknown"})`
        : `userId: ${entry.userId || "unknown"} (email unavailable)`;
      console.log(`  Account:   ${identity}`);
      if (entry.tenantId && entry.tenantId !== entry.userId) {
        console.log(`  Tenant:    ${entry.tenantId}`);
      }
      console.log(`  Dashboard: ${entry.dashboardUrl}`);
      if (entry.status !== "online" && entry.statusDetail) {
        console.log(`  Status:    ${entry.status} (${entry.statusDetail})`);
      }
    }
    console.log("");
  }
}

export const whoamiCommand = addTargetOptions(
  new Command("whoami").description(
    "Show signed-in Backant account(s) across Cloud, staging, and local targets"
  )
)
  .option("--offline", "Skip live /auth/me verification and read saved profiles only")
  .option("--json", "Output structured JSON")
  .addHelpText(
    "after",
    `
Examples:
  backant whoami
  backant whoami --staging
  backant whoami --json
`
  )
  .action((options: WhoamiOptions) => runWhoami(options));
