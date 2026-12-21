import path from "node:path";
import readline from "node:readline";
import { Command } from "commander";
import { getCliVersion } from "../utils/package-info.js";
import { validateProject } from "./validate.js";
import { generateSnapshot } from "./snapshot.js";
import { readSkillDocument } from "./skill.js";
import { buildUnifiedOverview } from "./overview.js";
import { exportModelDataForMcp, request, withServer } from "./data-exploration.js";
import { fetchAiLogs, fetchExecutionLog, fetchExecutionLogs } from "./logs.js";
import { runAiCompare, runAiEval } from "./ai.js";

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method: string;
  params?: Record<string, any>;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export const MCP_PROTOCOL_VERSION = "2024-11-05";

export const MCP_TOOLS = [
  {
    name: "backant_overview",
    description:
      "Return the local Backant CLI state, authenticated accounts, registered local projects, and remote servers.",
    inputSchema: {
      type: "object",
      properties: {
        refresh: {
          type: "boolean",
          description: "Refresh remote server list from Backant Cloud (default: false)",
        },
      },
    },
  },
  {
    name: "backant_validate",
    description:
      "Validate a local Backant project (Contract v2 handler signatures, strict acyclic Flow DAGs, models, routes, jobs, services, assets).",
    inputSchema: {
      type: "object",
      properties: {
        projectDir: {
          type: "string",
          description: "Absolute or relative path to the Backant project directory (defaults to current working directory).",
        },
      },
    },
  },
  {
    name: "backant_snapshot",
    description:
      "Compile a deterministic JSON definition snapshot of a local Backant project without deploying.",
    inputSchema: {
      type: "object",
      properties: {
        projectDir: {
          type: "string",
          description: "Path to the Backant project directory (defaults to current working directory).",
        },
      },
    },
  },
  {
    name: "backant_skill_read",
    description:
      "Read the bundled Backant AI coding agent instructions (SKILL.md or a specific reference guide).",
    inputSchema: {
      type: "object",
      properties: {
        reference: {
          type: "string",
          enum: ["main", "project-definitions", "auth-and-email", "storage"],
          description: "Which bundled skill document to read (default: main).",
        },
      },
    },
  },
  {
    name: "backant_inspect_models",
    description:
      "List live MongoDB models on a Backant server environment using local CLI credentials.",
    inputSchema: {
      type: "object",
      properties: {
        server: { type: "string", description: "Target server ID or name." },
        env: {
          type: "string",
          enum: ["dev", "staging", "prod"],
          description: "Target environment (default: dev).",
        },
        staging: {
          type: "boolean",
          description: "Target the staging Backant stack instead of Cloud production.",
        },
      },
    },
  },
  {
    name: "backant_data_query",
    description:
      "Query live model records (read-only, sensitive fields redacted) from a Backant server environment.",
    inputSchema: {
      type: "object",
      required: ["model"],
      properties: {
        model: { type: "string", description: "Model name to query." },
        server: { type: "string", description: "Target server ID or name." },
        env: {
          type: "string",
          enum: ["dev", "staging", "prod"],
          description: "Target environment (default: dev).",
        },
        filter: {
          type: "string",
          description: "Optional Mongo-style JSON filter string, e.g. '{\"status\":\"open\"}'.",
        },
        sort: {
          type: "string",
          description: "Optional sort spec, e.g. 'createdAt:desc'.",
        },
        page: { type: "number", description: "Page number (default: 1)." },
        pageSize: { type: "number", description: "Records per page (1-100, default: 20)." },
        staging: {
          type: "boolean",
          description: "Target the staging Backant stack instead of Cloud production.",
        },
      },
    },
  },
  {
    name: "backant_logs_list",
    description:
      "List execution log summaries (read-only; omits request/response bodies) for a Backant server environment.",
    inputSchema: {
      type: "object",
      properties: {
        server: { type: "string", description: "Target server ID or name." },
        env: {
          type: "string",
          enum: ["dev", "staging", "prod"],
          description: "Target environment (default: dev).",
        },
        since: {
          type: "string",
          enum: ["30m", "1h", "24h", "7d", "30d"],
          description: "Relative time window.",
        },
        start: { type: "string", description: "Custom inclusive start ISO date (requires end)." },
        end: { type: "string", description: "Custom inclusive end ISO date (requires start)." },
        errors: { type: "boolean", description: "Only return executions with errors." },
        status: { type: "number", description: "Filter by HTTP response status code (100-599)." },
        trace: { type: "string", description: "Filter by request traceId (e.g. tr_...)." },
        page: { type: "number", description: "Page number (default: 1)." },
        pageSize: { type: "number", description: "Records per page (1-100, default: 50)." },
        staging: {
          type: "boolean",
          description: "Target the staging Backant stack instead of Cloud production.",
        },
      },
    },
  },
  {
    name: "backant_logs_get",
    description:
      "Fetch a single execution log with dbOperations, httpCalls, serviceCalls, consoleLogs, jobExecutions, error, and (in dev) redacted request/response bodies.",
    inputSchema: {
      type: "object",
      required: ["executionId"],
      properties: {
        executionId: { type: "string", description: "Execution ID to inspect." },
        server: { type: "string", description: "Target server ID or name." },
        env: {
          type: "string",
          enum: ["dev", "staging", "prod"],
          description: "Target environment (default: dev).",
        },
        staging: {
          type: "boolean",
          description: "Target the staging Backant stack instead of Cloud production.",
        },
      },
    },
  },
  {
    name: "backant_logs_ai",
    description:
      "Inspect AI model calls (provider, model, token usage, cache hits, USD cost, latency, errors) from recent execution logs.",
    inputSchema: {
      type: "object",
      properties: {
        server: { type: "string", description: "Target server ID or name." },
        env: {
          type: "string",
          enum: ["dev", "staging", "prod"],
          description: "Target environment (default: dev).",
        },
        since: {
          type: "string",
          enum: ["30m", "1h", "24h", "7d", "30d"],
          description: "Relative time window.",
        },
        errors: {
          type: "boolean",
          description: "Only return failed AI calls.",
        },
        model: {
          type: "string",
          description: "Filter by model or provider substring.",
        },
        staging: {
          type: "boolean",
          description: "Target the staging Backant stack instead of Cloud production.",
        },
      },
    },
  },
  {
    name: "backant_ai_compare",
    description:
      "Replay a recorded FlowRun AI span against multiple models in parallel (side-effect-free) and compare latency, tokens, costUsd, and schema validity.",
    inputSchema: {
      type: "object",
      required: ["runId", "spanId", "models"],
      properties: {
        runId: { type: "string", description: "Durable FlowRun ID." },
        spanId: { type: "string", description: "Recorded AICallSpan ID." },
        models: {
          type: "string",
          description: "Comma-separated model IDs (e.g. gemini/gemini-2.5-flash,qwen/qwen3-flash).",
        },
        logicalNodePath: { type: "string", description: "Optional logicalNodePath filter." },
        temperature: { type: "string", description: "Optional override temperature (0..2)." },
        thinking: { type: "string", description: "Optional override thinking level." },
        server: { type: "string", description: "Target server ID or name." },
        env: {
          type: "string",
          enum: ["dev", "staging", "prod"],
          description: "Target environment (default: dev).",
        },
        staging: {
          type: "boolean",
          description: "Target the staging Backant stack instead of Cloud production.",
        },
      },
    },
  },
  {
    name: "backant_ai_eval",
    description:
      "Run a dataset of AI regression cases (from a .jsonl/.json file or inline cases array) against one or more models and compare passRate, schemaPassRate, deterministic assertions, optional LLM-as-judge score, latency, and costUsd.",
    inputSchema: {
      type: "object",
      required: ["models"],
      properties: {
        dataset: {
          type: "string",
          description: "Optional path to a .jsonl or .json dataset file.",
        },
        cases: {
          type: "array",
          description:
            "Optional inline evaluation cases array ({ id, system, prompt, messages, schema, expect: { contains, notContains, regex, equals }, rubric }).",
          items: { type: "object" },
        },
        models: {
          type: "string",
          description:
            "Comma-separated model IDs (e.g. gemini/gemini-2.5-flash,qwen/qwen3-flash).",
        },
        schema: {
          type: "string",
          description: "Optional shared JSON Schema file path or inline JSON string.",
        },
        systemPrompt: {
          type: "string",
          description: "Optional shared system prompt string or file path.",
        },
        rubric: {
          type: "string",
          description: "Optional LLM-as-judge grading rubric.",
        },
        judgeModel: {
          type: "string",
          description: "Optional judge model ID (default: gemini/gemini-2.5-flash).",
        },
        temperature: {
          type: "string",
          description: "Optional override temperature (0..2).",
        },
        thinking: {
          type: "string",
          description: "Optional thinking level (none|minimal|low|medium|high).",
        },
        concurrency: {
          type: "string",
          description: "Optional parallel case concurrency (default: 4).",
        },
        server: { type: "string", description: "Target server ID or name." },
        env: {
          type: "string",
          enum: ["dev", "staging", "prod"],
          description: "Target environment (default: dev).",
        },
        staging: {
          type: "boolean",
          description: "Target the staging Backant stack instead of Cloud production.",
        },
      },
    },
  },
  {
    name: "backant_call_endpoint",
    description:
      "Invoke a live Backant runtime HTTP route on a server environment and return status, durationMs, traceId, headers, and parsed body.",
    inputSchema: {
      type: "object",
      required: ["path"],
      properties: {
        method: {
          type: "string",
          enum: ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"],
          description: "HTTP method (default: GET).",
        },
        path: {
          type: "string",
          description: "Route path relative to /:serverId/:env, e.g. '/hello' or '/api/orders'.",
        },
        server: { type: "string", description: "Target server ID or name." },
        env: {
          type: "string",
          enum: ["dev", "staging", "prod"],
          description: "Target environment (default: dev).",
        },
        query: {
          type: "object",
          description: "Optional query parameters as key-value pairs.",
        },
        headers: {
          type: "object",
          description: "Optional request headers.",
        },
        body: {
          description: "Optional JSON object/array or string request body.",
        },
        authToken: {
          type: "string",
          description: "Optional application user Bearer token for authenticated routes.",
        },
        asUser: {
          type: "string",
          description:
            "Non-prod only (dev/staging): automatically mint a short-lived test session token for an application user ('auto' for first active user, or an email/userId) using your platform developer credentials.",
        },
        staging: {
          type: "boolean",
          description: "Target the staging Backant stack instead of Cloud production.",
        },
      },
    },
  },
  {
    name: "backant_inspect_project",
    description:
      "Inspect a local Backant project's routes, models, jobs, flows, services, and assets in a single structured summary.",
    inputSchema: {
      type: "object",
      properties: {
        projectDir: {
          type: "string",
          description: "Path to the Backant project directory (defaults to current working directory).",
        },
      },
    },
  },
] as const;

