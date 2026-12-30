import type { StudioSnapshot } from "../../commands/snapshot.js";
import type { GeneratedFile } from "../types.js";
import { hoistAndRewriteLibImports } from "../../__generated__/sandbox-compiler/index.js";

export function toSafeIdentifier(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  return /^[0-9]/.test(cleaned) ? `_${cleaned}` : cleaned || "item";
}

function stripExportDefault(code: string): string {
  const trimmed = code.trim();
  const replaced = trimmed.replace(
    /export\s+default\s+(async\s+)?function(\s+[a-zA-Z0-9_$]*)?\s*\(([^)]*)\)/,
    (_m, isAsync, _name, params) => {
      const typedParams = params
        .split(",")
        .map((p: string) => p.trim())
        .filter(Boolean)
        .map((p: string) => (p.includes(":") ? p : `${p}: any`))
        .join(", ");
      return `${isAsync || "async "}function (${typedParams})`;
    }
  );
  return replaced;
}

function emitDurableFlowEngineFile(): GeneratedFile {
  return {
    path: "src/lib/flow-engine.ts",
    content: `import crypto from "node:crypto";
import { Router, type Request, type Response } from "express";
import type { ClientSession, Db } from "mongodb";
import { Queue, Worker, type Job } from "bullmq";
import { Redis } from "ioredis";
import type { BackantContext } from "./context.js";

export const FLOW_RUNS_COLLECTION = "flow_runs";
export const FLOW_NODE_RUNS_COLLECTION = "flow_node_runs";
export const FLOW_OUTBOX_COLLECTION = "flow_outbox";
export const FLOW_EXECUTION_QUEUE = "flow-execution-queue";
const FLOW_CANCEL_CHANNEL = "backant:flow:cancel";

export type FlowRunStatus =
  | "queued"
  | "running"
  | "waiting"
  | "completed"
  | "failed"
  | "cancelled";

export interface FlowNodeRunRecord {
  executionId: string;
  logicalNodePath: string;
  nodeId: string;
  nodeName?: string;
  nodeType?: string;
  status: "pending" | "running" | "waiting" | "completed" | "failed" | "skipped";
  attempt: number;
  idempotencyKey: string;
  branchDecision?: string | boolean | null;
  matchedCaseIndex?: number | null;
  loopIteration?: number;
  parallelBranch?: string;
  resumeAt?: number | null;
  input?: any;
  output?: any;
  error?: string;
  startedAt?: number;
  finishedAt?: number;
  durationMs?: number;
  updatedAt?: number;
}

export interface FlowOutboxRecord {
  outboxId: string;
  executionId: string;
  jobId: string;
  queueName: string;
  payload: { executionId: string; resumeGeneration?: number };
  status: "pending" | "dispatched" | "failed";
  attempts: number;
  createdAt: number;
  dispatchedAt?: number;
  lastError?: string;
}

export class DurableWaitSignal extends Error {
  constructor(
    public readonly nodeId: string,
    public readonly logicalNodePath: string,
    public readonly resumeAt: number,
    public readonly delayMs: number
  ) {
    super(\`Waiting at delay node \${nodeId}\`);
    this.name = "DurableWaitSignal";
  }
}

export class HumanPauseSignal extends Error {
  constructor(
    public readonly nodeId: string,
    public readonly logicalNodePath: string,
    public readonly assignee: string,
    public readonly varName: string,
    public readonly timeoutMs?: number,
    public readonly onTimeout?: string,
    public readonly reason?: string,
    public readonly reviewPayload?: unknown
  ) {
    super(\`Paused at human gate \${nodeId}\`);
    this.name = "HumanPauseSignal";
  }
}

export class FencingMismatchError extends Error {
  constructor(executionId: string) {
    super(\`Execution ownership lost for \${executionId}\`);
    this.name = "FencingMismatchError";
  }
}

export interface FlowRateLimitPolicy {
  maxRequests: number;
  perMs: number;
}

export async function runWithConcurrencyAndPacing<T, R>(
  items: T[],
  policy: { maxConcurrency?: number; rateLimit?: FlowRateLimitPolicy },
  parentSignal: AbortSignal | undefined,
  worker: (item: T, index: number, childSignal: AbortSignal) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return [];
  if (parentSignal?.aborted) {
    throw parentSignal.reason instanceof Error
      ? parentSignal.reason
      : new Error("Flow execution aborted");
  }
  const limit =
    typeof policy.maxConcurrency === "number" && policy.maxConcurrency >= 1
      ? Math.min(policy.maxConcurrency, items.length)
      : items.length;
  const childController = new AbortController();
  const dispatchStop = new AbortController();
  let stopDispatching = false;
  const onParentAbort = () => {
    stopDispatching = true;
    if (!dispatchStop.signal.aborted) dispatchStop.abort(parentSignal?.reason);
    if (!childController.signal.aborted) childController.abort(parentSignal?.reason);
  };
  parentSignal?.addEventListener("abort", onParentAbort, { once: true });

  const timestamps: number[] = [];
  let pacerChain: Promise<void> = Promise.resolve();
  const sleepOrStop = (ms: number) =>
    new Promise<void>((resolve) => {
      if (stopDispatching || dispatchStop.signal.aborted) return resolve();
      const onStop = () => {
        clearTimeout(t);
        resolve();
      };
      const t = setTimeout(() => {
        dispatchStop.signal.removeEventListener("abort", onStop);
        resolve();
      }, ms);
      dispatchStop.signal.addEventListener("abort", onStop, { once: true });
    });

  const acquireSlot = async (): Promise<boolean> => {
    if (stopDispatching || dispatchStop.signal.aborted) return false;
    if (!policy.rateLimit) return true;
    const { maxRequests, perMs } = policy.rateLimit;
    let granted = false;
    const ticket = pacerChain.then(async () => {
      while (!stopDispatching && !dispatchStop.signal.aborted) {
        const now = Date.now();
        while (timestamps.length > 0 && now - timestamps[0] >= perMs) timestamps.shift();
        if (timestamps.length < maxRequests) {
          timestamps.push(now);
          granted = true;
          return;
        }
        await sleepOrStop(Math.max(1, timestamps[0] + perMs - now));
      }
    });
    pacerChain = ticket.catch(() => {});
    await ticket;
    return granted && !stopDispatching && !dispatchStop.signal.aborted;
  };

  const results = new Array<R>(items.length);
  let nextIdx = 0;
  let hardErr: any = null;
  let humanPause: HumanPauseSignal | null = null;
  let earliestWait: DurableWaitSignal | null = null;

  const poolRunner = async () => {
    while (!stopDispatching && !dispatchStop.signal.aborted) {
      const idx = nextIdx++;
      if (idx >= items.length) return;
      if (!(await acquireSlot())) return;
      try {
        results[idx] = await worker(items[idx], idx, childController.signal);
      } catch (err: any) {
        stopDispatching = true;
        if (!dispatchStop.signal.aborted) dispatchStop.abort();
        if (err instanceof DurableWaitSignal) {
          if (!earliestWait || err.resumeAt < earliestWait.resumeAt) earliestWait = err;
        } else if (err instanceof HumanPauseSignal) {
          if (!humanPause) humanPause = err;
        } else {
          if (!hardErr) hardErr = err;
          if (!childController.signal.aborted) childController.abort(err);
        }
        return;
      }
    }
  };

  try {
    const runners: Promise<void>[] = [];
    for (let i = 0; i < limit; i++) runners.push(poolRunner());
    await Promise.allSettled(runners);
  } finally {
    parentSignal?.removeEventListener("abort", onParentAbort);
  }
  if (hardErr) throw hardErr;
  if (humanPause) throw humanPause;
  if (earliestWait) throw earliestWait;
  return results;
}

export function buildNodeIdempotencyKey(executionId: string, logicalNodePath: string): string {
  return \`\${executionId}_\${logicalNodePath}\`;
}

export function buildFlowBullJobId(
  executionId: string,
  kind: "run" | "resume" | "recover" = "run",
  seq?: number
): string {
  const safe = executionId.replace(/:/g, "_");
  return kind === "run" ? \`flow_\${safe}\` : \`flow_\${safe}_\${kind}_\${seq ?? 0}\`;
}

export interface DurableExecutionHooks {
  executionId: string;
  signal: AbortSignal;
  getNodeRun(logicalNodePath: string): FlowNodeRunRecord | undefined;
  recordStart(init: {
    logicalNodePath: string;
    nodeId: string;
    nodeName?: string;
    nodeType?: string;
    loopIteration?: number;
    parallelBranch?: string;
    input?: any;
  }): Promise<{ attempt: number; idempotencyKey: string }>;
  checkpoint(record: Omit<FlowNodeRunRecord, "executionId" | "idempotencyKey"> & { idempotencyKey?: string }): Promise<void>;
  getHumanDecision(logicalNodePath: string): { decision?: any; actor?: string; timedOut?: boolean } | undefined;
}

async function withMongoTx<T>(db: Db, fn: (session?: ClientSession) => Promise<T>): Promise<T> {
  const client = (db as any).client;
  if (!client || typeof client.startSession !== "function") return fn(undefined);
  const session: ClientSession = client.startSession();
  try {
    let out!: T;
    await session.withTransaction(async () => {
      out = await fn(session);
    });
    return out;
  } catch (err: any) {
    const msg = String(err?.message || "");
    if (err?.code === 20 || msg.includes("Transaction numbers are only allowed")) {
      return fn(undefined);
    }
    throw err;
  } finally {
    await session.endSession().catch(() => {});
  }
}

export interface DurableFlowEngine {
  trigger(flowId: string, reqLike: BackantContext["req"]): Promise<{ executionId: string; jobId: string; status: FlowRunStatus }>;
  waitForRun(executionId: string, maxWaitMs?: number, disconnectSignal?: AbortSignal): Promise<{ settled: boolean; run: any }>;
  getRunDetails(executionId: string): Promise<{ run: any; nodeRuns: FlowNodeRunRecord[] } | null>;
  cancelRun(executionId: string): Promise<{ cancelled: boolean; status: string }>;
  resumeRun(executionId: string, decision: any, actor: string, expectedResumeGen?: number): Promise<{ ok: boolean; status?: string; code?: string; error?: string; resumeGeneration?: number }>;
  replayRun(executionId: string, opts?: { fromNodeId?: string; fromLogicalPath?: string; expectedResumeGen?: number }): Promise<{ ok: boolean; status?: string; code?: string; error?: string; resumeGeneration?: number }>;
  reconcile(): Promise<{ dispatchedOutbox: number; recoveredLeases: number; resumedDueWaits: number }>;
  close(): Promise<void>;
}

export async function createDurableFlowEngine(opts: {
  db: Db;
  redisUrl: string;
  flows: Record<string, (ctx: BackantContext, hooks?: DurableExecutionHooks) => Promise<any>>;
  flowSnapshots: Record<string, any>;
  buildContext: (triggerReq: BackantContext["req"], signal: AbortSignal) => BackantContext;
}): Promise<DurableFlowEngine> {
  const { db, redisUrl, flows, flowSnapshots, buildContext } = opts;
  const leaseTtlMs = Math.max(5_000, Number(process.env.FLOW_LEASE_TTL_MS || 30_000));
  const defaultDeadlineMs = Math.max(1_000, Number(process.env.FLOW_DEFAULT_DEADLINE_MS || 7_200_000));
  const workerId = \`standalone_flow_worker_\${process.pid}_\${crypto.randomUUID().slice(0, 8)}\`;

  await Promise.all([
    db.collection(FLOW_RUNS_COLLECTION).createIndex({ executionId: 1 }, { unique: true }),
    db.collection(FLOW_RUNS_COLLECTION).createIndex({ status: 1, leaseExpiresAt: 1 }),
    db.collection(FLOW_RUNS_COLLECTION).createIndex({ status: 1, resumeAt: 1 }),
    db.collection(FLOW_NODE_RUNS_COLLECTION).createIndex({ executionId: 1, logicalNodePath: 1 }, { unique: true }),
    db.collection(FLOW_NODE_RUNS_COLLECTION).createIndex({ executionId: 1, status: 1 }),
    db.collection(FLOW_OUTBOX_COLLECTION).createIndex({ outboxId: 1 }, { unique: true }),
    db.collection(FLOW_OUTBOX_COLLECTION).createIndex({ status: 1, createdAt: 1 }),
  ]);

  const connection = new Redis(redisUrl, { maxRetriesPerRequest: null });
  const cancelSub = connection.duplicate();
  const activeControllers = new Map<string, Set<AbortController>>();

  await cancelSub.subscribe(FLOW_CANCEL_CHANNEL).catch(() => {});
  cancelSub.on("message", (_ch, raw) => {
    try {
      const parsed = JSON.parse(raw);
      const set = activeControllers.get(parsed?.executionId);
      if (set) {
        for (const c of set) c.abort(new Error("FLOW_CANCELLED"));
      }
    } catch {}
  });

  const queue = new Queue(FLOW_EXECUTION_QUEUE, {
    connection: connection as any,
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: "exponential", delay: 1000 },
      removeOnComplete: 1000,
      removeOnFail: 2000,
    },
  });

  async function dispatchOutbox(outbox: FlowOutboxRecord): Promise<void> {
    if (outbox.jobId.includes(":")) {
      throw new Error(\`Colon forbidden in BullMQ jobId: \${outbox.jobId}\`);
    }
    await queue.add("flow-run", outbox.payload, { jobId: outbox.jobId });
    await db.collection(FLOW_OUTBOX_COLLECTION).updateOne(
      { outboxId: outbox.outboxId },
      { $set: { status: "dispatched", dispatchedAt: Date.now() }, $inc: { attempts: 1 } }
    );
  }

  async function claimRun(executionId: string): Promise<any | null> {
    const now = Date.now();
    return withMongoTx(db, async (session) => {
      const sOpts = session ? { session } : undefined;
      const cur: any = await db.collection(FLOW_RUNS_COLLECTION).findOne({ executionId }, sOpts);
      if (!cur) return null;
      const isQueued = cur.status === "queued";
      const isExpired = cur.status === "running" && (cur.leaseExpiresAt == null || cur.leaseExpiresAt < now);
      if (!isQueued && !isExpired) return null;

      return db.collection(FLOW_RUNS_COLLECTION).findOneAndUpdate(
        { executionId, fencingToken: cur.fencingToken ?? 0, status: cur.status },
        {
          $set: {
            status: "running",
            leaseOwner: workerId,
            leaseExpiresAt: now + leaseTtlMs,
            activeClaimedAt: now,
            startedAt: cur.startedAt ?? now,
            updatedAt: now,
          },
          $inc: { fencingToken: 1 },
        },
        { ...sOpts, returnDocument: "after" }
      );
    });
  }

  const worker = new Worker(
    FLOW_EXECUTION_QUEUE,
    async (job: Job<{ executionId: string; resumeGeneration?: number }>) => {
      const { executionId, resumeGeneration } = job.data;
      if (typeof resumeGeneration === "number") {
        const now = Date.now();
        const resumed = await db.collection(FLOW_RUNS_COLLECTION).updateOne(
          {
            executionId,
            status: "waiting",
            resumeGeneration,
            $or: [{ resumeAt: null }, { resumeAt: { $lte: now } }],
          },
          { $set: { status: "queued", resumeAt: null, updatedAt: now } }
        );
        if (resumed.matchedCount === 0) return { skipped: true };
      }

      const run = await claimRun(executionId);
      if (!run) return { skipped: true };

      const fencingToken: number = run.fencingToken ?? 1;
      const fn = flows[run.flowId];
      if (!fn) {
        await db.collection(FLOW_RUNS_COLLECTION).updateOne(
          { executionId, status: "running", fencingToken },
          { $set: { status: "failed", error: \`Unknown flow: \${run.flowId}\`, leaseOwner: null, leaseExpiresAt: null, finishedAt: Date.now() } }
        );
        return { failed: true };
      }

      if (typeof run.remainingExecutionMs === "number" && run.remainingExecutionMs <= 0) {
        await db.collection(FLOW_RUNS_COLLECTION).updateOne(
          { executionId, status: "running", fencingToken },
          { $set: { status: "failed", error: "Flow deadline exceeded", errorCode: "FLOW_DEADLINE_EXCEEDED", leaseOwner: null, leaseExpiresAt: null, finishedAt: Date.now() } }
        );
        return { failed: true };
      }

      const controller = new AbortController();
      let set = activeControllers.get(executionId);
      if (!set) {
        set = new Set();
        activeControllers.set(executionId, set);
      }
      set.add(controller);

      const deadlineTimer =
        typeof run.remainingExecutionMs === "number"
          ? setTimeout(() => controller.abort(new Error("FLOW_DEADLINE_EXCEEDED")), run.remainingExecutionMs)
          : null;

      const heartbeat = setInterval(async () => {
        const now = Date.now();
        const res = await db.collection(FLOW_RUNS_COLLECTION).updateOne(
          { executionId, status: "running", leaseOwner: workerId, fencingToken },
          { $set: { leaseExpiresAt: now + leaseTtlMs, updatedAt: now } }
        );
        if (res.matchedCount === 0) controller.abort(new FencingMismatchError(executionId));
      }, Math.max(1000, Math.floor(leaseTtlMs / 3)));

      try {
        const priorNodes = (await db
          .collection(FLOW_NODE_RUNS_COLLECTION)
          .find({ executionId })
          .toArray()) as unknown as FlowNodeRunRecord[];
        const nodeMap = new Map<string, FlowNodeRunRecord>(
          priorNodes.map((n) => [n.logicalNodePath, n])
        );

        const hooks: DurableExecutionHooks = {
          executionId,
          signal: controller.signal,
          getNodeRun: (p) => nodeMap.get(p),
          getHumanDecision: (p) => run.humanDecisions?.[p],
          recordStart: async (init) => {
            const stableKey = buildNodeIdempotencyKey(executionId, init.logicalNodePath);
            return withMongoTx(db, async (session) => {
              const sOpts = session ? { session } : undefined;
              const check = await db.collection(FLOW_RUNS_COLLECTION).updateOne(
                { executionId, status: "running", fencingToken },
                { $set: { updatedAt: Date.now() } },
                sOpts
              );
              if (check.matchedCount === 0) throw new FencingMismatchError(executionId);
              const prev = nodeMap.get(init.logicalNodePath);
              const attempt = (prev?.attempt ?? 0) + 1;
              const now = Date.now();
              await db.collection(FLOW_NODE_RUNS_COLLECTION).updateOne(
                { executionId, logicalNodePath: init.logicalNodePath },
                {
                  $set: { ...init, status: "running", attempt, startedAt: now, updatedAt: now },
                  $setOnInsert: { executionId, logicalNodePath: init.logicalNodePath, idempotencyKey: stableKey },
                },
                { ...sOpts, upsert: true }
              );
              nodeMap.set(init.logicalNodePath, {
                ...(prev || ({} as any)),
                ...init,
                executionId,
                status: "running",
                attempt,
                idempotencyKey: stableKey,
                startedAt: now,
              });
              return { attempt, idempotencyKey: stableKey };
            });
          },
          checkpoint: async (rec) => {
            const stableKey = rec.idempotencyKey || buildNodeIdempotencyKey(executionId, rec.logicalNodePath);
            await withMongoTx(db, async (session) => {
              const sOpts = session ? { session } : undefined;
              const check = await db.collection(FLOW_RUNS_COLLECTION).updateOne(
                { executionId, status: "running", fencingToken },
                { $set: { updatedAt: Date.now() }, $inc: { stepCount: 1 } },
                sOpts
              );
              if (check.matchedCount === 0) throw new FencingMismatchError(executionId);
              const full: FlowNodeRunRecord = {
                ...rec,
                executionId,
                idempotencyKey: stableKey,
                updatedAt: Date.now(),
              };
              await db.collection(FLOW_NODE_RUNS_COLLECTION).updateOne(
                { executionId, logicalNodePath: rec.logicalNodePath },
                { $set: full },
                { ...sOpts, upsert: true }
              );
              nodeMap.set(rec.logicalNodePath, full);
            });
          },
        };

        const ctx = buildContext(run.triggerReq, controller.signal);
        const output = await fn(ctx, hooks);
        const now = Date.now();
        const elapsed = run.activeClaimedAt ? Math.max(0, now - run.activeClaimedAt) : 0;
        const nextRemaining =
          typeof run.remainingExecutionMs === "number"
            ? Math.max(0, run.remainingExecutionMs - elapsed)
            : null;

        await db.collection(FLOW_RUNS_COLLECTION).updateOne(
          { executionId, status: "running", fencingToken },
          {
            $set: {
              status: "completed",
              output,
              leaseOwner: null,
              leaseExpiresAt: null,
              remainingExecutionMs: nextRemaining,
              finishedAt: now,
              updatedAt: now,
            },
          }
        );
        return { completed: true };
      } catch (err: any) {
        if (err instanceof DurableWaitSignal || err instanceof HumanPauseSignal) {
          const now = Date.now();
          const elapsed = run.activeClaimedAt ? Math.max(0, now - run.activeClaimedAt) : 0;
          const nextRemaining =
            typeof run.remainingExecutionMs === "number"
              ? Math.max(0, run.remainingExecutionMs - elapsed)
              : null;
          const resumeAt =
            err instanceof DurableWaitSignal
              ? err.resumeAt
              : typeof err.timeoutMs === "number" && err.timeoutMs > 0
                ? now + err.timeoutMs
                : null;
          const pausedGate =
            err instanceof DurableWaitSignal
              ? { kind: "delay", nodeId: err.nodeId, logicalNodePath: err.logicalNodePath, createdAt: now }
              : {
                  kind: "human",
                  nodeId: err.nodeId,
                  logicalNodePath: err.logicalNodePath,
                  assignee: err.assignee,
                  varName: err.varName,
                  timeoutMs: err.timeoutMs,
                  onTimeout: err.onTimeout,
                  reason: err.reason,
                  ...(err.reviewPayload !== undefined ? { reviewPayload: err.reviewPayload } : {}),
                  createdAt: now,
                };

          const updated: any = await db.collection(FLOW_RUNS_COLLECTION).findOneAndUpdate(
            { executionId, status: "running", fencingToken },
            {
              $set: {
                status: "waiting",
                leaseOwner: null,
                leaseExpiresAt: null,
                remainingExecutionMs: nextRemaining,
                resumeAt,
                pausedGate,
                updatedAt: now,
              },
              $inc: { resumeGeneration: 1 },
            },
            { returnDocument: "after" }
          );
          if (updated) {
            await db.collection(FLOW_NODE_RUNS_COLLECTION).updateOne(
              { executionId, logicalNodePath: err.logicalNodePath },
              {
                $set: {
                  nodeId: err.nodeId,
                  status: "waiting",
                  resumeAt,
                  updatedAt: now,
                },
                $setOnInsert: {
                  executionId,
                  logicalNodePath: err.logicalNodePath,
                  idempotencyKey: buildNodeIdempotencyKey(executionId, err.logicalNodePath),
                  attempt: 1,
                },
              },
              { upsert: true }
            );
            if (typeof resumeAt === "number") {
              const rJobId = buildFlowBullJobId(executionId, "resume", updated.resumeGeneration);
              await queue.add(
                "flow-resume",
                { executionId, resumeGeneration: updated.resumeGeneration },
                { jobId: rJobId, delay: Math.max(0, resumeAt - Date.now()) }
              );
            }
          }
          return { waiting: true };
        }

        if (err instanceof FencingMismatchError) {
          return { skipped: true };
        }

        if (String(err?.message || "").includes("FLOW_CANCELLED")) {
          return { cancelled: true };
        }

        await db.collection(FLOW_RUNS_COLLECTION).updateOne(
          { executionId, status: "running", fencingToken },
          {
            $set: {
              status: "failed",
              error: err?.message || String(err),
              leaseOwner: null,
              leaseExpiresAt: null,
              finishedAt: Date.now(),
              updatedAt: Date.now(),
            },
          }
        );
        throw err;
      } finally {
        clearInterval(heartbeat);
        if (deadlineTimer) clearTimeout(deadlineTimer);
        const s = activeControllers.get(executionId);
        if (s) {
          s.delete(controller);
          if (s.size === 0) activeControllers.delete(executionId);
        }
      }
    },
    { connection: connection as any, concurrency: Math.max(2, Number(process.env.BULLMQ_CONCURRENCY || 4)) }
  );

  const engine: DurableFlowEngine = {
    async trigger(flowId, reqLike) {
      const safeSlug = flowId.replace(/[^a-zA-Z0-9_-]/g, "_");
      const executionId = \`flow_\${safeSlug}_\${Date.now()}_\${crypto.randomUUID().slice(0, 8)}\`;
      const jobId = buildFlowBullJobId(executionId, "run");
      const now = Date.now();
      const snapshot = flowSnapshots[flowId] ? JSON.parse(JSON.stringify(flowSnapshots[flowId])) : null;
      const deadlineMs = snapshot?.flowDeadlineMs ?? defaultDeadlineMs;

      const runDoc = {
        executionId,
        flowId,
        flowSnapshot: snapshot,
        triggerReq: {
          method: reqLike.method,
          path: reqLike.path,
          params: reqLike.params,
          query: reqLike.query,
          body: reqLike.body,
          headers: reqLike.headers,
          user: reqLike.user,
        },
        status: "queued" as FlowRunStatus,
        fencingToken: 0,
        leaseOwner: null,
        leaseExpiresAt: null,
        resumeGeneration: 0,
        resumeAt: null,
        pausedGate: null,
        humanDecisions: {},
        flowDeadlineMs: deadlineMs,
        remainingExecutionMs: deadlineMs,
        stepCount: 0,
        createdAt: now,
        updatedAt: now,
      };

      const outbox: FlowOutboxRecord = {
        outboxId: jobId,
        executionId,
        jobId,
        queueName: FLOW_EXECUTION_QUEUE,
        payload: { executionId },
        status: "pending",
        attempts: 0,
        createdAt: now,
      };

      await withMongoTx(db, async (session) => {
        const sOpts = session ? { session } : undefined;
        await db.collection(FLOW_RUNS_COLLECTION).insertOne(runDoc as any, sOpts);
        await db.collection(FLOW_OUTBOX_COLLECTION).insertOne(outbox as any, sOpts);
      });

      try {
        await dispatchOutbox(outbox);
      } catch {
        // Reconciler will dispatch pending outbox item
      }

      return { executionId, jobId, status: "queued" };
    },

    async waitForRun(executionId, maxWaitMs = 15_000, disconnectSignal) {
      const deadline = Date.now() + Math.min(30_000, Math.max(50, maxWaitMs));
      while (Date.now() <= deadline) {
        if (disconnectSignal?.aborted) {
          const run = await db.collection(FLOW_RUNS_COLLECTION).findOne({ executionId });
          return { settled: false, run };
        }
        const run: any = await db.collection(FLOW_RUNS_COLLECTION).findOne({ executionId });
        if (!run) return { settled: false, run: null };
        if (["completed", "failed", "cancelled", "waiting"].includes(run.status)) {
          return { settled: true, run };
        }
        await new Promise((r) => setTimeout(r, 30));
      }
      const run = await db.collection(FLOW_RUNS_COLLECTION).findOne({ executionId });
      return { settled: false, run };
    },

    async getRunDetails(executionId) {
      const run: any = await db
        .collection(FLOW_RUNS_COLLECTION)
        .findOne({ executionId }, { projection: { flowSnapshot: 0 } });
      if (!run) return null;
      const nodeRuns = (await db
        .collection(FLOW_NODE_RUNS_COLLECTION)
        .find({ executionId })
        .sort({ startedAt: 1 })
        .toArray()) as unknown as FlowNodeRunRecord[];
      return { run, nodeRuns };
    },

    async cancelRun(executionId) {
      const now = Date.now();
      const updated: any = await db.collection(FLOW_RUNS_COLLECTION).findOneAndUpdate(
        { executionId, status: { $in: ["queued", "running", "waiting"] } },
        {
          $set: {
            status: "cancelled",
            leaseOwner: null,
            leaseExpiresAt: null,
            resumeAt: null,
            pausedGate: null,
            finishedAt: now,
            updatedAt: now,
          },
          $inc: { fencingToken: 1, resumeGeneration: 1 },
        },
        { returnDocument: "after" }
      );
      if (updated) {
        await connection.publish(FLOW_CANCEL_CHANNEL, JSON.stringify({ executionId })).catch(() => {});
        return { cancelled: true, status: "cancelled" };
      }
      const existing: any = await db.collection(FLOW_RUNS_COLLECTION).findOne({ executionId });
      return { cancelled: false, status: existing?.status || "not_found" };
    },

    async resumeRun(executionId, decision, actor, expectedResumeGen) {
      const now = Date.now();
      const res = await withMongoTx(db, async (session) => {
        const sOpts = session ? { session } : undefined;
        const run: any = await db.collection(FLOW_RUNS_COLLECTION).findOne({ executionId }, sOpts);
        if (!run) return { ok: false, code: "NOT_FOUND", error: "Flow run not found" };
        if (run.status !== "waiting" || run.pausedGate?.kind !== "human") {
          return { ok: false, code: "NOT_WAITING", error: "Run is not waiting at a human gate" };
        }
        if (expectedResumeGen !== undefined && run.resumeGeneration !== expectedResumeGen) {
          return { ok: false, code: "STALE_GENERATION", error: "Stale resumeGeneration" };
        }
        const assignee = run.pausedGate.assignee;
        if (
          assignee &&
          assignee !== "studio" &&
          assignee !== "any" &&
          assignee !== "*" &&
          actor !== assignee
        ) {
          return { ok: false, code: "FORBIDDEN_ASSIGNEE", error: "Unauthorized assignee" };
        }
        const nextGen = (run.resumeGeneration ?? 0) + 1;
        const decisions = {
          ...(run.humanDecisions || {}),
          [run.pausedGate.logicalNodePath]: { decision, actor, decidedAt: now },
        };
        const upd = await db.collection(FLOW_RUNS_COLLECTION).updateOne(
          { executionId, status: "waiting", resumeGeneration: run.resumeGeneration },
          {
            $set: {
              status: "queued",
              resumeGeneration: nextGen,
              resumeAt: null,
              pausedGate: null,
              humanDecisions: decisions,
              updatedAt: now,
            },
          },
          sOpts
        );
        if (upd.matchedCount === 0) {
          return { ok: false, code: "STALE_GENERATION", error: "Concurrent resume processed" };
        }
        const jobId = buildFlowBullJobId(executionId, "resume", nextGen);
        const outbox: FlowOutboxRecord = {
          outboxId: jobId,
          executionId,
          jobId,
          queueName: FLOW_EXECUTION_QUEUE,
          payload: { executionId },
          status: "pending",
          attempts: 0,
          createdAt: now,
        };
        await db.collection(FLOW_OUTBOX_COLLECTION).insertOne(outbox as any, sOpts);
        return { ok: true, outbox, resumeGeneration: nextGen };
      });

      if (!res.ok) return res;
      if ((res as any).outbox) {
        await dispatchOutbox((res as any).outbox).catch(() => {});
      }
      return { ok: true, status: "queued", resumeGeneration: (res as any).resumeGeneration };
    },

    async replayRun(executionId, replayOpts) {
      const now = Date.now();
      const fromLogicalPath = replayOpts?.fromLogicalPath?.trim() || undefined;
      const fromNodeId = replayOpts?.fromNodeId?.trim() || undefined;
      const res = await withMongoTx(db, async (session) => {
        const sOpts = session ? { session } : undefined;
        const run: any = await db.collection(FLOW_RUNS_COLLECTION).findOne({ executionId }, sOpts);
        if (!run) return { ok: false, code: "NOT_FOUND", error: "Flow run not found" };
        if (run.status !== "failed") {
          return { ok: false, code: "NOT_FAILED", error: \`Only failed flow runs can be replayed (current status: \${run.status})\` };
        }
        if (replayOpts?.expectedResumeGen !== undefined && (run.resumeGeneration ?? 0) !== replayOpts.expectedResumeGen) {
          return { ok: false, code: "STALE_GENERATION", error: "Stale resumeGeneration" };
        }
        const nodeRuns: any[] = await db.collection(FLOW_NODE_RUNS_COLLECTION).find({ executionId }, sOpts).toArray();
        const resetPaths = new Set<string>(nodeRuns.filter((n) => n.status !== "completed").map((n) => String(n.logicalNodePath)));
        if (fromLogicalPath) {
          const matched = nodeRuns.some((n) => n.logicalNodePath === fromLogicalPath);
          if (!matched && !run.flowSnapshot?.nodes?.[fromLogicalPath]) {
            return { ok: false, code: "INVALID_TARGET", error: \`Replay logical path "\${fromLogicalPath}" not found\` };
          }
          resetPaths.add(fromLogicalPath);
          const bracketIdx = fromLogicalPath.lastIndexOf(".");
          const containerPrefix = bracketIdx > 0 ? fromLogicalPath.slice(0, bracketIdx).replace(/\\[\\d+\\]$/, "").replace(/\\.branch\\([^)]+\\)$/, "") : "";
          if (containerPrefix) resetPaths.add(containerPrefix);
          for (const nr of nodeRuns) {
            if (String(nr.logicalNodePath).startsWith(fromLogicalPath + ".") || String(nr.logicalNodePath).startsWith(fromLogicalPath + "[")) {
              resetPaths.add(String(nr.logicalNodePath));
            }
          }
        } else if (fromNodeId) {
          for (const nr of nodeRuns) {
            if (nr.nodeId === fromNodeId) resetPaths.add(String(nr.logicalNodePath));
          }
        }
        const nextGen = (run.resumeGeneration ?? 0) + 1;
        const upd = await db.collection(FLOW_RUNS_COLLECTION).updateOne(
          { executionId, status: "failed", resumeGeneration: run.resumeGeneration ?? 0 },
          {
            $set: {
              status: "queued",
              resumeGeneration: nextGen,
              resumeAt: null,
              pausedGate: null,
              leaseOwner: null,
              leaseExpiresAt: null,
              remainingExecutionMs: run.flowDeadlineMs ?? defaultDeadlineMs,
              updatedAt: now,
            },
            $unset: { error: "", errorCode: "", finishedAt: "" },
          },
          sOpts
        );
        if (upd.matchedCount === 0) {
          return { ok: false, code: "STALE_GENERATION", error: "Concurrent replay already processed" };
        }
        if (resetPaths.size > 0) {
          await db.collection(FLOW_NODE_RUNS_COLLECTION).updateMany(
            { executionId, logicalNodePath: { $in: Array.from(resetPaths) } },
            {
              $set: { status: "pending", updatedAt: now },
              $unset: { error: "", output: "", branchDecision: "", startedAt: "", finishedAt: "", durationMs: "", resumeAt: "" },
            },
            sOpts
          );
        }
        const jobId = buildFlowBullJobId(executionId, "resume", nextGen);
        const outbox: FlowOutboxRecord = {
          outboxId: jobId,
          executionId,
          jobId,
          queueName: FLOW_EXECUTION_QUEUE,
          payload: { executionId },
          status: "pending",
          attempts: 0,
          createdAt: now,
        };
        await db.collection(FLOW_OUTBOX_COLLECTION).insertOne(outbox as any, sOpts);
        return { ok: true, outbox, resumeGeneration: nextGen };
      });
      if (!res.ok) return res;
      if ((res as any).outbox) {
        await dispatchOutbox((res as any).outbox).catch(() => {});
      }
      return { ok: true, status: "queued", resumeGeneration: (res as any).resumeGeneration };
    },

    async reconcile() {
      const now = Date.now();
      let dispatchedOutbox = 0;
      let recoveredLeases = 0;
      let resumedDueWaits = 0;

      const pending = (await db
        .collection(FLOW_OUTBOX_COLLECTION)
        .find({ status: "pending", createdAt: { $lte: now - 2000 } })
        .limit(100)
        .toArray()) as unknown as FlowOutboxRecord[];
      for (const item of pending) {
        try {
          await dispatchOutbox(item);
          dispatchedOutbox++;
        } catch {}
      }

      const expired: any[] = await db
        .collection(FLOW_RUNS_COLLECTION)
        .find({ status: "running", leaseExpiresAt: { $lt: now } })
        .limit(100)
        .toArray();
      for (const r of expired) {
        const jobId = buildFlowBullJobId(r.executionId, "recover", (r.fencingToken ?? 0) + 1);
        await queue.add("flow-recover", { executionId: r.executionId }, { jobId }).catch(() => {});
        recoveredLeases++;
      }

      const dueWaits: any[] = await db
        .collection(FLOW_RUNS_COLLECTION)
        .find({ status: "waiting", resumeAt: { $ne: null, $lte: now } })
        .limit(100)
        .toArray();
      for (const r of dueWaits) {
        const gen = r.resumeGeneration ?? 0;
        const jobId = buildFlowBullJobId(r.executionId, "resume", gen);
        await queue.add("flow-resume", { executionId: r.executionId, resumeGeneration: gen }, { jobId }).catch(() => {});
        resumedDueWaits++;
      }

      return { dispatchedOutbox, recoveredLeases, resumedDueWaits };
    },

    async close() {
      clearInterval(reconcileTimer);
      await worker.close();
      await queue.close();
      await cancelSub.quit().catch(() => {});
      await connection.quit();
    },
  };

  const reconcileTimer = setInterval(() => {
    void engine.reconcile().catch(() => {});
  }, 15_000);
  if (typeof reconcileTimer.unref === "function") reconcileTimer.unref();

  return engine;
}

export function createFlowRunsRouter(engine: DurableFlowEngine): Router {
  const router = Router();

  router.get("/flows/runs/:runId", async (req: Request, res: Response) => {
    const details = await engine.getRunDetails(String(req.params.runId));
    if (!details) {
      res.status(404).json({ ok: false, success: false, error: "Flow run not found" });
      return;
    }
    res.json({
      ok: true,
      success: true,
      runId: details.run.executionId,
      executionId: details.run.executionId,
      flowId: details.run.flowId,
      status: details.run.status,
      output: details.run.output ?? null,
      error: details.run.error ?? null,
      stepCount: details.run.stepCount ?? 0,
      pausedGate: details.run.pausedGate ?? null,
      resumeAt: details.run.resumeAt ?? null,
      nodeRuns: details.nodeRuns,
    });
  });

  router.post("/flows/runs/:runId/cancel", async (req: Request, res: Response) => {
    const out = await engine.cancelRun(String(req.params.runId));
    if (out.status === "not_found") {
      res.status(404).json({ ok: false, success: false, error: "Flow run not found" });
      return;
    }
    res.json({ ok: true, success: true, ...out, runId: req.params.runId });
  });

  router.post("/flows/runs/:runId/resume", async (req: Request, res: Response) => {
    const actor =
      (typeof req.body?.actor === "string" && req.body.actor.trim()) ||
      (req as any).user?.id ||
      "anonymous";
    const out = await engine.resumeRun(
      String(req.params.runId),
      req.body?.decision,
      actor,
      typeof req.body?.resumeGeneration === "number" ? req.body.resumeGeneration : undefined
    );
    if (!out.ok) {
      const code = out.code === "NOT_FOUND" ? 404 : out.code === "FORBIDDEN_ASSIGNEE" ? 403 : 409;
      res.status(code).json({ ok: false, success: false, code: out.code, error: out.error });
      return;
    }
    res.status(202).json({ ok: true, success: true, runId: req.params.runId, ...out });
  });

  router.post("/flows/runs/:runId/replay", async (req: Request, res: Response) => {
    const runId = String(req.params.runId);
    const out = await engine.replayRun(runId, {
      fromNodeId: typeof req.body?.fromNodeId === "string" ? req.body.fromNodeId : undefined,
      fromLogicalPath: typeof req.body?.fromLogicalPath === "string" ? req.body.fromLogicalPath : undefined,
      expectedResumeGen: typeof req.body?.resumeGeneration === "number" ? req.body.resumeGeneration : undefined,
    });
    if (!out.ok) {
      const code = out.code === "NOT_FOUND" ? 404 : out.code === "INVALID_TARGET" ? 400 : 409;
      res.status(code).json({ ok: false, success: false, code: out.code, error: out.error });
      return;
    }
    if (req.query.wait === "true" || req.body?.wait === true) {
      const waited = await engine.waitForRun(runId, 15_000);
      if (waited.settled && waited.run) {
        const statusHttp = waited.run.status === "completed" ? 200 : waited.run.status === "waiting" ? 202 : 500;
        res.status(statusHttp).json({
          ok: waited.run.status !== "failed",
          success: waited.run.status !== "failed",
          runId,
          executionId: runId,
          status: waited.run.status,
          output: waited.run.output ?? null,
          error: waited.run.error ?? null,
          resumeGeneration: out.resumeGeneration,
        });
        return;
      }
    }
    res.status(202).json({ ok: true, success: true, runId, executionId: runId, ...out });
  });

  return router;
}
`,
  };
}

