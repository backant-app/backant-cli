import { Command } from "commander";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline/promises";
import { addTargetOptions, resolveConnection } from "../utils/connection.js";
import { handleApiErrorResponse } from "../utils/api-client.js";

type Environment = "dev" | "staging" | "prod" | "test";
export type Options = {
  local?: boolean;
  env?: string;
  server?: string;
  url?: string;
  token?: string;
  json?: boolean;
};
type ApiResponse = { success?: boolean; data?: any; error?: string };

const environments: Environment[] = ["dev", "staging", "prod"];
const sensitiveName = /(password|passwd|secret|token|api.?key|authorization|cookie|email|phone|address|ssn|first.?name|last.?name)/i;

function isSensitiveField(name: string): boolean {
  const normalized = name.replace(/[^a-z0-9]/gi, "").toLowerCase();
  return sensitiveName.test(name) || ["fullname", "firstname", "lastname"].includes(normalized);
}

function projectServerId(): string | undefined {
  try {
    const snapshot = JSON.parse(fs.readFileSync(path.join(process.cwd(), ".bestudio", "snapshot.json"), "utf8"));
    return typeof snapshot.serverId === "string" ? snapshot.serverId : undefined;
  } catch {
    return undefined;
  }
}

export function context(options: Options) {
  const env = options.env || process.env.BESTUDIO_ENV || "dev";
  if (!environments.includes(env as Environment)) {
    throw new Error(`Invalid environment "${env}". Choose dev, staging, or prod.`);
  }
  const connection = resolveConnection(options);
  let serverId = options.server || projectServerId();
  if (!serverId) throw new Error("No server selected. Pass --server <id-or-name> or run from a project with .bestudio/snapshot.json.");
  return { env: env as Environment, apiUrl: connection.apiUrl, token: connection.accessToken, serverId };
}

export async function request<T = any>(ctx: ReturnType<typeof context>, pathname: string, init?: RequestInit): Promise<T> {
  const url = new URL(`${ctx.apiUrl}${pathname}`);
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      headers: {
        Authorization: `Bearer ${ctx.token}`,
        "Content-Type": "application/json",
        ...init?.headers,
      },
    });
  } catch (error: any) {
    throw new Error(`Network error: ${error?.message || "Failed to connect to BE Studio"}`);
  }
  let body: ApiResponse;
  try {
    body = (await response.json()) as ApiResponse;
  } catch {
    throw await handleApiErrorResponse({
      response,
      nonJson: true,
      apiUrl: ctx.apiUrl,
      accessToken: ctx.token,
      command: process.argv[2] || "data",
      method: (init?.method || "GET").toUpperCase(),
      endpointPath: pathname,
    });
  }
  if (!response.ok || body.success === false) {
    throw await handleApiErrorResponse({
      response,
      body,
      apiUrl: ctx.apiUrl,
      accessToken: ctx.token,
      command: process.argv[2] || "data",
      method: (init?.method || "GET").toUpperCase(),
      endpointPath: pathname,
      defaultMessage: `BE Studio request failed (HTTP ${response.status}).`,
    });
  }
  return body as T;
}

async function resolveServer(ctx: ReturnType<typeof context>): Promise<string> {
  // Server IDs in BE Studio are opaque strings; resolve a name via the existing authenticated server list.
  const looksLikeId = /^(server-|[0-9a-f]{8}-[0-9a-f-]{27,})/i.test(ctx.serverId);
  if (looksLikeId) return ctx.serverId;
  const response = await request<ApiResponse>(ctx, "/system/servers");
  const servers = Array.isArray(response.data) ? response.data : response.data?.servers;
  const found = Array.isArray(servers) ? servers.find((item: any) => item?.name === ctx.serverId || item?.id === ctx.serverId || item?._id === ctx.serverId) : undefined;
  if (!found) throw new Error(`Server "${ctx.serverId}" was not found in your accessible server list.`);
  const id = found.id || found._id;
  if (typeof id !== "string") throw new Error(`Server "${ctx.serverId}" did not include a usable ID.`);
  return id;
}

export async function withServer(options: Options) {
  const ctx = context(options);
  ctx.serverId = await resolveServer(ctx);
  return ctx;
}

export function queryString(ctx: { serverId: string; env: string }) {
  return `serverId=${encodeURIComponent(ctx.serverId)}&env=${encodeURIComponent(ctx.env)}`;
}

