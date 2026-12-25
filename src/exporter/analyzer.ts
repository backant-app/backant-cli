import type { StudioSnapshot } from "../commands/snapshot.js";
import type { ExportArchitecture, ExportDiagnostic, ProjectAnalysis } from "./types.js";

export function sanitizePackageName(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || "backant-standalone";
}

function extractSecretKeysFromCode(code: string, target: Set<string>): void {
  const dotRegex = /\bctx\.secrets\.([A-Z0-9_]+)\b/g;
  let m: RegExpExecArray | null;
  while ((m = dotRegex.exec(code)) !== null) {
    target.add(m[1]);
  }
  const bracketRegex = /\bctx\.secrets\[\s*['"]([A-Z0-9_]+)['"]\s*\]/g;
  while ((m = bracketRegex.exec(code)) !== null) {
    target.add(m[1]);
  }
  const dollarRegex = /\$secret:([A-Z0-9_]+)/g;
  while ((m = dollarRegex.exec(code)) !== null) {
    target.add(m[1]);
  }
}

function collectFlowNodeTypes(nodes: Record<string, any> | undefined, out: Set<string>): void {
  if (!nodes || typeof nodes !== "object") return;
  for (const key of Object.keys(nodes).sort()) {
    const node = nodes[key];
    if (!node || typeof node !== "object") continue;
    if (typeof node.type === "string") {
      out.add(node.type);
    }
    if (node.body && typeof node.body === "object") {
      collectFlowNodeTypes(node.body.nodes, out);
    }
    if (node.subgraph && typeof node.subgraph === "object") {
      collectFlowNodeTypes(node.subgraph.nodes, out);
    }
    if (Array.isArray(node.branches)) {
      for (const branch of node.branches) {
        if (branch && typeof branch === "object") {
          collectFlowNodeTypes(branch.nodes, out);
        }
      }
    } else if (node.branches && typeof node.branches === "object") {
      for (const bKey of Object.keys(node.branches).sort()) {
        const branch = node.branches[bKey];
        if (branch && typeof branch === "object") {
          collectFlowNodeTypes(branch.nodes, out);
        }
      }
    }
  }
}

function collectFlowActionCodes(nodes: Record<string, any> | undefined, out: string[]): void {
  if (!nodes || typeof nodes !== "object") return;
  for (const key of Object.keys(nodes).sort()) {
    const node = nodes[key];
    if (!node || typeof node !== "object") continue;
    if (node.type === "action" && typeof node.code === "string") {
      out.push(node.code);
    }
    if (node.body && typeof node.body === "object") {
      collectFlowActionCodes(node.body.nodes, out);
    }
    if (node.subgraph && typeof node.subgraph === "object") {
      collectFlowActionCodes(node.subgraph.nodes, out);
    }
    if (Array.isArray(node.branches)) {
      for (const branch of node.branches) {
        if (branch && typeof branch === "object") {
          collectFlowActionCodes(branch.nodes, out);
        }
      }
    } else if (node.branches && typeof node.branches === "object") {
      for (const bKey of Object.keys(node.branches).sort()) {
        const branch = node.branches[bKey];
        if (branch && typeof branch === "object") {
          collectFlowActionCodes(branch.nodes, out);
        }
      }
    }
  }
}

function nodeUsesInputMapping(nodes: Record<string, any> | undefined): boolean {
  if (!nodes || typeof nodes !== "object") return false;
  for (const node of Object.values(nodes)) {
    if (!node || typeof node !== "object") continue;
    if (node.inputMapping && Object.keys(node.inputMapping).length > 0) return true;
    if (node.body?.nodes && nodeUsesInputMapping(node.body.nodes)) return true;
    if (node.subgraph?.nodes && nodeUsesInputMapping(node.subgraph.nodes)) return true;
    if (node.branches && typeof node.branches === "object") {
      for (const b of Object.values(node.branches) as any[]) {
        if (b?.nodes && nodeUsesInputMapping(b.nodes)) return true;
      }
    }
  }
  return false;
}

export function analyzeSnapshot(snapshot: StudioSnapshot): ProjectAnalysis {
  const blockers: ExportDiagnostic[] = [];
  const warnings: ExportDiagnostic[] = [];
  const secretKeys = new Set<string>();
  const flowNodeTypes = new Set<string>();

  const schemaVersion = snapshot.project.schemaVersion ?? 1;
  if (schemaVersion !== 2) {
    blockers.push({
      code: "UNSUPPORTED_SCHEMA_VERSION",
      path: "backant.config.json",
      message: `Project schemaVersion is ${schemaVersion}. Run \`backant migrate\` to upgrade to Contract v2 (schemaVersion: 2) before exporting.`,
    });
  }

  const usesApplicationAuth = Boolean(
    snapshot.applicationAuth &&
      typeof snapshot.applicationAuth === "object" &&
      Object.keys(snapshot.applicationAuth).length > 0 &&
      (snapshot.applicationAuth as any).enabled !== false
  );

  const allCodeEntries: Array<{ path: string; code: string }> = [];

  for (const action of snapshot.actions || []) {
    allCodeEntries.push({ path: action.file.entry, code: action.code });
    if (action.configCode) {
      allCodeEntries.push({ path: `${action.file.entry}#config`, code: action.configCode });
    }
  }
  for (const job of snapshot.jobs || []) {
    allCodeEntries.push({ path: job.file.entry, code: job.code });
  }
  for (const flowDef of snapshot.flows || []) {
    if (flowDef.flow?.onUncertainAiCall === "stop") {
      blockers.push({
        code: "FLOW_AI_CALL_RULE_NOT_EXPORTABLE",
        path: flowDef.file.entry,
        message:
          'Exported code does not stop at an unanswered AI call yet. Remove onUncertainAiCall: "stop" from the flow before exporting.',
      });
    }
    if (flowDef.flow?.maxCostUsd !== undefined) {
      blockers.push({
        code: "FLOW_SPENDING_LIMIT_NOT_EXPORTABLE",
        path: flowDef.file.entry,
        message:
          "Exported code does not stop at a spending limit yet. Remove maxCostUsd from the flow before exporting.",
      });
    }
    const startRules = ["singleton", "concurrency"].filter((rule) => flowDef.flow?.[rule]);
    if (startRules.length > 0) {
      blockers.push({
        code: "FLOW_START_RULES_NOT_EXPORTABLE",
        path: flowDef.file.entry,
        message: `Exported code does not enforce ${startRules.join(" and ")} yet. Remove ${
          startRules.length > 1 ? "them" : "it"
        } from the flow before exporting.`,
      });
    }
    collectFlowNodeTypes(flowDef.flow?.nodes, flowNodeTypes);
    const flowCodes: string[] = [];
    collectFlowActionCodes(flowDef.flow?.nodes, flowCodes);
    for (const c of flowCodes) {
      allCodeEntries.push({ path: flowDef.file.entry, code: c });
    }
  }
  for (const libFile of snapshot.lib || []) {
    allCodeEntries.push({ path: libFile.path, code: libFile.content });
  }

  const svcCfg = (snapshot.services || {}) as Record<string, any>;
  let usesJobs = (snapshot.jobs?.length ?? 0) > 0;
  let usesAssets = Boolean((snapshot.assets as any)?.enabled);
  let usesPdf = Boolean(svcCfg.pdf?.enabled);
  let usesPdfParser = false;
  let usesArchive = false;
  let usesXml = false;
  let usesOffice = false;
  let usesMedia = Boolean(svcCfg.media?.enabled);
  let usesStt = Boolean(svcCfg.stt?.enabled);
  let usesLlm = Boolean(svcCfg.llm?.enabled);
  let usesAi = Boolean(svcCfg.ai?.enabled);
  let usesStreams = Boolean(svcCfg.streams?.enabled);
  let usesEmail = Boolean(svcCfg.email?.enabled);
  let usesTts = Boolean(svcCfg.tts?.enabled);
  let usesImage = Boolean(svcCfg.image?.enabled);
  let usesImageTransform = false;
  let usesCsv = Boolean(svcCfg.csv?.enabled);
  let usesJson = Boolean(svcCfg.json?.enabled);
  let usesAlignment = Boolean(svcCfg.alignment?.enabled);
  let usesVideo = Boolean(svcCfg.video?.enabled);
  let usesDynamicService = false;
  let referencesReqUser = false;

  for (const entry of allCodeEntries) {
    extractSecretKeysFromCode(entry.code, secretKeys);

    if (/\bctx\.jobs\./.test(entry.code)) usesJobs = true;
    if (/\bctx\.flows\./.test(entry.code)) {
      blockers.push({
        code: "CTX_FLOWS_NOT_EXPORTABLE",
        path: entry.path,
        message: "ctx.flows is not available in exported code yet.",
      });
    }
    if (/\bctx\.assets\./.test(entry.code)) usesAssets = true;
    if (/\bctx\.services\.pdf\.(render|export)\b/.test(entry.code)) usesPdf = true;
    if (/\bctx\.services\.pdf\.(parse|renderPage|merge|replacePages|deletePages|reorderPages)\b/.test(entry.code)) {
      usesPdfParser = true;
      usesAssets = true;
    }
    if (/\bctx\.services\.archive\b/.test(entry.code)) {
      usesArchive = true;
      usesAssets = true;
    }
    if (/\bctx\.services\.xml\b/.test(entry.code)) usesXml = true;
    if (/\bctx\.services\.office\b/.test(entry.code)) {
      usesOffice = true;
      usesAssets = true;
    }
    if (/\bctx\.services\.media\b/.test(entry.code)) {
      usesMedia = true;
      usesAssets = true;
    }
    if (/\bctx\.services\.stt\b/.test(entry.code)) usesStt = true;
    if (/\bctx\.services\.llm\b/.test(entry.code)) usesLlm = true;
    if (/\bctx\.services\.ai\b/.test(entry.code)) {
      usesAi = true;
      if (/\bctx\.services\.ai\.speech\b/.test(entry.code) || /\bassetId\b/.test(entry.code)) {
        usesAssets = true;
      }
    }
    if (/\bctx\.services\.streams\b/.test(entry.code) || /\bstreamChannel\s*:/.test(entry.code)) {
      usesStreams = true;
    }
    if (/\bctx\.services\.email\b/.test(entry.code)) usesEmail = true;
    if (/\bctx\.services\.tts\b/.test(entry.code)) usesTts = true;
    if (/\bctx\.services\.image\.generate\b/.test(entry.code)) usesImage = true;
    if (/\bctx\.services\.image\.(transform|probe)\b/.test(entry.code)) {
      usesImageTransform = true;
      usesAssets = true;
    }
    if (/\bctx\.services\.pdf\b/.test(entry.code) && /\b(saveAsAsset|files)\s*:/.test(entry.code)) {
      usesAssets = true;
    }
    if (/\bctx\.services\.csv\b/.test(entry.code)) usesCsv = true;
    if (/\bctx\.services\.json\b/.test(entry.code)) usesJson = true;
    if (/\bctx\.services\.alignment\b/.test(entry.code)) usesAlignment = true;
    if (/\bctx\.services\.video\b/.test(entry.code) || /video\.render\.canvas/.test(entry.code)) {
      usesVideo = true;
    }
    if (/\bctx\.services\.get\s*\(/.test(entry.code)) usesDynamicService = true;
    if (/\bctx\.req\.user\b/.test(entry.code)) referencesReqUser = true;
  }

  if (referencesReqUser && !usesApplicationAuth) {
    warnings.push({
      code: "AUTH_MIDDLEWARE_HEADER_BRIDGE",
      path: "src/lib/context.ts",
      message:
        "One or more handlers read ctx.req.user while applicationAuth is not configured. Wire your own authMiddleware into createApp() before exposing publicly.",
    });
  }

  for (const model of snapshot.models || []) {
    if (!model.hooksCode && model.hooks && Object.keys(model.hooks).length > 0) {
      warnings.push({
        code: "MODEL_HOOKS_MANUAL_REVIEW",
        path: model.filePath,
        message: `Model "${model.modelName}" defines legacy hooks; migrate to models/${model.modelName}/hooks.ts.`,
      });
    }
    if ((model.options as any)?.asyncCascade === true) {
      usesJobs = true;
    }
    const hasAssetField = (fields: any[]): boolean =>
      (fields || []).some(
        (f) =>
          f?.type === "asset" ||
          (f?.type === "array" && f?.items && hasAssetField([f.items])) ||
          (f?.type === "object" && Array.isArray(f?.schema) && hasAssetField(f.schema))
      );
    if (hasAssetField(model.fields || [])) {
      usesAssets = true;
    }
  }

  if (usesVideo) {
    usesJobs = true;
    usesAssets = true;
  }

  const hasInputMappings = (snapshot.flows || []).some(
    (f) =>
      nodeUsesInputMapping(f.flow?.nodes) ||
      Boolean(f.flow?.outputMapping && Object.keys(f.flow.outputMapping).length > 0)
  );
  const usesFlowExpressions =
    hasInputMappings ||
    flowNodeTypes.has("if") ||
    flowNodeTypes.has("switch") ||
    flowNodeTypes.has("loop");
  const usesHumanApprovals = flowNodeTypes.has("human");
  const usesLiveQuery = (snapshot.models?.length ?? 0) > 0;

  return {
    projectName: snapshot.project.name,
    packageName: sanitizePackageName(snapshot.project.name),
    schemaVersion,
    counts: {
      models: snapshot.models?.length ?? 0,
      routes: snapshot.routes.length,
      actions: snapshot.actions?.length ?? 0,
      flows: snapshot.flows?.length ?? 0,
      jobs: snapshot.jobs?.length ?? 0,
    },
    capabilities: {
      usesJobs,
      usesAssets,
      usesPdf,
      usesPdfParser,
      usesArchive,
      usesXml,
      usesOffice,
      usesMedia,
      usesStt,
      usesLlm,
      usesAi,
      usesStreams,
      usesEmail,
      usesTts,
      usesImage,
      usesImageTransform,
      usesCsv,
      usesJson,
      usesAlignment,
      usesVideo,
      usesDynamicService,
      usesFlowExpressions,
      usesHumanApprovals,
      usesApplicationAuth,
      usesLiveQuery,
      secretKeys: Array.from(secretKeys).sort(),
      flowNodeTypes: Array.from(flowNodeTypes).sort(),
    },
    blockers,
    warnings,
  };
}

export function selectArchitecture(analysis: ProjectAnalysis): ExportArchitecture {
  const c = analysis.capabilities;
  const services: string[] = [];
  if (c.usesLlm) services.push("llm");
  if (c.usesAi) services.push("ai");
  if (c.usesStreams) services.push("streams");
  if (c.usesEmail) services.push("email");
  if (c.usesTts) services.push("tts");
  if (c.usesImage) services.push("image");
  if (c.usesImageTransform) services.push("image-transform");
  if (c.usesCsv) services.push("csv");
  if (c.usesJson) services.push("json");
  if (c.usesAlignment) services.push("alignment");
  if (c.usesVideo) services.push("video");
  if (c.usesPdf) services.push("pdf");
  if (c.usesPdfParser) services.push("pdf-parser");
  if (c.usesArchive) services.push("archive");
  if (c.usesXml) services.push("xml");
  if (c.usesOffice) services.push("office");
  if (c.usesMedia) services.push("media");
  if (c.usesStt) services.push("stt");

  return {
    runtime: "express-typescript",
    database: "mongodb-zod",
    queue: c.usesJobs || analysis.counts.flows > 0 ? "bullmq-redis" : "none",
    storage: c.usesAssets ? "s3-r2" : "none",
    pdf: c.usesPdf ? "gotenberg" : "none",
    stt: c.usesStt ? "whisper-http" : "none",
    video: c.usesVideo ? "chromium-ffmpeg-worker" : "none",
    auth: c.usesApplicationAuth ? "standalone-jwt-rbac-mfa-org" : "none",
    liveQuery: c.usesLiveQuery ? "sse-broadcaster" : "none",
    services,
    structure: "modular",
  };
}
