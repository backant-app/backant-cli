/**
 * `backant admin reports` — Platform Admin CLI for inspecting and resolving reports.
 * Authorization is always enforced server-side against PLATFORM_ADMIN_EMAILS.
 */

import { Command } from "commander";
import { resolveProjectConnection } from "../utils/accounts-store.js";
import { handleApiErrorResponse } from "../utils/api-client.js";
import {
  addTargetOptions,
  normalizeApiUrl,
  type ConnectionOptions,
} from "../utils/connection.js";

interface AdminCommonOptions extends ConnectionOptions {
  account?: string;
  json?: boolean;
}

interface AdminReportSummary {
  id: string;
  code: string;
  category: string;
  source: string;
  status: string;
  occurrenceCount: number;
  affectedUserCount: number;
  affectedUsers?: string[];
  reporterEmail: string;
  target: string;
  summary: string;
  details?: string;
  command?: string;
  flags?: string[];
  endpoint?: string;
  httpStatus?: number;
  errorCode?: string;
  errorMessage?: string;
  stackTrace?: string;
  latestTraceId?: string;
  recentTraceIds?: string[];
  clientMeta?: {
    cliVersion?: string;
    nodeVersion?: string;
    os?: string;
    agent?: string;
  };
  resolutionNote?: string;
  resolvedAt?: string;
  resolvedByEmail?: string;
  firstSeenAt: string;
  lastSeenAt: string;
  serverError?: {
    traceId: string;
    method: string;
    path: string;
    statusCode: number;
    errorName?: string;
    errorCode?: string;
    errorMessage: string;
    stack?: string;
    createdAt: string;
  } | null;
}

async function adminApiRequest<T>(input: {
  options: AdminCommonOptions;
  method: "GET" | "PATCH" | "POST" | "PUT";
  pathname: string;
  body?: Record<string, unknown>;
}): Promise<T> {
  const connection = await resolveProjectConnection({
    options: input.options,
    projectRoot: process.cwd(),
  });
  const baseUrl = normalizeApiUrl(connection.apiUrl);
  const url = `${baseUrl}${input.pathname}`;

  const response = await fetch(url, {
    method: input.method,
    headers: {
      Authorization: `Bearer ${connection.accessToken}`,
      "Content-Type": "application/json",
    },
    ...(input.body ? { body: JSON.stringify(input.body) } : {}),
  });

  let parsed: { success?: boolean; data?: T; error?: string };
  try {
    parsed = (await response.json()) as { success?: boolean; data?: T; error?: string };
  } catch {
    throw await handleApiErrorResponse({
      response,
      nonJson: true,
      apiUrl: connection.apiUrl,
      accessToken: connection.accessToken,
      target: connection.target,
      command: "admin",
      method: input.method,
      endpointPath: input.pathname,
    });
  }

  if (!response.ok || parsed.success === false) {
    throw await handleApiErrorResponse({
      response,
      body: parsed,
      apiUrl: connection.apiUrl,
      accessToken: connection.accessToken,
      target: connection.target,
      command: "admin",
      method: input.method,
      endpointPath: input.pathname,
      defaultMessage: `Admin request failed (HTTP ${response.status})`,
    });
  }

  return parsed.data as T;
}

function handleCommandError(error: any, json?: boolean): void {
  const message = error?.message || "Admin command failed";
  if (json) {
    console.log(JSON.stringify({ success: false, error: message }, null, 2));
  } else {
    console.error(`✖ ${message}`);
  }
  process.exitCode = 1;
}

