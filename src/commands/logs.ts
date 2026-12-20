import { Command } from "commander";
import { addTargetOptions } from "../utils/connection.js";
import { queryString, redactDocument, request, withServer, type Options } from "./data-exploration.js";

export type LogOptions = Options & {
  since?: string;
  errors?: boolean;
  status?: string;
  trace?: string;
  start?: string;
  end?: string;
  page?: string;
  pageSize?: string;
  model?: string;
};

const validSince = new Set(["30m", "1h", "24h", "7d", "30d"]);

function safeLog(value: any, includeBodies = false): any {
  const log = redactDocument(value);
  if (!includeBodies) {
    if (log?.request) delete log.request.body;
    if (log?.response) delete log.response.body;
  }
  return log;
}

function fail(error: unknown): void {
  console.error(`✖ ${(error as Error)?.message || "Execution log request failed"}`);
  process.exitCode = 1;
}

export async function fetchExecutionLogs(options: LogOptions) {
  if (options.since && !validSince.has(options.since)) throw new Error("--since must be 30m, 1h, 24h, 7d, or 30d.");
  if (!!options.start !== !!options.end) throw new Error("--start and --end must be provided together.");
  if (options.since && options.start) throw new Error("Use either --since or --start/--end.");
  const page = Number(options.page || 1);
  const pageSize = Number(options.pageSize || 50);
  if (!Number.isInteger(page) || page < 1 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw new Error("--page must be positive and --page-size must be between 1 and 100.");
  }
  const status = options.status === undefined ? undefined : Number(options.status);
  if (status !== undefined && (!Number.isInteger(status) || status < 100 || status > 599)) throw new Error("--status must be an HTTP status from 100 to 599.");
  const ctx = await withServer(options);
  const query = new URLSearchParams({ ...Object.fromEntries(new URLSearchParams(queryString(ctx))), page: String(page), pageSize: String(pageSize) });
  if (options.since) query.set("since", options.since);
  if (options.start && options.end) { query.set("start", options.start); query.set("end", options.end); }
  if (status !== undefined) query.set("status", String(status));
  if (options.trace) query.set("traceId", options.trace.trim());
  if (options.errors) query.set("errors", "true");
  const result = await request<any>(ctx, `/execution-logs?${query.toString()}`);
  const logs = (result.data || []).map((entry: any) => safeLog(entry, false));
  return { serverId: ctx.serverId, env: ctx.env, page, logs, pagination: result.pagination };
}

export async function fetchExecutionLog(executionId: string, options: Options) {
  if (!executionId || typeof executionId !== "string") {
    throw new Error("Missing required argument: executionId");
  }
  const ctx = await withServer(options);
  const query = new URLSearchParams(queryString(ctx));
  const result = await request<any>(ctx, `/execution-logs/${encodeURIComponent(executionId)}?${query.toString()}`);
  const log = safeLog(result.data, true);
  return { serverId: ctx.serverId, env: ctx.env, log };
}

async function listLogs(options: LogOptions): Promise<void> {
  try {
    const { serverId, env, page, logs, pagination } = await fetchExecutionLogs(options);
    const output = { serverId, env, logs, pagination };
    if (options.json) console.log(JSON.stringify(output, null, 2));
    else {
      console.log(`Execution logs (${env}) — ${pagination?.total ?? logs.length} record(s), page ${page}/${pagination?.totalPages ?? 1}`);
      for (const log of logs) console.log(`  ${log.startTime || "time unknown"} | ${log.response?.status ?? (log.error ? "ERROR" : "—")} | ${log.actionId} | ${log.executionId} | ${log.request?.method || ""} ${log.request?.path || ""}`);
      if (!logs.length) console.log("  No execution logs found.");
    }
  } catch (error) { fail(error); }
}

async function getLog(executionId: string, options: Options): Promise<void> {
  try {
    const { serverId, env, log } = await fetchExecutionLog(executionId, options);
    if (options.json) console.log(JSON.stringify({ serverId, env, log }, null, 2));
    else console.log(`Execution ${log.executionId}\n${log.startTime || ""} | ${log.actionId} | ${log.response?.status ?? (log.error ? "ERROR" : "—")}\n${JSON.stringify(log, null, 2)}`);
  } catch (error) { fail(error); }
}

function sharedOptions(command: Command): Command {
  return addTargetOptions(
    command
      .option("--server <id-or-name>", "Target server ID or accessible server name")
      .option(
        "--env <environment>",
        "Environment on the selected target (default: BESTUDIO_ENV or dev)"
      )
      .option(
        "--token <token>",
        "Access token for this command; otherwise use saved target credentials"
      )
      .option("--json", "Print structured JSON output")
  );
}

