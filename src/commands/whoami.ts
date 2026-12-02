import { Command } from "commander";
import {
  addTargetOptions,
  type ConnectionOptions,
  type ConnectionTarget,
  fetchPlatformMe,
  fetchRemoteServers,
  getConnectionTarget,
  getDashboardBaseUrl,
  getTargetApiUrl,
  loginCommandHint,
  targetLabel,
} from "../utils/connection.js";
import {
  getAllKnownTargets,
  getValidSecretForAccount,
  listAccounts,
  updateAccountEmail,
} from "../utils/accounts-store.js";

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
  accountId?: string;
  accountLabel?: string;
  isActive?: boolean;
  storage?: string;
  email?: string;
  userId?: string;
  tenantId?: string;
  emailVerified?: boolean;
  mfaEnabled?: boolean;
  loggedInAt?: string;
  status: "online" | "offline" | "expired" | "unauthenticated" | "error";
  statusDetail?: string;
}

async function inspectAccount(
  acc: ReturnType<typeof listAccounts>[number],
  offline: boolean
): Promise<WhoamiEntry> {
  const base: WhoamiEntry = {
    target: acc.target,
    label: acc.targetLabel,
    apiUrl: acc.apiUrl,
    dashboardUrl: acc.dashboardUrl,
    loggedIn: true,
    accountId: acc.id,
    accountLabel: acc.label,
    isActive: acc.isActive,
    storage: acc.storage,
    email: acc.email,
    userId: acc.userId,
    tenantId: acc.tenantId,
    loggedInAt: acc.loggedInAt,
    status: offline ? "offline" : "online",
  };

  if (offline) {
    return base;
  }

  const secret = await getValidSecretForAccount(acc);
  if (!secret?.accessToken) {
    return {
      ...base,
      status: "expired",
      statusDetail: "Credentials missing — please sign in again",
    };
  }

  const me = await fetchPlatformMe(acc.apiUrl, secret.accessToken);
  if (me.ok && me.profile) {
    if (me.profile.email) {
      updateAccountEmail(acc.id, me.profile.email);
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
    const srv = await fetchRemoteServers(acc.apiUrl, secret.accessToken);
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

function unauthenticatedEntry(
  target: ConnectionTarget,
  apiUrl: string
): WhoamiEntry {
  return {
    target,
    label: targetLabel(target),
    apiUrl,
    dashboardUrl: `${getDashboardBaseUrl(apiUrl)}/dashboard`,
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

async function runWhoami(options: WhoamiOptions): Promise<void> {
  const hasExplicitTarget = Boolean(
    options.local || options.staging || options.url?.trim()
  );

  const targetsToCheck = hasExplicitTarget
    ? [{ target: getConnectionTarget(options), apiUrl: getTargetApiUrl(options) }]
    : getAllKnownTargets();

  const entries: WhoamiEntry[] = [];
  for (const item of targetsToCheck) {
    const accountsForTarget = listAccounts(item.target);
    if (accountsForTarget.length === 0) {
      entries.push(unauthenticatedEntry(item.target, item.apiUrl));
    } else {
      const inspected = await Promise.all(
        accountsForTarget.map((acc) =>
          inspectAccount(acc, Boolean(options.offline))
        )
      );
      entries.push(...inspected);
    }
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

    const activeBadge = entry.loggedIn && entry.isActive ? " [active]" : "";
    const labelSuffix = entry.accountLabel ? ` · ${entry.accountLabel}${activeBadge}` : "";
    console.log(`${icon} ${entry.label}${labelSuffix} (${entry.apiUrl})`);
    if (!entry.loggedIn) {
      console.log(`  Not logged in — ${entry.statusDetail}`);
    } else {
      const identity = entry.email
        ? `${entry.email} (userId: ${entry.userId || "unknown"})`
        : `userId: ${entry.userId || "unknown"} (email unavailable)`;
      console.log(`  Account:   ${identity}`);
      if (entry.storage) {
        console.log(`  Storage:   ${entry.storage}`);
      }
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