const listCommand = addTargetOptions(
  new Command("list")
    .description("List platform error and feedback reports")
    .option("--status <status>", "Filter by status: open, investigating, resolved, ignored")
    .option(
      "--category <category>",
      "Filter by category: platform_error, cli_crash, dx_issue, feature_request",
    )
    .option("--limit <n>", "Maximum number of reports to return (default: 30)")
    .option("--account <account>", "Admin account ID, label, or email")
    .option("--token <token>", "Access token override")
    .option("--json", "Output JSON"),
).action(
  async (
    options: AdminCommonOptions & {
      status?: string;
      category?: string;
      limit?: string;
    },
  ) => {
    try {
      const params = new URLSearchParams();
      if (options.status) params.set("status", options.status);
      if (options.category) params.set("category", options.category);
      if (options.limit) params.set("limit", options.limit);
      const qs = params.toString();
      const pathname = qs ? `/system/reports?${qs}` : "/system/reports";

      const data = await adminApiRequest<{ reports: AdminReportSummary[] }>({
        options,
        method: "GET",
        pathname,
      });

      if (options.json) {
        console.log(JSON.stringify({ success: true, data }, null, 2));
        return;
      }

      const reports = data.reports || [];
      if (reports.length === 0) {
        console.log("No matching reports found.");
        return;
      }

      for (const r of reports) {
        const meta = [
          r.status,
          r.category,
          `${r.occurrenceCount}x`,
          `${r.affectedUserCount}u`,
          r.target,
        ].join(" | ");
        console.log(`${r.code.padEnd(8)} [${meta}]  ${r.summary}`);
        if (r.latestTraceId || r.command) {
          const extra = [
            r.command ? `cmd:${r.command}` : "",
            r.httpStatus ? `HTTP ${r.httpStatus}` : "",
            r.latestTraceId ? `trace:${r.latestTraceId}` : "",
            `last:${r.lastSeenAt}`,
          ]
            .filter(Boolean)
            .join("  ");
          console.log(`         ${extra}`);
        }
      }
    } catch (error) {
      handleCommandError(error, options.json);
    }
  },
);

const showCommand = addTargetOptions(
  new Command("show")
    .description("Show full report details and linked backend server error stack trace")
    .argument("<code>", "Report code (e.g. RPT-42) or report ID")
    .option("--account <account>", "Admin account ID, label, or email")
    .option("--token <token>", "Access token override")
    .option("--json", "Output JSON"),
).action(async (code: string, options: AdminCommonOptions) => {
  try {
    const data = await adminApiRequest<{ report: AdminReportSummary }>({
      options,
      method: "GET",
      pathname: `/system/reports/${encodeURIComponent(code)}`,
    });

    if (options.json) {
      console.log(JSON.stringify({ success: true, data }, null, 2));
      return;
    }

    const r = data.report;
    console.log(`${r.code} [${r.status}] ${r.category} (${r.source})`);
    console.log(`Summary:      ${r.summary}`);
    if (r.details) console.log(`Details:      ${r.details}`);
    console.log(`Target:       ${r.target}`);
    console.log(
      `Occurrences:  ${r.occurrenceCount} across ${r.affectedUserCount} user(s) (${(r.affectedUsers || []).join(", ")})`,
    );
    if (r.command) console.log(`Command:      backant ${r.command}`);
    if (r.flags?.length) console.log(`Flags:        ${r.flags.join(" ")}`);
    if (r.endpoint) console.log(`Endpoint:     ${r.endpoint}`);
    if (r.httpStatus) console.log(`HTTP Status:  ${r.httpStatus}`);
    if (r.errorCode) console.log(`Error Code:   ${r.errorCode}`);
    if (r.errorMessage) console.log(`Error Msg:    ${r.errorMessage}`);
    if (r.clientMeta) {
      const cm = [
        r.clientMeta.cliVersion ? `cli ${r.clientMeta.cliVersion}` : "",
        r.clientMeta.nodeVersion ? `node ${r.clientMeta.nodeVersion}` : "",
        r.clientMeta.os || "",
        r.clientMeta.agent ? `agent ${r.clientMeta.agent}` : "",
      ]
        .filter(Boolean)
        .join(" • ");
      if (cm) console.log(`Client:       ${cm}`);
    }
    console.log(`First Seen:   ${r.firstSeenAt}`);
    console.log(`Last Seen:    ${r.lastSeenAt}`);
    if (r.latestTraceId) console.log(`Latest Trace: ${r.latestTraceId}`);
    if (r.resolutionNote) console.log(`Resolution:   ${r.resolutionNote}`);
    if (r.stackTrace) {
      console.log(`\nClient Stack Trace:\n${r.stackTrace}`);
    }
    if (r.serverError) {
      console.log(
        `\nLinked Server Error (${r.serverError.traceId}):\n  ${r.serverError.method} ${r.serverError.path} -> HTTP ${r.serverError.statusCode}\n  ${r.serverError.errorMessage}`,
      );
      if (r.serverError.stack) {
        console.log(`\nServer Stack Trace:\n${r.serverError.stack}`);
      }
    }
  } catch (error) {
    handleCommandError(error, options.json);
  }
});

