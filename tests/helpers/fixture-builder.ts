import fs from "fs";
import path from "path";
import os from "os";
import http from "http";
import zlib from "zlib";

export interface RecordedRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  bodyText: string;
  bodyJson: any;
}

export interface MockServerHandle {
  url: string;
  requests: RecordedRequest[];
  close: () => Promise<void>;
}

export function createTempDir(prefix: string = "bestudio-test-"): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function cleanupTempDir(dir: string): void {
  if (dir && fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export function createWelcomeUserFlowJson() {
  return {
    name: "welcome-user",
    entry: "triggerNode",
    nodes: {
      triggerNode: {
        id: "triggerNode",
        type: "trigger",
        nodeName: "triggerNode",
        next: {
          nodeId: "calculateBonus",
        },
      },
      calculateBonus: {
        id: "calculateBonus",
        type: "action",
        nodeName: "calculateBonus",
        code: 'export default async function(ctx, input) {\n  const amount = Number(input.amount || 0);\n  const isVip = amount >= 100;\n  return {\n    amount: amount,\n    isVip: isVip,\n    bonusRate: isVip ? 0.20 : 0.05\n  };\n}',
        next: {
          nodeId: "checkVipCondition",
        },
      },
      checkVipCondition: {
        id: "checkVipCondition",
        type: "if",
        nodeName: "checkVipCondition",
        condition: "results.calculateBonus.isVip == true",
        then: {
          nodeId: "vipResponse",
        },
        else: {
          nodeId: "standardResponse",
        },
      },
      vipResponse: {
        id: "vipResponse",
        type: "action",
        nodeName: "vipResponse",
        code: 'export default async function(ctx, input) {\n  const res = ctx.results.calculateBonus;\n  const bonus = res.amount * res.bonusRate;\n  return {\n    success: true,\n    userType: "VIP",\n    originalAmount: res.amount,\n    bonus: bonus,\n    total: res.amount + bonus\n  };\n}',
      },
      standardResponse: {
        id: "standardResponse",
        type: "action",
        nodeName: "standardResponse",
        code: 'export default async function(ctx, input) {\n  const res = ctx.results.calculateBonus;\n  const bonus = res.amount * res.bonusRate;\n  return {\n    success: true,\n    userType: "STANDARD",\n    originalAmount: res.amount,\n    bonus: bonus,\n    total: res.amount + bonus\n  };\n}',
      },
    },
  };
}

export function writeJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + "\n", "utf-8");
}

export function writeText(filePath: string, text: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, text, "utf-8");
}

export interface SampleProjectOptions {
  withServices?: boolean;
  withAssets?: boolean;
  withModels?: boolean;
  withJobs?: boolean;
  withActionRoute?: boolean;
}

export function createSampleProject(
  projectRoot: string,
  options: SampleProjectOptions = {}
): string {
  const {
    withServices = true,
    withAssets = true,
    withModels = true,
    withJobs = true,
    withActionRoute = true,
  } = options;

  writeJson(path.join(projectRoot, "backant.config.json"), {
    name: "sample-api",
    version: "0.1.0",
    schemaVersion: 2,
    autoFormat: true,
  });

  writeJson(
    path.join(projectRoot, "flows", "welcome-user", "flow.json"),
    createWelcomeUserFlowJson()
  );

  writeJson(path.join(projectRoot, "routes", "welcome-user", "route.json"), {
    method: "POST",
    path: "/welcome-user",
    flow: "welcome-user",
  });

  if (withActionRoute) {
    writeJson(path.join(projectRoot, "routes", "hello", "route.json"), {
      method: "GET",
      path: "/hello",
      action: "./action.ts",
    });
    writeText(
      path.join(projectRoot, "routes", "hello", "action.ts"),
      'export default async function (ctx) {\n  return { ok: true, env: ctx.env };\n}\n'
    );
  }

  if (withJobs) {
    writeText(
      path.join(projectRoot, "jobs", "test-job", "job.ts"),
      'export default async function (ctx) {\n  return { ok: true, payload: ctx.payload };\n}\n'
    );
  }

  if (withModels) {
    writeJson(path.join(projectRoot, "models", "user", "model.json"), {
      modelName: "User",
      fields: [
        {
          name: "email",
          type: "string",
          rules: [{ type: "required" }],
        },
      ],
      indexes: [{ fields: ["email"], unique: true }],
      uniqueConstraints: [],
    });
  }

  if (withServices) {
    writeJson(path.join(projectRoot, "services", "tts.json"), {
      enabled: true,
      defaultProvider: "openai",
      providers: {
        openai: {
          configByEnv: {
            dev: {
              apiKey: "ENV:TTS_API_KEY",
            },
          },
        },
      },
    });
  }

  if (withAssets) {
    writeJson(path.join(projectRoot, "assets", "storage.json"), {
      enabled: true,
      defaultProvider: "internal",
      providers: {
        internal: {
          type: "internal",
          configByEnv: {
            dev: {},
          },
        },
      },
    });
  }

  return projectRoot;
}

export async function startMockServer(
  handler: (
    req: RecordedRequest,
    res: http.ServerResponse
  ) => void | Promise<void>
): Promise<MockServerHandle> {
  const requests: RecordedRequest[] = [];

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", async () => {
      let rawBuf = Buffer.concat(chunks);
      if (
        (req.headers["content-encoding"] || "").toLowerCase() === "gzip" &&
        rawBuf.length > 0
      ) {
        try {
          rawBuf = zlib.gunzipSync(rawBuf);
        } catch {
          // keep raw buffer if malformed in negative test
        }
      }
      const bodyText = rawBuf.toString("utf-8");
      let bodyJson: any = undefined;
      if (bodyText.trim().length > 0) {
        try {
          bodyJson = JSON.parse(bodyText);
        } catch {
          bodyJson = undefined;
        }
      }

      const recorded: RecordedRequest = {
        method: req.method || "GET",
        url: req.url || "/",
        headers: req.headers,
        bodyText,
        bodyJson,
      };
      requests.push(recorded);

      try {
        await handler(recorded, res);
      } catch (err: any) {
        res.statusCode = 500;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ success: false, error: err?.message || "Server error" }));
      }
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Failed to resolve mock server address");
  }

  return {
    url: `http://127.0.0.1:${addr.port}`,
    requests,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