function resolveNextIds(node: any): string[] {
  if (!node?.next) return [];
  const arr = Array.isArray(node.next) ? node.next : [node.next];
  return arr.map((n: any) => n?.nodeId).filter((id: any) => typeof id === "string" && id.trim() !== "");
}

function emitInputMappingBlock(
  mapping: Record<string, string> | undefined,
  usesFlowExpressions: boolean,
  pad: string
): string {
  if (!mapping || Object.keys(mapping).length === 0 || !usesFlowExpressions) {
    return `${pad}const __nodeInput = lastResult;\n`;
  }
  const entries = Object.entries(mapping)
    .map(([k, expr]) => `${JSON.stringify(k)}: await jexl.eval(${JSON.stringify(String(expr))}, evalScope())`)
    .join(", ");
  return `${pad}const __nodeInput = { ${entries} };\n`;
}

function emitSubgraphStatements(
  entryId: string,
  nodes: Record<string, any>,
  actionFnMap: Map<string, string>,
  usesFlowExpressions: boolean,
  indent = "  ",
  scopeExpr = '""'
): string {
  const visited = new Set<string>();

  function emitNextChain(node: any, pad: string): string {
    return resolveNextIds(node)
      .map((nid) => emitFrom(nid, pad))
      .join("");
  }

  function pathExprFor(nodeId: string): string {
    return scopeExpr === '""'
      ? JSON.stringify(nodeId)
      : `(\${${scopeExpr}} + "." + ${JSON.stringify(nodeId)})`.replace(
          /^\(\$\{(.+)\} \+ "\." \+ (.+)\)$/,
          "($1 + \".\" + $2)"
        );
  }

  function wrapWithOnError(
    node: any,
    nodeId: string,
    nodeName: string,
    stepCode: string,
    pad: string
  ): string {
    const onErrorId =
      typeof node?.onError?.nodeId === "string" &&
      node.onError.nodeId.trim() !== ""
        ? node.onError.nodeId.trim()
        : null;
    if (!onErrorId || !nodes[onErrorId]) {
      return stepCode + emitNextChain(node, pad);
    }
    const nextCode = emitNextChain(node, pad + "  ");
    const recoveryCode = emitFrom(onErrorId, pad + "  ");
    const indentedStep = stepCode
      .split("\n")
      .map((line) => (line.length > 0 ? "  " + line : line))
      .join("\n");
    return `${pad}try {\n${indentedStep}${nextCode}${pad}} catch (__err: any) {\n${pad}  if (__err instanceof DurableWaitSignal || __err instanceof HumanPauseSignal || __err instanceof FencingMismatchError || flowCtx.signal?.aborted) throw __err;\n${pad}  const __errCtx = { message: __err?.message || String(__err), code: __err?.code, nodeId: ${JSON.stringify(nodeId)}, nodeName: ${JSON.stringify(nodeName)} };\n${pad}  scope.$error = __errCtx;\n${pad}  vars.$error = __errCtx;\n${recoveryCode}${pad}}\n`;
  }

  function emitFrom(nodeId: string | undefined, pad: string): string {
    if (!nodeId || !nodes[nodeId]) return "";
    if (visited.has(`${pad}:${nodeId}`)) return "";
    visited.add(`${pad}:${nodeId}`);

    const node = nodes[nodeId];
    const nodeName = String(node.nodeName || nodeId);
    const pExpr = pathExprFor(nodeId);

    switch (node.type) {
      case "trigger": {
        return emitNextChain(node, pad);
      }
      case "action": {
        const fnName = actionFnMap.get(nodeId)!;
        const timeoutMs =
          typeof node.timeoutMs === "number" && node.timeoutMs > 0 ? node.timeoutMs : 0;
        const inputLine = emitInputMappingBlock(node.inputMapping, usesFlowExpressions, pad + "  ");
        const execCall =
          timeoutMs > 0
            ? `await Promise.race([${fnName}(__stepCtx, __nodeInput), new Promise((_, rej) => setTimeout(() => { __nodeCtrl.abort(new Error("NODE_EXECUTION_TIMEOUT")); rej(new Error("Node ${nodeId} timed out after ${timeoutMs}ms")); }, ${timeoutMs}))])`
            : `await ${fnName}(__stepCtx, __nodeInput)`;

        const block = `${pad}{
${pad}  const __path = ${pExpr};
${pad}  const __prior = durableHooks?.getNodeRun(__path);
${pad}  if (__prior?.status === "completed") {
${pad}    lastResult = __prior.output;
${pad}    results[${JSON.stringify(nodeName)}] = lastResult;
${pad}  } else {
${inputLine}${pad}    const __startedAt = Date.now();
${pad}    const __startMeta = durableHooks
${pad}      ? await durableHooks.recordStart({ logicalNodePath: __path, nodeId: ${JSON.stringify(nodeId)}, nodeName: ${JSON.stringify(nodeName)}, nodeType: "action", input: __nodeInput })
${pad}      : { attempt: 1, idempotencyKey: __path };
${pad}    const __nodeCtrl = new AbortController();
${pad}    if (flowCtx.signal?.aborted) __nodeCtrl.abort(flowCtx.signal.reason);
${pad}    const __stepCtx = { ...flowCtx, signal: __nodeCtrl.signal, idempotencyKey: __startMeta.idempotencyKey, meta: { ...(flowCtx.meta || {}), idempotencyKey: __startMeta.idempotencyKey, nodeAttempt: __startMeta.attempt, logicalNodePath: __path } };
${pad}    lastResult = ${execCall};
${pad}    results[${JSON.stringify(nodeName)}] = lastResult;
${pad}    if (durableHooks) {
${pad}      await durableHooks.checkpoint({ logicalNodePath: __path, nodeId: ${JSON.stringify(nodeId)}, nodeName: ${JSON.stringify(nodeName)}, nodeType: "action", status: "completed", attempt: __startMeta.attempt, idempotencyKey: __startMeta.idempotencyKey, input: __nodeInput, output: lastResult, startedAt: __startedAt, finishedAt: Date.now(), durationMs: Date.now() - __startedAt });
${pad}    }
${pad}  }
${pad}}\n`;
        return wrapWithOnError(node, nodeId, nodeName, block, pad);
      }
      case "delay": {
        const ms = Math.max(0, Number(node.delayMs || 0));
        const step = `${pad}{
${pad}  const __path = ${pExpr};
${pad}  const __prior = durableHooks?.getNodeRun(__path);
${pad}  if (__prior?.status !== "completed") {
${pad}    if (durableHooks && ${ms} > 0) {
${pad}      if (__prior?.status === "waiting" && typeof __prior.resumeAt === "number" && Date.now() >= __prior.resumeAt) {
${pad}        await durableHooks.checkpoint({ logicalNodePath: __path, nodeId: ${JSON.stringify(nodeId)}, nodeName: ${JSON.stringify(nodeName)}, nodeType: "delay", status: "completed", attempt: __prior.attempt || 1, output: { delayMs: ${ms} }, finishedAt: Date.now() });
${pad}      } else {
${pad}        const __resumeAt = typeof __prior?.resumeAt === "number" ? __prior.resumeAt : Date.now() + ${ms};
${pad}        throw new DurableWaitSignal(${JSON.stringify(nodeId)}, __path, __resumeAt, ${ms});
${pad}      }
${pad}    } else {
${pad}      await new Promise((r) => setTimeout(r, ${ms}));
${pad}    }
${pad}  }
${pad}}\n`;
        return step + emitNextChain(node, pad);
      }
      case "if": {
        const cond = JSON.stringify(String(node.condition || "false"));
        const thenCode = emitFrom(node.then?.nodeId, pad + "    ");
        const elseCode = node.else?.nodeId ? emitFrom(node.else.nodeId, pad + "    ") : "";
        const evalExpr = usesFlowExpressions ? `Boolean(await jexl.eval(${cond}, evalScope()))` : "false";
        const block = `${pad}{
${pad}  const __path = ${pExpr};
${pad}  const __prior = durableHooks?.getNodeRun(__path);
${pad}  let __branch: string;
${pad}  if (__prior?.status === "completed" && __prior.branchDecision) {
${pad}    __branch = String(__prior.branchDecision);
${pad}  } else {
${pad}    const __cond = ${evalExpr};
${pad}    __branch = __cond ? "then" : "else";
${pad}    if (durableHooks) {
${pad}      await durableHooks.checkpoint({ logicalNodePath: __path, nodeId: ${JSON.stringify(nodeId)}, nodeName: ${JSON.stringify(nodeName)}, nodeType: "if", status: "completed", attempt: 1, branchDecision: __branch, output: { branch: __branch } });
${pad}    }
${pad}  }
${pad}  if (__branch === "then") {
${thenCode}${pad}  }${elseCode ? ` else {\n${elseCode}${pad}  }` : ""}
${pad}}\n`;
        return block + emitNextChain(node, pad);
      }
      case "switch": {
        const expr = JSON.stringify(String(node.expression || "''"));
        const cases = Array.isArray(node.cases) ? node.cases : [];
        const evalExpr = usesFlowExpressions ? `await jexl.eval(${expr}, evalScope())` : `""`;
        let block = `${pad}{
${pad}  const __path = ${pExpr};
${pad}  const __prior = durableHooks?.getNodeRun(__path);
${pad}  const __val = __prior?.status === "completed" ? __prior.output?.value : (${evalExpr});
${pad}  if (durableHooks && __prior?.status !== "completed") {
${pad}    await durableHooks.checkpoint({ logicalNodePath: __path, nodeId: ${JSON.stringify(nodeId)}, nodeName: ${JSON.stringify(nodeName)}, nodeType: "switch", status: "completed", attempt: 1, branchDecision: String(__val ?? "default"), output: { value: __val } });
${pad}  }
${pad}  switch (__val) {\n`;
        for (const c of cases) {
          const targetId = c.next?.nodeId || c.target?.nodeId;
          block += `${pad}    case ${JSON.stringify(c.value)}: {\n`;
          block += emitFrom(targetId, pad + "      ");
          block += `${pad}      break;\n${pad}    }\n`;
        }
        if (node.default?.nodeId) {
          block += `${pad}    default: {\n`;
          block += emitFrom(node.default.nodeId, pad + "      ");
          block += `${pad}      break;\n${pad}    }\n`;
        }
        block += `${pad}  }\n${pad}}\n`;
        return block + emitNextChain(node, pad);
      }
      case "parallel": {
        const branchEntries: Array<[string, any]> = Array.isArray(node.branches)
          ? node.branches.map((b: any, idx: number) => [String(b?.name || idx), b])
          : node.branches && typeof node.branches === "object"
            ? Object.entries(node.branches)
            : [];
        const hasParPolicy =
          (typeof node.maxConcurrency === "number" && node.maxConcurrency >= 1) ||
          (node.rateLimit && typeof node.rateLimit === "object");
        const parPolicyObj: Record<string, any> = {};
        if (typeof node.maxConcurrency === "number" && node.maxConcurrency >= 1) {
          parPolicyObj.maxConcurrency = node.maxConcurrency;
        }
        if (node.rateLimit && typeof node.rateLimit === "object") {
          parPolicyObj.rateLimit = {
            maxRequests: Number(node.rateLimit.maxRequests),
            perMs: Number(node.rateLimit.perMs),
          };
        }

        if (!hasParPolicy) {
          const branchSnippets = branchEntries.map(([bName, bSub]) => {
            const bScope = `(${pExpr} + ".branch(${bName})")`;
            const inner = bSub?.entry
              ? emitSubgraphStatements(
                  bSub.entry,
                  bSub.nodes || {},
                  actionFnMap,
                  usesFlowExpressions,
                  pad + "      ",
                  bScope
                )
              : "";
            return `${pad}    (async () => {\n${inner}${pad}      return [${JSON.stringify(bName)}, lastResult] as const;\n${pad}    })()`;
          });
          const step = `${pad}{
${pad}  const __parOut = await Promise.all([\n${branchSnippets.join(",\n")}\n${pad}  ]);
${pad}  lastResult = Object.fromEntries(__parOut);
${pad}  results[${JSON.stringify(nodeName)}] = lastResult;
${pad}}\n`;
          return step + emitNextChain(node, pad);
        }

        const branchTaskDefs = branchEntries.map(([bName, bSub]) => {
          const bScope = `(${pExpr} + ".branch(${bName})")`;
          const inner = bSub?.entry
            ? emitSubgraphStatements(
                bSub.entry,
                bSub.nodes || {},
                actionFnMap,
                usesFlowExpressions,
                pad + "        ",
                bScope
              )
            : "";
          const scopedEval = usesFlowExpressions
            ? `${pad}        const evalScope = () => ({ ctx: flowCtx, trigger, results, vars, scope, env: flowCtx.env, input: lastResult });\n`
            : "";
          return `${pad}    async (__childSignal: AbortSignal) => {\n${pad}      const vars = structuredClone(__parentVars);\n${pad}      const scope = structuredClone(__parentScope);\n${pad}      const results: Record<string, any> = {};\n${pad}      let lastResult: any = __parentInput;\n${pad}      const flowCtx: any = { ...__parentFlowCtx, signal: __childSignal, vars, scope, results };\n${scopedEval}${inner}${pad}      return [${JSON.stringify(bName)}, lastResult] as const;\n${pad}    }`;
        });
        const step = `${pad}{
${pad}  const __parentVars = vars;
${pad}  const __parentScope = scope;
${pad}  const __parentFlowCtx = flowCtx;
${pad}  const __parentInput = lastResult;
${pad}  const __parTasks = [\n${branchTaskDefs.join(",\n")}\n${pad}  ];
${pad}  const __parOut = await runWithConcurrencyAndPacing(__parTasks, ${JSON.stringify(parPolicyObj)}, flowCtx.signal, (fn, _i, sig) => fn(sig));
${pad}  lastResult = Object.fromEntries(__parOut);
${pad}  results[${JSON.stringify(nodeName)}] = lastResult;
${pad}}\n`;
        return step + emitNextChain(node, pad);
      }
      case "retry": {
        const maxAttempts = Math.max(1, Number(node.attempts || node.maxAttempts || 3));
        const backoffMs = Math.max(0, Number(node.delayMs || node.backoffMs || 100));
        const bodyGraph = node.body || node.subgraph;
        const inner = bodyGraph?.entry
          ? emitSubgraphStatements(
              bodyGraph.entry,
              bodyGraph.nodes || {},
              actionFnMap,
              usesFlowExpressions,
              pad + "    ",
              pExpr
            )
          : "";
        const step = `${pad}for (let __attempt = 1; __attempt <= ${maxAttempts}; __attempt++) {\n${pad}  try {\n${inner}${pad}    results[${JSON.stringify(nodeName)}] = lastResult;\n${pad}    break;\n${pad}  } catch (err) {\n${pad}    if (err instanceof DurableWaitSignal || err instanceof HumanPauseSignal || err instanceof FencingMismatchError) throw err;\n${pad}    if (__attempt === ${maxAttempts}) throw err;\n${pad}    await new Promise((r) => setTimeout(r, ${backoffMs}));\n${pad}  }\n${pad}}\n`;
        return wrapWithOnError(node, nodeId, nodeName, step, pad);
      }
      case "loop": {
        const overExpr = JSON.stringify(String(node.over || "[]"));
        const bodyGraph = node.body || node.subgraph;
        const iterScope = `(${pExpr} + "[" + __idx + "]")`;
        const hasLoopPolicy =
          (typeof node.maxConcurrency === "number" && node.maxConcurrency > 1) ||
          (node.rateLimit && typeof node.rateLimit === "object");
        const evalItems = usesFlowExpressions ? `(await jexl.eval(${overExpr}, evalScope())) || []` : "[]";

        if (!hasLoopPolicy) {
          const inner = bodyGraph?.entry
            ? emitSubgraphStatements(
                bodyGraph.entry,
                bodyGraph.nodes || {},
                actionFnMap,
                usesFlowExpressions,
                pad + "    ",
                iterScope
              )
            : "";
          const step = `${pad}{
${pad}  const __items = ${evalItems};
${pad}  const __arr = Array.isArray(__items) ? __items : [];
${pad}  const __loopOut: any[] = [];
${pad}  for (let __idx = 0; __idx < __arr.length; __idx++) {
${pad}    const __item = __arr[__idx];
${pad}    vars.item = __item;
${pad}    scope.item = __item;
${pad}    scope.index = __idx;
${inner}${pad}    __loopOut.push(lastResult);
${pad}  }
${pad}  lastResult = __loopOut;
${pad}  results[${JSON.stringify(nodeName)}] = __loopOut;
${pad}}\n`;
          return step + emitNextChain(node, pad);
        }

        const loopPolicyObj: Record<string, any> = {
          maxConcurrency:
            typeof node.maxConcurrency === "number" && node.maxConcurrency >= 1
              ? node.maxConcurrency
              : 1,
        };
        if (node.rateLimit && typeof node.rateLimit === "object") {
          loopPolicyObj.rateLimit = {
            maxRequests: Number(node.rateLimit.maxRequests),
            perMs: Number(node.rateLimit.perMs),
          };
        }
        const inner = bodyGraph?.entry
          ? emitSubgraphStatements(
              bodyGraph.entry,
              bodyGraph.nodes || {},
              actionFnMap,
              usesFlowExpressions,
              pad + "    ",
              iterScope
            )
          : "";
        const scopedEval = usesFlowExpressions
          ? `${pad}    const evalScope = () => ({ ctx: flowCtx, trigger, results, vars, scope, env: flowCtx.env, input: lastResult });\n`
          : "";
        const step = `${pad}{
${pad}  const __items = ${evalItems};
${pad}  const __arr = Array.isArray(__items) ? __items : [];
${pad}  const __parentVars = vars;
${pad}  const __parentFlowCtx = flowCtx;
${pad}  const __parentInput = lastResult;
${pad}  const __loopOut = await runWithConcurrencyAndPacing(__arr, ${JSON.stringify(loopPolicyObj)}, flowCtx.signal, async (__item: any, __idx: number, __childSignal: AbortSignal) => {
${pad}    const vars = structuredClone(__parentVars);
${pad}    const scope: Record<string, any> = { item: __item, index: __idx };
${pad}    const results: Record<string, any> = {};
${pad}    let lastResult: any = __parentInput;
${pad}    const flowCtx: any = { ...__parentFlowCtx, signal: __childSignal, vars, scope, results };
${scopedEval}${inner}${pad}    return lastResult;
${pad}  });
${pad}  lastResult = __loopOut;
${pad}  results[${JSON.stringify(nodeName)}] = __loopOut;
${pad}}\n`;
        return step + emitNextChain(node, pad);
      }
      case "subflow": {
        const targetFlowId = JSON.stringify(String(node.flowId || ""));
        const step = `${pad}if (typeof (flowCtx as any).runSubflow === "function") {\n${pad}  lastResult = await (flowCtx as any).runSubflow(${targetFlowId}, flowCtx);\n${pad}  results[${JSON.stringify(nodeName)}] = lastResult;\n${pad}}\n`;
        return wrapWithOnError(node, nodeId, nodeName, step, pad);
      }
      case "human": {
        const assignee = JSON.stringify(String(node.assignee || "unassigned"));
        const varName = JSON.stringify(String(node.varName || "decision"));
        const timeoutMs = typeof node.timeoutMs === "number" ? node.timeoutMs : "undefined";
        const onTimeout = node.onTimeout ? JSON.stringify(String(node.onTimeout)) : "undefined";
        const reason = node.reason ? JSON.stringify(String(node.reason)) : "undefined";
        const inputMapExpr = node.inputMapping ? `resolveInputMapping(${JSON.stringify(node.inputMapping)}, scope)` : "undefined";
        const step = `${pad}{
${pad}  const __path = ${pExpr};
${pad}  const __prior = durableHooks?.getNodeRun(__path);
${pad}  if (__prior?.status === "completed") {
${pad}    if (__prior.output && "decision" in __prior.output) {
${pad}      vars[${varName}] = __prior.output.decision;
${pad}      results[${JSON.stringify(nodeName)}] = __prior.output.decision;
${pad}    }
${pad}  } else if (durableHooks) {
${pad}    const __dec = durableHooks.getHumanDecision(__path);
${pad}    if (__dec) {
${pad}      vars[${varName}] = __dec.decision;
${pad}      results[${JSON.stringify(nodeName)}] = __dec.decision;
${pad}      await durableHooks.checkpoint({ logicalNodePath: __path, nodeId: ${JSON.stringify(nodeId)}, nodeName: ${JSON.stringify(nodeName)}, nodeType: "human", status: "completed", attempt: 1, branchDecision: "decided", output: { decision: __dec.decision, actor: __dec.actor } });
${pad}    } else {
${pad}      const __reviewPayload = ${inputMapExpr};
${pad}      throw new HumanPauseSignal(${JSON.stringify(nodeId)}, __path, ${assignee}, ${varName}, ${timeoutMs}, ${onTimeout}, ${reason}, __reviewPayload);
${pad}    }
${pad}  } else {
${pad}    lastResult = { status: "awaiting_human_approval", nodeId: ${JSON.stringify(nodeId)}, assignee: ${assignee}, input: lastResult };
${pad}    results[${JSON.stringify(nodeName)}] = lastResult;
${pad}    return lastResult;
${pad}  }
${pad}}\n`;
        return step + emitNextChain(node, pad);
      }
      default:
        return emitNextChain(node, pad);
    }
  }

  return emitFrom(entryId, indent);
}

