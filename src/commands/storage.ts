/**
 * `backant storage` — Manage built-in project storage (Cloudflare R2 / S3 / Local)
 *
 * Supports direct presigned uploads (and chunked multipart uploads for large files),
 * listing, signed download URLs, downloading, quota inspection, and safe deletion.
 */

import * as fs from "fs";
import * as fsPromises from "fs/promises";
import * as path from "path";
import { Command } from "commander";
import { addTargetOptions, normalizeApiUrl } from "../utils/connection.js";
import { request, withServer } from "./data-exploration.js";

const MULTIPART_THRESHOLD_BYTES = 10 * 1024 * 1024; // 10 MiB

const EXT_TO_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".pdf": "application/pdf",
  ".json": "application/json",
  ".csv": "text/csv",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".zip": "application/zip",
  ".gz": "application/gzip",
};

function guessMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return EXT_TO_MIME[ext] || "application/octet-stream";
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val < 10 && idx > 0 ? val.toFixed(1) : Math.round(val)} ${units[idx]}`;
}

function resolveAbsoluteUrl(apiUrl: string, rawUrl: string): string {
  if (/^https?:\/\//i.test(rawUrl)) return rawUrl;
  const base = normalizeApiUrl(apiUrl);
  return `${base}${rawUrl.startsWith("/") ? rawUrl : `/${rawUrl}`}`;
}

const targetOptions = (command: Command) =>
  addTargetOptions(
    command
      .option("--server <id-or-name>", "Target server ID or accessible server name")
      .option(
        "--env <environment>",
        "Environment on the selected target (default: BESTUDIO_ENV or dev)"
      )
      .option("--token <token>", "Access token override")
      .option("--json", "Output JSON")
  );

const storage = new Command("storage").description(
  "Manage Backant built-in Storage files, uploads, signed URLs, and quotas"
);

targetOptions(
  storage
    .command("list")
    .description("List stored assets in the target project environment")
    .option("--type <type>", "Filter by type: image, audio, video, file, custom")
    .option("--visibility <vis>", "Filter by visibility: public, private, restricted")
    .option("--search <query>", "Search by filename, MIME type, or asset ID")
    .option("--limit <n>", "Max results (default: 50)")
).action(async (options: any) => {
  try {
    const ctx = await withServer(options);
    const qs = new URLSearchParams({ env: ctx.env });
    if (options.type) qs.set("type", options.type);
    if (options.visibility) qs.set("visibility", options.visibility);
    if (options.search) qs.set("search", options.search);
    if (options.limit) qs.set("limit", options.limit);

    const res = await request<any>(
      ctx,
      `/system/servers/${encodeURIComponent(ctx.serverId)}/assets?${qs.toString()}`
    );

    if (options.json) {
      console.log(JSON.stringify(res, null, 2));
      return;
    }

    const items = res.data?.items || [];
    const provider = res.data?.activeProvider || "r2";
    console.log(
      `Storage (${ctx.env}) · Provider: ${String(provider).toUpperCase()} · ${res.data?.total ?? 0} file(s) · ${formatBytes(res.data?.totalBytes ?? 0)}`
    );
    if (items.length === 0) {
      console.log("  No assets found.");
      return;
    }
    for (const item of items) {
      const name =
        item.metadata?.filename || item.metadata?.originalName || item.id;
      console.log(
        `  ${item.id}  [${item.visibility}/${item.storageProvider || "local"}]  ${formatBytes(item.size).padStart(8)}  ${item.mimeType}  ${name}`
      );
    }
  } catch (error: any) {
    console.error("✖ " + (error?.message || "Failed to list storage assets"));
    process.exitCode = 1;
  }
});

targetOptions(
  storage
    .command("upload <file>")
    .description("Upload a local file directly to Backant Storage (presigned/multipart)")
    .option("--visibility <vis>", "Asset visibility: private, public, restricted", "private")
    .option("--mime <mimeType>", "Override MIME type")
    .option("--name <filename>", "Override stored filename metadata")
).action(async (filePath: string, options: any) => {
  try {
    const resolved = path.resolve(filePath);
    if (!fs.existsSync(resolved)) {
      throw new Error(`File not found: ${resolved}`);
    }
    const stat = await fsPromises.stat(resolved);
    if (!stat.isFile()) {
      throw new Error(`Path is not a file: ${resolved}`);
    }

    const ctx = await withServer(options);
    const filename = options.name || path.basename(resolved);
    const mimeType = options.mime || guessMimeType(resolved);
    const basePath = `/system/servers/${encodeURIComponent(ctx.serverId)}/assets`;
    const qs = `env=${encodeURIComponent(ctx.env)}`;

    let createdAsset: any;

    if (stat.size <= MULTIPART_THRESHOLD_BYTES) {
      const presign = await request<any>(
        ctx,
        `${basePath}/uploads/presign?${qs}`,
        {
          method: "POST",
          body: JSON.stringify({
            filename,
            mimeType,
            size: stat.size,
            visibility: options.visibility,
          }),
        }
      );

      const { uploadId, mode, uploadUrl, headers } = presign.data;
      const body = await fsPromises.readFile(resolved);
      const putHeaders: Record<string, string> = { ...(headers || {}) };
      if (mode === "direct_proxy") {
        putHeaders["Authorization"] = `Bearer ${ctx.token}`;
      }

      const putResp = await fetch(resolveAbsoluteUrl(ctx.apiUrl, uploadUrl), {
        method: "PUT",
        headers: putHeaders,
        body,
      });
      if (!putResp.ok) {
        throw new Error(`Storage PUT failed (HTTP ${putResp.status})`);
      }

      const completed = await request<any>(
        ctx,
        `${basePath}/uploads/${encodeURIComponent(uploadId)}/complete?${qs}`,
        { method: "POST", body: JSON.stringify({}) }
      );
      createdAsset = completed.data;
    } else {
      const init = await request<any>(
        ctx,
        `${basePath}/uploads/multipart/init?${qs}`,
        {
          method: "POST",
          body: JSON.stringify({
            filename,
            mimeType,
            size: stat.size,
            visibility: options.visibility,
          }),
        }
      );

      const { uploadId, mode, partSize, totalParts } = init.data;
      const completedParts: Array<{ partNumber: number; etag: string }> = [];
      const fh = await fsPromises.open(resolved, "r");

      try {
        for (let start = 1; start <= totalParts; start += 20) {
          const batch: number[] = [];
          for (let n = start; n < start + 20 && n <= totalParts; n++) {
            batch.push(n);
          }

          const signed = await request<any>(
            ctx,
            `${basePath}/uploads/multipart/${encodeURIComponent(uploadId)}/parts?${qs}`,
            {
              method: "POST",
              body: JSON.stringify({ partNumbers: batch }),
            }
          );

          for (const part of signed.data.parts) {
            const offset = (part.partNumber - 1) * partSize;
            const length = Math.min(partSize, stat.size - offset);
            const buf = Buffer.allocUnsafe(length);
            await fh.read(buf, 0, length, offset);

            const putHeaders: Record<string, string> = {};
            if (mode === "direct_proxy") {
              putHeaders["Authorization"] = `Bearer ${ctx.token}`;
              putHeaders["Content-Type"] = "application/octet-stream";
            }

            const putResp = await fetch(
              resolveAbsoluteUrl(ctx.apiUrl, part.uploadUrl),
              {
                method: "PUT",
                headers: putHeaders,
                body: buf,
              }
            );
            if (!putResp.ok) {
              throw new Error(
                `Multipart chunk #${part.partNumber} failed (HTTP ${putResp.status})`
              );
            }

            let etag = putResp.headers.get("etag")?.replace(/^"|"$/g, "") || "";
            if (!etag) {
              const json = (await putResp.json().catch(() => null)) as any;
              etag = json?.data?.etag || "";
            }
            if (!etag) {
              throw new Error(`Missing ETag for part #${part.partNumber}`);
            }
            completedParts.push({ partNumber: part.partNumber, etag });
          }
        }

        const completed = await request<any>(
          ctx,
          `${basePath}/uploads/multipart/${encodeURIComponent(uploadId)}/complete?${qs}`,
          {
            method: "POST",
            body: JSON.stringify({ parts: completedParts }),
          }
        );
        createdAsset = completed.data;
      } catch (err) {
        await request(
          ctx,
          `${basePath}/uploads/multipart/${encodeURIComponent(uploadId)}/abort?${qs}`,
          { method: "POST", body: JSON.stringify({}) }
        ).catch(() => {});
        throw err;
      } finally {
        await fh.close();
      }
    }

    if (options.json) {
      console.log(JSON.stringify({ success: true, data: createdAsset }, null, 2));
      return;
    }

    console.log(`✔ Uploaded ${filename} (${formatBytes(createdAsset.size)})`);
    console.log(`  Asset ID:   ${createdAsset.id}`);
    console.log(`  Provider:   ${createdAsset.storageProvider || "r2"}`);
    console.log(`  Visibility: ${createdAsset.visibility}`);
    console.log(`  Serve URL:  ${normalizeApiUrl(ctx.apiUrl)}${createdAsset.servePath}`);
  } catch (error: any) {
    console.error("✖ " + (error?.message || "Upload failed"));
    process.exitCode = 1;
  }
});