function safeSchema(schema: any) {
  const fields = Array.isArray(schema?.fields) ? schema.fields : [];
  return {
    modelName: schema?.modelName,
    fields: fields.map((field: any) => ({
      name: field.name,
      type: field.type,
      required: field.required === true || field.rules?.some((rule: any) => rule.type === "required") === true,
      ...(field.sensitive || field.private || field.writeOnly ? { sensitive: true } : {}),
    })),
  };
}

async function getSchema(ctx: ReturnType<typeof context>, model: string) {
  const result = await request<ApiResponse>(ctx, `/api/database-explorer/models/${encodeURIComponent(model)}/schema?${queryString(ctx)}`);
  if (!result.data) throw new Error(`Schema not found for model "${model}".`);
  return result.data;
}

function schemaSensitiveFields(schema: any): Set<string> {
  const fields = Array.isArray(schema?.fields) ? schema.fields : [];
  return new Set(fields.filter((f: any) => f.sensitive || f.private || f.writeOnly || isSensitiveField(String(f.name || ""))).map((f: any) => f.name));
}

export function redactDocument(value: any, schema?: any): any {
  const protectedFields = schemaSensitiveFields(schema);
  const visit = (item: any): any => {
    if (Array.isArray(item)) return item.map(visit);
    if (!item || typeof item !== "object") return item;
    const result: Record<string, any> = {};
    for (const [key, child] of Object.entries(item)) {
      result[key] = isSensitiveField(key) || protectedFields.has(key) ? "[REDACTED]" : visit(child);
    }
    return result;
  };
  return visit(value);
}

export function parseJsonOption(value: string | undefined, name: string): Record<string, any> | undefined {
  if (!value) return undefined;
  try {
    const parsed = JSON.parse(value);
    if (!parsed || Array.isArray(parsed) || typeof parsed !== "object") throw new Error();
    return parsed;
  } catch {
    throw new Error(`--${name} must be a valid JSON object.`);
  }
}

export function parseSort(value?: string): Array<{ field: string; direction: "asc" | "desc" }> | undefined {
  if (!value) return undefined;
  return value.split(",").map((part) => {
    const [field, rawDirection = "asc"] = part.trim().split(":");
    const direction = rawDirection.toLowerCase();
    if (!field || (direction !== "asc" && direction !== "desc")) throw new Error("--sort syntax: field:asc,otherField:desc");
    return { field, direction };
  });
}

function scopedField(field: string): string {
  if (field === "_id" || field.startsWith("data.")) return field;
  return `data.${field}`;
}

export function scopedSort(sort?: Array<{ field: string; direction: "asc" | "desc" }>) {
  return sort?.map((item) => ({ ...item, field: scopedField(item.field) }));
}

export function scopedFilter(filter: Record<string, any>): Record<string, any> {
  const result: Record<string, any> = {};
  for (const [key, value] of Object.entries(filter)) {
    if (key.startsWith("$")) {
      result[key] = Array.isArray(value) ? value.map((v) => v && typeof v === "object" ? scopedFilter(v) : v) : (value && typeof value === "object" ? scopedFilter(value) : value);
    } else {
      if (["serverId", "env", "modelName"].includes(key) || ["data.serverId", "data.env", "data.modelName"].includes(key)) {
        throw new Error(`--filter cannot target reserved field "${key}".`);
      }
      result[scopedField(key)] = value && typeof value === "object" && !Array.isArray(value) ? scopedFilter(value) : value;
    }
  }
  return result;
}

async function queryDocuments(ctx: ReturnType<typeof context>, model: string, query: Record<string, any>) {
  const result = await request<ApiResponse>(ctx, "/api/database-explorer/collections/modelData/query", {
    method: "POST",
    body: JSON.stringify({ serverId: ctx.serverId, env: ctx.env, modelName: model, query }),
  });
  if (!result.data) throw new Error("DB Explorer query returned no data.");
  return result.data;
}

function output(value: any, json?: boolean) {
  if (json) console.log(JSON.stringify(value, null, 2));
  else console.log(value);
}

function printError(error: any) {
  console.error(`✖ ${error?.message || "Data exploration failed"}`);
  process.exitCode = 1;
}

async function inspectModels(options: Options) {
  try {
    const ctx = await withServer(options);
    const result = await request<ApiResponse>(ctx, `/api/database-explorer/models?${queryString(ctx)}`);
    const models = result.data?.models || [];
    if (options.json) output({ serverId: ctx.serverId, env: ctx.env, models }, true);
    else output(models.length ? `Models (${ctx.env}):\n${models.map((name: string) => `  ${name}`).join("\n")}` : `No models found in ${ctx.env}.`);
  } catch (error) { printError(error); }
}