function collectActionsRecursive(
  nodes: Record<string, any> | undefined,
  actionUnits: Array<{ key: string; fnName: string; code: string }>,
  actionFnMap: Map<string, string>
): void {
  if (!nodes) return;
  for (const key of Object.keys(nodes).sort()) {
    const node = nodes[key];
    if (!node || typeof node !== "object") continue;
    if (node.type === "action" && typeof node.code === "string") {
      if (!actionFnMap.has(key)) {
        const fnName = `nodeAction_${toSafeIdentifier(key)}`;
        actionFnMap.set(key, fnName);
        actionUnits.push({ key, fnName, code: node.code });
      }
    }
    if (node.body?.nodes) {
      collectActionsRecursive(node.body.nodes, actionUnits, actionFnMap);
    }
    if (node.subgraph?.nodes) {
      collectActionsRecursive(node.subgraph.nodes, actionUnits, actionFnMap);
    }
    if (Array.isArray(node.branches)) {
      for (const b of node.branches) {
        if (b?.nodes) collectActionsRecursive(b.nodes, actionUnits, actionFnMap);
      }
    } else if (node.branches && typeof node.branches === "object") {
      for (const k of Object.keys(node.branches).sort()) {
        const b = node.branches[k];
        if (b?.nodes) collectActionsRecursive(b.nodes, actionUnits, actionFnMap);
      }
    }
  }
}

