import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const packageJson = JSON.parse(fs.readFileSync(path.join(projectRoot, "package.json"), "utf8"));
if (packageJson.name !== "backant-cli" || packageJson.bin?.backant !== "bin/backant.js" || "bestudio" in packageJson.bin) {
  throw new Error("Expected package name and binary configuration for the backant command only.");
}

const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";
const pack = spawnSync(npmCommand, ["pack", "--dry-run", "--json"], {
  encoding: "utf8",
});

if (pack.status !== 0) {
  process.stderr.write(pack.stderr);
  process.exit(pack.status ?? 1);
}

let packageInfo;
try {
  [packageInfo] = JSON.parse(pack.stdout);
} catch (error) {
  throw new Error(`Could not parse npm pack output: ${error.message}`);
}

const packedFiles = new Set(packageInfo.files.map((file) => file.path));
const requiredFiles = [
  "README.md",
  "bin/backant.js",
  "dist/index.js",
  "dist/commands/skill.js",
  "dist/utils/skill-installer.js",
  "skills/backant/SKILL.md",
  "skills/backant/project-entrypoint.md",
  "skills/backant/global-entrypoint.md",
  "skills/backant/references/project-definitions.md",
  "skills/backant/references/auth-and-email.md",
  "skills/backant/references/storage.md",
  "skills/backant/references/sdks.md",
];
for (const [dep, spec] of Object.entries(packageJson.dependencies || {})) {
  if (typeof spec === "string" && spec.startsWith("file:")) {
    throw new Error(`Published CLI package must not use local file: dependency (${dep}: ${spec}). Publish the dependency to npm instead.`);
  }
}
const missingFiles = requiredFiles.filter((file) => !packedFiles.has(file));

if (missingFiles.length > 0) {
  throw new Error(`NPM package is missing required files: ${missingFiles.join(", ")}`);
}

console.log(`✔ ${packageInfo.name}@${packageInfo.version} package contents verified (${requiredFiles.length} required files).`);
