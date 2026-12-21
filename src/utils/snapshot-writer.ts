/**
 * Snapshot Writer Utilities
 *
 * Writes snapshot data to workspace files.
 * Used by pull command to sync backend state to local workspace.
 */

import fs from "fs";
import path from "path";
import { canonicalizeJson } from "./format-utils.js";

function resolveSafeWorkspacePath(
  projectRoot: string,
  relativePath: string
): string | null {
  const resolvedRoot = path.resolve(projectRoot);
  const resolvedTarget = path.resolve(resolvedRoot, relativePath);
  if (
    resolvedTarget !== resolvedRoot &&
    !resolvedTarget.startsWith(resolvedRoot + path.sep)
  ) {
    return null;
  }
  return resolvedTarget;
}

/**
 * Write routes from snapshot to workspace
 * Each route uses its own file.entry path
 */
export function writeRoutesFromSnapshot(
  snapshot: any,
  projectRoot: string
): void {
  if (!snapshot.routes || !Array.isArray(snapshot.routes)) {
    return;
  }

  for (const route of snapshot.routes) {
    if (!route.file?.entry) {
      console.warn(`⚠ Route ${route.id} missing file.entry, skipping write to workspace.`);
      continue;
    }

    // Use route's file.entry path
    const routeJsonPath = resolveSafeWorkspacePath(projectRoot, route.file.entry);
    if (!routeJsonPath) {
      console.warn(`⚠ Route ${route.id} has unsafe file.entry path, skipping.`);
      continue;
    }
    const routeDir = path.dirname(routeJsonPath);

    // Create directory if it doesn't exist
    if (!fs.existsSync(routeDir)) {
      fs.mkdirSync(routeDir, { recursive: true });
    }

    let resolvedFlow: string | undefined = route.flowId || route.flow;
    if (!resolvedFlow && !route.actionId && fs.existsSync(routeJsonPath)) {
      try {
        const existing = JSON.parse(fs.readFileSync(routeJsonPath, "utf-8"));
        if (typeof existing?.flow === "string" && existing.flow.trim() !== "") {
          resolvedFlow = existing.flow;
        }
      } catch {
        // Ignore parse error on existing file
      }
    }

    // Write route.json preserving flow routes
    const routeJson = resolvedFlow
      ? {
          method: route.method,
          path: route.path,
          flow: resolvedFlow,
        }
      : {
          method: route.method,
          path: route.path,
          action: "./action.ts",
        };
    fs.writeFileSync(
      routeJsonPath,
      canonicalizeJson(routeJson, ["method", "path", "action", "flow"]),
      "utf-8"
    );
  }
}

/**
 * Write actions from snapshot to workspace
 * Each action uses its own file.entry path
 */
export function writeActionsFromSnapshot(
  snapshot: any,
  projectRoot: string
): void {
  if (!snapshot.actions || !Array.isArray(snapshot.actions)) {
    return;
  }

  for (const action of snapshot.actions) {
    if (!action.file?.entry) {
      console.warn(`⚠ Action ${action.id} missing file.entry, skipping write to workspace.`);
      continue;
    }

    // Use action's file.entry path
    const actionPath = path.join(projectRoot, action.file.entry);
    const actionDir = path.dirname(actionPath);

    // Create directory if it doesn't exist
    if (!fs.existsSync(actionDir)) {
      fs.mkdirSync(actionDir, { recursive: true });
    }

    // Normalize line endings to LF
    const actionCode = action.code.replace(/\r\n/g, "\n");
    fs.writeFileSync(actionPath, actionCode, "utf-8");

    // Write config.ts if configCode exists (in same directory as action)
    if (action.configCode) {
      const configPath = path.join(actionDir, "config.ts");
      const configCode = action.configCode.replace(/\r\n/g, "\n");
      fs.writeFileSync(configPath, configCode, "utf-8");
    }
  }
}

/**
 * Write jobs from snapshot to workspace
 * Each job uses its own file.entry path
 */
export function writeJobsFromSnapshot(
  snapshot: any,
  projectRoot: string
): void {
  if (!snapshot.jobs || !Array.isArray(snapshot.jobs)) {
    return;
  }

  for (const job of snapshot.jobs) {
    if (!job.file?.entry) {
      console.warn(`⚠ Job ${job.id} missing file.entry, skipping write to workspace.`);
      continue;
    }

    // Use job's file.entry path
    const jobPath = path.join(projectRoot, job.file.entry);
    const jobDir = path.dirname(jobPath);

    // Create directory if it doesn't exist
    if (!fs.existsSync(jobDir)) {
      fs.mkdirSync(jobDir, { recursive: true });
    }

    // Normalize line endings to LF
    const jobCode = job.code.replace(/\r\n/g, "\n");
    fs.writeFileSync(jobPath, jobCode, "utf-8");
  }
}

/**
 * Write models from snapshot to workspace
 * Each model uses its own file.entry path
 */
export function writeModelsFromSnapshot(
  snapshot: any,
  projectRoot: string
): void {
  if (!snapshot.models || !Array.isArray(snapshot.models)) {
    return;
  }

  for (const model of snapshot.models) {
    if (!model.file?.entry) {
      console.warn(`⚠ Model ${model.modelName} missing file.entry, skipping write to workspace.`);
      continue;
    }

    // Use model's file.entry path
    const modelPath = path.join(projectRoot, model.file.entry);
    const modelDir = path.dirname(modelPath);

    // Create directory if it doesn't exist
    if (!fs.existsSync(modelDir)) {
      fs.mkdirSync(modelDir, { recursive: true });
    }

    // Write model.json (canonicalized)
    const modelJson: any = {
      modelName: model.modelName,
      fields: model.fields,
      indexes: model.indexes || [],
      uniqueConstraints: model.uniqueConstraints || [],
    };
    // Only include optional fields if they exist and are not null
    if (model.options) {
      modelJson.options = model.options;
    }
    if (model.hooks) {
      modelJson.hooks = model.hooks;
    }
    if (typeof model.hooksCode === "string" && model.hooksCode.trim().length > 0) {
      fs.writeFileSync(path.join(modelDir, "hooks.ts"), model.hooksCode, "utf-8");
    }
    if (model.metadata) {
      modelJson.metadata = model.metadata;
    }
    fs.writeFileSync(
      modelPath,
      canonicalizeJson(modelJson),
      "utf-8"
    );
  }
}

