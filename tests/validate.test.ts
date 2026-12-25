import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import path from "path";
import { validateProject } from "../src/commands/validate.js";
import {
  createTempDir,
  cleanupTempDir,
  createSampleProject,
  createWelcomeUserFlowJson,
  writeJson,
  writeText,
} from "./helpers/fixture-builder.js";

describe("validateProject", () => {
  const tempDirs: string[] = [];

  function makeProject(
    options?: Parameters<typeof createSampleProject>[1]
  ): string {
    const dir = createTempDir("bestudio-validate-");
    tempDirs.push(dir);
    return createSampleProject(dir, options);
  }

  afterEach(() => {
    while (tempDirs.length > 0) {
      cleanupTempDir(tempDirs.pop()!);
    }
  });

  it("passes on valid welcome-user flow + route + action + job + model + service + asset", () => {
    const root = makeProject();
    const result = validateProject(root, { skipTypeScript: true });

    assert.equal(result.valid, true, JSON.stringify(result.errors));
    assert.equal(result.errors.length, 0);
    assert.deepEqual(result.stats, {
      routes: 2,
      actions: 1,
      jobs: 1,
      models: 1,
      flows: 1,
    });
  });

  it("fails on malformed flow.json and missing entry/nodes", () => {
    const root = makeProject();
    writeText(path.join(root, "flows", "broken", "flow.json"), "{ bad json");

    const result = validateProject(root, { skipTypeScript: true });
    assert.equal(result.valid, false);
    assert.ok(
      result.errors.some(
        (e) =>
          e.path === "flows/broken/flow.json" &&
          /JSON parse error/.test(e.message)
      )
    );
  });

  it("fails when entry node is missing from nodes, node.id mismatches key, type is invalid, or nodeName is duplicate", () => {
    const root = makeProject();
    writeJson(path.join(root, "flows", "bad-entry", "flow.json"), {
      name: "bad-entry",
      entry: "nonExistent",
      nodes: {
        a: { id: "a", type: "trigger", nodeName: "start" },
      },
    });

    writeJson(path.join(root, "flows", "bad-nodes", "flow.json"), {
      name: "bad-nodes",
      entry: "n1",
      nodes: {
        n1: {
          id: "wrongId",
          type: "wait",
          nodeName: "dupName",
          next: { nodeId: "missingTarget" },
        },
        n2: {
          id: "n2",
          type: "trigger",
          nodeName: "dupName",
        },
      },
    });

    const result = validateProject(root, { skipTypeScript: true });
    assert.equal(result.valid, false);
    assert.ok(
      result.errors.some((e) =>
        /entry node "nonExistent" not found/.test(e.message)
      )
    );
    assert.ok(
      result.errors.some((e) => /must match node key "n1"/.test(e.message))
    );
    assert.ok(
      result.errors.some((e) => /invalid node\.type "wait"/.test(e.message))
    );
    assert.ok(
      result.errors.some((e) => /duplicate node\.nodeName/.test(e.message))
    );
    assert.ok(
      result.errors.some((e) =>
        /next references missing nodeId "missingTarget"/.test(e.message)
      )
    );
  });

  it("fails on invalid if/switch/action/loop/retry/delay/subflow/human node definitions", () => {
    const root = makeProject();
    writeJson(path.join(root, "flows", "invalid-dsl", "flow.json"), {
      name: "invalid-dsl",
      entry: "t",
      nodes: {
        t: { id: "t", type: "trigger", nodeName: "trig", next: { nodeId: "c1" } },
        c1: {
          id: "c1",
          type: "if",
          nodeName: "condNode",
          condition: "   ",
          then: { nodeId: "noThen" },
          else: { nodeId: "noElse" },
        },
        s1: {
          id: "s1",
          type: "switch",
          nodeName: "swNode",
          expression: "",
          cases: [],
          default: { nodeId: "noDefault" },
        },
        a1: {
          id: "a1",
          type: "action",
          nodeName: "httpAct",
          code: "export default async function(req, res) { return {}; }",
        },
        a2: {
          id: "a2",
          type: "action",
          nodeName: "evilAct",
          code: "export default async function(ctx, input) { return require('fs'); }",
        },
        d1: {
          id: "d1",
          type: "delay",
          nodeName: "badDelay",
          delayMs: -10,
        },
        sf1: {
          id: "sf1",
          type: "subflow",
          nodeName: "badSubflow",
          flowId: "missing-subflow",
          ctxPolicy: "invalid-policy",
        },
        h1: {
          id: "h1",
          type: "human",
          nodeName: "badHuman",
          assignee: "",
          varName: "",
          onTimeout: "missingTimeoutNode",
        },
        l1: {
          id: "l1",
          type: "loop",
          nodeName: "badLoop",
          over: "",
          body: {
            entry: "innerMissing",
            nodes: {
              inner1: {
                id: "inner1",
                type: "action",
                nodeName: "innerAct",
                code: "",
              },
            },
          },
        },
      },
    });

    const result = validateProject(root, { skipTypeScript: true });
    assert.equal(result.valid, false);
    const msgs = result.errors.map((e) => e.message).join("\n");

    assert.match(msgs, /if node missing non-empty condition/);
    assert.match(msgs, /if\.then references missing nodeId "noThen"/);
    assert.match(msgs, /if\.else references missing nodeId "noElse"/);
    assert.match(msgs, /switch node missing non-empty expression/);
    assert.match(msgs, /switch node must have non-empty cases array/);
    assert.match(msgs, /switch\.default references missing nodeId "noDefault"/);
    assert.match(msgs, /must use \(ctx, input\) signature, not \(req, res\)/);
    assert.match(msgs, /forbidden pattern: require\(/);
    assert.match(msgs, /delay node delayMs must be a non-negative number/);
    assert.match(msgs, /unknown flowId "missing-subflow"/);
    assert.match(msgs, /ctxPolicy "invalid-policy"/);
    assert.match(msgs, /human node assignee must be a non-empty string when specified/);
    assert.match(msgs, /human\.onTimeout references missing nodeId/);
    assert.match(msgs, /loop node missing non-empty over/);
    assert.match(msgs, /subgraph entry node "innerMissing" not found/);
    assert.match(msgs, /action node missing non-empty code/);
  });

  it("validates services and assets across routes, jobs, and flow action nodes using services/*.json and assets/storage.json", () => {
    const root = makeProject();

    // Update flow to use ctx.services.tts, ctx.services.get('openai'), and ctx.assets.getUrl
    const flowJson = createWelcomeUserFlowJson();
    flowJson.nodes.calculateBonus.code =
      "export default async function(ctx, input) {\n" +
      "  const s = ctx.services.get('openai');\n" +
      "  const url = await ctx.assets.getUrl('asset-1');\n" +
      "  return { s, url, amount: input.amount || 0, isVip: true, bonusRate: 0.2 };\n" +
      "}";
    writeJson(path.join(root, "flows", "welcome-user", "flow.json"), flowJson);

    // Update job to use ctx.services.tts and ctx.assets.create
    writeText(
      path.join(root, "jobs", "test-job", "job.ts"),
      "export default async function (ctx) {\n" +
        "  await ctx.services.tts.generate({ text: 'hi' });\n" +
        "  return ctx.assets.create({ buffer: 'x' }, {});\n" +
        "}\n"
    );

    // Update route action to use ctx.services.tts and ctx.assets
    writeText(
      path.join(root, "routes", "hello", "action.ts"),
      "export default async function (ctx) {\n" +
        "  const url = await ctx.assets.getSignedUrl('123');\n" +
        "  return { ok: true, tts: !!ctx.services.tts, url };\n" +
        "}\n"
    );

    const passResult = validateProject(root, { skipTypeScript: true });
    assert.equal(passResult.valid, true, JSON.stringify(passResult.errors));

    // Now use an unconfigured service (llm) in flow action node
    flowJson.nodes.vipResponse.code =
      "export default async function(ctx, input) { return ctx.services.llm.complete({}); }";
    writeJson(path.join(root, "flows", "welcome-user", "flow.json"), flowJson);

    const failResult = validateProject(root, { skipTypeScript: true });
    assert.equal(failResult.valid, false);
    assert.ok(
      failResult.errors.some(
        (e) =>
          e.path.includes("flows/welcome-user/flow.json") &&
          /uses services\.llm/.test(e.message)
      )
    );
  });

  it("enforces Route, Action, and Job regression rules", () => {
    const root = makeProject();

    writeJson(path.join(root, "routes", "bad-method", "route.json"), {
      method: "TRACE",
      path: "/bad",
      action: "./action.ts",
    });
    writeText(
      path.join(root, "routes", "bad-inline", "action.ts"),
      "export default async (req, res) => res.json({});\n"
    );
    writeJson(path.join(root, "routes", "bad-inline", "route.json"), {
      method: "GET",
      path: "/bad-inline",
      action: "./action.ts",
    });
    writeText(
      path.join(root, "jobs", "bad-job", "job.ts"),
      "export default async function (ctx, extra) {\n  return process.env;\n}\n"
    );

    const result = validateProject(root, { skipTypeScript: true });
    assert.equal(result.valid, false);
    const msgs = result.errors.map((e) => e.message).join("\n");
    assert.match(msgs, /invalid method: TRACE/);
    assert.match(msgs, /inline function not allowed/);
    assert.match(msgs, /exactly 1 parameter: \(ctx\)/);
  });

  it("accepts runtime settings in config.ts and still checks its { value, options } fields", () => {
    const root = makeProject();
    const configPath = path.join(root, "routes", "hello", "config.ts");
    const settings = `export const secrets = ["API_KEY"];
export const secretBindings = { API_KEY: { host: "api.example.com" } } as const;
export const egress = { allow: ["api.example.com"] };
export const authorization = { type: "role", roles: ["admin"] };
export const timeoutMs = 20_000;
`;
    const configErrors = (content: string) => {
      writeText(configPath, content);
      return validateProject(root, { skipTypeScript: true })
        .errors.filter((e) => e.path.endsWith("config.ts"))
        .map((e) => e.message);
    };

    assert.deepEqual(configErrors(settings), []);
    assert.deepEqual(
      configErrors(
        `${settings}export const limit = { value: 5, options: { type: "number", label: "Limit" } };\n`
      ),
      []
    );
    assert.match(configErrors(`${settings}export const limit = 5;\n`).join(), /\{ value, options \}/);
    assert.match(
      configErrors(
        `${settings}export const limit = { value: "x", options: { type: "number", label: "Limit" } };\n`
      ).join(),
      /value must be a number/
    );
  });

  it("rejects subflow inputMapping that would be ignored", () => {
    const root = makeProject();
    const mappingErrors = (ctxPolicy?: string) => {
      writeJson(path.join(root, "flows", "parent", "flow.json"), {
        name: "parent",
        entry: "start",
        nodes: {
          start: { id: "start", type: "trigger", nodeName: "start", next: { nodeId: "child" } },
          child: {
            id: "child",
            type: "subflow",
            nodeName: "child",
            flowId: "welcome-user",
            inputMapping: { id: "trigger.id" },
            ...(ctxPolicy ? { ctxPolicy } : {}),
          },
        },
      });
      return validateProject(root, { skipTypeScript: true }).errors.filter((e) =>
        /inputMapping only takes effect/.test(e.message)
      ).length;
    };

    assert.equal(mappingErrors(), 1);
    assert.equal(mappingErrors("clone"), 1);
    assert.equal(mappingErrors("subset"), 0);
  });

  it("checks the flow start rules", () => {
    const root = makeProject();
    const ruleErrors = (rules: Record<string, unknown>) => {
      writeJson(path.join(root, "flows", "ruled", "flow.json"), {
        name: "ruled",
        ...rules,
        entry: "start",
        nodes: { start: { id: "start", type: "trigger", nodeName: "start" } },
      });
      return validateProject(root, { skipTypeScript: true }).errors.filter((e) =>
        /singleton\.key|concurrency\.limit|queuedVersion|onUncertainAiCall|maxCostUsd/.test(e.message)
      ).length;
    };

    assert.equal(
      ruleErrors({
        singleton: { key: "trigger.lessonId" },
        concurrency: { limit: 2, single: 1 },
        queuedVersion: "latest",
        onUncertainAiCall: "stop",
        maxCostUsd: 2.5,
      }),
      0
    );
    assert.equal(
      ruleErrors({ singleton: {}, concurrency: { limit: 0 }, queuedVersion: "newest", onUncertainAiCall: "ask", maxCostUsd: "3" }),
      5
    );
  });

  it("allows top-level const and TypeScript types in action.ts while rejecting runtime imports", () => {
    const root = makeProject();

    writeText(
      path.join(root, "routes", "typed-action", "action.ts"),
      `const ADMIN_EMAIL: string = "admin@example.com";
type Payload = { email?: string };
import type { Request } from "express";

export default async function (ctx: any) {
  const body = (ctx.body || {}) as Payload;
  return { ok: true, isAdmin: body.email === ADMIN_EMAIL };
}
`
    );
    writeJson(path.join(root, "routes", "typed-action", "route.json"), {
      method: "POST",
      path: "/typed-action",
      action: "./action.ts",
    });

    const passResult = validateProject(root, { skipTypeScript: true });
    assert.equal(passResult.valid, true, JSON.stringify(passResult.errors));

    writeText(
      path.join(root, "routes", "bad-import", "action.ts"),
      `import fs from "fs";
export default async function (ctx: any) {
  return { ok: !!fs };
}
`
    );
    writeJson(path.join(root, "routes", "bad-import", "route.json"), {
      method: "GET",
      path: "/bad-import",
      action: "./action.ts",
    });

    const failResult = validateProject(root, { skipTypeScript: true });
    assert.equal(failResult.valid, false);
    assert.ok(
      failResult.errors.some(
        (e) =>
          e.path === "./action.ts" &&
          /forbidden sandbox pattern: import/.test(e.message)
      )
    );
  });
});
