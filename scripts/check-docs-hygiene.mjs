#!/usr/bin/env node
/**
 * Repo-isolated documentation & agent skill hygiene check for backant-cli.
 * Checks ONLY files inside this repository (zero cross-repo filesystem coupling).
 *
 * Exemptions:
 * - CHANGELOG.md / migration docs
 * - Individual lines marked with `<!-- legacy-allow -->`
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const TARGET_FILES = [
  "README.md",
  "skills/backant/SKILL.md",
  "skills/backant/global-entrypoint.md",
  "skills/backant/project-entrypoint.md",
  "skills/backant/references/project-definitions.md",
  "skills/backant/references/auth-and-email.md",
  "skills/backant/references/storage.md",
  "skills/backant/references/sdks.md",
];

const FORBIDDEN_PATTERNS = [
  {
    name: "legacy-brand",
    regex: /\bBE Studio\b/,
    hint: "Use 'Backant' instead of legacy 'BE Studio' wording (or add <!-- legacy-allow --> for explicit compatibility notes).",
  },
  {
    name: "legacy-cli-cmd",
    regex: /\bbestudio\s+(init|login|push|pull|validate|format|snapshot|inspect|data|secrets|dev|auth|storage|skill|upgrade|accounts|overview|projects|report|admin|logs|status|whoami)\b/,
    hint: "Use 'backant <command>' instead of legacy 'bestudio <command>'.",
  },
  {
    name: "legacy-skill-path",
    regex: /skills\/bestudio\b/,
    hint: "Skill directory is 'skills/backant', not 'skills/bestudio'.",
  },
  {
    name: "legacy-config-name",
    regex: /\bbestudio\.config\.json\b/,
    hint: "Primary project config is 'backant.config.json' (add <!-- legacy-allow --> if documenting backward compatibility).",
  },
  {
    name: "retired-30s-fetch-timeout",
    regex: /\b30s\s+default\b|30000ms\s+default/i,
    hint: "The hardcoded 30s fetch timeout was removed; document unified Action/Job/Flow AbortSignal deadlines with dynamic headersTimeoutMs.",
  },
  {
    name: "retired-25mb-egress-cap",
    regex: /(?:fetch\(\)|egress|wire\s+and\s+decompressed|stream-capped)[^.\n]*\b25\s*MB\b|\b25\s*MB\b[^.\n]*(?:max\s+response|wire\s+and\s+decompressed|Egress\s+Guard)/i,
    hint: "Outbound fetch()/egress default cap is 256 MB (configurable via EGRESS_MAX_*), not 25 MB.",
  },
  {
    name: "retired-arbitrary-platform-ceilings",
    regex: /\b200\s+DB\s+ops\b|\b30\s+outbound\s+HTTP\b|\b10\s+job\s+enqueues\b|\blimit\s*<=\s*500\b|\bcreateMany\b[^.\n]*<=\s*100\b|\b60s\/90s\b|(?<!no\s+arbitrary\s+)300s\/600s/i,
    hint: "Arbitrary execution/query/timeout ceilings (200 DB, 30 HTTP, 10 jobs, find<=500, createMany<=100, 60s/90s, 300s/600s) were removed under the Platform Resource Freedom Invariant.",
  },
  {
    name: "retired-contract-v1-action",
    regex: /\bthis\.(models|job|services|assets|secrets)\b|\bctx\.db\.collection\b|export\s+default\s+async\s+function\s*\(\s*req\s*,\s*res\s*\)/,
    hint: "Contract v1 '(req, res)', 'this.*', and 'ctx.db.collection' are retired; document Contract v2 'export default async function (ctx)' with ctx.req / ctx.models / ctx.jobs / ctx.secrets (or add <!-- legacy-allow --> for migration notes).",
  },
  {
    name: "retired-vm2-sandbox",
    regex: /\b(vm2|NodeVM)\b/i,
    hint: "Legacy vm2/NodeVM was permanently removed in favor of the air-gapped gVisor studio-runner; do not reference vm2 in active docs/skills (or add <!-- legacy-allow --> for historical removal notes).",
  },
];

const violations = [];

for (const relPath of TARGET_FILES) {
  if (/changelog\.md$/i.test(relPath) || /migration/i.test(relPath)) continue;
  const fullPath = path.join(repoRoot, relPath);
  if (!fs.existsSync(fullPath)) {
    violations.push(`${relPath}: missing expected documentation/skill file`);
    continue;
  }

  const lines = fs.readFileSync(fullPath, "utf8").split(/\r?\n/);
  lines.forEach((line, index) => {
    if (line.includes("<!-- legacy-allow -->")) return;
    for (const rule of FORBIDDEN_PATTERNS) {
      if (rule.regex.test(line)) {
        violations.push(`${relPath}:${index + 1} [${rule.name}] ${rule.hint}\n  > ${line.trim()}`);
      }
    }
  });
}

if (violations.length > 0) {
  console.error("❌ backant-cli docs & skill hygiene check failed:\n");
  for (const v of violations) {
    console.error(`- ${v}`);
  }
  process.exit(1);
}

console.log(`✔ backant-cli docs & skill hygiene check passed (${TARGET_FILES.length} files verified).`);
