import fs from "fs";
import path from "path";

export interface AssetsConfig {
  enabled: boolean;
  defaultProvider?: string;
  providers: {
    [providerName: string]: {
      type: "internal" | "backant" | "r2" | "s3" | "custom";
      configByEnv?: {
        dev?: Record<string, unknown>;
        staging?: Record<string, unknown>;
        prod?: Record<string, unknown>;
      };
    };
  };
}

/**
 * Scan assets directory and return assets config
 */
export function scanAssets(projectRoot: string): AssetsConfig | null {
  const assetsDir = path.join(projectRoot, "assets");
  const storageJsonPath = path.join(assetsDir, "storage.json");

  if (!fs.existsSync(storageJsonPath)) {
    return null;
  }

  try {
    const content = fs.readFileSync(storageJsonPath, "utf-8");
    const config = JSON.parse(content) as AssetsConfig;
    return config;
  } catch (error: any) {
    throw new Error(`Failed to parse assets/storage.json: ${error.message}`);
  }
}

