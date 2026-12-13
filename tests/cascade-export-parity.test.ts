import { describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { initializeProject } from "../src/commands/init.js";
import { exportProject } from "../src/commands/export.js";
import { validateProject } from "../src/commands/validate.js";

function getPath(obj: any, p: string): any {
  const parts = p.split(".");
  const walk = (curr: any, idx: number): any => {
    if (curr === null || curr === undefined) return undefined;
    if (idx === parts.length) return curr;
    if (Array.isArray(curr)) return curr.map((item) => walk(item, idx)).filter((v) => v !== undefined).flat();
    if (typeof curr !== "object") return undefined;
    return walk(curr[parts[idx]], idx + 1);
  };
  return walk(obj, 0);
}

function setPath(obj: any, p: string, val: any, arrayFilters?: any[]): void {
  if (p.includes(".$[elem].") && arrayFilters?.length) {
    const [arrPath, prop] = p.split(".$[elem].");
    const arr = getPath(obj, arrPath);
    if (Array.isArray(arr)) {
      const filter = arrayFilters[0];
      for (const item of arr) {
        if (!item || typeof item !== "object") continue;
        const matches = Object.entries(filter).every(([fk, fv]: [string, any]) => {
          const fkProp = fk.replace(/^elem\./, "");
          return fv && typeof fv === "object" && Array.isArray(fv.$in) ? fv.$in.includes(item[fkProp]) : item[fkProp] === fv;
        });
        if (matches) item[prop] = val;
      }
    }
    return;
  }
  const parts = p.split(".");
  let curr = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (!curr[parts[i]] || typeof curr[parts[i]] !== "object") curr[parts[i]] = {};
    curr = curr[parts[i]];
  }
  curr[parts[parts.length - 1]] = val;
}

function unsetPath(obj: any, p: string): void {
  const parts = p.split(".");
  let curr = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (!curr || typeof curr !== "object") return;
    curr = curr[parts[i]];
  }
  if (curr && typeof curr === "object") delete curr[parts[parts.length - 1]];
}

function matchesQuery(doc: any, query: Record<string, any>): boolean {
  if (!query || Object.keys(query).length === 0) return true;
  for (const [k, cond] of Object.entries(query)) {
    if (k === "$or" && Array.isArray(cond)) {
      if (!cond.some((sub) => matchesQuery(doc, sub))) return false;
      continue;
    }
    const val = getPath(doc, k);
    if (cond && typeof cond === "object" && !Array.isArray(cond) && !(cond instanceof Date)) {
      if ("$exists" in cond && Boolean(cond.$exists) !== (val !== undefined)) return false;
      if ("$in" in cond && Array.isArray(cond.$in)) {
        if (Array.isArray(val)) {
          if (!val.some((v) => cond.$in.includes(v))) return false;
        } else if (!cond.$in.includes(val)) return false;
      }
      if ("$ne" in cond && val === cond.$ne) return false;
      continue;
    }
    if (Array.isArray(val)) {
      if (!val.includes(cond)) return false;
    } else if (String(val) !== String(cond)) return false;
  }
  return true;
}

function applyUpdate(doc: any, update: Record<string, any>, opts?: { arrayFilters?: any[] }): void {
  if (update.$set) for (const [k, v] of Object.entries(update.$set)) setPath(doc, k, v, opts?.arrayFilters);
  if (update.$unset) for (const k of Object.keys(update.$unset)) unsetPath(doc, k);
  if (update.$pull) {
    for (const [k, pullCond] of Object.entries(update.$pull)) {
      const arr = getPath(doc, k);
      if (Array.isArray(arr)) {
        const toRemove = (pullCond as any)?.$in || [pullCond];
        setPath(doc, k, arr.filter((x) => !toRemove.includes(x)));
      }
    }
  }
  if (update.$inc) {
    for (const [k, delta] of Object.entries(update.$inc)) {
      setPath(doc, k, Number(getPath(doc, k) || 0) + Number(delta));
    }
  }
}

