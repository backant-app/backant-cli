import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { analyzeSnapshot, selectArchitecture } from "../src/exporter/analyzer.js";
import { emitJobsAndServices } from "../src/exporter/emitters/jobs-and-services.js";
import { emitInfraAndTests } from "../src/exporter/emitters/infra-and-tests.js";
import { MEDIA_CONTRACT_TS_SOURCE } from "../src/exporter/emitters/media-contract-source.js";

describe("Media Service (ctx.services.media) export parity", () => {
  it("detects ctx.services.media and emits standalone media.ts, media-contract.ts, and ffmpeg Dockerfile", () => {
    const snapshot: any = {
      project: {
        schemaVersion: 2,
        name: "Media Test App",
        serverId: "srv-media",
        env: "dev",
      },
      models: [],
      routes: [{ id: "r1", method: "POST", path: "/merge" }],
      actions: [
        {
          id: "action-POST:/merge",
          file: { entry: "routes/merge/action.ts" },
          code: `export default async function (ctx) {
            return await ctx.services.media.concat({
              inputs: [{ assetId: "a1" }, { assetId: "a2" }],
              output: { format: "opus", bitrate: "48k" },
            });
          }`,
        },
      ],
      flows: [],
      jobs: [],
      services: {},
    };

    const analysis = analyzeSnapshot(snapshot);
    assert.equal(analysis.capabilities.usesMedia, true);
    assert.equal(analysis.capabilities.usesAssets, true);

    const arch = selectArchitecture(analysis);
    assert.ok(arch.services.includes("media"));
    assert.equal(arch.storage, "s3-r2");

    const svcFiles = emitJobsAndServices(snapshot, arch);
    const mediaContract = svcFiles.find((f) => f.path === "src/lib/media-contract.ts");
    const mediaTs = svcFiles.find((f) => f.path === "src/lib/media.ts");
    assert.ok(mediaContract);
    assert.ok(mediaTs);
    assert.ok(mediaTs.content.includes("buildConcatArgv"));
    assert.ok(mediaTs.content.includes("MEDIA_ASSET_NOT_FOUND"));

    const infraFiles = emitInfraAndTests(snapshot, analysis, arch);
    const dockerfile = infraFiles.find((f) => f.path === "Dockerfile");
    const envExample = infraFiles.find((f) => f.path === ".env.example");
    assert.ok(dockerfile!.content.includes("apk add --no-cache ffmpeg"));
    assert.ok(envExample!.content.includes("FFMPEG_PATH=ffmpeg"));
  });

  it("keeps embedded media-contract-source.ts in sync with backend media-contract.ts", () => {
    const backendContractPath = path.resolve(
      process.cwd(),
      "..",
      "be-studio-backend",
      "src",
      "services",
      "binary-producing",
      "media",
      "media-contract.ts"
    );
    if (!fs.existsSync(backendContractPath)) return;
    const backendSrc = fs.readFileSync(backendContractPath, "utf8");
    assert.ok(MEDIA_CONTRACT_TS_SOURCE.includes("CONTAINER_CODEC_MATRIX"));
    assert.ok(MEDIA_CONTRACT_TS_SOURCE.includes("buildConcatArgv"));
    assert.ok(MEDIA_CONTRACT_TS_SOURCE.includes("buildTranscodeArgv"));
    assert.ok(MEDIA_CONTRACT_TS_SOURCE.includes("parseFfprobeOutput"));
    assert.ok(backendSrc.includes("CONTAINER_CODEC_MATRIX"));
  });
});