/**
 * Write flows from snapshot to workspace
 * Each flow uses its own file.entry path (or flows/<id>/flow.json)
 */
export function writeFlowsFromSnapshot(
  snapshot: any,
  projectRoot: string
): void {
  if (!snapshot.flows || !Array.isArray(snapshot.flows)) {
    return;
  }

  for (const flowItem of snapshot.flows) {
    const entryRelative =
      flowItem.file?.entry ||
      (flowItem.id ? path.join("flows", flowItem.id, "flow.json") : null);

    if (!entryRelative || !flowItem.flow) {
      console.warn(
        `⚠ Flow ${flowItem.id || "unknown"} missing file.entry or flow body, skipping write to workspace.`
      );
      continue;
    }

    const flowPath = resolveSafeWorkspacePath(projectRoot, entryRelative);
    if (!flowPath) {
      console.warn(
        `⚠ Flow ${flowItem.id || "unknown"} has unsafe file.entry path, skipping.`
      );
      continue;
    }

    const flowDir = path.dirname(flowPath);
    if (!fs.existsSync(flowDir)) {
      fs.mkdirSync(flowDir, { recursive: true });
    }

    fs.writeFileSync(
      flowPath,
      JSON.stringify(flowItem.flow, null, 2) + "\n",
      "utf-8"
    );
  }
}

/**
 * Write snapshot to workspace for a specific domain
 */
/**
 * Merge application auth config from pull snapshot into bestudio.config.json
 */
import { resolveProjectConfigFilename } from "./project-config.js";

export function writeApplicationAuthFromPull(
  snapshotItems: unknown[],
  projectRoot: string
): void {
  const configFilename = resolveProjectConfigFilename(projectRoot);
  const configPath = resolveSafeWorkspacePath(projectRoot, configFilename);
  if (!configPath) {
    throw new Error(`Unsafe ${configFilename} path`);
  }
  const config = fs.existsSync(configPath)
    ? (JSON.parse(fs.readFileSync(configPath, "utf-8")) as Record<string, unknown>)
    : { name: "" };
  const applicationAuth = Array.isArray(snapshotItems) && snapshotItems.length > 0 ? snapshotItems[0] : undefined;
  if (applicationAuth && typeof applicationAuth === "object") {
    config.applicationAuth = applicationAuth;
  } else {
    delete config.applicationAuth;
  }
  fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, "utf-8");
}

export function writeLibFromSnapshot(
  snapshot: any,
  projectRoot: string
): void {
  if (!Array.isArray(snapshot.lib)) {
    return;
  }
  for (const libItem of snapshot.lib) {
    if (!libItem || typeof libItem.path !== "string" || typeof libItem.content !== "string") {
      continue;
    }
    const targetPath = resolveSafeWorkspacePath(projectRoot, libItem.path);
    if (!targetPath) {
      console.warn(`⚠ Lib file ${libItem.path} has unsafe path, skipping.`);
      continue;
    }
    const dir = path.dirname(targetPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(targetPath, libItem.content, "utf-8");
  }
}

export function writeViewsFromSnapshot(
  snapshot: any,
  projectRoot: string
): void {
  if (!Array.isArray(snapshot.views)) {
    return;
  }
  for (const viewItem of snapshot.views) {
    if (!viewItem || typeof viewItem.path !== "string") {
      continue;
    }
    const rawSource =
      typeof viewItem.sourceCode === "string"
        ? viewItem.sourceCode
        : typeof viewItem.content === "string"
          ? viewItem.content
          : typeof viewItem.compiledHtml === "string"
            ? viewItem.compiledHtml
            : null;
    if (rawSource === null) continue;

    const targetPath = resolveSafeWorkspacePath(projectRoot, viewItem.path);
    if (!targetPath) {
      console.warn(`⚠ Studio view ${viewItem.path} has unsafe path, skipping.`);
      continue;
    }
    const dir = path.dirname(targetPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(targetPath, rawSource, "utf-8");
  }
}

export function writeSnapshotToWorkspace(
  snapshot: any,
  projectRoot: string,
  domain: string
): void {
  switch (domain) {
    case "applicationAuth":
      writeApplicationAuthFromPull(snapshot.applicationAuth || [], projectRoot);
      break;
    case "routes":
      writeRoutesFromSnapshot(snapshot, projectRoot);
      break;
    case "actions":
      writeActionsFromSnapshot(snapshot, projectRoot);
      break;
    case "jobs":
      writeJobsFromSnapshot(snapshot, projectRoot);
      break;
    case "models":
      writeModelsFromSnapshot(snapshot, projectRoot);
      break;
    case "flows":
      writeFlowsFromSnapshot(snapshot, projectRoot);
      break;
    case "lib":
      writeLibFromSnapshot(snapshot, projectRoot);
      break;
    case "views":
      writeViewsFromSnapshot(snapshot, projectRoot);
      break;
    default:
      throw new Error(`Unknown domain: ${domain}`);
  }
}