function createInMemoryDb() {
  const store = new Map<string, any[]>();
  const getList = (name: string) => {
    if (!store.has(name)) store.set(name, []);
    return store.get(name)!;
  };
  return {
    collection: (name: string) => {
      const list = getList(name);
      return {
        createIndex: async () => {},
        find: (query: any = {}) => {
          const matched = list.filter((d) => matchesQuery(d, query));
          return {
            limit: (n: number) => ({ toArray: async () => matched.slice(0, n).map((d) => structuredClone(d)) }),
            toArray: async () => matched.map((d) => structuredClone(d)),
          };
        },
        findOne: async (query: any = {}) => {
          const hit = list.find((d) => matchesQuery(d, query));
          return hit ? structuredClone(hit) : null;
        },
        countDocuments: async (query: any = {}) => list.filter((d) => matchesQuery(d, query)).length,
        insertOne: async (doc: any) => {
          const copy = structuredClone(doc);
          if (!copy._id) copy._id = crypto.randomBytes(12).toString("hex");
          list.push(copy);
          return { insertedId: copy._id };
        },
        updateOne: async (query: any, update: any, opts?: any) => {
          const hit = list.find((d) => matchesQuery(d, query));
          if (!hit) return { matchedCount: 0, modifiedCount: 0 };
          applyUpdate(hit, update, opts);
          return { matchedCount: 1, modifiedCount: 1 };
        },
        updateMany: async (query: any, update: any, opts?: any) => {
          let modified = 0;
          for (const d of list) {
            if (matchesQuery(d, query)) {
              applyUpdate(d, update, opts);
              modified++;
            }
          }
          return { modifiedCount: modified };
        },
        findOneAndUpdate: async (query: any, update: any, opts?: any) => {
          const hit = list.find((d) => matchesQuery(d, query));
          if (!hit) return null;
          const before = structuredClone(hit);
          applyUpdate(hit, update, opts);
          return opts?.returnDocument === "before" ? before : structuredClone(hit);
        },
        deleteOne: async (query: any) => {
          const idx = list.findIndex((d) => matchesQuery(d, query));
          if (idx === -1) return { deletedCount: 0 };
          list.splice(idx, 1);
          return { deletedCount: 1 };
        },
        deleteMany: async (query: any) => {
          let deleted = 0;
          for (let i = list.length - 1; i >= 0; i--) {
            if (matchesQuery(list[i], query)) {
              list.splice(i, 1);
              deleted++;
            }
          }
          return { deletedCount: deleted };
        },
      };
    },
  };
}

