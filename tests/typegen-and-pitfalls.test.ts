import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { generateProjectTypes, runProjectTypeCheck } from "../src/lib/typegen.js";
import { validateProject } from "../src/commands/validate.js";

function makeTempProject(actionCode: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "backant-typegen-"));
  fs.writeFileSync(path.join(dir, "backant.config.json"), JSON.stringify({ name: "test-proj", version: "1.0.0", schemaVersion: 2 }), "utf-8");
  fs.mkdirSync(path.join(dir, "models", "OfficeConversion"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "models", "OfficeConversion", "model.json"),
    JSON.stringify({
      name: "OfficeConversion",
      fields: [
        { name: "sourceAssetId", type: "string", required: true },
        { name: "status", type: "string", enum: ["pending", "done"] },
      ],
    }),
    "utf-8"
  );
  fs.mkdirSync(path.join(dir, "jobs", "convert-pptx"), { recursive: true });
  fs.writeFileSync(path.join(dir, "jobs", "convert-pptx", "job.json"), JSON.stringify({ id: "convert-pptx", name: "Convert PPTX" }), "utf-8");
  fs.writeFileSync(
    path.join(dir, "jobs", "convert-pptx", "action.ts"),
    `export default async function (ctx: BackantJobContext) { return { ok: true }; }\n`,
    "utf-8"
  );
  fs.mkdirSync(path.join(dir, "routes", "office-conversions"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "routes", "office-conversions", "route.json"),
    JSON.stringify({ method: "POST", path: "/office-conversions", action: "./action.ts" }),
    "utf-8"
  );
  fs.writeFileSync(path.join(dir, "routes", "office-conversions", "action.ts"), actionCode, "utf-8");
  return dir;
}

describe("typegen & runtime pitfall checks", () => {
  it("passes valid typed BackantContext code using model id, getSignedUrl, and Phase 1/2 services", () => {
    const dir = makeTempProject(`export default async function (ctx: BackantContext) {
  const created = await ctx.models.OfficeConversion.create({ sourceAssetId: "a1", status: "pending" });
  const id = created.data?.id;
  const signed = await ctx.assets.getSignedUrl("a1", { expiresInSeconds: 300 });
  const pdf = await ctx.services.office.convert({ input: { assetId: "a1" }, outputFormat: "pdf" });
  return { id, url: signed?.url, pdfAssetId: pdf.assetId };
}\n`);
    try {
      const res = generateProjectTypes(dir);
      assert.equal(res.modelCount, 1);
      assert.equal(res.jobCount, 1);
      assert.equal(res.tsconfigCreated, true);
      const diags = runProjectTypeCheck(dir);
      assert.deepEqual(diags, []);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("catches _id access, expiresIn, and signedUrl via TypeScript and static pitfall checks", () => {
    const dir = makeTempProject(`export default async function (ctx: BackantContext) {
  const created = await ctx.models.OfficeConversion.create({ sourceAssetId: "a1" });
  const badId = created.data?._id.toString();
  const signed = await ctx.assets.getSignedUrl("a1", { expiresIn: 300 });
  return { badId, url: signed?.signedUrl };
}\n`);
    try {
      generateProjectTypes(dir);
      const diags = runProjectTypeCheck(dir);
      assert.ok(diags.length >= 2, `Expected TS diagnostics, got: ${JSON.stringify(diags)}`);

      const validation = validateProject(dir);
      assert.equal(validation.valid, false);
      assert.ok(validation.errors.some((e) => e.message.includes("expiresInSeconds")));
      assert.ok(validation.errors.some((e) => e.message.includes("not `.signedUrl`")));
      assert.ok(validation.errors.some((e) => e.message.includes("never `_id`")));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("warns on persisting signedUrls in DB, hardcoded localhost/dev URLs, and errors on {_id:} queries", () => {
    const dir = makeTempProject(`export default async function (ctx: BackantContext) {
  const devUrl = "http://localhost:3000/envs/dev/assets/a1";
  const signed = await ctx.assets.getSignedUrl("a1", { expiresInSeconds: 300 });
  await ctx.models.OfficeConversion.create({ sourceAssetId: "a1", audioSignedUrl: signed?.url });
  await ctx.models.OfficeConversion.findOne({ _id: "123" });
  return { devUrl };
}\n`);
    try {
      const validation = validateProject(dir);
      assert.equal(validation.valid, false);
      assert.ok(validation.errors.some((e) => e.message.includes("not MongoDB `_id`")));
      assert.ok(validation.warnings.some((w) => w.message.includes("Avoid persisting ctx.assets.getSignedUrl()")));
      assert.ok(validation.warnings.some((w) => w.message.includes("Hardcoded localhost")));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
