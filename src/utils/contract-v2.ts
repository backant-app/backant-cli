/**
 * Backant Contract v2 Lexical Inspector, Migrator & Breaking-Change Catalog
 *
 * Zero external runtime dependencies (safe for global `npm install -g backant-cli`).
 */

export const CONTRACT_V2_SCHEMA_VERSION = 2;
export const CONTRACT_V2_DIAGNOSTIC_UNTIL = "0.8.0";

export interface ContractV2Violation {
  code: string;
  message: string;
}

export interface BreakingChangeNotice {
  version: string;
  untilVersion: string;
  title: string;
  summary: string[];
  actionCommand: string;
}

export const BREAKING_CHANGES_CATALOG: readonly BreakingChangeNotice[] = [
  {
    version: "0.5.20",
    untilVersion: CONTRACT_V2_DIAGNOSTIC_UNTIL,
    title: "Contract v2 (schemaVersion: 2) — Unified (ctx) Handler & Strict Flow DAGs",
    summary: [
      "HTTP route actions now use 'export default async function (ctx)' instead of '(req, res)'.",
      "Read request data from 'ctx.req.{body,params,query,headers,files,user}' and return values via 'return data' or 'return ctx.json(data, status)'.",
      "Capabilities are unified across Routes, Flows, and Jobs: 'ctx.models', 'ctx.services', 'ctx.assets', 'ctx.jobs', 'ctx.secrets'.",
      "Retired 'this.*', 'res.json()', and raw 'ctx.db.collection()' emit [MIGRATE-V2-*] diagnostics through v0.8.0.",
      "Flows now enforce strict DAG acyclicity ([FLOW-DAG-001]); use 'loop' or 'retry' nodes for iteration.",
    ],
    actionCommand: "backant migrate && backant validate",
  },
];

function parseSemverTuple(v: string): [number, number, number] {
  const clean = v.trim().replace(/^v/i, "").split("-")[0];
  const parts = clean.split(".").map((n) => Number.parseInt(n, 10) || 0);
  return [parts[0] || 0, parts[1] || 0, parts[2] || 0];
}

function compareSemver(a: string, b: string): number {
  const pa = parseSemverTuple(a);
  const pb = parseSemverTuple(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

/**
 * Returns breaking change notices applicable when upgrading from `fromVersion` to `toVersion`,
 * while `toVersion` is still at or before `untilVersion`.
 */
export function getApplicableBreakingChanges(
  fromVersion: string,
  toVersion: string
): BreakingChangeNotice[] {
  return BREAKING_CHANGES_CATALOG.filter(
    (entry) =>
      compareSemver(fromVersion, entry.version) < 0 &&
      compareSemver(toVersion, entry.version) >= 0 &&
      compareSemver(toVersion, entry.untilVersion) <= 0
  );
}

/**
 * Replaces comments and string/template literal contents with spaces while preserving
 * exact character offsets and newlines so downstream scanners never match inside comments/strings.
 */
export function maskCommentsAndStrings(source: string): string {
  const out = source.split("");
  const len = source.length;
  let i = 0;

  const blankChar = (idx: number) => {
    if (out[idx] !== "\n" && out[idx] !== "\r") {
      out[idx] = " ";
    }
  };

  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];

    // Single-line comment
    if (ch === "/" && next === "/") {
      blankChar(i);
      blankChar(i + 1);
      i += 2;
      while (i < len && source[i] !== "\n") {
        blankChar(i);
        i++;
      }
      continue;
    }

    // Multi-line comment
    if (ch === "/" && next === "*") {
      blankChar(i);
      blankChar(i + 1);
      i += 2;
      while (i < len && !(source[i] === "*" && source[i + 1] === "/")) {
        blankChar(i);
        i++;
      }
      if (i < len) {
        blankChar(i);
        if (i + 1 < len) blankChar(i + 1);
        i += 2;
      }
      continue;
    }

    // Single or double quoted string
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i++; // keep opening quote
      while (i < len && source[i] !== quote) {
        if (source[i] === "\\") {
          blankChar(i);
          if (i + 1 < len) blankChar(i + 1);
          i += 2;
          continue;
        }
        if (source[i] === "\n") break;
        blankChar(i);
        i++;
      }
      if (i < len && source[i] === quote) i++; // keep closing quote
      continue;
    }

    // Template literal (mask literal segments; step over ${...} simply by masking content)
    if (ch === "`") {
      i++; // keep opening backtick
      while (i < len && source[i] !== "`") {
        if (source[i] === "\\") {
          blankChar(i);
          if (i + 1 < len) blankChar(i + 1);
          i += 2;
          continue;
        }
        blankChar(i);
        i++;
      }
      if (i < len && source[i] === "`") i++;
      continue;
    }

    i++;
  }

  return out.join("");
}