const ALLOWED_HTTP_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);

function summarizeProjectSnapshot(projectDir: string) {
  const snapshot: any = generateSnapshot(projectDir);
  const routes = Array.isArray(snapshot?.routes) ? snapshot.routes : [];
  const models = Array.isArray(snapshot?.models) ? snapshot.models : [];
  const jobs = Array.isArray(snapshot?.jobs) ? snapshot.jobs : [];
  const flows = Array.isArray(snapshot?.flows) ? snapshot.flows : [];
  const services = Array.isArray(snapshot?.services) ? snapshot.services : [];
  const assets = Array.isArray(snapshot?.assets) ? snapshot.assets : [];

  return {
    projectDir,
    projectName: snapshot?.projectName || snapshot?.name,
    schemaVersion: snapshot?.schemaVersion,
    routes: routes.map((r: any) => ({
      method: r.method,
      path: r.path,
      auth: r.auth ?? r.requiresAuth ?? undefined,
      public: r.public ?? undefined,
      timeoutMs: r.timeoutMs ?? undefined,
    })),
    models: models.map((m: any) => ({
      name: m.modelName || m.name,
      fieldsCount: Array.isArray(m.fields) ? m.fields.length : 0,
      fields: Array.isArray(m.fields) ? m.fields.map((f: any) => f.name) : [],
    })),
    jobs: jobs.map((j: any) => ({
      name: j.name || j.id,
      schedule: j.schedule ?? j.cron ?? undefined,
      retries: j.retries ?? undefined,
    })),
    flows: flows.map((f: any) => ({
      name: f.name || f.id,
      trigger: f.trigger ?? undefined,
      nodesCount: Array.isArray(f.nodes) ? f.nodes.length : 0,
    })),
    services: services.map((s: any) => s.name || s.id || s),
    assets: assets.map((a: any) => a.name || a.id || a),
  };
}

