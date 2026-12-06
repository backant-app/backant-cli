import path from "node:path";
import readline from "node:readline";
import { Command } from "commander";
import { getCliVersion } from "../utils/package-info.js";
import { validateProject } from "./validate.js";
import { generateSnapshot } from "./snapshot.js";
import { readSkillDocument } from "./skill.js";
import { buildUnifiedOverview } from "./overview.js";
import { exportModelDataForMcp } from "./data-exploration.js";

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
] as const;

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
