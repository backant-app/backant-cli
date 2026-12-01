import fs from "fs";
import path from "path";

export interface ServicesConfig {
  tts?: {
    enabled: boolean;
    defaultProvider?: string;
    providers: {
      [providerName: string]: {
        configByEnv?: {
          dev?: Record<string, unknown>;
          staging?: Record<string, unknown>;
          prod?: Record<string, unknown>;
        };
      };
    };
  };
  image?: {
    enabled: boolean;
    defaultProvider?: string;
    providers: {
      [providerName: string]: {
        configByEnv?: {
          dev?: Record<string, unknown>;
          staging?: Record<string, unknown>;
          prod?: Record<string, unknown>;
        };
      };
    };
  };
  pdf?: {
    enabled: boolean;
    defaultProvider?: string;
    providers: {
      [providerName: string]: {
        configByEnv?: {
          dev?: Record<string, unknown>;
          staging?: Record<string, unknown>;
          prod?: Record<string, unknown>;
        };
      };
    };
  };
  csv?: {
    enabled: boolean;
    defaultProvider?: string;
    providers: {
      [providerName: string]: {
        configByEnv?: {
          dev?: Record<string, unknown>;
          staging?: Record<string, unknown>;
          prod?: Record<string, unknown>;
        };
      };
    };
  };
  json?: {
    enabled: boolean;
    defaultProvider?: string;
    providers: {
      [providerName: string]: {
        configByEnv?: {
          dev?: Record<string, unknown>;
          staging?: Record<string, unknown>;
          prod?: Record<string, unknown>;
        };
      };
    };
  };
  video?: {
    enabled: boolean;
    defaultProvider?: string;
    providers: {
      [providerName: string]: {
        configByEnv?: {
          dev?: Record<string, unknown>;
          staging?: Record<string, unknown>;
          prod?: Record<string, unknown>;
        };
      };
    };
  };
  llm?: {
    enabled: boolean;
    defaultProvider?: string;
    providers: {
      [providerName: string]: {
        configByEnv?: {
          dev?: Record<string, unknown>;
          staging?: Record<string, unknown>;
          prod?: Record<string, unknown>;
        };
      };
    };
  };
  email?: {
    enabled: boolean;
    defaultProvider?: "resend" | "smtp" | "ses";
    providers: Record<string, { configByEnv?: { dev?: Record<string, unknown>; staging?: Record<string, unknown>; prod?: Record<string, unknown> } }>;
  };
}

/**
 * Scan services directory and return merged services config
 */
export function scanServices(projectRoot: string): ServicesConfig | null {
  const servicesDir = path.join(projectRoot, "services");

  if (!fs.existsSync(servicesDir)) {
    return null;
  }

  const servicesFiles = fs.readdirSync(servicesDir, { withFileTypes: true })
    .filter(dirent => dirent.isFile() && dirent.name.endsWith(".json"))
    .map(dirent => dirent.name);

  const services: ServicesConfig = {};
  const seenServices = new Set<string>();

  for (const file of servicesFiles) {
    const serviceName = path.basename(file, ".json");
    const filePath = path.join(servicesDir, file);

    // Check for duplicates (before parsing)
    if (seenServices.has(serviceName)) {
      throw new Error(`Duplicate service definition: ${serviceName} (found in multiple files)`);
    }
    seenServices.add(serviceName);

    try {
      const content = fs.readFileSync(filePath, "utf-8");
      const config = JSON.parse(content);

      // Validate service name is one of the known services
      const knownServices = ['tts', 'image', 'pdf', 'csv', 'json', 'video', 'llm', 'email'];
      if (!knownServices.includes(serviceName)) {
        console.warn(`⚠ services/${file}\n  → Unknown service name: ${serviceName}, skipping`);
        continue;
      }

      // Add to services object
      (services as any)[serviceName] = config;
    } catch (error: any) {
      // Re-throw duplicate errors
      if (error.message.includes("Duplicate service definition")) {
        throw error;
      }
      // Wrap other errors with file context
      throw new Error(`Failed to parse services/${file}: ${error.message}`);
    }
  }

  return Object.keys(services).length > 0 ? services : null;
}