const resolveCommand = addTargetOptions(
  new Command("resolve")
    .description("Mark a platform report as resolved")
    .argument("<code>", "Report code (e.g. RPT-42)")
    .option("--note <text>", "Resolution note")
    .option("--account <account>", "Admin account ID, label, or email")
    .option("--token <token>", "Access token override")
    .option("--json", "Output JSON"),
).action(async (code: string, options: AdminCommonOptions & { note?: string }) => {
  try {
    const data = await adminApiRequest<{ report: AdminReportSummary }>({
      options,
      method: "PATCH",
      pathname: `/system/reports/${encodeURIComponent(code)}`,
      body: {
        status: "resolved",
        ...(options.note ? { resolutionNote: options.note } : {}),
      },
    });

    if (options.json) {
      console.log(JSON.stringify({ success: true, data }, null, 2));
      return;
    }

    console.log(`✔ ${data.report.code} marked as resolved.`);
    if (data.report.resolutionNote) {
      console.log(`  Note: ${data.report.resolutionNote}`);
    }
  } catch (error) {
    handleCommandError(error, options.json);
  }
});

const updateCommand = addTargetOptions(
  new Command("update")
    .description("Update report status (open, investigating, resolved, ignored)")
    .argument("<code>", "Report code (e.g. RPT-42)")
    .requiredOption("--status <status>", "New status: open, investigating, resolved, ignored")
    .option("--note <text>", "Optional resolution or triage note")
    .option("--account <account>", "Admin account ID, label, or email")
    .option("--token <token>", "Access token override")
    .option("--json", "Output JSON"),
).action(
  async (
    code: string,
    options: AdminCommonOptions & { status: string; note?: string },
  ) => {
    try {
      const data = await adminApiRequest<{ report: AdminReportSummary }>({
        options,
        method: "PATCH",
        pathname: `/system/reports/${encodeURIComponent(code)}`,
        body: {
          status: options.status,
          ...(options.note ? { resolutionNote: options.note } : {}),
        },
      });

      if (options.json) {
        console.log(JSON.stringify({ success: true, data }, null, 2));
        return;
      }

      console.log(`✔ ${data.report.code} updated to "${data.report.status}".`);
      if (data.report.resolutionNote) {
        console.log(`  Note: ${data.report.resolutionNote}`);
      }
    } catch (error) {
      handleCommandError(error, options.json);
    }
  },
);

const reportsSubcommand = new Command("reports")
  .description("Inspect and triage platform error reports")
  .addCommand(listCommand)
  .addCommand(showCommand)
  .addCommand(resolveCommand)
  .addCommand(updateCommand);

const storageStatusCommand = addTargetOptions(
  new Command("status")
    .description("Show platform storage provider configuration, health, and usage breakdown")
    .option("--account <account>", "Admin account ID, label, or email")
    .option("--token <token>", "Access token override")
    .option("--json", "Output JSON"),
).action(async (options: AdminCommonOptions) => {
  try {
    const data = await adminApiRequest<any>({
      options,
      method: "GET",
      pathname: "/system/admin/storage/overview",
    });
    if (options.json) {
      console.log(JSON.stringify({ success: true, data }, null, 2));
      return;
    }
    const cfg = data.config;
    const custH = data.health.customerBucket;
    const platH = data.health.platformBucket;
    console.log(`Active Provider:   ${String(cfg.activeProvider).toUpperCase()}${cfg.fallbackActive ? " (FALLBACK)" : ""}`);
    if (cfg.fallbackReason) console.log(`Fallback Reason:   ${cfg.fallbackReason}`);
    console.log(`Customer Bucket:   ${custH.bucket || "—"} (${custH.ok ? `OK ${custH.latencyMs}ms` : `ERR: ${custH.error}`})`);
    console.log(`Platform Bucket:   ${platH.bucket || "—"} (${platH.ok ? `OK ${platH.latencyMs}ms` : `ERR: ${platH.error}`})`);
    console.log(`Customer Usage:    ${data.usage.customerUsage.assets} assets (${data.usage.customerUsage.bytes} bytes)`);
    console.log(`Platform Owner:    ${data.usage.platformOwnerUsage.assets} assets (${data.usage.platformOwnerUsage.bytes} bytes)`);
    console.log(`Platform System:   ${data.platformSystemUsage.totalFiles} files (${data.platformSystemUsage.totalBytes} bytes)`);
    console.log(`Legacy Local:      ${data.usage.legacyLocalAssetsCount} assets (${data.usage.legacyLocalBytes} bytes)`);
    console.log(`24h Operations:    ${data.operations24h.totalOps} total, ${data.operations24h.errorOps} errors (${data.operations24h.errorRatePercent}%)`);
  } catch (error) {
    handleCommandError(error, options.json);
  }
});

