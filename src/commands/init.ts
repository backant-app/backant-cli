import { Command } from "commander";
import fs from "fs";
import path from "path";
import { installProjectSkills } from "../utils/skill-installer.js";
import {
  registerLocalProject,
  writeProjectTargetLink,
} from "../utils/project-registry.js";
import {
  addTargetOptions,
  getServerDashboardUrl,
  targetLabel,
  type ConnectionOptions,
} from "../utils/connection.js";
import { resolveProjectConnection } from "../utils/accounts-store.js";
import { handleApiErrorResponse } from "../utils/api-client.js";
import { resolveProjectConfigPath } from "../utils/project-config.js";
import { generateProjectTypes } from "../lib/typegen.js";

export const BACKANT_AGENTS_START = "<!-- BEGIN BACKANT INSTRUCTIONS -->";
export const BACKANT_AGENTS_END = "<!-- END BACKANT INSTRUCTIONS -->";

export type InitTemplate = "default" | "saas";

const BACKANT_AGENTS_SECTION = `${BACKANT_AGENTS_START}
## Backant project guidance

- Inspect backant.config.json (or bestudio.config.json in older projects) and the existing project files before making changes.
- Use the installed Backant skill in .agents/skills/backant/ or .claude/skills/backant/ when available; rely on CLI help and validate for the installed version's actual behavior.
- Follow the project's existing Backant file structure and supported definitions.
- Run backant validate after changing project definitions.
- Use backant dev for watch-mode validate & push during development.
- Check the target before pushing: Cloud is the default; use --staging when targeting an isolated staging stack. --env selects the environment (dev/staging/prod) on that target.
- Use backant <command> --help to check current CLI commands and options.
${BACKANT_AGENTS_END}\n`;

function writeFileIfMissing(filePath: string, contents: string): void {
  if (!fs.existsSync(filePath)) {
    fs.writeFileSync(filePath, contents, { flag: "wx" });
  }
}

function ensureBackantAgentsSection(agentsPath: string): boolean {
  if (!fs.existsSync(agentsPath)) {
    fs.writeFileSync(agentsPath, BACKANT_AGENTS_SECTION, { flag: "wx" });
    return true;
  }

  const stat = fs.lstatSync(agentsPath);
  if (!stat.isFile()) {
    throw new Error("AGENTS.md exists but is not a regular file; refusing to modify it.");
  }

  const existing = fs.readFileSync(agentsPath, "utf8");
  const hasStart = existing.includes(BACKANT_AGENTS_START);
  const hasEnd = existing.includes(BACKANT_AGENTS_END);

  if (hasStart && hasEnd) return false;
  if (hasStart || hasEnd) {
    throw new Error("AGENTS.md contains an incomplete Backant instruction section; refusing to modify it.");
  }

  const newline = existing.includes("\r\n") ? "\r\n" : "\n";
  const separator = existing.length === 0 ? "" : existing.endsWith("\n") ? newline : `${newline}${newline}`;
  const section = BACKANT_AGENTS_SECTION.replace(/\n/g, newline);
  fs.writeFileSync(agentsPath, `${existing}${separator}${section}`);
  return true;
}