async function inspectSchema(model: string, options: Options) {
  try {
    const ctx = await withServer(options);
    const schema = safeSchema(await getSchema(ctx, model));
    if (options.json) output(schema, true);
    else output(`${schema.modelName || model} schema (${ctx.env}):\n${schema.fields.map((field: any) => `  ${field.name}: ${field.type}${field.required ? " (required)" : ""}${field.sensitive ? " (sensitive)" : ""}`).join("\n")}`);
  } catch (error) { printError(error); }
}

async function dataList(model: string, options: Options & { page?: string; pageSize?: string; sort?: string; projection?: string }) {
  try {
    const ctx = await withServer(options);
    const page = Number(options.page || 1);
    const pageSize = Number(options.pageSize || 20);
    if (!Number.isInteger(page) || page < 1 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 1000) throw new Error("--page must be >= 1 and --page-size must be between 1 and 1000.");
    const schema = await getSchema(ctx, model);
    const projection = options.projection?.split(",").map((field) => scopedField(field.trim())).filter(Boolean);
    const data = await queryDocuments(ctx, model, { page, pageSize, sort: scopedSort(parseSort(options.sort)), projection });
    const docs = (data.documents || []).map((doc: any) => redactDocument(doc, schema));
    const result = { model, env: ctx.env, documents: docs, pagination: data.pagination };
    if (options.json) output(result, true);
    else output(`${model} (${ctx.env}) — ${data.pagination?.total ?? docs.length} record(s), page ${page}/${data.pagination?.totalPages ?? 1}\n${docs.map((doc: any) => `  Mongo _id: ${doc._id ?? "—"} | BE data.id: ${doc.data?.id ?? "—"}\n  ${JSON.stringify(doc.data ?? doc)}`).join("\n") || "  No records found."}`);
  } catch (error) { printError(error); }
}

async function dataGet(model: string, id: string, options: Options & { idType?: string }) {
  try {
    const ctx = await withServer(options);
    const schema = await getSchema(ctx, model);
    const isMongoId = /^[a-f\d]{24}$/i.test(id);
    const idType = options.idType || (isMongoId ? "auto" : "data");
    if (!["auto", "mongo", "data"].includes(idType)) throw new Error("--id-type must be auto, mongo, or data.");
    let mongoDoc: any;
    if (idType === "mongo" || (idType === "auto" && isMongoId)) {
      try {
        const response = await request<ApiResponse>(ctx, `/api/database-explorer/collections/modelData/${encodeURIComponent(id)}?${queryString(ctx)}`);
        const doc = response.data?.document;
        // The backend detail endpoint looks up by _id without applying server/env/model filters; never display an out-of-scope result.
        if (doc && doc._id && String(doc._id) === id && doc.modelName === model && doc.serverId === ctx.serverId && doc.env === ctx.env) mongoDoc = doc;
        else if (idType === "mongo") throw new Error(`MongoDB _id was not found for ${model} in the selected server/environment.`);
      } catch (error: any) {
        if (idType === "mongo" || !/not found/i.test(error?.message || "")) throw error;
      }
    }
    let logicalDoc: any;
    if (idType === "data" || idType === "auto") {
      const data = await queryDocuments(ctx, model, { filter: { "data.id": id }, page: 1, pageSize: 2 });
      const matches = data.documents || [];
      if (matches.length > 1) throw new Error("More than one record matched BE Studio data.id.");
      logicalDoc = matches[0];
    }
    if (mongoDoc && logicalDoc && String(mongoDoc._id) !== String(logicalDoc._id)) throw new Error("This value matches both MongoDB _id and BE Studio data.id. Specify --id-type mongo or --id-type data.");
    const doc = mongoDoc || logicalDoc;
    if (!doc) throw new Error(`No ${model} record matched that ID in ${ctx.env}.`);
    const safe = redactDocument(doc, schema);
    if (options.json) output({ model, env: ctx.env, idType: mongoDoc ? "mongo" : "data", document: safe }, true);
    else output(`${model} record (${ctx.env})\n  Mongo _id: ${safe._id ?? "—"}\n  BE data.id: ${safe.data?.id ?? "—"}\n${JSON.stringify(safe.data ?? safe, null, 2)}`);
  } catch (error) { printError(error); }
}

