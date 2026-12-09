import type { ModelDefinition } from "../../utils/model-scanner.js";
import type { GeneratedFile } from "../types.js";

function mapFieldTypeToZod(type: string, isRequired: boolean): string {
  let base: string;
  switch (type) {
    case "string":
    case "objectId":
    case "asset":
      base = "z.string()";
      break;
    case "number":
      base = "z.number()";
      break;
    case "boolean":
      base = "z.boolean()";
      break;
    case "date":
      base = "z.union([z.string(), z.date()])";
      break;
    case "array":
      base = "z.array(z.unknown())";
      break;
    case "object":
    default:
      base = "z.record(z.string(), z.unknown())";
      break;
  }
  return isRequired ? base : `${base}.optional()`;
}

function emitModelFile(model: ModelDefinition): GeneratedFile[] {
  const out: GeneratedFile[] = [];
  const fieldsLines = model.fields.map((field) => {
    const isRequired =
      Array.isArray(field.rules) &&
      field.rules.some((r) => r && r.type === "required");
    return `  ${JSON.stringify(field.name)}: ${mapFieldTypeToZod(field.type, isRequired)},`;
  });

  const indexes = (model.indexes || []).map((idx) => ({
    fields: idx.fields,
    unique: Boolean(idx.unique),
  }));

  const hasHooks = Boolean(model.hooksCode && model.hooksCode.trim().length > 0);
  if (hasHooks) {
    out.push({
      path: `src/models/${model.modelName}.hooks.ts`,
      content: model.hooksCode!,
    });
  }

  const hooksImport = hasHooks
    ? `import * as ${model.modelName}Hooks from "./${model.modelName}.hooks.js";\n`
    : "";

  const modelMeta = {
    modelName: model.modelName,
    collectionName: model.modelName.toLowerCase(),
    fields: model.fields,
    options: model.options || {},
  };

  const content = `import { z } from "zod";
import type { Db } from "mongodb";
import { createModelRepo, type ModelRepo, type ModelRepoDeps } from "../lib/model-repo.js";
${hooksImport}
export const ${model.modelName}Schema = z
  .object({
    id: z.string().optional(),
${fieldsLines.join("\n")}
  })
  .passthrough();

export type ${model.modelName}Input = z.infer<typeof ${model.modelName}Schema>;

export const ${model.modelName}Indexes: Array<{ fields: string[]; unique: boolean }> = ${JSON.stringify(indexes, null, 2)};

export const ${model.modelName}Meta = ${JSON.stringify(modelMeta, null, 2)} as const;

export function create${model.modelName}Repo(db: Db, deps: ModelRepoDeps = {}): ModelRepo<${model.modelName}Input> {
  return createModelRepo<${model.modelName}Input>(
    db,
    ${JSON.stringify(model.modelName.toLowerCase())},
    ${model.modelName}Schema,
    ${model.modelName}Indexes,
    {
      ...deps,
      meta: ${model.modelName}Meta as any,
      ${hasHooks ? `hooks: ${model.modelName}Hooks as any,` : ""}
    }
  );
}
`;

  out.push({
    path: `src/models/${model.modelName}.ts`,
    content,
  });
  return out;
}

