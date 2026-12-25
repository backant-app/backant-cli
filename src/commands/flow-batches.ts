import { Command } from "commander";
import { request, withServer, type Options } from "./data-exploration.js";
import { parseJsonOrFileArg, parseUsd, sharedFlowTargetOptions } from "./flows.js";

interface FlowBatch {
  batchId: string;
  flowId: string;
  total: number;
  counts: Record<string, number>;
  kept: Array<{ index: number; runId: string; reason: string }>;
  notStarted: number;
  createdAt: number;
  cancelledAt?: number;
  runs?: Array<{ index: number; runId: string; status: string; error?: string }>;
}

export async function requestFlowBatches(
  options: Options,
  path = "",
  { query, body, method }: { query?: Record<string, string>; body?: unknown; method?: string } = {}
): Promise<any> {
  const ctx = await withServer(options);
  const params = new URLSearchParams({ serverId: ctx.serverId, env: ctx.env, ...query });
  const res = await request<any>(ctx, `/flows/batches${path}?${params}`, {
    ...(method ? { method } : {}),
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return res.data ?? res;
}

function describeCounts(batch: FlowBatch): string {
  const parts = Object.entries(batch.counts)
    .filter(([, count]) => count > 0)
    .map(([status, count]) => `${count} ${status}`);
  if (batch.kept.length > 0) parts.push(`${batch.kept.length} covered by an earlier run`);
  if (batch.notStarted > 0) parts.push(`${batch.notStarted} not started`);
  return parts.join(", ") || "empty";
}

const pathOf = (batchId: string) => `/${encodeURIComponent(batchId.trim())}`;
const steps = (list?: string) =>
  list
    ?.split(",")
    .map((step) => step.trim())
    .filter(Boolean);

export function flowBatchesCommand(): Command {
  const cmd = new Command("batches").description(
    "Start, follow, cancel, or retry many runs of one flow as a batch"
  );
  const add = (name: string, description: string, configure = (c: Command) => c) =>
    sharedFlowTargetOptions(configure(cmd.command(name).description(description)));
  const print = (opts: { json?: boolean }, out: unknown, lines: () => string[]) =>
    console.log(opts.json ? JSON.stringify(out, null, 2) : lines().join("\n"));

  add("start <flowId>", "Start one run per item", (c) =>
    c
      .requiredOption("--items <jsonOrFile>", 'JSON list or @file, such as [{"input":{"lessonId":"a"}}]')
      .option("--only <steps>", "Run only these steps, comma-separated")
      .option("--from <step>", "Run this step and everything after it")
      .option("--to <step>", "Run this step and everything before it")
      .option("--continue", "Keep the still-valid steps of earlier runs with the same inputs")
      .option("--max-cost <usd>", "Pause each run before its AI calls cost more than this")
  ).action(async (flowId: string, opts) => {
    const out = await requestFlowBatches(opts, "", {
      method: "POST",
      body: {
        flowId,
        items: parseJsonOrFileArg(opts.items),
        only: steps(opts.only),
        from: opts.from,
        to: opts.to,
        reuse: opts.continue ? "auto" : undefined,
        maxCostUsd: parseUsd(opts.maxCost, "--max-cost"),
      },
    });
    print(opts, out, () => [
      `✔ Batch ${out.batchId}: ${out.started.length} started, ${
        out.alreadyRunning.length + out.alreadyQueued.length
      } covered by an earlier run`,
      ...(out.warnings ?? []).map((warning: string) => `  ⚠ ${warning}`),
    ]);
  });

  add("list", "List recent batches", (c) =>
    c
      .option("--flow <flowId>", "Filter by flowId")
      .option("--limit <n>", "Max batches to return (default: 25)")
      .option("--before <batchId>", "Show batches older than this one")
  ).action(async (opts) => {
    const batches: FlowBatch[] = await requestFlowBatches(opts, "", {
      query: {
        ...(opts.flow ? { flowId: opts.flow } : {}),
        ...(opts.limit ? { limit: opts.limit } : {}),
        ...(opts.before ? { before: opts.before } : {}),
      },
    });
    print(opts, batches, () =>
      batches.length === 0
        ? ["No batches found."]
        : batches.map(
            (batch) => `• ${batch.batchId}  flow=${batch.flowId}  ${describeCounts(batch)}`
          )
    );
  });

  add("get <batchId>", "Show the counts and the failed runs of a batch").action(
    async (batchId: string, opts) => {
      const batch: FlowBatch = await requestFlowBatches(opts, pathOf(batchId));
      print(opts, batch, () => [
        `${batch.batchId}  flow=${batch.flowId}  ${batch.total} items${
          batch.cancelledAt ? "  (cancelled)" : ""
        }`,
        `  ${describeCounts(batch)}`,
        ...(batch.runs ?? [])
          .filter((run) => run.status === "failed")
          .map((run) => `  ✖ item ${run.index}  ${run.runId}  ${run.error ?? ""}`),
      ]);
    }
  );

  add("cancel <batchId>", "Stop new starts and cancel the waiting and running runs").action(
    async (batchId: string, opts) => {
      const out = await requestFlowBatches(opts, `${pathOf(batchId)}/cancel`, { method: "POST" });
      print(opts, out, () => [`✔ Cancelled ${out.cancelled} runs of ${out.batchId}`]);
    }
  );

  add("retry-failed <batchId>", "Run only the failed runs again, keeping their finished steps").action(
    async (batchId: string, opts) => {
      const out = await requestFlowBatches(opts, `${pathOf(batchId)}/retry-failed`, {
        method: "POST",
      });
      print(opts, out, () => [
        `✔ Retrying ${out.retried.length} runs of ${out.batchId}`,
        ...out.notRetried.map(
          (run: { index: number; runId: string; reason: string }) =>
            `  ⚠ item ${run.index}  ${run.runId} was not retried: ${run.reason}`
        ),
      ]);
    }
  );

  return cmd;
}
