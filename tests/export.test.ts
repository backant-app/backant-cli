import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { initializeProject } from "../src/commands/init.js";
import { exportProject } from "../src/commands/export.js";
import { generateSnapshot } from "../src/commands/snapshot.js";
import { analyzeSnapshot, selectArchitecture } from "../src/exporter/analyzer.js";
import { compileStandaloneFiles } from "../src/exporter/compiler.js";

describe("backant export — deterministic, self-verifying standalone compiler", () => {
  it("produces byte-for-byte deterministic output, omits unused deps on minimal project, and protects existing output dir without --force", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "backant-export-min-"));
    try {
      const projectDir = initializeProject("minimal-api", tmpDir);
      const snapshot = generateSnapshot(projectDir);
      const analysis = analyzeSnapshot(snapshot);
      const arch = selectArchitecture(analysis);

      assert.equal(arch.queue, "none");
      assert.equal(arch.storage, "none");
      assert.equal(arch.pdf, "none");
      assert.equal(arch.stt, "none");

      const run1 = compileStandaloneFiles(snapshot, analysis, arch);
      const run2 = compileStandaloneFiles(snapshot, analysis, arch);
      assert.deepEqual(run1, run2, "Compiler output must be strictly deterministic");

      const pkg = JSON.parse(run1.find((f) => f.path === "package.json")!.content);
      assert.equal(pkg.dependencies.bullmq, undefined);
      assert.equal(pkg.dependencies.ioredis, undefined);
      assert.equal(pkg.dependencies["@aws-sdk/client-s3"], undefined);
      assert.equal(pkg.dependencies.jexl, undefined);

      const outDir = path.join(tmpDir, "standalone");
      const result = exportProject(projectDir, { out: outDir, skipInstall: true });
      assert.equal(result.success, true);
      assert.equal(result.verification.backantDependencies, 0);
      assert.equal(
        result.verification.checks.find((c) => c.name === "npm install")?.status,
        "skipped"
      );

      // Must refuse overwriting non-empty directory without --force
      assert.throws(
        () => exportProject(projectDir, { out: outDir, skipInstall: true }),
        /not empty/i
      );

      // Succeeds with --force
      const forced = exportProject(projectDir, { out: outDir, skipInstall: true, force: true });
      assert.equal(forced.success, true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("refuses to export flow start rules and ctx.flows, which exported code would ignore", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "backant-export-rules-"));
    try {
      const snapshot = generateSnapshot(initializeProject("ruled-api", tmpDir));
      const flowDef: any = {
        id: "ruled",
        file: { entry: "flows/ruled/flow.json" },
        flow: {
          singleton: { key: "trigger.id" },
          onUncertainAiCall: "stop",
          maxCostUsd: 3,
          entry: "work",
          nodes: {
            work: {
              id: "work",
              type: "action",
              nodeName: "work",
              code: 'export default async function (ctx, input) { return ctx.flows.start("ruled"); }',
            },
          },
        },
      };
      const codes = analyzeSnapshot({ ...snapshot, flows: [flowDef] }).blockers.map((b) => b.code);
      assert.deepEqual(codes, [
        "FLOW_AI_CALL_RULE_NOT_EXPORTABLE",
        "FLOW_SPENDING_LIMIT_NOT_EXPORTABLE",
        "FLOW_START_RULES_NOT_EXPORTABLE",
        "CTX_FLOWS_NOT_EXPORTABLE",
      ]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("exports full applicationAuth (SaaS/RBAC/MFA/Org), LLM/Email/CSV/JSON services, and Live Query with behavioral parity", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "backant-export-parity-"));
    try {
      const projectDir = initializeProject("full-saas-app", tmpDir, { template: "saas" });
      const cfgPath = path.join(projectDir, "backant.config.json");
      const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
      cfg.applicationAuth = {
        enabled: true,
        template: "saas",
        organizationsEnabled: true,
        dataAccessMode: "deny-unconfigured",
        customPolicies: {
          orgAdmin: { organizationRequired: true, organizationRoles: ["admin", "owner"] },
        },
        dataPolicies: {
          Task: {
            read: { scope: "organization", organizationField: "organizationId" },
            create: { scope: "organization", organizationField: "organizationId", policies: ["orgAdmin"] },
            update: { scope: "organization", organizationField: "organizationId" },
            delete: { scope: "organization", organizationField: "organizationId", policies: ["orgAdmin"] },
          },
        },
      };
      fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));

      // Add an action using llm, email, csv, and json services
      fs.writeFileSync(
        path.join(projectDir, "routes", "hello", "action.ts"),
        `export default async function (ctx: any) {
  const csv = await ctx.services.csv.export({ rows: [{ a: 1 }] });
  const json = await ctx.services.json.export({ data: { ok: true } });
  return { ok: true, hasLlm: Boolean(ctx.services.llm), hasEmail: Boolean(ctx.services.email), csvSize: csv.buffer.length, jsonSize: json.buffer.length };
}\n`
      );
      fs.writeFileSync(
        path.join(projectDir, "services", "llm.json"),
        JSON.stringify({ enabled: true, defaultProvider: "openai", providers: { openai: { configByEnv: { dev: {} } } } }, null, 2)
      );
      fs.writeFileSync(
        path.join(projectDir, "services", "email.json"),
        JSON.stringify({ enabled: true, defaultProvider: "resend", providers: { resend: { configByEnv: { dev: { from: "noreply@example.com" } } } } }, null, 2)
      );
      fs.writeFileSync(
        path.join(projectDir, "services", "csv.json"),
        JSON.stringify({ enabled: true, defaultProvider: "builtin", providers: { builtin: { configByEnv: { dev: {} } } } }, null, 2)
      );
      fs.writeFileSync(
        path.join(projectDir, "services", "json.json"),
        JSON.stringify({ enabled: true, defaultProvider: "builtin", providers: { builtin: { configByEnv: { dev: {} } } } }, null, 2)
      );

      const outDir = path.join(tmpDir, "standalone-saas");
      const result = exportProject(projectDir, { out: outDir, skipInstall: true });
      assert.equal(result.success, true);
      assert.equal(result.analysis.blockers.length, 0);
      assert.equal(result.architecture.auth, "standalone-jwt-rbac-mfa-org");
      assert.equal(result.architecture.liveQuery, "sse-broadcaster");
      assert.ok(result.generatedFiles.includes("src/lib/auth-totp.ts"));
      assert.ok(result.generatedFiles.includes("src/lib/auth-policy.ts"));
      assert.ok(result.generatedFiles.includes("src/lib/auth-router.ts"));
      assert.ok(result.generatedFiles.includes("src/lib/live-query.ts"));
      assert.ok(result.generatedFiles.includes("src/lib/llm.ts"));
      assert.ok(result.generatedFiles.includes("src/lib/email.ts"));
      assert.ok(result.generatedFiles.includes("src/lib/data-export-services.ts"));

      // Behavioral parity checks on emitted auth-totp.ts and auth-policy.ts via TypeScript transpile
      const ts = await import("typescript");
      const loadTs = async (rel: string) => {
        const src = fs.readFileSync(path.join(outDir, rel), "utf8");
        const js = ts.default.transpileModule(src, {
          compilerOptions: { module: ts.default.ModuleKind.ESNext, target: ts.default.ScriptTarget.ES2022 },
        }).outputText;
        return import(`data:text/javascript;base64,${Buffer.from(js).toString("base64")}`);
      };

      const totp = await loadTs("src/lib/auth-totp.ts");
      const secret = totp.generateTotpSecret();
      const code = totp.generateTotpCode(secret);
      assert.equal(totp.verifyTotpCode(secret, code), true);
      assert.equal(totp.verifyTotpCode(secret, "000000"), false);
      assert.equal(totp.hashMfaRecoveryCode("ABCD"), totp.hashMfaRecoveryCode(" abcd "));

      // Verify auth-policy.ts enforces deny-unconfigured, wildcard permissions, and tenant scoping
      const policySrc = fs
        .readFileSync(path.join(outDir, "src/lib/auth-policy.ts"), "utf8")
        .replace(
          'import { HttpActionError } from "./context.js";',
          "class HttpActionError extends Error { constructor(public status: number, public code: string, m: string) { super(m); } }"
        );
      const policyJs = ts.default.transpileModule(policySrc, {
        compilerOptions: { module: ts.default.ModuleKind.ESNext, target: ts.default.ScriptTarget.ES2022 },
      }).outputText;
      const policy = await import(`data:text/javascript;base64,${Buffer.from(policyJs).toString("base64")}`);

      const unauthDecision = policy.authorizeApplicationAccess({ required: true }, undefined, undefined);
      assert.equal(unauthDecision.allowed, false);
      assert.equal(unauthDecision.status, 401);
      assert.equal(unauthDecision.code, "AUTH_REQUIRED");

      const wildcardDecision = policy.authorizeApplicationAccess(
        { permissions: ["tasks:write"] },
        { id: "u1", email: "a@b.com", roles: ["user"], permissions: ["tasks:*"] },
        undefined
      );
      assert.equal(wildcardDecision.allowed, true);

      // Organization scoping on Task.read
      const scoped = policy.enforceModelAccess(
        "Task",
        "read",
        { status: "todo" },
        undefined,
        {
          user: { id: "u1", email: "a@b.com", roles: ["user"], permissions: [] },
          organization: { id: "org_1", roles: ["member"], permissions: [] },
        }
      );
      assert.deepEqual(scoped.query, { $and: [{ status: "todo" }, { organizationId: "org_1" }] });

      // Cross-tenant write rejected with 403 FORBIDDEN
      assert.throws(
        () =>
          policy.enforceModelAccess(
            "Task",
            "create",
            {},
            { title: "Hack", organizationId: "org_2" },
            {
              user: { id: "u1", email: "a@b.com", roles: ["user"], permissions: [] },
              organization: { id: "org_1", roles: ["admin"], permissions: [] },
            }
          ),
        (err: any) => err?.status === 403 && err?.code === "FORBIDDEN"
      );

      // Unconfigured model denied under deny-unconfigured
      assert.throws(
        () =>
          policy.enforceModelAccess(
            "SecretModel",
            "read",
            {},
            undefined,
            { user: { id: "u1", email: "a@b.com", roles: ["user"], permissions: [] } }
          ),
        (err: any) => err?.status === 403
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("extracts secret keys into .env.example without ever leaking secret values", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "backant-export-sec-"));
    try {
      const projectDir = initializeProject("secret-app", tmpDir);
      fs.writeFileSync(
        path.join(projectDir, "routes", "hello", "action.ts"),
        `export default async function (ctx: any) { return { hasKey: Boolean(ctx.secrets.STRIPE_API_KEY) }; }\n`
      );
      const outDir = path.join(tmpDir, "out");
      exportProject(projectDir, { out: outDir, skipInstall: true });
      const envExample = fs.readFileSync(path.join(outDir, ".env.example"), "utf8");
      assert.match(envExample, /^STRIPE_API_KEY=$/m);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("exports Durable Flow Execution Engine (flow_runs, flow_node_runs, flow_outbox, BullMQ worker, checkpoint skip, colon-free jobIds) with zero Backant deps", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "backant-export-durable-flow-"));
    try {
      const projectDir = initializeProject("durable-flow-app", tmpDir);
      fs.mkdirSync(path.join(projectDir, "flows", "order-pipeline"), { recursive: true });
      fs.writeFileSync(
        path.join(projectDir, "flows", "order-pipeline", "flow.json"),
        JSON.stringify(
          {
            entry: "trig",
            flowDeadlineMs: 120000,
            nodes: {
              trig: { id: "trig", type: "trigger", nodeName: "trig", next: { nodeId: "step1" } },
              step1: {
                id: "step1",
                type: "action",
                nodeName: "chargeCard",
                timeoutMs: 30000,
                code: `export default async function (ctx, input) {
                  return { charged: (input.amount || 10) * 2, idem: ctx.idempotencyKey };
                }`,
                next: { nodeId: "waitStep" },
              },
              waitStep: {
                id: "waitStep",
                type: "delay",
                nodeName: "waitStep",
                delayMs: 5000,
                next: { nodeId: "step2" },
              },
              step2: {
                id: "step2",
                type: "action",
                nodeName: "notifyUser",
                inputMapping: { charged: "results.chargeCard.charged" },
                code: `export default async function (ctx, input) {
                  return { notified: true, charged: input.charged, tags: ["x", "y"] };
                }`,
                next: { nodeId: "tagLoop" },
              },
              tagLoop: {
                id: "tagLoop",
                type: "loop",
                nodeName: "tagLoop",
                over: "results.notifyUser.tags",
                maxConcurrency: 2,
                rateLimit: { maxRequests: 5, perMs: 1000 },
                body: {
                  entry: "syncTag",
                  nodes: {
                    syncTag: {
                      id: "syncTag",
                      type: "action",
                      nodeName: "syncTag",
                      inputMapping: { tag: "scope.item", idx: "scope.index" },
                      code: `export default async function (ctx, input) {
                        return { synced: input.tag, idx: input.idx };
                      }`,
                    },
                  },
                },
              },
            },
          },
          null,
          2
        )
      );
      fs.mkdirSync(path.join(projectDir, "routes", "orders"), { recursive: true });
      fs.writeFileSync(
        path.join(projectDir, "routes", "orders", "route.json"),
        JSON.stringify(
          {
            method: "POST",
            path: "/orders",
            flow: "order-pipeline",
          },
          null,
          2
        )
      );

      const outDir = path.join(tmpDir, "standalone-flow");
      const result = exportProject(projectDir, { out: outDir, skipInstall: true });
      assert.equal(result.success, true);
      assert.equal(result.verification.backantDependencies, 0);
      assert.equal(result.architecture.queue, "bullmq-redis");
      assert.ok(result.generatedFiles.includes("src/lib/flow-engine.ts"));
      assert.ok(result.generatedFiles.includes("src/flows/order-pipeline.ts"));

      const pkg = JSON.parse(fs.readFileSync(path.join(outDir, "package.json"), "utf8"));
      assert.ok(pkg.dependencies.bullmq, "Flow projects must include bullmq");
      assert.ok(pkg.dependencies.ioredis, "Flow projects must include ioredis");
      assert.ok(pkg.dependencies.jexl, "Flow projects with inputMapping must include jexl");

      const engineSrc = fs.readFileSync(path.join(outDir, "src/lib/flow-engine.ts"), "utf8");
      assert.match(engineSrc, /FLOW_RUNS_COLLECTION = "flow_runs"/);
      assert.match(engineSrc, /FLOW_NODE_RUNS_COLLECTION = "flow_node_runs"/);
      assert.match(engineSrc, /FLOW_OUTBOX_COLLECTION = "flow_outbox"/);
      assert.match(engineSrc, /FLOW_EXECUTION_QUEUE = "flow-execution-queue"/);
      assert.match(engineSrc, /\/flows\/runs\/:runId\/cancel/);
      assert.match(engineSrc, /\/flows\/runs\/:runId\/resume/);
      assert.match(engineSrc, /\/flows\/runs\/:runId\/replay/);
      assert.match(engineSrc, /export async function runWithConcurrencyAndPacing/);

      const flowFileSrc = fs.readFileSync(path.join(outDir, "src/flows/order-pipeline.ts"), "utf8");
      assert.match(flowFileSrc, /runWithConcurrencyAndPacing\(__arr/);
      assert.match(flowFileSrc, /const scope: Record<string, any> = \{ item: __item, index: __idx \}/);

      const routesSrc = fs.readFileSync(path.join(outDir, "src/routes/index.ts"), "utf8");
      assert.match(routesSrc, /res\.status\(202\)\.json/);
      assert.match(routesSrc, /wrapFlowTrigger\("order-pipeline"\)/);

      // Verify helper parity (colon-free BullMQ jobId + retry-stable idempotency key)
      const ts = await import("typescript");
      const helperOnlySrc = engineSrc
        .split("\n")
        .filter((l) => !l.startsWith("import "))
        .join("\n")
        .slice(0, engineSrc.indexOf("async function withMongoTx"));
      const helperJs = ts.default.transpileModule(helperOnlySrc, {
        compilerOptions: { module: ts.default.ModuleKind.ESNext, target: ts.default.ScriptTarget.ES2022 },
      }).outputText;
      const helpers = await import(`data:text/javascript;base64,${Buffer.from(helperJs).toString("base64")}`);

      const jobId = helpers.buildFlowBullJobId("run:abc:123", "resume", 2);
      assert.equal(jobId.includes(":"), false);
      assert.equal(jobId, "flow_run_abc_123_resume_2");
      assert.equal(helpers.buildNodeIdempotencyKey("run_1", "loop[0].step1"), "run_1_loop[0].step1");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