async function dataQuery(model: string, options: Options & { filter?: string; sort?: string; projection?: string; page?: string; pageSize?: string }) {
  try {
    const ctx = await withServer(options);
    const schema = await getSchema(ctx, model);
    const page = Number(options.page || 1);
    const pageSize = Number(options.pageSize || 20);
    if (!Number.isInteger(page) || page < 1 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 1000) throw new Error("--page must be >= 1 and --page-size must be between 1 and 1000.");
    const filter = parseJsonOption(options.filter, "filter");
    const projection = options.projection?.split(",").map((field) => scopedField(field.trim())).filter(Boolean);
    const data = await queryDocuments(ctx, model, { filter: filter ? scopedFilter(filter) : undefined, sort: scopedSort(parseSort(options.sort)), projection, page, pageSize });
    const result = { model, env: ctx.env, documents: (data.documents || []).map((doc: any) => redactDocument(doc, schema)), pagination: data.pagination };
    if (options.json) output(result, true);
    else output(`${model} query (${ctx.env}) — ${data.pagination?.total ?? result.documents.length} record(s)\n${result.documents.map((doc: any) => `  Mongo _id: ${doc._id ?? "—"} | BE data.id: ${doc.data?.id ?? "—"}\n  ${JSON.stringify(doc.data ?? doc)}`).join("\n") || "  No records found."}`);
  } catch (error) { printError(error); }
}

async function dataExport(
  options: Options & {
    out?: string;
    model?: string;
    pageSize?: string;
    includeSensitive?: boolean;
  }
) {
  try {
    const ctx = await withServer(options);
    const pageSize = Number(options.pageSize || 500);
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 1000) {
      throw new Error("--page-size must be between 1 and 1000.");
    }

    let modelNames: string[];
    if (options.model) {
      modelNames = [options.model];
    } else {
      const modelsResp = await request<ApiResponse>(
        ctx,
        `/api/database-explorer/models?${queryString(ctx)}`
      );
      modelNames = (modelsResp.data?.models || []).map((m: any) =>
        typeof m === "string" ? m : String(m?.name || "")
      ).filter(Boolean);
    }

    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    const outDir = path.resolve(
      options.out || `backant-export-${ctx.env}-${timestamp}`
    );
    fs.mkdirSync(outDir, { recursive: true });

    const exportedModels: Array<{
      name: string;
      count: number;
      file: string;
      redacted: boolean;
    }> = [];
    let totalRecords = 0;

    for (const model of modelNames) {
      const schema = options.includeSensitive ? undefined : await getSchema(ctx, model);
      const safeFileName = `${model.replace(/[^a-zA-Z0-9._-]/g, "_")}.ndjson`;
      const outPath = path.join(outDir, safeFileName);
      const lines: string[] = [];

      let page = 1;
      let totalPages = 1;
      do {
        const data = await queryDocuments(ctx, model, { page, pageSize });
        const docs = data.documents || [];
        for (const doc of docs) {
          const record = options.includeSensitive ? doc : redactDocument(doc, schema);
          lines.push(JSON.stringify(record));
        }
        totalPages = Number(data.pagination?.totalPages || 1);
        page++;
      } while (page <= totalPages);

      fs.writeFileSync(outPath, lines.length ? `${lines.join("\n")}\n` : "", "utf8");
      exportedModels.push({
        name: model,
        count: lines.length,
        file: safeFileName,
        redacted: !options.includeSensitive,
      });
      totalRecords += lines.length;
    }

    const manifest = {
      schemaVersion: 2,
      format: "ndjson",
      exportedAt: new Date().toISOString(),
      serverId: ctx.serverId,
      env: ctx.env,
      redacted: !options.includeSensitive,
      totalRecords,
      models: exportedModels,
    };
    const manifestPath = path.join(outDir, "manifest.json");
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");

    if (options.json) {
      output({ outDir, manifestPath, ...manifest }, true);
    } else {
      output(
        `✔ Exported ${totalRecords} record(s) across ${exportedModels.length} model(s) to ${outDir}\n` +
          exportedModels.map((m) => `  - ${m.name}: ${m.count} record(s) → ${m.file}`).join("\n")
      );
    }
  } catch (error) {
    printError(error);
  }
}