async function callEndpointForMcp(args: Record<string, any>) {
  const rawMethod = typeof args.method === "string" && args.method ? args.method.toUpperCase() : "GET";
  if (!ALLOWED_HTTP_METHODS.has(rawMethod)) {
    throw new Error(`Unsupported HTTP method "${rawMethod}".`);
  }
  if (typeof args.path !== "string" || !args.path.trim()) {
    throw new Error("Missing required argument: path");
  }
  const rawPath = args.path.trim();
  if (/^https?:\/\//i.test(rawPath)) {
    throw new Error("path must be relative to /:serverId/:env, not a full URL.");
  }
  const normalizedPath = rawPath.startsWith("/") ? rawPath : `/${rawPath}`;

  const ctx = await withServer({
    server: args.server,
    env: args.env,
    ...(typeof args.url === "string" && args.url ? { url: args.url } : {}),
    ...(typeof args.token === "string" && args.token ? { token: args.token } : {}),
    ...(args.staging ? { url: "https://staging-api.backant.app" } : {}),
  });

  const baseUrl = ctx.apiUrl.endsWith("/api") ? ctx.apiUrl.slice(0, -4) : ctx.apiUrl;
  const targetUrl = new URL(
    `${baseUrl}/${encodeURIComponent(ctx.serverId)}/${encodeURIComponent(ctx.env)}${normalizedPath}`
  );

  if (args.query && typeof args.query === "object" && !Array.isArray(args.query)) {
    for (const [k, v] of Object.entries(args.query)) {
      if (v !== undefined && v !== null) {
        targetUrl.searchParams.set(k, String(v));
      }
    }
  }

  const headers: Record<string, string> = {};
  if (args.headers && typeof args.headers === "object" && !Array.isArray(args.headers)) {
    for (const [k, v] of Object.entries(args.headers)) {
      if (v !== undefined && v !== null) headers[k] = String(v);
    }
  }
  if (
    typeof args.authToken === "string" &&
    args.authToken.trim() &&
    !Object.keys(headers).some((k) => k.toLowerCase() === "authorization")
  ) {
    headers["Authorization"] = `Bearer ${args.authToken.trim()}`;
  } else if (
    typeof args.asUser === "string" &&
    args.asUser.trim() &&
    !Object.keys(headers).some((k) => k.toLowerCase() === "authorization")
  ) {
    if (ctx.env === "prod") {
      throw new Error("asUser impersonation is only allowed in dev or staging environments.");
    }
    const targetUser = args.asUser.trim();
    const impersonateBody =
      targetUser.toLowerCase() === "auto"
        ? {}
        : targetUser.includes("@")
          ? { email: targetUser }
          : { userId: targetUser };
    const mintRes = await request<any>(
      ctx,
      `/system/servers/${encodeURIComponent(ctx.serverId)}/application-auth/${encodeURIComponent(ctx.env)}/impersonate`,
      {
        method: "POST",
        body: JSON.stringify(impersonateBody),
      }
    );
    const mintedToken = mintRes?.data?.token;
    if (!mintedToken) {
      throw new Error("Failed to mint dev application user token.");
    }
    headers["Authorization"] = `Bearer ${mintedToken}`;
  }

  let bodyPayload: string | undefined;
  if (args.body !== undefined && rawMethod !== "GET" && rawMethod !== "HEAD") {
    if (typeof args.body === "string") {
      bodyPayload = args.body;
    } else {
      bodyPayload = JSON.stringify(args.body);
      if (!Object.keys(headers).some((k) => k.toLowerCase() === "content-type")) {
        headers["Content-Type"] = "application/json";
      }
    }
  }

  const startedAt = Date.now();
  const response = await fetch(targetUrl, {
    method: rawMethod,
    headers,
    ...(bodyPayload !== undefined ? { body: bodyPayload } : {}),
  });
  const durationMs = Date.now() - startedAt;

  const responseText = await response.text();
  let parsedBody: unknown = responseText;
  const contentType = response.headers.get("content-type") || "";
  if (contentType.includes("application/json") || responseText.trim().startsWith("{") || responseText.trim().startsWith("[")) {
    try {
      parsedBody = JSON.parse(responseText);
    } catch {
      parsedBody = responseText;
    }
  }

  const responseHeaders: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    if (key.toLowerCase() === "set-cookie") {
      responseHeaders[key] = "[REDACTED]";
    } else {
      responseHeaders[key] = value;
    }
  });

  const traceId =
    response.headers.get("x-trace-id") ||
    (parsedBody && typeof parsedBody === "object" && typeof (parsedBody as any).traceId === "string"
      ? (parsedBody as any).traceId
      : undefined);

  return {
    serverId: ctx.serverId,
    env: ctx.env,
    method: rawMethod,
    url: targetUrl.toString(),
    status: response.status,
    ok: response.ok,
    durationMs,
    ...(traceId ? { traceId } : {}),
    headers: responseHeaders,
    body: parsedBody,
  };
}