targetOptions(
  storage
    .command("signed-url <assetId>")
    .description("Generate a short-lived signed download URL for an asset")
    .option("--download", "Force Content-Disposition: attachment")
    .option("--expires <seconds>", "Expiry in seconds (30-3600)", "300")
).action(async (assetId: string, options: any) => {
  try {
    const ctx = await withServer(options);
    const res = await request<any>(
      ctx,
      `/system/servers/${encodeURIComponent(ctx.serverId)}/assets/${encodeURIComponent(assetId)}/signed-url?env=${encodeURIComponent(ctx.env)}`,
      {
        method: "POST",
        body: JSON.stringify({
          download: Boolean(options.download),
          expiresInSeconds: Number(options.expires || 300),
        }),
      }
    );

    if (options.json) {
      console.log(JSON.stringify(res, null, 2));
      return;
    }

    console.log(res.data.url);
    console.error(`(mode: ${res.data.mode}, expiresAt: ${res.data.expiresAt})`);
  } catch (error: any) {
    console.error("✖ " + (error?.message || "Failed to generate signed URL"));
    process.exitCode = 1;
  }
});

targetOptions(
  storage
    .command("download <assetId>")
    .description("Download an asset to local disk")
    .option("-o, --out <path>", "Output file path")
).action(async (assetId: string, options: any) => {
  try {
    const ctx = await withServer(options);
    const signed = await request<any>(
      ctx,
      `/system/servers/${encodeURIComponent(ctx.serverId)}/assets/${encodeURIComponent(assetId)}/signed-url?env=${encodeURIComponent(ctx.env)}`,
      {
        method: "POST",
        body: JSON.stringify({ download: true, expiresInSeconds: 300 }),
      }
    );

    const headers: Record<string, string> = {};
    if (signed.data.mode === "proxy") {
      headers["Authorization"] = `Bearer ${ctx.token}`;
    }

    const resp = await fetch(resolveAbsoluteUrl(ctx.apiUrl, signed.data.url), {
      headers,
    });
    if (!resp.ok) {
      throw new Error(`Download failed (HTTP ${resp.status})`);
    }
    const buf = Buffer.from(await resp.arrayBuffer());
    const outPath = path.resolve(options.out || assetId);
    await fsPromises.writeFile(outPath, buf);

    if (options.json) {
      console.log(
        JSON.stringify({ success: true, assetId, path: outPath, bytes: buf.length }, null, 2)
      );
      return;
    }
    console.log(`✔ Downloaded ${assetId} (${formatBytes(buf.length)}) -> ${outPath}`);
  } catch (error: any) {
    console.error("✖ " + (error?.message || "Download failed"));
    process.exitCode = 1;
  }
});

