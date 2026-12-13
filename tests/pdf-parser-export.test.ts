import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { analyzeSnapshot, selectArchitecture } from "../src/exporter/analyzer.js";
import { emitJobsAndServices } from "../src/exporter/emitters/jobs-and-services.js";
import { emitInfraAndTests } from "../src/exporter/emitters/infra-and-tests.js";
import { emitRuntime } from "../src/exporter/emitters/runtime.js";

function snapshot(code: string) {
  return {
    project: { schemaVersion: 2, name: "Pdf Parser Export", serverId: "srv-pdf", env: "dev" },
    models: [],
    routes: [{ id: "r1", method: "POST", path: "/pdf" }],
    actions: [{ id: "action-POST:/pdf", file: { entry: "routes/pdf/action.ts" }, code }],
    flows: [],
    jobs: [],
    services: {},
  } as any;
}

describe("pdf parser export parity", () => {
  it("emits pdf-parser.ts, compose service, and PDF_PARSER_URL without gotenberg when only parse/renderPage are used", () => {
    const snap = snapshot(`export default async function (ctx) {
      const parsed = await ctx.services.pdf.parse({
        input: { assetId: ctx.req.body.assetId },
        granularity: "span",
      });
      const pageImg = await ctx.services.pdf.renderPage({
        input: { assetId: ctx.req.body.assetId },
        page: 1,
        dpi: 150,
      });
      return { parsed, pageImg };
    }`);

    const analysis = analyzeSnapshot(snap);
    assert.equal(analysis.capabilities.usesPdfParser, true);
    assert.equal(analysis.capabilities.usesPdf, false);
    assert.equal(analysis.capabilities.usesAssets, true);

    const arch = selectArchitecture(analysis);
    assert.ok(arch.services.includes("pdf-parser"));
    assert.equal(arch.pdf, "none");

    const jobsFiles = emitJobsAndServices(snap, arch);
    const parserTs = jobsFiles.find((f) => f.path === "src/lib/pdf-parser.ts");
    assert.ok(parserTs);
    assert.match(parserTs.content, /PDF_PARSER_URL/);
    assert.match(parserTs.content, /\/v1\/pdf\/parse/);
    assert.match(parserTs.content, /\/v1\/pdf\/render-page/);
    assert.equal(jobsFiles.some((f) => f.path === "src/lib/pdf.ts"), false);

    const infraFiles = emitInfraAndTests(snap, analysis, arch);
    const envExample = infraFiles.find((f) => f.path === ".env.example");
    assert.ok(envExample);
    assert.match(envExample.content, /PDF_PARSER_URL=http:\/\/127\.0\.0\.1:3002/);

    const compose = infraFiles.find((f) => f.path === "docker-compose.yml");
    assert.ok(compose);
    assert.match(compose.content, /pdf-parser:/);
    assert.match(compose.content, /PDF_PARSER_URL: http:\/\/pdf-parser:3000/);

    const runtimeFiles = emitRuntime(snap, arch);
    const appFile = runtimeFiles.find((f) => f.content.includes("createPdfParserService"));
    assert.ok(appFile);
    assert.match(appFile.content, /pdf: createPdfParserService\(assets\)/);
  });

  it("merges gotenberg and pdf-parser onto ctx.services.pdf when both render and parse are used", () => {
    const snap = snapshot(`export default async function (ctx) {
      const rendered = await ctx.services.pdf.render({ html: "<h1>Hi</h1>", saveAsAsset: true });
      const parsed = await ctx.services.pdf.parse({ input: { assetId: rendered.assetId } });
      return parsed;
    }`);

    const analysis = analyzeSnapshot(snap);
    assert.equal(analysis.capabilities.usesPdf, true);
    assert.equal(analysis.capabilities.usesPdfParser, true);

    const arch = selectArchitecture(analysis);
    assert.equal(arch.pdf, "gotenberg");
    assert.ok(arch.services.includes("pdf-parser"));

    const runtimeFiles = emitRuntime(snap, arch);
    const appFile = runtimeFiles.find((f) => f.content.includes("createPdfParserService"));
    assert.ok(appFile);
    assert.match(appFile.content, /pdf: \{ \.\.\.createPdfService\(assets\), \.\.\.createPdfParserService\(assets\) \}/);
  });
});