export function emitModels(models: ModelDefinition[]): GeneratedFile[] {
  const sorted = [...models].sort((a, b) => a.modelName.localeCompare(b.modelName));
  const files: GeneratedFile[] = [];

  files.push({
    path: "src/lib/model-repo.ts",
    content: `import crypto from "node:crypto";
import type { Collection, Db, Document, Filter, FindOptions, UpdateFilter } from "mongodb";
import type { ZodTypeAny } from "zod";

export interface ModelWriteResult<T = any> {
  success: boolean;
  data?: T;
  error?: string;
  count?: number;
  validation?: { valid: boolean; errors: Array<{ field: string; message: string }> };
}

export interface ModelDeleteOptions {
  force?: boolean;
  asyncCascade?: boolean;
}

export interface ModelRepo<T extends Record<string, any> = Record<string, any>> {
  validate(data: unknown): { valid: boolean; errors?: Array<{ field: string; message: string }> };
  ensureIndexes(): Promise<void>;
  find(query?: Record<string, any>, options?: { sort?: Record<string, 1 | -1>; limit?: number; skip?: number; projection?: Record<string, 0 | 1>; withDeleted?: boolean }): Promise<T[]>;
  findOne(query: Record<string, any>, options?: { projection?: Record<string, 0 | 1>; withDeleted?: boolean }): Promise<T | null>;
  findOneById(id: string): Promise<T | null>;
  count(query?: Record<string, any>): Promise<number>;
  create(data: Record<string, any>): Promise<ModelWriteResult<T>>;
  createMany(items: Array<Record<string, any>>): Promise<ModelWriteResult<T[]>>;
  updateOne(query: Record<string, any>, update: Record<string, any>): Promise<ModelWriteResult<T>>;
  updateMany(query: Record<string, any>, update: Record<string, any>): Promise<ModelWriteResult<void>>;
  delete(query: Record<string, any>, options?: ModelDeleteOptions): Promise<ModelWriteResult<void> & { cascadeJobId?: string }>;
  deleteOne(query: Record<string, any>, options?: ModelDeleteOptions): Promise<ModelWriteResult<void> & { cascadeJobId?: string }>;
  deleteMany(query: Record<string, any>, options?: ModelDeleteOptions): Promise<ModelWriteResult<void> & { cascadeJobId?: string }>;
  restore(query: Record<string, any>): Promise<ModelWriteResult<void> & { restoredCount?: number }>;
  restoreOne(query: Record<string, any>): Promise<ModelWriteResult<void> & { restoredCount?: number }>;
  restoreMany(query: Record<string, any>): Promise<ModelWriteResult<void> & { restoredCount?: number }>;
}

export interface ModelHooksModule {
  beforeCreate?: (ctx: any, data: Record<string, any>) => Promise<any> | any;
  beforeUpdate?: (ctx: any, update: Record<string, any>, existing: Record<string, any>) => Promise<any> | any;
  beforeDelete?: (ctx: any, docs: Record<string, any>[]) => Promise<any> | any;
  afterDelete?: (ctx: any, docs: Record<string, any>[]) => Promise<any> | any;
  beforeRestore?: (ctx: any, docs: Record<string, any>[]) => Promise<any> | any;
  afterRestore?: (ctx: any, docs: Record<string, any>[]) => Promise<any> | any;
}

export interface ModelRepoDeps {
  meta?: any;
  hooks?: ModelHooksModule;
  allMetas?: () => any[];
  allHooks?: () => Record<string, ModelHooksModule | undefined>;
  getHookContext?: () => any;
  deleteAsset?: (assetId: string) => Promise<boolean>;
  enqueueCascade?: (cascadeId: string) => Promise<void>;
}

export function normalizeHookError(error: unknown): Error & { status: number; code: string } {
  const errObj = error as { status?: number; statusCode?: number; code?: string; name?: string; message?: string };
  const explicitStatus =
    typeof errObj?.status === "number" && errObj.status >= 400 && errObj.status < 600
      ? errObj.status
      : typeof errObj?.statusCode === "number" && errObj.statusCode >= 400 && errObj.statusCode < 600
        ? errObj.statusCode
        : undefined;
  const isValidation =
    errObj?.name === "ValidationError" ||
    errObj?.name === "DomainError" ||
    errObj?.code === "VALIDATION_ERROR" ||
    errObj?.code === "DOMAIN_ERROR";
  const status = explicitStatus ?? (isValidation ? 422 : 500);
  const out = new Error(errObj?.message || "Model hook failed") as Error & { status: number; code: string };
  out.status = status;
  out.code = errObj?.code || (isValidation ? "HOOK_VALIDATION_ERROR" : "HOOK_EXECUTION_ERROR");
  return out;
}

function stripMongoId<T>(doc: any): T {
  if (!doc) return doc;
  const { _id, ...rest } = doc;
  return { ...rest, id: rest.id ?? String(_id) } as T;
}

import {
  executeStandaloneCascadeDelete,
  executeStandaloneCascadeRestore,
} from "./model-cascade.js";

export function createModelRepo<T extends Record<string, any>>(
  db: Db,
  collectionName: string,
  schema: ZodTypeAny,
  indexes: Array<{ fields: string[]; unique: boolean }> = [],
  deps: ModelRepoDeps = {}
): ModelRepo<T> {
  const col: Collection<Document> = db.collection(collectionName);
  const softDelete = Boolean(deps.meta?.options?.softDelete);

  function withVisibilityFilter(query: Record<string, any> = {}, withDeleted = false): Record<string, any> {
    const base: Record<string, any> = {
      ...query,
      _deletingCascadeId: { $exists: false },
    };
    if (!softDelete || withDeleted) return base;
    return { ...base, deletedAt: { $exists: false } };
  }

  function validate(data: unknown) {
    const parsed = schema.safeParse(data);
    if (parsed.success) return { valid: true };
    return {
      valid: false,
      errors: parsed.error.issues.map((i) => ({
        field: i.path.join(".") || "_root",
        message: i.message,
      })),
    };
  }

  async function runCreateOrUpdateHook(
    hookName: "beforeCreate" | "beforeUpdate",
    arg: Record<string, any>,
    existing?: Record<string, any>
  ): Promise<Record<string, any>> {
    const ctx = deps.getHookContext ? deps.getHookContext() : {};
    const cloned = JSON.parse(JSON.stringify(arg));
    try {
      let returned: any;
      if (hookName === "beforeCreate") {
        const fn = deps.hooks?.beforeCreate;
        if (typeof fn !== "function") return arg;
        returned = await fn(ctx, cloned);
      } else {
        const fn = deps.hooks?.beforeUpdate;
        if (typeof fn !== "function") return arg;
        returned = await fn(ctx, cloned, existing || {});
      }
      if (returned !== undefined && returned !== null && typeof returned === "object" && !Array.isArray(returned)) {
        return returned;
      }
      return cloned;
    } catch (err) {
      throw normalizeHookError(err);
    }
  }

  return {
    validate,
    async ensureIndexes() {
      await col.createIndex({ id: 1 }, { unique: true });
      for (const idx of indexes) {
        const spec: Record<string, 1> = {};
        for (const f of idx.fields) spec[f] = 1;
        await col.createIndex(spec, idx.unique ? { unique: true } : undefined);
      }
    },
    async find(query = {}, options = {}) {
      const withDeleted = Boolean(options.withDeleted || (query as any).withDeleted);
      const cleanQuery = { ...query };
      delete (cleanQuery as any).withDeleted;
      const findOpts: FindOptions = {
        limit: Math.min(options.limit ?? 500, 500),
        ...(options.skip ? { skip: options.skip } : {}),
        ...(options.sort ? { sort: options.sort } : {}),
        ...(options.projection ? { projection: options.projection } : {}),
      };
      const docs = await col.find(withVisibilityFilter(cleanQuery, withDeleted) as Filter<Document>, findOpts).toArray();
      return docs.map((d) => stripMongoId<T>(d));
    },
    async findOne(query, options = {}) {
      const withDeleted = Boolean(options.withDeleted || (query as any).withDeleted);
      const cleanQuery = { ...query };
      delete (cleanQuery as any).withDeleted;
      const doc = await col.findOne(
        withVisibilityFilter(cleanQuery, withDeleted) as Filter<Document>,
        options.projection ? { projection: options.projection } : undefined
      );
      return doc ? stripMongoId<T>(doc) : null;
    },
    async findOneById(id) {
      const doc = await col.findOne(withVisibilityFilter({ id }) as Filter<Document>);
      return doc ? stripMongoId<T>(doc) : null;
    },
    async count(query = {}) {
      const withDeleted = Boolean((query as any).withDeleted);
      const cleanQuery = { ...query };
      delete (cleanQuery as any).withDeleted;
      return col.countDocuments(withVisibilityFilter(cleanQuery, withDeleted) as Filter<Document>);
    },
    async create(data) {
      const check = validate(data);
      if (!check.valid) {
        return {
          success: false,
          error: check.errors?.[0]?.message || "Validation failed",
          validation: { valid: false, errors: check.errors || [] },
        };
      }
      const hookedData = await runCreateOrUpdateHook("beforeCreate", data);
      const now = new Date();
      const doc = {
        ...hookedData,
        id: typeof hookedData.id === "string" && hookedData.id ? hookedData.id : crypto.randomUUID(),
        createdAt: now,
        updatedAt: now,
      };
      await col.insertOne(doc);
      return { success: true, data: stripMongoId<T>(doc) };
    },
    async createMany(items) {
      const results: T[] = [];
      for (const item of items) {
        const res = await this.create(item);
        if (!res.success) return { success: false, error: res.error };
        if (res.data) results.push(res.data);
      }
      return { success: true, data: results, count: results.length };
    },
    async updateOne(query, update) {
      const existing = await col.findOne(withVisibilityFilter(query) as Filter<Document>);
      if (!existing) return { success: false, error: "Record not found", count: 0 };
      const hookedUpdate = await runCreateOrUpdateHook("beforeUpdate", update, stripMongoId(existing));
      const now = new Date();
      const hasOperator = Object.keys(hookedUpdate).some((k) => k.startsWith("$"));
      const updateDoc: UpdateFilter<Document> = hasOperator
        ? { ...hookedUpdate, $set: { ...(hookedUpdate.$set || {}), updatedAt: now } }
        : { $set: { ...hookedUpdate, updatedAt: now } };
      const res = await col.findOneAndUpdate(
        { _id: existing._id } as Filter<Document>,
        updateDoc,
        { returnDocument: "after" }
      );
      if (!res) return { success: false, error: "Record not found", count: 0 };
      return { success: true, data: stripMongoId<T>(res), count: 1 };
    },
    async updateMany(query, update) {
      const filtered = withVisibilityFilter(query);
      const first = await col.findOne(filtered as Filter<Document>);
      const hookedUpdate = first
        ? await runCreateOrUpdateHook("beforeUpdate", update, stripMongoId(first))
        : update;
      const now = new Date();
      const hasOperator = Object.keys(hookedUpdate).some((k) => k.startsWith("$"));
      const updateDoc: UpdateFilter<Document> = hasOperator
        ? { ...hookedUpdate, $set: { ...(hookedUpdate.$set || {}), updatedAt: now } }
        : { $set: { ...hookedUpdate, updatedAt: now } };
      const res = await col.updateMany(filtered as Filter<Document>, updateDoc);
      return { success: true, count: res.modifiedCount };
    },
    async delete(query, options) {
      return this.deleteOne(query, options);
    },
    async deleteOne(query, options) {
      if (!deps.meta || !deps.allMetas) {
        const res = await col.deleteOne(query as Filter<Document>);
        if (res.deletedCount === 0) return { success: false, error: "Record not found", count: 0 };
        return { success: true, count: res.deletedCount };
      }
      const res = await executeStandaloneCascadeDelete(
        db,
        deps.meta.modelName,
        withVisibilityFilter(query, options?.force === true),
        {
          mode: "one",
          force: options?.force,
          asyncCascade: options?.asyncCascade,
          metas: deps.allMetas(),
          hooksMap: deps.allHooks ? deps.allHooks() : {},
          hookContext: deps.getHookContext ? deps.getHookContext() : {},
          deleteAsset: deps.deleteAsset,
          enqueueCascade: deps.enqueueCascade,
        }
      );
      if (res.count === 0) return { success: false, error: "Record not found", count: 0 };
      return { success: true, count: res.count, ...(res.cascadeJobId ? { cascadeJobId: res.cascadeJobId } : {}) };
    },
    async deleteMany(query, options) {
      if (!deps.meta || !deps.allMetas) {
        const res = await col.deleteMany(query as Filter<Document>);
        return { success: true, count: res.deletedCount };
      }
      const res = await executeStandaloneCascadeDelete(
        db,
        deps.meta.modelName,
        withVisibilityFilter(query, options?.force === true),
        {
          mode: "many",
          force: options?.force,
          asyncCascade: options?.asyncCascade,
          metas: deps.allMetas(),
          hooksMap: deps.allHooks ? deps.allHooks() : {},
          hookContext: deps.getHookContext ? deps.getHookContext() : {},
          deleteAsset: deps.deleteAsset,
          enqueueCascade: deps.enqueueCascade,
        }
      );
      return { success: true, count: res.count, ...(res.cascadeJobId ? { cascadeJobId: res.cascadeJobId } : {}) };
    },
    async restore(query) {
      return this.restoreOne(query);
    },
    async restoreOne(query) {
      if (!deps.meta || !deps.allMetas) {
        return { success: false, error: "Restore requires model metadata", restoredCount: 0 };
      }
      const res = await executeStandaloneCascadeRestore(db, deps.meta.modelName, query, {
        mode: "one",
        metas: deps.allMetas(),
        hooksMap: deps.allHooks ? deps.allHooks() : {},
        hookContext: deps.getHookContext ? deps.getHookContext() : {},
      });
      if (res.count === 0) return { success: false, error: "Soft-deleted record not found", restoredCount: 0 };
      return { success: true, count: res.count, restoredCount: res.restoredCount };
    },
    async restoreMany(query) {
      if (!deps.meta || !deps.allMetas) {
        return { success: false, count: 0, restoredCount: 0 };
      }
      const res = await executeStandaloneCascadeRestore(db, deps.meta.modelName, query, {
        mode: "many",
        metas: deps.allMetas(),
        hooksMap: deps.allHooks ? deps.allHooks() : {},
        hookContext: deps.getHookContext ? deps.getHookContext() : {},
      });
      return { success: true, count: res.count, restoredCount: res.restoredCount };
    },
  };
}

export interface PolicyEnforcer {
  enforceModelAccess(
    modelName: string,
    operation: "read" | "create" | "update" | "delete",
    query: Record<string, any>,
    input: Record<string, any> | undefined,
    context: { user?: any; organization?: any }
  ): { query: Record<string, any>; input?: Record<string, any> };
  assertImmutableOwnership(
    update: Record<string, any>,
    modelName: string,
    operation: "update",
    context: { user?: any; organization?: any }
  ): void;
}

export function wrapModelsWithPolicy(
  models: Record<string, ModelRepo<any>>,
  authContext: { user?: any; organization?: any },
  enforcer: PolicyEnforcer
): Record<string, ModelRepo<any>> {
  const scoped: Record<string, ModelRepo<any>> = {};
  for (const [modelName, repo] of Object.entries(models)) {
    scoped[modelName] = {
      validate: (d) => repo.validate(d),
      ensureIndexes: () => repo.ensureIndexes(),
      async find(query = {}, options = {}) {
        const { query: q } = enforcer.enforceModelAccess(modelName, "read", query, undefined, authContext);
        return repo.find(q, options);
      },
      async findOne(query, options = {}) {
        const { query: q } = enforcer.enforceModelAccess(modelName, "read", query, undefined, authContext);
        return repo.findOne(q, options);
      },
      async findOneById(id) {
        const { query: q } = enforcer.enforceModelAccess(modelName, "read", { id }, undefined, authContext);
        return repo.findOne(q);
      },
      async count(query = {}) {
        const { query: q } = enforcer.enforceModelAccess(modelName, "read", query, undefined, authContext);
        return repo.count(q);
      },
      async create(data) {
        const { input } = enforcer.enforceModelAccess(modelName, "create", {}, data, authContext);
        return repo.create(input || data);
      },
      async createMany(items) {
        const checked = items.map((item) => {
          const { input } = enforcer.enforceModelAccess(modelName, "create", {}, item, authContext);
          return input || item;
        });
        return repo.createMany(checked);
      },
      async updateOne(query, update) {
        const { query: q } = enforcer.enforceModelAccess(modelName, "update", query, undefined, authContext);
        enforcer.assertImmutableOwnership(update, modelName, "update", authContext);
        return repo.updateOne(q, update);
      },
      async updateMany(query, update) {
        const { query: q } = enforcer.enforceModelAccess(modelName, "update", query, undefined, authContext);
        enforcer.assertImmutableOwnership(update, modelName, "update", authContext);
        return repo.updateMany(q, update);
      },
      async delete(query, options) {
        const { query: q } = enforcer.enforceModelAccess(modelName, "delete", query, undefined, authContext);
        return repo.delete(q, options);
      },
      async deleteOne(query, options) {
        const { query: q } = enforcer.enforceModelAccess(modelName, "delete", query, undefined, authContext);
        return repo.deleteOne(q, options);
      },
      async deleteMany(query, options) {
        const { query: q } = enforcer.enforceModelAccess(modelName, "delete", query, undefined, authContext);
        return repo.deleteMany(q, options);
      },
      async restore(query) {
        const { query: q } = enforcer.enforceModelAccess(modelName, "update", query, undefined, authContext);
        return repo.restore(q);
      },
      async restoreOne(query) {
        const { query: q } = enforcer.enforceModelAccess(modelName, "update", query, undefined, authContext);
        return repo.restoreOne(q);
      },
      async restoreMany(query) {
        const { query: q } = enforcer.enforceModelAccess(modelName, "update", query, undefined, authContext);
        return repo.restoreMany(q);
      },
    };
  }
  return scoped;
}
`,
  });

  for (const model of sorted) {
    files.push(...emitModelFile(model));
  }

  const imports = sorted
    .map((m) => `import { create${m.modelName}Repo, ${m.modelName}Meta } from "./${m.modelName}.js";`)
    .join("\n");
  const hookImports = sorted
    .filter((m) => Boolean(m.hooksCode && m.hooksCode.trim().length > 0))
    .map((m) => `import * as ${m.modelName}Hooks from "./${m.modelName}.hooks.js";`)
    .join("\n");
  const hooksMapEntries = sorted
    .filter((m) => Boolean(m.hooksCode && m.hooksCode.trim().length > 0))
    .map((m) => `    ${m.modelName}: ${m.modelName}Hooks,`)
    .join("\n");
  const metasList = sorted.map((m) => `${m.modelName}Meta`).join(", ");
  const entries = sorted
    .map((m) => `    ${m.modelName}: create${m.modelName}Repo(db, sharedDeps),`)
    .join("\n");

  files.push({
    path: "src/lib/model-cascade.ts",
    content: EMITTED_MODEL_CASCADE_TS,
  });

  files.push({
    path: "src/models/index.ts",
    content: `import type { Db } from "mongodb";
import type { ModelHooksModule, ModelRepoDeps } from "../lib/model-repo.js";
import { getStandaloneCascadeStatus } from "../lib/model-cascade.js";
${imports}
${hookImports}

const ALL_METAS = [${metasList}];
const ALL_HOOKS: Record<string, ModelHooksModule | undefined> = {
${hooksMapEntries}
};

export interface CreateModelsDeps {
  getHookContext?: () => any;
  deleteAsset?: (assetId: string) => Promise<boolean>;
  enqueueCascade?: (cascadeId: string) => Promise<void>;
}

export function createModels(db: Db, deps: CreateModelsDeps = {}) {
  const sharedDeps: ModelRepoDeps = {
    allMetas: () => ALL_METAS,
    allHooks: () => ALL_HOOKS,
    getHookContext: deps.getHookContext,
    deleteAsset: deps.deleteAsset,
    enqueueCascade: deps.enqueueCascade,
  };
  return {
${entries}
    getCascadeStatus: (cascadeJobId: string) => getStandaloneCascadeStatus(db, cascadeJobId),
  };
}

export { ALL_METAS, ALL_HOOKS };

export async function ensureAllModelIndexes(models: Record<string, any>) {
  for (const repo of Object.values(models)) {
    if (typeof repo?.ensureIndexes === "function") {
      await repo.ensureIndexes();
    }
  }
}
`,
  });

  return files;
}