function scaffoldSaasTemplate(target: string): void {
  // Starter Task model schema
  const taskModelDir = path.join(target, "models", "Task");
  fs.mkdirSync(taskModelDir, { recursive: true });
  writeFileIfMissing(
    path.join(taskModelDir, "model.json"),
    JSON.stringify(
      {
        modelName: "Task",
        fields: [
          {
            name: "title",
            type: "string",
            rules: [
              {
                type: "required",
                errorMessage: "Title is required",
                errorCode: "TITLE_REQUIRED",
                errorStatus: 400,
              },
            ],
          },
          {
            name: "status",
            type: "string",
            default: "open",
            rules: [],
          },
          {
            name: "priority",
            type: "string",
            default: "medium",
            rules: [],
          },
        ],
        indexes: [{ fields: ["status"], unique: false, name: "status_idx" }],
        uniqueConstraints: [],
        options: {
          timestamps: true,
        },
        metadata: {
          description: "Starter SaaS Task model",
        },
      },
      null,
      2
    ) + "\n"
  );

  // GET /tasks route
  const listDir = path.join(target, "routes", "tasks-list");
  fs.mkdirSync(listDir, { recursive: true });
  writeFileIfMissing(
    path.join(listDir, "route.json"),
    JSON.stringify(
      {
        method: "GET",
        path: "/tasks",
        action: "./action.ts",
      },
      null,
      2
    ) + "\n"
  );
  writeFileIfMissing(
    path.join(listDir, "action.ts"),
    `export default async function (ctx: BackantContext) {
  const tasks = await ctx.models.Task.find({}, { sort: { createdAt: -1 }, limit: 50 });
  return { tasks };
}
`
  );

  // POST /tasks route
  const createDir = path.join(target, "routes", "tasks-create");
  fs.mkdirSync(createDir, { recursive: true });
  writeFileIfMissing(
    path.join(createDir, "route.json"),
    JSON.stringify(
      {
        method: "POST",
        path: "/tasks",
        action: "./action.ts",
      },
      null,
      2
    ) + "\n"
  );
  writeFileIfMissing(
    path.join(createDir, "action.ts"),
    `export default async function (ctx: BackantContext) {
  const title = String(ctx.req.body?.title || "").trim();
  if (!title) {
    return ctx.json({ error: "title is required" }, 400);
  }
  const created = await ctx.models.Task.create({
    title,
    status: ctx.req.body?.status || "open",
    priority: ctx.req.body?.priority || "medium",
  });
  if (!created.success) {
    return ctx.json({ error: created.error, validation: created.validation }, 400);
  }
  return ctx.json({ ok: true, task: created.data }, 201);
}
`
  );
}

export function initializeProject(
  name: string,
  workingDirectory: string = process.cwd(),
  options: { template?: InitTemplate } = {}
): string {
  const template: InitTemplate = options.template || "default";
  if (template !== "default" && template !== "saas") {
    throw new Error(`Unsupported template "${template}". Supported templates: default, saas`);
  }

  const target = path.resolve(workingDirectory, name);

  if (fs.existsSync(target) && !fs.statSync(target).isDirectory()) {
    throw new Error(`Project path exists and is not a directory: ${target}`);
  }

  fs.mkdirSync(target, { recursive: true });

  writeFileIfMissing(
    resolveProjectConfigPath(target),
    JSON.stringify(
      {
        name,
        version: "0.1.0",
        schemaVersion: 2,
        autoFormat: true,
      },
      null,
      2
    )
  );

  // Create default route scaffold without replacing files in an existing project.
  const helloRouteDir = path.join(target, "routes", "hello");
  fs.mkdirSync(helloRouteDir, { recursive: true });

  writeFileIfMissing(
    path.join(helloRouteDir, "route.json"),
    JSON.stringify(
      {
        method: "GET",
        path: "/hello",
        action: "./action.ts",
      },
      null,
      2
    )
  );

  writeFileIfMissing(
    path.join(helloRouteDir, "action.ts"),
    `export default async function (ctx: BackantContext) {
  return { hello: "world", env: ctx.env };
}
`
  );

  // Create optional directories when they do not already exist.
  const optionalDirs = ["jobs", "services", "assets", "models"];
  for (const dir of optionalDirs) {
    fs.mkdirSync(path.join(target, dir), { recursive: true });
  }

  if (template === "saas") {
    scaffoldSaasTemplate(target);
  }

  ensureBackantAgentsSection(path.join(target, "AGENTS.md"));
  installProjectSkills(target, { onlyCreateMissing: true });
  generateProjectTypes(target);

  return target;
}

interface InitCommandOptions extends ConnectionOptions {
  template?: string;
  link?: boolean;
  account?: string;
  env?: string;
}

