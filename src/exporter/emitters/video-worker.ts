import type { ExportArchitecture, GeneratedFile } from "../types.js";

export function emitVideoWorker(arch: ExportArchitecture): GeneratedFile[] {
  if (arch.video !== "chromium-ffmpeg-worker") return [];

  return [
    {
      path: "src/workers/canvas-renderer.ts",
      content: `import path from "node:path";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import os from "node:os";
import { spawn } from "node:child_process";
import puppeteer, { type Browser, type Page } from "puppeteer-core";

export interface RenderProgressUpdate {
  stage: string;
  progress: number;
  memoryUsageMb: { rss: number; heapUsed: number; heapTotal: number };
}

export interface CapturedKeyframe {
  timeSec: number;
  buffer: Buffer;
}

export interface CanvasRenderInput {
  htmlCode: string;
  audioBuffer?: Buffer;
  audioFilePath?: string;
  durationSec: number;
  fps?: number;
  width?: number;
  height?: number;
  captureTimes?: number[];
  stillsOnly?: boolean;
  timeoutMs?: number;
  verifyDeterminism?: boolean;
}

export interface CanvasRenderResult {
  outputBuffer: Buffer;
  durationMs: number;
  peakMemoryMb: number;
  capturedKeyframes: CapturedKeyframe[];
  contract: "frameIndex" | "timeSeconds";
  verifyOk?: boolean;
}

type FrameContract = "frameIndex" | "timeSeconds";

function getBrowserExecutable(): string {
  if (process.env.PUPPETEER_EXECUTABLE_PATH) {
    return process.env.PUPPETEER_EXECUTABLE_PATH;
  }
  if (process.platform === "darwin") {
    const macChrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
    if (fsSync.existsSync(macChrome)) return macChrome;
  }
  const linuxChromium = "/usr/bin/chromium";
  if (fsSync.existsSync(linuxChromium)) return linuxChromium;
  const linuxChromiumBrowser = "/usr/bin/chromium-browser";
  if (fsSync.existsSync(linuxChromiumBrowser)) return linuxChromiumBrowser;
  throw new Error("No Chromium executable found. Set PUPPETEER_EXECUTABLE_PATH.");
}

function getMemoryUsage() {
  const mem = process.memoryUsage();
  return {
    rss: Math.round(mem.rss / 1024 / 1024),
    heapUsed: Math.round(mem.heapUsed / 1024 / 1024),
    heapTotal: Math.round(mem.heapTotal / 1024 / 1024),
  };
}

async function awaitReady(page: Page): Promise<Record<string, any>> {
  return page.evaluate(async () => {
    const w = window as any;
    if (w.READY && typeof w.READY.then === "function") {
      const meta = await Promise.race([
        w.READY,
        new Promise((_, rej) => setTimeout(() => rej(new Error("READY timeout")), 20000)),
      ]);
      return meta || {};
    }
    return {};
  });
}

async function detectContract(page: Page): Promise<FrameContract> {
  return page.evaluate(() => {
    const w = window as any;
    if (w.cinecodeContract === "frameIndex") return "frameIndex";
    if (w.READY && w.__cinecodeMeta?.contract === "frameIndex") return "frameIndex";
    return "timeSeconds";
  }) as Promise<FrameContract>;
}

async function callRenderFrame(
  page: Page,
  contract: FrameContract,
  frameIndex: number,
  fps: number
): Promise<void> {
  await page.evaluate(
    async (args) => {
      const w = window as any;
      if (args.contract === "frameIndex") {
        await w.renderFrame(args.frameIndex);
      } else {
        await w.renderFrame(args.frameIndex / args.fps);
      }
    },
    { contract, frameIndex, fps }
  );
}

export async function renderCanvasVideo(
  input: CanvasRenderInput,
  onProgress?: (update: RenderProgressUpdate) => Promise<void>
): Promise<CanvasRenderResult> {
  const startTime = Date.now();
  const fps = Math.max(1, input.fps || 30);
  const width = Math.max(16, input.width || 1080);
  const height = Math.max(16, input.height || 1920);
  const durationSec = Math.max(0.5, input.durationSec || 5);
  const totalFrames = Math.max(1, Math.round(durationSec * fps));
  const timeoutMs = input.timeoutMs || 10 * 60 * 1000;
  const stillsOnly = Boolean(input.stillsOnly);

  const captureTimes = Array.isArray(input.captureTimes) ? input.captureTimes : [];
  const targetFrameMap = new Map<number, number>();
  for (const t of captureTimes) {
    if (t >= 0 && t <= durationSec) {
      targetFrameMap.set(Math.min(totalFrames - 1, Math.round(t * fps)), t);
    }
  }
  const capturedKeyframes: CapturedKeyframe[] = [];

  let peakMemory = getMemoryUsage().rss;
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "canvas-render-"));
  const outputMp4Path = path.join(tempDir, "rendered.mp4");
  let audioFilePath: string | undefined = input.audioFilePath;

  let browser: Browser | null = null;

  try {
    if (onProgress) {
      await onProgress({
        stage: "scene_preparation",
        progress: 5,
        memoryUsageMb: getMemoryUsage(),
      });
    }

    if (input.audioBuffer) {
      audioFilePath = path.join(tempDir, "audio.mp3");
      await fs.writeFile(audioFilePath, input.audioBuffer);
    }

    const executablePath = getBrowserExecutable();
    browser = await puppeteer.launch({
      executablePath,
      headless: true,
      args: [
        "--no-sandbox",
        "--disable-setuid-sandbox",
        "--disable-dev-shm-usage",
        "--disable-gpu",
        \`--window-size=\${width},\${height}\`,
      ],
    });

    const page = await browser.newPage();
    await page.setViewport({ width, height, deviceScaleFactor: 1 });

    // Strict sandbox isolation: allow data:, blob:, about:blank only
    await page.setRequestInterception(true);
    page.on("request", (req) => {
      const url = req.url();
      if (url.startsWith("data:") || url.startsWith("blob:") || url === "about:blank") {
        req.continue().catch(() => {});
        return;
      }
      req.abort("blockedbyclient").catch(() => {});
    });

    await page.setContent(input.htmlCode, {
      waitUntil: "domcontentloaded",
      timeout: 20000,
    });

    await page.evaluate(async () => {
      if (document.fonts) await document.fonts.ready;
    });

    try {
      await awaitReady(page);
    } catch {
      // Optional READY promise
    }

    const contract = await detectContract(page);

    const hasRenderFrame = await page.evaluate(() => typeof (window as any).renderFrame === "function");
    if (!hasRenderFrame) {
      throw new Error("Invalid scene code: window.renderFrame was not found on window object.");
    }

    await callRenderFrame(page, contract, 0, fps);

    let verifyOk: boolean | undefined;
    if (input.verifyDeterminism && totalFrames > 2) {
      const checkA = Math.min(totalFrames - 1, Math.max(1, Math.floor(totalFrames / 2)));
      const shot = async (fi: number) => {
        await callRenderFrame(page, contract, fi, fps);
        return Buffer.from(await page.screenshot({ type: "png", omitBackground: false }));
      };
      const a = await shot(checkA);
      await shot(0);
      const b = await shot(checkA);
      verifyOk = a.equals(b);
      if (!verifyOk) {
        throw new Error(\`Determinism verify failed: renderFrame(\${checkA}) differed after out-of-order render\`);
      }
    }

    if (stillsOnly) {
      const times =
        captureTimes.length > 0
          ? captureTimes
          : [0, durationSec * 0.5, Math.max(0, durationSec - 0.1)];
      for (const t of times) {
        const frame = Math.min(totalFrames - 1, Math.round(t * fps));
        await callRenderFrame(page, contract, frame, fps);
        const screenshot = Buffer.from(await page.screenshot({ type: "png", omitBackground: false }));
        capturedKeyframes.push({ timeSec: t, buffer: screenshot });
      }
      return {
        outputBuffer: Buffer.alloc(0),
        durationMs: Date.now() - startTime,
        peakMemoryMb: peakMemory,
        capturedKeyframes,
        contract,
        verifyOk,
      };
    }

    if (onProgress) {
      await onProgress({
        stage: "rendering",
        progress: 10,
        memoryUsageMb: getMemoryUsage(),
      });
    }

    const ffmpegArgs: string[] = [
      "-y",
      "-f",
      "image2pipe",
      "-vcodec",
      "png",
      "-r",
      String(fps),
      "-i",
      "-",
    ];

    if (audioFilePath && fsSync.existsSync(audioFilePath)) {
      ffmpegArgs.push("-i", audioFilePath);
    }

    ffmpegArgs.push(
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-preset",
      "veryfast",
      "-crf",
      "22"
    );

    if (audioFilePath && fsSync.existsSync(audioFilePath)) {
      ffmpegArgs.push("-c:a", "aac", "-b:a", "192k", "-t", String(durationSec));
    }

    ffmpegArgs.push(outputMp4Path);

    const ffmpegProc = spawn(process.env.FFMPEG_PATH || "ffmpeg", ffmpegArgs, {
      stdio: ["pipe", "pipe", "pipe"],
    });

    let ffmpegErr = "";
    ffmpegProc.stderr.on("data", (chunk) => {
      ffmpegErr += chunk.toString();
    });

    const ffmpegExitPromise = new Promise<void>((resolve, reject) => {
      ffmpegProc.on("close", (code) => {
        if (code === 0) resolve();
        else reject(new Error(\`FFmpeg exited with code \${code}: \${ffmpegErr.slice(-500)}\`));
      });
      ffmpegProc.on("error", (err) => reject(err));
    });

    for (let frame = 0; frame < totalFrames; frame++) {
      if (Date.now() - startTime > timeoutMs) {
        throw new Error(\`Render timeout after \${timeoutMs}ms at frame \${frame}\`);
      }

      await callRenderFrame(page, contract, frame, fps);
      const screenshot = Buffer.from(await page.screenshot({ type: "png", omitBackground: false }));

      if (targetFrameMap.has(frame)) {
        capturedKeyframes.push({ timeSec: targetFrameMap.get(frame)!, buffer: screenshot });
      }

      if (!ffmpegProc.stdin.writable || ffmpegProc.stdin.destroyed) {
        break;
      }

      const canWrite = ffmpegProc.stdin.write(screenshot);
      if (!canWrite && ffmpegProc.stdin.writable) {
        await new Promise<void>((resolve) => {
          let resolved = false;
          const done = () => {
            if (!resolved) {
              resolved = true;
              ffmpegProc.stdin.off("drain", done);
              ffmpegProc.off("close", done);
              resolve();
            }
          };
          ffmpegProc.stdin.once("drain", done);
          ffmpegProc.once("close", done);
          setTimeout(done, 1000);
        });
      }

      const currentRss = getMemoryUsage().rss;
      if (currentRss > peakMemory) peakMemory = currentRss;
      if (currentRss > 4096) {
        throw new Error(\`Render aborted: RSS \${currentRss}MB exceeded 4096MB limit\`);
      }

      if (frame % Math.max(1, Math.floor(fps / 2)) === 0 || frame === totalFrames - 1) {
        if (onProgress) {
          await onProgress({
            stage: "rendering",
            progress: Math.round(10 + (frame / totalFrames) * 80),
            memoryUsageMb: getMemoryUsage(),
          });
        }
      }
    }

    ffmpegProc.stdin.end();

    if (onProgress) {
      await onProgress({
        stage: "encoding",
        progress: 92,
        memoryUsageMb: getMemoryUsage(),
      });
    }

    await ffmpegExitPromise;
    const outputBuffer = await fs.readFile(outputMp4Path);

    return {
      outputBuffer,
      durationMs: Date.now() - startTime,
      peakMemoryMb: peakMemory,
      capturedKeyframes,
      contract,
      verifyOk,
    };
  } finally {
    if (browser) {
      await browser.close().catch(() => {});
    }
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}
`,
    },
    {
      path: "src/workers/video-render-worker.ts",
      content: `import crypto from "node:crypto";
import { Worker, Queue, type Job as BullJob } from "bullmq";
import { Redis } from "ioredis";
import { MongoClient, type Db } from "mongodb";
import { renderCanvasVideo } from "./canvas-renderer.js";
import { createStorageAdapter } from "../lib/storage.js";

export const VIDEO_QUEUE_NAME = process.env.VIDEO_QUEUE_NAME || "video-render-queue";

export interface VideoRenderCanvasRequest {
  htmlCode: string;
  audioStorageRef?: string;
  durationSec?: number;
  fps?: number;
  width?: number;
  height?: number;
  captureTimes?: number[];
  stillsOnly?: boolean;
  verifyDeterminism?: boolean;
  tenantId?: string;
}

export function createVideoService(db: Db, redisUrl: string, queueName = VIDEO_QUEUE_NAME) {
  const connection = new Redis(redisUrl, { maxRetriesPerRequest: null, enableReadyCheck: false });
  const queue = new Queue(queueName, {
    connection: connection as any,
    defaultJobOptions: {
      attempts: 2,
      backoff: { type: "exponential", delay: 1000 },
      removeOnComplete: 100,
      removeOnFail: 200,
    },
  });

  async function renderCanvas(input: VideoRenderCanvasRequest) {
    if (!input?.htmlCode || typeof input.htmlCode !== "string") {
      throw new Error("video.render.canvas requires htmlCode");
    }
    const jobId = \`vid_\${crypto.randomUUID()}\`;
    const now = Date.now();
    await db.collection("jobExecutions").insertOne({
      id: jobId,
      type: "video.render.canvas",
      status: "pending",
      progress: 0,
      stage: "queued",
      tenantId: input.tenantId || "default-tenant",
      createdAt: now,
    });

    await queue.add("video.render.canvas", {
      id: jobId,
      type: "video.render.canvas",
      payload: {
        type: "video.render.canvas",
        tenantId: input.tenantId || "default-tenant",
        input,
      },
    });

    return { jobId, status: "pending", queue: queueName };
  }

  return {
    renderCanvas,
    enqueue: renderCanvas,
    async getJobStatus(jobId: string) {
      return db.collection("jobExecutions").findOne({ id: jobId });
    },
    async close() {
      await queue.close();
      await connection.quit();
    },
  };
}

export class StandaloneVideoRenderWorker {
  private worker: Worker | null = null;
  private redis: Redis | null = null;
  private mongoClient: MongoClient | null = null;
  private db: Db | null = null;
  private workerId = \`video-worker-\${process.pid}-\${crypto.randomBytes(3).toString("hex")}\`;
  private isStopping = false;

  constructor(
    private readonly opts: {
      redisUrl?: string;
      mongoUri?: string;
      db?: Db;
      queueName?: string;
      concurrency?: number;
      storage?: ReturnType<typeof createStorageAdapter>;
    } = {}
  ) {}

  async start(): Promise<void> {
    const redisUrl = this.opts.redisUrl || process.env.REDIS_URL || "redis://127.0.0.1:6379";
    const queueName = this.opts.queueName || VIDEO_QUEUE_NAME;
    const concurrency = this.opts.concurrency ?? Math.max(1, parseInt(process.env.WORKER_CONCURRENCY || "1", 10));

    if (this.opts.db) {
      this.db = this.opts.db;
    } else {
      const mongoUri = this.opts.mongoUri || process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/app";
      this.mongoClient = new MongoClient(mongoUri);
      await this.mongoClient.connect();
      this.db = this.mongoClient.db();
    }

    this.redis = new Redis(redisUrl, {
      maxRetriesPerRequest: null,
      enableReadyCheck: false,
    });

    const storage = this.opts.storage || createStorageAdapter();

    this.worker = new Worker(
      queueName,
      async (job: BullJob) => this.processVideoJob(job, storage),
      {
        connection: this.redis as any,
        concurrency,
        lockDuration: 60000,
      }
    );
  }

  private async processVideoJob(
    bullJob: BullJob,
    storage: ReturnType<typeof createStorageAdapter>
  ): Promise<Record<string, unknown>> {
    const jobData = (bullJob.data || {}) as any;
    const jobId = String(jobData.id || bullJob.id);
    const jobsCollection = this.db!.collection("jobExecutions");

    const jobRecord = await jobsCollection.findOne({ id: jobId });
    if (!jobRecord) {
      throw new Error(\`Job \${jobId} not found in MongoDB\`);
    }
    if (jobRecord.status === "done") {
      return (jobRecord.result as Record<string, unknown>) || {};
    }

    const claimResult = await jobsCollection.updateOne(
      { id: jobId, status: { $in: ["pending", "running"] } },
      {
        $set: {
          status: "running",
          startedAt: Date.now(),
          workerId: this.workerId,
          heartbeatAt: Date.now(),
          stage: "scene_preparation",
        },
      }
    );
    if (claimResult.matchedCount === 0) {
      return {};
    }

    const heartbeatTimer = setInterval(async () => {
      if (this.isStopping) return;
      try {
        await jobsCollection.updateOne({ id: jobId, status: "running" }, { $set: { heartbeatAt: Date.now() } });
      } catch {
        // ignore transient heartbeat errors
      }
    }, 10_000);
    heartbeatTimer.unref?.();

    try {
      const payload = jobData.payload || {};
      const input = payload.input || payload;

      const isCanvasJob =
        jobRecord.type === "video.render.canvas" ||
        bullJob.name === "video.render.canvas" ||
        payload.type === "video.render.canvas" ||
        Boolean(input.htmlCode);

      if (!isCanvasJob) {
        throw new Error(\`Unsupported video job type "\${jobRecord.type || bullJob.name}". Only video.render.canvas is supported.\`);
      }
      if (!input.htmlCode || typeof input.htmlCode !== "string") {
        throw new Error("video.render.canvas requires htmlCode");
      }

      let audioBuffer: Buffer | undefined;
      if (typeof input.audioStorageRef === "string" && input.audioStorageRef.trim()) {
        try {
          const audioRes = await storage.getBuffer(input.audioStorageRef.trim());
          audioBuffer = audioRes.buffer;
        } catch {
          // Audio asset missing or unreadable; continue without audio
        }
      }

      const renderResult = await renderCanvasVideo(
        {
          htmlCode: input.htmlCode,
          audioBuffer,
          durationSec: input.durationSec || 5,
          fps: input.fps || 30,
          width: input.width || 1080,
          height: input.height || 1920,
          captureTimes: Array.isArray(input.captureTimes) ? input.captureTimes : undefined,
          stillsOnly: Boolean(input.stillsOnly),
          verifyDeterminism: Boolean(input.verifyDeterminism),
        },
        async (update) => {
          await bullJob.updateProgress(update.progress);
          await jobsCollection.updateOne(
            { id: jobId, status: "running" },
            {
              $set: {
                progress: update.progress,
                stage: update.stage,
                heartbeatAt: Date.now(),
                "metadata.memoryUsage": update.memoryUsageMb,
              },
            }
          );
        }
      );

      await jobsCollection.updateOne(
        { id: jobId, status: "running" },
        { $set: { progress: 95, stage: "asset_persisting", heartbeatAt: Date.now() } }
      );

      const tenantId = String(jobRecord.tenantId || payload.tenantId || "default-tenant");
      const checksum = crypto.createHash("sha256").update(renderResult.outputBuffer).digest("hex");

      const saved = await storage.create({
        filename: \`\${tenantId}-\${jobId}.mp4\`,
        buffer: renderResult.outputBuffer,
        mimeType: "video/mp4",
      });

      const thumbnails: Array<{ timeSec: number; assetId: string; storageRef: string; url: string }> = [];
      for (let i = 0; i < renderResult.capturedKeyframes.length; i++) {
        const kf = renderResult.capturedKeyframes[i];
        const savedThumb = await storage.create({
          filename: \`\${tenantId}-\${jobId}-kf-\${i}.png\`,
          buffer: kf.buffer,
          mimeType: "image/png",
        });
        const thumbUrl = await storage.getSignedUrl(savedThumb.key, { expiresInSeconds: 3600 });
        thumbnails.push({
          timeSec: kf.timeSec,
          assetId: savedThumb.key,
          storageRef: savedThumb.key,
          url: thumbUrl.url,
        });
      }

      const signedVideo = await storage.getSignedUrl(saved.key, { expiresInSeconds: 3600 });
      const finishedAt = Date.now();
      const finalResult = {
        assetId: saved.key,
        storageRef: saved.key,
        size: renderResult.outputBuffer.length,
        checksum,
        url: signedVideo.url,
        durationMs: renderResult.durationMs,
        peakMemoryMb: renderResult.peakMemoryMb,
        contract: renderResult.contract,
        verifyOk: renderResult.verifyOk,
        thumbnails,
      };

      await jobsCollection.updateOne(
        { id: jobId },
        {
          $set: {
            status: "done",
            progress: 100,
            stage: "completed",
            finishedAt,
            durationMs: finishedAt - (jobRecord.startedAt || finishedAt),
            result: finalResult,
          },
        }
      );

      return finalResult;
    } catch (error: any) {
      await jobsCollection.updateOne(
        { id: jobId },
        {
          $set: {
            status: "failed",
            finishedAt: Date.now(),
            stage: "failed",
            error: {
              message: error?.message || "Video rendering failed",
              stack: error?.stack,
            },
          },
        }
      );
      throw error;
    } finally {
      clearInterval(heartbeatTimer);
    }
  }

  async stop(): Promise<void> {
    this.isStopping = true;
    if (this.worker) {
      await this.worker.close();
      this.worker = null;
    }
    if (this.redis) {
      await this.redis.quit();
      this.redis = null;
    }
    if (this.mongoClient) {
      await this.mongoClient.close();
      this.mongoClient = null;
    }
  }
}
`,
    },
    {
      path: "src/workers/video-worker-entry.ts",
      content: `import { StandaloneVideoRenderWorker } from "./video-render-worker.js";

async function main() {
  const worker = new StandaloneVideoRenderWorker();
  await worker.start();
  console.log("Standalone Canvas Video Render Worker started.");

  const shutdown = async () => {
    await worker.stop();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error("Failed to start video render worker:", err);
  process.exit(1);
});
`,
    },
    {
      path: "Dockerfile.video-worker",
      content: `FROM node:20-bookworm-slim AS builder
WORKDIR /app
ENV PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=true
COPY package*.json ./
RUN npm install
COPY tsconfig.json ./
COPY src ./src
RUN npm run build
RUN npm prune --omit=dev

FROM node:20-bookworm-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends \\
    chromium \\
    ffmpeg \\
    fonts-liberation \\
    fonts-freefont-ttf \\
    ca-certificates \\
    dumb-init \\
    && rm -rf /var/lib/apt/lists/*
RUN printf '%s\\n' '#!/bin/sh' 'exec /usr/bin/chromium --no-sandbox --disable-setuid-sandbox --disable-dev-shm-usage --disable-gpu "$@"' > /usr/bin/chromium-wrapper \\
    && chmod +x /usr/bin/chromium-wrapper
ENV PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium-wrapper
ENV PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=true
ENV NODE_ENV=production
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/package.json ./package.json
USER node
ENTRYPOINT ["/usr/bin/dumb-init", "--"]
CMD ["node", "dist/workers/video-worker-entry.js"]
`,
    },
  ];
}