const EMITTED_MODEL_CASCADE_TS = `import crypto from "node:crypto";
import type { Db } from "mongodb";
import { normalizeHookError, type ModelHooksModule } from "./model-repo.js";

export const CASCADE_JOBS_COLLECTION = "cascade_jobs";

interface ReverseRefEdge {
  childModel: string;
  childCollection: string;
  onDelete: "cascade" | "setNull" | "restrict";
  kind: "scalar" | "primitiveArray" | "objectArray";
  path: string;
  itemProp?: string;
}

interface AssetFieldPath {
  kind: "scalar" | "primitiveArray" | "objectArray";
  path: string;
  itemProp?: string;
}

export interface StandaloneCascadeJobRecord {
  cascadeId: string;
  rootModel: string;
  rootIds: string[];
  rootDocs: Record<string, any>[];
  state: "queued" | "running" | "completed" | "failed";
  attempts: number;
  afterDeleteExecuted: boolean;
  progress: number;
  deletedCount: number;
  deletedAssetsCount: number;
  error?: string;
  createdAt: Date;
  updatedAt: Date;
}

function getByDotPath(obj: any, dotPath: string): any {
  if (!obj || typeof obj !== "object") return undefined;
  const parts = dotPath.split(".");
  let curr = obj;
  for (const part of parts) {
    if (curr === null || curr === undefined || typeof curr !== "object") return undefined;
    curr = curr[part];
  }
  return curr;
}

function normalizeDocId(doc: any): string {
  if (!doc) return "";
  return String(doc.id ?? doc._id ?? "");
}

function stripId(doc: any): Record<string, any> {
  if (!doc) return doc;
  const { _id, ...rest } = doc;
  return { ...rest, id: rest.id ?? String(_id) };
}

export function extractAssetFieldSpecs(fields: any[], prefix = ""): AssetFieldPath[] {
  const specs: AssetFieldPath[] = [];
  for (const field of fields || []) {
    const fullPath = prefix ? \`\${prefix}.\${field.name}\` : field.name;
    if (field.type === "asset") {
      specs.push({ kind: "scalar", path: fullPath });
    } else if (field.type === "array" && field.items) {
      if (field.items.type === "asset") {
        specs.push({ kind: "primitiveArray", path: fullPath });
      } else if (field.items.type === "object" && Array.isArray(field.items.schema)) {
        for (const sub of field.items.schema) {
          if (sub.type === "asset") {
            specs.push({ kind: "objectArray", path: fullPath, itemProp: sub.name });
          }
        }
      }
    } else if (field.type === "object" && Array.isArray(field.schema)) {
      specs.push(...extractAssetFieldSpecs(field.schema, fullPath));
    }
  }
  return specs;
}

export function collectAssetIdsFromDoc(doc: Record<string, any>, fields: any[]): string[] {
  const specs = extractAssetFieldSpecs(fields);
  const ids: string[] = [];
  for (const spec of specs) {
    const val = getByDotPath(doc, spec.path);
    if (spec.kind === "scalar") {
      if (typeof val === "string" && val.trim()) ids.push(val.trim());
    } else if (spec.kind === "primitiveArray" && Array.isArray(val)) {
      for (const item of val) {
        if (typeof item === "string" && item.trim()) ids.push(item.trim());
      }
    } else if (spec.kind === "objectArray" && Array.isArray(val) && spec.itemProp) {
      for (const item of val) {
        const subVal = item?.[spec.itemProp];
        if (typeof subVal === "string" && subVal.trim()) ids.push(subVal.trim());
      }
    }
  }
  return ids;
}

export function buildReverseRefGraph(metas: any[]): Map<string, ReverseRefEdge[]> {
  const graph = new Map<string, ReverseRefEdge[]>();
  const addEdge = (target: string, edge: ReverseRefEdge) => {
    const list = graph.get(target) || [];
    list.push(edge);
    graph.set(target, list);
  };
  const walk = (childModel: string, childCollection: string, fields: any[], prefix = "") => {
    for (const field of fields || []) {
      const fullPath = prefix ? \`\${prefix}.\${field.name}\` : field.name;
      if (field.ref && field.onDelete) {
        addEdge(field.ref, { childModel, childCollection, onDelete: field.onDelete, kind: "scalar", path: fullPath });
      } else if (field.type === "array" && field.items) {
        if (field.items.ref && field.items.onDelete) {
          addEdge(field.items.ref, { childModel, childCollection, onDelete: field.items.onDelete, kind: "primitiveArray", path: fullPath });
        } else if (field.items.type === "object" && Array.isArray(field.items.schema)) {
          for (const sub of field.items.schema) {
            if (sub.ref && sub.onDelete) {
              addEdge(sub.ref, { childModel, childCollection, onDelete: sub.onDelete, kind: "objectArray", path: fullPath, itemProp: sub.name });
            }
          }
        }
      } else if (field.type === "object" && Array.isArray(field.schema)) {
        walk(childModel, childCollection, field.schema, fullPath);
      }
    }
  };
  for (const m of metas) {
    walk(m.modelName, m.collectionName || m.modelName.toLowerCase(), m.fields);
  }
  return graph;
}

function buildEdgeMatchQuery(edge: ReverseRefEdge, parentIds: string[], childMeta: any, includeSoftDeleted = false): Record<string, any> {
  const fieldPath = edge.kind === "objectArray" ? \`\${edge.path}.\${edge.itemProp}\` : edge.path;
  const q: Record<string, any> = {
    [fieldPath]: { $in: parentIds },
    _deletingCascadeId: { $exists: false },
  };
  if (!includeSoftDeleted && childMeta?.options?.softDelete === true) {
    q.deletedAt = { $exists: false };
  }
  return q;
}

async function runLifecycleHook(
  hooks: ModelHooksModule | undefined,
  hookName: "beforeDelete" | "afterDelete" | "beforeRestore" | "afterRestore",
  docs: Record<string, any>[],
  hookContext: any
): Promise<void> {
  const fn = hooks?.[hookName];
  if (typeof fn !== "function") return;
  try {
    await fn(hookContext || {}, docs);
  } catch (err) {
    throw normalizeHookError(err);
  }
}

export async function assertNoRestrictViolations(
  db: Db,
  modelName: string,
  parentIds: string[],
  reverseGraph: Map<string, ReverseRefEdge[]>,
  metaMap: Map<string, any>
): Promise<void> {
  if (parentIds.length === 0) return;
  const edges = (reverseGraph.get(modelName) || []).filter((e) => e.onDelete === "restrict");
  for (const edge of edges) {
    const childMeta = metaMap.get(edge.childModel);
    const col = db.collection(edge.childCollection);
    const hit = await col.findOne(buildEdgeMatchQuery(edge, parentIds, childMeta, false), { projection: { _id: 1 } });
    if (hit) {
      const err = new Error(\`Cannot delete \${modelName}: referenced by active \${edge.childModel} record(s)\`) as Error & { status: number; code: string };
      err.status = 409;
      err.code = "RESTRICTED_DELETE";
      throw err;
    }
  }
}

async function applySetNullForEdge(db: Db, edge: ReverseRefEdge, parentIds: string[]): Promise<void> {
  if (parentIds.length === 0) return;
  const col = db.collection(edge.childCollection);
  const baseFilter = { _deletingCascadeId: { $exists: false } };
  if (edge.kind === "scalar") {
    await col.updateMany({ ...baseFilter, [edge.path]: { $in: parentIds } }, { $set: { [edge.path]: null, updatedAt: new Date() } });
  } else if (edge.kind === "primitiveArray") {
    await col.updateMany(
      { ...baseFilter, [edge.path]: { $in: parentIds } },
      { $pull: { [edge.path]: { $in: parentIds } } as any, $set: { updatedAt: new Date() } }
    );
  } else if (edge.kind === "objectArray" && edge.itemProp) {
    await col.updateMany(
      { ...baseFilter, [\`\${edge.path}.\${edge.itemProp}\`]: { $in: parentIds } },
      { $set: { [\`\${edge.path}.$[elem].\${edge.itemProp}\`]: null, updatedAt: new Date() } },
      { arrayFilters: [{ [\`elem.\${edge.itemProp}\`]: { $in: parentIds } }] }
    );
  }
}

export async function deleteUnreferencedAssets(
  db: Db,
  candidateAssetIds: string[],
  metas: any[],
  deleteAsset?: (assetId: string) => Promise<boolean>
): Promise<number> {
  const uniqueIds = Array.from(new Set(candidateAssetIds.map((id) => id.trim()).filter(Boolean)));
  if (uniqueIds.length === 0 || !deleteAsset) return 0;

  const stillReferenced = new Set<string>();
  for (const meta of metas) {
    const specs = extractAssetFieldSpecs(meta.fields);
    if (specs.length === 0) continue;
    const orClauses = specs.map((s) => ({
      [s.kind === "objectArray" ? \`\${s.path}.\${s.itemProp}\` : s.path]: { $in: uniqueIds },
    }));
    // Include soft-deleted records so recoverable assets are preserved
    const docs = await db
      .collection(meta.collectionName || meta.modelName.toLowerCase())
      .find({ _deletingCascadeId: { $exists: false }, $or: orClauses })
      .toArray();
    for (const doc of docs) {
      for (const id of collectAssetIdsFromDoc(doc, meta.fields)) {
        if (uniqueIds.includes(id)) stillReferenced.add(id);
      }
    }
  }

  let deleted = 0;
  for (const id of uniqueIds) {
    if (stillReferenced.has(id)) continue;
    try {
      const ok = await deleteAsset(id);
      if (ok) deleted++;
    } catch (err: any) {
      const msg = String(err?.message || "");
      if (!msg.includes("NoSuchKey") && !msg.includes("not found")) throw err;
    }
  }
  return deleted;
}

async function performHardCascadeGraph(
  db: Db,
  modelName: string,
  parentDocs: any[],
  reverseGraph: Map<string, ReverseRefEdge[]>,
  metaMap: Map<string, any>,
  visited: Set<string>,
  collectedAssets: string[]
): Promise<number> {
  if (parentDocs.length === 0) return 0;
  const meta = metaMap.get(modelName);
  const parentIds: string[] = [];
  for (const doc of parentDocs) {
    const id = normalizeDocId(doc);
    const key = \`\${modelName}:\${id}\`;
    if (!id || visited.has(key)) continue;
    visited.add(key);
    parentIds.push(id);
    if (meta) collectedAssets.push(...collectAssetIdsFromDoc(doc, meta.fields));
  }
  if (parentIds.length === 0) return 0;

  let totalDeleted = 0;
  for (const edge of reverseGraph.get(modelName) || []) {
    if (edge.onDelete === "setNull") {
      await applySetNullForEdge(db, edge, parentIds);
    } else if (edge.onDelete === "cascade") {
      const childMeta = metaMap.get(edge.childModel);
      const childDocs = await db
        .collection(edge.childCollection)
        .find(buildEdgeMatchQuery(edge, parentIds, childMeta, true))
        .toArray();
      if (childDocs.length > 0) {
        totalDeleted += await performHardCascadeGraph(db, edge.childModel, childDocs, reverseGraph, metaMap, visited, collectedAssets);
      }
    }
  }

  const col = db.collection(meta?.collectionName || modelName.toLowerCase());
  const objectIds = parentDocs.map((d) => d._id).filter(Boolean);
  if (objectIds.length > 0) {
    const res = await col.deleteMany({ _id: { $in: objectIds } });
    totalDeleted += res.deletedCount;
  }
  return totalDeleted;
}

async function performSoftCascadeGraph(
  db: Db,
  modelName: string,
  parentDocs: any[],
  cascadeGroupId: string,
  now: Date,
  reverseGraph: Map<string, ReverseRefEdge[]>,
  metaMap: Map<string, any>,
  visited: Set<string>
): Promise<number> {
  if (parentDocs.length === 0) return 0;
  const meta = metaMap.get(modelName);
  const parentIds: string[] = [];
  for (const doc of parentDocs) {
    const id = normalizeDocId(doc);
    const key = \`\${modelName}:\${id}\`;
    if (!id || visited.has(key)) continue;
    visited.add(key);
    parentIds.push(id);
  }
  if (parentIds.length === 0) return 0;

  const col = db.collection(meta?.collectionName || modelName.toLowerCase());
  const objectIds = parentDocs.map((d) => d._id).filter(Boolean);
  let totalSoftDeleted = 0;
  if (objectIds.length > 0) {
    const res = await col.updateMany(
      { _id: { $in: objectIds }, deletedAt: { $exists: false } },
      { $set: { deletedAt: now, updatedAt: now, _cascadeDeleteId: cascadeGroupId } }
    );
    totalSoftDeleted += res.modifiedCount;
  }

  for (const edge of reverseGraph.get(modelName) || []) {
    if (edge.onDelete !== "cascade") continue;
    const childMeta = metaMap.get(edge.childModel);
    if (childMeta?.options?.softDelete !== true) continue;
    const childDocs = await db
      .collection(edge.childCollection)
      .find(buildEdgeMatchQuery(edge, parentIds, childMeta, false))
      .toArray();
    if (childDocs.length > 0) {
      totalSoftDeleted += await performSoftCascadeGraph(db, edge.childModel, childDocs, cascadeGroupId, now, reverseGraph, metaMap, visited);
    }
  }
  return totalSoftDeleted;
}

export async function executeStandaloneCascadeDelete(
  db: Db,
  modelName: string,
  query: Record<string, any>,
  opts: {
    mode: "one" | "many";
    force?: boolean;
    asyncCascade?: boolean;
    metas: any[];
    hooksMap: Record<string, ModelHooksModule | undefined>;
    hookContext?: any;
    deleteAsset?: (assetId: string) => Promise<boolean>;
    enqueueCascade?: (cascadeId: string) => Promise<void>;
  }
): Promise<{ count: number; cascadeJobId?: string }> {
  const metaMap = new Map(opts.metas.map((m) => [m.modelName, m]));
  const meta = metaMap.get(modelName);
  if (!meta) throw new Error(\`Model metadata not found: \${modelName}\`);
  const col = db.collection(meta.collectionName || modelName.toLowerCase());

  const effectiveQuery = { ...query, _deletingCascadeId: { $exists: false } };
  const targetDocs = opts.mode === "one" ? await col.find(effectiveQuery).limit(1).toArray() : await col.find(effectiveQuery).toArray();
  if (targetDocs.length === 0) return { count: 0 };

  const reverseGraph = buildReverseRefGraph(opts.metas);
  const parentIds = targetDocs.map(normalizeDocId);
  const plainDocs = targetDocs.map(stripId);

  // 1. Synchronous restrict check BEFORE hooks, tombstones, or queue
  await assertNoRestrictViolations(db, modelName, parentIds, reverseGraph, metaMap);

  // 2. beforeDelete hook
  await runLifecycleHook(opts.hooksMap[modelName], "beforeDelete", plainDocs, opts.hookContext);

  const isSoftDelete = meta.options?.softDelete === true && opts.force !== true;
  const useAsync = !isSoftDelete && (opts.asyncCascade === true || meta.options?.asyncCascade === true);
  const cascadeGroupId = crypto.randomUUID();
  const now = new Date();

  if (useAsync && opts.enqueueCascade) {
    const objectIds = targetDocs.map((d) => d._id);
    await col.updateMany({ _id: { $in: objectIds } }, { $set: { _deletingCascadeId: cascadeGroupId, updatedAt: now } });
    await db.collection<StandaloneCascadeJobRecord>(CASCADE_JOBS_COLLECTION).insertOne({
      cascadeId: cascadeGroupId,
      rootModel: modelName,
      rootIds: parentIds,
      rootDocs: plainDocs,
      state: "queued",
      attempts: 0,
      afterDeleteExecuted: false,
      progress: 0,
      deletedCount: 0,
      deletedAssetsCount: 0,
      createdAt: now,
      updatedAt: now,
    });
    await opts.enqueueCascade(cascadeGroupId);
    return { count: targetDocs.length, cascadeJobId: cascadeGroupId };
  }

  const visited = new Set<string>();
  if (isSoftDelete) {
    await performSoftCascadeGraph(db, modelName, targetDocs, cascadeGroupId, now, reverseGraph, metaMap, visited);
  } else {
    const collectedAssets: string[] = [];
    await performHardCascadeGraph(db, modelName, targetDocs, reverseGraph, metaMap, visited, collectedAssets);
    await deleteUnreferencedAssets(db, collectedAssets, opts.metas, opts.deleteAsset);
  }

  await runLifecycleHook(opts.hooksMap[modelName], "afterDelete", plainDocs, opts.hookContext);
  return { count: targetDocs.length };
}

export async function processStandaloneCascadeJob(
  db: Db,
  cascadeId: string,
  opts: {
    metas: any[];
    hooksMap: Record<string, ModelHooksModule | undefined>;
    hookContext?: any;
    deleteAsset?: (assetId: string) => Promise<boolean>;
  }
): Promise<StandaloneCascadeJobRecord | null> {
  const jobsColl = db.collection<StandaloneCascadeJobRecord>(CASCADE_JOBS_COLLECTION);
  const job = await jobsColl.findOne({ cascadeId });
  if (!job) return null;
  if (job.state === "completed") return job;

  await jobsColl.updateOne({ cascadeId }, { $set: { state: "running", updatedAt: new Date() }, $inc: { attempts: 1 } });

  try {
    const metaMap = new Map(opts.metas.map((m) => [m.modelName, m]));
    const meta = metaMap.get(job.rootModel);
    if (!meta) throw new Error(\`Model metadata not found: \${job.rootModel}\`);
    const reverseGraph = buildReverseRefGraph(opts.metas);
    const col = db.collection(meta.collectionName || job.rootModel.toLowerCase());
    const markedRoots = await col.find({ _deletingCascadeId: cascadeId }).toArray();

    const collectedAssets: string[] = [];
    const visited = new Set<string>();
    let deletedCount = 0;

    if (markedRoots.length > 0) {
      deletedCount = await performHardCascadeGraph(db, job.rootModel, markedRoots, reverseGraph, metaMap, visited, collectedAssets);
    } else {
      for (const edge of reverseGraph.get(job.rootModel) || []) {
        if (edge.onDelete === "setNull") {
          await applySetNullForEdge(db, edge, job.rootIds);
        } else if (edge.onDelete === "cascade") {
          const childMeta = metaMap.get(edge.childModel);
          const childDocs = await db.collection(edge.childCollection).find(buildEdgeMatchQuery(edge, job.rootIds, childMeta, true)).toArray();
          if (childDocs.length > 0) {
            deletedCount += await performHardCascadeGraph(db, edge.childModel, childDocs, reverseGraph, metaMap, visited, collectedAssets);
          }
        }
      }
      for (const rootDoc of job.rootDocs || []) {
        collectedAssets.push(...collectAssetIdsFromDoc(rootDoc, meta.fields));
      }
    }

    const deletedAssetsCount = await deleteUnreferencedAssets(db, collectedAssets, opts.metas, opts.deleteAsset);

    const claimed = await jobsColl.findOneAndUpdate(
      { cascadeId, afterDeleteExecuted: { $ne: true } },
      { $set: { afterDeleteExecuted: true, updatedAt: new Date() } },
      { returnDocument: "before" }
    );
    if (claimed) {
      await runLifecycleHook(opts.hooksMap[job.rootModel], "afterDelete", job.rootDocs || [], opts.hookContext);
    }

    return await jobsColl.findOneAndUpdate(
      { cascadeId },
      { $set: { state: "completed", progress: 100, updatedAt: new Date() }, $inc: { deletedCount, deletedAssetsCount } },
      { returnDocument: "after" }
    );
  } catch (err: any) {
    await jobsColl.updateOne({ cascadeId }, { $set: { state: "failed", error: err?.message || "Cascade failed", updatedAt: new Date() } });
    throw err;
  }
}

export async function getStandaloneCascadeStatus(db: Db, cascadeId: string): Promise<StandaloneCascadeJobRecord | null> {
  return db.collection<StandaloneCascadeJobRecord>(CASCADE_JOBS_COLLECTION).findOne({ cascadeId });
}

async function performScopedRestoreGraph(
  db: Db,
  modelName: string,
  parentDocs: any[],
  reverseGraph: Map<string, ReverseRefEdge[]>,
  metaMap: Map<string, any>,
  visited: Set<string>,
  now: Date
): Promise<number> {
  if (parentDocs.length === 0) return 0;
  const meta = metaMap.get(modelName);
  const col = db.collection(meta?.collectionName || modelName.toLowerCase());
  const byGroup = new Map<string, string[]>();
  const objectIds: any[] = [];

  for (const doc of parentDocs) {
    const id = normalizeDocId(doc);
    const key = \`\${modelName}:\${id}\`;
    if (!id || visited.has(key)) continue;
    visited.add(key);
    objectIds.push(doc._id);
    if (typeof doc._cascadeDeleteId === "string" && doc._cascadeDeleteId) {
      const list = byGroup.get(doc._cascadeDeleteId) || [];
      list.push(id);
      byGroup.set(doc._cascadeDeleteId, list);
    }
  }

  let restored = 0;
  if (objectIds.length > 0) {
    const res = await col.updateMany(
      { _id: { $in: objectIds }, deletedAt: { $exists: true } },
      { $unset: { deletedAt: "", _cascadeDeleteId: "" }, $set: { updatedAt: now } }
    );
    restored += res.modifiedCount;
  }

  const edges = (reverseGraph.get(modelName) || []).filter((e) => e.onDelete === "cascade");
  for (const [groupId, parentIds] of byGroup.entries()) {
    for (const edge of edges) {
      const childMeta = metaMap.get(edge.childModel);
      if (childMeta?.options?.softDelete !== true) continue;
      const childDocs = await db
        .collection(edge.childCollection)
        .find({ ...buildEdgeMatchQuery(edge, parentIds, childMeta, true), deletedAt: { $exists: true }, _cascadeDeleteId: groupId })
        .toArray();
      if (childDocs.length > 0) {
        restored += await performScopedRestoreGraph(db, edge.childModel, childDocs, reverseGraph, metaMap, visited, now);
      }
    }
  }
  return restored;
}

export async function executeStandaloneCascadeRestore(
  db: Db,
  modelName: string,
  query: Record<string, any>,
  opts: {
    mode: "one" | "many";
    metas: any[];
    hooksMap: Record<string, ModelHooksModule | undefined>;
    hookContext?: any;
  }
): Promise<{ count: number; restoredCount: number }> {
  const metaMap = new Map(opts.metas.map((m) => [m.modelName, m]));
  const meta = metaMap.get(modelName);
  if (!meta) throw new Error(\`Model metadata not found: \${modelName}\`);
  const col = db.collection(meta.collectionName || modelName.toLowerCase());

  const restoreQuery = { ...query, deletedAt: { $exists: true }, _deletingCascadeId: { $exists: false } };
  const targetDocs = opts.mode === "one" ? await col.find(restoreQuery).limit(1).toArray() : await col.find(restoreQuery).toArray();
  if (targetDocs.length === 0) return { count: 0, restoredCount: 0 };

  const plainDocs = targetDocs.map(stripId);
  await runLifecycleHook(opts.hooksMap[modelName], "beforeRestore", plainDocs, opts.hookContext);

  const reverseGraph = buildReverseRefGraph(opts.metas);
  const restoredCount = await performScopedRestoreGraph(db, modelName, targetDocs, reverseGraph, metaMap, new Set(), new Date());

  await runLifecycleHook(opts.hooksMap[modelName], "afterRestore", plainDocs, opts.hookContext);
  return { count: targetDocs.length, restoredCount };
}
`;