targetOptions(
  storage.command("delete <assetId>").description("Delete an asset from storage")
).action(async (assetId: string, options: any) => {
  try {
    const ctx = await withServer(options);
    const res = await request<any>(
      ctx,
      `/system/servers/${encodeURIComponent(ctx.serverId)}/assets/${encodeURIComponent(assetId)}?env=${encodeURIComponent(ctx.env)}`,
      { method: "DELETE" }
    );
    if (options.json) {
      console.log(JSON.stringify(res, null, 2));
      return;
    }
    console.log(`✔ Deleted asset ${assetId}`);
  } catch (error: any) {
    console.error("✖ " + (error?.message || "Delete failed"));
    process.exitCode = 1;
  }
});

targetOptions(
  storage
    .command("quota")
    .description("Show project storage usage, quota, and entitlement tier")
).action(async (options: any) => {
  try {
    const ctx = await withServer(options);
    const res = await request<any>(
      ctx,
      `/system/servers/${encodeURIComponent(ctx.serverId)}/assets/quota?env=${encodeURIComponent(ctx.env)}`
    );
    if (options.json) {
      console.log(JSON.stringify(res, null, 2));
      return;
    }
    const ent = res.data.entitlement;
    console.log(`Active Provider: ${String(res.data.activeProvider).toUpperCase()}`);
    console.log(`Account Type:    ${ent.accountType}`);
    console.log(`Used:            ${formatBytes(ent.usedBytes)} (${ent.usedObjects} objects)`);
    console.log(
      `Quota:           ${ent.quotaBytes === null ? "Unlimited (Platform Owner)" : formatBytes(ent.quotaBytes)}`
    );
    console.log(`Max File Size:   ${formatBytes(ent.maxFileSizeBytes)} (multipart: ${formatBytes(ent.maxMultipartFileSizeBytes)})`);
  } catch (error: any) {
    console.error("✖ " + (error?.message || "Failed to load quota"));
    process.exitCode = 1;
  }
});