const storageHealthCommand = addTargetOptions(
  new Command("health")
    .description("Run live connectivity check against active storage buckets")
    .option("--account <account>", "Admin account ID, label, or email")
    .option("--token <token>", "Access token override")
    .option("--json", "Output JSON"),
).action(async (options: AdminCommonOptions) => {
  try {
    const data = await adminApiRequest<any>({
      options,
      method: "POST",
      pathname: "/system/admin/storage/health-check",
      body: {},
    });
    if (options.json) {
      console.log(JSON.stringify({ success: true, data }, null, 2));
      return;
    }
    console.log(data.ok ? "✔ Storage connectivity OK" : "✖ Storage health check failed");
    console.log(`  Customer bucket: ${data.customerBucket.ok ? "OK" : "FAIL"} (${data.customerBucket.latencyMs}ms)`);
    console.log(`  Platform bucket: ${data.platformBucket.ok ? "OK" : "FAIL"} (${data.platformBucket.latencyMs}ms)`);
  } catch (error) {
    handleCommandError(error, options.json);
  }
});

const storageCorsSyncCommand = addTargetOptions(
  new Command("cors-sync")
    .description("Apply recommended browser-upload CORS rules to the active R2/S3 customer bucket")
    .option("--origin <origin...>", "Additional allowed origins to include")
    .option("--account <account>", "Admin account ID, label, or email")
    .option("--token <token>", "Access token override")
    .option("--json", "Output JSON"),
).action(async (options: AdminCommonOptions & { origin?: string[] }) => {
  try {
    const data = await adminApiRequest<any>({
      options,
      method: "PUT",
      pathname: "/system/admin/storage/cors",
      body: options.origin?.length ? { extraOrigins: options.origin } : {},
    });
    if (options.json) {
      console.log(JSON.stringify({ success: true, data }, null, 2));
      return;
    }
    console.log(`✔ Synchronized CORS policy on ${data.provider.toUpperCase()} bucket "${data.bucket}"`);
  } catch (error) {
    handleCommandError(error, options.json);
  }
});

const storageMigrateCommand = addTargetOptions(
  new Command("migrate")
    .description("Migrate legacy local-disk assets into Cloudflare R2/S3 (dry-run by default)")
    .option("--apply", "Execute actual migration (without this flag runs dry-run only)")
    .option("--limit <n>", "Maximum assets per batch (default: 100)", "100")
    .option("--account <account>", "Admin account ID, label, or email")
    .option("--token <token>", "Access token override")
    .option("--json", "Output JSON"),
).action(async (options: AdminCommonOptions & { apply?: boolean; limit?: string }) => {
  try {
    const data = await adminApiRequest<any>({
      options,
      method: "POST",
      pathname: "/system/admin/storage/migrate-legacy",
      body: {
        dryRun: !options.apply,
        limit: Number(options.limit || 100),
      },
    });
    if (options.json) {
      console.log(JSON.stringify({ success: true, data }, null, 2));
      return;
    }
    console.log(
      `${data.dryRun ? "[DRY-RUN]" : "[MIGRATED]"} target=${data.targetProvider} scanned=${data.scanned} migrated=${data.migrated} wouldMigrate=${data.wouldMigrate} missingLocal=${data.missingLocal} failed=${data.failed}`
    );
  } catch (error) {
    handleCommandError(error, options.json);
  }
});

const storageAdminSubcommand = new Command("storage")
  .description("Inspect and administer Backant platform storage (Cloudflare R2)")
  .addCommand(storageStatusCommand)
  .addCommand(storageHealthCommand)
  .addCommand(storageCorsSyncCommand)
  .addCommand(storageMigrateCommand);

export const adminCommand = new Command("admin")
  .description("Platform administrator commands")
  .addCommand(reportsSubcommand)
  .addCommand(storageAdminSubcommand);
