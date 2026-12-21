import { Command } from "commander";
import * as fs from "node:fs";
import * as path from "node:path";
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

export interface AiEvalExpectations {
  contains?: string | string[];
  notContains?: string | string[];
  regex?: string | string[];
  equals?: Record<string, unknown>;
}

export interface AiEvalDatasetCase {
  id?: string;
  system?: string;
  prompt?: string;
  messages?: Array<Record<string, unknown>>;
  schema?: Record<string, unknown>;
  expect?: AiEvalExpectations;
  rubric?: string;
  expectedSummary?: string;
}

export type AiEvalOptions = Options & {
  dataset?: string;
  cases?: AiEvalDatasetCase[];
  models: string;
  schema?: string;
  systemPrompt?: string;
  rubric?: string;
  judgeModel?: string;
  temperature?: string;
  thinking?: string;
  concurrency?: string;
  minPassRate?: string;
};

export interface AiEvalCaseOutcome {
  caseId: string;
  model: string;
  passed: boolean;
  schemaValid: boolean;
  assertionErrors: string[];
  judgeScore?: number;
  judgePass?: boolean;
  judgeReason?: string;
  latencyMs: number;
  costUsd: number;
  outputPreview: string;
  error?: string;
}

export interface AiEvalModelSummary {
  model: string;
  totalCases: number;
  passedCases: number;
  passRate: number;
  schemaPassRate: number;
  avgJudgeScore?: number;
  avgLatencyMs: number;
  totalCostUsd: number;
  cases: AiEvalCaseOutcome[];
}

function getDotPath(obj: unknown, dotPath: string): unknown {
  if (!obj || typeof obj !== "object") return undefined;
  return dotPath.split(".").reduce<any>((acc, part) => {
    if (acc === null || acc === undefined) return undefined;
    return acc[part];
  }, obj);
}

export function evaluateDeterministicAssertions(
  expectSpec: AiEvalExpectations | undefined,
  text: string,
  objectVal: unknown
): string[] {
  if (!expectSpec) return [];
  const errors: string[] = [];
  const searchable =
    objectVal !== undefined ? `${text}\n${JSON.stringify(objectVal)}` : text;
  const lowerSearchable = searchable.toLowerCase();

  const containsList = Array.isArray(expectSpec.contains)
    ? expectSpec.contains
    : expectSpec.contains
    ? [expectSpec.contains]
    : [];
  for (const needle of containsList) {
    if (!lowerSearchable.includes(String(needle).toLowerCase())) {
      errors.push(`Missing expected substring: "${needle}"`);
    }
  }

  const notContainsList = Array.isArray(expectSpec.notContains)
    ? expectSpec.notContains
    : expectSpec.notContains
    ? [expectSpec.notContains]
    : [];
  for (const forbidden of notContainsList) {
    if (lowerSearchable.includes(String(forbidden).toLowerCase())) {
      errors.push(`Found forbidden substring: "${forbidden}"`);
    }
  }

  const regexList = Array.isArray(expectSpec.regex)
    ? expectSpec.regex
    : expectSpec.regex
    ? [expectSpec.regex]
    : [];
  for (const pattern of regexList) {
    try {
      const re = new RegExp(pattern, "i");
      if (!re.test(searchable)) {
        errors.push(`Output did not match regex /${pattern}/i`);
      }
    } catch (e: any) {
      errors.push(`Invalid regex "${pattern}": ${e?.message || "syntax error"}`);
    }
  }

  if (expectSpec.equals && typeof expectSpec.equals === "object") {
    for (const [fieldPath, expectedVal] of Object.entries(expectSpec.equals)) {
      const actualVal = getDotPath(objectVal, fieldPath);
      if (JSON.stringify(actualVal) !== JSON.stringify(expectedVal)) {
        errors.push(
          `Field "${fieldPath}" expected ${JSON.stringify(
            expectedVal
          )}, got ${JSON.stringify(actualVal)}`
        );
      }
    }
  }

  return errors;
}

export function parseEvalDatasetFile(datasetPath: string): AiEvalDatasetCase[] {
  const abs = path.resolve(datasetPath);
  if (!fs.existsSync(abs)) {
    throw new Error(`Dataset file not found: ${abs}`);
  }
  const raw = fs.readFileSync(abs, "utf8").trim();
  if (!raw) {
    throw new Error(`Dataset file is empty: ${abs}`);
  }

  if (abs.endsWith(".json") || raw.startsWith("[")) {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) {
      throw new Error(`Expected a non-empty JSON array of eval cases in ${abs}`);
    }
    return parsed;
  }

  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("#") && !l.startsWith("//"));

  return lines.map((line, idx) => {
    try {
      return JSON.parse(line) as AiEvalDatasetCase;
    } catch (err: any) {
      throw new Error(
        `Invalid JSONL on line ${idx + 1} of ${abs}: ${err?.message || "parse error"}`
      );
    }
  });
}