export async function exportModelDataForMcp(options: Options & { model?: string; filter?: string; sort?: string; page?: number; pageSize?: number }) {
  const ctx = await withServer(options);
  if (!options.model) {
    const modelsResp = await request<ApiResponse>(ctx, `/api/database-explorer/models?${queryString(ctx)}`);
    return { serverId: ctx.serverId, env: ctx.env, models: modelsResp.data?.models || [] };
  }
  const schema = await getSchema(ctx, options.model);
  const page = options.page ?? 1;
  const pageSize = Math.min(Math.max(options.pageSize ?? 20, 1), 100);
  const filter = parseJsonOption(options.filter, "filter");
  const data = await queryDocuments(ctx, options.model, {
    filter: filter ? scopedFilter(filter) : undefined,
    sort: scopedSort(parseSort(options.sort)),
    page,
    pageSize,
  });
  return {
    serverId: ctx.serverId,
    env: ctx.env,
    model: options.model,
    documents: (data.documents || []).map((doc: any) => redactDocument(doc, schema)),
    pagination: data.pagination,
  };
}

function sharedOptions(command: Command) {
  return addTargetOptions(
    command
      .option("--server <id-or-name>", "Target server ID or accessible server name")
      .option(
        "--env <environment>",
        "Environment on the selected target: dev, staging, or prod (default: BESTUDIO_ENV or dev)"
      )
      .option(
        "--token <token>",
        "Access token for this command; otherwise use saved target credentials"
      )
      .option("--json", "Print structured JSON output")
  );
}

export const dataExplorationCommand = new Command("inspect")
  .description("Inspect live models and data (read-only)")
  .addHelpText("after", `
Examples:
  backant inspect models --server my-server
  backant inspect schema User --server my-server --env dev
`);

sharedOptions(dataExplorationCommand.command("models").description("List live models"))
  .action(inspectModels);

sharedOptions(dataExplorationCommand.command("schema <model>").description("Show a live model schema"))
  .action(inspectSchema);

const dataCommand = new Command("data")
  .description("Read live model records (read-only)")
  .addHelpText("after", `
Examples:
  backant data list User --server my-server --env dev
  backant data query User --filter '{"active":true}' --server my-server
`);
const listCommand = sharedOptions(dataCommand.command("list <model>").description("List model records"));
listCommand.option("--page <number>", "Page number", "1").option("--page-size <number>", "Records per page (max 1000)", "20").option("--sort <field:direction,...>", "Sort fields, for example createdAt:desc").option("--projection <fields>", "Comma-separated fields to include").action(dataList);
const getCommand = sharedOptions(dataCommand.command("get <model> <id>").description("Get a record by MongoDB _id or BE Studio data.id"));
getCommand.option("--id-type <type>", "ID interpretation: auto, mongo, or data", "auto").action(dataGet);
const queryCommand = sharedOptions(dataCommand.command("query <model>").description("Query model records"));
queryCommand.option("--filter <json>", "Mongo-style JSON filter").option("--sort <field:direction,...>", "Sort fields, for example createdAt:desc").option("--projection <fields>", "Comma-separated fields to include").option("--page <number>", "Page number", "1").option("--page-size <number>", "Records per page (max 1000)", "20").action(dataQuery);
const exportCommand = sharedOptions(dataCommand.command("export").description("Export live model records to NDJSON + manifest.json"));
exportCommand
  .option("--model <name>", "Export a single model (defaults to all models)")
  .option("--out <dir>", "Output directory for NDJSON files and manifest.json")
  .option("--page-size <number>", "Batch size per request (max 1000)", "500")
  .option("--include-sensitive", "Include sensitive fields without redaction (for full backups)", false)
  .action(dataExport);

type DataTransferOptions = Options & {
  from?: string;
  to?: string;
  models?: string;
  excludeModels?: string;
  where?: string;
  includeRelated?: boolean;
  allModels?: boolean;
  assets?: string | boolean;
  allAssets?: boolean;
  noAssets?: boolean;
  mode?: string;
  anonymize?: boolean;
  anonymizeFields?: string;
  users?: string;
  mapUser?: string[];
  autoMapUsers?: boolean;
  dryRun?: boolean;
  async?: boolean;
  approvalToken?: string;
};