targetOptions(
  storage
    .command("migrate")
    .description("Reassign tenant ownership or visibility of stored assets (e.g. --created-by __anonymous__ or --from __public__)")
    .option("--from <tenantId>", "Filter by source tenantId (e.g. __public__)")
    .option("--created-by <userId>", "Filter by createdBy (e.g. __anonymous__)")
    .option("--from-visibility <vis>", "Filter by current visibility: public, private, restricted")
    .option("--to <tenantId>", "Target tenantId (e.g. userId or serverId)")
    .option("--visibility <vis>", "Target visibility: public, private, restricted")
    .option("--asset-ids <ids>", "Comma-separated asset IDs to scope migration")
    .option("--limit <n>", "Max assets per batch (default: 500)")
    .option("--dry-run", "Preview matching assets without modifying records")
).action(async (options: any) => {
  try {
    if (!options.to && !options.visibility) {
      throw new Error("Specify at least --to <tenantId> or --visibility <public|private|restricted>");
    }
    const ctx = await withServer(options);
    const assetIds =
      typeof options.assetIds === "string"
        ? options.assetIds
            .split(",")
            .map((s: string) => s.trim())
            .filter(Boolean)
        : undefined;

    if (!options.from && !options.createdBy && !options.fromVisibility && !(assetIds && assetIds.length > 0)) {
      throw new Error("Specify at least one filter: --from, --created-by, --from-visibility, or --asset-ids");
    }

    const res = await request<any>(
      ctx,
      `/system/servers/${encodeURIComponent(ctx.serverId)}/assets/migrate?env=${encodeURIComponent(ctx.env)}`,
      {
        method: "POST",
        body: JSON.stringify({
          ...(options.from ? { fromTenantId: options.from } : {}),
          ...(options.createdBy ? { createdBy: options.createdBy } : {}),
          ...(options.fromVisibility ? { fromVisibility: options.fromVisibility } : {}),
          ...(options.to ? { toTenantId: options.to } : {}),
          ...(options.visibility ? { visibility: options.visibility } : {}),
          ...(assetIds && assetIds.length > 0 ? { assetIds } : {}),
          ...(options.limit ? { limit: Number(options.limit) } : {}),
          dryRun: Boolean(options.dryRun),
        }),
      }
    );

    if (options.json) {
      console.log(JSON.stringify(res, null, 2));
      return;
    }

    const data = res.data;
    const prefix = data.dryRun ? "[DRY RUN] " : "";
    console.log(
      `${prefix}Matched ${data.matched} asset(s), updated ${data.updated} (${ctx.env}).`
    );
    for (const item of (data.items || []).slice(0, 20)) {
      console.log(
        `  ${item.id}: tenant ${item.fromTenantId} -> ${item.toTenantId} | visibility ${item.fromVisibility} -> ${item.toVisibility}`
      );
    }
    if ((data.items || []).length > 20) {
      console.log(`  ...and ${data.items.length - 20} more.`);
    }
  } catch (error: any) {
    console.error("✖ " + (error?.message || "Migration failed"));
    process.exitCode = 1;
  }
});

export { storage as storageCommand };