function splitTopLevelParams(paramList: string): string[] {
  const params: string[] = [];
  let depth = 0;
  let current = "";
  for (let i = 0; i < paramList.length; i++) {
    const ch = paramList[i];
    if (ch === "(" || ch === "{" || ch === "[" || ch === "<") depth++;
    else if (ch === ")" || ch === "}" || ch === "]" || ch === ">") depth = Math.max(0, depth - 1);
    if (ch === "," && depth === 0) {
      if (current.trim()) params.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim()) params.push(current.trim());
  return params;
}

function findMatchingParen(source: string, openParenIdx: number): number {
  let depth = 0;
  for (let i = openParenIdx; i < source.length; i++) {
    if (source[i] === "(") depth++;
    else if (source[i] === ")") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

export function extractDefaultFunctionSignature(maskedSource: string): {
  matchStart: number;
  openParenIdx: number;
  closeParenIdx: number;
  params: string[];
} | null {
  const sigRegex = /\bexport\s+default\s+(?:async\s+)?function(?:\s+[A-Za-z_$][\w$]*)?\s*\(/g;
  const m = sigRegex.exec(maskedSource);
  if (!m) return null;
  const openParenIdx = m.index + m[0].length - 1;
  const closeParenIdx = findMatchingParen(maskedSource, openParenIdx);
  if (closeParenIdx === -1) return null;
  const rawParams = maskedSource.slice(openParenIdx + 1, closeParenIdx);
  // TypeScript `this: T` pseudo-parameter is erased at compile time; never count it.
  const params = splitTopLevelParams(rawParams).filter(
    (p) => !/^this\b\s*(?::|$)/.test(p)
  );
  return {
    matchStart: m.index,
    openParenIdx,
    closeParenIdx,
    params,
  };
}

/**
 * Inspects an HTTP route `action.ts` file for retired Contract v1 syntax.
 */
export function inspectActionContractV2(code: string): ContractV2Violation[] {
  const masked = maskCommentsAndStrings(code);
  const violations: ContractV2Violation[] = [];
  const seen = new Set<string>();

  const add = (codeId: string, detail: string) => {
    const key = `${codeId}:${detail}`;
    if (!seen.has(key)) {
      seen.add(key);
      violations.push({ code: codeId, message: `[${codeId}] ${detail}` });
    }
  };

  const sig = extractDefaultFunctionSignature(masked);
  if (sig && sig.params.length !== 1) {
    if (sig.params.length >= 2) {
      add(
        "MIGRATE-V2-001",
        `Legacy multi-parameter '(${sig.params.join(", ")})' signature was removed in Contract v2 (diagnostic active until v${CONTRACT_V2_DIAGNOSTIC_UNTIL}). Use 'export default async function (ctx)' and read request data via 'ctx.req.{body,params,query,headers,files,user}'. Run 'backant migrate' to upgrade.`
      );
    } else if (sig.params.length === 0) {
      add(
        "MIGRATE-V2-001",
        `Route action handler must accept the single '(ctx)' parameter: 'export default async function (ctx) { ... }'.`
      );
    }
  }

  const thisMatch = /\bthis\??\.(models|job|jobs|services|assets|secrets|signal|config|db|req|res|uuid|hash|timestamp|sleep|crypto|fetch)\b/.exec(
    masked
  );
  if (thisMatch) {
    const prop = thisMatch[1];
    const codeId = prop === "db" ? "MIGRATE-V2-004" : prop === "res" ? "MIGRATE-V2-003" : "MIGRATE-V2-002";
    const replacement =
      prop === "job"
        ? "ctx.jobs"
        : prop === "db"
          ? "ctx.models.<Model>"
          : prop === "res"
            ? "return ctx.json(data, status)"
            : `ctx.${prop}`;
    add(
      codeId,
      `Legacy 'this.${prop}' binding was removed in Contract v2 (diagnostic active until v${CONTRACT_V2_DIAGNOSTIC_UNTIL}). Use '${replacement}' instead. Run 'backant migrate' to upgrade.`
    );
  }

  if (/\bctx\.job\b/.test(masked)) {
    add(
      "MIGRATE-V2-002",
      `Singular 'ctx.job' was standardized to 'ctx.jobs' in Contract v2. Use 'await ctx.jobs.run(jobId, payload)'.`
    );
  }

  if (/\bctx\.res\b/.test(masked) || /\bres\s*\.\s*(?:status|json)\s*\(/.test(masked)) {
    add(
      "MIGRATE-V2-003",
      `Legacy 'res.status().json()' response mutation was removed in Contract v2 (diagnostic active until v${CONTRACT_V2_DIAGNOSTIC_UNTIL}). Return a plain value or 'return ctx.json(data, status)'. Run 'backant migrate' to upgrade.`
    );
  }

  if (/\b(?:ctx\.)?db\s*\.\s*collection\s*\(/.test(masked) || /\bctx\.db\b/.test(masked)) {
    add(
      "MIGRATE-V2-004",
      `Raw 'ctx.db.collection()' access was removed in Contract v2 because it bypasses model validation and applicationAuth.dataPolicies. Define a model in models/<Model>/model.json and use 'ctx.models.<Model>'.`
    );
  }

  return violations;
}

export function inspectRawDbUsage(code: string): ContractV2Violation | null {
  const masked = maskCommentsAndStrings(code);
  if (/\b(?:ctx\.)?db\s*\.\s*collection\s*\(/.test(masked) || /\bctx\.db\b/.test(masked)) {
    return {
      code: "MIGRATE-V2-004",
      message:
        "[MIGRATE-V2-004] Raw 'ctx.db.collection()' access was removed in Contract v2 because it bypasses model validation and applicationAuth.dataPolicies. Use 'ctx.models.<Model>'.",
    };
  }
  return null;
}

function extractSimpleIdentifier(paramDecl: string): string | null {
  const m = /^\s*([A-Za-z_$][\w$]*)/.exec(paramDecl);
  return m ? m[1] : null;
}

function rewriteResCalls(source: string, resIdent: string): string {
  let current = source;
  let guard = 0;

  // 1. Rewrite `(return )? <res>.status(<S>).json(<DATA>)(; return;)?`
  while (guard++ < 500) {
    const masked = maskCommentsAndStrings(current);
    const statusRegex = new RegExp(
      `(\\breturn\\s+)?\\b${resIdent}\\s*\\.\\s*status\\s*\\(`,
      "g"
    );
    const m = statusRegex.exec(masked);
    if (!m) break;

    const fullStart = m.index;
    const statusOpenParen = m.index + m[0].length - 1;
    const statusCloseParen = findMatchingParen(masked, statusOpenParen);
    if (statusCloseParen === -1) break;

    const statusExpr = current.slice(statusOpenParen + 1, statusCloseParen).trim();
    const afterStatus = masked.slice(statusCloseParen + 1);
    const jsonDotMatch = /^\s*\.\s*json\s*\(/.exec(afterStatus);
    if (!jsonDotMatch) break;

    const jsonOpenParen = statusCloseParen + 1 + jsonDotMatch[0].length - 1;
    const jsonCloseParen = findMatchingParen(masked, jsonOpenParen);
    if (jsonCloseParen === -1) break;

    const dataExpr = current.slice(jsonOpenParen + 1, jsonCloseParen).trim();
    let endIdx = jsonCloseParen + 1;

    // Consume trailing `;` and optional `return;` immediately following
    const tailSlice = masked.slice(endIdx);
    const trailingSemiAndReturn = /^(\s*;)?(?:\s*return\s*;)?/.exec(tailSlice);
    const hadSemiOrReturn = Boolean(trailingSemiAndReturn && trailingSemiAndReturn[0].trim().length > 0);
    if (trailingSemiAndReturn) {
      endIdx += trailingSemiAndReturn[0].length;
    }

    const replacement = `return ctx.json(${dataExpr}, ${statusExpr})${hadSemiOrReturn ? ";" : ""}`;
    current = current.slice(0, fullStart) + replacement + current.slice(endIdx);
  }

  // 2. Rewrite `(return )? <res>.json(<DATA>)(; return;)?`
  guard = 0;
  while (guard++ < 500) {
    const masked = maskCommentsAndStrings(current);
    const jsonRegex = new RegExp(
      `(\\breturn\\s+)?\\b${resIdent}\\s*\\.\\s*json\\s*\\(`,
      "g"
    );
    const m = jsonRegex.exec(masked);
    if (!m) break;

    const fullStart = m.index;
    const jsonOpenParen = m.index + m[0].length - 1;
    const jsonCloseParen = findMatchingParen(masked, jsonOpenParen);
    if (jsonCloseParen === -1) break;

    const dataExpr = current.slice(jsonOpenParen + 1, jsonCloseParen).trim();
    let endIdx = jsonCloseParen + 1;

    const tailSlice = masked.slice(endIdx);
    const trailingSemiAndReturn = /^(\s*;)?(?:\s*return\s*;)?/.exec(tailSlice);
    const hadSemiOrReturn = Boolean(trailingSemiAndReturn && trailingSemiAndReturn[0].trim().length > 0);
    if (trailingSemiAndReturn) {
      endIdx += trailingSemiAndReturn[0].length;
    }

    const replacement = `return ${dataExpr}${hadSemiOrReturn ? ";" : ""}`;
    current = current.slice(0, fullStart) + replacement + current.slice(endIdx);
  }

  return current;
}

function replaceOutsideStringsAndComments(
  source: string,
  pattern: RegExp,
  replacer: (...args: any[]) => string
): string {
  const masked = maskCommentsAndStrings(source);
  const edits: Array<{ start: number; end: number; text: string }> = [];
  const globalPattern = new RegExp(
    pattern.source,
    pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`
  );

  let match: RegExpExecArray | null;
  while ((match = globalPattern.exec(masked)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    const originalSlice = source.slice(start, end);
    const replaced = originalSlice.replace(new RegExp(pattern.source), replacer);
    edits.push({ start, end, text: replaced });
  }

  if (edits.length === 0) return source;

  let out = source;
  for (let i = edits.length - 1; i >= 0; i--) {
    const e = edits[i];
    out = out.slice(0, e.start) + e.text + out.slice(e.end);
  }
  return out;
}

/**
 * Deterministically rewrites a Contract v1 HTTP route `action.ts` file to Contract v2.
 */
export function migrateActionSourceToV2(originalCode: string): {
  code: string;
  changed: boolean;
  manualNotes: string[];
} {
  let code = originalCode;
  const maskedInitial = maskCommentsAndStrings(code);
  const sig = extractDefaultFunctionSignature(maskedInitial);

  let reqIdent = "req";
  let resIdent = "res";

  if (sig) {
    if (sig.params.length >= 2) {
      reqIdent = extractSimpleIdentifier(sig.params[0])?.replace(/^_+/, (p) => p) || "req";
      resIdent = extractSimpleIdentifier(sig.params[1]) || "res";
      code =
        code.slice(0, sig.openParenIdx) +
        "(ctx)" +
        code.slice(sig.closeParenIdx + 1);
    } else if (sig.params.length === 0) {
      code =
        code.slice(0, sig.openParenIdx) +
        "(ctx)" +
        code.slice(sig.closeParenIdx + 1);
    }
  }

  // Rewrite this.* capabilities
  code = replaceOutsideStringsAndComments(
    code,
    /\bthis\??\.(models|services|assets|secrets|signal|config|uuid|hash|timestamp|sleep|crypto|fetch)\b/g,
    (_m, prop) => `ctx.${prop}`
  );
  code = replaceOutsideStringsAndComments(
    code,
    /\bthis\??\.jobs?\b/g,
    () => "ctx.jobs"
  );
  code = replaceOutsideStringsAndComments(
    code,
    /\bthis\??\.console\b/g,
    () => "console"
  );
  code = replaceOutsideStringsAndComments(
    code,
    /\bctx\.job\b/g,
    () => "ctx.jobs"
  );

  // Rewrite req.<prop> -> ctx.req.<prop>
  if (reqIdent && reqIdent !== "ctx") {
    const escapedReq = reqIdent.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    code = replaceOutsideStringsAndComments(
      code,
      new RegExp(
        `(?<![.\\w$])${escapedReq}(\\??)\\.(body|params|query|headers|files|user|method|path)\\b`,
        "g"
      ),
      (_m, opt, prop) => `ctx.req${opt}.${prop}`
    );
  }

  // Rewrite res.status(...).json(...) and res.json(...)
  if (resIdent && resIdent !== "ctx") {
    code = rewriteResCalls(code, resIdent);
  }

  const manualNotes: string[] = [];
  const maskedAfter = maskCommentsAndStrings(code);
  for (const ident of new Set([reqIdent, resIdent])) {
    if (!ident || ident === "ctx") continue;
    const esc = ident.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`(?<![.\\w$])${esc}(?![\\w$])`).test(maskedAfter)) {
      manualNotes.push(
        `[MIGRATE-V2-MANUAL] Leftover reference to legacy '${ident}' (e.g. res.send/setHeader/redirect or passing '${ident}' as a value) needs a manual rewrite to ctx.req / ctx.json().`
      );
    }
  }
  const remainingViolations = inspectActionContractV2(code);
  for (const v of remainingViolations) {
    manualNotes.push(v.message);
  }

  return {
    code,
    changed: code !== originalCode,
    manualNotes,
  };
}
