import fs from "fs";
import path from "path";

export interface FlowDefinition {
  id: string; // Folder name (flows/<id>/)
  name: string;
  flow: any; // The flow DSL object ({ entry, nodes, outputMapping?, ... })
  filePath: string; // Relative path (flows/<id>/flow.json)
}

export interface FlowScanIssue {
  path: string;
  message: string;
}

export interface FlowScanResult {
  flows: FlowDefinition[];
  errors: FlowScanIssue[];
  warnings: FlowScanIssue[];
}

/**
 * Scan flows directory and return structured flows, errors, and warnings
 */
export function scanFlowsDetailed(projectRoot: string): FlowScanResult {
  const flowsDir = path.join(projectRoot, "flows");
  const flows: FlowDefinition[] = [];
  const errors: FlowScanIssue[] = [];
  const warnings: FlowScanIssue[] = [];

  if (!fs.existsSync(flowsDir) || !fs.statSync(flowsDir).isDirectory()) {
    return { flows, errors, warnings };
  }

  const flowDirs = fs
    .readdirSync(flowsDir, { withFileTypes: true })
    .filter((dirent) => dirent.isDirectory())
    .map((dirent) => dirent.name)
    .sort((a, b) => a.localeCompare(b));

  for (const flowDir of flowDirs) {
    const flowFilePath = path.join(flowsDir, flowDir, "flow.json");
    const relativePath = path
      .relative(projectRoot, flowFilePath)
      .replace(/\\/g, "/");

    if (!fs.existsSync(flowFilePath)) {
      warnings.push({
        path: `flows/${flowDir}/`,
        message: "flow.json not found, skipping",
      });
      continue;
    }

    let flowJson: any;
    try {
      const content = fs.readFileSync(flowFilePath, "utf-8");
      flowJson = JSON.parse(content);
    } catch (error: any) {
      errors.push({
        path: relativePath,
        message: `JSON parse error: ${error.message}`,
      });
      continue;
    }

    if (!flowJson || typeof flowJson !== "object" || Array.isArray(flowJson)) {
      errors.push({
        path: relativePath,
        message: "invalid flow.json format: root must be a JSON object",
      });
      continue;
    }

    const hasValidEntry =
      typeof flowJson.entry === "string" && flowJson.entry.trim() !== "";
    const hasValidNodes =
      Boolean(flowJson.nodes) &&
      typeof flowJson.nodes === "object" &&
      !Array.isArray(flowJson.nodes);

    if (!hasValidEntry || !hasValidNodes) {
      if (!hasValidEntry) {
        errors.push({
          path: relativePath,
          message: "flow.json missing entry node id",
        });
      }
      if (!hasValidNodes) {
        errors.push({
          path: relativePath,
          message: "flow.json missing or invalid nodes object",
        });
      }
      continue;
    }

    flows.push({
      id: flowDir,
      name:
        typeof flowJson.name === "string" && flowJson.name.trim() !== ""
          ? flowJson.name
          : flowDir,
      flow: flowJson,
      filePath: relativePath,
    });
  }

  return { flows, errors, warnings };
}

/**
 * Scan flows directory and return all valid flow definitions
 */
export function scanFlows(projectRoot: string): FlowDefinition[] {
  const result = scanFlowsDetailed(projectRoot);

  for (const warning of result.warnings) {
    console.warn(`⚠ ${warning.path}\n  → ${warning.message}`);
  }
  for (const error of result.errors) {
    console.warn(`⚠ ${error.path}\n  → ${error.message}`);
  }

  return result.flows;
}
