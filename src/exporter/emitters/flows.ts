import type { StudioSnapshot } from "../../commands/snapshot.js";
import type { GeneratedFile } from "../types.js";

export function toSafeIdentifier(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  return /^[0-9]/.test(cleaned) ? `_${cleaned}` : cleaned || "item";
}

function stripExportDefault(code: string): string {
  // Turn `export default async function (ctx, input)` into `async function (ctx: any, input: any)`
  const trimmed = code.trim();
  const replaced = trimmed.replace(
    /export\s+default\s+(async\s+)?function(\s+[a-zA-Z0-9_$]*)?\s*\(([^)]*)\)/,
    (_m, isAsync, _name, params) => {
      const typedParams = params
        .split(",")
        .map((p: string) => p.trim())
        .filter(Boolean)
        .map((p: string) => (p.includes(":") ? p : `${p}: any`))
        .join(", ");
      return `${isAsync || "async "}function (${typedParams})`;
    }
  );
  return replaced;
}

function emitSubgraphStatements(
  entryId: string,
  nodes: Record<string, any>,
  actionFnMap: Map<string, string>,
  indent = "  "
): string {
  const visited = new Set<string>();

  function emitFrom(nodeId: string | undefined, pad: string): string {
    if (!nodeId || !nodes[nodeId]) return "";
    if (visited.has(`${pad}:${nodeId}`)) return "";
    visited.add(`${pad}:${nodeId}`);

    const node = nodes[nodeId];
    const nextId: string | undefined = node.next?.nodeId;

    switch (node.type) {
      case "trigger": {
        return emitFrom(nextId, pad);
      }
      case "action": {
        const fnName = actionFnMap.get(nodeId)!;
        const step = `${pad}lastResult = await ${fnName}(flowCtx, lastResult);\n${pad}results[${JSON.stringify(node.nodeName || nodeId)}] = lastResult;\n`;
        return step + emitFrom(nextId, pad);
      }
      case "delay": {
        const ms = Number(node.delayMs || 0);
        const step = `${pad}await new Promise((r) => setTimeout(r, ${ms}));\n`;
        return step + emitFrom(nextId, pad);
      }
      case "if": {
        const cond = JSON.stringify(String(node.condition || "false"));
        const thenCode = emitFrom(node.then?.nodeId, pad + "  ");
        const elseCode = node.else?.nodeId ? emitFrom(node.else.nodeId, pad + "  ") : "";
        let block = `${pad}if (Boolean(await jexl.eval(${cond}, evalScope()))) {\n${thenCode}${pad}}`;
        if (elseCode) {
          block += ` else {\n${elseCode}${pad}}`;
        }
        block += "\n";
        return block + emitFrom(nextId, pad);
      }
      case "switch": {
        const expr = JSON.stringify(String(node.expression || "''"));
        const cases = Array.isArray(node.cases) ? node.cases : [];
        let block = `${pad}switch (await jexl.eval(${expr}, evalScope())) {\n`;
        for (const c of cases) {
          block += `${pad}  case ${JSON.stringify(c.value)}: {\n`;
          block += emitFrom(c.target?.nodeId, pad + "    ");
          block += `${pad}    break;\n${pad}  }\n`;
        }
        if (node.default?.nodeId) {
          block += `${pad}  default: {\n`;
          block += emitFrom(node.default.nodeId, pad + "    ");
          block += `${pad}    break;\n${pad}  }\n`;
        }
        block += `${pad}}\n`;
        return block + emitFrom(nextId, pad);
      }
      case "parallel": {
        const branches = Array.isArray(node.branches) ? node.branches : [];
        const branchSnippets = branches.map((b: any) => {
          const inner = emitFrom(b.entry, pad + "    ");
          return `${pad}  (async () => {\n${inner}${pad}    return lastResult;\n${pad}  })()`;
        });
        const step = `${pad}lastResult = await Promise.all([\n${branchSnippets.join(",\n")}\n${pad}]);\n${pad}results[${JSON.stringify(node.nodeName || nodeId)}] = lastResult;\n`;
        return step + emitFrom(nextId, pad);
      }
      case "retry": {
        const maxAttempts = Math.max(1, Number(node.maxAttempts || 3));
        const backoffMs = Math.max(0, Number(node.backoffMs || 100));
        const inner = node.subgraph?.entry
          ? emitSubgraphStatements(node.subgraph.entry, node.subgraph.nodes || {}, actionFnMap, pad + "    ")
          : "";
        const step = `${pad}for (let attempt = 1; attempt <= ${maxAttempts}; attempt++) {\n${pad}  try {\n${inner}${pad}    break;\n${pad}  } catch (err) {\n${pad}    if (attempt === ${maxAttempts}) throw err;\n${pad}    await new Promise((r) => setTimeout(r, ${backoffMs} * attempt));\n${pad}  }\n${pad}}\n`;
        return step + emitFrom(nextId, pad);
      }
      case "loop": {
        const overExpr = JSON.stringify(String(node.over || "[]"));
        const inner = node.subgraph?.entry
          ? emitSubgraphStatements(node.subgraph.entry, node.subgraph.nodes || {}, actionFnMap, pad + "  ")
          : "";
        const step = `${pad}const __items = (await jexl.eval(${overExpr}, evalScope())) || [];\n${pad}for (const __item of Array.isArray(__items) ? __items : []) {\n${pad}  vars.item = __item;\n${inner}${pad}}\n`;
        return step + emitFrom(nextId, pad);
      }
      case "subflow": {
        const targetFlowId = JSON.stringify(String(node.flowId || ""));
        const step = `${pad}if (typeof flowCtx.runSubflow === "function") {\n${pad}  lastResult = await flowCtx.runSubflow(${targetFlowId}, flowCtx);\n${pad}  results[${JSON.stringify(node.nodeName || nodeId)}] = lastResult;\n${pad}}\n`;
        return step + emitFrom(nextId, pad);
      }
      case "human": {
        const assignee = JSON.stringify(String(node.assignee || "unassigned"));
        const step = `${pad}lastResult = { status: "awaiting_human_approval", nodeId: ${JSON.stringify(nodeId)}, assignee: ${assignee}, input: lastResult };\n${pad}results[${JSON.stringify(node.nodeName || nodeId)}] = lastResult;\n${pad}return lastResult;\n`;
        return step;
      }
      default:
        return emitFrom(nextId, pad);
    }
  }

  return emitFrom(entryId, indent);
}

