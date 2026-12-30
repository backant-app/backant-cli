import type { StudioSnapshot } from "../../commands/snapshot.js";
import type { ExportArchitecture, GeneratedFile } from "../types.js";
import { toSafeIdentifier } from "./flows.js";
import { hoistAndRewriteLibImports } from "../../__generated__/sandbox-compiler/index.js";

export function emitRuntime(
  snapshot: StudioSnapshot,
  arch: ExportArchitecture
): GeneratedFile[] {
  const files: GeneratedFile[] = [];

  files.push({
    path: "src/lib/db.ts",
    content: `import { MongoClient, type Db } from "mongodb";

export async function connectDatabase(uri: string, dbName?: string): Promise<{ client: MongoClient; db: Db }> {
  const client = new MongoClient(uri);
  await client.connect();
  const db = dbName ? client.db(dbName) : client.db();
  return { client, db };
}
`,
  });

  files.push({
    path: "src/lib/context.ts",
    content: `import type { Request } from "express";

export class HttpActionError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
  }
}

export interface JsonActionResponse {
  __backantJson: true;
  status: number;
  data: unknown;
  headers?: Record<string, string>;
}

export interface BackantContext {
  env: string;
  req: {
    method: string;
    path: string;
    params: Record<string, string>;
    query: Record<string, any>;
    body: any;
    headers: Record<string, any>;
    user: any;
  };
  input?: Record<string, any>;
  models: Record<string, any>;
  jobs: any;
  assets: any;
  services: Record<string, any>;
  secrets: Record<string, string | undefined>;
  signal: AbortSignal;
  step<T = any>(name: string, fn: () => Promise<T> | T): Promise<T>;
  json(data: unknown, status?: number, headers?: Record<string, string>): JsonActionResponse;
  error(status: number, code: string, message: string): never;
}

export function createRequestContext(
  req: Request,
  deps: {
    models: Record<string, any>;
    jobs?: any;
    assets?: any;
    services?: Record<string, any>;
    signal?: AbortSignal;
  }
): BackantContext {
  const controller = new AbortController();
  if (deps.signal) {
    if (deps.signal.aborted) {
      controller.abort(deps.signal.reason);
    } else {
      deps.signal.addEventListener("abort", () => controller.abort(deps.signal?.reason), { once: true });
    }
  }
  const secretsProxy = new Proxy<Record<string, string | undefined>>(
    {},
    {
      get(_t, prop) {
        return typeof prop === "string" ? process.env[prop] : undefined;
      },
    }
  );

  return {
    env: process.env.NODE_ENV || "development",
    req: {
      method: req.method,
      path: req.path,
      params: (req.params || {}) as Record<string, string>,
      query: (req.query || {}) as Record<string, any>,
      body: req.body,
      headers: req.headers,
      user: (req as any).user ?? null,
    },
    models: deps.models,
    jobs: deps.jobs,
    assets: deps.assets,
    services: deps.services || {},
    secrets: secretsProxy,
    signal: controller.signal,
    async step<T = any>(_name: string, fn: () => Promise<T> | T): Promise<T> {
      return await fn();
    },
    json(data: unknown, status = 200, headers?: Record<string, string>): JsonActionResponse {
      return { __backantJson: true, status, data, headers };
    },
    error(status: number, code: string, message: string): never {
      throw new HttpActionError(status, code, message);
    },
  };
}
`,
  });

  // Preserve original action.ts source verbatim (with AST-rewritten lib/ imports)
  const sortedActions = [...(snapshot.actions || [])].sort((a, b) => a.id.localeCompare(b.id));
  const actionFileMap = new Map<string, string>();
  for (const action of sortedActions) {
    const safeFile = toSafeIdentifier(action.id);
    actionFileMap.set(action.id, safeFile);
    const targetPath = `src/actions/${safeFile}.ts`;
    const rewritten = hoistAndRewriteLibImports(
      [
        {
          unitId: action.id,
          sourcePath: action.file?.entry || `routes/${action.id}/action.ts`,
          code: action.code,
        },
      ],
      targetPath
    );
    const combined =
      rewritten.hoistedImports.length > 0
        ? `${rewritten.hoistedImports.join("\n")}\n\n${rewritten.units[0].bodyCode}`
        : rewritten.units[0].bodyCode;
    files.push({
      path: targetPath,
      content: combined.endsWith("\n") ? combined : `${combined}\n`,
    });
  }

  const sortedRoutes = [...snapshot.routes].sort((a, b) =>
    `${a.method}:${a.path}`.localeCompare(`${b.method}:${b.path}`)
  );

  const actionImports = sortedActions
    .map((a) => {
      const safe = actionFileMap.get(a.id)!;
      return `import action_${safe} from "../actions/${safe}.js";`;
    })
    .join("\n");

  const hasFlows = (snapshot.flows?.length ?? 0) > 0;
  const flowImport = hasFlows
    ? `import { flows } from "../flows/index.js";\nimport type { DurableFlowEngine } from "../lib/flow-engine.js";\n`
    : "";

  const routeRegistrations = sortedRoutes
    .map((route) => {
      const method = route.method.toLowerCase();
      if (route.flowId) {
        return `  router.${method}(${JSON.stringify(route.path)}, wrapFlowTrigger(${JSON.stringify(route.flowId)}));`;
      }
      if (route.actionId && actionFileMap.has(route.actionId)) {
        const safe = actionFileMap.get(route.actionId)!;
        return `  router.${method}(${JSON.stringify(route.path)}, wrapHandler(action_${safe}));`;
      }
      return "";
    })
    .filter(Boolean)
    .join("\n");

  files.push({
    path: "src/routes/index.ts",
    content: `import { Router, type Request, type Response, type NextFunction } from "express";
import { Readable } from "node:stream";
import { createRequestContext, HttpActionError, type BackantContext } from "../lib/context.js";
${
  arch.auth !== "none"
    ? `import { wrapModelsWithPolicy } from "../lib/model-repo.js";
import { enforceModelAccess, assertImmutableOwnershipForModel } from "../lib/auth-policy.js";`
    : ""
}
${actionImports}
${flowImport}
export interface RouterDeps {
  models: Record<string, any>;
  jobs?: any;
  assets?: any;
  services?: Record<string, any>;
  ${hasFlows ? "flowEngine?: DurableFlowEngine;" : ""}
}

export function createApiRouter(deps: RouterDeps): Router {
  const router = Router();

  function wrapHandler(fn: (ctx: BackantContext) => Promise<any>) {
    return async (req: Request, res: Response, next: NextFunction) => {
      const reqAbortController = new AbortController();
      const onClose = () => {
        if (!res.writableFinished && !res.writableEnded) {
          reqAbortController.abort(new Error("Client disconnected"));
        }
      };
      res.on("close", onClose);
      try {
        ${
          arch.auth !== "none"
            ? `const scopedModels = wrapModelsWithPolicy(
          deps.models,
          { user: (req as any).user, organization: (req as any).organization },
          { enforceModelAccess, assertImmutableOwnership: assertImmutableOwnershipForModel }
        );
        const ctx = createRequestContext(req, { ...deps, models: scopedModels, signal: reqAbortController.signal });`
            : `const ctx = createRequestContext(req, { ...deps, signal: reqAbortController.signal });`
        }
        const result = await fn(ctx);
        const isReadableStream = (v: unknown): v is ReadableStream<any> =>
          typeof ReadableStream !== "undefined" &&
          (v instanceof ReadableStream ||
            (typeof v === "object" && v !== null && typeof (v as any).getReader === "function"));
        const isWebResponse = (v: unknown): v is globalThis.Response =>
          typeof Response !== "undefined" &&
          (v instanceof Response ||
            (typeof v === "object" &&
              v !== null &&
              typeof (v as any).status === "number" &&
              (v as any).headers !== undefined &&
              typeof (v as any).headers?.forEach === "function" &&
              "body" in v));

        if (isWebResponse(result) || isReadableStream(result)) {
          const status = isWebResponse(result) ? result.status : 200;
          const blocked = new Set(["content-length", "transfer-encoding", "connection", "keep-alive", "set-cookie"]);
          let ct = "";
          let hasCacheControl = false;
          if (isWebResponse(result) && result.headers) {
            result.headers.forEach((value, key) => {
              const lower = key.toLowerCase();
              if (!blocked.has(lower) && !/[\\r\\n]/.test(key) && !/[\\r\\n]/.test(String(value))) {
                if (lower === "content-type") ct = String(value).toLowerCase();
                if (lower === "cache-control") hasCacheControl = true;
                res.setHeader(key, String(value));
              }
            });
          }
          if (ct.includes("text/event-stream")) {
            if (!hasCacheControl) res.setHeader("Cache-Control", "no-cache, no-transform");
            res.setHeader("X-Accel-Buffering", "no");
          }
          res.status(status);
          if (typeof (res as any).flushHeaders === "function") (res as any).flushHeaders();
          if (ct.includes("text/event-stream") && !res.writableEnded && !res.destroyed) {
            res.write(": ok\\n\\n");
          }
          const bodyStream = isWebResponse(result) ? result.body : result;
          if (!bodyStream) {
            res.end();
            return;
          }
          await new Promise<void>((resolve, reject) => {
            const nodeStream = Readable.fromWeb(bodyStream as any);
            nodeStream.on("error", (streamErr: any) => {
              if (!res.writableEnded && !res.destroyed) {
                if (ct.includes("text/event-stream")) {
                  res.write(\`event: error\\ndata: \${JSON.stringify({ message: streamErr?.message || "Stream error" })}\\n\\n\`);
                }
                res.end();
              }
              resolve();
            });
            res.on("close", () => {
              if (!res.writableFinished) nodeStream.destroy();
              resolve();
            });
            nodeStream.on("end", resolve);
            nodeStream.pipe(res);
          });
          return;
        }

        if (result && typeof result === "object" && (result as any).__backantJson === true) {
          const jsonRes = result as { status: number; data: unknown; headers?: Record<string, string> };
          if (jsonRes.headers) {
            for (const [k, v] of Object.entries(jsonRes.headers)) res.setHeader(k, v);
          }
          res.status(jsonRes.status).json(jsonRes.data);
          return;
        }
        res.status(200).json(result ?? { ok: true });
      } catch (err) {
        if (res.headersSent) {
          if (!res.writableEnded && !res.destroyed) res.end();
          return;
        }
        if (err instanceof HttpActionError) {
          res.status(err.status).json({
            success: false,
            code: err.code,
            error: err.message,
          });
          return;
        }
        next(err);
      } finally {
        res.off("close", onClose);
      }
    };
  }

${
  hasFlows
    ? `  function wrapFlowTrigger(flowId: string) {
    return async (req: Request, res: Response, next: NextFunction) => {
      try {
        if (!deps.flowEngine) {
          return wrapHandler((ctx) => flows[flowId](ctx))(req, res, next);
        }
        const ctx = createRequestContext(req, deps);
        const triggered = await deps.flowEngine.trigger(flowId, ctx.req);
        const statusUrl = \`/flows/runs/\${triggered.executionId}\`;
        const wantsSyncWait =
          req.query?.wait === "true" || req.headers["x-backant-execution-mode"] === "sync";
        if (!wantsSyncWait) {
          res.status(202).json({
            success: true,
            runId: triggered.executionId,
            executionId: triggered.executionId,
            flowId,
            status: triggered.status,
            statusUrl,
          });
          return;
        }
        const waitCtrl = new AbortController();
        res.on("close", () => {
          if (!res.writableFinished) waitCtrl.abort();
        });
        const waited = await deps.flowEngine.waitForRun(triggered.executionId, 15_000, waitCtrl.signal);
        if (res.headersSent) return;
        if (waited.settled && waited.run?.status === "completed") {
          res.status(200).json(waited.run.output ?? { success: true, runId: triggered.executionId });
          return;
        }
        res.status(202).json({
          success: true,
          runId: triggered.executionId,
          executionId: triggered.executionId,
          flowId,
          status: waited.run?.status || "running",
          statusUrl,
        });
      } catch (err) {
        next(err);
      }
    };
  }\n\n`
    : ""
}${routeRegistrations}

  return router;
}
`,
  });

  const optionalImports: string[] = [];
  const serviceInits: string[] = [];
  if (arch.queue === "bullmq-redis") {
    optionalImports.push(`import { createJobsAdapter } from "./lib/queues.js";`);
  }
  if (hasFlows) {
    optionalImports.push(`import { flows, flowSnapshots } from "./flows/index.js";`);
    optionalImports.push(`import { createDurableFlowEngine, createFlowRunsRouter } from "./lib/flow-engine.js";`);
  }
  if (arch.storage === "s3-r2") {
    optionalImports.push(`import { createStorageAdapter } from "./lib/storage.js";`);
  }
  if (arch.pdf === "gotenberg" && arch.services.includes("pdf-parser")) {
    optionalImports.push(`import { createPdfService } from "./lib/pdf.js";`);
    optionalImports.push(`import { createPdfParserService } from "./lib/pdf-parser.js";`);
    serviceInits.push(`pdf: { ...createPdfService(assets), ...createPdfParserService(assets) }`);
  } else if (arch.pdf === "gotenberg") {
    optionalImports.push(`import { createPdfService } from "./lib/pdf.js";`);
    serviceInits.push(`pdf: createPdfService(assets)`);
  } else if (arch.services.includes("pdf-parser")) {
    optionalImports.push(`import { createPdfParserService } from "./lib/pdf-parser.js";`);
    serviceInits.push(`pdf: createPdfParserService(assets)`);
  }
  if (arch.services.includes("media")) {
    optionalImports.push(`import { createMediaService } from "./lib/media.js";`);
    serviceInits.push(`media: createMediaService(${arch.storage === "s3-r2" ? "assets" : "undefined"})`);
  }
  if (arch.services.includes("archive")) {
    optionalImports.push(`import { createArchiveService } from "./lib/archive.js";`);
    serviceInits.push(`archive: createArchiveService(assets)`);
  }
  if (arch.services.includes("xml")) {
    optionalImports.push(`import { createXmlService } from "./lib/xml.js";`);
    serviceInits.push(`xml: createXmlService()`);
  }
  if (arch.services.includes("office")) {
    optionalImports.push(`import { createOfficeService } from "./lib/office.js";`);
    serviceInits.push(`office: createOfficeService(assets)`);
  }
  if (arch.stt === "whisper-http") {
    optionalImports.push(`import { createSttService } from "./lib/stt.js";`);
    serviceInits.push(`stt: createSttService()`);
  }
  if (arch.services.includes("llm")) {
    optionalImports.push(`import { createLlmService } from "./lib/llm.js";`);
    serviceInits.push(`llm: createLlmService()`);
  }
  if (arch.services.includes("streams")) {
    optionalImports.push(`import { createStreamsService, createStreamsRouter } from "./lib/streams.js";`);
    serviceInits.push(`streams: createStreamsService()`);
  }
  if (arch.services.includes("ai")) {
    optionalImports.push(`import { createAiService } from "./lib/ai.js";`);
    serviceInits.push(
      arch.services.includes("streams")
        ? `ai: createAiService(assets, undefined)`
        : `ai: createAiService(assets)`
    );
  }
  if (arch.services.includes("email")) {
    optionalImports.push(`import { createEmailService } from "./lib/email.js";`);
    serviceInits.push(`email: createEmailService()`);
  }
  if (arch.services.includes("tts")) {
    optionalImports.push(`import { createTtsService } from "./lib/tts.js";`);
    serviceInits.push(`tts: createTtsService()`);
  }
  if (arch.services.includes("image") || arch.services.includes("image-transform")) {
    optionalImports.push(`import { createImageService } from "./lib/image.js";`);
    serviceInits.push(
      arch.services.includes("image-transform")
        ? `image: createImageService(assets)`
        : `image: createImageService()`
    );
  }
  if (arch.services.includes("csv") || arch.services.includes("json")) {
    const importedFns = [
      arch.services.includes("csv") ? "createCsvService" : "",
      arch.services.includes("json") ? "createJsonService" : "",
    ].filter(Boolean);
    optionalImports.push(`import { ${importedFns.join(", ")} } from "./lib/data-export-services.js";`);
    if (arch.services.includes("csv")) serviceInits.push(`csv: createCsvService()`);
    if (arch.services.includes("json")) serviceInits.push(`json: createJsonService()`);
  }
  if (arch.services.includes("alignment")) {
    optionalImports.push(`import { createAlignmentService } from "./lib/alignment.js";`);
    serviceInits.push(`alignment: createAlignmentService()`);
  }
  if (arch.video === "chromium-ffmpeg-worker") {
    optionalImports.push(`import { createVideoService } from "./workers/video-render-worker.js";`);
    serviceInits.push(`video: createVideoService(db, process.env.REDIS_URL || "redis://127.0.0.1:6379")`);
  }
  if (arch.auth !== "none") {
    optionalImports.push(`import { createStandaloneAuthMiddleware, createStandaloneAuthRouter } from "./lib/auth-router.js";`);
  }
  if (arch.liveQuery !== "none") {
    optionalImports.push(`import { createLiveQueryRouter } from "./lib/live-query.js";`);
  }

  files.push({
    path: "src/app.ts",
    content: `import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { createApiRouter, type RouterDeps } from "./routes/index.js";

export interface CreateAppOptions extends RouterDeps {
  healthCheck?: () => Promise<boolean>;
  authMiddleware?: (req: Request, res: Response, next: NextFunction) => void;
  extraRouters?: Array<import("express").Router>;
}

export function createApp(options: CreateAppOptions): Express {
  const app = express();
  app.use(express.json({ limit: "5mb" }));

  if (options.authMiddleware) {
    app.use(options.authMiddleware);
  }

  app.get("/health", async (_req, res) => {
    try {
      const ok = options.healthCheck ? await options.healthCheck() : true;
      res.status(ok ? 200 : 503).json({ ok });
    } catch {
      res.status(503).json({ ok: false });
    }
  });

  if (options.extraRouters) {
    for (const r of options.extraRouters) {
      app.use(r);
    }
  }

  app.use(createApiRouter(options));

  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    if (err?.type === "entity.too.large") {
      res.status(413).json({ success: false, code: "PAYLOAD_TOO_LARGE", error: "Payload exceeds 5 MB limit" });
      return;
    }
    if (err instanceof SyntaxError && "body" in err) {
      res.status(400).json({ success: false, code: "INVALID_JSON", error: "Malformed JSON body" });
      return;
    }
    res.status(500).json({ success: false, code: "INTERNAL_ERROR", error: err?.message || "Internal server error" });
  });

  return app;
}
`,
  });

  files.push({
    path: "src/index.ts",
    content: `import { connectDatabase } from "./lib/db.js";
import { createModels, ensureAllModelIndexes } from "./models/index.js";
import { createApp } from "./app.js";
${optionalImports.join("\n")}

async function main() {
  const port = Number(process.env.PORT || 3000);
  const mongoUri = process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/${snapshot.project.name.replace(/[^a-zA-Z0-9_-]/g, "_")}";

  const { client, db } = await connectDatabase(mongoUri);
  const assets = ${arch.storage === "s3-r2" ? "createStorageAdapter()" : "undefined"};
  const services: Record<string, any> = {
    ${serviceInits.join(",\n    ")}
  };
  ${
    arch.services.includes("streams") && arch.services.includes("ai")
      ? `services.ai = createAiService(assets, services.streams);`
      : ""
  }
  services.get = async (name: string) => {
    const svc = services[name];
    if (!svc) throw new Error(\`Service "\${name}" is not configured\`);
    return { name, enabled: true, ...svc };
  };
  let jobs: any = undefined;
  const models: any = createModels(db, {
    getHookContext: () => ({
      env: process.env.NODE_ENV || "development",
      models,
      assets,
      services,
      jobs,
      secrets: process.env,
    }),
    deleteAsset: assets ? (assetId: string) => assets.delete(assetId) : undefined,
  });
  await ensureAllModelIndexes(models);

  jobs = ${
    arch.queue === "bullmq-redis"
      ? `createJobsAdapter(process.env.REDIS_URL || "redis://127.0.0.1:6379", (input) => ({
    env: process.env.NODE_ENV || "development",
    input,
    models,
    assets,
    services,
    secrets: process.env,
    step: async <T = any>(_name: string, fn: () => Promise<T> | T) => await fn(),
  }))`
      : "undefined"
  };

  ${
    hasFlows
      ? `const flowEngine = await createDurableFlowEngine({
    db,
    redisUrl: process.env.REDIS_URL || "redis://127.0.0.1:6379",
    flows,
    flowSnapshots,
    buildContext: (triggerReq, signal) => ({
      env: process.env.NODE_ENV || "development",
      req: triggerReq,
      models,
      jobs,
      assets,
      services,
      secrets: process.env as Record<string, string | undefined>,
      signal,
      step: async <T = any>(_name: string, fn: () => Promise<T> | T) => await fn(),
      json: (data, status = 200, headers) => ({ __backantJson: true as const, status, data, headers }),
      error: (status, code, message) => { throw new Error(\`\${status}:\${code}:\${message}\`); },
    }),
  });\n`
      : ""
  }  const extraRouters = [
    ${arch.auth !== "none" ? "createStandaloneAuthRouter(db)," : ""}
    ${arch.liveQuery !== "none" ? "createLiveQueryRouter(models)," : ""}
    ${arch.services.includes("streams") ? "createStreamsRouter(services.streams)," : ""}
    ${hasFlows ? "createFlowRunsRouter(flowEngine)," : ""}
  ];

  const app = createApp({
    models,
    jobs,
    assets,
    services,
    ${hasFlows ? "flowEngine," : ""}
    ${arch.auth !== "none" ? "authMiddleware: createStandaloneAuthMiddleware(db)," : ""}
    extraRouters,
    healthCheck: async () => {
      await db.command({ ping: 1 });
      return true;
    },
  });

  const server = app.listen(port, () => {
    console.log(\`Standalone backend listening on http://0.0.0.0:\${port}\`);
  });

  const shutdown = async () => {
    server.close();
    ${hasFlows ? "await flowEngine.close();" : ""}
    ${arch.queue === "bullmq-redis" ? "await jobs?.close();" : ""}
    ${arch.video === "chromium-ffmpeg-worker" ? "await services.video?.close?.();" : ""}
    await client.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
`,
  });

  return files;
}