async function linkRemoteProject(
  projectPath: string,
  projectName: string,
  options: InitCommandOptions
): Promise<{ serverId: string; apiUrl: string; env: string; target: string } | null> {
  const conn = await resolveProjectConnection({
    projectRoot: projectPath,
    options: {
      local: options.local,
      staging: options.staging,
      url: options.url,
      token: options.token,
      account: options.account,
    },
  });

  const env = options.env || "dev";
  const headers: Record<string, string> = {
    Authorization: `Bearer ${conn.accessToken}`,
    "Content-Type": "application/json",
  };

  // Check if a remote project with this name already exists
  const listRes = await fetch(`${conn.apiUrl}/system/servers`, { headers });
  if (!listRes.ok) {
    await handleApiErrorResponse({
      response: listRes,
      apiUrl: conn.apiUrl,
      accessToken: conn.accessToken,
      target: conn.target,
      command: "init --link",
      endpointPath: "/system/servers",
      method: "GET",
    });
  }
  const listJson = (await listRes.json()) as {
    success?: boolean;
    data?: Array<{ id: string; name: string }>;
  };
  let remoteServer = listJson.data?.find((s) => s.name === projectName);

  if (!remoteServer) {
    const createRes = await fetch(`${conn.apiUrl}/system/servers`, {
      method: "POST",
      headers,
      body: JSON.stringify({ name: projectName }),
    });
    if (!createRes.ok) {
      await handleApiErrorResponse({
        response: createRes,
        apiUrl: conn.apiUrl,
        accessToken: conn.accessToken,
        target: conn.target,
        command: "init --link",
        endpointPath: "/system/servers",
        method: "POST",
      });
    }
    const createJson = (await createRes.json()) as {
      success?: boolean;
      data?: { id: string; name: string };
    };
    remoteServer = createJson.data;
  }

  if (!remoteServer?.id) {
    throw new Error("Could not resolve or create remote Backant project.");
  }

  writeProjectTargetLink(projectPath, conn.target, {
    apiUrl: conn.apiUrl,
    serverId: remoteServer.id,
    accountId: conn.accountId,
  });

  return {
    serverId: remoteServer.id,
    apiUrl: conn.apiUrl,
    env,
    target: conn.target,
  };
}

export const initCommand = addTargetOptions(
  new Command("init")
    .description("Create a new Backant project scaffold")
    .argument("<name>", "project name")
    .option(
      "--template <template>",
      "Starter template: default | saas (adds Task model + CRUD routes)",
      "default"
    )
    .option(
      "--link",
      "Create or link a remote Backant project immediately using your signed-in account"
    )
    .option("--env <env>", "Default environment when linking (dev, staging, prod)", "dev")
    .option("--account <account>", "Account ID, label, or email to use with --link")
    .option("--token <token>", "Access token to use with --link")
)
  .addHelpText(
    "after",
    `
Examples:
  backant init my-backend
  backant init my-saas --template saas --link
  backant init my-saas --template saas --link --staging
`
  )
  .action(async (name: string, options: InitCommandOptions) => {
    try {
      const template = (options.template || "default") as InitTemplate;
      const createdPath = initializeProject(name, process.cwd(), { template });
      try {
        registerLocalProject(createdPath);
      } catch {
        // Registry tracking is best-effort.
      }

      console.log(`✔ Backant project initialized (${template} template)`);
      console.log(`✔ Default route ensured: GET /hello`);
      if (template === "saas") {
        console.log(`✔ SaaS starter ensured: models/Task/model.json, GET /tasks, POST /tasks`);
      }
      console.log(`✔ Backant agent instructions ensured: AGENTS.md`);
      console.log(
        `✔ Backant agent skill ensured: .agents/skills/bestudio and .claude/skills/bestudio`
      );

      if (options.link) {
        const linked = await linkRemoteProject(createdPath, name, options);
        if (linked) {
          const urls = getServerDashboardUrl(linked.apiUrl, linked.serverId, linked.env);
          console.log(
            `✔ Linked to ${targetLabel(linked.target as any)} project (${linked.serverId})`
          );
          console.log(`  API Base URL: ${linked.apiUrl}/${linked.serverId}/${linked.env}`);
          console.log(`  Overview UI:  ${urls.studioUrl}`);
        }
      }

      console.log(`\nNext steps:`);
      console.log(`  cd ${name}`);
      console.log(`  backant validate`);
      console.log(`  backant dev            # watch, validate & auto-push to dev`);
      console.log(`  backant push --env dev # one-off deploy`);
    } catch (error) {
      console.error(`✖ ${(error as Error).message || "Project initialization failed"}`);
      process.exitCode = 1;
    }
  });