export async function fetchAiLogs(options: LogOptions) {
  const { serverId, env, page, logs, pagination } = await fetchExecutionLogs(options);
  const modelFilter = options.model?.trim().toLowerCase();

  const calls: Array<{
    executionId: string;
    actionId: string;
    startTime?: string;
    provider?: string;
    model?: string;
    fallbackFrom?: string;
    status?: string;
    latencyMs?: number;
    promptTokens?: number;
    completionTokens?: number;
    cachedTokens?: number;
    costUsd?: number;
    error?: string;
  }> = [];

  for (const log of logs) {
    const aiCalls = Array.isArray(log?.aiCalls) ? log.aiCalls : [];
    for (const c of aiCalls) {
      if (
        modelFilter &&
        !String(c.model || "").toLowerCase().includes(modelFilter) &&
        !String(c.provider || "").toLowerCase().includes(modelFilter)
      ) {
        continue;
      }
      if (options.errors && c.status !== "error" && !c.error) {
        continue;
      }
      calls.push({
        executionId: log.executionId,
        actionId: log.actionId,
        startTime: log.startTime,
        provider: c.provider,
        model: c.model,
        ...(c.fallbackFrom ? { fallbackFrom: c.fallbackFrom } : {}),
        status: c.status,
        latencyMs: c.latencyMs,
        promptTokens: c.usage?.promptTokens,
        completionTokens: c.usage?.completionTokens,
        cachedTokens: c.usage?.cachedTokens,
        costUsd: c.usage?.costUsd,
        ...(c.error ? { error: c.error } : {}),
      });
    }
  }

  const totalCostUsd = calls.reduce((acc, c) => acc + (c.costUsd || 0), 0);
  const totalTokens = calls.reduce(
    (acc, c) => acc + (c.promptTokens || 0) + (c.completionTokens || 0),
    0
  );
  const errorCount = calls.filter((c) => c.status === "error" || Boolean(c.error)).length;

  return {
    serverId,
    env,
    page,
    summary: {
      totalCalls: calls.length,
      errorCount,
      totalTokens,
      totalCostUsd,
    },
    calls,
    pagination,
  };
}

async function listAiLogs(options: LogOptions): Promise<void> {
  try {
    const result = await fetchAiLogs(options);
    if (options.json) {
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    const { summary, calls, env } = result;
    console.log(
      `AI calls (${env}) — ${summary.totalCalls} call(s), ${summary.errorCount} error(s), ${summary.totalTokens} tok, $${summary.totalCostUsd.toFixed(4)}`
    );
    for (const c of calls) {
      const dur = c.latencyMs !== undefined ? `${(c.latencyMs / 1000).toFixed(2)}s` : "—";
      const cost = c.costUsd !== undefined ? `$${c.costUsd.toFixed(4)}` : "—";
      const status = c.error ? "ERROR" : c.status || "ok";
      console.log(
        `  ${c.startTime || "—"} | ${status} | ${c.model || c.provider || "ai"} | ${dur} | ${cost} | ${c.executionId}${c.error ? ` — ${c.error}` : ""}`
      );
    }
    if (!calls.length) console.log("  No AI calls found in the selected window.");
  } catch (error) {
    fail(error);
  }
}

const logsCommand = new Command("logs")
  .description("Inspect stored action execution logs (read-only)")
  .addHelpText("after", `
Examples:
  backant logs list --server my-server --env dev
  backant logs list --errors --since 24h --server my-server
  backant logs get <executionId> --server my-server
`);
const listCommand = sharedOptions(logsCommand.command("list").description("List execution logs"));
listCommand.option("--since <duration>", "Time window: 30m, 1h, 24h, 7d, 30d")
  .option("--start <date>", "Custom inclusive start date")
  .option("--end <date>", "Custom inclusive end date")
  .option("--errors", "Only executions with errors")
  .option("--status <code>", "Filter by response status")
  .option("--trace <traceId>", "Filter by request traceId")
  .option("--page <number>", "Page number", "1")
  .option("--page-size <number>", "Records per page (max 100)", "50")
  .action(listLogs);
sharedOptions(logsCommand.command("get <executionId>").description("Show one execution log"))
  .action(getLog);
sharedOptions(logsCommand.command("ai").description("Inspect AI model calls, token usage, cache hits, and USD costs"))
  .option("--since <duration>", "Time window: 30m, 1h, 24h, 7d, 30d")
  .option("--errors", "Only failed AI calls")
  .option("--model <filter>", "Filter by model or provider substring")
  .option("--page <number>", "Page number", "1")
  .option("--page-size <number>", "Records per page (max 100)", "50")
  .action(listAiLogs);

export { logsCommand };
