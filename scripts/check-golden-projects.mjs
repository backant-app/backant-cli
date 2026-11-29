import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDirectory, "..");
const cliPath = path.join(projectRoot, "bin", "bestudio.js");
const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "bestudio-golden-"));

function runCli(projectDirectory, ...args) {
  return spawnSync(process.execPath, [cliPath, ...args], {
    cwd: projectDirectory,
    encoding: "utf8",
  });
}

try {
  const validProject = path.join(workspace, "valid-project");
  fs.mkdirSync(validProject);
  const init = runCli(validProject, "init", "app");
  if (init.status !== 0) throw new Error(`Init failed:\n${init.stdout}\n${init.stderr}`);

  const validRoot = path.join(validProject, "app");
  fs.mkdirSync(path.join(validRoot, "models", "videotask"), { recursive: true });
  fs.writeFileSync(
    path.join(validRoot, "models", "videotask", "model.json"),
    JSON.stringify({
      modelName: "VideoTask",
      fields: [{ name: "title", type: "string", rules: [{ type: "required" }] }],
    }, null, 2)
  );
  fs.mkdirSync(path.join(validRoot, "flows", "process-video-task"), { recursive: true });
  fs.writeFileSync(
    path.join(validRoot, "flows", "process-video-task", "flow.json"),
    JSON.stringify({
      name: "process-video-task",
      entry: "triggerNode",
      nodes: {
        triggerNode: { id: "triggerNode", type: "trigger", nodeName: "triggerNode", next: { nodeId: "finish" } },
        finish: {
          id: "finish",
          type: "action",
          nodeName: "finish",
          code: 'export default async function(ctx, input) { return { status: "completed" }; }',
        },
      },
    }, null, 2)
  );

  const valid = runCli(validRoot, "validate");
  if (valid.status !== 0 || !valid.stdout.includes("Validation successful")) {
    throw new Error(`Golden valid project failed validation:\n${valid.stdout}\n${valid.stderr}`);
  }

  fs.writeFileSync(
    path.join(validRoot, "models", "videotask", "model.json"),
    JSON.stringify({
      modelName: "VideoTask",
      fields: [{ name: "title", type: "unsupported", rules: [] }],
    }, null, 2)
  );
  const invalid = runCli(validRoot, "validate");
  if (invalid.status === 0 || !invalid.stdout.includes("Validation failed")) {
    throw new Error(`Golden invalid project unexpectedly passed validation:\n${invalid.stdout}\n${invalid.stderr}`);
  }

  console.log("✔ Golden project checks passed (valid project accepted; invalid model rejected).");
} finally {
  fs.rmSync(workspace, { recursive: true, force: true });
}
