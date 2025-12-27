/**
 * Snapshot Writer Utilities
 *
 * Writes snapshot data to workspace files.
 * Used by pull command to sync backend state to local workspace.
 */

import fs from "fs";
import path from "path";
import { canonicalizeJson } from "./format-utils.js";

/**
 * Write routes from snapshot to workspace
 */
export function writeRoutesFromSnapshot(
  snapshot: any,
  projectRoot: string
): void {
  if (!snapshot.routes || !Array.isArray(snapshot.routes)) {
    return;
  }

  // Create a map of actions by route ID for quick lookup
  const actionsMap = new Map<string, any>();
  if (snapshot.actions && Array.isArray(snapshot.actions)) {
    for (const action of snapshot.actions) {
      // Extract route ID from action ID: "action-{routeId}" -> "{routeId}"
      const routeId = action.id.replace(/^action-/, "");
      actionsMap.set(routeId, action);
    }
  }

  for (const route of snapshot.routes) {
    // Convert route path to directory structure
    // Example: "/playlists/:id" -> "routes/playlists/:id"
    const routePath = route.path.startsWith("/")
      ? route.path.slice(1)
      : route.path;
    const routeDir = path.join(projectRoot, "routes", routePath);

    // Create directory if it doesn't exist
    if (!fs.existsSync(routeDir)) {
      fs.mkdirSync(routeDir, { recursive: true });
    }

    // Write route.json
    const routeJsonPath = path.join(routeDir, "route.json");
    const routeJson = {
      method: route.method,
      path: route.path,
      action: "./action.ts",
    };
    fs.writeFileSync(
      routeJsonPath,
      canonicalizeJson(routeJson, ["method", "path", "action"]),
      "utf-8"
    );

    // Write action.ts (if action exists)
    const routeId = `${route.method}:${route.path}`;
    const action = actionsMap.get(routeId);
    if (action) {
      const actionPath = path.join(routeDir, "action.ts");
      // Normalize line endings to LF
      const actionCode = action.code.replace(/\r\n/g, "\n");
      fs.writeFileSync(actionPath, actionCode, "utf-8");

      // Write config.ts if configCode exists
      if (action.configCode) {
        const configPath = path.join(routeDir, "config.ts");
        const configCode = action.configCode.replace(/\r\n/g, "\n");
        fs.writeFileSync(configPath, configCode, "utf-8");
      }
    }
  }
}

/**
 * Write actions from snapshot to workspace
 * Actions are written to their corresponding route directories
 */
export function writeActionsFromSnapshot(
  snapshot: any,
  projectRoot: string
): void {
  if (!snapshot.actions || !Array.isArray(snapshot.actions)) {
    return;
  }

  // Create a map of routes by route ID for quick lookup
  const routesMap = new Map<string, any>();
  if (snapshot.routes && Array.isArray(snapshot.routes)) {
    for (const route of snapshot.routes) {
      routesMap.set(route.id, route);
    }
  }

  for (const action of snapshot.actions) {
    // Extract route ID from action ID: "action-{routeId}" -> "{routeId}"
    const routeId = action.id.replace(/^action-/, "");
    const route = routesMap.get(routeId);

    if (!route) {
      // Route not found, skip this action
      continue;
    }

    // Use route's action.file path
    if (route.action?.file) {
      const actionPath = path.resolve(projectRoot, route.action.file);
      const actionDir = path.dirname(actionPath);

      // Create directory if it doesn't exist
      if (!fs.existsSync(actionDir)) {
        fs.mkdirSync(actionDir, { recursive: true });
      }

      // Normalize line endings to LF
      const actionCode = action.code.replace(/\r\n/g, "\n");
      fs.writeFileSync(actionPath, actionCode, "utf-8");

      // Write config.ts if configCode exists
      if (action.configCode) {
        const configPath = path.join(actionDir, "config.ts");
        const configCode = action.configCode.replace(/\r\n/g, "\n");
        fs.writeFileSync(configPath, configCode, "utf-8");
      }
    }
  }
}

/**
 * Write jobs from snapshot to workspace
 */
export function writeJobsFromSnapshot(
  snapshot: any,
  projectRoot: string
): void {
  if (!snapshot.jobs || !Array.isArray(snapshot.jobs)) {
    return;
  }

  for (const job of snapshot.jobs) {
    const jobDir = path.join(projectRoot, "jobs", job.id);

    // Create directory if it doesn't exist
    if (!fs.existsSync(jobDir)) {
      fs.mkdirSync(jobDir, { recursive: true });
    }

    // Write job.ts
    const jobPath = path.join(jobDir, "job.ts");
    // Normalize line endings to LF
    const jobCode = job.code.replace(/\r\n/g, "\n");
    fs.writeFileSync(jobPath, jobCode, "utf-8");
  }
}

/**
 * Write models from snapshot to workspace
 */
export function writeModelsFromSnapshot(
  snapshot: any,
  projectRoot: string
): void {
  if (!snapshot.models || !Array.isArray(snapshot.models)) {
    return;
  }

  for (const model of snapshot.models) {
    const modelDir = path.join(projectRoot, "models", model.modelName);

    // Create directory if it doesn't exist
    if (!fs.existsSync(modelDir)) {
      fs.mkdirSync(modelDir, { recursive: true });
    }

    // Write model.json (canonicalized)
    const modelPath = path.join(modelDir, "model.json");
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
 * Write snapshot to workspace for a specific domain
 */
export function writeSnapshotToWorkspace(
  snapshot: any,
  projectRoot: string,
  domain: string
): void {
  switch (domain) {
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
    default:
      throw new Error(`Unknown domain: ${domain}`);
  }
}

