import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { analyzeSnapshot, selectArchitecture } from "../src/exporter/analyzer.js";
import { compileStandaloneFiles } from "../src/exporter/compiler.js";
import { generateProjectTypes, runProjectTypeCheck } from "../src/lib/typegen.js";
import { emitAiService } from "../src/exporter/emitters/ai.js";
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

  it("exports working Amazon Polly, Google Cloud TTS, and ElevenLabs speech", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "backant-ai-speech-"));
    const savedFetch = globalThis.fetch;
    const savedEnv = { ...process.env };
    try {
      fs.writeFileSync(path.join(tmpDir, "package.json"), '{"type":"module"}');
      for (const file of emitAiService({ services: ["ai"] } as any)) {
        const { outputText, diagnostics } = ts.transpileModule(file.content, {
          reportDiagnostics: true,
          compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
        });
        assert.deepEqual(diagnostics, [], file.path);
        fs.writeFileSync(path.join(tmpDir, path.basename(file.path).replace(/\.ts$/, ".js")), outputText);
      }
      const { createAiService } = await import(pathToFileURL(path.join(tmpDir, "ai.js")).href);
      const requests: Array<{ url: string; headers: any; body: any }> = [];
      globalThis.fetch = (async (url: any, init: any) => {
        requests.push({ url: String(url), headers: init.headers, body: JSON.parse(init.body) });
        if (String(url).includes("texttospeech.googleapis.com")) {
          return new Response(JSON.stringify({ audioContent: Buffer.alloc(48000).toString("base64") }));
        }
        return new Response(new Uint8Array(32000));
      }) as any;
      Object.assign(process.env, {
        POLLY_ACCESS_KEY_ID: "AKIDEXAMPLE",
        POLLY_SECRET_ACCESS_KEY: "secret",
        ELEVENLABS_API_KEY: "xi-key",
        GOOGLE_TTS_API_KEY: "g-key",
      });
      delete process.env.POLLY_REGION;
      const ai = createAiService({ create: async () => ({ id: "asset-1" }) });

      const text = "Bu bir deneme cümlesidir. ".repeat(150).trim();
      const polly = await ai.speech({ model: "polly/neural", voice: "Burcu", text });
      assert.equal(requests.length, 2);
      assert.equal(requests[0]!.url, "https://polly.eu-central-1.amazonaws.com/v1/speech");
      assert.match(requests[0]!.headers.Authorization, /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\//);
      assert.ok(requests.every((r) => r.body.Text.length <= 3000 && r.body.VoiceId === "Burcu"));
      assert.equal(requests.map((r) => r.body.Text).join(" "), text);
      assert.equal(polly.durationSec, 2.08);
      assert.ok(Math.abs(polly.usage.costUsd - (text.length / 1e6) * 16) < 1e-9);

      requests.length = 0;
      const turkish = "Şu ığdır üzümü çok güzelmiş, öğün için ağır değil. ".repeat(150).trim();
      const google = await ai.speech({ model: "google-tts/chirp3-hd", voice: "Kore", language: "tr", text: turkish });
      assert.equal(requests[0]!.url, "https://texttospeech.googleapis.com/v1/text:synthesize");
      assert.equal(requests[0]!.headers["x-goog-api-key"], "g-key");
      assert.deepEqual(requests[0]!.body.voice, { languageCode: "tr-TR", name: "tr-TR-Chirp3-HD-Kore" });
      assert.ok(requests.length > 1 && requests.every((r) => Buffer.byteLength(r.body.input.text, "utf8") <= 5000));
      assert.equal(requests.map((r) => r.body.input.text).join(" "), turkish);
      assert.ok(Math.abs(google.usage.costUsd - (turkish.length / 1e6) * 30) < 1e-9);
      await assert.rejects(ai.generateText({ model: "google-tts/wavenet", prompt: "x" }), /only supports ai\.speech/);

      requests.length = 0;
      await ai.speech({ model: ["elevenlabs/eleven_flash_v2_5"], voice: "Kore", text: "Merhaba" });
      assert.match(requests[0]!.url, /^https:\/\/api\.elevenlabs\.io\/v1\/text-to-speech\/21m00Tcm4TlvDq8ikWAM\?output_format=pcm_24000$/);
      assert.equal(requests[0]!.headers["xi-api-key"], "xi-key");
    } finally {
      globalThis.fetch = savedFetch;
      process.env = savedEnv;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("exports OpenRouter reasoning.effort mapping with mandatory-reasoning downgrade", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "backant-ai-reasoning-"));
    const savedFetch = globalThis.fetch;
    const savedEnv = { ...process.env };
    try {
      fs.writeFileSync(path.join(tmpDir, "package.json"), '{"type":"module"}');
      for (const file of emitAiService({ services: ["ai"] } as any)) {
        const { outputText, diagnostics } = ts.transpileModule(file.content, {
          reportDiagnostics: true,
          compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
        });
        assert.deepEqual(diagnostics, [], file.path);
        fs.writeFileSync(path.join(tmpDir, path.basename(file.path).replace(/\.ts$/, ".js")), outputText);
      }
      const { createAiService } = await import(pathToFileURL(path.join(tmpDir, "ai.js")).href);
      const bodies: any[] = [];
      globalThis.fetch = (async (_url: any, init: any) => {
        const body = JSON.parse(init.body);
        bodies.push(body);
        if (body.reasoning?.effort === "none") {
          return new Response("Reasoning is mandatory and cannot be disabled", { status: 400 });
        }
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: "ok" } }],
            usage: { prompt_tokens: 1, completion_tokens: 1 },
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }) as any;
      process.env.OPENROUTER_API_KEY = "or-key";
      const ai = createAiService();
      const out = await ai.generateText({
        model: "openrouter/minimax/minimax-m3.1-flash",
        prompt: "hi",
        thinking: "none",
      });
      assert.equal(out.text, "ok");
      assert.deepEqual(
        bodies.map((b) => b.reasoning),
        [{ effort: "none" }, { effort: "minimal" }]
      );
    } finally {
      globalThis.fetch = savedFetch;
      process.env = savedEnv;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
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
