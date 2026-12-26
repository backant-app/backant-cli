import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  scanStudioViews,
  scanStudioViewsWithDiagnostics,
} from "../src/utils/view-scanner.js";
import { writeViewsFromSnapshot } from "../src/utils/snapshot-writer.js";
import { MCP_TOOLS } from "../src/commands/mcp.js";
import { Command } from "commander";
import { getConnectionTarget, saveAuthProfile } from "../src/utils/connection.js";
import { flowsCommand, replayFlowRunForCli, resumeFlowRunForCli, triggerOrForkFlowForCli } from "../src/commands/flows.js";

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
    // The component is imported from a data: URL, so the policy has to allow it
    assert.match(boneView.compiledHtml, /script-src [^;]*\bdata:/);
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

async function withFlowApi(
  handlers: { plan: any; planStatus?: number; replay?: { status: number; body: any } },
  run: (ctx: { target: any; calls: Array<{ path: string; body: any }> }) => Promise<void>
) {
  const calls: Array<{ path: string; body: any }> = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      const { pathname } = new URL(req.url || "/", "http://127.0.0.1");
      const body = raw ? JSON.parse(raw) : undefined;
      res.setHeader("Content-Type", "application/json");
      if (pathname.startsWith("/flows/")) calls.push({ path: pathname, body });
      if (pathname.endsWith("/reuse-plan")) {
        res.statusCode = handlers.planStatus ?? 200;
        res.end(
          JSON.stringify(
            res.statusCode === 200
              ? { success: true, data: handlers.plan }
              : { success: false, error: "Not found" }
          )
        );
      } else if (pathname.endsWith("/replay") && handlers.replay) {
        res.statusCode = handlers.replay.status;
        res.end(JSON.stringify(handlers.replay.body));
      } else {
        res.end(JSON.stringify({ success: true, data: { executionId: "run_new", status: "queued" } }));
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    await run({
      calls,
      target: {
        url: `http://127.0.0.1:${port}`,
        token: "test-token",
        server: "server-test-1",
        env: "dev",
        json: true,
      },
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const reusablePlan = {
  available: true,
  action: "continue",
  worthReusing: true,
  upToDate: false,
  sourceRunId: "run_old",
  sourceStatus: "completed",
  startNodes: [{ nodeId: "review", reason: "step_changed" }],
  keptNodeIds: ["draft", "images"],
  keptCostUsd: 0.21,
  keptDurationMs: 64000,
};

test("flows run in dev does not start over while finished steps can be kept", async () => {
  await withFlowApi({ plan: reusablePlan }, async ({ target, calls }) => {
    const out = await triggerOrForkFlowForCli("lesson", { ...target, inputPayload: { n: 1 } });
    assert.equal(out.started, false);
    assert.equal(out.status, "reuse_available");
    assert.equal(out.sourceRunId, "run_old");
    assert.match(out.next.continue, /--continue$/);
    assert.deepEqual(calls.map((c) => c.path), ["/flows/lesson/reuse-plan"]);
    assert.deepEqual(calls[0]?.body, { trigger: { n: 1 } });
  });
});

test("flows run --continue forks the matching run and --fresh skips the lookup", async () => {
  await withFlowApi({ plan: reusablePlan }, async ({ target, calls }) => {
    const out = await triggerOrForkFlowForCli("lesson", {
      ...target, inputPayload: { n: 1 }, continue: true,
    });
    assert.equal(out.executionId, "run_new");
    assert.equal(calls[1]?.path, "/flows/lesson/fork-run");
    assert.deepEqual(calls[1]?.body, { sourceRunId: "run_old", auto: true, trigger: { n: 1 } });

    calls.length = 0;
    await triggerOrForkFlowForCli("lesson", { ...target, inputPayload: { n: 1 }, fresh: true });
    assert.deepEqual(calls.map((c) => c.path), ["/flows/lesson/execute"]);
  });
});

test("flows run --continue never turns into a full run", async () => {
  await withFlowApi({ plan: { available: false } }, async ({ target, calls }) => {
    await assert.rejects(
      triggerOrForkFlowForCli("lesson", { ...target, continue: true }),
      /nothing was started/
    );
    assert.equal(calls.length, 1);
  });
  const done = { ...reusablePlan, action: "open", upToDate: true, startNodes: [] };
  await withFlowApi({ plan: done }, async ({ target, calls }) => {
    const out = await triggerOrForkFlowForCli("lesson", { ...target, continue: true });
    assert.equal(out.status, "result_available");
    assert.equal(calls.length, 1);
  });
});

test("flows run starts normally on cheap steps, on an older backend and outside dev", async () => {
  const paths = (calls: Array<{ path: string }>) => calls.map((c) => c.path);
  await withFlowApi({ plan: { ...reusablePlan, worthReusing: false } }, async ({ target, calls }) => {
    await triggerOrForkFlowForCli("lesson", target);
    assert.deepEqual(paths(calls), ["/flows/lesson/reuse-plan", "/flows/lesson/execute"]);
  });
  await withFlowApi({ plan: null, planStatus: 404 }, async ({ target, calls }) => {
    await triggerOrForkFlowForCli("lesson", target);
    assert.deepEqual(paths(calls), ["/flows/lesson/reuse-plan", "/flows/lesson/execute"]);
  });
  await withFlowApi({ plan: reusablePlan }, async ({ target, calls }) => {
    await triggerOrForkFlowForCli("lesson", { ...target, env: "prod" });
    assert.deepEqual(paths(calls), ["/flows/lesson/execute"]);
  });
});

test("flows run --fork-run picks the steps itself unless --from-node is given", async () => {
  await withFlowApi({ plan: null }, async ({ target, calls }) => {
    await triggerOrForkFlowForCli("lesson", { ...target, forkRun: "run_x" });
    await triggerOrForkFlowForCli("lesson", { ...target, forkRun: "run_x", fromNode: "review" });
    assert.deepEqual(calls.map((c) => c.body), [
      { sourceRunId: "run_x", auto: true },
      { sourceRunId: "run_x", fromNodeId: "review" },
    ]);
  });
});

test("flows run previews, keeps steps by hand and limits spending", async () => {
  await withFlowApi({ plan: reusablePlan }, async ({ target, calls }) => {
    const input = { ...target, inputPayload: { n: 1 } };
    const trigger = { n: 1 };
    const out = await triggerOrForkFlowForCli("lesson", { ...input, dryRun: true, keep: "voice, music" });
    assert.equal(out.started, false);
    await triggerOrForkFlowForCli("lesson", { ...input, dryRun: true, fresh: true });
    await triggerOrForkFlowForCli("lesson", { ...input, keep: "voice" });
    await triggerOrForkFlowForCli("lesson", { ...input, forkRun: "run_x", keep: "voice" });
    await triggerOrForkFlowForCli("lesson", { ...input, continue: true, maxCost: "2.5" });
    await resumeFlowRunForCli("run_x", { ...target, maxCost: "5" });
    assert.deepEqual(
      calls.filter((c) => !c.path.endsWith("/reuse-plan")).map((c) => [c.path, c.body]),
      [
        ["/flows/lesson/preview", { trigger, reuse: "auto", keep: ["voice", "music"] }],
        ["/flows/lesson/preview", { trigger }],
        ["/flows/lesson/execute", { trigger, reuse: "auto", keep: ["voice"] }],
        ["/flows/lesson/execute", { trigger, reuse: "run_x", keep: ["voice"] }],
        ["/flows/lesson/execute", { trigger, reuse: "run_old", maxCostUsd: 2.5 }],
        ["/flows/runs/run_x/replay", { mode: "continue", maxCostUsd: 5 }],
      ]
    );
    await assert.rejects(triggerOrForkFlowForCli("lesson", { ...input, maxCost: "free" }), /US dollars/);
    await assert.rejects(
      triggerOrForkFlowForCli("lesson", { ...input, keep: "voice", fresh: true }),
      /--keep takes steps/
    );
  });
});

test("flows runs replay explains a changed flow and replays the old graph only when asked", async () => {
  const replay = {
    status: 409,
    body: { success: false, code: "FLOW_STRUCTURE_CHANGED", error: "fork this run instead" },
  };
  await withFlowApi({ plan: null, replay }, async ({ target, calls }) => {
    await assert.rejects(replayFlowRunForCli("run_x", target), /fork this run instead/);
    assert.equal(calls[0]?.body.allowOutdatedGraph, undefined);
    await assert.rejects(replayFlowRunForCli("run_x", { ...target, oldGraph: true }));
    assert.equal(calls[1]?.body.allowOutdatedGraph, true);
  });
});

test("flows batches sends each command to the batch endpoints of the target environment", async () => {
  const program = () => new Command().exitOverride().addCommand(flowsCommand());
  await withFlowApi({ plan: null }, async ({ target, calls }) => {
    const flags = ["--url", target.url, "--server", target.server, "--env", "dev", "--json"];
    const { HOME } = process.env;
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "backant-batches-"));
    process.env.HOME = home;
    saveAuthProfile(getConnectionTarget({ url: target.url }), target.url, { accessToken: target.token } as any);
    const log = console.log;
    console.log = () => {};
    try {
      const flows = (...args: string[]) =>
        program().parseAsync(["flows", ...args, ...flags], { from: "user" });
      await flows("batches", "start", "lesson", "--items", '[{"input":{"n":1}}]', "--only", "audio, publish");
      await flows("batches", "cancel", "batch_1");
      await flows("batches", "retry-failed", "batch_1");
      await flows("runs", "replay", "run_1", "--failed-items");
      await assert.rejects(flows("runs", "replay", "run_1", "--failed-items", "--node", "x"), /picks the steps itself/);
    } finally {
      console.log = log;
      process.env.HOME = HOME;
      fs.rmSync(home, { recursive: true, force: true });
    }
    assert.deepEqual(calls, [
      {
        path: "/flows/batches",
        body: { flowId: "lesson", items: [{ input: { n: 1 } }], only: ["audio", "publish"] },
      },
      { path: "/flows/batches/batch_1/cancel", body: undefined },
      { path: "/flows/batches/batch_1/retry-failed", body: undefined },
      { path: "/flows/runs/run_1/replay", body: { allowCompleted: true, failedItems: true } },
    ]);
  });
});