async function postSyncOrClone(
  ctx: ReturnType<typeof context>,
  endpoint: string,
  payload: Record<string, unknown>
): Promise<{
  approvalRequired?: boolean;
  approvalChallenge?: {
    token: string;
    expiresAt: string;
    riskLevel: string;
    summary: string;
    reasons: string[];
  };
  error?: string;
  data?: any;
}> {
  const response = await fetch(`${ctx.apiUrl}${endpoint}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${ctx.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  let body: any;
  try {
    body = await response.json();
  } catch {
    throw await handleApiErrorResponse({
      response,
      nonJson: true,
      apiUrl: ctx.apiUrl,
      accessToken: ctx.token,
      command: process.argv[2] || "data",
      method: "POST",
      endpointPath: endpoint,
    });
  }

  if (response.status === 409 && body?.code === "APPROVAL_REQUIRED") {
    return {
      approvalRequired: true,
      approvalChallenge: body.approvalChallenge,
      error: body.error,
    };
  }

  if (!response.ok || body?.success === false) {
    throw await handleApiErrorResponse({
      response,
      body,
      apiUrl: ctx.apiUrl,
      accessToken: ctx.token,
      command: process.argv[2] || "data",
      method: "POST",
      endpointPath: endpoint,
      defaultMessage: `BE Studio request failed (HTTP ${response.status}).`,
    });
  }

  return { data: body.data };
}

async function pollCloneJob(
  ctx: ReturnType<typeof context>,
  jobId: string,
  jsonMode?: boolean
): Promise<any> {
  while (true) {
    const res = await request<ApiResponse>(
      ctx,
      `/system/snapshot/clone-jobs/${encodeURIComponent(jobId)}?serverId=${encodeURIComponent(ctx.serverId)}`
    );
    const job = res.data;
    if (job.status === "completed") {
      return job.result;
    }
    if (job.status === "failed") {
      throw new Error(job.error || "Clone job failed");
    }
    if (!jsonMode) {
      const p = job.progress || {};
      console.log(
        `  [${job.status}] phase=${p.phase || "running"} models=${p.processedModels ?? 0}/${p.totalModels ?? 0} records=${p.processedRecords ?? 0} assets=${p.copiedAssets ?? 0}`
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

export function parseWhereOption(raw?: string): Record<string, unknown> | undefined {
  if (!raw) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err: any) {
    throw new Error(`Invalid --where JSON: ${err?.message || "parse error"}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("--where must be a JSON object (e.g. '{\"workspaceId\":\"ws_1\"}').");
  }
  return parsed as Record<string, unknown>;
}

function printTransferResult(data: any) {
  const prefix = data.dryRun ? "[dry-run] " : "";
  console.log(
    `${prefix}Synced ${data.fromEnv} -> ${data.toEnv} (mode: ${data.mode}, users: ${data.usersMode || "preserve"}, anonymize: ${data.anonymizeEnabled ? `on (${data.anonymizedFieldsCount ?? 0} fields)` : "off"})`
  );
  for (const m of data.models || []) {
    console.log(
      `  Model ${m.modelName}: source=${m.sourceCount} inserted=${m.inserted} updated=${m.updated} skipped=${m.skipped} deleted=${m.deleted}`
    );
  }
  if (data.users) {
    const mappedCount = Object.keys(data.users.mappedUserIds || {}).length;
    if (data.users.mode !== "preserve" || mappedCount > 0) {
      console.log(
        `  Users (${data.users.mode}): source=${data.users.sourceCount} inserted=${data.users.inserted} updated=${data.users.updated} skipped=${data.users.skipped} mappedIds=${mappedCount}`
      );
    }
  }
  const a = data.assets || {};
  console.log(
    `  Assets: requested=${a.requested ?? 0} copied=${a.copied ?? 0} reused=${a.reused ?? 0} missing=${(a.missing || []).length}`
  );
  if (Array.isArray(a.missing) && a.missing.length > 0) {
    console.log(`  Missing source assets: ${a.missing.join(", ")}`);
  }
  if (data.policy?.decision === "approval_required" && data.dryRun) {
    console.log(
      `  Policy notice: Execution will require explicit approval (${(data.policy.reasons || []).join("; ")})`
    );
  }
}

