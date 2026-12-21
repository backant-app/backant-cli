import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  scanStudioViews,
  scanStudioViewsWithDiagnostics,
} from "../src/utils/view-scanner.js";
import { writeViewsFromSnapshot } from "../src/utils/snapshot-writer.js";
import { MCP_TOOLS } from "../src/commands/mcp.js";

test("scanStudioViews compiles .tsx and .html views into lean (<8 KB) importmap + strict-CSP bundles and restores original source on pull", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "backant-views-test-"));
  const pullTargetDir = fs.mkdtempSync(path.join(os.tmpdir(), "backant-views-pull-"));
  try {
    fs.mkdirSync(path.join(tmpDir, "views"), { recursive: true });
    const tsxSource = `import React from "react";
export default function BoneViewer({ value, setValue, submit }: any) {
  return (
    <div className="bone-studio">
      <button onClick={() => { setValue({ selectedBone: "femur_L" }); submit({ selectedBone: "femur_L" }); }}>
        Approve Femur
      </button>
    </div>
  );
}
`;
    const htmlSource = `<div id="board">Whiteboard Player</div>
<script>
  window.backantView.onState((s) => console.log(s.mode));
</script>
`;
    fs.writeFileSync(path.join(tmpDir, "views", "bone-viewer.tsx"), tsxSource, "utf8");
    fs.writeFileSync(path.join(tmpDir, "views", "whiteboard.html"), htmlSource, "utf8");

    const { views, issues } = scanStudioViewsWithDiagnostics(tmpDir);
    assert.equal(issues.length, 0);
    assert.equal(views.length, 2);

    const boneView = views.find((v) => v.name === "bone-viewer")!;
    assert.equal(boneView.sourceKind, "tsx");
    assert.equal(boneView.sourceCode, tsxSource);
    assert.ok(boneView.compiledHtml.includes("Content-Security-Policy"));
    assert.ok(boneView.compiledHtml.includes("default-src 'none'"));
    assert.ok(boneView.compiledHtml.includes('<script type="importmap">'));
    assert.ok(boneView.compiledHtml.includes("https://esm.sh/react@18.3.1"));
    assert.ok(boneView.compiledHtml.includes("https://esm.sh/three@0.170.0"));
    assert.ok(
      Buffer.byteLength(boneView.compiledHtml, "utf8") < 8192,
      "Compiled TSX view should stay lean (<8 KB) using external importmap"
    );

    const boardView = views.find((v) => v.name === "whiteboard")!;
    assert.equal(boardView.sourceKind, "html");
    assert.ok(boardView.compiledHtml.includes("Content-Security-Policy"));
    assert.ok(boardView.compiledHtml.includes("window.backantView"));

    // Verify lossless pull restores exact original .tsx and .html sourceCode
    writeViewsFromSnapshot({ views }, pullTargetDir);
    assert.equal(
      fs.readFileSync(path.join(pullTargetDir, "views", "bone-viewer.tsx"), "utf8"),
      tsxSource
    );
    assert.equal(
      fs.readFileSync(path.join(pullTargetDir, "views", "whiteboard.html"), "utf8"),
      htmlSource
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(pullTargetDir, { recursive: true, force: true });
  }
});

test("MCP_TOOLS exposes full durable Flow Workbench inspection, surgical replay, attempt selection, resume, and eval-export tools", () => {
  const names = new Set(MCP_TOOLS.map((t) => t.name));
  for (const expected of [
    "backant_flows_list",
    "backant_flows_run",
    "backant_flows_runs_list",
    "backant_flows_runs_get",
    "backant_flows_runs_replay",
    "backant_flows_runs_select_attempt",
    "backant_flows_runs_resume",
    "backant_flows_eval_export",
  ]) {
    assert.ok(names.has(expected as any), `Missing MCP tool ${expected}`);
  }
  assert.ok(typeof scanStudioViews === "function");
});