function loadOptionalJsonOrTextFile(rawArg?: string): string | undefined {
  if (!rawArg) return undefined;
  const maybePath = path.resolve(rawArg);
  if (fs.existsSync(maybePath) && fs.statSync(maybePath).isFile()) {
    return fs.readFileSync(maybePath, "utf8");
  }
  return rawArg;
}

export async function runAiEval(options: AiEvalOptions): Promise<{
  serverId: string;
  env: string;
  caseCount: number;
  models: AiEvalModelSummary[];
}> {
  const models = options.models
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean);
  if (models.length === 0) {
    throw new Error("Provide at least one model via --models (comma-separated).");
  }

  const cases: AiEvalDatasetCase[] =
    Array.isArray(options.cases) && options.cases.length > 0
      ? options.cases
      : options.dataset
      ? parseEvalDatasetFile(options.dataset)
      : [];

  if (cases.length === 0) {
    throw new Error(
      "Provide a non-empty evaluation dataset via --dataset <file.jsonl|file.json>."
    );
  }

  let sharedSchema: Record<string, unknown> | undefined;
  if (options.schema) {
    const schemaContent = loadOptionalJsonOrTextFile(options.schema);
    if (schemaContent) {
      sharedSchema = JSON.parse(schemaContent);
    }
  }
  const sharedSystem = loadOptionalJsonOrTextFile(options.systemPrompt);

  let parsedTemp: number | undefined;
  if (options.temperature !== undefined) {
    parsedTemp = Number(options.temperature);
    if (!Number.isFinite(parsedTemp) || parsedTemp < 0 || parsedTemp > 2) {
      throw new Error("--temperature must be a number between 0 and 2.");
    }
  }

  const concurrency = Math.max(
    1,
    Number.isFinite(Number(options.concurrency)) && Number(options.concurrency) >= 1
      ? Math.floor(Number(options.concurrency))
      : 4
  );

  const ctx = await withServer(options);
  const qs = `serverId=${encodeURIComponent(ctx.serverId)}&env=${encodeURIComponent(ctx.env)}`;

  const modelSummaries: AiEvalModelSummary[] = [];

  for (const model of models) {
    const outcomes: AiEvalCaseOutcome[] = new Array(cases.length);
    let cursor = 0;

    const workers = Array.from(
      { length: Math.min(concurrency, cases.length) },
      async () => {
        while (true) {
          const idx = cursor++;
          if (idx >= cases.length) break;
          const c = cases[idx]!;
          const caseId = c.id?.trim() || `case-${idx + 1}`;
          const started = Date.now();
          const effectiveRubric = c.rubric || options.rubric;

          try {
            const res = await request<any>(ctx, `/flows/ai-xray/eval-case?${qs}`, {
              method: "POST",
              body: JSON.stringify({
                model,
                system: c.system ?? sharedSystem,
                prompt: c.prompt,
                messages: c.messages,
                schema: c.schema ?? sharedSchema,
                ...(parsedTemp !== undefined ? { temperature: parsedTemp } : {}),
                ...(options.thinking?.trim()
                  ? { thinking: options.thinking.trim() }
                  : {}),
                ...(effectiveRubric
                  ? {
                      judge: {
                        ...(options.judgeModel?.trim()
                          ? { model: options.judgeModel.trim() }
                          : {}),
                        rubric: effectiveRubric,
                        ...(c.expectedSummary
                          ? { expectedSummary: c.expectedSummary }
                          : {}),
                      },
                    }
                  : {}),
              }),
            });

            const data = res?.data || res || {};
            const text = typeof data.text === "string" ? data.text : "";
            const objectVal = data.object;
            const schemaValid = data.schemaValid !== false;
            const validationErrors: string[] = Array.isArray(data.validationErrors)
              ? data.validationErrors
              : [];
            const assertionErrors = [
              ...validationErrors,
              ...evaluateDeterministicAssertions(c.expect, text, objectVal),
            ];
            const judge = data.judge as
              | { pass: boolean; score: number; reason: string; costUsd?: number }
              | undefined;
            const judgePass = judge ? Boolean(judge.pass) : true;
            const passed =
              res?.success !== false &&
              !data.error &&
              schemaValid &&
              assertionErrors.length === 0 &&
              judgePass;

            const callCost = Number(data.usage?.costUsd || 0);
            const judgeCost = Number(judge?.costUsd || 0);

            outcomes[idx] = {
              caseId,
              model,
              passed,
              schemaValid,
              assertionErrors,
              ...(judge
                ? {
                    judgeScore: judge.score,
                    judgePass: judge.pass,
                    judgeReason: judge.reason,
                  }
                : {}),
              latencyMs: Number(data.usage?.latencyMs ?? Date.now() - started),
              costUsd: Math.round((callCost + judgeCost) * 1e9) / 1e9,
              outputPreview: previewOutput(objectVal ?? text),
              ...(data.error ? { error: String(data.error) } : {}),
            };
          } catch (err: any) {
            outcomes[idx] = {
              caseId,
              model,
              passed: false,
              schemaValid: false,
              assertionErrors: [],
              latencyMs: Date.now() - started,
              costUsd: 0,
              outputPreview: "—",
              error: err?.message || "Eval request failed",
            };
          }
        }
      }
    );

    await Promise.all(workers);

    const passedCases = outcomes.filter((o) => o.passed).length;
    const schemaValidCases = outcomes.filter((o) => o.schemaValid).length;
    const judged = outcomes.filter((o) => typeof o.judgeScore === "number");
    const avgJudgeScore =
      judged.length > 0
        ? Math.round(
            (judged.reduce((s, o) => s + (o.judgeScore || 0), 0) /
              judged.length) *
              1000
          ) / 1000
        : undefined;
    const avgLatencyMs = Math.round(
      outcomes.reduce((s, o) => s + o.latencyMs, 0) / outcomes.length
    );
    const totalCostUsd =
      Math.round(outcomes.reduce((s, o) => s + o.costUsd, 0) * 1e9) / 1e9;

    modelSummaries.push({
      model,
      totalCases: outcomes.length,
      passedCases,
      passRate: Math.round((passedCases / outcomes.length) * 1000) / 1000,
      schemaPassRate:
        Math.round((schemaValidCases / outcomes.length) * 1000) / 1000,
      ...(avgJudgeScore !== undefined ? { avgJudgeScore } : {}),
      avgLatencyMs,
      totalCostUsd,
      cases: outcomes,
    });
  }

  return {
    serverId: ctx.serverId,
    env: ctx.env,
    caseCount: cases.length,
    models: modelSummaries,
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

  sharedTargetOptions(
    cmd
      .command("eval")
      .description(
        "Run a JSONL/JSON regression dataset against one or more AI models and score schema validity, deterministic assertions, LLM-as-judge rubric, latency, and USD cost"
      )
      .requiredOption(
        "--dataset <path>",
        "Path to .jsonl or .json array of evaluation cases"
      )
      .requiredOption(
        "--models <models>",
        "Comma-separated model IDs (e.g. gemini/gemini-2.5-flash,qwen/qwen3-flash)"
      )
      .option("--schema <pathOrJson>", "Optional JSON Schema file or inline JSON")
      .option(
        "--system-prompt <pathOrText>",
        "Optional shared system prompt text or file path"
      )
      .option("--rubric <text>", "Optional LLM-as-judge grading rubric")
      .option(
        "--judge-model <model>",
        "Optional judge model ID (default: gemini/gemini-2.5-flash)"
      )
      .option("--temperature <number>", "Override temperature (0..2)")
      .option(
        "--thinking <level>",
        "Override thinking level (none|minimal|low|medium|high)"
      )
      .option("--concurrency <number>", "Parallel evaluation workers (default: 4)")
      .option(
        "--min-pass-rate <ratio>",
        "Exit with code 1 if any model falls below this pass rate (0..1)"
      )
  ).action(async (options: AiEvalOptions) => {
    try {
      const outcome = await runAiEval(options);
      const minPass =
        options.minPassRate !== undefined ? Number(options.minPassRate) : undefined;
      const belowThreshold =
        minPass !== undefined &&
        Number.isFinite(minPass) &&
        outcome.models.some((m) => m.passRate < minPass);

      if (options.json) {
        console.log(JSON.stringify(outcome, null, 2));
        if (belowThreshold) process.exitCode = 1;
        return;
      }

      console.log(
        `AI Dataset Eval (${outcome.env}) — ${outcome.caseCount} case(s)`
      );
      for (const summary of outcome.models) {
        const pct = `${Math.round(summary.passRate * 100)}%`;
        const schemaPct = `${Math.round(summary.schemaPassRate * 100)}%`;
        const judgeLabel =
          summary.avgJudgeScore !== undefined
            ? ` | judge:${summary.avgJudgeScore.toFixed(2)}`
            : "";
        console.log(
          `  ${summary.passedCases === summary.totalCases ? "✔" : "⚠"} ${
            summary.model
          } | pass:${summary.passedCases}/${
            summary.totalCases
          } (${pct}) | schema:${schemaPct}${judgeLabel} | avg:${(
            summary.avgLatencyMs / 1000
          ).toFixed(2)}s | total:${formatUsd(summary.totalCostUsd)}`
        );
        for (const c of summary.cases.filter((x) => !x.passed)) {
          const reason =
            c.error ||
            c.assertionErrors.join("; ") ||
            c.judgeReason ||
            "Failed rubric";
          console.log(`      ✖ [${c.caseId}] ${reason}`);
        }
      }

      if (belowThreshold) {
        console.error(
          `✖ One or more models fell below --min-pass-rate ${minPass}`
        );
        process.exitCode = 1;
      }
    } catch (error) {
      console.error(`✖ ${(error as Error)?.message || "AI eval failed"}`);
      process.exitCode = 1;
    }
  });

  return cmd;
}