async function runDataTransfer(options: DataTransferOptions, isClonePreset: boolean) {
  const fromEnv = (options.from || (isClonePreset ? "prod" : "dev")).trim();
  const toEnv = (options.to || (isClonePreset ? "dev" : "")).trim();
  if (!toEnv) {
    throw new Error("--to <env> is required (e.g. --from dev --to prod).");
  }
  if (!["dev", "staging", "prod"].includes(fromEnv) || !["dev", "staging", "prod"].includes(toEnv)) {
    throw new Error("--from and --to must be one of: dev, staging, prod.");
  }
  if (fromEnv === toEnv) {
    throw new Error("--from and --to must be different environments.");
  }

  const ctx = await withServer({ ...options, env: fromEnv });
  const models = options.models
    ? options.models.split(",").map((s) => s.trim()).filter(Boolean)
    : undefined;
  const excludeModels = options.excludeModels
    ? options.excludeModels.split(",").map((s) => s.trim()).filter(Boolean)
    : undefined;
  const copyAssets = options.assets !== false && !options.noAssets;
  const assetIds =
    typeof options.assets === "string"
      ? options.assets.split(",").map((s) => s.trim()).filter(Boolean)
      : undefined;
  const where = parseWhereOption(options.where);

  if (!isClonePreset && !models?.length && !options.allModels && !assetIds?.length && !options.allAssets) {
    throw new Error(
      "Specify --models <ModelA,ModelB>, --all-models, --assets <id1,id2>, or --all-assets."
    );
  }

  const anonymizeFields = options.anonymizeFields
    ? options.anonymizeFields.split(",").map((s) => s.trim()).filter(Boolean)
    : undefined;
  const anonymizeSetting =
    options.anonymize === undefined && !anonymizeFields?.length
      ? isClonePreset
        ? true
        : false
      : anonymizeFields?.length
        ? { enabled: options.anonymize !== false, fields: anonymizeFields }
        : Boolean(options.anonymize);

  const userIdMap: Record<string, string> = {};
  for (const raw of options.mapUser || []) {
    for (const pair of raw.split(",").map((s) => s.trim()).filter(Boolean)) {
      const eqIdx = pair.indexOf("=");
      if (eqIdx <= 0 || eqIdx === pair.length - 1) {
        throw new Error(`Invalid --map-user entry "${pair}". Use <sourceUserId>=<targetUserId>.`);
      }
      userIdMap[pair.slice(0, eqIdx).trim()] = pair.slice(eqIdx + 1).trim();
    }
  }

  const payload: Record<string, unknown> = {
    serverId: ctx.serverId,
    fromEnv,
    toEnv,
    ...(models?.length ? { models } : {}),
    ...(excludeModels?.length ? { excludeModels } : {}),
    ...(where ? { where } : {}),
    ...(options.includeRelated ? { includeRelated: true } : {}),
    ...(isClonePreset ? { allModels: !models?.length, includeAllAssets: copyAssets } : {}),
    ...(options.allModels ? { allModels: true } : {}),
    ...(assetIds?.length ? { assetIds } : {}),
    ...(options.allAssets ? { includeAllAssets: true } : {}),
    includeReferencedAssets: copyAssets,
    mode: options.mode || (isClonePreset ? "replace" : "upsert"),
    anonymize: anonymizeSetting,
    usersMode: options.users || "preserve",
    ...(Object.keys(userIdMap).length > 0 ? { userIdMap } : {}),
    ...(options.autoMapUsers !== undefined
      ? { autoMapUsers: options.autoMapUsers }
      : isClonePreset
        ? { autoMapUsers: true }
        : {}),
    dryRun: Boolean(options.dryRun),
    async: Boolean(options.async),
    ...(options.approvalToken ? { approvalToken: options.approvalToken } : {}),
  };

  const endpoint = isClonePreset ? "/system/snapshot/clone-env" : "/system/snapshot/sync-data";
  let res = await postSyncOrClone(ctx, endpoint, payload);

  if (res.approvalRequired && res.approvalChallenge) {
    const ch = res.approvalChallenge;
    if (process.stdin.isTTY && process.stdout.isTTY && !options.json) {
      console.log(`\n[Policy: Approval Required (${ch.riskLevel.toUpperCase()})]`);
      console.log(`  Summary: ${ch.summary}`);
      for (const r of ch.reasons || []) {
        console.log(`  Reason : ${r}`);
      }
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      try {
        const answer = await rl.question("Proceed with this operation? [y/N]: ");
        if (!["y", "yes"].includes(answer.trim().toLowerCase())) {
          console.log("Aborted.");
          process.exitCode = 1;
          return;
        }
      } finally {
        rl.close();
      }
      res = await postSyncOrClone(ctx, endpoint, {
        ...payload,
        approvalToken: ch.token,
      });
    } else {
      if (options.json) {
        console.log(
          JSON.stringify(
            {
              success: false,
              code: "APPROVAL_REQUIRED",
              error: res.error,
              approvalChallenge: ch,
            },
            null,
            2
          )
        );
      } else {
        console.error(
          `Approval required (${ch.riskLevel}): ${res.error}\nRe-run with --approval-token "${ch.token}" after confirming with the user.`
        );
      }
      process.exitCode = 3;
      return;
    }
  }

  let data = res.data || {};
  if (data.async && data.jobId) {
    if (!options.json) {
      console.log(`Started clone job ${data.jobId}...`);
    }
    data = await pollCloneJob(ctx, data.jobId, options.json);
  }

  if (options.json) {
    console.log(JSON.stringify(data, null, 2));
    return;
  }

  printTransferResult(data);
}

