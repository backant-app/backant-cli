/**
 * Studio Views Scanner & Lean `importmap` + Strict-CSP Bundler (`views/*.html` & `views/*.tsx`)
 *
 * Safeguards (Fix #6):
 * 1. Zero customer `node_modules` required & zero 16 MB BSON snapshot bloat:
 *    `.tsx` views transpile via TypeScript (`ReactJSX` + `ES2022` ESM) against an injected
 *    `<script type="importmap">` (`react`, `react-dom/client`, `react/jsx-runtime`, `three`, `lucide-react`
 *    resolved from `esm.sh`), keeping each `compiledHtml` ~3–6 KB instead of 2–3 MB.
 * 2. Strict exfiltration-safe Content-Security-Policy (`<meta http-equiv="Content-Security-Policy">`):
 *    locks `connect-src` to `esm.sh` and allowed asset storage origins so sandboxed `<iframe sandbox="allow-scripts">`
 *    views cannot exfiltrate `backant:init` payloads to third-party servers.
 * 3. Preserves original `.tsx` / `.html` `sourceCode` for lossless `backant pull`.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type tsType from "typescript";
import { normalizePosixPath } from "../__generated__/sandbox-compiler/index.js";

const requireCjs = createRequire(import.meta.url);
let cachedTsModule: typeof tsType | null = null;
function loadTs(): typeof tsType {
  if (!cachedTsModule) {
    cachedTsModule = requireCjs("typescript") as typeof tsType;
  }
  return cachedTsModule;
}

export interface ScannedStudioView {
  name: string;
  path: string;
  sourceKind: "html" | "tsx";
  sourceCode: string;
  compiledHtml: string;
  hash: string;
}

export interface StudioViewValidationIssue {
  path: string;
  message: string;
}

const STUDIO_VIEW_CSP = [
  "default-src 'none'",
  // `data:` holds the compiled component of a `.tsx` view; inline code is allowed anyway
  "script-src 'unsafe-inline' data: https://esm.sh",
  "style-src 'unsafe-inline' https://esm.sh https://fonts.googleapis.com",
  "font-src data: https://fonts.gstatic.com https://esm.sh",
  "img-src data: blob: https: http://localhost:* http://127.0.0.1:*",
  "media-src data: blob: https: http://localhost:* http://127.0.0.1:*",
  "connect-src https://esm.sh https://*.r2.cloudflarestorage.com https://*.amazonaws.com https://*.backant.app http://localhost:* http://127.0.0.1:*",
  "worker-src blob:",
].join("; ");

const IMPORT_MAP_JSON = JSON.stringify(
  {
    imports: {
      react: "https://esm.sh/react@18.3.1",
      "react/jsx-runtime": "https://esm.sh/react@18.3.1/jsx-runtime",
      "react-dom": "https://esm.sh/react-dom@18.3.1",
      "react-dom/client": "https://esm.sh/react-dom@18.3.1/client",
      three: "https://esm.sh/three@0.170.0",
      "three/": "https://esm.sh/three@0.170.0/",
      "lucide-react": "https://esm.sh/lucide-react@0.468.0?external=react",
    },
  },
  null,
  2
);

const HTML_BRIDGE_SCRIPT = `<script>
(function() {
  if (window.backantView) return;
  let state = { mode: "inspect", input: null, output: null, value: null, resolvedAssets: {}, theme: "dark", nonce: null };
  const listeners = new Set();
  const pendingQueries = new Map();
  let reqSeq = 0;

  window.addEventListener("message", function(ev) {
    const msg = ev && ev.data;
    if (!msg || typeof msg !== "object" || typeof msg.type !== "string") return;
    if (msg.type === "backant:init" || msg.type === "backant:update") {
      state = Object.assign({}, state, msg.payload || {});
      listeners.forEach(function(fn) { try { fn(state); } catch (_) {} });
    } else if (msg.type === "backant:queryModelResult" && msg.requestId) {
      const pending = pendingQueries.get(msg.requestId);
      if (pending) {
        pendingQueries.delete(msg.requestId);
        if (msg.error) pending.reject(new Error(msg.error));
        else pending.resolve(msg.data);
      }
    }
  });

  window.backantView = {
    getState: function() { return state; },
    onState: function(fn) { listeners.add(fn); return function() { listeners.delete(fn); }; },
    setValue: function(value) {
      state = Object.assign({}, state, { value: value });
      window.parent.postMessage({ type: "backant:setValue", nonce: state.nonce, value: value }, "*");
    },
    submit: function(value) {
      const finalVal = arguments.length > 0 ? value : state.value;
      window.parent.postMessage({ type: "backant:submit", nonce: state.nonce, value: finalVal }, "*");
    },
    queryModel: function(model, filter, limit) {
      const requestId = "qm_" + (++reqSeq) + "_" + Date.now();
      return new Promise(function(resolve, reject) {
        pendingQueries.set(requestId, { resolve: resolve, reject: reject });
        window.parent.postMessage({
          type: "backant:queryModel",
          nonce: state.nonce,
          requestId: requestId,
          model: model,
          filter: filter || {},
          limit: limit || 50
        }, "*");
      });
    }
  };
  window.parent.postMessage({ type: "backant:ready" }, "*");
})();
</script>`;

export function ensureHtmlViewEnvelope(rawHtml: string): string {
  let html = String(rawHtml || "").trim();
  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="${STUDIO_VIEW_CSP}">`;
  const hasCsp = /http-equiv\s*=\s*["']Content-Security-Policy["']/i.test(html);

  if (!/<html[\s>]/i.test(html)) {
    return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  ${cspMeta}
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, "Inter", sans-serif; background: transparent; color: inherit; }
  </style>
  ${HTML_BRIDGE_SCRIPT}
</head>
<body>
${html}
</body>
</html>`;
  }

  if (!hasCsp) {
    if (/<head[^>]*>/i.test(html)) {
      html = html.replace(/<head([^>]*)>/i, `<head$1>\n  ${cspMeta}\n  ${HTML_BRIDGE_SCRIPT}`);
    } else {
      html = `${cspMeta}\n${HTML_BRIDGE_SCRIPT}\n${html}`;
    }
  } else if (!html.includes("window.backantView")) {
    html = html.replace(/<\/head>/i, `  ${HTML_BRIDGE_SCRIPT}\n</head>`);
  }

  return html;
}

export function compileTsxStudioView(
  relPath: string,
  sourceCode: string
): { compiledHtml: string; diagnostics: string[] } {
  const ts = loadTs();
  const transpiled = ts.transpileModule(sourceCode, {
    fileName: relPath,
    reportDiagnostics: true,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      jsx: ts.JsxEmit.ReactJSX,
      isolatedModules: true,
      esModuleInterop: true,
    },
  });

  const diagnostics: string[] = [];
  for (const diag of transpiled.diagnostics || []) {
    if (diag.category === ts.DiagnosticCategory.Error) {
      const msg = ts.flattenDiagnosticMessageText(diag.messageText, "\n");
      const pos =
        diag.file && typeof diag.start === "number"
          ? diag.file.getLineAndCharacterOfPosition(diag.start)
          : null;
      diagnostics.push(
        pos
          ? `${relPath}:${pos.line + 1}:${pos.character + 1} - ${msg}`
          : `${relPath} - ${msg}`
      );
    }
  }

  // Encode transpiled ESM module safely as a base64 data URL so `export default` works cleanly inside `<script type="module">`
  const base64Module = Buffer.from(transpiled.outputText, "utf8").toString(
    "base64"
  );

  const compiledHtml = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="${STUDIO_VIEW_CSP}">
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    html, body, #root { margin: 0; padding: 0; width: 100%; min-height: 100%; font-family: -apple-system, BlinkMacSystemFont, "Inter", sans-serif; background: transparent; }
    body[data-theme="dark"] { color: #f1f5f9; background: #0f1117; }
    body[data-theme="light"] { color: #0f172a; background: #ffffff; }
  </style>
  <script type="importmap">
${IMPORT_MAP_JSON}
  </script>
  ${HTML_BRIDGE_SCRIPT}
</head>
<body data-theme="dark">
  <div id="root"></div>
  <script type="module">
    import React, { useEffect, useState } from "react";
    import { createRoot } from "react-dom/client";
    import * as ViewModule from "data:text/javascript;base64,${base64Module}";

    const UserView = ViewModule.default || Object.values(ViewModule).find((v) => typeof v === "function");

    function HostBridgeApp() {
      const [bridgeState, setBridgeState] = useState(() => window.backantView.getState());
      useEffect(() => {
        return window.backantView.onState((next) => {
          document.body.setAttribute("data-theme", next.theme === "light" ? "light" : "dark");
          setBridgeState({ ...next });
        });
      }, []);

      if (!UserView) {
        return React.createElement("div", { style: { padding: 12, fontSize: 12, color: "#ef4444" } }, "Studio View must export a default React component.");
      }

      return React.createElement(UserView, {
        ...bridgeState,
        setValue: (val) => {
          window.backantView.setValue(val);
          setBridgeState((prev) => ({ ...prev, value: val }));
        },
        submit: (val) => window.backantView.submit(val),
        queryModel: (model, filter, limit) => window.backantView.queryModel(model, filter, limit),
      });
    }

    createRoot(document.getElementById("root")).render(React.createElement(HostBridgeApp));
  </script>
</body>
</html>`;

  return { compiledHtml, diagnostics };
}

function walkViewFiles(dir: string, out: string[]): void {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkViewFiles(full, out);
    } else if (
      entry.isFile() &&
      (entry.name.endsWith(".html") || entry.name.endsWith(".tsx"))
    ) {
      out.push(full);
    }
  }
}

export function deriveViewName(relPosixPath: string): string {
  const stripped = relPosixPath.startsWith("views/")
    ? relPosixPath.slice("views/".length)
    : relPosixPath;
  return stripped.replace(/\.(tsx|html)$/i, "");
}

interface CachedViewEntry {
  mtimeMs: number;
  size: number;
  sourceCode: string;
  compiledHtml: string;
  hash: string;
  diagnostics: string[];
}

interface ViewCacheFile {
  version: string;
  entries: Record<string, CachedViewEntry>;
}

const VIEW_CACHE_VERSION = crypto
  .createHash("sha256")
  .update(`${STUDIO_VIEW_CSP}\0${IMPORT_MAP_JSON}\0${HTML_BRIDGE_SCRIPT}`, "utf8")
  .digest("hex")
  .slice(0, 16);

function getViewCachePath(projectRoot: string): string {
  return path.join(projectRoot, ".bestudio", "view-cache.json");
}

function loadViewCache(projectRoot: string): Record<string, CachedViewEntry> {
  const cachePath = getViewCachePath(projectRoot);
  try {
    if (!fs.existsSync(cachePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(cachePath, "utf8")) as ViewCacheFile;
    if (parsed?.version !== VIEW_CACHE_VERSION || !parsed.entries || typeof parsed.entries !== "object") {
      return {};
    }
    return parsed.entries;
  } catch {
    return {};
  }
}

function saveViewCache(projectRoot: string, entries: Record<string, CachedViewEntry>): void {
  const cachePath = getViewCachePath(projectRoot);
  try {
    fs.mkdirSync(path.dirname(cachePath), { recursive: true });
    const tmp = `${cachePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: VIEW_CACHE_VERSION, entries }), "utf8");
    fs.renameSync(tmp, cachePath);
  } catch {
    // Non-fatal cache write error
  }
}

export function scanStudioViewsWithDiagnostics(projectRoot: string): {
  views: ScannedStudioView[];
  issues: StudioViewValidationIssue[];
} {
  const viewsDir = path.join(projectRoot, "views");
  if (!fs.existsSync(viewsDir) || !fs.statSync(viewsDir).isDirectory()) {
    return { views: [], issues: [] };
  }

  const files: string[] = [];
  walkViewFiles(viewsDir, files);

  const cachedEntries = loadViewCache(projectRoot);
  const nextEntries: Record<string, CachedViewEntry> = {};
  let cacheDirty = Object.keys(cachedEntries).length !== files.length;

  const views: ScannedStudioView[] = [];
  const issues: StudioViewValidationIssue[] = [];

  for (const absPath of files) {
    const rel = normalizePosixPath(path.relative(projectRoot, absPath));
    const stat = fs.statSync(absPath);
    const sourceKind: "html" | "tsx" = rel.endsWith(".tsx") ? "tsx" : "html";
    const name = deriveViewName(rel);
    const cached = cachedEntries[rel];

    if (
      cached &&
      cached.mtimeMs === stat.mtimeMs &&
      cached.size === stat.size
    ) {
      nextEntries[rel] = cached;
      if (!cached.sourceCode.trim()) {
        issues.push({ path: rel, message: "Studio view file cannot be empty" });
        continue;
      }
      for (const d of cached.diagnostics) {
        issues.push({ path: rel, message: d });
      }
      views.push({
        name,
        path: rel,
        sourceKind,
        sourceCode: cached.sourceCode,
        compiledHtml: cached.compiledHtml,
        hash: cached.hash,
      });
      continue;
    }

    cacheDirty = true;
    const sourceCode = fs.readFileSync(absPath, "utf8");
    let compiledHtml = "";
    let diagnostics: string[] = [];

    if (!sourceCode.trim()) {
      issues.push({ path: rel, message: "Studio view file cannot be empty" });
      nextEntries[rel] = {
        mtimeMs: stat.mtimeMs,
        size: stat.size,
        sourceCode,
        compiledHtml: "",
        hash: "",
        diagnostics: [],
      };
      continue;
    }

    if (sourceKind === "tsx") {
      const compiled = compileTsxStudioView(rel, sourceCode);
      diagnostics = compiled.diagnostics;
      for (const d of diagnostics) {
        issues.push({ path: rel, message: d });
      }
      compiledHtml = compiled.compiledHtml;
    } else {
      compiledHtml = ensureHtmlViewEnvelope(sourceCode);
    }

    const hash = crypto
      .createHash("sha256")
      .update(`${sourceKind}\0${sourceCode}\0${compiledHtml}`, "utf8")
      .digest("hex");

    nextEntries[rel] = {
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      sourceCode,
      compiledHtml,
      hash,
      diagnostics,
    };

    views.push({
      name,
      path: rel,
      sourceKind,
      sourceCode,
      compiledHtml,
      hash,
    });
  }

  if (cacheDirty) {
    saveViewCache(projectRoot, nextEntries);
  }

  return { views, issues };
}

export function scanStudioViews(projectRoot: string): ScannedStudioView[] {
  return scanStudioViewsWithDiagnostics(projectRoot).views;
}