function textResult(
  payload: unknown,
  isError = false
): { content: Array<{ type: "text"; text: string }>; isError?: boolean } {
  const text = typeof payload === "string" ? payload : JSON.stringify(payload, null, 2);
  return {
    content: [{ type: "text" as const, text }],
    ...(isError ? { isError: true } : {}),
  };
}

export async function callMcpTool(
  name: string,
  args: Record<string, any> = {}
): Promise<{ content: Array<{ type: "text"; text: string }>; isError?: boolean }> {
  try {
    switch (name) {
      case "backant_overview": {
        const overview = await buildUnifiedOverview({
          forceRefresh: Boolean(args.refresh),
        });
        return textResult(overview);
      }
      case "backant_validate": {
        const projectDir = path.resolve(args.projectDir || process.cwd());
        const result = validateProject(projectDir);
        return textResult({ projectDir, ...result }, !result.valid);
      }
      case "backant_snapshot": {
        const projectDir = path.resolve(args.projectDir || process.cwd());
        const snapshot = generateSnapshot(projectDir);
        return textResult({ projectDir, snapshot });
      }
      case "backant_skill_read": {
        const ref = typeof args.reference === "string" && args.reference ? args.reference : "main";
        const content = readSkillDocument(ref);
        return textResult(content);
      }
      case "backant_inspect_models": {
        const data = await exportModelDataForMcp({
          server: args.server,
          env: args.env,
          ...(args.staging ? { url: "https://staging-api.backant.app" } : {}),
        });
        return textResult(data);
      }
      case "backant_data_query": {
        if (!args.model || typeof args.model !== "string") {
          return textResult("Missing required argument: model", true);
        }
        const data = await exportModelDataForMcp({
          model: args.model,
          server: args.server,
          env: args.env,
          filter: typeof args.filter === "string" ? args.filter : undefined,
          sort: typeof args.sort === "string" ? args.sort : undefined,
          page: typeof args.page === "number" ? args.page : undefined,
          pageSize: typeof args.pageSize === "number" ? args.pageSize : undefined,
          ...(args.staging ? { url: "https://staging-api.backant.app" } : {}),
        });
        return textResult(data);
      }
      case "backant_logs_list": {
        const data = await fetchExecutionLogs({
          server: args.server,
          env: args.env,
          since: typeof args.since === "string" ? args.since : undefined,
          start: typeof args.start === "string" ? args.start : undefined,
          end: typeof args.end === "string" ? args.end : undefined,
          errors: Boolean(args.errors),
          status: args.status !== undefined ? String(args.status) : undefined,
          trace: typeof args.trace === "string" ? args.trace : undefined,
          page: args.page !== undefined ? String(args.page) : undefined,
          pageSize: args.pageSize !== undefined ? String(args.pageSize) : undefined,
          ...(typeof args.url === "string" && args.url ? { url: args.url } : {}),
          ...(typeof args.token === "string" && args.token ? { token: args.token } : {}),
          ...(args.staging ? { url: "https://staging-api.backant.app" } : {}),
        });
        return textResult(data);
      }
      case "backant_logs_get": {
        if (!args.executionId || typeof args.executionId !== "string") {
          return textResult("Missing required argument: executionId", true);
        }
        const data = await fetchExecutionLog(args.executionId, {
          server: args.server,
          env: args.env,
          ...(typeof args.url === "string" && args.url ? { url: args.url } : {}),
          ...(typeof args.token === "string" && args.token ? { token: args.token } : {}),
          ...(args.staging ? { url: "https://staging-api.backant.app" } : {}),
        });
        return textResult(data);
      }
      case "backant_logs_ai": {
        const data = await fetchAiLogs({
          server: args.server,
          env: args.env,
          since: args.since,
          errors: Boolean(args.errors),
          model: args.model,
          ...(args.staging ? { url: "https://staging-api.backant.app" } : {}),
        });
        return textResult(data);
      }
      case "backant_ai_compare": {
        const data = await runAiCompare({
          runId: String(args.runId || ""),
          spanId: String(args.spanId || ""),
          models: String(args.models || ""),
          logicalNodePath: args.logicalNodePath,
          temperature: args.temperature,
          thinking: args.thinking,
          server: args.server,
          env: args.env,
          ...(args.staging ? { url: "https://staging-api.backant.app" } : {}),
        });
        return textResult(data);
      }
      case "backant_ai_eval": {
        const data = await runAiEval({
          dataset: typeof args.dataset === "string" ? args.dataset : undefined,
          cases: Array.isArray(args.cases) ? args.cases : undefined,
          models: String(args.models || ""),
          schema: typeof args.schema === "string" ? args.schema : undefined,
          systemPrompt:
            typeof args.systemPrompt === "string" ? args.systemPrompt : undefined,
          rubric: typeof args.rubric === "string" ? args.rubric : undefined,
          judgeModel:
            typeof args.judgeModel === "string" ? args.judgeModel : undefined,
          temperature:
            args.temperature !== undefined ? String(args.temperature) : undefined,
          thinking: typeof args.thinking === "string" ? args.thinking : undefined,
          concurrency:
            args.concurrency !== undefined ? String(args.concurrency) : undefined,
          server: args.server,
          env: args.env,
          ...(args.staging ? { url: "https://staging-api.backant.app" } : {}),
        });
        return textResult(data);
      }
      case "backant_call_endpoint": {
        const data = await callEndpointForMcp(args);
        return textResult(data);
      }
      case "backant_inspect_project": {
        const projectDir = path.resolve(args.projectDir || process.cwd());
        return textResult(summarizeProjectSnapshot(projectDir));
      }
      default:
        return textResult(`Unknown tool: ${name}`, true);
    }
  } catch (error: any) {
    return textResult(error?.message || String(error), true);
  }
}

