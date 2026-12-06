import type { ModelDefinition } from "../../utils/model-scanner.js";
import type { GeneratedFile } from "../types.js";

function mapFieldTypeToZod(type: string, isRequired: boolean): string {
  let base: string;
  switch (type) {
    case "string":
    case "objectId":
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

function emitModelFile(model: ModelDefinition): GeneratedFile {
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

  const content = `import { z } from "zod";
import type { Db } from "mongodb";
import { createModelRepo, type ModelRepo } from "../lib/model-repo.js";

export const ${model.modelName}Schema = z
  .object({
    id: z.string().optional(),
${fieldsLines.join("\n")}
  })
  .passthrough();

export type ${model.modelName}Input = z.infer<typeof ${model.modelName}Schema>;

export const ${model.modelName}Indexes: Array<{ fields: string[]; unique: boolean }> = ${JSON.stringify(indexes, null, 2)};

export function create${model.modelName}Repo(db: Db): ModelRepo<${model.modelName}Input> {
  return createModelRepo<${model.modelName}Input>(
    db,
    ${JSON.stringify(model.modelName.toLowerCase())},
    ${model.modelName}Schema,
    ${model.modelName}Indexes
  );
}
`;

  return {
    path: `src/models/${model.modelName}.ts`,
    content,
  };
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

export interface ModelRepo<T extends Record<string, any> = Record<string, any>> {
  validate(data: unknown): { valid: boolean; errors?: Array<{ field: string; message: string }> };
  ensureIndexes(): Promise<void>;
  find(query?: Record<string, any>, options?: { sort?: Record<string, 1 | -1>; limit?: number; skip?: number; projection?: Record<string, 0 | 1> }): Promise<T[]>;
  findOne(query: Record<string, any>, options?: { projection?: Record<string, 0 | 1> }): Promise<T | null>;
  findOneById(id: string): Promise<T | null>;
  count(query?: Record<string, any>): Promise<number>;
  create(data: Record<string, any>): Promise<ModelWriteResult<T>>;
  createMany(items: Array<Record<string, any>>): Promise<ModelWriteResult<T[]>>;
  updateOne(query: Record<string, any>, update: Record<string, any>): Promise<ModelWriteResult<T>>;
  updateMany(query: Record<string, any>, update: Record<string, any>): Promise<ModelWriteResult<void>>;
  delete(query: Record<string, any>): Promise<ModelWriteResult<void>>;
  deleteOne(query: Record<string, any>): Promise<ModelWriteResult<void>>;
  deleteMany(query: Record<string, any>): Promise<ModelWriteResult<void>>;
}

function stripMongoId<T>(doc: any): T {
  if (!doc) return doc;
  const { _id, ...rest } = doc;
  return { ...rest, id: rest.id ?? String(_id) } as T;
}

export function createModelRepo<T extends Record<string, any>>(
  db: Db,
  collectionName: string,
  schema: ZodTypeAny,
  indexes: Array<{ fields: string[]; unique: boolean }> = []
): ModelRepo<T> {
  const col: Collection<Document> = db.collection(collectionName);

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
      const findOpts: FindOptions = {
        limit: Math.min(options.limit ?? 500, 500),
        ...(options.skip ? { skip: options.skip } : {}),
        ...(options.sort ? { sort: options.sort } : {}),
        ...(options.projection ? { projection: options.projection } : {}),
      };
      const docs = await col.find(query as Filter<Document>, findOpts).toArray();
      return docs.map((d) => stripMongoId<T>(d));
    },
    async findOne(query, options = {}) {
      const doc = await col.findOne(
        query as Filter<Document>,
        options.projection ? { projection: options.projection } : undefined
      );
      return doc ? stripMongoId<T>(doc) : null;
    },
    async findOneById(id) {
      const doc = await col.findOne({ id } as Filter<Document>);
      return doc ? stripMongoId<T>(doc) : null;
    },
    async count(query = {}) {
      return col.countDocuments(query as Filter<Document>);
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
      const now = new Date();
      const doc = {
        ...data,
        id: typeof data.id === "string" && data.id ? data.id : crypto.randomUUID(),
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
      const now = new Date();
      const hasOperator = Object.keys(update).some((k) => k.startsWith("$"));
      const updateDoc: UpdateFilter<Document> = hasOperator
        ? { ...update, $set: { ...(update.$set || {}), updatedAt: now } }
        : { $set: { ...update, updatedAt: now } };
      const res = await col.findOneAndUpdate(
        query as Filter<Document>,
        updateDoc,
        { returnDocument: "after" }
      );
      if (!res) return { success: false, error: "Record not found", count: 0 };
      return { success: true, data: stripMongoId<T>(res), count: 1 };
    },
    async updateMany(query, update) {
      const now = new Date();
      const hasOperator = Object.keys(update).some((k) => k.startsWith("$"));
      const updateDoc: UpdateFilter<Document> = hasOperator
        ? { ...update, $set: { ...(update.$set || {}), updatedAt: now } }
        : { $set: { ...update, updatedAt: now } };
      const res = await col.updateMany(query as Filter<Document>, updateDoc);
      return { success: true, count: res.modifiedCount };
    },
    async delete(query) {
      return this.deleteOne(query);
    },
    async deleteOne(query) {
      const res = await col.deleteOne(query as Filter<Document>);
      if (res.deletedCount === 0) return { success: false, error: "Record not found", count: 0 };
      return { success: true, count: res.deletedCount };
    },
    async deleteMany(query) {
      const res = await col.deleteMany(query as Filter<Document>);
      return { success: true, count: res.deletedCount };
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
      async delete(query) {
        const { query: q } = enforcer.enforceModelAccess(modelName, "delete", query, undefined, authContext);
        return repo.delete(q);
      },
      async deleteOne(query) {
        const { query: q } = enforcer.enforceModelAccess(modelName, "delete", query, undefined, authContext);
        return repo.deleteOne(q);
      },
      async deleteMany(query) {
        const { query: q } = enforcer.enforceModelAccess(modelName, "delete", query, undefined, authContext);
        return repo.deleteMany(q);
      },
    };
  }
  return scoped;
}
`,
  });

  for (const model of sorted) {
    files.push(emitModelFile(model));
  }

  const imports = sorted
    .map((m) => `import { create${m.modelName}Repo } from "./${m.modelName}.js";`)
    .join("\n");
  const entries = sorted
    .map((m) => `    ${m.modelName}: create${m.modelName}Repo(db),`)
    .join("\n");

  files.push({
    path: "src/models/index.ts",
    content: `import type { Db } from "mongodb";
${imports}

export function createModels(db: Db) {
  return {
${entries}
  };
}

export async function ensureAllModelIndexes(models: Record<string, { ensureIndexes?: () => Promise<void> }>) {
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
