import type { StudioSnapshot } from "../../commands/snapshot.js";
import type { ExportArchitecture, GeneratedFile } from "../types.js";
import { toSafeIdentifier } from "./flows.js";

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
  }
): BackantContext {
  const controller = new AbortController();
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

  // Preserve original action.ts source verbatim
  const sortedActions = [...(snapshot.actions || [])].sort((a, b) => a.id.localeCompare(b.id));
  const actionFileMap = new Map<string, string>();
  for (const action of sortedActions) {
    const safeFile = toSafeIdentifier(action.id);
    actionFileMap.set(action.id, safeFile);
    files.push({
      path: `src/actions/${safeFile}.ts`,
      content: action.code.endsWith("\n") ? action.code : `${action.code}\n`,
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
  const flowImport = hasFlows ? `import { flows } from "../flows/index.js";\n` : "";

  const routeRegistrations = sortedRoutes
    .map((route) => {
      const method = route.method.toLowerCase();
      if (route.flowId) {
        return `  router.${method}(${JSON.stringify(route.path)}, wrapHandler((ctx) => flows[${JSON.stringify(route.flowId)}](ctx)));`;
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
}

export function createApiRouter(deps: RouterDeps): Router {
  const router = Router();

  function wrapHandler(fn: (ctx: BackantContext) => Promise<any>) {
    return async (req: Request, res: Response, next: NextFunction) => {
      try {
        ${
          arch.auth !== "none"
            ? `const scopedModels = wrapModelsWithPolicy(
          deps.models,
          { user: (req as any).user, organization: (req as any).organization },
          { enforceModelAccess, assertImmutableOwnership: assertImmutableOwnershipForModel }
        );
        const ctx = createRequestContext(req, { ...deps, models: scopedModels });`
            : `const ctx = createRequestContext(req, deps);`
        }
        const result = await fn(ctx);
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
        if (err instanceof HttpActionError) {
          res.status(err.status).json({
            success: false,
            code: err.code,
            error: err.message,
          });
          return;
        }
        next(err);
      }
    };
  }

${routeRegistrations}

  return router;
}
`,
  });

  const optionalImports: string[] = [];
  const serviceInits: string[] = [];
  if (arch.queue === "bullmq-redis") {
    optionalImports.push(`import { createJobsAdapter } from "./lib/queues.js";`);
  }
  if (arch.storage === "s3-r2") {
    optionalImports.push(`import { createStorageAdapter } from "./lib/storage.js";`);
  }
  if (arch.pdf === "gotenberg") {
    optionalImports.push(`import { createPdfService } from "./lib/pdf.js";`);
    serviceInits.push(`pdf: createPdfService()`);
  }
  if (arch.stt === "whisper-http") {
    optionalImports.push(`import { createSttService } from "./lib/stt.js";`);
    serviceInits.push(`stt: createSttService()`);
  }
  if (arch.services.includes("llm")) {
    optionalImports.push(`import { createLlmService } from "./lib/llm.js";`);
    serviceInits.push(`llm: createLlmService()`);
  }
  if (arch.services.includes("email")) {
    optionalImports.push(`import { createEmailService } from "./lib/email.js";`);
    serviceInits.push(`email: createEmailService()`);
  }
  if (arch.services.includes("tts")) {
    optionalImports.push(`import { createTtsService } from "./lib/tts.js";`);
    serviceInits.push(`tts: createTtsService()`);
  }
  if (arch.services.includes("image")) {
    optionalImports.push(`import { createImageService } from "./lib/image.js";`);
    serviceInits.push(`image: createImageService()`);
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
  const models = createModels(db);
  await ensureAllModelIndexes(models);

  const services: Record<string, any> = {
    ${serviceInits.join(",\n    ")}
  };
  services.get = async (name: string) => {
    const svc = services[name];
    if (!svc) throw new Error(\`Service "\${name}" is not configured\`);
    return { name, enabled: true, ...svc };
  };
  const assets = ${arch.storage === "s3-r2" ? "createStorageAdapter()" : "undefined"};
  const jobs = ${
    arch.queue === "bullmq-redis"
      ? `createJobsAdapter(process.env.REDIS_URL || "redis://127.0.0.1:6379", (input) => ({
    env: process.env.NODE_ENV || "development",
    input,
    models,
    assets,
    services,
    secrets: process.env,
  }))`
      : "undefined"
  };

  const extraRouters = [
    ${arch.auth !== "none" ? "createStandaloneAuthRouter(db)," : ""}
    ${arch.liveQuery !== "none" ? "createLiveQueryRouter(models)," : ""}
  ];

  const app = createApp({
    models,
    jobs,
    assets,
    services,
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