export async function handleMcpMessage(
  msg: JsonRpcRequest
): Promise<JsonRpcResponse | null> {
  const id = msg.id ?? null;

  // JSON-RPC notifications have no id and must not receive a response
  if (msg.method === "notifications/initialized" || msg.id === undefined) {
    return null;
  }

  switch (msg.method) {
    case "initialize":
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {
            tools: {},
          },
          serverInfo: {
            name: "backant-mcp",
            version: getCliVersion(),
          },
        },
      };
    case "ping":
      return { jsonrpc: "2.0", id, result: {} };
    case "tools/list":
      return {
        jsonrpc: "2.0",
        id,
        result: { tools: MCP_TOOLS },
      };
    case "tools/call": {
      const toolName = String(msg.params?.name || "");
      const toolArgs =
        msg.params?.arguments && typeof msg.params.arguments === "object"
          ? msg.params.arguments
          : {};
      const result = await callMcpTool(toolName, toolArgs);
      return { jsonrpc: "2.0", id, result };
    }
    default:
      return {
        jsonrpc: "2.0",
        id,
        error: {
          code: -32601,
          message: `Method not found: ${msg.method}`,
        },
      };
  }
}

export function startMcpStdioServer(): void {
  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;

    let parsed: JsonRpcRequest;
    try {
      parsed = JSON.parse(trimmed) as JsonRpcRequest;
    } catch {
      const parseErr: JsonRpcResponse = {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error: invalid JSON" },
      };
      process.stdout.write(JSON.stringify(parseErr) + "\n");
      return;
    }

    void handleMcpMessage(parsed).then((response) => {
      if (response) {
        process.stdout.write(JSON.stringify(response) + "\n");
      }
    });
  });
}

export const mcpCommand = new Command("mcp")
  .description("Run the built-in Backant Model Context Protocol (MCP) stdio server for AI agents")
  .addHelpText(
    "after",
    `
Examples:
  backant mcp                     Start stdio MCP server (for Claude Code, Cursor, Antigravity, Codex)

MCP Client Config (JSON):
  {
    "mcpServers": {
      "backant": {
        "command": "npx",
        "args": ["-y", "backant-cli", "mcp"]
      }
    }
  }
`
  )
  .action(() => {
    startMcpStdioServer();
  });