export function emitFlows(
  flows: NonNullable<StudioSnapshot["flows"]>,
  usesFlowExpressions: boolean
): GeneratedFile[] {
  const sorted = [...flows].sort((a, b) => a.id.localeCompare(b.id));
  if (sorted.length === 0) return [];

  const files: GeneratedFile[] = [emitDurableFlowEngineFile()];

  for (const flowDef of sorted) {
    const actionUnits: Array<{ key: string; fnName: string; code: string }> = [];
    const actionFnMap = new Map<string, string>();
    collectActionsRecursive(flowDef.flow?.nodes, actionUnits, actionFnMap);

    const targetFlowPath = `src/flows/${flowDef.id}.ts`;
    const flowSourcePath = flowDef.file?.entry || `flows/${flowDef.id}/flow.json`;
    const hoisted = hoistAndRewriteLibImports(
      actionUnits.map((u) => ({
        unitId: u.key,
        sourcePath: flowSourcePath,
        code: u.code,
      })),
      targetFlowPath
    );
    const actionDecls = hoisted.units.map((u, idx) => {
      const fnName = actionUnits[idx].fnName;
      return `const ${fnName} = ${stripExportDefault(u.bodyCode)};`;
    });
    const hoistedLibImports =
      hoisted.hoistedImports.length > 0
        ? `${hoisted.hoistedImports.join("\n")}\n`
        : "";

    const body = emitSubgraphStatements(
      flowDef.flow.entry,
      flowDef.flow.nodes || {},
      actionFnMap,
      usesFlowExpressions,
      "  "
    );

    const outputBlock =
      flowDef.flow?.outputMapping &&
      Object.keys(flowDef.flow.outputMapping).length > 0 &&
      usesFlowExpressions
        ? `  lastResult = { ${Object.entries(flowDef.flow.outputMapping)
            .map(
              ([k, expr]) =>
                `${JSON.stringify(k)}: await jexl.eval(${JSON.stringify(String(expr))}, evalScope())`
            )
            .join(", ")} };\n`
        : "";

    const jexlImport = usesFlowExpressions ? `import jexl from "jexl";\n` : "";
    const evalScopeHelper = usesFlowExpressions
      ? `  const evalScope = () => ({ ctx: flowCtx, trigger, results, vars, scope, env: flowCtx.env, input: lastResult });\n`
      : "";

    const safeId = toSafeIdentifier(flowDef.id);
    const content = `${jexlImport}${hoistedLibImports}import type { BackantContext } from "../lib/context.js";
import {
  DurableWaitSignal,
  FencingMismatchError,
  HumanPauseSignal,
  runWithConcurrencyAndPacing,
  type DurableExecutionHooks,
} from "../lib/flow-engine.js";

export const flowSnapshot_${safeId} = ${JSON.stringify(flowDef.flow, null, 2)} as const;

${actionDecls.join("\n\n")}

export async function runFlow_${safeId}(
  ctx: BackantContext,
  durableHooks?: DurableExecutionHooks
): Promise<any> {
  const trigger = {
    ...(ctx.req.body && typeof ctx.req.body === "object" ? ctx.req.body : {}),
    ...(ctx.req.query && typeof ctx.req.query === "object" ? ctx.req.query : {}),
    ...(ctx.req.params && typeof ctx.req.params === "object" ? ctx.req.params : {}),
    body: ctx.req.body,
    params: ctx.req.params,
    query: ctx.req.query,
    headers: ctx.req.headers,
  };
  const results: Record<string, any> = {};
  const vars: Record<string, any> = {};
  const scope: Record<string, any> = {};
  let lastResult: any = trigger;
  const flowCtx: any = {
    ...ctx,
    signal: durableHooks?.signal || ctx.signal,
    trigger,
    results,
    vars,
    scope,
    meta: { executionId: durableHooks?.executionId || "inline" },
    env: { env: ctx.env },
  };
${evalScopeHelper}${body}${outputBlock}  return lastResult;
}
`;
    files.push({
      path: `src/flows/${flowDef.id}.ts`,
      content,
    });
  }

  const imports = sorted
    .map(
      (f) =>
        `import { runFlow_${toSafeIdentifier(f.id)}, flowSnapshot_${toSafeIdentifier(f.id)} } from "./${f.id}.js";`
    )
    .join("\n");
  const mapEntries = sorted
    .map((f) => `  ${JSON.stringify(f.id)}: runFlow_${toSafeIdentifier(f.id)},`)
    .join("\n");
  const snapEntries = sorted
    .map((f) => `  ${JSON.stringify(f.id)}: flowSnapshot_${toSafeIdentifier(f.id)},`)
    .join("\n");

  const scheduledDefs = sorted
    .map((f) => {
      const t = f.flow?.nodes?.[f.flow?.entry];
      if (t?.triggerType === "schedule" && t?.schedule?.enabled && t?.schedule?.cron) {
        return {
          flowId: f.id,
          cron: String(t.schedule.cron),
          timezone: t.schedule.timezone ? String(t.schedule.timezone) : undefined,
          input: t.schedule.input ?? {},
        };
      }
      return null;
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  const webhookDefs = sorted
    .map((f) => {
      const t = f.flow?.nodes?.[f.flow?.entry];
      if (t?.triggerType === "webhook" && t?.webhook?.enabled) {
        return {
          flowId: f.id,
          secretEnvKey: t.webhook.secretEnvKey ? String(t.webhook.secretEnvKey) : undefined,
          headerName: t.webhook.headerName ? String(t.webhook.headerName) : "x-backant-webhook-secret",
        };
      }
      return null;
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  files.push({
    path: "src/flows/index.ts",
    content: `import { timingSafeEqual } from "node:crypto";
import { Router, type Request, type Response } from "express";
import type { BackantContext } from "../lib/context.js";
import type { DurableExecutionHooks } from "../lib/flow-engine.js";
${imports}

export const flows: Record<
  string,
  (ctx: BackantContext, durableHooks?: DurableExecutionHooks) => Promise<any>
> = {
${mapEntries}
};

export const flowSnapshots: Record<string, any> = {
${snapEntries}
};

export const scheduledFlows = ${JSON.stringify(scheduledDefs, null, 2)} as const;

export const webhookFlows = ${JSON.stringify(webhookDefs, null, 2)} as const;

export async function registerScheduledFlows(queue: {
  upsertJobScheduler: (id: string, repeatOpts: { pattern: string; tz?: string }, jobTemplate: { name: string; data: any }) => Promise<any>;
}): Promise<void> {
  for (const item of scheduledFlows) {
    await queue.upsertJobScheduler(
      \`flow-schedule:\${item.flowId}\`,
      { pattern: item.cron, ...(item.timezone ? { tz: item.timezone } : {}) },
      { name: "flow", data: { flowId: item.flowId, trigger: item.input } }
    );
  }
}

export function createFlowWebhookRouter(
  createContext: (req: Request) => BackantContext
): Router {
  const router = Router();
  for (const wh of webhookFlows) {
    router.post(\`/webhooks/\${wh.flowId}\`, async (req: Request, res: Response) => {
      if (wh.secretEnvKey) {
        const expected = process.env[wh.secretEnvKey] || "";
        const raw = req.headers[wh.headerName.toLowerCase()];
        const provided = Array.isArray(raw) ? raw[0] : String(raw || "");
        const clean = provided.startsWith("Bearer ") ? provided.slice(7).trim() : provided.trim();
        const a = Buffer.from(expected, "utf8");
        const b = Buffer.from(clean, "utf8");
        if (!expected || a.length !== b.length || !timingSafeEqual(a, b)) {
          res.status(401).json({ success: false, error: "Invalid webhook secret" });
          return;
        }
      }
      const fn = flows[wh.flowId];
      if (!fn) {
        res.status(404).json({ success: false, error: "Flow not found" });
        return;
      }
      const result = await fn(createContext(req));
      res.status(202).json({ success: true, data: result });
    });
  }
  return router;
}
`,
  });

  return files;
}
