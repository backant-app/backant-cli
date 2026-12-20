import { Command } from "commander";
import { addTargetOptions } from "../utils/connection.js";
import { request, withServer, type Options } from "./data-exploration.js";

export type AiCompareOptions = Options & {
  runId: string;
  spanId: string;
  logicalNodePath?: string;
  models: string;
  temperature?: string;
  thinking?: string;
  systemPrompt?: string;
};

export interface AiCompareResultRow {
  model: string;
  ok: boolean;
  latencyMs?: number;
  promptTokens?: number;
  completionTokens?: number;
  cachedTokens?: number;
  costUsd?: number;
  schemaValid?: boolean;
  validationErrors?: string[];
  outputPreview?: string;
  output?: unknown;
  error?: string;
}

function formatUsd(usd?: number): string {
  if (typeof usd !== "number" || !Number.isFinite(usd)) return "—";
  if (usd === 0) return "$0.00";
  if (usd < 0.001) return `$${usd.toFixed(5)}`;
  return `$${usd.toFixed(4)}`;
}

function previewOutput(val: unknown): string {
  if (val === undefined || val === null) return "—";
  const raw = typeof val === "string" ? val : JSON.stringify(val);
  const singleLine = raw.replace(/\s+/g, " ").trim();
  return singleLine.length > 72 ? `${singleLine.slice(0, 70)}…` : singleLine;
}

export async function runAiCompare(options: AiCompareOptions): Promise<{
  serverId: string;
  env: string;
  runId: string;
  spanId: string;
  results: AiCompareResultRow[];
}> {
  const models = options.models
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean);

  if (models.length === 0) {
    throw new Error("Provide at least one model via --models (comma-separated).");
  }
  if (!options.runId?.trim() || !options.spanId?.trim()) {
    throw new Error("Both --run-id and --span-id are required.");
  }

  let parsedTemp: number | undefined;
  if (options.temperature !== undefined) {
    parsedTemp = Number(options.temperature);
    if (!Number.isFinite(parsedTemp) || parsedTemp < 0 || parsedTemp > 2) {
      throw new Error("--temperature must be a number between 0 and 2.");
    }
  }

  const ctx = await withServer(options);
  const qs = `serverId=${encodeURIComponent(ctx.serverId)}&env=${encodeURIComponent(ctx.env)}`;

  const results = await Promise.all(
    models.map(async (model): Promise<AiCompareResultRow> => {
      const started = Date.now();
      try {
        const body = {
          runId: options.runId.trim(),
          spanId: options.spanId.trim(),
          ...(options.logicalNodePath?.trim()
            ? { logicalNodePath: options.logicalNodePath.trim() }
            : {}),
          overrides: {
            model,
            ...(parsedTemp !== undefined ? { temperature: parsedTemp } : {}),
            ...(options.thinking?.trim() ? { thinking: options.thinking.trim() } : {}),
            ...(options.systemPrompt !== undefined
              ? { systemPrompt: options.systemPrompt }
              : {}),
          },
        };

        const res = await request<any>(ctx, `/flows/ai-xray/dry-run?${qs}`, {
          method: "POST",
          body: JSON.stringify(body),
        });

        const data = res?.data || res || {};
        const usage = data.usage || {};
        const validationErrors = Array.isArray(data.validationErrors)
          ? data.validationErrors
          : undefined;

        return {
          model,
          ok: res?.success !== false && !data.error,
          latencyMs: data.latencyMs ?? Date.now() - started,
          promptTokens: usage.promptTokens,
          completionTokens: usage.completionTokens,
          cachedTokens: usage.cachedTokens,
          costUsd: usage.costUsd,
          schemaValid:
            typeof data.schemaValid === "boolean"
              ? data.schemaValid
              : !validationErrors || validationErrors.length === 0,
          ...(validationErrors ? { validationErrors } : {}),
          outputPreview: previewOutput(data.output ?? data.text ?? data.object),
          output: data.output ?? data.text ?? data.object,
          ...(data.error ? { error: String(data.error) } : {}),
        };
      } catch (err: any) {
        return {
          model,
          ok: false,
          latencyMs: Date.now() - started,
          error: err?.message || "Dry-run request failed",
        };
      }
    })
  );

  return {
    serverId: ctx.serverId,
    env: ctx.env,
    runId: options.runId.trim(),
    spanId: options.spanId.trim(),
    results,
  };
}

function sharedTargetOptions(command: Command): Command {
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

export function aiCommand(): Command {
  const cmd = new Command("ai").description(
    "Compare AI models and inspect AI runtime behavior"
  );

  sharedTargetOptions(
    cmd
      .command("compare")
      .description(
        "Replay a recorded AI span against multiple models in parallel and compare latency, cost, and schema validity"
      )
      .requiredOption("--run-id <runId>", "Durable FlowRun ID containing the recorded AI span")
      .requiredOption("--span-id <spanId>", "Recorded AICallSpan ID to replay")
      .requiredOption(
        "--models <models>",
        "Comma-separated model IDs (e.g. gemini/gemini-2.5-flash,qwen/qwen3-flash,openai/gpt-4.1-mini)"
      )
      .option("--logical-node-path <path>", "Optional logicalNodePath filter")
      .option("--temperature <number>", "Override temperature (0..2)")
      .option("--thinking <level>", "Override thinking level (minimal|low|medium|high)")
      .option("--system-prompt <text>", "Override system prompt")
  ).action(async (options: AiCompareOptions) => {
    try {
      const outcome = await runAiCompare(options);
      if (options.json) {
        console.log(JSON.stringify(outcome, null, 2));
        return;
      }

      console.log(
        `AI Model Compare (${outcome.env}) — run ${outcome.runId} / span ${outcome.spanId}`
      );
      for (const row of outcome.results) {
        const status = row.ok ? "✔" : "✖";
        const latency =
          row.latencyMs !== undefined ? `${(row.latencyMs / 1000).toFixed(2)}s` : "—";
        const tokens =
          row.promptTokens !== undefined || row.completionTokens !== undefined
            ? `${row.promptTokens ?? 0}→${row.completionTokens ?? 0} tok` +
              (row.cachedTokens ? ` (${row.cachedTokens} cached)` : "")
            : "—";
        const schema =
          row.schemaValid === undefined
            ? ""
            : row.schemaValid
            ? " | schema:ok"
            : " | schema:FAIL";
        const detail = row.ok
          ? `${latency} | ${tokens} | ${formatUsd(row.costUsd)}${schema}\n    ${row.outputPreview}`
          : `ERROR: ${row.error || "failed"}`;
        console.log(`  ${status} ${row.model} | ${detail}`);
      }
    } catch (error) {
      console.error(`✖ ${(error as Error)?.message || "AI compare failed"}`);
      process.exitCode = 1;
    }
  });

  return cmd;
}
