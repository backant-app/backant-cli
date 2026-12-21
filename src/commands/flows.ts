import { Command } from "commander";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { addTargetOptions } from "../utils/connection.js";
import { request, withServer, type Options } from "./data-exploration.js";

function parseJsonOrFileArg(raw?: string): any {
  if (raw === undefined || raw === "") return undefined;
  const trimmed = raw.trim();
  if (trimmed.startsWith("@")) {
    const filePath = path.resolve(trimmed.slice(1));
    if (!fs.existsSync(filePath)) {
      throw new Error(`Input JSON file not found: ${filePath}`);
    }
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  }
  return JSON.parse(trimmed);
}

function tryOpenBrowser(url: string): void {
  try {
    const cmd =
      process.platform === "darwin"
        ? "open"
        : process.platform === "win32"
          ? "cmd"
          : "xdg-open";
    const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
    const child = spawn(cmd, args, { detached: true, stdio: "ignore" });
    child.unref();
  } catch {
    // Non-fatal
  }
}

export async function listDeployedFlows(options: Options): Promise<any> {
  const ctx = await withServer(options);
  const qs = `serverId=${encodeURIComponent(ctx.serverId)}&env=${encodeURIComponent(ctx.env)}`;
  const res = await request<any>(ctx, `/flows?${qs}`);
  return res.data ?? [];
}

export async function listFlowRunsForCli(
  options: Options & { flow?: string; status?: string; limit?: string }
): Promise<any> {
  const ctx = await withServer(options);
  const params = new URLSearchParams({
    serverId: ctx.serverId,
    env: ctx.env,
    ...(options.flow?.trim() ? { flowId: options.flow.trim() } : {}),
    ...(options.status?.trim() ? { status: options.status.trim() } : {}),
    ...(options.limit?.trim() ? { limit: options.limit.trim() } : {}),
  });
  const res = await request<any>(ctx, `/flows/runs?${params.toString()}`);
  return res.data ?? [];
}

export async function getFlowRunForCli(
  runId: string,
  options: Options & { attempts?: boolean; resolveAssets?: boolean }
): Promise<any> {
  const ctx = await withServer(options);
  const params = new URLSearchParams({
    serverId: ctx.serverId,
    env: ctx.env,
    ...(options.resolveAssets ? { resolveAssets: "true" } : {}),
  });
  const runRes = await request<any>(
    ctx,
    `/flows/runs/${encodeURIComponent(runId.trim())}?${params.toString()}`
  );
  const data = runRes.data ?? runRes;

  if (options.attempts) {
    const attParams = new URLSearchParams({
      serverId: ctx.serverId,
      env: ctx.env,
    });
    const attRes = await request<any>(
      ctx,
      `/flows/runs/${encodeURIComponent(runId.trim())}/attempts?${attParams.toString()}`
    );
    return {
      ...data,
      attempts: attRes.data ?? [],
    };
  }

  return data;
}

export async function streamFlowRunUntilSettled(params: {
  apiUrl: string;
  accessToken: string;
  serverId: string;
  env: string;
  runId: string;
  resolveAssets?: boolean;
  onEvent?: (eventName: string, payload: any) => void;
}): Promise<any> {
  const base = params.apiUrl.replace(/\/+$/, "");
  const qs = new URLSearchParams({
    serverId: params.serverId,
    env: params.env,
    ...(params.resolveAssets ? { resolveAssets: "true" } : {}),
  });
  const url = `${base}/flows/runs/${encodeURIComponent(params.runId)}/events?${qs.toString()}`;

  const res = await fetch(url, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      Accept: "text/event-stream",
    },
  });

  if (!res.ok || !res.body) {
    const txt = await res.text().catch(() => "");
    throw new Error(
      `Failed to stream flow run events (${res.status}): ${txt || res.statusText}`
    );
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let currentEvent = "message";
  let lastSnapshot: any = null;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let nl: number;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);

        if (!line || line.startsWith(":")) {
          continue;
        }
        if (line.startsWith("event:")) {
          currentEvent = line.slice(6).trim();
          continue;
        }
        if (line.startsWith("data:")) {
          const jsonStr = line.slice(5).trim();
          try {
            const payload = JSON.parse(jsonStr);
            if (currentEvent === "run.snapshot") {
              lastSnapshot = payload;
            } else if (payload?.snapshot) {
              lastSnapshot = payload.snapshot;
            }
            params.onEvent?.(currentEvent, payload);

            if (
              currentEvent === "run.completed" ||
              currentEvent === "run.failed" ||
              currentEvent === "run.cancelled"
            ) {
              return lastSnapshot || payload;
            }
          } catch {
            // Ignore non-JSON frame
          }
          currentEvent = "message";
        }
      }
    }
  } finally {
    reader.releaseLock();
  }

  return lastSnapshot;
}