async function dataSync(options: DataTransferOptions) {
  await runDataTransfer(options, false);
}

async function dataClone(options: DataTransferOptions) {
  await runDataTransfer(options, true);
}

const syncCommand = addTargetOptions(
  dataCommand
    .command("sync")
    .description("Sync selected model records and referenced assets between environments (e.g. dev -> prod)")
    .option("--server <id-or-name>", "Target server ID or accessible server name")
    .option("--token <token>", "Access token override")
    .option("--json", "Print structured JSON output")
    .option("--from <env>", "Source environment: dev, staging, or prod", "dev")
    .option("--to <env>", "Target environment: dev, staging, or prod")
    .option("--models <names>", "Comma-separated model names to sync (e.g. TopicLesson,Course)")
    .option("--exclude-models <names>", "Comma-separated model names to exclude")
    .option("--where <json>", "JSON filter on model data fields (e.g. '{\"workspaceId\":\"ws_1\"}')")
    .option("--include-related", "Traverse model ref relations to include related records", false)
    .option("--all-models", "Sync all models from the source environment", false)
    .option("--assets <ids>", "Comma-separated asset IDs to sync")
    .option("--all-assets", "Sync all active assets from the source environment", false)
    .option("--no-assets", "Do not automatically copy asset-* IDs referenced in synced records")
    .option("--mode <mode>", "Conflict mode: upsert, insert_missing, or replace", "upsert")
    .option("--anonymize", "Deterministically anonymize PII fields (email, phone, fullName, ip, etc.)")
    .option("--anonymize-fields <fields>", "Comma-separated custom PII field names to anonymize")
    .option("--users <mode>", "applicationUsers handling: preserve, anonymize, or sync", "preserve")
    .option("--map-user <mapping>", "Remap user IDs (<fromUserId>=<toUserId>, repeatable)", (v, acc: string[] = []) => [...acc, v], [])
    .option("--auto-map-users", "Automatically remap matching-email applicationUsers IDs", false)
    .option("--dry-run", "Preview counts without writing to the target environment", false)
    .option("--async", "Run as a background job and poll progress", false)
    .option("--approval-token <token>", "Signed backend approval challenge token")
);
syncCommand.action(dataSync);

const cloneCommand = addTargetOptions(
  dataCommand
    .command("clone")
    .description("Clone data & assets between environments with safe defaults (default: prod -> dev)")
    .option("--server <id-or-name>", "Target server ID or accessible server name")
    .option("--token <token>", "Access token override")
    .option("--json", "Print structured JSON output")
    .option("--from <env>", "Source environment: dev, staging, or prod", "prod")
    .option("--to <env>", "Target environment: dev, staging, or prod", "dev")
    .option("--models <names>", "Comma-separated model names to clone (default: all models)")
    .option("--exclude-models <names>", "Comma-separated model names to exclude")
    .option("--where <json>", "JSON filter on model data fields (e.g. '{\"workspaceId\":\"ws_1\"}')")
    .option("--include-related", "Traverse model ref relations to include related records", false)
    .option("--no-assets", "Do not copy assets during clone")
    .option("--mode <mode>", "Conflict mode: replace, upsert, or insert_missing", "replace")
    .option("--no-anonymize", "Disable PII anonymization (triggers backend approval policy)")
    .option("--anonymize-fields <fields>", "Comma-separated custom PII field names to anonymize")
    .option("--users <mode>", "applicationUsers handling: preserve, anonymize, or sync", "preserve")
    .option("--map-user <mapping>", "Remap user IDs (<fromUserId>=<toUserId>, repeatable)", (v, acc: string[] = []) => [...acc, v], [])
    .option("--no-auto-map-users", "Disable automatic email-based applicationUsers ID remapping")
    .option("--dry-run", "Preview counts and policy checks without writing to target", false)
    .option("--async", "Run as a background job and poll progress", false)
    .option("--approval-token <token>", "Signed backend approval challenge token")
);
cloneCommand.action(dataClone);

// Register as a sibling command: `backant data ...`.
export const liveDataCommand = dataCommand;
