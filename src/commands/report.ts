/**
 * `backant report` — Manual DX / bug / feature report command & telemetry config
 */

import { Command } from "commander";
import {
  resolveProjectConnection,
} from "../utils/accounts-store.js";
import {
  addTargetOptions,
  getConnectionTarget,
  getTargetApiUrl,
  type ConnectionOptions,
} from "../utils/connection.js";
import {
  buildSanitizedReportPayload,
  isAutoReportingEnabled,
  isTelemetryDisabledByEnv,
  postReportPayload,
  readLastError,
  readTelemetryConfig,
  telemetryConfigPath,
  writeTelemetryConfig,
} from "../utils/error-reporter.js";
import type { ReportCategory } from "../utils/report-fingerprint.js";

interface ReportCommandOptions extends ConnectionOptions {
  type?: string;
  summary?: string;
  details?: string;
  command?: string;
  fromLastError?: boolean;
  dryRun?: boolean;
  json?: boolean;
  account?: string;
}

const TYPE_TO_CATEGORY: Record<string, ReportCategory> = {
  bug: "platform_error",
  platform_error: "platform_error",
  crash: "cli_crash",
  cli_crash: "cli_crash",
  dx: "dx_issue",
  dx_issue: "dx_issue",
  feature: "feature_request",
  feature_request: "feature_request",
};

function resolveCategory(rawType: string | undefined, fromLastError: boolean): ReportCategory {
  if (rawType && rawType.trim()) {
    const mapped = TYPE_TO_CATEGORY[rawType.trim().toLowerCase()];
    if (!mapped) {
      throw new Error(
        `Invalid --type "${rawType}". Use one of: bug, dx, feature, crash.`,
      );
    }
    return mapped;
  }
  return fromLastError ? "platform_error" : "dx_issue";
}

async function runReportCommand(options: ReportCommandOptions): Promise<void> {
  try {
    const lastError = options.fromLastError ? readLastError() : null;
    if (options.fromLastError && !lastError) {
      throw new Error(
        "No recent sanitized CLI error found (~/.bestudio/last-error.json). Pass --summary to submit a manual report.",
      );
    }

    const category = lastError && !options.type
      ? lastError.category
      : resolveCategory(options.type, Boolean(options.fromLastError));

    const summary = options.summary?.trim() || lastError?.errorMessage || "";
    if (!summary) {
      throw new Error(
        'Missing report summary. Pass --summary "<description>" or --from-last-error.',
      );
    }

    const target = getConnectionTarget(options);
    const apiUrl = getTargetApiUrl(options);

    const payload = buildSanitizedReportPayload({
      category,
      source: "cli-manual",
      target,
      summary,
      details: options.details,
      command: options.command || lastError?.command,
      flags: lastError?.flags,
      endpointPath: lastError?.endpoint,
      httpStatus: lastError?.httpStatus,
      errorCode: lastError?.errorCode,
      errorMessage: lastError?.errorMessage,
      stackTrace: lastError?.stackTrace,
      traceId: lastError?.traceId,
    });

    if (options.dryRun) {
      if (options.json) {
        console.log(
          JSON.stringify(
            {
              success: true,
              dryRun: true,
              target,
              apiUrl,
              payload,
            },
            null,
            2,
          ),
        );
      } else {
        console.log(`Dry run (no data sent to ${apiUrl}):\n`);
        console.log(JSON.stringify(payload, null, 2));
      }
      return;
    }

    const connection = await resolveProjectConnection({
      options,
      projectRoot: process.cwd(),
    });

    const result = await postReportPayload({
      apiUrl: connection.apiUrl,
      accessToken: connection.accessToken,
      payload,
      timeoutMs: 8000,
    });

    if (!result.ok) {
      throw new Error(result.error || "Failed to submit report");
    }

    if (options.json) {
      console.log(
        JSON.stringify(
          {
            success: true,
            data: {
              code: result.code,
              deduplicated: Boolean(result.deduplicated),
              occurrenceCount: result.occurrenceCount ?? 1,
              traceLinked: Boolean(result.traceLinked),
            },
          },
          null,
          2,
        ),
      );
      return;
    }

    console.log(
      `✔ Report submitted to Backant (${result.code || "recorded"})`,
    );
    if (result.deduplicated) {
      console.log(
        `  Matched existing open report (occurrences: ${result.occurrenceCount ?? 1}).`,
      );
    }
    if (result.traceLinked) {
      console.log("  Linked to backend server error trace.");
    }
  } catch (error: any) {
    const message = error?.message || "Could not submit report";
    if (options.json) {
      console.log(JSON.stringify({ success: false, error: message }, null, 2));
    } else {
      console.error(`✖ ${message}`);
    }
    process.exitCode = 1;
  }
}

const configSubcommand = new Command("config")
  .description("View or toggle automatic Backant error reporting")
  .option("--status", "Show current telemetry setting")
  .option("--enable", "Enable automatic Backant 5xx & CLI crash reporting")
  .option("--disable", "Disable automatic Backant error reporting")
  .option("--json", "Output JSON")
  .action(
    (
      options: { status?: boolean; enable?: boolean; disable?: boolean; json?: boolean },
      command: Command,
    ) => {
      const asJson = Boolean(options.json || command.optsWithGlobals().json);
      if (options.enable && options.disable) {
        const msg = "Use either --enable or --disable, not both.";
        if (asJson) {
          console.log(JSON.stringify({ success: false, error: msg }));
        } else {
          console.error(`✖ ${msg}`);
        }
        process.exitCode = 1;
        return;
      }

      if (options.enable) {
        writeTelemetryConfig({ autoReport: true });
      } else if (options.disable) {
        writeTelemetryConfig({ autoReport: false });
      }

      const config = readTelemetryConfig();
      const envDisabled = isTelemetryDisabledByEnv();
      const effective = isAutoReportingEnabled();

      if (asJson) {
        console.log(
          JSON.stringify(
            {
              success: true,
              autoReport: config.autoReport,
              envDisabled,
              effectiveEnabled: effective,
              configPath: telemetryConfigPath(),
            },
            null,
            2,
          ),
        );
        return;
      }

      const actionPrefix = options.enable
        ? "✔ Automatic error reporting enabled.\n"
        : options.disable
          ? "✔ Automatic error reporting disabled.\n"
          : "";

      console.log(
        `${actionPrefix}Automatic error reporting: ${effective ? "enabled" : "disabled"}` +
          (envDisabled ? " (overridden by BACKANT_NO_REPORT)" : ""),
      );
      console.log(`Config file: ${telemetryConfigPath()}`);
    },
  );

export const reportCommand = addTargetOptions(
  new Command("report")
    .description("Submit a manual DX, bug, or feature report to Backant")
    .option("--type <type>", "Report type: dx, feature, bug, or crash")
    .option("--summary <text>", "Short summary of the issue or request")
    .option("--details <text>", "Optional sanitized details (never include secrets)")
    .option("--command <name>", "Related CLI command name")
    .option(
      "--from-last-error",
      "Attach sanitized technical metadata from the most recent CLI error",
    )
    .option("--dry-run", "Print the exact sanitized JSON payload without sending")
    .option("--account <account>", "Account ID, label, or email to use")
    .option("--token <token>", "Access token override")
    .option("--json", "Output JSON"),
)
  .addCommand(configSubcommand)
  .addHelpText(
    "after",
    `
Examples:
  backant report --type dx --summary "Docs do not explain nested relations"
  backant report --type feature --summary "Support scheduled database exports"
  backant report --from-last-error --dry-run --json
  backant report config --status
  backant report config --disable
`,
  )
  .action((options: ReportCommandOptions) => runReportCommand(options));