describe("TD-3 Export & Runtime Behavioral Parity", () => {
  it("validates asset/onDelete rules and executes exported standalone models with full behavioral parity", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "backant-cascade-parity-"));
    try {
      const projectDir = initializeProject("cascade-parity-app", tmpDir);

      // Write models: Project (softDelete + asset + hooks.ts), Task (softDelete + cascade + asset),
      // Comment (restrict), Item (setNull scalar/nested/primitiveArray/objectArray), AuditLog
      const writeModel = (name: string, schema: any, hooksTs?: string) => {
        const dir = path.join(projectDir, "models", name);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, "model.json"), JSON.stringify(schema, null, 2));
        if (hooksTs) fs.writeFileSync(path.join(dir, "hooks.ts"), hooksTs);
      };

      writeModel(
        "Project",
        {
          modelName: "Project",
          fields: [
            { name: "title", type: "string", rules: [{ type: "required", errorMessage: "req", errorCode: "REQ", errorStatus: 400 }] },
            { name: "coverAssetId", type: "asset", rules: [] },
          ],
          options: { timestamps: true, softDelete: true },
        },
        `export async function beforeCreate(_ctx: any, data: any) {
  if (data.title === "INVALID_DOMAIN") {
    const err: any = new Error("Domain rule rejected");
    err.name = "DomainError";
    throw err;
  }
  if (data.title === "MUTATE_ME") {
    data.title = "MUTATED_IN_PLACE";
    return;
  }
  if (data.title === "RETURN_ME") {
    return { ...data, title: "RETURNED_OBJECT" };
  }
}
export async function beforeUpdate(_ctx: any, update: any) {
  if (update.title === "ABORT_UPDATE") {
    const err: any = new Error("Forbidden title");
    err.status = 403;
    throw err;
  }
  if (update.title === "MUTATE_UPDATE") {
    update.title = "UPDATED_IN_PLACE";
  }
}
export async function beforeDelete(_ctx: any, docs: any[]) {
  if (docs.some((d) => d.title === "ABORT_DELETE")) {
    const err: any = new Error("Hook blocked delete");
    err.status = 422;
    throw err;
  }
}
export async function afterDelete(ctx: any, docs: any[]) {
  await ctx.models?.AuditLog?.create({ action: "afterDelete", count: docs.length });
}
`
      );

      writeModel("Task", {
        modelName: "Task",
        fields: [
          { name: "title", type: "string", rules: [] },
          { name: "projectId", type: "string", ref: "Project", onDelete: "cascade", rules: [] },
          { name: "attachmentId", type: "asset", rules: [] },
          { name: "galleryIds", type: "array", items: { type: "asset", name: "item", rules: [] }, rules: [] },
        ],
        options: { timestamps: true, softDelete: true },
      });

      writeModel("Comment", {
        modelName: "Comment",
        fields: [
          { name: "body", type: "string", rules: [] },
          { name: "projectId", type: "string", ref: "Project", onDelete: "restrict", rules: [] },
        ],
      });

      writeModel("Item", {
        modelName: "Item",
        fields: [
          { name: "name", type: "string", rules: [] },
          { name: "projectId", type: "string", ref: "Project", onDelete: "setNull", rules: [] },
          {
            name: "meta",
            type: "object",
            rules: [],
            schema: [{ name: "ownerProjectId", type: "string", ref: "Project", onDelete: "setNull", rules: [] }],
          },
          {
            name: "projectIds",
            type: "array",
            items: { type: "string", name: "id", ref: "Project", onDelete: "setNull", rules: [] },
            rules: [],
          },
          {
            name: "entries",
            type: "array",
            items: {
              type: "object",
              name: "entry",
              rules: [],
              schema: [
                { name: "projectId", type: "string", ref: "Project", onDelete: "setNull", rules: [] },
                { name: "label", type: "string", rules: [] },
              ],
            },
            rules: [],
          },
        ],
      });

      writeModel("AuditLog", {
        modelName: "AuditLog",
        fields: [
          { name: "action", type: "string", rules: [] },
          { name: "count", type: "number", rules: [] },
        ],
      });

      const valRes = await validateProject(projectDir);
      assert.equal(valRes.valid, true, `Validation failed: ${JSON.stringify(valRes.errors)}`);

      const outDir = path.join(tmpDir, "standalone");
      const exportRes = exportProject(projectDir, { out: outDir, skipInstall: true });
      assert.equal(exportRes.success, true);
      assert.equal(exportRes.verification.backantDependencies, 0);
      assert.equal(fs.existsSync(path.join(outDir, "src/lib/model-cascade.ts")), true);
      assert.equal(fs.existsSync(path.join(outDir, "src/models/Project.hooks.ts")), true);

      // Link node_modules from be-studio-backend/cli or compile standalone TS files with tsc
      // Using existing mongodb/zod from workspace node_modules via NODE_PATH / symlink for behavioral execution
      const rootNodeModules = path.resolve(process.cwd(), "../be-studio-backend/node_modules");
      if (!fs.existsSync(path.join(rootNodeModules, ".bin/tsc"))) return;
      fs.symlinkSync(rootNodeModules, path.join(outDir, "node_modules"), "dir");
      execFileSync(path.join(rootNodeModules, ".bin/tsc"), [
        "--target", "ES2022",
        "--module", "NodeNext",
        "--moduleResolution", "NodeNext",
        "--esModuleInterop",
        "--skipLibCheck",
        "--outDir", "dist",
        "src/models/index.ts",
        "src/lib/model-cascade.ts",
        "src/lib/model-repo.ts",
      ], { cwd: outDir, stdio: "pipe" });

      const modelsMod = await import(pathToFileURL(path.join(outDir, "dist/models/index.js")).href);
      const cascadeMod = await import(pathToFileURL(path.join(outDir, "dist/lib/model-cascade.js")).href);

      const db = createInMemoryDb();
      const deletedAssets: string[] = [];
      const enqueuedCascades: string[] = [];
      let models: any;
      models = modelsMod.createModels(db, {
        getHookContext: () => ({ models }),
        deleteAsset: async (id: string) => {
          deletedAssets.push(id);
          return true;
        },
        enqueueCascade: async (cascadeId: string) => {
          enqueuedCascades.push(cascadeId);
        },
      });

      // 1. Hook mutation, return object, and error status mapping
      await assert.rejects(
        () => models.Project.create({ title: "INVALID_DOMAIN" }),
        (err: any) => err.status === 422
      );
      const p1 = await models.Project.create({ title: "MUTATE_ME" });
      assert.equal(p1.data.title, "MUTATED_IN_PLACE");
      const p2 = await models.Project.create({ title: "RETURN_ME" });
      assert.equal(p2.data.title, "RETURNED_OBJECT");

      await assert.rejects(
        () => models.Project.updateOne({ id: p1.data.id }, { title: "ABORT_UPDATE" }),
        (err: any) => err.status === 403
      );

      // 2. Synchronous restrict BEFORE beforeDelete and BEFORE asyncCascade enqueue
      const pAbort = await models.Project.create({ title: "ABORT_DELETE" });
      const c1 = await models.Comment.create({ body: "Blocking", projectId: pAbort.data.id });
      await assert.rejects(
        () => models.Project.deleteOne({ id: pAbort.data.id }, { force: true, asyncCascade: true }),
        (err: any) => err.status === 409 && err.code === "RESTRICTED_DELETE"
      );
      assert.equal(enqueuedCascades.length, 0);

      await models.Comment.deleteOne({ id: c1.data.id });
      await assert.rejects(
        () => models.Project.deleteOne({ id: pAbort.data.id }, { force: true, asyncCascade: true }),
        (err: any) => err.status === 422
      );
      assert.equal(enqueuedCascades.length, 0);

      // 3. Soft-delete + scoped restore
      const pSoft = await models.Project.create({ title: "Soft", coverAssetId: "ast_soft" });
      const tCas = await models.Task.create({ title: "Cas", projectId: pSoft.data.id, attachmentId: "ast_cas" });
      const tInd = await models.Task.create({ title: "Ind", projectId: pSoft.data.id });
      await models.Task.deleteOne({ id: tInd.data.id });
      await models.Project.deleteOne({ id: pSoft.data.id });
      assert.equal(deletedAssets.length, 0);
      assert.equal(await models.Task.findOneById(tCas.data.id), null);
      await models.Project.restoreOne({ id: pSoft.data.id });
      assert.notEqual(await models.Task.findOneById(tCas.data.id), null);
      assert.equal(await models.Task.findOneById(tInd.data.id), null);

      // 4. Reference-counted assets (including soft-deleted docs) + nested/array setNull
      const pA = await models.Project.create({ title: "A", coverAssetId: "ast_shared" });
      const pB = await models.Project.create({ title: "B", coverAssetId: "ast_shared" });
      await models.Task.create({
        title: "TA",
        projectId: pA.data.id,
        attachmentId: "ast_unique",
        galleryIds: ["ast_shared", "ast_gal_unique"],
      });
      const item = await models.Item.create({
        name: "It",
        projectId: pA.data.id,
        meta: { ownerProjectId: pA.data.id },
        projectIds: [pA.data.id, pB.data.id],
        entries: [
          { projectId: pA.data.id, label: "A" },
          { projectId: pB.data.id, label: "B" },
        ],
      });
      await models.Project.deleteOne({ id: pB.data.id }); // soft-delete pB
      await models.Project.deleteOne({ id: pA.data.id }, { force: true });

      assert.equal(deletedAssets.includes("ast_shared"), false);
      assert.equal(deletedAssets.includes("ast_unique"), true);
      assert.equal(deletedAssets.includes("ast_gal_unique"), true);

      const itemAfter = await models.Item.findOneById(item.data.id);
      assert.equal(itemAfter.projectId, null);
      assert.equal(itemAfter.meta.ownerProjectId, null);
      assert.deepEqual(itemAfter.projectIds, [pB.data.id]);
      assert.deepEqual(itemAfter.entries, [
        { projectId: null, label: "A" },
        { projectId: pB.data.id, label: "B" },
      ]);

      // 5. Async cascade idempotent retry + single afterDelete
      const pAsync = await models.Project.create({ title: "Async", coverAssetId: "ast_async" });
      const asyncDel = await models.Project.deleteOne({ id: pAsync.data.id }, { force: true, asyncCascade: true });
      assert.ok(asyncDel.cascadeJobId);
      assert.equal(await models.Project.findOneById(pAsync.data.id), null);

      const auditBefore = await models.AuditLog.count({ action: "afterDelete" });
      await cascadeMod.processStandaloneCascadeJob(db, asyncDel.cascadeJobId, {
        metas: modelsMod.ALL_METAS,
        hooksMap: modelsMod.ALL_HOOKS,
        hookContext: { models },
        deleteAsset: async (id: string) => {
          deletedAssets.push(id);
          return true;
        },
      });
      // Second retry must NOT execute afterDelete again
      await cascadeMod.processStandaloneCascadeJob(db, asyncDel.cascadeJobId, {
        metas: modelsMod.ALL_METAS,
        hooksMap: modelsMod.ALL_HOOKS,
        hookContext: { models },
      });
      const auditAfter = await models.AuditLog.count({ action: "afterDelete" });
      assert.equal(auditAfter - auditBefore, 1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