function collectActionsRecursive(
  nodes: Record<string, any> | undefined,
  actionDecls: string[],
  actionFnMap: Map<string, string>
): void {
  if (!nodes) return;
  for (const key of Object.keys(nodes).sort()) {
    const node = nodes[key];
    if (!node || typeof node !== "object") continue;
    if (node.type === "action" && typeof node.code === "string") {
      const fnName = `nodeAction_${toSafeIdentifier(key)}`;
      actionFnMap.set(key, fnName);
      actionDecls.push(`const ${fnName} = ${stripExportDefault(node.code)};`);
    }
    if (node.subgraph?.nodes) {
      collectActionsRecursive(node.subgraph.nodes, actionDecls, actionFnMap);
    }
    if (Array.isArray(node.branches)) {
      for (const b of node.branches) {
        if (b?.nodes) collectActionsRecursive(b.nodes, actionDecls, actionFnMap);
      }
    }
  }
}

export function emitFlows(
  flows: NonNullable<StudioSnapshot["flows"]>,
  usesFlowExpressions: boolean
): GeneratedFile[] {
  const sorted = [...flows].sort((a, b) => a.id.localeCompare(b.id));
  if (sorted.length === 0) return [];

  const files: GeneratedFile[] = [];

  for (const flowDef of sorted) {
    const actionDecls: string[] = [];
    const actionFnMap = new Map<string, string>();
    collectActionsRecursive(flowDef.flow?.nodes, actionDecls, actionFnMap);

    const body = emitSubgraphStatements(
      flowDef.flow.entry,
      flowDef.flow.nodes || {},
      actionFnMap,
      "  "
    );

    const jexlImport = usesFlowExpressions ? `import jexl from "jexl";\n` : "";
    const evalScopeHelper = usesFlowExpressions
      ? `  const evalScope = () => ({ trigger, results, vars, input: lastResult });\n`
      : "";

    const content = `${jexlImport}import type { BackantContext } from "../lib/context.js";

${actionDecls.join("\n\n")}

export async function runFlow_${toSafeIdentifier(flowDef.id)}(ctx: BackantContext): Promise<any> {
  const trigger = {
    body: ctx.req.body,
    params: ctx.req.params,
    query: ctx.req.query,
    headers: ctx.req.headers,
  };
  const results: Record<string, any> = {};
  const vars: Record<string, any> = {};
  let lastResult: any = trigger.body;
  const flowCtx = {
    ...ctx,
    trigger,
    results,
    vars,
    env: { env: ctx.env },
  };
${evalScopeHelper}${body}  return lastResult;
}
`;
    files.push({
      path: `src/flows/${flowDef.id}.ts`,
      content,
    });
  }

  const imports = sorted
    .map((f) => `import { runFlow_${toSafeIdentifier(f.id)} } from "./${f.id}.js";`)
    .join("\n");
  const mapEntries = sorted
    .map((f) => `  ${JSON.stringify(f.id)}: runFlow_${toSafeIdentifier(f.id)},`)
    .join("\n");

  files.push({
    path: "src/flows/index.ts",
    content: `import type { BackantContext } from "../lib/context.js";
${imports}

export const flows: Record<string, (ctx: BackantContext) => Promise<any>> = {
${mapEntries}
};
`,
  });

  return files;
}
