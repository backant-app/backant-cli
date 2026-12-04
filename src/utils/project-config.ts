import fs from "fs";
import path from "path";

export const PRIMARY_PROJECT_CONFIG_FILENAME = "backant.config.json";
export const LEGACY_PROJECT_CONFIG_FILENAME = "bestudio.config.json";
export const PROJECT_CONFIG_FILENAMES = [
  PRIMARY_PROJECT_CONFIG_FILENAME,
  LEGACY_PROJECT_CONFIG_FILENAME,
] as const;

/**
 * Resolves the config filename present in `projectRoot`, preferring
 * `backant.config.json` and falling back to legacy `bestudio.config.json`.
 */
export function resolveProjectConfigFilename(projectRoot: string): string {
  for (const filename of PROJECT_CONFIG_FILENAMES) {
    if (fs.existsSync(path.join(projectRoot, filename))) {
      return filename;
    }
  }
  return PRIMARY_PROJECT_CONFIG_FILENAME;
}

/**
 * Resolves the full path to the project config file, preferring
 * `backant.config.json` and falling back to legacy `bestudio.config.json`.
 */
export function resolveProjectConfigPath(projectRoot: string): string {
  return path.join(projectRoot, resolveProjectConfigFilename(projectRoot));
}

/**
 * Returns true if the directory contains either `backant.config.json`
 * or legacy `bestudio.config.json`.
 */
export function hasProjectConfig(projectRoot: string): boolean {
  return PROJECT_CONFIG_FILENAMES.some((filename) =>
    fs.existsSync(path.join(projectRoot, filename))
  );
}
