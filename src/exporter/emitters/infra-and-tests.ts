import type { StudioSnapshot } from "../../commands/snapshot.js";
import type { ExportArchitecture, GeneratedFile, ProjectAnalysis } from "../types.js";
import { toSafeIdentifier } from "./flows.js";

function sampleValueForFieldType(type: string): unknown {
  switch (type) {
    case "string":
    case "objectId":
      return "sample";
    case "asset":
      return "ast_sample";
    case "number":
      return 1;
    case "boolean":
      return true;
    case "date":
      return "2026-01-01T00:00:00.000Z";
    case "array":
      return [];
    case "object":
    default:
      return {};
  }
}

export function emitInfraAndTests(
  snapshot: StudioSnapshot,
  analysis: ProjectAnalysis,
  arch: ExportArchitecture
): GeneratedFile[] {
  const files: GeneratedFile[] = [];

  const deps: Record<string, string> = {
    express: "^4.21.2",
    mongodb: "^6.12.0",
    zod: "^3.24.1",
  };
  if (arch.queue === "bullmq-redis") {
    deps.bullmq = "^5.34.0";
    deps.ioredis = "^5.4.2";
  }
  if (arch.storage === "s3-r2") {
    deps["@aws-sdk/client-s3"] = "^3.726.0";
    deps["@aws-sdk/s3-request-presigner"] = "^3.726.0";
  }
  if (analysis.capabilities.usesFlowExpressions) {
    deps.jexl = "^2.3.0";
  }
  if (arch.video === "chromium-ffmpeg-worker") {
    deps["puppeteer-core"] = "^24.43.1";
  }
  if (arch.services.includes("image-transform")) {
    deps.sharp = "^0.34.5";
  }
  if (arch.services.includes("archive")) {
    deps.yauzl = "^3.2.0";
    deps.yazl = "^3.3.1";
  }
  if (arch.services.includes("xml")) {
    deps["fast-xml-parser"] = "^5.0.0";
  }

  // Sort dependencies deterministically
  const sortedDeps: Record<string, string> = {};
  for (const k of Object.keys(deps).sort()) {
    sortedDeps[k] = deps[k];
  }

  const devDeps: Record<string, string> = {
    "@types/express": "^5.0.0",
    "@types/node": "^20.17.0",
    ...(arch.services.includes("archive") ? { "@types/yauzl": "^2.10.3", "@types/yazl": "^2.4.5" } : {}),
    typescript: "^5.7.2",
  };
  const sortedDevDeps: Record<string, string> = {};
  for (const k of Object.keys(devDeps).sort()) {
    sortedDevDeps[k] = devDeps[k];
  }

  if (analysis.capabilities.usesFlowExpressions) {
    files.push({
      path: "src/types/jexl.d.ts",
      content: `declare module "jexl" {
  const jexl: {
    eval(expression: string, context?: Record<string, any>): Promise<any>;
  };
  export default jexl;
}
`,
    });
  }

  files.push({
    path: "package.json",
    content:
      JSON.stringify(
        {
          name: analysis.packageName,
          version: "1.0.0",
          private: true,
          type: "module",
          scripts: {
            build: "tsc",
            start: "node dist/index.js",
            ...(arch.video === "chromium-ffmpeg-worker"
              ? { "worker:video": "node dist/workers/video-worker-entry.js" }
              : {}),
            test: "node --test tests/export-smoke.test.mjs",
          },
          dependencies: sortedDeps,
          devDependencies: sortedDevDeps,
        },
        null,
        2
      ) + "\n",
  });

  files.push({
    path: "tsconfig.json",
    content:
      JSON.stringify(
        {
          compilerOptions: {
            target: "ES2022",
            module: "NodeNext",
            moduleResolution: "NodeNext",
            outDir: "./dist",
            rootDir: "./src",
            strict: true,
            noImplicitAny: false,
            esModuleInterop: true,
            skipLibCheck: true,
            forceConsistentCasingInFileNames: true,
          },
          include: ["src/**/*"],
        },
        null,
        2
      ) + "\n",
  });

  files.push({
    path: "Dockerfile",
    content: `FROM node:20-alpine AS builder
WORKDIR /app
COPY package*.json ./
RUN npm install
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production
${arch.services.includes("media") ? "RUN apk add --no-cache ffmpeg\n" : ""}COPY package*.json ./
RUN npm install --omit=dev
COPY --from=builder /app/dist ./dist
EXPOSE 3000
CMD ["node", "dist/index.js"]
`,
  });

  const envLines = [
    "PORT=3000",
    "NODE_ENV=development",
    `MONGODB_URI=mongodb://127.0.0.1:27017/${analysis.packageName.replace(/-/g, "_")}`,
  ];
  if (arch.queue === "bullmq-redis") {
    envLines.push("REDIS_URL=redis://127.0.0.1:6379");
  }
  if (arch.storage === "s3-r2") {
    envLines.push(
      "S3_BUCKET=",
      "S3_ENDPOINT=",
      "S3_REGION=auto",
      "S3_ACCESS_KEY_ID=",
      "S3_SECRET_ACCESS_KEY="
    );
  }
  if (arch.pdf === "gotenberg") {
    envLines.push("PDF_RENDERER_URL=http://127.0.0.1:3001");
  }
  if (arch.services.includes("pdf-parser")) {
    envLines.push("PDF_PARSER_URL=http://127.0.0.1:3002");
  }
  if (arch.services.includes("office")) {
    envLines.push("OFFICE_URL=http://127.0.0.1:3003");
  }
  if (arch.services.includes("media")) {
    envLines.push(
      "FFMPEG_PATH=ffmpeg",
      "FFPROBE_PATH=ffprobe",
      "MEDIA_MAX_CONCURRENCY=2",
      "MEDIA_MAX_CONCAT_INPUTS=32",
      "MEDIA_MAX_INPUT_BYTES=104857600",
      "MEDIA_MAX_TOTAL_INPUT_BYTES=262144000",
      "MEDIA_MAX_OUTPUT_BYTES=262144000",
      "MEDIA_TIMEOUT_MS=180000"
    );
  }
  if (arch.stt === "whisper-http") {
    envLines.push("OPENAI_API_KEY=", "STT_API_URL=https://api.openai.com/v1/audio/transcriptions");
  }
  if (arch.services.includes("llm")) {
    if (!envLines.some((l) => l.startsWith("OPENAI_API_KEY="))) envLines.push("OPENAI_API_KEY=");
    envLines.push("LLM_BASE_URL=https://api.openai.com/v1", "LLM_MODEL=gpt-4o-mini");
  }
  if (arch.services.includes("ai")) {
    for (const aiKey of [
      "GEMINI_API_KEY=",
      "OPENAI_API_KEY=",
      "ANTHROPIC_API_KEY=",
      "GROQ_API_KEY=",
      "DASHSCOPE_API_KEY=",
      "OPENROUTER_API_KEY=",
      "ELEVENLABS_API_KEY=",
      "GOOGLE_TTS_API_KEY=",
      "POLLY_ACCESS_KEY_ID=",
      "POLLY_SECRET_ACCESS_KEY=",
      "POLLY_REGION=eu-central-1",
    ]) {
      if (!envLines.some((l) => l.startsWith(aiKey))) envLines.push(aiKey);
    }
  }
  if (arch.services.includes("email")) {
    envLines.push("RESEND_API_KEY=", "EMAIL_FROM=noreply@example.com");
  }
  if (arch.services.includes("tts") || arch.services.includes("image")) {
    if (!envLines.some((l) => l.startsWith("OPENAI_API_KEY="))) envLines.push("OPENAI_API_KEY=");
  }
  if (arch.video === "chromium-ffmpeg-worker") {
    envLines.push("VIDEO_QUEUE_NAME=video-render-queue", "WORKER_CONCURRENCY=1", "PUPPETEER_EXECUTABLE_PATH=");
  }
  if (arch.auth !== "none") {
    envLines.push("AUTH_JWT_SECRET=", "AUTH_MFA_ISSUER=BackantApp");
  }
  // Secret keys only (never secret values)
  for (const key of analysis.capabilities.secretKeys) {
    if (!envLines.some((l) => l.startsWith(`${key}=`))) {
      envLines.push(`${key}=`);
    }
  }

  files.push({
    path: ".env.example",
    content: envLines.join("\n") + "\n",
  });

  const composeEnv = [
    "      PORT: 3000",
    `      MONGODB_URI: mongodb://mongo:27017/${analysis.packageName.replace(/-/g, "_")}`,
  ];
  const dependsOn = ["      - mongo"];
  const extraServices: string[] = [];

  if (arch.queue === "bullmq-redis") {
    composeEnv.push("      REDIS_URL: redis://redis:6379");
    dependsOn.push("      - redis");
    extraServices.push(`  redis:
    image: redis:7-alpine
    restart: unless-stopped`);
  }
  if (arch.pdf === "gotenberg") {
    composeEnv.push("      PDF_RENDERER_URL: http://gotenberg:3000");
    dependsOn.push("      - gotenberg");
    extraServices.push(`  gotenberg:
    image: gotenberg/gotenberg:8.40.0
    restart: unless-stopped`);
  }
  if (arch.services.includes("pdf-parser")) {
    composeEnv.push("      PDF_PARSER_URL: http://pdf-parser:3000");
    dependsOn.push("      - pdf-parser");
    extraServices.push(`  pdf-parser:
    image: ghcr.io/backant-app/pdf-parser-sidecar:latest
    restart: unless-stopped`);
  }
  if (arch.services.includes("office")) {
    composeEnv.push("      OFFICE_URL: http://office:3000");
    dependsOn.push("      - office");
    extraServices.push(`  office:
    image: ghcr.io/backant-app/office-sidecar:latest
    restart: unless-stopped`);
  }
  if (arch.video === "chromium-ffmpeg-worker") {
    extraServices.push(`  video-worker:
    build:
      context: .
      dockerfile: Dockerfile.video-worker
    environment:
      MONGODB_URI: mongodb://mongo:27017/${analysis.packageName.replace(/-/g, "_")}
      REDIS_URL: redis://redis:6379
      VIDEO_QUEUE_NAME: video-render-queue
      WORKER_CONCURRENCY: 1
    depends_on:
      - mongo
      - redis
    restart: unless-stopped`);
  }

  files.push({
    path: "docker-compose.yml",
    content: `services:
  app:
    build: .
    ports:
      - "3000:3000"
    environment:
${composeEnv.join("\n")}
    depends_on:
${dependsOn.join("\n")}

  mongo:
    image: mongo:7
    restart: unless-stopped
    volumes:
      - mongo_data:/data/db
${extraServices.length ? "\n" + extraServices.join("\n\n") + "\n" : ""}
volumes:
  mongo_data:
`,
  });

  files.push({
    path: "README.md",
    content: `# ${analysis.projectName} (Standalone Export)

Exported from Backant Contract v2 to a standalone **Express + TypeScript + MongoDB + Zod** repository with **zero Backant runtime dependencies**.

## Architecture

- **Runtime:** Express + TypeScript (\`src/app.ts\`, \`src/index.ts\`)
- **Database:** MongoDB + Zod (\`src/models/\`, \`src/lib/model-repo.ts\`)
- **Queue:** ${arch.queue}
- **Storage:** ${arch.storage}
- **PDF Renderer:** ${arch.pdf}
- **Media Service:** ${arch.services.includes("media") ? "ffmpeg (local OS binary)" : "none"}
- **STT Service:** ${arch.stt}

## Run Locally

\`\`\`bash
cp .env.example .env
npm install
npm run build
npm test
docker compose up --build
\`\`\`
`,
  });

  const warningSection = analysis.warnings.length
    ? analysis.warnings.map((w) => `- **[${w.code}]** \`${w.path}\`: ${w.message}`).join("\n")
    : "- None";

  files.push({
    path: "EXPORT_REPORT.md",
    content: `# Export Report — ${analysis.projectName}

- **Schema Version:** \`${analysis.schemaVersion}\`
- **Models:** ${analysis.counts.models}
- **Routes:** ${analysis.counts.routes}
- **Actions:** ${analysis.counts.actions}
- **Flows:** ${analysis.counts.flows}
- **Jobs:** ${analysis.counts.jobs}
- **Backant Runtime Dependencies:** 0

## Warnings & Manual Review Notes

${warningSection}
`,
  });

  // Real behavioral smoke tests operating on compiled dist/
  const sortedModels = [...(snapshot.models || [])].sort((a, b) =>
    a.modelName.localeCompare(b.modelName)
  );
  const sortedFlows = [...(snapshot.flows || [])].sort((a, b) => a.id.localeCompare(b.id));
  const hasHelloRoute = snapshot.routes.some(
    (r) => r.method.toUpperCase() === "GET" && r.path === "/hello"
  );

  const modelTestBlocks = sortedModels
    .map((m) => {
      const validSample: Record<string, unknown> = {};
      const requiredFields: string[] = [];
      for (const f of m.fields) {
        validSample[f.name] = sampleValueForFieldType(f.type);
        if (Array.isArray(f.rules) && f.rules.some((r) => r && r.type === "required")) {
          requiredFields.push(f.name);
        }
      }
      return `  it("Model ${m.modelName} Zod schema validates valid payloads and rejects missing required fields", async () => {
    const mod = await import("../dist/models/${m.modelName}.js");
    const ok = mod.${m.modelName}Schema.safeParse(${JSON.stringify(validSample)});
    assert.equal(ok.success, true);
    ${
      requiredFields.length > 0
        ? `const bad = mod.${m.modelName}Schema.safeParse({});\n    assert.equal(bad.success, false);`
        : ""
    }
  });`;
    })
    .join("\n\n");

  const flowTestBlocks = sortedFlows
    .map((f) => {
      const fnName = `runFlow_${toSafeIdentifier(f.id)}`;
      return `  it("Flow ${f.id} executes deterministically against mock ctx", async () => {
    const mod = await import("../dist/flows/${f.id}.js");
    const mockModels = new Proxy({}, {
      get: () => ({
        count: async () => 1,
        find: async () => [],
        findOne: async () => null,
        findOneById: async () => null,
        create: async (d) => ({ success: true, data: d }),
        updateOne: async (_q, u) => ({ success: true, data: u }),
      }),
    });
    const out = await mod.${fnName}({
      env: "test",
      req: { method: "POST", path: "/", params: {}, query: {}, body: { priority: "high", taskId: "t1" }, headers: {}, user: null },
      models: mockModels,
      jobs: { run: async () => ({ jobId: "j1" }) },
      assets: {},
      services: {},
      secrets: {},
      signal: new AbortController().signal,
      json: (d, s = 200) => ({ __backantJson: true, status: s, data: d }),
      error: (s, c, m) => { throw new Error(\`\${s}:\${c}:\${m}\`); },
    });
    assert.notEqual(out, undefined);
  });`;
    })
    .join("\n\n");

  const helloTestBlock = hasHelloRoute
    ? `  it("GET /hello responds with HTTP 200 JSON", async () => {
    const res = await fetch(\`\${baseUrl}/hello\`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(typeof body, "object");
  });`
    : "";

  files.push({
    path: "tests/export-smoke.test.mjs",
    content: `import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../dist/app.js";

describe("Standalone Export Behavioral Smoke Tests", () => {
  let server;
  let baseUrl;

  before(async () => {
    const mockModels = new Proxy({}, {
      get: () => ({
        find: async () => [],
        findOne: async () => null,
        findOneById: async () => null,
        count: async () => 0,
        create: async (d) => ({ success: true, data: { id: "mock_1", ...d } }),
        updateOne: async (_q, u) => ({ success: true, data: u }),
      }),
    });

    const app = createApp({
      models: mockModels,
      healthCheck: async () => true,
    });

    server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    const addr = server.address();
    baseUrl = \`http://127.0.0.1:\${addr.port}\`;
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("GET /health returns 200 { ok: true }", async () => {
    const res = await fetch(\`\${baseUrl}/health\`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true });
  });

  it("Rejects malformed JSON with deterministic 400 INVALID_JSON", async () => {
    const res = await fetch(\`\${baseUrl}/__invalid_json_probe\`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{ bad json",
    });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.code, "INVALID_JSON");
  });

${helloTestBlock}

${modelTestBlocks}

${flowTestBlocks}
});
`,
  });

  return files;
}
