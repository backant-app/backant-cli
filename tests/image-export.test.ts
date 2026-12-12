import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { analyzeSnapshot, selectArchitecture } from "../src/exporter/analyzer.js";
import { emitJobsAndServices } from "../src/exporter/emitters/jobs-and-services.js";
import { emitInfraAndTests } from "../src/exporter/emitters/infra-and-tests.js";
import { emitRuntime } from "../src/exporter/emitters/runtime.js";

function snapshot(code: string) {
  return {
    project: { schemaVersion: 2, name: "Image Export", serverId: "srv-img", env: "dev" },
    models: [],
    routes: [{ id: "r1", method: "POST", path: "/img" }],
    actions: [{ id: "action-POST:/img", file: { entry: "routes/img/action.ts" }, code }],
    flows: [],
    jobs: [],
    services: {},
  } as any;
}

describe("image transform and pdf asset export", () => {
  it("emits sharp transform without treating it as OpenAI image.generate", () => {
    const snap = snapshot(`export default async function (ctx) {
      return await ctx.services.image.transform({
        input: { assetId: ctx.req.body.assetId },
        resize: { width: 800, fit: "cover", position: "centre" },
        format: "webp",
      });
    }`);
    const analysis = analyzeSnapshot(snap);
    assert.equal(analysis.capabilities.usesImage, false);
    assert.equal(analysis.capabilities.usesImageTransform, true);
    assert.equal(analysis.capabilities.usesAssets, true);

    const arch = selectArchitecture(analysis);
    assert.ok(arch.services.includes("image-transform"));
    assert.equal(arch.services.includes("image"), false);

    const imageTs = emitJobsAndServices(snap, arch).find((f) => f.path === "src/lib/image.ts");
    assert.ok(imageTs);
    assert.match(imageTs.content, /import sharp from "sharp"/);
    assert.match(imageTs.content, /async transform/);
    assert.match(imageTs.content, /async probe/);
    assert.doesNotMatch(imageTs.content, /OPENAI_API_KEY/);
    assert.doesNotMatch(imageTs.content, /async generate/);

    const pkg = emitInfraAndTests(snap, analysis, arch).find((f) => f.path === "package.json");
    assert.match(pkg!.content, /"sharp": "\^0\.34\.5"/);

    const index = emitRuntime(snap, arch).find((f) => f.path === "src/index.ts");
    assert.match(index!.content, /createImageService\(assets\)/);
  });

  it("keeps image.generate on the OpenAI path and off sharp", () => {
    const snap = snapshot(`export default async function (ctx) {
      return await ctx.services.image.generate({ prompt: "a cat" });
    }`);
    const analysis = analyzeSnapshot(snap);
    assert.equal(analysis.capabilities.usesImage, true);
    assert.equal(analysis.capabilities.usesImageTransform, false);
    const arch = selectArchitecture(analysis);
    const imageTs = emitJobsAndServices(snap, arch).find((f) => f.path === "src/lib/image.ts");
    assert.match(imageTs!.content, /OPENAI_API_KEY/);
    assert.doesNotMatch(imageTs!.content, /import sharp/);
    const index = emitRuntime(snap, arch).find((f) => f.path === "src/index.ts");
    assert.match(index!.content, /createImageService\(\)/);
  });

  it("emits pdf files and saveAsAsset and pulls in storage", () => {
    const snap = snapshot(`export default async function (ctx) {
      return await ctx.services.pdf.render({
        html: '<img src="slide.png">',
        files: [{ assetId: ctx.req.body.slideId, filename: "slide.png" }],
        saveAsAsset: true,
      });
    }`);
    const analysis = analyzeSnapshot(snap);
    assert.equal(analysis.capabilities.usesPdf, true);
    assert.equal(analysis.capabilities.usesAssets, true);
    const arch = selectArchitecture(analysis);
    const pdfTs = emitJobsAndServices(snap, arch).find((f) => f.path === "src/lib/pdf.ts");
    assert.match(pdfTs!.content, /createPdfService\(assets\?/);
    assert.match(pdfTs!.content, /saveAsAsset/);
    assert.match(pdfTs!.content, /PDF_RENDER_INPUT_TOO_LARGE/);
    assert.match(pdfTs!.content, /filename/);
    const index = emitRuntime(snap, arch).find((f) => f.path === "src/index.ts");
    assert.match(index!.content, /createPdfService\(assets\)/);
  });
});
