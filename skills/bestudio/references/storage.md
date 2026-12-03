# Backant Built-in Storage (Cloudflare R2)

Backant includes zero-config built-in object storage backed by **Cloudflare R2**. Customers and projects never need a Cloudflare account or R2 credentials — every project environment (`dev`, `staging`, `prod`) is isolated automatically under `tenants/{tenantId}/projects/{serverId}/envs/{env}/assets/{assetId}`.

## 1. Frontend & Client Apps (`@backant-app/auth-sdk`)

Files upload directly from the browser to Cloudflare R2 using short-lived presigned URLs issued by Backant BE (binaries do not pass through the backend):

```ts
import { createAuthSDK } from "@backant-app/auth-sdk";

const auth = createAuthSDK({
  baseUrl: "https://api.backant.app",
  serverId: "<serverId>",
  env: "prod",
});

// Upload a File or Blob (<= 10 MB: single presigned PUT; > 10 MB: automatic multipart)
const { data: asset } = await auth.storage.upload(file, {
  visibility: "private", // "private" | "public" | "restricted"
  onProgress: (percent) => console.log(`${percent}%`),
});

// Get a short-lived signed download URL (direct R2 GET)
const { data: signed } = await auth.storage.getSignedUrl(asset.id, {
  download: true,
});

// List or delete assets scoped to the signed-in app user / organization
const { data: list } = await auth.storage.list({ type: "image", limit: 50 });
await auth.storage.delete(asset.id);
```

Runtime endpoints under `/:serverId/:env/storage`:
- `POST /uploads/presign`, `POST /uploads/:uploadId/complete`
- `POST /uploads/multipart/init`, `POST /uploads/multipart/:uploadId/parts`, `POST /uploads/multipart/:uploadId/complete`, `POST /uploads/multipart/:uploadId/abort`
- `GET /assets`, `GET /assets/:assetId`, `POST /assets/:assetId/signed-url`, `DELETE /assets/:assetId`
- Serve / HTTP 206 Byte-Range streaming: `GET /api/assets/:assetId` (optional `?download=1` or `?redirect=1`)

## 2. Backend Actions, Flows & Jobs (`ctx.assets`)

Built-in storage is enabled by default (no `assets/storage.json` required unless overriding):

```ts
const saved = await ctx.assets.create(
  { buffer, mimeType: "image/png" },
  { visibility: "private", metadata: { filename: "avatar.png" } }
);
const signed = await ctx.assets.getSignedUrl(saved.id, { expiresInSeconds: 300 });
const uploadTicket = await ctx.assets.getUploadUrl({
  filename: "video.mp4",
  mimeType: "video/mp4",
  size: 1024 * 1024,
});
await ctx.assets.delete(saved.id);
```

## 3. CLI Commands (`backant storage`)

```bash
backant storage list --env prod
backant storage upload ./photo.png --env dev --visibility private
backant storage signed-url <assetId> --env prod --download
backant storage download <assetId> --env prod -o ./out.png
backant storage quota --env prod
backant storage delete <assetId> --env dev
```

Platform admins can inspect global storage status and migrations via `backant admin storage status|health|cors-sync|migrate`.
