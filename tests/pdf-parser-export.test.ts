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

  it("detects and emits ctx.services.archive, ctx.services.xml, and pdf page operations", () => {
    const snap = snapshot(`export default async function (ctx) {
      const slide = await ctx.services.archive.readEntry({ input: { assetId: "a1" }, entry: "ppt/slides/slide1.xml" });
      const tree = await ctx.services.xml.parse(slide.content);
      const xmlOut = await ctx.services.xml.stringify(tree);
      const patched = await ctx.services.archive.patchEntries({
        input: { assetId: "a1" },
        patches: [{ entry: "ppt/slides/slide1.xml", content: xmlOut }],
        saveAsAsset: true,
      });
      return await ctx.services.pdf.replacePages({
        input: { assetId: "p1" },
        replacements: [{ page: 1, input: { assetId: patched.assetId } }],
      });
    }`);

    const analysis = analyzeSnapshot(snap);
    assert.equal(analysis.capabilities.usesArchive, true);
    assert.equal(analysis.capabilities.usesXml, true);
    assert.equal(analysis.capabilities.usesPdfParser, true);

    const arch = selectArchitecture(analysis);
    assert.ok(arch.services.includes("archive"));
    assert.ok(arch.services.includes("xml"));
    assert.ok(arch.services.includes("pdf-parser"));

    const serviceFiles = emitJobsAndServices(snap, arch);
    assert.ok(serviceFiles.some((f) => f.path === "src/lib/archive.ts" && f.content.includes("patchEntries")));
    assert.ok(serviceFiles.some((f) => f.path === "src/lib/xml.ts" && f.content.includes("preserveOrder")));
    const pdfParserFile = serviceFiles.find((f) => f.path === "src/lib/pdf-parser.ts");
    assert.ok(pdfParserFile && pdfParserFile.content.includes("replacePages") && pdfParserFile.content.includes("merge"));

    const infraFiles = emitInfraAndTests(snap, analysis, arch);
    const pkg = infraFiles.find((f) => f.path === "package.json");
    assert.ok(pkg);
    assert.match(pkg.content, /"yauzl":/);
    assert.match(pkg.content, /"yazl":/);
    assert.match(pkg.content, /"fast-xml-parser":/);

    const runtimeFiles = emitRuntime(snap, arch);
    const appFile = runtimeFiles.find((f) => f.content.includes("createArchiveService"));
    assert.ok(appFile);
    assert.match(appFile.content, /archive: createArchiveService\(assets\)/);
    assert.match(appFile.content, /xml: createXmlService\(\)/);
  });

  it("detects and emits ctx.services.office.convert with compose service and OFFICE_URL", () => {
    const snap = snapshot(`export default async function (ctx) {
      return await ctx.services.office.convert({ input: { assetId: "pptx-1" }, outputFormat: "pdf" });
    }`);
    const analysis = analyzeSnapshot(snap);
    assert.equal(analysis.capabilities.usesOffice, true);
    const arch = selectArchitecture(analysis);
    assert.ok(arch.services.includes("office"));

    const serviceFiles = emitJobsAndServices(snap, arch);
    assert.ok(serviceFiles.some((f) => f.path === "src/lib/office.ts" && f.content.includes("/v1/office/convert")));

    const infraFiles = emitInfraAndTests(snap, analysis, arch);
    const envExample = infraFiles.find((f) => f.path === ".env.example");
    assert.ok(envExample && /OFFICE_URL=/.test(envExample.content));
    const compose = infraFiles.find((f) => f.path === "docker-compose.yml");
    assert.ok(compose && /office:/.test(compose.content));

    const runtimeFiles = emitRuntime(snap, arch);
    const appFile = runtimeFiles.find((f) => f.content.includes("createOfficeService"));
    assert.ok(appFile && /office: createOfficeService\(assets\)/.test(appFile.content));
  });
});
