import type { StudioSnapshot } from "../../commands/snapshot.js";
import type { ExportArchitecture, GeneratedFile } from "../types.js";
import { toSafeIdentifier } from "./flows.js";
import { hoistAndRewriteLibImports } from "../../__generated__/sandbox-compiler/index.js";
import { MEDIA_CONTRACT_TS_SOURCE } from "./media-contract-source.js";

export function emitJobsAndServices(
  snapshot: StudioSnapshot,
  arch: ExportArchitecture
): GeneratedFile[] {
  const files: GeneratedFile[] = [];

  if (arch.queue === "bullmq-redis") {
    const sortedJobs = [...(snapshot.jobs || [])].sort((a, b) => a.id.localeCompare(b.id));

    for (const job of sortedJobs) {
      const targetPath = `src/jobs/${job.id}.ts`;
      const rewritten = hoistAndRewriteLibImports(
        [
          {
            unitId: job.id,
            sourcePath: job.file?.entry || `jobs/${job.id}/action.ts`,
            code: job.code,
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

    const imports = sortedJobs
      .map((j) => `import job_${toSafeIdentifier(j.id)} from "../jobs/${j.id}.js";`)
      .join("\n");
    const handlers = sortedJobs
      .map((j) => `  ${JSON.stringify(j.id)}: job_${toSafeIdentifier(j.id)},`)
      .join("\n");

    files.push({
      path: "src/lib/queues.ts",
      content: `import { Queue, Worker } from "bullmq";
import { Redis } from "ioredis";
${imports}

const JOB_HANDLERS: Record<string, (ctx: any) => Promise<any>> = {
${handlers}
};

export interface JobRunOptions {
  attempts?: number;
  backoffMs?: number;
  delay?: number;
}

export interface JobsAdapter {
  run(jobId: string, payload?: Record<string, any>, opts?: JobRunOptions): Promise<{ jobId: string }>;
  close(): Promise<void>;
}

export function createJobsAdapter(
  redisUrl: string,
  buildJobCtx: (payload: Record<string, any>) => any,
  adapterOpts?: {
    queueName?: string;
    concurrency?: number;
    customHandlers?: Record<string, (ctx: any) => Promise<any>>;
  }
): JobsAdapter {
  const queueName = adapterOpts?.queueName || process.env.BULLMQ_QUEUE_NAME || "backant-jobs";
  const concurrency = adapterOpts?.concurrency ?? Math.max(1, Number(process.env.BULLMQ_CONCURRENCY || 5));
  const mergedHandlers = { ...JOB_HANDLERS, ...(adapterOpts?.customHandlers || {}) };

  const connection = new Redis(redisUrl, { maxRetriesPerRequest: null });
  const queue = new Queue(queueName, {
    connection: connection as any,
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: "exponential", delay: 200 },
      removeOnComplete: 100,
      removeOnFail: 200,
    },
  });

  const worker = new Worker(
    queueName,
    async (job) => {
      const handler = mergedHandlers[job.name];
      if (!handler) {
        throw new Error(\`Unknown job handler: \${job.name}\`);
      }
      return handler(buildJobCtx(job.data || {}));
    },
    { connection: connection as any, concurrency }
  );

  return {
    async run(jobId: string, payload: Record<string, any> = {}, opts?: JobRunOptions) {
      const created = await queue.add(jobId, payload, {
        ...(opts?.attempts !== undefined ? { attempts: opts.attempts } : {}),
        ...(opts?.backoffMs !== undefined ? { backoff: { type: "exponential", delay: opts.backoffMs } } : {}),
        ...(opts?.delay !== undefined ? { delay: opts.delay } : {}),
      });
      return { jobId: String(created.id || jobId) };
    },
    async close() {
      await worker.close();
      await queue.close();
      await connection.quit();
    },
  };
}
`,
    });
  }

  if (arch.storage === "s3-r2") {
    files.push({
      path: "src/lib/storage.ts",
      content: `import crypto from "node:crypto";
import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand, ListObjectsV2Command } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

export function createStorageAdapter() {
  const bucket = process.env.S3_BUCKET || "backant-assets";
  const endpoint = process.env.S3_ENDPOINT;
  const region = process.env.S3_REGION || "auto";

  const client = new S3Client({
    region,
    ...(endpoint ? { endpoint, forcePathStyle: true } : {}),
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
    credentials:
      process.env.S3_ACCESS_KEY_ID && process.env.S3_SECRET_ACCESS_KEY
        ? {
            accessKeyId: process.env.S3_ACCESS_KEY_ID,
            secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
          }
        : undefined,
  });

  return {
    async getUploadUrl(opts: { filename: string; mimeType?: string; size?: number; visibility?: string }) {
      const id = crypto.randomUUID();
      const key = \`assets/\${id}/\${opts.filename}\`;
      const cmd = new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        ContentType: opts.mimeType || "application/octet-stream",
      });
      const uploadUrl = await getSignedUrl(client, cmd, { expiresIn: 900 });
      return { uploadId: id, assetId: key, uploadUrl, key, visibility: opts.visibility || "private" };
    },
    async completeUpload(uploadId: string) {
      return { id: uploadId, status: "ready" };
    },
    async create(opts: { buffer: Buffer; filename: string; mimeType?: string; visibility?: string }) {
      const id = crypto.randomUUID();
      const key = \`assets/\${id}/\${opts.filename}\`;
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: opts.buffer,
          ContentType: opts.mimeType || "application/octet-stream",
        })
      );
      return { id: key, key, mimeType: opts.mimeType || "application/octet-stream", size: opts.buffer.length };
    },
    async getSignedUrl(assetId: string, opts?: { download?: boolean; expiresInSeconds?: number }) {
      const cmd = new GetObjectCommand({
        Bucket: bucket,
        Key: assetId,
        ...(opts?.download ? { ResponseContentDisposition: "attachment" } : {}),
      });
      const url = await getSignedUrl(client, cmd, { expiresIn: opts?.expiresInSeconds ?? 900 });
      return { assetId, url };
    },
    async getBuffer(assetId: string) {
      const res = await client.send(new GetObjectCommand({ Bucket: bucket, Key: assetId }));
      const chunks: Uint8Array[] = [];
      for await (const chunk of res.Body as AsyncIterable<Uint8Array>) {
        chunks.push(chunk);
      }
      return { buffer: Buffer.concat(chunks), mimeType: res.ContentType || "application/octet-stream" };
    },
    async list(opts?: { limit?: number }) {
      const res = await client.send(new ListObjectsV2Command({ Bucket: bucket, MaxKeys: opts?.limit ?? 50 }));
      return (res.Contents || []).map((o) => ({ id: o.Key || "", size: o.Size || 0 }));
    },
    async delete(assetId: string) {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: assetId }));
      return { id: assetId, deleted: true };
    },
  };
}
`,
    });
  }

  if (arch.pdf === "gotenberg") {
    files.push({
      path: "src/lib/pdf.ts",
      content: `export function createPdfService(assets?: {
  getBuffer?: (assetId: string) => Promise<{ buffer: Buffer; mimeType?: string }>;
  create?: (opts: { buffer: Buffer; filename: string; mimeType?: string }) => Promise<{ id: string; size?: number }>;
}) {
  const baseUrl = (process.env.PDF_RENDERER_URL || "http://gotenberg:3000").replace(/\\/$/, "");
  const bodyLimit = 12 * 1024 * 1024;

  const render = async (opts: {
    html: string;
    format?: string;
    headerHtml?: string;
    footerHtml?: string;
    files?: Array<{ assetId: string; filename: string }>;
    saveAsAsset?: boolean | { filename?: string; metadata?: Record<string, unknown> };
  }) => {
    const form = new FormData();
    form.append("files", new Blob([opts.html], { type: "text/html" }), "index.html");
    if (opts.headerHtml) form.append("files", new Blob([opts.headerHtml], { type: "text/html" }), "header.html");
    if (opts.footerHtml) form.append("files", new Blob([opts.footerHtml], { type: "text/html" }), "footer.html");
    let total = Buffer.byteLength(opts.html) + Buffer.byteLength(opts.headerHtml || "") + Buffer.byteLength(opts.footerHtml || "");
    for (const file of opts.files || []) {
      if (!assets?.getBuffer) throw new Error("Storage is required for pdf.render files");
      const loaded = await assets.getBuffer(file.assetId);
      const buf = Buffer.isBuffer(loaded.buffer) ? loaded.buffer : Buffer.from(loaded.buffer);
      total += buf.length;
      if (total > bodyLimit) {
        throw new Error("PDF_RENDER_INPUT_TOO_LARGE: multipart body exceeds the 12 MB Gotenberg limit");
      }
      form.append("files", new Blob([buf], { type: loaded.mimeType || "application/octet-stream" }), file.filename);
    }
    const res = await fetch(\`\${baseUrl}/forms/chromium/convert/html\`, { method: "POST", body: form });
    if (!res.ok) throw new Error(\`Gotenberg PDF render failed (HTTP \${res.status})\`);
    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length < 5 || buffer.subarray(0, 5).toString("latin1") !== "%PDF-") {
      throw new Error("PDF renderer returned a non-PDF payload");
    }
    const save = opts.saveAsAsset;
    if (save) {
      if (!assets?.create) throw new Error("Storage is required for pdf.render saveAsAsset");
      const filename = typeof save === "object" && save.filename ? save.filename : "render.pdf";
      const saved = await assets.create({ buffer, filename, mimeType: "application/pdf" });
      return { assetId: saved.id, mimeType: "application/pdf" as const, size: buffer.length };
    }
    return { buffer, mimeType: "application/pdf" as const, size: buffer.length };
  };

  return { render, export: render };
}
`,
    });
  }

  if (arch.services.includes("pdf-parser")) {
    files.push({
      path: "src/lib/pdf-parser.ts",
      content: `export function createPdfParserService(assets?: {
  getBuffer?: (assetId: string) => Promise<{ buffer: Buffer; mimeType?: string; filename?: string }>;
  create?: (opts: { buffer: Buffer; filename: string; mimeType?: string }) => Promise<{ id: string; size?: number }>;
}) {
  const baseUrl = (process.env.PDF_PARSER_URL || "http://pdf-parser:3000").replace(/\\/$/, "");

  const parse = async (opts: {
    input: { assetId: string };
    pages?: number[] | string;
    granularity?: "page" | "block" | "line" | "span";
    includeText?: boolean;
  }) => {
    if (!assets?.getBuffer) throw new Error("Storage is required for pdf.parse");
    const started = Date.now();
    const loaded = await assets.getBuffer(opts.input.assetId);
    const buf = Buffer.isBuffer(loaded.buffer) ? loaded.buffer : Buffer.from(loaded.buffer);
    const form = new FormData();
    form.append("file", new Blob([buf], { type: "application/pdf" }), loaded.filename || "input.pdf");
    form.append(
      "spec",
      JSON.stringify({
        granularity: opts.granularity ?? "block",
        includeText: opts.includeText !== false,
        ...(opts.pages !== undefined ? { pages: opts.pages } : {}),
      })
    );
    const res = await fetch(\`\${baseUrl}/v1/pdf/parse\`, { method: "POST", body: form });
    if (!res.ok) throw new Error(\`PDF parse failed (HTTP \${res.status})\`);
    const data = (await res.json()) as { pageCount: number; pages: unknown[] };
    return {
      pageCount: data.pageCount,
      pages: data.pages,
      durationMs: Date.now() - started,
    };
  };

  const renderPage = async (opts: {
    input: { assetId: string };
    page: number;
    dpi?: number;
    clip?: { x: number; y: number; width: number; height: number };
    format?: "png" | "webp" | "jpeg";
    quality?: number;
    output?: { filename?: string };
  }) => {
    if (!assets?.getBuffer || !assets?.create) throw new Error("Storage is required for pdf.renderPage");
    const started = Date.now();
    const loaded = await assets.getBuffer(opts.input.assetId);
    const buf = Buffer.isBuffer(loaded.buffer) ? loaded.buffer : Buffer.from(loaded.buffer);
    const format = opts.format ?? "png";
    const form = new FormData();
    form.append("file", new Blob([buf], { type: "application/pdf" }), loaded.filename || "input.pdf");
    form.append(
      "spec",
      JSON.stringify({
        page: opts.page,
        dpi: opts.dpi ?? 150,
        format,
        ...(opts.quality !== undefined ? { quality: opts.quality } : {}),
        ...(opts.clip ? { clip: opts.clip } : {}),
      })
    );
    const res = await fetch(\`\${baseUrl}/v1/pdf/render-page\`, { method: "POST", body: form });
    if (!res.ok) throw new Error(\`PDF renderPage failed (HTTP \${res.status})\`);
    const outBuf = Buffer.from(await res.arrayBuffer());
    const width = Number(res.headers.get("x-image-width") || 0);
    const height = Number(res.headers.get("x-image-height") || 0);
    const mimeType = format === "jpeg" ? "image/jpeg" : format === "webp" ? "image/webp" : "image/png";
    const filename = opts.output?.filename || \`page-\${opts.page}.\${format === "jpeg" ? "jpg" : format}\`;
    const saved = await assets.create({ buffer: outBuf, filename, mimeType });
    return {
      assetId: saved.id,
      mimeType,
      size: outBuf.length,
      width,
      height,
      page: opts.page,
      format,
      durationMs: Date.now() - started,
    };
  };

  const merge = async (opts: {
    inputs: Array<{ assetId: string; pages?: number[] | string }>;
    saveAsAsset?: true | { filename?: string };
  }) => {
    if (!assets?.getBuffer || !assets?.create) throw new Error("Storage is required for pdf.merge");
    const started = Date.now();
    const form = new FormData();
    const items: Array<{ pages?: number[] | string }> = [];
    for (const item of opts.inputs) {
      const loaded = await assets.getBuffer(item.assetId);
      const buf = Buffer.isBuffer(loaded.buffer) ? loaded.buffer : Buffer.from(loaded.buffer);
      form.append("files", new Blob([buf], { type: "application/pdf" }), loaded.filename || "input.pdf");
      items.push(item.pages !== undefined ? { pages: item.pages } : {});
    }
    form.append("spec", JSON.stringify({ items }));
    const res = await fetch(\`\${baseUrl}/v1/pdf/merge\`, { method: "POST", body: form });
    if (!res.ok) throw new Error(\`PDF merge failed (HTTP \${res.status})\`);
    const outBuf = Buffer.from(await res.arrayBuffer());
    const pageCount = Number(res.headers.get("x-page-count") || 0);
    const filename = typeof opts.saveAsAsset === "object" && opts.saveAsAsset?.filename ? opts.saveAsAsset.filename : "merged.pdf";
    const saved = await assets.create({ buffer: outBuf, filename, mimeType: "application/pdf" });
    return { assetId: saved.id, mimeType: "application/pdf" as const, size: outBuf.length, pageCount, durationMs: Date.now() - started };
  };

  const replacePages = async (opts: {
    input: { assetId: string };
    replacements: Array<{ page: number; input: { assetId: string }; sourcePage?: number; fitToTarget?: boolean }>;
    saveAsAsset?: true | { filename?: string };
  }) => {
    if (!assets?.getBuffer || !assets?.create) throw new Error("Storage is required for pdf.replacePages");
    const started = Date.now();
    const form = new FormData();
    const baseLoaded = await assets.getBuffer(opts.input.assetId);
    const baseBuf = Buffer.isBuffer(baseLoaded.buffer) ? baseLoaded.buffer : Buffer.from(baseLoaded.buffer);
    form.append("files", new Blob([baseBuf], { type: "application/pdf" }), baseLoaded.filename || "base.pdf");

    const assetIdx = new Map<string, number>();
    const specs: Array<{ page: number; fileIndex: number; sourcePage: number; fitToTarget: boolean }> = [];
    let nextIdx = 0;
    for (const rep of opts.replacements) {
      let fileIndex = assetIdx.get(rep.input.assetId);
      if (fileIndex === undefined) {
        const repLoaded = await assets.getBuffer(rep.input.assetId);
        const repBuf = Buffer.isBuffer(repLoaded.buffer) ? repLoaded.buffer : Buffer.from(repLoaded.buffer);
        form.append("files", new Blob([repBuf], { type: "application/pdf" }), repLoaded.filename || "replacement.pdf");
        fileIndex = nextIdx++;
        assetIdx.set(rep.input.assetId, fileIndex);
      }
      specs.push({ page: rep.page, fileIndex, sourcePage: rep.sourcePage ?? 1, fitToTarget: Boolean(rep.fitToTarget) });
    }
    form.append("spec", JSON.stringify({ replacements: specs }));
    const res = await fetch(\`\${baseUrl}/v1/pdf/replace-pages\`, { method: "POST", body: form });
    if (!res.ok) throw new Error(\`PDF replacePages failed (HTTP \${res.status})\`);
    const outBuf = Buffer.from(await res.arrayBuffer());
    const pageCount = Number(res.headers.get("x-page-count") || 0);
    const filename = typeof opts.saveAsAsset === "object" && opts.saveAsAsset?.filename ? opts.saveAsAsset.filename : "replaced.pdf";
    const saved = await assets.create({ buffer: outBuf, filename, mimeType: "application/pdf" });
    return { assetId: saved.id, mimeType: "application/pdf" as const, size: outBuf.length, pageCount, durationMs: Date.now() - started };
  };

  const deletePages = async (opts: {
    input: { assetId: string };
    pages: number[] | string;
    saveAsAsset?: true | { filename?: string };
  }) => {
    if (!assets?.getBuffer || !assets?.create) throw new Error("Storage is required for pdf.deletePages");
    const started = Date.now();
    const loaded = await assets.getBuffer(opts.input.assetId);
    const buf = Buffer.isBuffer(loaded.buffer) ? loaded.buffer : Buffer.from(loaded.buffer);
    const form = new FormData();
    form.append("file", new Blob([buf], { type: "application/pdf" }), loaded.filename || "input.pdf");
    form.append("spec", JSON.stringify({ pages: opts.pages }));
    const res = await fetch(\`\${baseUrl}/v1/pdf/delete-pages\`, { method: "POST", body: form });
    if (!res.ok) throw new Error(\`PDF deletePages failed (HTTP \${res.status})\`);
    const outBuf = Buffer.from(await res.arrayBuffer());
    const pageCount = Number(res.headers.get("x-page-count") || 0);
    const filename = typeof opts.saveAsAsset === "object" && opts.saveAsAsset?.filename ? opts.saveAsAsset.filename : "trimmed.pdf";
    const saved = await assets.create({ buffer: outBuf, filename, mimeType: "application/pdf" });
    return { assetId: saved.id, mimeType: "application/pdf" as const, size: outBuf.length, pageCount, durationMs: Date.now() - started };
  };

  const reorderPages = async (opts: {
    input: { assetId: string };
    pages: number[];
    saveAsAsset?: true | { filename?: string };
  }) => {
    if (!assets?.getBuffer || !assets?.create) throw new Error("Storage is required for pdf.reorderPages");
    const started = Date.now();
    const loaded = await assets.getBuffer(opts.input.assetId);
    const buf = Buffer.isBuffer(loaded.buffer) ? loaded.buffer : Buffer.from(loaded.buffer);
    const form = new FormData();
    form.append("file", new Blob([buf], { type: "application/pdf" }), loaded.filename || "input.pdf");
    form.append("spec", JSON.stringify({ pages: opts.pages }));
    const res = await fetch(\`\${baseUrl}/v1/pdf/reorder-pages\`, { method: "POST", body: form });
    if (!res.ok) throw new Error(\`PDF reorderPages failed (HTTP \${res.status})\`);
    const outBuf = Buffer.from(await res.arrayBuffer());
    const pageCount = Number(res.headers.get("x-page-count") || 0);
    const filename = typeof opts.saveAsAsset === "object" && opts.saveAsAsset?.filename ? opts.saveAsAsset.filename : "reordered.pdf";
    const saved = await assets.create({ buffer: outBuf, filename, mimeType: "application/pdf" });
    return { assetId: saved.id, mimeType: "application/pdf" as const, size: outBuf.length, pageCount, durationMs: Date.now() - started };
  };

  return { parse, renderPage, merge, replacePages, deletePages, reorderPages };
}
`,
    });
  }

  if (arch.services.includes("archive")) {
    files.push({
      path: "src/lib/archive.ts",
      content: `import yauzl from "yauzl";
import yazl from "yazl";
import { pipeline } from "node:stream/promises";

function openFromBuffer(buf: Buffer): Promise<yauzl.ZipFile> {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buf, { lazyEntries: true }, (err, zf) => (err || !zf ? reject(err || new Error("Invalid ZIP")) : resolve(zf)));
  });
}

export function createArchiveService(assets?: { getBuffer?: (id: string) => Promise<{ buffer: Buffer; filename?: string }>; create?: (input: { buffer: Buffer; filename: string; mimeType: string }) => Promise<{ id: string }> }) {
  return {
    async listEntries(opts: { input: { assetId: string } }) {
      if (!assets?.getBuffer) throw new Error("Storage is required for archive.listEntries");
      const started = Date.now();
      const loaded = await assets.getBuffer(opts.input.assetId);
      const zf = await openFromBuffer(Buffer.isBuffer(loaded.buffer) ? loaded.buffer : Buffer.from(loaded.buffer));
      const entries: Array<{ name: string; compressedSize: number; uncompressedSize: number; isDirectory: boolean }> = [];
      await new Promise<void>((resolve, reject) => {
        zf.on("error", reject);
        zf.on("end", resolve);
        zf.on("entry", (e: yauzl.Entry) => {
          entries.push({ name: e.fileName, compressedSize: e.compressedSize, uncompressedSize: e.uncompressedSize, isDirectory: /\\/$/.test(e.fileName) });
          zf.readEntry();
        });
        zf.readEntry();
      });
      return { entries, totalEntries: entries.length, durationMs: Date.now() - started };
    },
    async readEntry(opts: { input: { assetId: string }; entry: string; encoding?: "utf8" | "base64" }) {
      if (!assets?.getBuffer) throw new Error("Storage is required for archive.readEntry");
      const started = Date.now();
      const enc = opts.encoding ?? "utf8";
      const loaded = await assets.getBuffer(opts.input.assetId);
      const zf = await openFromBuffer(Buffer.isBuffer(loaded.buffer) ? loaded.buffer : Buffer.from(loaded.buffer));
      const found = await new Promise<yauzl.Entry | null>((resolve, reject) => {
        zf.on("error", reject);
        zf.on("end", () => resolve(null));
        zf.on("entry", (e: yauzl.Entry) => (e.fileName === opts.entry ? resolve(e) : zf.readEntry()));
        zf.readEntry();
      });
      if (!found) throw new Error(\`Archive entry not found: \${opts.entry}\`);
      const stream = await new Promise<NodeJS.ReadableStream>((res, rej) => zf.openReadStream(found, (err, s) => (err || !s ? rej(err) : res(s))));
      const chunks: Buffer[] = [];
      for await (const c of stream) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
      const buf = Buffer.concat(chunks);
      return { entry: opts.entry, content: buf.toString(enc), size: buf.length, encoding: enc, durationMs: Date.now() - started };
    },
    async readEntries(opts: { input: { assetId: string }; entries: string[]; encoding?: "utf8" | "base64" }) {
      if (!assets?.getBuffer) throw new Error("Storage is required for archive.readEntries");
      const started = Date.now();
      const enc = opts.encoding ?? "utf8";
      const loaded = await assets.getBuffer(opts.input.assetId);
      const zf = await openFromBuffer(Buffer.isBuffer(loaded.buffer) ? loaded.buffer : Buffer.from(loaded.buffer));
      const targetSet = new Set(opts.entries);
      const byName = new Map<string, { entry: string; content: string; size: number; encoding: "utf8" | "base64" }>();
      await new Promise<void>((resolve, reject) => {
        zf.on("error", reject);
        zf.on("end", resolve);
        zf.on("entry", async (e: yauzl.Entry) => {
          try {
            if (targetSet.has(e.fileName) && !/\\/$/.test(e.fileName)) {
              const stream = await new Promise<NodeJS.ReadableStream>((res, rej) => zf.openReadStream(e, (err, s) => (err || !s ? rej(err) : res(s))));
              const chunks: Buffer[] = [];
              for await (const c of stream) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
              const buf = Buffer.concat(chunks);
              byName.set(e.fileName, { entry: e.fileName, content: buf.toString(enc), size: buf.length, encoding: enc });
              if (byName.size === targetSet.size) { resolve(); return; }
            }
            zf.readEntry();
          } catch (err) { reject(err); }
        });
        zf.readEntry();
      });
      return { entries: opts.entries.map((name) => byName.get(name)!).filter(Boolean), durationMs: Date.now() - started };
    },
    async patchEntries(opts: { input: { assetId: string }; patches?: Array<{ entry: string; content: string | Buffer; encoding?: "utf8" | "base64" }>; deleteEntries?: string[]; saveAsAsset?: true | { filename?: string; mimeType?: string } }) {
      if (!assets?.getBuffer || !assets?.create) throw new Error("Storage is required for archive.patchEntries");
      const started = Date.now();
      const loaded = await assets.getBuffer(opts.input.assetId);
      const zf = await openFromBuffer(Buffer.isBuffer(loaded.buffer) ? loaded.buffer : Buffer.from(loaded.buffer));
      const out = new yazl.ZipFile();
      const patchMap = new Map((opts.patches ?? []).map((p) => [p.entry, Buffer.isBuffer(p.content) ? p.content : Buffer.from(p.content, p.encoding ?? "utf8")]));
      const delSet = new Set(opts.deleteEntries ?? []);
      const seen = new Set<string>();
      const outChunks: Buffer[] = [];
      const done = pipeline(out.outputStream, async (src) => { for await (const c of src) outChunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)); });
      await new Promise<void>((resolve, reject) => {
        zf.on("error", reject);
        zf.on("end", resolve);
        zf.on("entry", async (e: yauzl.Entry) => {
          try {
            if (/\\/$/.test(e.fileName)) { if (!delSet.has(e.fileName.replace(/\\/$/, ""))) out.addEmptyDirectory(e.fileName); zf.readEntry(); return; }
            if (delSet.has(e.fileName)) { zf.readEntry(); return; }
            seen.add(e.fileName);
            const rep = patchMap.get(e.fileName);
            if (rep) { out.addBuffer(rep, e.fileName); zf.readEntry(); return; }
            const s = await new Promise<NodeJS.ReadableStream>((res, rej) => zf.openReadStream(e, (err, st) => (err || !st ? rej(err) : res(st))));
            const chunks: Buffer[] = [];
            for await (const c of s) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
            out.addBuffer(Buffer.concat(chunks), e.fileName, { compress: true });
            zf.readEntry();
          } catch (err) { reject(err); }
        });
        zf.readEntry();
      });
      for (const [name, buf] of patchMap.entries()) {
        if (!seen.has(name) && !delSet.has(name)) { out.addBuffer(buf, name); seen.add(name); }
      }
      out.end();
      await done;
      const outBuf = Buffer.concat(outChunks);
      const saveOpts = typeof opts.saveAsAsset === "object" && opts.saveAsAsset ? opts.saveAsAsset : {};
      const filename = saveOpts.filename || loaded.filename || "patched.zip";
      const mimeType = saveOpts.mimeType || "application/zip";
      const saved = await assets.create({ buffer: outBuf, filename, mimeType });
      return { assetId: saved.id, mimeType, size: outBuf.length, entryCount: seen.size, durationMs: Date.now() - started };
    },
  };
}
`,
    });
  }

  if (arch.services.includes("xml")) {
    files.push({
      path: "src/lib/xml.ts",
      content: `import { XMLBuilder, XMLParser } from "fast-xml-parser";

export function createXmlService() {
  return {
    async parse(xml: string, options: { preserveOrder?: boolean; ignoreAttributes?: boolean; removeNSPrefix?: boolean; trimValues?: boolean } = {}) {
      const parser = new XMLParser({
        preserveOrder: options.preserveOrder ?? true,
        ignoreAttributes: options.ignoreAttributes ?? false,
        removeNSPrefix: options.removeNSPrefix ?? false,
        trimValues: options.trimValues ?? false,
        attributeNamePrefix: "@_",
        processEntities: false,
        cdataPropName: "#cdata",
        commentPropName: "#comment",
        parseTagValue: false,
        parseAttributeValue: false,
      });
      return parser.parse(xml);
    },
    async stringify(data: unknown, options: { preserveOrder?: boolean; ignoreAttributes?: boolean; format?: boolean; suppressEmptyNode?: boolean } = {}) {
      const builder = new XMLBuilder({
        preserveOrder: options.preserveOrder ?? true,
        ignoreAttributes: options.ignoreAttributes ?? false,
        format: options.format ?? false,
        suppressEmptyNode: options.suppressEmptyNode ?? true,
        attributeNamePrefix: "@_",
        cdataPropName: "#cdata",
        commentPropName: "#comment",
      });
      return builder.build(data);
    },
  };
}
`,
    });
  }

  if (arch.services.includes("office")) {
    files.push({
      path: "src/lib/office.ts",
      content: `export function createOfficeService(assets?: { getBuffer?: (id: string) => Promise<{ buffer: Buffer; filename?: string }>; create?: (input: { buffer: Buffer; filename: string; mimeType: string }) => Promise<{ id: string }> }) {
  const baseUrl = (process.env.OFFICE_URL || "http://office:3000").replace(/\\/$/, "");
  return {
    async convert(opts: { input: { assetId: string }; outputFormat?: "pdf"; saveAsAsset?: true | { filename?: string } }) {
      if (!assets?.getBuffer || !assets?.create) throw new Error("Storage is required for office.convert");
      const started = Date.now();
      const loaded = await assets.getBuffer(opts.input.assetId);
      const buf = Buffer.isBuffer(loaded.buffer) ? loaded.buffer : Buffer.from(loaded.buffer);
      const form = new FormData();
      form.append("file", new Blob([buf], { type: "application/octet-stream" }), loaded.filename || "document.pptx");
      form.append("spec", JSON.stringify({ outputFormat: opts.outputFormat ?? "pdf" }));
      const res = await fetch(\`\${baseUrl}/v1/office/convert\`, { method: "POST", body: form });
      if (!res.ok) throw new Error(\`Office convert failed (HTTP \${res.status})\`);
      const outBuf = Buffer.from(await res.arrayBuffer());
      const saveOpts = typeof opts.saveAsAsset === "object" && opts.saveAsAsset ? opts.saveAsAsset : {};
      const filename = saveOpts.filename || (loaded.filename ? loaded.filename.replace(/\\.[^.]+$/, ".pdf") : "converted.pdf");
      const saved = await assets.create({ buffer: outBuf, filename, mimeType: "application/pdf" });
      return { assetId: saved.id, mimeType: "application/pdf" as const, size: outBuf.length, durationMs: Date.now() - started };
    },
  };
}
`,
    });
  }

  if (arch.services.includes("llm")) {
    files.push({
      path: "src/lib/llm.ts",
      content: `export function createLlmService() {
  return {
    async complete(input: {
      prompt?: string;
      messages?: Array<{ role: string; content: string }>;
      model?: string;
      provider?: string;
      apiKey?: string;
      baseURL?: string;
      temperature?: number;
      maxTokens?: number;
    }) {
      const apiKey = input.apiKey || process.env.OPENAI_API_KEY || process.env.GROQ_API_KEY || process.env.LLM_API_KEY;
      if (!apiKey) {
        throw new Error("OPENAI_API_KEY, GROQ_API_KEY, or LLM_API_KEY is required for ctx.services.llm.complete()");
      }
      const baseURL = (input.baseURL || process.env.LLM_BASE_URL || "https://api.openai.com/v1").replace(/\\/$/, "");
      const messages = input.messages?.length
        ? input.messages
        : [{ role: "user", content: String(input.prompt || "") }];

      const res = await fetch(\`\${baseURL}/chat/completions\`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: \`Bearer \${apiKey}\`,
        },
        body: JSON.stringify({
          model: input.model || process.env.LLM_MODEL || "gpt-4o-mini",
          messages,
          ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
          ...(input.maxTokens !== undefined ? { max_tokens: input.maxTokens } : {}),
        }),
      });
      if (!res.ok) {
        throw new Error(\`LLM completion failed (HTTP \${res.status})\`);
      }
      const data = (await res.json()) as any;
      const text = String(data?.choices?.[0]?.message?.content || "");
      return { text, raw: data, usage: data?.usage };
    },
  };
}
`,
    });
  }

  if (arch.services.includes("email")) {
    files.push({
      path: "src/lib/email.ts",
      content: `export function createEmailService() {
  return {
    async send(input: { to: string | string[]; subject: string; html?: string; text?: string; from?: string }) {
      const apiKey = process.env.RESEND_API_KEY;
      const from = input.from || process.env.EMAIL_FROM || "noreply@example.com";
      if (!apiKey) {
        throw new Error("RESEND_API_KEY is required for ctx.services.email.send()");
      }
      const endpoint = process.env.RESEND_API_URL || "https://api.resend.com/emails";
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: \`Bearer \${apiKey}\`,
        },
        body: JSON.stringify({
          from,
          to: Array.isArray(input.to) ? input.to : [input.to],
          subject: input.subject,
          ...(input.html ? { html: input.html } : {}),
          ...(input.text ? { text: input.text } : {}),
        }),
      });
      if (!res.ok) {
        throw new Error(\`Email send failed (HTTP \${res.status})\`);
      }
      const data = (await res.json()) as any;
      return { id: data?.id, accepted: true };
    },
  };
}
`,
    });
  }

  if (arch.services.includes("tts")) {
    files.push({
      path: "src/lib/tts.ts",
      content: `export function createTtsService() {
  return {
    async generate(input: { text: string; voice?: string; model?: string; format?: string; apiKey?: string }) {
      const apiKey = input.apiKey || process.env.OPENAI_API_KEY;
      if (!apiKey) throw new Error("OPENAI_API_KEY is required for ctx.services.tts.generate()");
      const baseUrl = (process.env.OPENAI_API_BASE_URL || "https://api.openai.com/v1").replace(/\\/$/, "");
      const res = await fetch(\`\${baseUrl}/audio/speech\`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: \`Bearer \${apiKey}\` },
        body: JSON.stringify({
          model: input.model || "tts-1",
          voice: input.voice || "alloy",
          input: input.text,
          response_format: input.format || "mp3",
        }),
      });
      if (!res.ok) throw new Error(\`TTS generation failed (HTTP \${res.status})\`);
      return { buffer: Buffer.from(await res.arrayBuffer()), mimeType: "audio/mpeg" };
    },
  };
}
`,
    });
  }

  if (arch.services.includes("image") || arch.services.includes("image-transform")) {
    const generateMethod = arch.services.includes("image")
      ? `
    async generate(input: { prompt: string; model?: string; size?: string; apiKey?: string }) {
      const apiKey = input.apiKey || process.env.OPENAI_API_KEY;
      if (!apiKey) throw new Error("OPENAI_API_KEY is required for ctx.services.image.generate()");
      const baseUrl = (process.env.OPENAI_API_BASE_URL || "https://api.openai.com/v1").replace(/\\/$/, "");
      const res = await fetch(\`\${baseUrl}/images/generations\`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: \`Bearer \${apiKey}\` },
        body: JSON.stringify({
          model: input.model || "gpt-image-1",
          prompt: input.prompt,
          size: input.size || "1024x1024",
          response_format: "b64_json",
        }),
      });
      if (!res.ok) throw new Error(\`Image generation failed (HTTP \${res.status})\`);
      const data = (await res.json()) as any;
      const b64 = data?.data?.[0]?.b64_json || "";
      return { buffer: Buffer.from(b64, "base64"), mimeType: "image/png" };
    },`
      : "";
    const transformMethods = arch.services.includes("image-transform")
      ? `
    async transform(input: {
      input: { assetId: string };
      crop?: { left: number; top: number; width: number; height: number };
      resize?: { width?: number; height?: number; fit?: string; position?: string; withoutEnlargement?: boolean };
      rotate?: 0 | 90 | 180 | 270;
      flip?: boolean;
      flop?: boolean;
      format?: "jpeg" | "png" | "webp" | "avif";
      quality?: number;
      stripExif?: boolean;
      stripIcc?: boolean;
      output?: { filename?: string };
    }) {
      if (!assets?.getBuffer || !assets?.create) throw new Error("Storage is required for ctx.services.image.transform()");
      const loaded = await assets.getBuffer(input.input.assetId);
      const src = Buffer.isBuffer(loaded.buffer) ? loaded.buffer : Buffer.from(loaded.buffer);
      let pipeline = sharp(src, { limitInputPixels: Number(process.env.IMAGE_MAX_INPUT_PIXELS || 16777216) || false, pages: 1, animated: false }).rotate();
      if (input.crop) pipeline = pipeline.extract(input.crop);
      if (input.resize) pipeline = pipeline.resize(input.resize as any);
      if (input.rotate) pipeline = pipeline.rotate(input.rotate);
      if (input.flip) pipeline = pipeline.flip();
      if (input.flop) pipeline = pipeline.flop();
      if (input.stripExif === false && input.stripIcc !== true) pipeline = pipeline.withMetadata();
      else if (input.stripExif === false) pipeline = pipeline.keepExif();
      else if (input.stripIcc !== true) pipeline = pipeline.keepIccProfile();
      const format = input.format || "png";
      if (input.quality) pipeline = pipeline.toFormat(format, format === "png" ? { compressionLevel: 6 } : { quality: input.quality });
      else pipeline = pipeline.toFormat(format);
      const out = await pipeline.toBuffer({ resolveWithObject: true });
      const mime = format === "jpeg" ? "image/jpeg" : format === "webp" ? "image/webp" : format === "avif" ? "image/avif" : "image/png";
      const saved = await assets.create({
        buffer: out.data,
        filename: input.output?.filename || \`image.\${format === "jpeg" ? "jpg" : format}\`,
        mimeType: mime,
      });
      return { assetId: saved.id, mimeType: mime, size: out.data.length, width: out.info.width, height: out.info.height, format };
    },
    async probe(input: { input: { assetId: string } }) {
      if (!assets?.getBuffer) throw new Error("Storage is required for ctx.services.image.probe()");
      const loaded = await assets.getBuffer(input.input.assetId);
      const src = Buffer.isBuffer(loaded.buffer) ? loaded.buffer : Buffer.from(loaded.buffer);
      const meta = await sharp(src, { pages: 1, animated: false }).metadata();
      return {
        width: meta.width || 0,
        height: meta.height || 0,
        format: meta.format,
        hasAlpha: Boolean(meta.hasAlpha),
        orientation: meta.orientation || 1,
        size: src.length,
      };
    },`
      : "";
    const sharpImport = arch.services.includes("image-transform") ? `import sharp from "sharp";\n\n` : "";
    const imageSignature = arch.services.includes("image-transform")
      ? `export function createImageService(assets?: {
  getBuffer?: (assetId: string) => Promise<{ buffer: Buffer; mimeType?: string }>;
  create?: (opts: { buffer: Buffer; filename: string; mimeType?: string }) => Promise<{ id: string; size?: number }>;
}) {`
      : `export function createImageService() {`;
    files.push({
      path: "src/lib/image.ts",
      content: `${sharpImport}${imageSignature}
  return {${generateMethod}${transformMethods}
  };
}
`,
    });
  }

  if (arch.services.includes("csv") || arch.services.includes("json")) {
    files.push({
      path: "src/lib/data-export-services.ts",
      content: `function escapeCsvCell(val: unknown): string {
  const s = val === null || val === undefined ? "" : String(val);
  return /[",\\n\\r]/.test(s) ? \`"\${s.replace(/"/g, '""')}"\` : s;
}

export function createCsvService() {
  return {
    async export(input: { rows?: Array<Record<string, unknown>>; columns?: string[] }) {
      const rows = Array.isArray(input?.rows) ? input.rows : [];
      const columns = input?.columns?.length
        ? input.columns
        : rows.length
          ? Object.keys(rows[0])
          : [];
      const lines = [columns.map(escapeCsvCell).join(",")];
      for (const row of rows) {
        lines.push(columns.map((c) => escapeCsvCell(row[c])).join(","));
      }
      return { buffer: Buffer.from(lines.join("\\n") + "\\n", "utf8"), mimeType: "text/csv" };
    },
  };
}

export function createJsonService() {
  return {
    async export(input: { data?: unknown; pretty?: boolean }) {
      const text = JSON.stringify(input?.data ?? input, null, input?.pretty ? 2 : 0);
      return { buffer: Buffer.from(text, "utf8"), mimeType: "application/json" };
    },
  };
}
`,
    });
  }

  if (arch.stt === "whisper-http") {
    files.push({
      path: "src/lib/stt.ts",
      content: `export function createSttService() {
  return {
    async transcribe(opts: { buffer: Buffer; mimeType?: string; model?: string }) {
      const apiKey = process.env.OPENAI_API_KEY || process.env.GROQ_API_KEY;
      if (!apiKey) {
        throw new Error("OPENAI_API_KEY or GROQ_API_KEY is required for ctx.services.stt.transcribe()");
      }
      const endpoint = process.env.STT_API_URL || "https://api.openai.com/v1/audio/transcriptions";
      const form = new FormData();
      form.append("file", new Blob([new Uint8Array(opts.buffer)], { type: opts.mimeType || "audio/mpeg" }), "audio.mp3");
      form.append("model", opts.model || "whisper-1");

      const res = await fetch(endpoint, {
        method: "POST",
        headers: { Authorization: \`Bearer \${apiKey}\` },
        body: form,
      });
      if (!res.ok) {
        throw new Error(\`STT transcription failed (HTTP \${res.status})\`);
      }
      return (await res.json()) as { text: string };
    },
  };
}
`,
    });
  }

  if (arch.services.includes("alignment")) {
    files.push({
      path: "src/lib/alignment.ts",
      content: `import fs from "node:fs";

export interface SubtitleWordTimestamp {
  word: string;
  startMs: number;
  endMs: number;
  startFrame: number;
  endFrame: number;
}

export interface AudioAlignmentOutput {
  words: SubtitleWordTimestamp[];
  durationSec: number;
  totalWords: number;
}

function estimateSyllables(word: string): number {
  const clean = word.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (clean.length <= 3) return 1;
  const matches = clean.match(/[aeiouy]{1,2}/g);
  return matches ? Math.max(1, matches.length) : 1;
}

function estimateSyllabicTimings(words: string[], durationSec: number, fps: number): AudioAlignmentOutput {
  const counts = words.map(estimateSyllables);
  const totalSyllables = counts.reduce((a, b) => a + b, 0) || 1;
  const totalMs = durationSec * 1000;
  let currentMs = 0;
  const timedWords: SubtitleWordTimestamp[] = [];

  for (let i = 0; i < words.length; i++) {
    const wordDurationMs = Math.round(totalMs * (counts[i] / totalSyllables));
    const startMs = currentMs;
    const endMs = currentMs + wordDurationMs;
    currentMs = endMs;
    const startFrame = Math.round((startMs / 1000) * fps);
    const endFrame = Math.max(startFrame + 1, Math.round((endMs / 1000) * fps));
    timedWords.push({ word: words[i], startMs, endMs, startFrame, endFrame });
  }
  return { words: timedWords, durationSec, totalWords: words.length };
}

export function createAlignmentService() {
  return {
    async align(input: { text: string; durationSec: number; fps?: number; audioFilePath?: string; buffer?: Buffer }) {
      const fps = input.fps ?? 30;
      const wordsRaw = String(input.text || "").split(/\\s+/).filter(Boolean);
      if (wordsRaw.length === 0) {
        return { words: [], durationSec: input.durationSec, totalWords: 0 };
      }

      const apiKey = process.env.OPENAI_API_KEY;
      const audioBuf = input.buffer || (input.audioFilePath && fs.existsSync(input.audioFilePath) ? fs.readFileSync(input.audioFilePath) : null);

      if (apiKey && audioBuf) {
        try {
          const endpoint = process.env.STT_API_URL || "https://api.openai.com/v1/audio/transcriptions";
          const form = new FormData();
          form.append("file", new Blob([new Uint8Array(audioBuf)], { type: "audio/mpeg" }), "audio.mp3");
          form.append("model", "whisper-1");
          form.append("response_format", "verbose_json");
          form.append("timestamp_granularities[]", "word");
          const res = await fetch(endpoint, { method: "POST", headers: { Authorization: \`Bearer \${apiKey}\` }, body: form });
          if (res.ok) {
            const json = (await res.json()) as any;
            if (Array.isArray(json.words) && json.words.length > 0) {
              const timedWords: SubtitleWordTimestamp[] = json.words.map((w: any) => ({
                word: w.word,
                startMs: Math.round(w.start * 1000),
                endMs: Math.round(w.end * 1000),
                startFrame: Math.round(w.start * fps),
                endFrame: Math.round(w.end * fps),
              }));
              return { words: timedWords, durationSec: input.durationSec, totalWords: timedWords.length };
            }
          }
        } catch {
          // Fall back to syllabic estimator on transient Whisper errors (matches source runtime)
        }
      }

      return estimateSyllabicTimings(wordsRaw, input.durationSec, fps);
    },
  };
}
`,
    });
  }

  if (arch.services.includes("media")) {
    files.push({
      path: "src/lib/media-contract.ts",
      content: MEDIA_CONTRACT_TS_SOURCE,
    });
    files.push({
      path: "src/lib/media.ts",
      content: `import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import {
  MediaServiceError,
  buildConcatArgv,
  buildProbeArgv,
  buildTranscodeArgv,
  parseFfprobeOutput,
  validateMediaOutputSpec,
  type MediaOutputOptions,
  type MediaProbeResult,
} from "./media-contract.js";

export type MediaInput =
  | { assetId: string }
  | { buffer: Buffer | Uint8Array | ArrayBuffer; mimeType?: string; filename?: string }
  | Buffer
  | Uint8Array;

export interface MediaAssetResult {
  assetId: string;
  mimeType: string;
  size: number;
  durationSec?: number;
}

function intFromEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function appendTail(tail: Buffer, chunk: Buffer | string, maxBytes = 16 * 1024): Buffer {
  const combined = Buffer.concat([tail, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
  return combined.length <= maxBytes ? combined : combined.subarray(combined.length - maxBytes);
}

function runLocalProcess(
  bin: string,
  argv: string[],
  options: { timeoutMs: number; signal?: AbortSignal }
): Promise<{ stdout: string }> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      return reject(new MediaServiceError("MEDIA_ABORTED", "Media operation aborted", 499));
    }
    const child = spawn(bin, argv, { stdio: ["ignore", "pipe", "pipe"], shell: false });
    const stdoutChunks: Buffer[] = [];
    let stderrTail = Buffer.alloc(0);
    let settled = false;
    const timer = options.timeoutMs > 0
      ? setTimeout(() => {
          if (settled) return;
          settled = true;
          try { child.kill("SIGKILL"); } catch {}
          reject(new MediaServiceError("MEDIA_TIMEOUT", \`\${bin} timed out after \${options.timeoutMs}ms\`, 504));
        }, options.timeoutMs)
      : null;

    const onAbort = () => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try { child.kill("SIGKILL"); } catch {}
      reject(new MediaServiceError("MEDIA_ABORTED", "Media operation aborted by caller", 499));
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout.on("data", (c) => stdoutChunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
    child.stderr.on("data", (c) => { stderrTail = appendTail(stderrTail, c); });
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      reject(new MediaServiceError("MEDIA_PROCESSING_FAILED", \`Failed to spawn \${bin}: \${err.message}\`, 500));
    });
    child.on("close", (code, sig) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      if (code === 0) {
        resolve({ stdout: Buffer.concat(stdoutChunks).toString("utf8") });
      } else {
        const detail = stderrTail.toString("utf8").trim() || \`exit code \${code ?? sig}\`;
        reject(new MediaServiceError("MEDIA_PROCESSING_FAILED", \`\${bin} failed: \${detail}\`, 422));
      }
    });
  });
}

export function createMediaService(assets?: any) {
  const ffmpegBin = process.env.FFMPEG_PATH || "ffmpeg";
  const ffprobeBin = process.env.FFPROBE_PATH || "ffprobe";
  const maxConcurrency = intFromEnv("MEDIA_MAX_CONCURRENCY", 2);
  const maxConcatInputs = intFromEnv("MEDIA_MAX_CONCAT_INPUTS", 32);
  const maxInputBytes = intFromEnv("MEDIA_MAX_INPUT_BYTES", 100 * 1024 * 1024);
  const maxTotalInputBytes = intFromEnv("MEDIA_MAX_TOTAL_INPUT_BYTES", 250 * 1024 * 1024);
  const maxOutputBytes = intFromEnv("MEDIA_MAX_OUTPUT_BYTES", 250 * 1024 * 1024);
  const timeoutMs = intFromEnv("MEDIA_TIMEOUT_MS", 180_000);

  let active = 0;
  const waiters: Array<() => void> = [];
  const acquire = async () => {
    if (active < maxConcurrency) {
      active++;
      return () => {
        active = Math.max(0, active - 1);
        const next = waiters.shift();
        if (next) next();
      };
    }
    await new Promise<void>((resolve) => waiters.push(resolve));
    active++;
    return () => {
      active = Math.max(0, active - 1);
      const next = waiters.shift();
      if (next) next();
    };
  };

  const materializeInput = async (raw: MediaInput, workDir: string, idx: number): Promise<{ filePath: string; size: number }> => {
    const filePath = path.join(workDir, \`in_\${idx}.bin\`);
    let buf: Buffer;
    if (Buffer.isBuffer(raw) || raw instanceof Uint8Array) {
      buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
    } else if (raw && typeof raw === "object" && "buffer" in raw && raw.buffer !== undefined) {
      buf = Buffer.isBuffer(raw.buffer)
        ? raw.buffer
        : raw.buffer instanceof ArrayBuffer
        ? Buffer.from(raw.buffer)
        : Buffer.from(raw.buffer as Uint8Array);
    } else if (raw && typeof raw === "object" && "assetId" in raw && typeof raw.assetId === "string") {
      if (!assets?.getBuffer) {
        throw new MediaServiceError("MEDIA_NOT_CONFIGURED", "Storage adapter is required for assetId inputs", 503);
      }
      const loaded = await assets.getBuffer(raw.assetId);
      if (!loaded?.buffer) {
        throw new MediaServiceError("MEDIA_ASSET_NOT_FOUND", \`Asset "\${raw.assetId}" not found\`, 404);
      }
      buf = Buffer.isBuffer(loaded.buffer) ? loaded.buffer : Buffer.from(loaded.buffer);
    } else {
      throw new MediaServiceError("MEDIA_INVALID_INPUT", "Media input must be { assetId } or Buffer/Uint8Array", 400);
    }

    if (buf.length > maxInputBytes) {
      throw new MediaServiceError("MEDIA_LIMIT_EXCEEDED", \`Input (\${buf.length} bytes) exceeds max (\${maxInputBytes})\`, 413);
    }
    await fsp.writeFile(filePath, buf);
    return { filePath, size: buf.length };
  };

  return {
    async concat(input: { inputs: MediaInput[]; output: MediaOutputOptions }, signal?: AbortSignal): Promise<MediaAssetResult> {
      if (!Array.isArray(input?.inputs) || input.inputs.length === 0) {
        throw new MediaServiceError("MEDIA_INVALID_INPUT", "inputs must be a non-empty array", 400);
      }
      if (input.inputs.length > maxConcatInputs) {
        throw new MediaServiceError("MEDIA_LIMIT_EXCEEDED", \`inputs count exceeds max (\${maxConcatInputs})\`, 413);
      }
      const validated = validateMediaOutputSpec(input.output, { requireSampleRate: true, requireChannels: true });
      const release = await acquire();
      const workDir = await fsp.mkdtemp(path.join(os.tmpdir(), "backant-media-"));
      try {
        const inputPaths: string[] = [];
        let totalBytes = 0;
        for (let i = 0; i < input.inputs.length; i++) {
          const m = await materializeInput(input.inputs[i], workDir, i);
          totalBytes += m.size;
          if (totalBytes > maxTotalInputBytes) {
            throw new MediaServiceError("MEDIA_LIMIT_EXCEEDED", \`Total input size exceeds \${maxTotalInputBytes} bytes\`, 413);
          }
          inputPaths.push(m.filePath);
        }
        const outPath = path.join(workDir, \`out.\${validated.extension}\`);
        const { argv } = buildConcatArgv(inputPaths, outPath, input.output);
        await runLocalProcess(ffmpegBin, argv, { timeoutMs, signal });
        const outBuf = await fsp.readFile(outPath);
        if (outBuf.length > maxOutputBytes) {
          throw new MediaServiceError("MEDIA_LIMIT_EXCEEDED", \`Output exceeds \${maxOutputBytes} bytes\`, 413);
        }
        let durationSec: number | undefined;
        try {
          const probeRes = await runLocalProcess(ffprobeBin, buildProbeArgv(outPath), { timeoutMs: 15_000, signal });
          durationSec = parseFfprobeOutput(probeRes.stdout, outBuf.length).durationSec;
        } catch {}
        if (!assets?.create) {
          throw new MediaServiceError("MEDIA_NOT_CONFIGURED", "Storage adapter is required to persist media output", 503);
        }
        const saved = await assets.create(
          { buffer: outBuf, mimeType: validated.mimeType.split(";")[0].trim() },
          { visibility: input.output.visibility || "private", metadata: { filename: input.output.filename || \`concat.\${validated.extension}\` } }
        );
        return {
          assetId: saved.id,
          mimeType: validated.mimeType,
          size: outBuf.length,
          ...(durationSec !== undefined ? { durationSec } : {}),
        };
      } finally {
        await fsp.rm(workDir, { recursive: true, force: true }).catch(() => {});
        release();
      }
    },

    async transcode(input: { input: MediaInput; output: MediaOutputOptions }, signal?: AbortSignal): Promise<MediaAssetResult> {
      const validated = validateMediaOutputSpec(input?.output);
      const release = await acquire();
      const workDir = await fsp.mkdtemp(path.join(os.tmpdir(), "backant-media-"));
      try {
        const m = await materializeInput(input.input, workDir, 0);
        const outPath = path.join(workDir, \`out.\${validated.extension}\`);
        const { argv } = buildTranscodeArgv(m.filePath, outPath, input.output);
        await runLocalProcess(ffmpegBin, argv, { timeoutMs, signal });
        const outBuf = await fsp.readFile(outPath);
        if (outBuf.length > maxOutputBytes) {
          throw new MediaServiceError("MEDIA_LIMIT_EXCEEDED", \`Output exceeds \${maxOutputBytes} bytes\`, 413);
        }
        let durationSec: number | undefined;
        try {
          const probeRes = await runLocalProcess(ffprobeBin, buildProbeArgv(outPath), { timeoutMs: 15_000, signal });
          durationSec = parseFfprobeOutput(probeRes.stdout, outBuf.length).durationSec;
        } catch {}
        if (!assets?.create) {
          throw new MediaServiceError("MEDIA_NOT_CONFIGURED", "Storage adapter is required to persist media output", 503);
        }
        const saved = await assets.create(
          { buffer: outBuf, mimeType: validated.mimeType.split(";")[0].trim() },
          { visibility: input.output.visibility || "private", metadata: { filename: input.output.filename || \`transcoded.\${validated.extension}\` } }
        );
        return {
          assetId: saved.id,
          mimeType: validated.mimeType,
          size: outBuf.length,
          ...(durationSec !== undefined ? { durationSec } : {}),
        };
      } finally {
        await fsp.rm(workDir, { recursive: true, force: true }).catch(() => {});
        release();
      }
    },

    async probe(input: { input: MediaInput }, signal?: AbortSignal): Promise<MediaProbeResult> {
      const release = await acquire();
      const workDir = await fsp.mkdtemp(path.join(os.tmpdir(), "backant-media-"));
      try {
        const m = await materializeInput(input.input, workDir, 0);
        const res = await runLocalProcess(ffprobeBin, buildProbeArgv(m.filePath), { timeoutMs: Math.min(timeoutMs, 30_000), signal });
        return parseFfprobeOutput(res.stdout, m.size);
      } finally {
        await fsp.rm(workDir, { recursive: true, force: true }).catch(() => {});
        release();
      }
    },
  };
}
`,
    });
  }

  return files;
}
