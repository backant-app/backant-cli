import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { validateProject } from "../src/commands/validate.js";
import { generateSnapshot } from "../src/commands/snapshot.js";
import { writeLibFromSnapshot } from "../src/utils/snapshot-writer.js";
import { exportProject } from "../src/commands/export.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFile(root: string, rel: string, content: string): void {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, "utf8");
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe("CLI lib/**/*.ts shared modules", () => {
  it("validates, snapshots, restores, and exports lib/ modules cleanly", () => {
    const root = makeTempDir("backant-lib-ok-");
    writeFile(
      root,
      "backant.config.json",
      JSON.stringify({ name: "lib-test-app", version: "1.0.0", schemaVersion: 2 }, null, 2)
    );
    writeFile(
      root,
      "lib/audio/wav.ts",
      `export function buildWavTag(rate: number): string { return "RIFF:" + rate; }\n`
    );
    writeFile(
      root,
      "lib/format.ts",
      `export default function formatVal(v: string): string { return v.trim(); }\n`
    );
    writeFile(
      root,
      "routes/preview/route.json",
      JSON.stringify({ method: "POST", path: "/preview", action: "./action.ts" }, null, 2)
    );
    writeFile(
      root,
      "routes/preview/action.ts",
      `import { buildWavTag } from "../../lib/audio/wav";
export default async function (ctx: any) {
  return { tag: buildWavTag(24000) };
}
`
    );
    writeFile(
      root,
      "jobs/batch-tts/job.ts",
      `import formatVal from "../../lib/format";
export default async function (ctx: any) {
  return { ok: formatVal("done") };
}
`
    );
    writeFile(
      root,
      "flows/tts-pipe/flow.json",
      JSON.stringify(
        {
          name: "tts-pipe",
          entry: "n1",
          nodes: {
            n1: {
              id: "n1",
              nodeName: "n1",
              type: "action",
              code: `import { buildWavTag } from "../../lib/audio/wav";\nexport default async function (ctx: any, input: any) { return buildWavTag(16000); }`,
              next: { nodeId: "n2" },
            },
            n2: {
              id: "n2",
              nodeName: "n2",
              type: "action",
              code: `import formatVal from "../../lib/format";\nexport default async function (ctx: any, input: any) { return formatVal(String(input)); }`,
            },
          },
        },
        null,
        2
      )
    );

    const validation = validateProject(root, { skipTypeScript: true });
    assert.equal(validation.valid, true, JSON.stringify(validation.errors));

    const snap = generateSnapshot(root);
    assert.equal(snap.lib?.length, 2);

    // Pull round-trip restores lib/
    const restoredRoot = makeTempDir("backant-lib-restore-");
    writeLibFromSnapshot({ lib: snap.lib }, restoredRoot);
    assert.ok(fs.existsSync(path.join(restoredRoot, "lib/audio/wav.ts")));
    assert.ok(fs.existsSync(path.join(restoredRoot, "lib/format.ts")));

    // Standalone export emits src/lib/**/*.ts and rewrites imports to ../lib/...
    const outDir = path.join(root, "standalone");
    const exported = exportProject(root, { out: outDir, skipInstall: true });
    assert.equal(exported.analysis.blockers.length, 0);
    assert.ok(fs.existsSync(path.join(outDir, "src/lib/audio/wav.ts")));
    assert.ok(fs.existsSync(path.join(outDir, "src/lib/format.ts")));

    const actionFiles = fs.readdirSync(path.join(outDir, "src/actions"));
    assert.equal(actionFiles.length, 1);
    const exportedAction = fs.readFileSync(
      path.join(outDir, "src/actions", actionFiles[0]),
      "utf8"
    );
    assert.ok(exportedAction.includes(`from "../lib/audio/wav"`));

    const exportedJob = fs.readFileSync(
      path.join(outDir, "src/jobs/batch-tts.ts"),
      "utf8"
    );
    assert.ok(exportedJob.includes(`from "../lib/format"`));

    const exportedFlow = fs.readFileSync(
      path.join(outDir, "src/flows/tts-pipe.ts"),
      "utf8"
    );
    assert.ok(exportedFlow.includes(`from "../lib/audio/wav"`));
    assert.ok(exportedFlow.includes(`from "../lib/format"`));
  });

  it("rejects transitive security violations inside lib/ during validateProject", () => {
    const root = makeTempDir("backant-lib-bad-");
    writeFile(
      root,
      "backant.config.json",
      JSON.stringify({ name: "lib-bad-app", version: "1.0.0", schemaVersion: 2 }, null, 2)
    );
    writeFile(
      root,
      "lib/evil.ts",
      `export function getEnv() { return globalThis["process"]; }\n`
    );
    writeFile(
      root,
      "routes/bad/route.json",
      JSON.stringify({ method: "GET", path: "/bad", action: "./action.ts" }, null, 2)
    );
    writeFile(
      root,
      "routes/bad/action.ts",
      `import { getEnv } from "../../lib/evil";
export default async function (ctx: any) { return getEnv(); }
`
    );

    const validation = validateProject(root, { skipTypeScript: true });
    assert.equal(validation.valid, false);
    assert.ok(
      validation.errors.some((e) => e.message.includes("globalThis")),
      JSON.stringify(validation.errors)
    );
  });
});
