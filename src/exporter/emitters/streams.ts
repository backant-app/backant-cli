import type { ExportArchitecture, GeneratedFile } from "../types.js";

export function emitStreams(arch: ExportArchitecture): GeneratedFile[] {
  if (!arch.services.includes("streams")) {
    return [];
  }

  return [
    {
      path: "src/lib/streams.ts",
      content: `import crypto from "node:crypto";
import { Router, type Request, type Response } from "express";

export interface StreamFrame {
  seq: number;
  type: string;
  timestamp: string;
  [key: string]: unknown;
}

export interface StreamPublishOptions {
  ttlSeconds?: number;
}

export interface StreamReadOptions {
  afterSeq?: number;
  limit?: number;
}

export interface StreamReadResult {
  channelId: string;
  events: StreamFrame[];
  lastSeq: number;
  terminal: boolean;
  status: "active" | "completed" | "failed" | "cancelled";
}

interface ChannelState {
  nextSeq: number;
  frames: StreamFrame[];
  terminal: boolean;
  status: "active" | "completed" | "failed" | "cancelled";
  expiresAtMs: number;
}

const DEFAULT_TTL_SECONDS = 3600;
const channels = new Map<string, ChannelState>();
const listeners = new Map<string, Set<(frame: StreamFrame) => void>>();

function pruneExpired(): void {
  const now = Date.now();
  for (const [k, s] of channels.entries()) {
    if (s.expiresAtMs <= now) channels.delete(k);
  }
}

function tokenSecret(): string {
  return process.env.STREAM_TOKEN_SECRET || process.env.JWT_SECRET || "backant-standalone-stream-secret";
}

function b64u(input: Buffer | string): string {
  const buf = typeof input === "string" ? Buffer.from(input, "utf8") : input;
  return buf.toString("base64").replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/g, "");
}

function signToken(channelId: string, ttlSeconds = DEFAULT_TTL_SECONDS): string {
  const exp = Math.floor(Date.now() / 1000) + Math.max(60, Math.floor(ttlSeconds));
  const payload = b64u(JSON.stringify({ channelId, exp }));
  const sig = crypto.createHmac("sha256", tokenSecret()).update(payload).digest();
  return \`bkch.\${payload}.\${b64u(sig)}\`;
}

function verifyToken(token: string, channelId: string): boolean {
  try {
    if (!token.startsWith("bkch.")) return false;
    const [, payload, sigPart] = token.split(".");
    if (!payload || !sigPart) return false;
    const expected = b64u(crypto.createHmac("sha256", tokenSecret()).update(payload).digest());
    if (expected !== sigPart) return false;
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return parsed?.channelId === channelId && Number(parsed?.exp || 0) > Math.floor(Date.now() / 1000);
  } catch {
    return false;
  }
}

function isTerminalType(type: string): boolean {
  return type === "done" || type === "error" || type === "cancelled" || type === "run.completed" || type === "run.failed" || type === "run.cancelled";
}

export function createStreamsService() {
  return {
    async publish(channelId: string, event: Record<string, unknown>, opts?: StreamPublishOptions) {
      const res = await this.publishMany(channelId, [event], opts);
      return { seq: res.lastSeq, channelId: res.channelId };
    },
    async publishMany(
      channelId: string,
      events: Array<Record<string, unknown>>,
      opts?: StreamPublishOptions & { markTerminalStatus?: "completed" | "failed" | "cancelled" }
    ) {
      pruneExpired();
      const ttlMs = Math.max(60, Math.floor(Number(opts?.ttlSeconds) || DEFAULT_TTL_SECONDS)) * 1000;
      let state = channels.get(channelId);
      if (!state) {
        state = { nextSeq: 0, frames: [], terminal: false, status: "active", expiresAtMs: Date.now() + ttlMs };
        channels.set(channelId, state);
      } else {
        state.expiresAtMs = Date.now() + ttlMs;
      }
      const emitted: StreamFrame[] = [];
      for (const raw of events || []) {
        state.nextSeq += 1;
        const type = typeof raw?.type === "string" && raw.type.trim() ? raw.type.trim() : "message";
        const timestamp = typeof raw?.timestamp === "string" && raw.timestamp.trim() ? raw.timestamp.trim() : new Date().toISOString();
        const frame: StreamFrame = { ...(raw || {}), seq: state.nextSeq, type, timestamp };
        state.frames.push(frame);
        emitted.push(frame);
      }
      if (opts?.markTerminalStatus) {
        state.terminal = true;
        state.status = opts.markTerminalStatus;
      }
      const subs = listeners.get(channelId);
      if (subs) {
        for (const frame of emitted) {
          for (const cb of subs) {
            try { cb(frame); } catch {}
          }
        }
      }
      return { lastSeq: state.nextSeq, count: emitted.length, channelId };
    },
    async complete(channelId: string, data?: Record<string, unknown>, opts?: StreamPublishOptions) {
      const res = await this.publishMany(channelId, [{ ...(data || {}), type: "done" }], {
        ...opts,
        markTerminalStatus: "completed",
      });
      return { seq: res.lastSeq, channelId: res.channelId };
    },
    async fail(channelId: string, error: string | { message: string; code?: string }, opts?: StreamPublishOptions) {
      const message = typeof error === "string" ? error : error?.message || "Stream failed";
      const code = typeof error === "object" && error?.code ? error.code : undefined;
      const res = await this.publishMany(
        channelId,
        [{ type: "error", error: message, ...(code ? { code } : {}) }],
        { ...opts, markTerminalStatus: "failed" }
      );
      return { seq: res.lastSeq, channelId: res.channelId };
    },
    async read(channelId: string, opts?: StreamReadOptions): Promise<StreamReadResult> {
      pruneExpired();
      const afterSeq = Math.max(0, Math.floor(Number(opts?.afterSeq) || 0));
      const limit = opts?.limit && opts.limit > 0 ? Math.floor(opts.limit) : 5000;
      const state = channels.get(channelId);
      if (!state) return { channelId, events: [], lastSeq: 0, terminal: false, status: "active" };
      return {
        channelId,
        events: state.frames.filter((f) => f.seq > afterSeq).slice(0, limit),
        lastSeq: state.nextSeq,
        terminal: state.terminal,
        status: state.status,
      };
    },
    async createToken(channelId: string, opts?: { ttlSeconds?: number }) {
      const token = signToken(channelId, opts?.ttlSeconds);
      const enc = encodeURIComponent(channelId);
      return {
        token,
        eventsPath: \`/streams/\${enc}/events?streamToken=\${encodeURIComponent(token)}\`,
        replayPath: \`/streams/\${enc}/replay?streamToken=\${encodeURIComponent(token)}\`,
      };
    },
  };
}

export function createStreamsRouter(streams: ReturnType<typeof createStreamsService>): Router {
  const router = Router();

  const isAuthorized = (req: Request, channelId: string): boolean => {
    const qTok = typeof req.query.streamToken === "string" ? req.query.streamToken.trim() : "";
    if (qTok && verifyToken(qTok, channelId)) return true;
    const hdr = req.headers["x-backant-stream-token"];
    if (typeof hdr === "string" && verifyToken(hdr.trim(), channelId)) return true;
    if ((req as any).user) return true;
    const auth = req.headers.authorization;
    if (typeof auth === "string" && auth.startsWith("Bearer bkch.") && verifyToken(auth.slice(7).trim(), channelId)) {
      return true;
    }
    return false;
  };

  router.get("/streams/:channelId/events", async (req: Request, res: Response) => {
    const channelId = String(req.params.channelId || "").trim();
    if (!channelId || !isAuthorized(req, channelId)) {
      res.status(401).json({ ok: false, error: "Unauthorized stream access" });
      return;
    }
    const headerSeq = typeof req.headers["last-event-id"] === "string" ? Number(req.headers["last-event-id"]) || 0 : 0;
    const afterSeq = Math.max(0, Math.floor(Number(req.query.afterSeq) || headerSeq || 0));
    const closeOnTerminal = req.query.closeOnTerminal !== "false";

    res.status(200);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();
    res.write(": ok\\n\\n");

    let closed = false;
    let backlogDone = false;
    let highestSeq = afterSeq;
    const buffered: StreamFrame[] = [];
    let set = listeners.get(channelId);
    if (!set) {
      set = new Set();
      listeners.set(channelId, set);
    }
    const cleanup = () => {
      if (closed) return;
      closed = true;
      set?.delete(onFrame);
      if (set && set.size === 0) listeners.delete(channelId);
      if (!res.writableEnded) res.end();
    };
    const deliver = (frame: StreamFrame) => {
      if (closed || frame.seq <= highestSeq) return;
      highestSeq = frame.seq;
      res.write(\`id: \${frame.seq}\\nevent: \${frame.type}\\ndata: \${JSON.stringify(frame)}\\n\\n\`);
      if (closeOnTerminal && isTerminalType(frame.type)) cleanup();
    };
    const onFrame = (frame: StreamFrame) => {
      if (closed) return;
      if (!backlogDone) { buffered.push(frame); return; }
      deliver(frame);
    };
    set.add(onFrame);
    req.on("close", cleanup);
    res.on("close", cleanup);

    const backlog = await streams.read(channelId, { afterSeq });
    if (closed) return;
    for (const f of backlog.events) {
      deliver(f);
      if (closed) return;
    }
    backlogDone = true;
    if (closeOnTerminal && backlog.terminal) { cleanup(); return; }
    buffered.sort((a, b) => a.seq - b.seq);
    while (buffered.length > 0 && !closed) deliver(buffered.shift()!);
  });

  router.get("/streams/:channelId/replay", async (req: Request, res: Response) => {
    const channelId = String(req.params.channelId || "").trim();
    if (!channelId || !isAuthorized(req, channelId)) {
      res.status(401).json({ ok: false, error: "Unauthorized stream access" });
      return;
    }
    const afterSeq = Number(req.query.afterSeq || 0) || 0;
    const limit = Number(req.query.limit || 5000) || 5000;
    const data = await streams.read(channelId, { afterSeq, limit });
    res.json({ ok: true, ...data });
  });

  return router;
}
`,
    },
  ];
}
