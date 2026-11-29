import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const packageRoot = findCliPackageRoot(path.dirname(fileURLToPath(import.meta.url)));
const packageJsonPath = path.join(packageRoot, "package.json");

function findCliPackageRoot(startDirectory: string): string {
  let directory = startDirectory;
  while (true) {
    const candidate = path.join(directory, "package.json");
    try {
      const metadata = JSON.parse(fs.readFileSync(candidate, "utf8")) as { name?: unknown };
      if (metadata.name === "be-studio-cli") return directory;
    } catch {
      // Keep walking until the CLI package root is found.
    }

    const parent = path.dirname(directory);
    if (parent === directory) {
      throw new Error("Could not locate the BE Studio CLI package root");
    }
    directory = parent;
  }
}

export function getCliVersion(): string {
  const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, "utf8")) as {
    version?: unknown;
  };

  if (typeof packageJson.version !== "string" || packageJson.version.length === 0) {
    throw new Error("package.json must contain a non-empty version string");
  }

  return packageJson.version;
}
