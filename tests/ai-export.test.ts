import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { analyzeSnapshot, selectArchitecture } from "../src/exporter/analyzer.js";
import { compileStandaloneFiles } from "../src/exporter/compiler.js";
import { generateProjectTypes, runProjectTypeCheck } from "../src/lib/typegen.js";
import { evaluateDeterministicAssertions, parseEvalDatasetFile } from "../src/commands/ai.js";

describe("Unified AI Service (ctx.services.ai & ctx.step) typegen and export parity", () => {
  it("detects ctx.services.ai inside shared lib/ modules and emits standalone src/lib/ai.ts", () => {
    const snapshot: any = {
      project: {
        schemaVersion: 2,
        name: "Kurul AI Test",
        serverId: "srv-ai",
        env: "dev",
      },
      models: [],
      routes: [{ id: "r1", method: "POST", path: "/synthesize", actionId: "action-POST:/synthesize" }],
      actions: [
        {
          id: "action-POST:/synthesize",
          file: { entry: "routes/synthesize/action.ts" },
          code: `import { runLessonSynth } from "../../lib/lesson.js";
export default async function (ctx) {
  return await ctx.step("lesson-synth", () => runLessonSynth(ctx));
}`,
        },
      ],
      lib: [
        {
          path: "lib/lesson.ts",
          content: `export async function runLessonSynth(ctx: any) {
  const lesson = await ctx.services.ai.generateObject({
    model: ["qwen/qwen3-flash", "gemini/gemini-2.5-flash"],
    cache: { key: "unit-1", ttlSeconds: 3600 },
    schema: { type: "object", required: ["title"], properties: { title: { type: "string" } } },
    messages: [{ role: "user", content: [{ type: "text", text: "Analyze" }, { type: "image", assetId: "asset-123" }] }],
  });
  const speech = await ctx.services.ai.speech({
    model: "gemini/gemini-2.5-flash-tts",
    sections: [{ id: "intro", text: lesson.object.title }],
  });
  return { lesson: lesson.object, audioAssetId: speech.assetId, cost: lesson.usage.costUsd + speech.usage.costUsd };
}`,
        },
      ],
      flows: [],
      jobs: [],
      services: {},
    };

    const analysis = analyzeSnapshot(snapshot);
    assert.equal(analysis.capabilities.usesAi, true);
    assert.equal(analysis.capabilities.usesAssets, true);

    const arch = selectArchitecture(analysis);
    assert.ok(arch.services.includes("ai"));
    assert.equal(arch.storage, "s3-r2");

    const generated = compileStandaloneFiles(snapshot, analysis, arch);
    const aiLib = generated.find((f) => f.path === "src/lib/ai.ts");
    const indexTs = generated.find((f) => f.path === "src/index.ts");
    const contextTs = generated.find((f) => f.path === "src/lib/context.ts");
    const envExample = generated.find((f) => f.path === ".env.example");

    assert.ok(aiLib, "Expected src/lib/ai.ts to be emitted");
    assert.ok(aiLib.content.includes("export function createAiService"));
    assert.ok(aiLib.content.includes("applyCosineFadePcm16"));
    assert.ok(aiLib.content.includes("async transcribe(input: any)"));
    assert.ok(aiLib.content.includes("thoughtSignature"));
    assert.ok(indexTs!.content.includes("ai: createAiService(assets)"));
    assert.ok(contextTs!.content.includes("step<T = any>"));
    assert.ok(envExample!.content.includes("GEMINI_API_KEY="));
    assert.ok(envExample!.content.includes("GROQ_API_KEY="));
    assert.ok(envExample!.content.includes("DASHSCOPE_API_KEY="));
  });

  it("generates .bestudio/backant.d.ts with InferJsonSchema typing for generateObject and ctx.step", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "backant-ai-types-"));
    try {
      fs.mkdirSync(path.join(tmpDir, "routes", "quiz"), { recursive: true });
      fs.writeFileSync(
        path.join(tmpDir, "routes", "quiz", "action.ts"),
        `const QuizSchema = {
  type: "object",
  required: ["topic", "count"],
  properties: {
    topic: { type: "string" },
    count: { type: "integer" },
  },
} as const;

export default async function (ctx: BackantContext) {
  const res = await ctx.step("build-quiz", async () => {
    return await ctx.services.ai.generateObject({
      model: ["qwen/qwen3-flash", "gemini/gemini-2.5-flash"],
      cache: { key: "quiz-1" },
      thinking: "minimal",
      schema: QuizSchema,
      prompt: "Create quiz",
    });
  });
  const titleUpper: string = res.object.topic.toUpperCase();
  const total: number = res.object.count + res.usage.costUsd;
  const stt = await ctx.services.ai.transcribe({
    model: ["groq/whisper-large-v3-turbo", "openai/gpt-4o-mini-transcribe"],
    audio: { assetId: "asset-voice-1" },
    language: "tr",
    prompt: "Humerus, nervus axillaris",
    timestamps: true,
  });
  const toolTurn = await ctx.services.ai.generateText({
    model: "gemini/gemini-2.5-flash",
    messages: [
      { role: "user", content: stt.text },
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "c1",
            toolName: "lookup",
            args: { q: "axillaris" },
            thoughtSignature: "sig_abc",
          },
        ],
      },
      { role: "tool", toolCallId: "c1", name: "lookup", content: "C5-C6" },
    ],
  });
  const sig: string | undefined = toolTurn.toolCalls[0]?.thoughtSignature;
  return { titleUpper, total, transcriptDur: stt.durationSec, sig };
}
`,
        "utf8"
      );

      generateProjectTypes(tmpDir);
      const diagnostics = runProjectTypeCheck(tmpDir);
      assert.deepEqual(diagnostics, []);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("parses JSONL evaluation datasets and scores deterministic assertions for backant ai eval", () => {
    const tmpFile = path.join(os.tmpdir(), `backant-eval-${Date.now()}.jsonl`);
    try {
      fs.writeFileSync(
        tmpFile,
        [
          "# Anatomy regression cases",
          JSON.stringify({
            id: "humerus-1",
            prompt: "Surgical neck fracture nerve risk?",
            expect: {
              contains: ["axillary"],
              notContains: ["sciatic"],
              equals: { nerve: "axillary", roots: ["C5", "C6"] },
            },
          }),
        ].join("\n"),
        "utf8"
      );

      const cases = parseEvalDatasetFile(tmpFile);
      assert.equal(cases.length, 1);
      assert.equal(cases[0]?.id, "humerus-1");

      const passErrs = evaluateDeterministicAssertions(
        cases[0]?.expect,
        "The axillary nerve is at risk.",
        { nerve: "axillary", roots: ["C5", "C6"] }
      );
      assert.deepEqual(passErrs, []);

      const failErrs = evaluateDeterministicAssertions(
        cases[0]?.expect,
        "The sciatic nerve is damaged.",
        { nerve: "radial", roots: ["C5"] }
      );
      assert.equal(failErrs.length, 4);
    } finally {
      fs.rmSync(tmpFile, { force: true });
    }
  });
});
