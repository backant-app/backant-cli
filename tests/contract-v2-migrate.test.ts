import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { validateProject } from "../src/commands/validate.js";
import { migrateProjectToContractV2 } from "../src/commands/migrate.js";
import {
  getApplicableBreakingChanges,
  inspectActionContractV2,
} from "../src/utils/contract-v2.js";
import {
  cleanupTempDir,
  createTempDir,
  writeJson,
  writeText,
} from "./helpers/fixture-builder.js";

describe("Contract v2 diagnostics, DAG enforcement & backant migrate", () => {
  const tempDirs: string[] = [];

  function makeTemp(): string {
    const dir = createTempDir("backant-v2-migrate-");
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    while (tempDirs.length > 0) {
      cleanupTempDir(tempDirs.pop()!);
    }
  });

  it("reports [MIGRATE-V2-000..004] diagnostics on legacy v1 project and migrates cleanly via migrateProjectToContractV2", () => {
    const root = makeTemp();
    writeJson(path.join(root, "bestudio.config.json"), {
      name: "legacy-notes",
      version: "0.1.0",
      schemaVersion: 1,
      autoFormat: true,
    });
    writeJson(path.join(root, "models", "note", "model.json"), {
      modelName: "Note",
      fields: [{ name: "title", type: "string", rules: [{ type: "required" }] }],
    });
    writeJson(path.join(root, "jobs", "sync-note", "route-unused.json"), {}); // ignored
    writeText(
      path.join(root, "jobs", "sync-note", "job.ts"),
      `export default async function (ctx) {\n  return { ok: true, id: ctx.payload };\n}\n`
    );
    writeJson(path.join(root, "routes", "notes-create", "route.json"), {
      method: "POST",
      path: "/notes",
      action: "./action.ts",
    });
    writeText(
      path.join(root, "routes", "notes-create", "action.ts"),
      `export default async function (req, res) {
  const { title } = req.body || {};
  if (!title) {
    res.status(400).json({
      success: false,
      error: "title is required",
    });
    return;
  }
  const created = await this.models.Note.create({ title });
  await this.job.run("sync-note", { title });
  res.json({
    success: true,
    data: created.data,
  });
}
`
    );

    // 1. Validate before migration -> must fail with MIGRATE-V2-000, 001, 002, 003
    const before = validateProject(root, { skipTypeScript: true });
    assert.equal(before.valid, false);
    const messages = before.errors.map((e) => e.message).join("\n");
    assert.match(messages, /\[MIGRATE-V2-000\]/);
    assert.match(messages, /\[MIGRATE-V2-001\]/);
    assert.match(messages, /\[MIGRATE-V2-002\]/);
    assert.match(messages, /\[MIGRATE-V2-003\]/);

    // 2. Dry-run should not touch files
    const preview = migrateProjectToContractV2(root, { dryRun: true });
    assert.equal(preview.configRenamed, true);
    assert.equal(preview.actionsMigrated.length, 1);
    assert.equal(fs.existsSync(path.join(root, "bestudio.config.json")), true);
    assert.equal(fs.existsSync(path.join(root, "backant.config.json")), false);

    // 3. Apply migration
    const applied = migrateProjectToContractV2(root);
    assert.equal(applied.configRenamed, true);
    assert.equal(applied.actionsMigrated.length, 1);
    assert.equal(applied.manualNotes.length, 0);
    assert.equal(fs.existsSync(path.join(root, "backant.config.json")), true);
    assert.equal(fs.existsSync(path.join(root, "bestudio.config.json")), false);

    const migratedCode = fs.readFileSync(
      path.join(root, "routes", "notes-create", "action.ts"),
      "utf8"
    );
    assert.match(migratedCode, /export default async function \(ctx\)/);
    assert.match(migratedCode, /ctx\.req\.body/);
    assert.match(migratedCode, /ctx\.models\.Note\.create/);
    assert.match(migratedCode, /ctx\.jobs\.run\("sync-note"/);
    assert.match(migratedCode, /return ctx\.json\(/);
    assert.equal(inspectActionContractV2(migratedCode).length, 0);

    // 4. Validate after migration -> must pass cleanly
    const after = validateProject(root, { skipTypeScript: true });
    assert.equal(after.valid, true, JSON.stringify(after.errors));
  });

  it("rejects raw ctx.db.collection() with [MIGRATE-V2-004] and cyclic Flows with [FLOW-DAG-001]", () => {
    const root = makeTemp();
    writeJson(path.join(root, "backant.config.json"), {
      name: "dag-and-db-check",
      version: "0.1.0",
      schemaVersion: 2,
    });
    writeJson(path.join(root, "routes", "raw-db", "route.json"), {
      method: "GET",
      path: "/raw",
      action: "./action.ts",
    });
    writeText(
      path.join(root, "routes", "raw-db", "action.ts"),
      `export default async function (ctx) {\n  return await ctx.db.collection("Task").find({});\n}\n`
    );
    writeJson(path.join(root, "flows", "cyclic", "flow.json"), {
      name: "cyclic",
      entry: "n1",
      nodes: {
        n1: { id: "n1", type: "trigger", nodeName: "start", next: { nodeId: "n2" } },
        n2: {
          id: "n2",
          type: "action",
          nodeName: "loopBack",
          code: "export default async function (ctx, input) { return input; }",
          next: { nodeId: "n1" },
        },
      },
    });

    const result = validateProject(root, { skipTypeScript: true });
    assert.equal(result.valid, false);
    const joined = result.errors.map((e) => e.message).join("\n");
    assert.match(joined, /\[MIGRATE-V2-004\]/);
    assert.match(joined, /\[FLOW-DAG-001\].*n1 -> n2 -> n1/);
  });

  it("migrates TypeScript `this: any` typed signatures and optional-chained req access", async () => {
    const { migrateActionSourceToV2 } = await import("../src/utils/contract-v2.js");
    const src = `export default async function (this: any, req: any, res: any) {
  const n = Number(req?.query?.limit);
  const items = await this.models.Doc.find({}, { limit: n });
  return res.json({ ok: true, items });
}
`;
    const optional = migrateActionSourceToV2(
      "export default async function (this: any, req: any, res: any) {\n  const k = this?.config?.KEY || this?.secrets?.KEY;\n  return res.json({ k });\n}\n"
    );
    assert.match(optional.code, /ctx\.config\?\.KEY \|\| ctx\.secrets\?\.KEY/);
    assert.equal(inspectActionContractV2(optional.code).length, 0);
    assert.ok(inspectActionContractV2("export default async function (ctx) { return this?.models; }").length > 0);
    const out = migrateActionSourceToV2(src);
    assert.match(out.code, /export default async function \(ctx\) \{/);
    assert.match(out.code, /ctx\.req\?\.query\?\.limit/);
    assert.match(out.code, /ctx\.models\.Doc\.find/);
    assert.match(out.code, /return \{ ok: true, items \}/);
    assert.equal(out.manualNotes.length, 0, out.manualNotes.join("\n"));
    assert.equal(inspectActionContractV2(out.code).length, 0);
  });

  it("surfaces Contract v2 breaking-change notice across v0.5.19 -> v0.5.20+ upgrades up to v0.8.0", () => {
    assert.equal(getApplicableBreakingChanges("0.5.19", "0.5.20").length, 1);
    assert.equal(getApplicableBreakingChanges("0.5.19", "0.8.0").length, 1);
    assert.equal(getApplicableBreakingChanges("0.5.20", "0.5.21").length, 0);
    assert.equal(getApplicableBreakingChanges("0.5.19", "0.9.0").length, 0);
  });
});
