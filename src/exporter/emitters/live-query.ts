import type { ExportArchitecture, GeneratedFile } from "../types.js";

export function emitLiveQuery(arch: ExportArchitecture): GeneratedFile[] {
  if (arch.liveQuery === "none") return [];

  const hasAuth = arch.auth !== "none";

  return [
    {
      path: "src/lib/live-query.ts",
      content: `import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { Router, type Request, type Response } from "express";
import { HttpActionError } from "./context.js";
${
  hasAuth
    ? `import { wrapModelsWithPolicy } from "./model-repo.js";
import { enforceModelAccess, assertImmutableOwnershipForModel } from "./auth-policy.js";`
    : ""
}

export const liveQueryEvents = new EventEmitter();

interface SseClient {
  id: string;
  res: Response;
  heartbeat: ReturnType<typeof setInterval>;
  user?: any;
  organization?: any;
}

interface Subscription {
  id: string;
  key: string;
  connectionId: string;
  resource: string;
  filters?: Record<string, any>;
  lastDataHash?: string;
  user?: any;
  organization?: any;
}

function stableHash(value: unknown): string {
  return crypto.createHash("sha256").update(JSON.stringify(value ?? null)).digest("hex");
}

function getScopedModels(
  baseModels: Record<string, any>,
  authCtx: { user?: any; organization?: any }
): Record<string, any> {
${
  hasAuth
    ? `  return wrapModelsWithPolicy(baseModels, authCtx, {
    enforceModelAccess,
    assertImmutableOwnership: assertImmutableOwnershipForModel,
  });`
    : `  return baseModels;`
}
}

export function createLiveQueryRouter(
  models: Record<string, any>,
  options?: { heartbeatMs?: number }
): Router {
  const router = Router();
  const clients = new Map<string, SseClient>();
  const subscriptions = new Map<string, Subscription>();
  const subscriptionByKey = new Map<string, string>();
  const heartbeatMs = Math.max(
    100,
    options?.heartbeatMs ?? Number(process.env.LIVE_QUERY_HEARTBEAT_MS || 30_000)
  );

  function cleanupConnection(connectionId: string): void {
    const client = clients.get(connectionId);
    if (client) {
      clearInterval(client.heartbeat);
      clients.delete(connectionId);
    }
    for (const [id, sub] of subscriptions.entries()) {
      if (sub.connectionId === connectionId) {
        subscriptions.delete(id);
        subscriptionByKey.delete(sub.key);
      }
    }
  }

  liveQueryEvents.on("mutation", async (evt: { resource: string }) => {
    for (const sub of subscriptions.values()) {
      if (sub.resource.toLowerCase() !== evt.resource.toLowerCase()) continue;
      const client = clients.get(sub.connectionId);
      if (!client) {
        subscriptions.delete(sub.id);
        subscriptionByKey.delete(sub.key);
        continue;
      }
      const scoped = getScopedModels(models, { user: sub.user, organization: sub.organization });
      const repo = scoped[sub.resource];
      if (!repo) continue;
      try {
        const rows = await repo.find(sub.filters || {});
        const nextHash = stableHash(rows);
        if (nextHash === sub.lastDataHash) {
          continue;
        }
        sub.lastDataHash = nextHash;
        client.res.write(
          \`data: \${JSON.stringify({
            type: "live-query.update",
            payload: { subscriptionId: sub.id, data: rows },
          })}\\n\\n\`
        );
      } catch {
        // Subscription no longer authorized or client closed
      }
    }
  });

  function sendPolicyError(res: Response, err: any) {
    if (err instanceof HttpActionError) {
      res.status(err.status).json({ success: false, code: err.code, error: err.message });
      return;
    }
    res.status(500).json({ success: false, error: err?.message || "Live query error" });
  }

  router.get("/api/live-query/stream", (req: Request, res: Response) => {
    const connectionId = crypto.randomUUID();
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders?.();

    res.write(
      \`data: \${JSON.stringify({
        type: "connected",
        clientId: connectionId,
        connectionId,
        timestamp: Date.now(),
      })}\\n\\n\`
    );

    const heartbeat = setInterval(() => {
      try {
        res.write(\`: heartbeat\\n\\n\`);
      } catch {
        cleanupConnection(connectionId);
      }
    }, heartbeatMs);
    heartbeat.unref?.();

    clients.set(connectionId, {
      id: connectionId,
      res,
      heartbeat,
      user: (req as any).user,
      organization: (req as any).organization,
    });

    req.on("close", () => {
      cleanupConnection(connectionId);
    });
  });

  router.post("/api/live-query/fetch", async (req: Request, res: Response) => {
    try {
      const resource = String(req.body?.resource || "");
      const scoped = getScopedModels(models, {
        user: (req as any).user,
        organization: (req as any).organization,
      });
      const repo = scoped[resource];
      if (!repo) {
        res.status(404).json({ success: false, error: \`Unknown live-query resource: \${resource}\` });
        return;
      }
      const data = await repo.find(req.body?.filters || {}, {
        limit: typeof req.body?.limit === "number" ? req.body.limit : 50,
        skip: typeof req.body?.offset === "number" ? req.body.offset : 0,
      });
      res.json({ success: true, data });
    } catch (err) {
      sendPolicyError(res, err);
    }
  });

  router.post("/api/live-query/subscribe", async (req: Request, res: Response) => {
    try {
      const resource = String(req.body?.resource || "");
      const connectionId = String(req.body?.connectionId || "");
      if (!connectionId || !clients.has(connectionId)) {
        res.status(400).json({ success: false, error: "Unknown SSE connectionId" });
        return;
      }
      const authCtx = {
        user: (req as any).user,
        organization: (req as any).organization,
      };
      const scoped = getScopedModels(models, authCtx);
      const repo = scoped[resource];
      if (!repo) {
        res.status(404).json({ success: false, error: \`Unknown resource: \${resource}\` });
        return;
      }

      const specKey = \`\${connectionId}:\${stableHash({ resource, filters: req.body?.filters || {} })}\`;
      const existingId = subscriptionByKey.get(specKey);
      if (existingId && subscriptions.has(existingId)) {
        const data = await repo.find(req.body?.filters || {});
        const existing = subscriptions.get(existingId)!;
        existing.lastDataHash = stableHash(data);
        res.json({ success: true, subscriptionId: existingId, connectionId, data });
        return;
      }

      const data = await repo.find(req.body?.filters || {});
      const id = crypto.randomUUID();
      subscriptions.set(id, {
        id,
        key: specKey,
        connectionId,
        resource,
        filters: req.body?.filters,
        lastDataHash: stableHash(data),
        user: authCtx.user,
        organization: authCtx.organization,
      });
      subscriptionByKey.set(specKey, id);
      res.json({ success: true, subscriptionId: id, connectionId, data });
    } catch (err) {
      sendPolicyError(res, err);
    }
  });

  router.delete("/api/live-query/subscribe/:subscriptionId", (req: Request, res: Response) => {
    const subscriptionId = String(req.params.subscriptionId || "");
    const sub = subscriptions.get(subscriptionId);
    if (!sub) {
      res.status(404).json({ success: false, error: "Subscription not found" });
      return;
    }
    const reqUserId = (req as any).user?.id;
    const reqConnId = String(req.query?.connectionId || req.body?.connectionId || "");
    if (sub.user?.id && reqUserId !== sub.user.id) {
      res.status(403).json({ success: false, error: "Subscription owner mismatch" });
      return;
    }
    if (reqConnId && reqConnId !== sub.connectionId) {
      res.status(403).json({ success: false, error: "Subscription owner mismatch" });
      return;
    }
    subscriptions.delete(subscriptionId);
    subscriptionByKey.delete(sub.key);
    res.status(204).send();
  });

  router.post("/api/live-query/write", async (req: Request, res: Response) => {
    try {
      const resource = String(req.body?.resource || "");
      const action = String(req.body?.action || "create");
      const scoped = getScopedModels(models, {
        user: (req as any).user,
        organization: (req as any).organization,
      });
      const repo = scoped[resource];
      if (!repo) {
        res.status(404).json({ success: false, error: \`Unknown resource: \${resource}\` });
        return;
      }
      let result: any;
      if (action === "create") result = await repo.create(req.body?.data || {});
      else if (action === "update") result = await repo.updateOne(req.body?.query || {}, req.body?.data || {});
      else if (action === "delete" || action === "remove") result = await repo.deleteOne(req.body?.query || {});
      else {
        res.status(400).json({ success: false, error: \`Unsupported action: \${action}\` });
        return;
      }
      liveQueryEvents.emit("mutation", { resource });
      res.json(result);
    } catch (err) {
      sendPolicyError(res, err);
    }
  });

  return router;
}
`,
    },
  ];
}