export async function triggerOrForkFlowForCli(
  flowId: string,
  options: Options & {
    input?: string;
    inputPayload?: unknown;
    forkRun?: string;
    fromNode?: string;
    wait?: boolean;
    open?: boolean;
    resolveAssets?: boolean;
  }
): Promise<any> {
  const ctx = await withServer(options);
  const qs = `serverId=${encodeURIComponent(ctx.serverId)}&env=${encodeURIComponent(ctx.env)}`;
  const triggerPayload =
    options.inputPayload !== undefined
      ? options.inputPayload
      : options.input
        ? parseJsonOrFileArg(options.input)
        : {};

  let triggered: any;
  if (options.forkRun) {
    if (!options.fromNode?.trim()) {
      throw new Error("--from-node <nodeId> is required when using --fork-run.");
    }
    const forkRes = await request<any>(
      ctx,
      `/flows/${encodeURIComponent(flowId.trim())}/fork-run?${qs}`,
      {
        method: "POST",
        headers: {
          "x-user-id": "cli",
        },
        body: JSON.stringify({
          sourceRunId: options.forkRun.trim(),
          fromNodeId: options.fromNode.trim(),
          ...(options.input || options.inputPayload !== undefined
            ? { trigger: triggerPayload }
            : {}),
        }),
      }
    );
    triggered = forkRes.data ?? forkRes;
  } else {
    const execRes = await request<any>(
      ctx,
      `/flows/${encodeURIComponent(flowId.trim())}/execute?${qs}`,
      {
        method: "POST",
        headers: {
          "x-user-id": "cli",
        },
        body: JSON.stringify({
          trigger: triggerPayload,
        }),
      }
    );
    triggered = execRes.data ?? execRes;
  }

  if (options.open && triggered?.studioUrl) {
    tryOpenBrowser(triggered.studioUrl);
  }

  if (options.wait && triggered?.executionId) {
    const finalSnap = await streamFlowRunUntilSettled({
      apiUrl: ctx.apiUrl,
      accessToken: ctx.token,
      serverId: ctx.serverId,
      env: ctx.env,
      runId: triggered.executionId,
      resolveAssets: options.resolveAssets !== false,
      onEvent: (ev, payload) => {
        if (!options.json) {
          if (ev === "node.completed") {
            process.stderr.write(
              `  ✔ ${payload.logicalNodePath || payload.nodeId}${
                payload.attempt > 1 ? ` (attempt #${payload.attempt})` : ""
              }\n`
            );
          } else if (ev === "run.waiting") {
            const urlHint =
              payload?.snapshot?.operatorUrl ||
              triggered.operatorUrl ||
              triggered.studioUrl;
            process.stderr.write(
              `  ⏸ Waiting for human review at "${payload.nodeId}"\n    Studio:   ${triggered.studioUrl}\n    Operator: ${urlHint}\n`
            );
          }
        }
      },
    });
    return finalSnap || triggered;
  }

  return triggered;
}

export async function replayFlowRunForCli(
  runId: string,
  options: Options & {
    node?: string;
    path?: string;
    model?: string;
    prompt?: string;
    promptAppend?: string;
    systemPrompt?: string;
    aspectRatio?: string;
    size?: string;
    temperature?: string;
    thinking?: string;
    pauseAfter?: boolean;
    wait?: boolean;
  }
): Promise<any> {
  const ctx = await withServer(options);
  const qs = `serverId=${encodeURIComponent(ctx.serverId)}&env=${encodeURIComponent(ctx.env)}`;

  const aiOverrides: Record<string, any> = {};
  if (options.model?.trim()) aiOverrides.model = options.model.trim();
  if (options.prompt !== undefined) aiOverrides.userPromptOverride = options.prompt;
  if (options.promptAppend !== undefined) aiOverrides.promptAppend = options.promptAppend;
  if (options.systemPrompt !== undefined) {
    aiOverrides.systemPromptOverride = options.systemPrompt;
  }
  if (options.aspectRatio?.trim()) aiOverrides.aspectRatio = options.aspectRatio.trim();
  if (options.size?.trim()) aiOverrides.imageSize = options.size.trim();
  if (options.thinking?.trim()) aiOverrides.thinking = options.thinking.trim();
  if (options.temperature !== undefined) {
    const t = Number(options.temperature);
    if (!Number.isFinite(t)) throw new Error("--temperature must be a valid number");
    aiOverrides.temperature = t;
  }

  const res = await request<any>(
    ctx,
    `/flows/runs/${encodeURIComponent(runId.trim())}/replay?${qs}`,
    {
      method: "POST",
      body: JSON.stringify({
        ...(options.node?.trim() ? { fromNodeId: options.node.trim() } : {}),
        ...(options.path?.trim() ? { fromLogicalPath: options.path.trim() } : {}),
        ...(Object.keys(aiOverrides).length > 0 ? { aiOverrides } : {}),
        allowCompleted: true,
        ...(options.pauseAfter ? { pauseAfter: true } : {}),
      }),
    }
  );

  const replayed = res.data ?? res;
  if (options.wait) {
    return (
      (await streamFlowRunUntilSettled({
        apiUrl: ctx.apiUrl,
        accessToken: ctx.token,
        serverId: ctx.serverId,
        env: ctx.env,
        runId: runId.trim(),
        resolveAssets: true,
      })) || replayed
    );
  }
  return replayed;
}

export async function selectFlowRunAttemptForCli(
  runId: string,
  options: Options & { path: string; attempt: string | number }
): Promise<any> {
  const ctx = await withServer(options);
  const qs = `serverId=${encodeURIComponent(ctx.serverId)}&env=${encodeURIComponent(ctx.env)}`;
  const attemptNum = Number(options.attempt);
  if (!options.path?.trim() || !Number.isInteger(attemptNum) || attemptNum < 1) {
    throw new Error("--path <logicalNodePath> and --attempt <positive integer> are required.");
  }
  const res = await request<any>(
    ctx,
    `/flows/runs/${encodeURIComponent(runId.trim())}/attempts/select?${qs}`,
    {
      method: "POST",
      body: JSON.stringify({
        logicalNodePath: options.path.trim(),
        attempt: attemptNum,
      }),
    }
  );
  return res.data ?? res;
}

export async function resumeFlowRunForCli(
  runId: string,
  options: Options & { decision?: string; decisionPayload?: unknown }
): Promise<any> {
  const ctx = await withServer(options);
  const qs = `serverId=${encodeURIComponent(ctx.serverId)}&env=${encodeURIComponent(ctx.env)}`;
  const decision =
    options.decisionPayload !== undefined
      ? options.decisionPayload
      : options.decision
        ? parseJsonOrFileArg(options.decision)
        : { approved: true };

  const res = await request<any>(
    ctx,
    `/flows/runs/${encodeURIComponent(runId.trim())}/resume?${qs}`,
    {
      method: "POST",
      body: JSON.stringify({ decision }),
    }
  );
  return res.data ?? res;
}

export async function cancelFlowRunForCli(
  runId: string,
  options: Options
): Promise<any> {
  const ctx = await withServer(options);
  const qs = `serverId=${encodeURIComponent(ctx.serverId)}&env=${encodeURIComponent(ctx.env)}`;
  const res = await request<any>(
    ctx,
    `/flows/runs/${encodeURIComponent(runId.trim())}/cancel?${qs}`,
    { method: "POST" }
  );
  return res.data ?? res;
}

export async function exportFlowEvalCasesForCli(
  options: Options & { flow?: string; limit?: string; out?: string }
): Promise<any> {
  const ctx = await withServer(options);
  const params = new URLSearchParams({
    serverId: ctx.serverId,
    env: ctx.env,
    ...(options.flow?.trim() ? { flowId: options.flow.trim() } : {}),
    ...(options.limit?.trim() ? { limit: options.limit.trim() } : {}),
  });
  const res = await request<any>(ctx, `/flows/eval-export?${params.toString()}`);
  const payload = res.data ?? res;
  if (options.out?.trim()) {
    const outPath = path.resolve(options.out.trim());
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(payload, null, 2) + "\n", "utf8");
  }
  return payload;
}

function sharedFlowTargetOptions(cmd: Command): Command {
  return addTargetOptions(cmd)
    .option("-s, --server <id>", "Server ID or project name")
    .option("-e, --env <env>", "Environment (dev, staging, prod)")
    .option("--json", "Output raw JSON");
}

export function flowsCommand(): Command {
  const cmd = new Command("flows").description(
    "Trigger, inspect, replay, curate, and export durable Flow runs & Studio Workbench sessions"
  );

  sharedFlowTargetOptions(
    cmd.command("list").description("List deployed flows in the target environment")
  ).action(async (opts) => {
    const flows = await listDeployedFlows(opts);
    if (opts.json) {
      console.log(JSON.stringify(flows, null, 2));
      return;
    }
    if (!Array.isArray(flows) || flows.length === 0) {
      console.log("No flows deployed in this environment.");
      return;
    }
    for (const f of flows) {
      console.log(`• ${f.flowId || f._id}  (${f.name || "unnamed"})`);
    }
  });

  sharedFlowTargetOptions(
    cmd
      .command("run <flowId>")
      .description("Trigger a durable flow (or fork from an earlier run) and print Studio/Operator Workbench URLs")
      .option("-i, --input <jsonOrFile>", "Trigger input JSON string or @path/to/input.json")
      .option("--fork-run <sourceRunId>", "Clone completed upstream steps from an existing runId")
      .option("--from-node <nodeId>", "Start execution from this nodeId when using --fork-run")
      .option("--wait", "Stream live SSE events until completion (wakes up automatically after Human approval)")
      .option("--open", "Open the Studio Canvas URL in the default browser")
  ).action(async (flowId: string, opts) => {
    const out = await triggerOrForkFlowForCli(flowId, opts);
    if (opts.json) {
      console.log(JSON.stringify(out, null, 2));
      return;
    }
    console.log(`✔ Flow Run: ${out.executionId || out.runId}  [${out.status}]`);
    if (out.studioUrl) console.log(`  Studio Canvas:      ${out.studioUrl}`);
    if (out.operatorUrl) console.log(`  Operator Workbench: ${out.operatorUrl}`);
    if (out.output !== undefined && out.output !== null) {
      console.log(`  Output: ${JSON.stringify(out.output, null, 2)}`);
    }
  });

  sharedFlowTargetOptions(
    cmd
      .command("eval-export")
      .description("Export human curation diffs ({ aiDraft, expectedApprovedOutput }) & attempt overrides for backant ai eval")
      .option("--flow <flowId>", "Filter by flowId")
      .option("--limit <n>", "Max runs to inspect (default: 50)")
      .option("-o, --out <file>", "Write exported dataset JSON to file")
  ).action(async (opts) => {
    const out = await exportFlowEvalCasesForCli(opts);
    if (opts.json || !opts.out) {
      console.log(JSON.stringify(out, null, 2));
      return;
    }
    console.log(`✔ Exported ${out.count ?? 0} human-curated eval case(s) to ${opts.out}`);
  });

  const runsCmd = cmd
    .command("runs")
    .description("List, inspect, replay, switch attempts, resume, or cancel durable FlowRuns");

  sharedFlowTargetOptions(
    runsCmd
      .command("list")
      .description("List recent FlowRuns (filter by --status waiting for pending Human reviews)")
      .option("--flow <flowId>", "Filter by flowId")
      .option("--status <status>", "Filter by status (queued, running, waiting, completed, failed, cancelled)")
      .option("--limit <n>", "Max runs to return (default: 25)")
  ).action(async (opts) => {
    const runs = await listFlowRunsForCli(opts);
    if (opts.json) {
      console.log(JSON.stringify(runs, null, 2));
      return;
    }
    if (!Array.isArray(runs) || runs.length === 0) {
      console.log("No flow runs found.");
      return;
    }
    for (const r of runs) {
      const gate = r.pausedGate ? ` (waiting at ${r.pausedGate.kind}:${r.pausedGate.nodeId})` : "";
      console.log(`• ${r.executionId}  [${r.status}]${gate}  flow=${r.flowId || r.flowRecordId}`);
    }
  });

  sharedFlowTargetOptions(
    runsCmd
      .command("get <runId>")
      .description("Inspect a FlowRun including per-iteration traces, immutable attempts, overrides, and presigned assets")
      .option("--attempts", "Include full immutable flow_node_attempts history")
      .option("--resolve-assets", "Include presigned download URLs for all referenced assets")
  ).action(async (runId: string, opts) => {
    const data = await getFlowRunForCli(runId, opts);
    console.log(JSON.stringify(data, null, 2));
  });

  sharedFlowTargetOptions(
    runsCmd
      .command("replay <runId>")
      .description("Replay a single loop iteration (--path), a specific node (--node), or failed step with optional AI overrides")
      .option("--node <nodeId>", "Target nodeId")
      .option("--path <logicalNodePath>", "Target exact iteration/branch path (e.g. paintAllViews[3].paintView)")
      .option("--model <model>", "Override AI model (e.g. gemini/gemini-3-pro-image-preview)")
      .option("--prompt <text>", "Iteration/leaf-scoped user prompt override")
      .option("--prompt-append <text>", "Additive prompt directive (safe for both single-step and loop-wide replay)")
      .option("--system-prompt <text>", "Override system prompt")
      .option("--aspect-ratio <ratio>", "Override image aspect ratio (1:1, 16:9, 9:16, 4:3, 3:4)")
      .option("--size <size>", "Override image resolution (1K, 2K, 4K, 1024x1024)")
      .option("--temperature <num>", "Override sampling temperature")
      .option("--thinking <level>", "Override thinking level (none, low, medium, high)")
      .option("--pause-after", "Pause right after the replayed node completes")
      .option("--wait", "Wait via SSE until replay settles")
  ).action(async (runId: string, opts) => {
    const out = await replayFlowRunForCli(runId, opts);
    if (opts.json) {
      console.log(JSON.stringify(out, null, 2));
      return;
    }
    console.log(`✔ Replay dispatched for ${runId} [${out.status || "queued"}]`);
  });

  sharedFlowTargetOptions(
    runsCmd
      .command("select-attempt <runId>")
      .description("Set a historical attempt (v1, v2, v3) as the active output for a node or loop iteration")
      .requiredOption("--path <logicalNodePath>", "Logical node path (e.g. paintAllViews[3].paintView)")
      .requiredOption("--attempt <number>", "1-based attempt number to activate")
  ).action(async (runId: string, opts) => {
    const out = await selectFlowRunAttemptForCli(runId, opts);
    if (opts.json) {
      console.log(JSON.stringify(out, null, 2));
      return;
    }
    console.log(`✔ Activated attempt #${opts.attempt} on ${opts.path}`);
  });

  sharedFlowTargetOptions(
    runsCmd
      .command("resume <runId>")
      .description("Submit human approval / decision JSON to resume a waiting FlowRun")
      .option("-d, --decision <jsonOrFile>", "Decision JSON string or @path/to/decision.json")
  ).action(async (runId: string, opts) => {
    const out = await resumeFlowRunForCli(runId, opts);
    if (opts.json) {
      console.log(JSON.stringify(out, null, 2));
      return;
    }
    console.log(`✔ Resumed ${runId} (generation ${out.resumeGeneration})`);
  });

  sharedFlowTargetOptions(
    runsCmd
      .command("cancel <runId>")
      .description("Cooperatively cancel an active or waiting FlowRun")
  ).action(async (runId: string, opts) => {
    const out = await cancelFlowRunForCli(runId, opts);
    if (opts.json) {
      console.log(JSON.stringify(out, null, 2));
      return;
    }
    console.log(`✔ Cancelled ${runId} (${out.status})`);
  });

  return cmd;
}
