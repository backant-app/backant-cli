import type { ExportArchitecture, GeneratedFile } from "../types.js";
import { GOOGLE_TTS_LIB_SOURCE } from "./ai-google-tts.js";
import { POLLY_LIB_SOURCE } from "./ai-polly.js";

/**
 * Emits `src/lib/ai.ts` and its speech provider files when a project uses `ctx.services.ai.*`.
 * Pure Node 20 + Web Fetch + S3/R2 Storage adapter with zero proprietary dependencies.
 */
export function emitAiService(arch: ExportArchitecture): GeneratedFile[] {
  if (!arch.services.includes("ai")) {
    return [];
  }

  return [
    { path: "src/lib/google-tts.ts", content: GOOGLE_TTS_LIB_SOURCE },
    { path: "src/lib/polly.ts", content: POLLY_LIB_SOURCE },
    {
      path: "src/lib/ai.ts",
      content: `import crypto from "node:crypto";
import { synthesizeGoogleTts } from "./google-tts.js";
import { synthesizePolly } from "./polly.js";

export interface AIUsage {
  provider: string;
  modelUsed: string;
  fallbackFrom?: string;
  promptTokens: number;
  cachedTokens: number;
  thinkingTokens: number;
  completionTokens: number;
  totalTokens: number;
  characters?: number;
  audioSeconds?: number;
  cacheHit: boolean;
  costUsd: number;
  latencyMs: number;
}

interface PricingSpec {
  inUsd: number;
  cachedUsd: number;
  outUsd: number;
  ttsCharUsd?: number;
  ttsSecUsd?: number;
}

const PRICING: Record<string, PricingSpec> = {
  "gemini-2.5-flash": { inUsd: 0.30, cachedUsd: 0.03, outUsd: 2.50 },
  "gemini-2.5-flash-lite": { inUsd: 0.10, cachedUsd: 0.01, outUsd: 0.40 },
  "gemini-2.5-pro": { inUsd: 1.25, cachedUsd: 0.125, outUsd: 10.0 },
  "gemini-2.5-flash-tts": { inUsd: 0.50, cachedUsd: 0.05, outUsd: 10.0, ttsSecUsd: 0.00032 },
  "gpt-4.1": { inUsd: 2.0, cachedUsd: 0.50, outUsd: 8.0 },
  "gpt-4.1-mini": { inUsd: 0.40, cachedUsd: 0.10, outUsd: 1.60 },
  "gpt-4o": { inUsd: 2.50, cachedUsd: 1.25, outUsd: 10.0 },
  "gpt-4o-mini": { inUsd: 0.15, cachedUsd: 0.075, outUsd: 0.60 },
  "gpt-4o-mini-tts": { inUsd: 0.60, cachedUsd: 0.30, outUsd: 12.0, ttsCharUsd: 15.0 },
  "tts-1": { inUsd: 0, cachedUsd: 0, outUsd: 0, ttsCharUsd: 15.0 },
  "polly/standard": { inUsd: 0, cachedUsd: 0, outUsd: 0, ttsCharUsd: 4.0 },
  "polly/neural": { inUsd: 0, cachedUsd: 0, outUsd: 0, ttsCharUsd: 16.0 },
  "polly/generative": { inUsd: 0, cachedUsd: 0, outUsd: 0, ttsCharUsd: 30.0 },
  "polly/long-form": { inUsd: 0, cachedUsd: 0, outUsd: 0, ttsCharUsd: 100.0 },
  "google-tts/standard": { inUsd: 0, cachedUsd: 0, outUsd: 0, ttsCharUsd: 4.0 },
  "google-tts/wavenet": { inUsd: 0, cachedUsd: 0, outUsd: 0, ttsCharUsd: 4.0 },
  "google-tts/neural2": { inUsd: 0, cachedUsd: 0, outUsd: 0, ttsCharUsd: 16.0 },
  "google-tts/chirp3-hd": { inUsd: 0, cachedUsd: 0, outUsd: 0, ttsCharUsd: 30.0 },
  "google-tts/studio": { inUsd: 0, cachedUsd: 0, outUsd: 0, ttsCharUsd: 160.0 },
  "eleven_flash_v2_5": { inUsd: 0, cachedUsd: 0, outUsd: 0, ttsCharUsd: 100.0 },
  "eleven_multilingual_v2": { inUsd: 0, cachedUsd: 0, outUsd: 0, ttsCharUsd: 200.0 },
  "whisper-1": { inUsd: 0, cachedUsd: 0, outUsd: 0, ttsSecUsd: 0.006 / 60 },
  "gpt-4o-mini-transcribe": { inUsd: 1.25, cachedUsd: 1.25, outUsd: 5.0, ttsSecUsd: 0.003 / 60 },
  "gpt-4o-transcribe": { inUsd: 2.50, cachedUsd: 2.50, outUsd: 10.0, ttsSecUsd: 0.006 / 60 },
  "whisper-large-v3-turbo": { inUsd: 0, cachedUsd: 0, outUsd: 0, ttsSecUsd: 0.04 / 3600 },
  "whisper-large-v3": { inUsd: 0, cachedUsd: 0, outUsd: 0, ttsSecUsd: 0.111 / 3600 },
  "claude-sonnet-4": { inUsd: 3.0, cachedUsd: 0.30, outUsd: 15.0 },
  "claude-3-5-haiku": { inUsd: 0.80, cachedUsd: 0.08, outUsd: 4.0 },
  "qwen3-flash": { inUsd: 0.08, cachedUsd: 0.02, outUsd: 0.32 },
  "qwen-plus": { inUsd: 0.40, cachedUsd: 0.10, outUsd: 1.20 },
  "deepseek-chat": { inUsd: 0.27, cachedUsd: 0.07, outUsd: 1.10 },
  "text-embedding-3-small": { inUsd: 0.02, cachedUsd: 0.02, outUsd: 0 },
  "text-embedding-004": { inUsd: 0.025, cachedUsd: 0.025, outUsd: 0 },
};

const geminiCacheHandles = new Map<string, { name: string; expiresAt: number }>();

function parseTarget(spec: string): { provider: string; model: string; canonicalId: string } {
  const trimmed = spec.trim();
  const idx = trimmed.indexOf("/");
  if (idx < 0) {
    const lower = trimmed.toLowerCase();
    const provider = lower.startsWith("gemini")
      ? "gemini"
      : lower.startsWith("claude")
      ? "anthropic"
      : lower.startsWith("whisper-large-v3") || lower.startsWith("distil-whisper")
      ? "groq"
      : lower.startsWith("qwen")
      ? "qwen"
      : lower.startsWith("deepseek")
      ? "deepseek"
      : lower.startsWith("eleven_")
      ? "elevenlabs"
      : "openai";
    return { provider, model: trimmed, canonicalId: \`\${provider}/\${trimmed}\` };
  }
  const prefix = trimmed.slice(0, idx).toLowerCase();
  const rest = trimmed.slice(idx + 1);
  const aliases: Record<string, string> = { google: "gemini", dashscope: "qwen", claude: "anthropic" };
  const known = new Set(["gemini", "openai", "anthropic", "groq", "qwen", "deepseek", "openrouter", "elevenlabs", "polly", "google-tts"]);
  const provider = known.has(prefix) ? prefix : aliases[prefix] || "openrouter";
  const model = known.has(prefix) || aliases[prefix] ? rest : trimmed;
  return { provider, model, canonicalId: \`\${provider}/\${model}\` };
}

/** Providers without a text API; their credentials are read in their own src/lib file. */
const SPEECH_ONLY_PROVIDERS = new Set(["polly", "google-tts"]);

function resolveCred(provider: string): { apiKey: string; baseURL: string } {
  const envMap: Record<string, { keys: string[]; base: string; baseKey: string }> = {
    gemini: { keys: ["GEMINI_API_KEY", "GOOGLE_API_KEY"], base: "https://generativelanguage.googleapis.com/v1beta", baseKey: "GEMINI_BASE_URL" },
    openai: { keys: ["OPENAI_API_KEY"], base: "https://api.openai.com/v1", baseKey: "OPENAI_BASE_URL" },
    anthropic: { keys: ["ANTHROPIC_API_KEY"], base: "https://api.anthropic.com/v1", baseKey: "ANTHROPIC_BASE_URL" },
    groq: { keys: ["GROQ_API_KEY"], base: "https://api.groq.com/openai/v1", baseKey: "GROQ_BASE_URL" },
    qwen: { keys: ["DASHSCOPE_API_KEY", "QWEN_API_KEY"], base: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1", baseKey: "DASHSCOPE_BASE_URL" },
    deepseek: { keys: ["DEEPSEEK_API_KEY"], base: "https://api.deepseek.com/v1", baseKey: "DEEPSEEK_BASE_URL" },
    openrouter: { keys: ["OPENROUTER_API_KEY"], base: "https://openrouter.ai/api/v1", baseKey: "OPENROUTER_BASE_URL" },
    elevenlabs: { keys: ["ELEVENLABS_API_KEY"], base: "https://api.elevenlabs.io/v1", baseKey: "ELEVENLABS_BASE_URL" },
  };
  if (SPEECH_ONLY_PROVIDERS.has(provider)) throw new Error(\`\${provider}/* only supports ai.speech\`);
  const cfg = envMap[provider] || envMap.openai;
  const apiKey = cfg.keys.map((k) => process.env[k]?.trim()).find(Boolean) || "";
  if (!apiKey) {
    throw new Error(\`Missing API key for provider "\${provider}" (expected \${cfg.keys[0]})\`);
  }
  const baseURL = (process.env[cfg.baseKey]?.trim() || cfg.base).replace(/\\/+$/, "");
  return { apiKey, baseURL };
}

function computeCostUsd(
  canonicalId: string,
  promptTokens: number,
  cachedTokens: number,
  thinkingTokens: number,
  completionTokens: number,
  chars = 0,
  audioSec = 0
): number {
  const bare = canonicalId.split("/").pop()?.toLowerCase() || "";
  let spec = PRICING[canonicalId.toLowerCase()] || PRICING[bare];
  if (!spec) {
    const key = Object.keys(PRICING).find((k) => bare.startsWith(k) || bare.includes(k));
    spec = key ? PRICING[key] : { inUsd: 0.5, cachedUsd: 0.125, outUsd: 2.0 };
  }
  const uncached = Math.max(0, promptTokens - cachedTokens);
  let cost =
    (uncached / 1e6) * spec.inUsd +
    (cachedTokens / 1e6) * spec.cachedUsd +
    ((completionTokens + thinkingTokens) / 1e6) * spec.outUsd;
  if (promptTokens === 0 && completionTokens === 0) {
    if (spec.ttsSecUsd && audioSec) cost += audioSec * spec.ttsSecUsd;
    else if (spec.ttsCharUsd && chars) cost += (chars / 1e6) * spec.ttsCharUsd;
  }
  return Math.round(cost * 1e9) / 1e9;
}

function extractJson(rawText: string): { ok: boolean; value?: any; error?: string } {
  const t = String(rawText || "").trim();
  if (!t) return { ok: false, error: "Empty response" };
  try { return { ok: true, value: JSON.parse(t) }; } catch {}
  const fence = t.match(/\`\`\`(?:json)?\\s*([\\s\\S]*?)\`\`\`/i);
  if (fence?.[1]) {
    try { return { ok: true, value: JSON.parse(fence[1].trim()) }; } catch {}
  }
  const objIdx = t.indexOf("{");
  const arrIdx = t.indexOf("[");
  const start = objIdx >= 0 && arrIdx >= 0 ? Math.min(objIdx, arrIdx) : Math.max(objIdx, arrIdx);
  if (start >= 0) {
    const close = t[start] === "{" ? "}" : "]";
    const end = t.lastIndexOf(close);
    if (end > start) {
      try { return { ok: true, value: JSON.parse(t.slice(start, end + 1)) }; } catch (e: any) {
        return { ok: false, error: e?.message || "Invalid JSON" };
      }
    }
  }
  return { ok: false, error: "No valid JSON object found" };
}

function validateSchema(val: any, schema: any, path = "$"): string[] {
  if (!schema || typeof schema !== "object") return [];
  const errs: string[] = [];
  if (Array.isArray(schema.enum) && !schema.enum.includes(val)) {
    errs.push(\`\${path}: value not in enum\`);
    return errs;
  }
  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    const ok = types.some((tp: string) =>
      tp === "string" ? typeof val === "string" :
      tp === "number" ? typeof val === "number" && Number.isFinite(val) :
      tp === "integer" ? typeof val === "number" && Number.isInteger(val) :
      tp === "boolean" ? typeof val === "boolean" :
      tp === "null" ? val === null :
      tp === "array" ? Array.isArray(val) :
      tp === "object" ? typeof val === "object" && val !== null && !Array.isArray(val) : true
    );
    if (!ok) {
      errs.push(\`\${path}: expected \${types.join("|")}\`);
      return errs;
    }
  }
  if (Array.isArray(val) && schema.items) {
    val.forEach((item, i) => errs.push(...validateSchema(item, schema.items, \`\${path}[\${i}]\`)));
  } else if (val && typeof val === "object" && !Array.isArray(val)) {
    if (Array.isArray(schema.required)) {
      for (const req of schema.required) {
        if (!(req in val)) errs.push(\`\${path}.\${req}: missing required property\`);
      }
    }
    if (schema.properties) {
      for (const [k, ps] of Object.entries(schema.properties)) {
        if (k in val && val[k] !== undefined) errs.push(...validateSchema(val[k], ps, \`\${path}.\${k}\`));
      }
    }
  }
  return errs;
}

function applyCosineFadePcm16(pcm: Buffer, fadeMs = 20, sr = 24000): Buffer {
  const len = pcm.byteLength - (pcm.byteLength % 2);
  if (len <= 4 || fadeMs <= 0) return pcm.subarray(0, len);
  const out = Buffer.from(pcm.subarray(0, len));
  const samples = len / 2;
  const fadeSamples = Math.min(Math.floor(samples / 4), Math.max(1, Math.round((fadeMs / 1000) * sr)));
  for (let i = 0; i < fadeSamples; i++) {
    const g = 0.5 * (1 - Math.cos((Math.PI * i) / fadeSamples));
    out.writeInt16LE(Math.round(out.readInt16LE(i * 2) * g), i * 2);
    const endOff = (samples - 1 - i) * 2;
    out.writeInt16LE(Math.round(out.readInt16LE(endOff) * g), endOff);
  }
  return out;
}

/** Voices of other providers, which a fallback chain can carry over to ElevenLabs or Amazon Polly. */
const GEMINI_AND_OPENAI_VOICES = new Set(["alloy", "ash", "ballad", "coral", "echo", "fable", "onyx", "nova", "sage", "shimmer", "verse", "zephyr", "puck", "charon", "kore", "fenrir", "leda", "orus", "aoede", "callirrhoe", "autonoe", "enceladus", "iapetus", "umbriel", "algieba", "despina", "erinome", "algenib", "rasalgethi", "laomedeia", "achernar", "alnilam", "schedar", "gacrux", "pulcherrima", "achird", "zubenelgenubi", "vindemiatrix", "sadachbia", "sadaltager", "sulafat"]);

function isElevenLabsVoiceId(voice: string): boolean {
  return /^[a-zA-Z0-9]{16,}$/.test(voice);
}

function wrapWavPcm16(pcm: Buffer, sr = 24000): Buffer {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0);
  h.writeUInt32LE(36 + pcm.byteLength, 4);
  h.write("WAVEfmt ", 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(sr, 24);
  h.writeUInt32LE(sr * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36);
  h.writeUInt32LE(pcm.byteLength, 40);
  return Buffer.concat([h, pcm]);
}

export function createAiService(
  assets?: {
    getBuffer?: (assetId: string) => Promise<{ buffer: Buffer; mimeType?: string; filename?: string }>;
    create?: (opts: { buffer: Buffer; filename: string; mimeType?: string }) => Promise<{ id: string; size?: number }>;
  },
  streams?: {
    publish?: (channelId: string, event: Record<string, unknown>, opts?: { ttlSeconds?: number }) => Promise<any>;
    complete?: (channelId: string, data?: Record<string, unknown>, opts?: { ttlSeconds?: number }) => Promise<any>;
    fail?: (channelId: string, error: string, opts?: { ttlSeconds?: number }) => Promise<any>;
  }
) {
  async function hydrateMessages(input: any): Promise<any[]> {
    const raw: any[] = [];
    if (input.system) raw.push({ role: "system", content: input.system });
    if (Array.isArray(input.messages)) raw.push(...input.messages);
    if (input.prompt) raw.push({ role: "user", content: input.prompt });
    const out: any[] = [];
    for (const m of raw) {
      if (!Array.isArray(m.content)) {
        out.push(m);
        continue;
      }
      const parts: any[] = [];
      for (const p of m.content) {
        if ((p.type === "image" || p.type === "file" || p.type === "audio") && p.assetId) {
          if (!assets?.getBuffer) throw new Error("Storage adapter required to resolve multimodal assetId");
          const loaded = await assets.getBuffer(p.assetId);
          const buf = Buffer.isBuffer(loaded.buffer) ? loaded.buffer : Buffer.from(loaded.buffer);
          parts.push({ ...p, base64: buf.toString("base64"), mimeType: p.mimeType || loaded.mimeType || "application/octet-stream" });
        } else {
          parts.push(p);
        }
      }
      out.push({ ...m, content: parts });
    }
    return out;
  }

  async function callSingleProvider(target: ReturnType<typeof parseTarget>, msgs: any[], opts: any) {
    const { apiKey, baseURL } = resolveCred(target.provider);
    if (target.provider === "gemini") {
      const sys = msgs.filter((m) => m.role === "system").map((m) => typeof m.content === "string" ? m.content : "").join("\\n\\n");
      const contents: Array<{ role: "user" | "model"; parts: any[] }> = [];
      for (const m of msgs.filter((x) => x.role !== "system")) {
        const gRole: "user" | "model" = m.role === "assistant" ? "model" : "user";
        const gParts =
          m.role === "tool" && typeof m.content === "string"
            ? [{ functionResponse: { ...(m.toolCallId ? { id: m.toolCallId } : {}), name: m.name || "tool", response: { result: m.content } } }]
            : typeof m.content === "string"
            ? [{ text: m.content }]
            : m.content.map((p: any) =>
                p.type === "text"
                  ? { text: p.text }
                  : p.type === "tool-call"
                  ? {
                      functionCall: { ...(p.toolCallId ? { id: p.toolCallId } : {}), name: p.toolName, args: p.args || {} },
                      ...(p.thoughtSignature ? { thoughtSignature: p.thoughtSignature } : {}),
                    }
                  : p.type === "tool-result"
                  ? {
                      functionResponse: {
                        ...(p.toolCallId ? { id: p.toolCallId } : {}),
                        name: p.toolName,
                        response: p.result && typeof p.result === "object" && !Array.isArray(p.result) ? p.result : { result: p.result },
                      },
                    }
                  : { inlineData: { mimeType: p.mimeType, data: p.base64 } }
              );
        const prev = contents[contents.length - 1];
        if (prev && prev.role === gRole) prev.parts.push(...gParts);
        else contents.push({ role: gRole, parts: gParts });
      }

      let cachedName: string | undefined;
      let activeContents = contents;
      if (opts.cache?.key) {
        const prefix = { sys, prefix: contents.slice(0, -1) };
        const serialized = JSON.stringify(prefix);
        if (serialized.length >= 3600) {
          const ck = \`\${target.model}:\${opts.cache.key}:\${crypto.createHash("sha256").update(serialized).digest("hex").slice(0, 16)}\`;
          const hit = geminiCacheHandles.get(ck);
          if (hit && hit.expiresAt > Date.now() + 15000) {
            cachedName = hit.name;
            activeContents = contents.length > 1 ? contents.slice(-1) : contents;
          } else {
            const ttl = Math.max(60, opts.cache.ttlSeconds || 3600);
            const cRes = await fetch(\`\${baseURL}/cachedContents\`, {
              method: "POST",
              headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
              body: JSON.stringify({
                model: \`models/\${target.model}\`,
                ...(sys ? { systemInstruction: { parts: [{ text: sys }] } } : {}),
                ...(contents.length > 1 ? { contents: contents.slice(0, -1) } : {}),
                ttl: \`\${ttl}s\`,
              }),
              signal: opts.signal,
            }).catch(() => null);
            if (cRes?.ok) {
              const cj = (await cRes.json()) as any;
              if (cj?.name) {
                geminiCacheHandles.set(ck, { name: cj.name, expiresAt: Date.now() + ttl * 1000 });
                cachedName = cj.name;
                activeContents = contents.length > 1 ? contents.slice(-1) : contents;
              }
            }
          }
        }
      }

      const generationConfig: Record<string, any> = {};
      if (opts.temperature !== undefined) generationConfig.temperature = opts.temperature;
      if (opts.maxTokens !== undefined) generationConfig.maxOutputTokens = opts.maxTokens;
      if (opts.thinking && (target.model.includes("2.5") || target.model.includes("3"))) {
        const budgetMap: Record<string, number> = { none: 0, minimal: 256, low: 1024, medium: 4096, high: 16384 };
        const thinkingBudget = budgetMap[opts.thinking];
        if (thinkingBudget !== undefined) {
          generationConfig.thinkingConfig = {
            thinkingBudget,
            ...(thinkingBudget > 0 ? { includeThoughts: true } : {}),
          };
        }
      }
      if (opts.schema) {
        generationConfig.responseMimeType = "application/json";
      }

      const geminiTools = Array.isArray(opts.tools) && opts.tools.length > 0
        ? [{ functionDeclarations: opts.tools.map((t: any) => ({ name: t.name, description: t.description || "", parameters: t.parameters })) }]
        : undefined;

      const res = await fetch(\`\${baseURL}/models/\${encodeURIComponent(target.model)}:generateContent\`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify({
          contents: activeContents,
          ...(cachedName ? { cachedContent: cachedName } : sys ? { systemInstruction: { parts: [{ text: sys }] } } : {}),
          ...(geminiTools && !cachedName ? { tools: geminiTools } : {}),
          generationConfig,
        }),
        signal: opts.signal,
      });
      if (!res.ok) throw new Error(\`Gemini error (\${res.status}): \${await res.text()}\`);
      const data = (await res.json()) as any;
      const parts = data?.candidates?.[0]?.content?.parts || [];
      const text = parts.filter((p: any) => !p.thought && p.text).map((p: any) => p.text).join("");
      const toolCalls = parts
        .map((p: any, idx: number) =>
          p?.functionCall && typeof p.functionCall.name === "string"
            ? {
                toolCallId: p.functionCall.id || \`call_\${idx}_\${p.functionCall.name}\`,
                toolName: p.functionCall.name,
                args: p.functionCall.args || {},
                ...(typeof p.thoughtSignature === "string" && p.thoughtSignature ? { thoughtSignature: p.thoughtSignature } : {}),
              }
            : null
        )
        .filter(Boolean);
      const u = data?.usageMetadata || {};
      return {
        text,
        toolCalls,
        finishReason: toolCalls.length > 0 ? ("tool-calls" as const) : ("stop" as const),
        promptTokens: Number(u.promptTokenCount || 0),
        cachedTokens: Number(u.cachedContentTokenCount || 0),
        thinkingTokens: Number(u.thoughtsTokenCount || 0),
        completionTokens: Number(u.candidatesTokenCount || 0),
        cacheHit: Number(u.cachedContentTokenCount || 0) > 0 || Boolean(cachedName),
      };
    }

    if (target.provider === "anthropic") {
      const sysBlocks = msgs.filter((m) => m.role === "system").map((m) => ({
        type: "text",
        text: typeof m.content === "string" ? m.content : "",
        ...(opts.cache?.key ? { cache_control: { type: "ephemeral" } } : {}),
      }));
      const aMsgs = msgs.filter((m) => m.role !== "system").map((m) => ({
        role: m.role === "assistant" ? "assistant" : "user",
        content: typeof m.content === "string"
          ? [{ type: "text", text: m.content }]
          : m.content.map((p: any) =>
              p.type === "text"
                ? { type: "text", text: p.text }
                : { type: p.mimeType?.includes("pdf") ? "document" : "image", source: { type: "base64", media_type: p.mimeType, data: p.base64 } }
            ),
      }));
      if (opts.schema) {
        sysBlocks.push({ type: "text", text: \`Return ONLY valid JSON matching schema: \${JSON.stringify(opts.schema)}\` });
      }
      const maxTokens = opts.maxTokens ?? 4096;
      const anthropicThinkingRaw =
        opts.thinking === "low" ? 1024 : opts.thinking === "medium" ? 4096 : opts.thinking === "high" ? 8192 : undefined;
      const anthropicThinkingBudget =
        anthropicThinkingRaw && maxTokens > 1200 ? Math.min(anthropicThinkingRaw, maxTokens - 256) : undefined;
      const res = await fetch(\`\${baseURL}/messages\`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
        body: JSON.stringify({
          model: target.model,
          max_tokens: maxTokens,
          ...(sysBlocks.length > 0 ? { system: sysBlocks } : {}),
          messages: aMsgs,
          ...(anthropicThinkingBudget
            ? { thinking: { type: "enabled", budget_tokens: anthropicThinkingBudget } }
            : opts.temperature !== undefined
            ? { temperature: opts.temperature }
            : {}),
        }),
        signal: opts.signal,
      });
      if (!res.ok) throw new Error(\`Anthropic error (\${res.status}): \${await res.text()}\`);
      const data = (await res.json()) as any;
      const text = (data.content || []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("");
      const u = data.usage || {};
      const cached = Number(u.cache_read_input_tokens || 0);
      const prompt = Number(u.input_tokens || 0) + Number(u.cache_creation_input_tokens || 0) + cached;
      return {
        text,
        toolCalls: [],
        finishReason: "stop" as const,
        promptTokens: prompt,
        cachedTokens: cached,
        thinkingTokens: 0,
        completionTokens: Number(u.output_tokens || 0),
        cacheHit: cached > 0,
      };
    }

    // OpenAI / Qwen / DeepSeek / OpenRouter
    const oaMsgs = msgs.map((m) => ({
      role: m.role,
      content: typeof m.content === "string"
        ? m.content
        : m.content.map((p: any) =>
            p.type === "text"
              ? { type: "text", text: p.text }
              : { type: "image_url", image_url: { url: p.url || \`data:\${p.mimeType};base64,\${p.base64}\` } }
          ),
    }));
    if (opts.schema) {
      oaMsgs.unshift({ role: "system", content: \`Respond strictly with valid JSON matching schema: \${JSON.stringify(opts.schema)}\` });
    }
    const isOpenAIReasoning =
      target.model.startsWith("o1") ||
      target.model.startsWith("o3") ||
      target.model.startsWith("o4") ||
      target.model.startsWith("gpt-5");
    const isOSeries = target.model.startsWith("o1") || target.model.startsWith("o3") || target.model.startsWith("o4");
    const isReasoningRejection = (txt: string) =>
      /reasoning|thinking|mandatory|cannot be disabled|not support.*\\b(none|minimal)\\b|invalid.*\\b(effort|none|minimal)\\b/i.test(txt);
    let currentEffort: string | undefined =
      target.provider === "openrouter"
        ? opts.thinking
        : isOpenAIReasoning && opts.thinking
        ? isOSeries && (opts.thinking === "none" || opts.thinking === "minimal")
          ? "low"
          : opts.thinking
        : undefined;
    let res: Response;
    let errText = "";
    while (true) {
      const reqBody: Record<string, any> = {
        model: target.model,
        messages: oaMsgs,
        ...(opts.temperature !== undefined ? { temperature: opts.temperature } : {}),
        ...(opts.maxTokens !== undefined ? { max_tokens: opts.maxTokens } : {}),
        ...(opts.schema ? { response_format: { type: "json_object" } } : {}),
      };
      if (target.provider === "qwen" && opts.thinking !== undefined) {
        reqBody.enable_thinking = opts.thinking !== "none";
      } else if (target.provider === "openrouter" && currentEffort) {
        reqBody.reasoning = { effort: currentEffort };
      } else if (isOpenAIReasoning && currentEffort) {
        reqBody.reasoning_effort = currentEffort;
      }
      res = await fetch(\`\${baseURL}/chat/completions\`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: \`Bearer \${apiKey}\` },
        body: JSON.stringify(reqBody),
        signal: opts.signal,
      });
      if (res.ok) break;
      errText = await res.text().catch(() => "");
      const nextEffort = currentEffort === "none" ? "minimal" : currentEffort === "minimal" ? "low" : undefined;
      if (res.status === 400 && nextEffort && isReasoningRejection(errText)) {
        currentEffort = nextEffort;
        continue;
      }
      break;
    }
    if (!res.ok) throw new Error(\`\${target.provider} error (\${res.status}): \${errText}\`);
    const data = (await res.json()) as any;
    const text = data?.choices?.[0]?.message?.content || "";
    const u = data?.usage || {};
    const cached = Number(u?.prompt_tokens_details?.cached_tokens || 0);
    const thinking = Number(u?.completion_tokens_details?.reasoning_tokens || 0);
    return {
      text,
      toolCalls: [],
      finishReason: "stop" as const,
      promptTokens: Number(u.prompt_tokens || 0),
      cachedTokens: cached,
      thinkingTokens: thinking,
      completionTokens: Math.max(0, Number(u.completion_tokens || 0) - thinking),
      cacheHit: cached > 0,
    };
  }

  return {
    async generateText(input: any) {
      const started = Date.now();
      const targets = (Array.isArray(input.model) ? input.model : [input.model || "gemini/gemini-2.5-flash"]).map(parseTarget);
      const msgs = await hydrateMessages(input);
      let lastErr: any;
      for (let i = 0; i < targets.length; i++) {
        try {
          const r = await callSingleProvider(targets[i], msgs, input);
          const latencyMs = Date.now() - started;
          const totalTokens = r.promptTokens + r.thinkingTokens + r.completionTokens;
          return {
            text: r.text,
            toolCalls: r.toolCalls,
            finishReason: r.finishReason,
            usage: {
              provider: targets[i].provider,
              modelUsed: targets[i].canonicalId,
              ...(i > 0 ? { fallbackFrom: targets[0].canonicalId } : {}),
              promptTokens: r.promptTokens,
              cachedTokens: r.cachedTokens,
              thinkingTokens: r.thinkingTokens,
              completionTokens: r.completionTokens,
              totalTokens,
              cacheHit: r.cacheHit,
              costUsd: computeCostUsd(targets[i].canonicalId, r.promptTokens, r.cachedTokens, r.thinkingTokens, r.completionTokens),
              latencyMs,
            } satisfies AIUsage,
          };
        } catch (err) {
          lastErr = err;
          if (i === targets.length - 1) throw err;
        }
      }
      throw lastErr;
    },

    async generateObject(input: any) {
      const started = Date.now();
      const targets = (Array.isArray(input.model) ? input.model : [input.model || "gemini/gemini-2.5-flash"]).map(parseTarget);
      const msgs = await hydrateMessages(input);
      let lastErr: any;
      for (let i = 0; i < targets.length; i++) {
        try {
          let r = await callSingleProvider(targets[i], msgs, input);
          let repairAttempted = false;
          let parsed = extractJson(r.text);
          let errs = parsed.ok ? validateSchema(parsed.value, input.schema) : [parsed.error || "Invalid JSON"];
          if (errs.length > 0 && input.autoRepair !== false) {
            repairAttempted = true;
            const rep = await callSingleProvider(
              targets[i],
              [...msgs, { role: "assistant", content: r.text }, { role: "user", content: \`Fix JSON schema errors: \${errs.join("; ")}. Return ONLY JSON.\` }],
              { ...input, temperature: 0 }
            );
            r = {
              ...rep,
              promptTokens: r.promptTokens + rep.promptTokens,
              cachedTokens: r.cachedTokens + rep.cachedTokens,
              thinkingTokens: r.thinkingTokens + rep.thinkingTokens,
              completionTokens: r.completionTokens + rep.completionTokens,
            };
            parsed = extractJson(r.text);
            errs = parsed.ok ? validateSchema(parsed.value, input.schema) : [parsed.error || "Invalid JSON"];
          }
          if (errs.length > 0) throw new Error(\`Schema validation failed: \${errs.join("; ")}\`);
          const latencyMs = Date.now() - started;
          const totalTokens = r.promptTokens + r.thinkingTokens + r.completionTokens;
          return {
            object: parsed.value,
            text: r.text,
            finishReason: "stop" as const,
            repairAttempted,
            usage: {
              provider: targets[i].provider,
              modelUsed: targets[i].canonicalId,
              ...(i > 0 ? { fallbackFrom: targets[0].canonicalId } : {}),
              promptTokens: r.promptTokens,
              cachedTokens: r.cachedTokens,
              thinkingTokens: r.thinkingTokens,
              completionTokens: r.completionTokens,
              totalTokens,
              cacheHit: r.cacheHit,
              costUsd: computeCostUsd(targets[i].canonicalId, r.promptTokens, r.cachedTokens, r.thinkingTokens, r.completionTokens),
              latencyMs,
            } satisfies AIUsage,
          };
        } catch (err) {
          lastErr = err;
          if (i === targets.length - 1) throw err;
        }
      }
      throw lastErr;
    },

    async streamText(input: any) {
      const encoder = new TextEncoder();
      const gen = this.generateText.bind(this);
      const chId = typeof input?.streamChannel?.channelId === "string" ? input.streamChannel.channelId.trim() : "";
      const chTtl = input?.streamChannel?.ttlSeconds;
      const chComplete = Boolean(input?.streamChannel?.completeOnDone);
      const emit = (controller: ReadableStreamDefaultController<Uint8Array>, ev: Record<string, any>) => {
        controller.enqueue(encoder.encode(\`event: \${ev.type}\\ndata: \${JSON.stringify(ev)}\\n\\n\`));
        if (chId && streams?.publish) {
          void streams.publish(chId, ev, { ttlSeconds: chTtl }).catch(() => {});
        }
      };
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          try {
            const res = await gen(input);
            if (res.text) emit(controller, { type: "text-delta", textDelta: res.text });
            for (const tc of res.toolCalls || []) {
              emit(controller, { type: "tool-call", toolCall: tc });
            }
            emit(controller, { type: "usage", usage: res.usage });
            if (chId && chComplete && streams?.complete) {
              controller.enqueue(encoder.encode(\`event: done\\ndata: \${JSON.stringify({ type: "done", finishReason: res.finishReason, usage: res.usage })}\\n\\n\`));
              void streams.complete(chId, { finishReason: res.finishReason, usage: res.usage }, { ttlSeconds: chTtl }).catch(() => {});
            } else {
              emit(controller, { type: "done", finishReason: res.finishReason, usage: res.usage });
            }
          } catch (err: any) {
            const msg = err?.message || "Stream error";
            controller.enqueue(encoder.encode(\`event: error\\ndata: \${JSON.stringify({ type: "error", error: msg })}\\n\\n\`));
            if (chId) {
              if (chComplete && streams?.fail) void streams.fail(chId, msg, { ttlSeconds: chTtl }).catch(() => {});
              else if (streams?.publish) void streams.publish(chId, { type: "error", error: msg }, { ttlSeconds: chTtl }).catch(() => {});
            }
          } finally {
            controller.close();
          }
        },
      });
      return {
        stream,
        toSSEResponse(init?: { status?: number; headers?: Record<string, string> }) {
          return new Response(stream, {
            status: init?.status ?? 200,
            headers: {
              "Content-Type": "text/event-stream; charset=utf-8",
              "Cache-Control": "no-cache, no-transform",
              Connection: "keep-alive",
              ...(init?.headers || {}),
            },
          });
        },
      };
    },

    async speech(input: any) {
      if (!assets?.create) throw new Error("Storage adapter is required for ai.speech");
      const started = Date.now();
      const targets = (Array.isArray(input.model) ? input.model : [input.model || "gemini/gemini-2.5-flash-tts"]).map(parseTarget);
      const sections: Array<{ id: string; text: string }> = Array.isArray(input.sections) && input.sections.length > 0
        ? input.sections
        : [{ id: "main", text: String(input.text || "") }];
      const fadeMs = input.stitching?.crossfadeMs ?? 20;
      const pauseMs = input.stitching?.pauseMs ?? 400;
      const pausePcm = Buffer.alloc(Math.max(0, Math.round((pauseMs / 1000) * 24000)) * 2, 0);

      let lastErr: any;
      for (let i = 0; i < targets.length; i++) {
        try {
          const target = targets[i];
          const { apiKey, baseURL } = SPEECH_ONLY_PROVIDERS.has(target.provider) ? { apiKey: "", baseURL: "" } : resolveCred(target.provider);
          const parts: Buffer[] = [];
          const sectionTimings: Array<{ id: string; startSec: number; endSec: number; durationSec: number; characters: number }> = [];
          let samples = 0;
          let chars = 0;

          for (let s = 0; s < sections.length; s++) {
            const sec = sections[s];
            chars += sec.text.length;
            const startSample = samples;
            let pcm: Buffer;
            if (target.provider === "gemini") {
              const r = await fetch(\`\${baseURL}/models/\${encodeURIComponent(target.model)}:generateContent\`, {
                method: "POST",
                headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
                body: JSON.stringify({
                  contents: [{ parts: [{ text: input.instructions ? \`\${input.instructions}\\n\\n\${sec.text}\` : sec.text }] }],
                  generationConfig: { responseModalities: ["AUDIO"], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: input.voice || "Kore" } } } },
                }),
                signal: input.signal,
              });
              if (!r.ok) throw new Error(\`Gemini TTS error (\${r.status})\`);
              const d = (await r.json()) as any;
              const b64 = d?.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data || "";
              pcm = Buffer.from(b64, "base64");
            } else if (target.provider === "polly") {
              const voice = String(input.voice || "").trim();
              pcm = await synthesizePolly({
                engine: target.model,
                text: sec.text,
                voice,
                isForeignVoice: GEMINI_AND_OPENAI_VOICES.has(voice.toLowerCase()) || isElevenLabsVoiceId(voice) || voice.includes("-"),
                language: input.language,
                speed: input.speed,
                signal: input.signal,
              });
            } else if (target.provider === "google-tts") {
              pcm = await synthesizeGoogleTts({
                engine: target.model,
                text: sec.text,
                voice: input.voice,
                language: input.language,
                speed: input.speed,
                signal: input.signal,
              });
            } else if (target.provider === "elevenlabs") {
              const voice = String(input.voice || "").trim();
              const voiceId = isElevenLabsVoiceId(voice) ? voice : "21m00Tcm4TlvDq8ikWAM";
              const r = await fetch(\`\${baseURL}/text-to-speech/\${encodeURIComponent(voiceId)}?output_format=pcm_24000\`, {
                method: "POST",
                headers: { "Content-Type": "application/json", "xi-api-key": apiKey },
                body: JSON.stringify({ text: sec.text, model_id: target.model }),
                signal: input.signal,
              });
              if (!r.ok) throw new Error(\`ElevenLabs TTS error (\${r.status})\`);
              pcm = Buffer.from(await r.arrayBuffer());
            } else {
              const r = await fetch(\`\${baseURL}/audio/speech\`, {
                method: "POST",
                headers: { "Content-Type": "application/json", Authorization: \`Bearer \${apiKey}\` },
                body: JSON.stringify({ model: target.model, input: sec.text, voice: input.voice || "coral", response_format: "pcm" }),
                signal: input.signal,
              });
              if (!r.ok) throw new Error(\`OpenAI TTS error (\${r.status})\`);
              pcm = Buffer.from(await r.arrayBuffer());
            }
            const faded = applyCosineFadePcm16(pcm, fadeMs, 24000);
            parts.push(faded);
            samples += faded.byteLength / 2;
            const startSec = Math.round((startSample / 24000) * 1000) / 1000;
            const endSec = Math.round((samples / 24000) * 1000) / 1000;
            sectionTimings.push({ id: sec.id, startSec, endSec, durationSec: Math.round((endSec - startSec) * 1000) / 1000, characters: sec.text.length });
            if (s < sections.length - 1 && pausePcm.byteLength > 0) {
              parts.push(pausePcm);
              samples += pausePcm.byteLength / 2;
            }
          }

          const wav = wrapWavPcm16(Buffer.concat(parts), 24000);
          const durationSec = Math.round((samples / 24000) * 1000) / 1000;
          const saved = await assets.create({ buffer: wav, filename: "speech.wav", mimeType: "audio/wav" });
          const latencyMs = Date.now() - started;
          return {
            assetId: saved.id,
            mimeType: "audio/wav",
            size: wav.byteLength,
            durationSec,
            sectionTimings,
            usage: {
              provider: target.provider,
              modelUsed: target.canonicalId,
              ...(i > 0 ? { fallbackFrom: targets[0].canonicalId } : {}),
              promptTokens: 0,
              cachedTokens: 0,
              thinkingTokens: 0,
              completionTokens: 0,
              totalTokens: 0,
              characters: chars,
              audioSeconds: durationSec,
              cacheHit: false,
              costUsd: computeCostUsd(target.canonicalId, 0, 0, 0, 0, chars, durationSec),
              latencyMs,
            } satisfies AIUsage,
          };
        } catch (err) {
          lastErr = err;
          if (i === targets.length - 1) throw err;
        }
      }
      throw lastErr;
    },

    async transcribe(input: any) {
      const started = Date.now();
      const src = input.audio || {};
      const assetId = (src.assetId || input.assetId || "").trim();
      let buf: Buffer;
      let mimeType = (src.mimeType || input.mimeType || "").trim();
      let filename = (src.filename || input.filename || "").trim();
      if (assetId) {
        if (!assets?.getBuffer) throw new Error("Storage adapter is required to transcribe audio assetId");
        const loaded = await assets.getBuffer(assetId);
        buf = Buffer.isBuffer(loaded.buffer) ? loaded.buffer : Buffer.from(loaded.buffer);
        mimeType = mimeType || loaded.mimeType || "audio/wav";
        filename = filename || loaded.filename || "audio.wav";
      } else if (src.buffer) {
        buf = Buffer.isBuffer(src.buffer) ? src.buffer : Buffer.from(src.buffer);
        mimeType = mimeType || "audio/wav";
        filename = filename || "audio.wav";
      } else {
        const rawB64 = String(src.base64 || input.base64 || "").trim();
        if (!rawB64) throw new Error("ai.transcribe requires audio assetId, buffer, or base64");
        const comma = rawB64.startsWith("data:") ? rawB64.indexOf(";base64,") : -1;
        if (!mimeType && comma > 5) mimeType = rawB64.slice(5, comma);
        buf = Buffer.from((comma >= 0 ? rawB64.slice(comma + 8) : rawB64).replace(/\\s+/g, ""), "base64");
        mimeType = mimeType || "audio/webm";
        filename = filename || "audio.webm";
      }

      const defaultModels = process.env.GROQ_API_KEY
        ? ["groq/whisper-large-v3-turbo"]
        : process.env.OPENAI_API_KEY
        ? ["openai/gpt-4o-mini-transcribe"]
        : ["gemini/gemini-2.5-flash"];
      const targets = (Array.isArray(input.model) ? input.model : input.model ? [input.model] : defaultModels).map(parseTarget);

      let lastErr: any;
      for (let i = 0; i < targets.length; i++) {
        try {
          const target = targets[i];
          const { apiKey, baseURL } = resolveCred(target.provider);
          if (target.provider === "gemini") {
            const r = await callSingleProvider(
              target,
              [{
                role: "user",
                content: [
                  { type: "audio", mimeType, base64: buf.toString("base64") },
                  { type: "text", text: \`Transcribe verbatim. Output ONLY the transcript.\${input.language ? \` Language: \${input.language}.\` : ""}\${input.prompt ? \` Hints: \${input.prompt}\` : ""}\` },
                ],
              }],
              { temperature: input.temperature ?? 0, signal: input.signal }
            );
            const durationSec = input.durationSec || Math.max(0.5, Math.round((buf.byteLength / 16000) * 1000) / 1000);
            const latencyMs = Date.now() - started;
            return {
              text: r.text.trim(),
              ...(input.language ? { language: input.language } : {}),
              durationSec,
              usage: {
                provider: target.provider,
                modelUsed: target.canonicalId,
                ...(i > 0 ? { fallbackFrom: targets[0].canonicalId } : {}),
                promptTokens: r.promptTokens,
                cachedTokens: r.cachedTokens,
                thinkingTokens: r.thinkingTokens,
                completionTokens: r.completionTokens,
                totalTokens: r.promptTokens + r.thinkingTokens + r.completionTokens,
                audioSeconds: durationSec,
                cacheHit: r.cacheHit,
                costUsd: computeCostUsd(target.canonicalId, r.promptTokens, r.cachedTokens, r.thinkingTokens, r.completionTokens, 0, durationSec),
                latencyMs,
              } satisfies AIUsage,
            };
          }

          const isGpt4o = target.model.toLowerCase().includes("gpt-4o");
          const form = new FormData();
          form.append("file", new Blob([buf], { type: mimeType }), filename);
          form.append("model", target.model);
          form.append("response_format", isGpt4o ? "json" : "verbose_json");
          if (input.language) form.append("language", input.language);
          if (input.prompt) form.append("prompt", input.prompt);
          if (input.temperature !== undefined) form.append("temperature", String(input.temperature));

          const res = await fetch(\`\${baseURL}/audio/transcriptions\`, {
            method: "POST",
            headers: { Authorization: \`Bearer \${apiKey}\` },
            body: form,
            signal: input.signal,
          });
          if (!res.ok) throw new Error(\`\${target.provider} transcribe error (\${res.status}): \${await res.text()}\`);
          const data = (await res.json()) as any;
          const durationSec = Number(data?.duration || input.durationSec || Math.max(0.5, buf.byteLength / 16000));
          const segments = Array.isArray(data?.segments)
            ? data.segments.map((s: any, idx: number) => ({ id: s?.id ?? idx, startSec: Number(s?.start ?? 0), endSec: Number(s?.end ?? 0), text: String(s?.text ?? "").trim() }))
            : undefined;
          const promptTokens = Number(data?.usage?.input_tokens || data?.usage?.prompt_tokens || 0);
          const completionTokens = Number(data?.usage?.output_tokens || data?.usage?.completion_tokens || 0);
          const latencyMs = Date.now() - started;
          return {
            text: String(data?.text ?? "").trim(),
            ...(data?.language || input.language ? { language: data?.language || input.language } : {}),
            durationSec: Math.round(durationSec * 1000) / 1000,
            ...(segments ? { segments } : {}),
            usage: {
              provider: target.provider,
              modelUsed: target.canonicalId,
              ...(i > 0 ? { fallbackFrom: targets[0].canonicalId } : {}),
              promptTokens,
              cachedTokens: 0,
              thinkingTokens: 0,
              completionTokens,
              totalTokens: promptTokens + completionTokens,
              audioSeconds: durationSec,
              cacheHit: false,
              costUsd: computeCostUsd(target.canonicalId, promptTokens, 0, 0, completionTokens, 0, durationSec),
              latencyMs,
            } satisfies AIUsage,
          };
        } catch (err) {
          lastErr = err;
          if (i === targets.length - 1) throw err;
        }
      }
      throw lastErr;
    },

    async embed(input: any) {
      const started = Date.now();
      const inputs = Array.isArray(input.input) ? input.input : [String(input.input || "")];
      const target = parseTarget(Array.isArray(input.model) ? input.model[0] : input.model || "openai/text-embedding-3-small");
      const { apiKey, baseURL } = resolveCred(target.provider);
      let embeddings: number[][] = [];
      let promptTokens = 0;
      if (target.provider === "gemini") {
        const r = await fetch(\`\${baseURL}/models/\${encodeURIComponent(target.model)}:batchEmbedContents\`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
          body: JSON.stringify({ requests: inputs.map((t: string) => ({ model: \`models/\${target.model}\`, content: { parts: [{ text: t }] } })) }),
          signal: input.signal,
        });
        if (!r.ok) throw new Error(\`Gemini embed error (\${r.status})\`);
        const d = (await r.json()) as any;
        embeddings = (d.embeddings || []).map((e: any) => e.values || []);
      } else {
        const r = await fetch(\`\${baseURL}/embeddings\`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: \`Bearer \${apiKey}\` },
          body: JSON.stringify({ model: target.model, input: inputs }),
          signal: input.signal,
        });
        if (!r.ok) throw new Error(\`\${target.provider} embed error (\${r.status})\`);
        const d = (await r.json()) as any;
        embeddings = (d.data || []).map((e: any) => e.embedding || []);
        promptTokens = Number(d?.usage?.prompt_tokens || 0);
      }
      const latencyMs = Date.now() - started;
      return {
        embeddings,
        dimensions: embeddings[0]?.length || 0,
        usage: {
          provider: target.provider,
          modelUsed: target.canonicalId,
          promptTokens,
          cachedTokens: 0,
          thinkingTokens: 0,
          completionTokens: 0,
          totalTokens: promptTokens,
          cacheHit: false,
          costUsd: computeCostUsd(target.canonicalId, promptTokens, 0, 0, 0),
          latencyMs,
        } satisfies AIUsage,
      };
    },

    async generateImage(input: any) {
      const started = Date.now();
      const target = parseTarget(
        Array.isArray(input.model)
          ? input.model[0]
          : input.model || "gemini/gemini-2.5-flash-image"
      );
      const { apiKey, baseURL } = resolveCred(target.provider);
      const prompt = String(input.prompt || "").trim();
      if (!prompt) throw new Error("ai.generateImage requires a non-empty prompt");
      const count = Math.max(1, Math.min(4, Number(input.count) || 1));

      const rawImages: Array<{ buffer: Buffer; mimeType: string; revisedPrompt?: string }> = [];

      if (target.provider === "gemini") {
        const parts: any[] = [{ text: prompt }];
        if (Array.isArray(input.images) && assets?.getBuffer) {
          for (const ref of input.images) {
            if (ref?.assetId) {
              const loaded = await assets.getBuffer(ref.assetId);
              parts.push({
                inlineData: {
                  mimeType: ref.mimeType || loaded.mimeType || "image/png",
                  data: loaded.buffer.toString("base64"),
                },
              });
            }
          }
        }
        const genConfig: Record<string, any> = { responseModalities: ["TEXT", "IMAGE"] };
        if (input.aspectRatio || input.imageSize) {
          genConfig.imageConfig = {
            ...(input.aspectRatio ? { aspectRatio: input.aspectRatio } : {}),
            ...(input.imageSize ? { imageSize: input.imageSize } : {}),
          };
        }
        const r = await fetch(\`\${baseURL}/models/\${encodeURIComponent(target.model)}:generateContent\`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
          body: JSON.stringify({ contents: [{ role: "user", parts }], generationConfig: genConfig }),
          signal: input.signal,
        });
        if (!r.ok) throw new Error(\`Gemini generateImage error (\${r.status}): \${await r.text()}\`);
        const d = (await r.json()) as any;
        for (const cand of d.candidates || []) {
          for (const p of cand?.content?.parts || []) {
            if (p?.inlineData?.data) {
              rawImages.push({
                buffer: Buffer.from(p.inlineData.data, "base64"),
                mimeType: p.inlineData.mimeType || "image/png",
              });
            }
          }
        }
      } else {
        const r = await fetch(\`\${baseURL}/images/generations\`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: \`Bearer \${apiKey}\` },
          body: JSON.stringify({
            model: target.model,
            prompt,
            n: count,
            response_format: "b64_json",
          }),
          signal: input.signal,
        });
        if (!r.ok) throw new Error(\`\${target.provider} generateImage error (\${r.status}): \${await r.text()}\`);
        const d = (await r.json()) as any;
        for (const item of d.data || []) {
          if (item?.b64_json) {
            rawImages.push({
              buffer: Buffer.from(item.b64_json, "base64"),
              mimeType: "image/png",
              revisedPrompt: item.revised_prompt,
            });
          }
        }
      }

      if (rawImages.length === 0) {
        throw new Error(\`Provider \${target.provider} returned no image bytes\`);
      }

      const persisted: Array<{ assetId: string; mimeType: string; size: number; revisedPrompt?: string }> = [];
      for (let i = 0; i < rawImages.length; i++) {
        const img = rawImages[i]!;
        const ext = img.mimeType.includes("jpeg") ? "jpg" : img.mimeType.includes("webp") ? "webp" : "png";
        const created = assets?.create
          ? await assets.create({
              buffer: img.buffer,
              filename: \`ai-image-\${Date.now()}-\${i + 1}.\${ext}\`,
              mimeType: img.mimeType,
            })
          : { id: \`asset-\${crypto.randomUUID()}\`, size: img.buffer.byteLength };
        persisted.push({
          assetId: created.id,
          mimeType: img.mimeType,
          size: created.size ?? img.buffer.byteLength,
          ...(img.revisedPrompt ? { revisedPrompt: img.revisedPrompt } : {}),
        });
      }

      const latencyMs = Date.now() - started;
      const primary = persisted[0]!;
      return {
        assetId: primary.assetId,
        assets: persisted,
        mimeType: primary.mimeType,
        size: primary.size,
        ...(primary.revisedPrompt ? { revisedPrompt: primary.revisedPrompt } : {}),
        usage: {
          provider: target.provider,
          modelUsed: target.canonicalId,
          promptTokens: 0,
          cachedTokens: 0,
          thinkingTokens: 0,
          completionTokens: 0,
          totalTokens: 0,
          cacheHit: false,
          costUsd: 0.04 * persisted.length,
          latencyMs,
        } satisfies AIUsage,
      };
    },
  };
}
`,
    },
  ];
}
