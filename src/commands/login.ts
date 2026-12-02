import { Command } from "commander";
import { execFile } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import http from "node:http";
import readline from "readline";
import {
  addTargetOptions,
  describeConnectionTarget,
  getConnectionTarget,
  getDashboardBaseUrl,
  getTargetApiUrl,
} from "../utils/connection.js";
import { saveAccountSession } from "../utils/accounts-store.js";

interface LoginResponse {
  token: string;
  userId: string;
  tenantId: string;
}

interface BackendApiResponse {
  success: boolean;
  data?: LoginResponse;
  error?: string;
}

interface OAuthTokenResponse {
  success: boolean;
  data?: {
    access_token?: string;
    token?: string;
    refresh_token?: string;
    session_id?: string;
    userId?: string;
    tenantId?: string;
    user?: {
      id?: string;
      email?: string;
      tenantId?: string;
    };
  };
  error?: string;
  message?: string;
}

function question(rl: readline.Interface, prompt: string): Promise<string> {
  return new Promise((resolve) => {
    rl.question(prompt, (answer) => resolve(answer));
  });
}

function questionMasked(prompt: string): Promise<string> {
  return new Promise((resolve) => {
    process.stdout.write(prompt);
    const stdin = process.stdin;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");

    let password = "";
    const onData = (char: string) => {
      if (char === "\u0003") {
        stdin.setRawMode(false);
        stdin.pause();
        stdin.removeListener("data", onData);
        process.exit(0);
      } else if (char === "\r" || char === "\n") {
        stdin.setRawMode(false);
        stdin.pause();
        stdin.removeListener("data", onData);
        process.stdout.write("\n");
        resolve(password);
      } else if (char === "\u007f" || char === "\b") {
        if (password.length > 0) {
          password = password.slice(0, -1);
          process.stdout.write("\b \b");
        }
      } else {
        password += char;
        process.stdout.write("*");
      }
    };
    stdin.on("data", onData);
  });
}

async function promptCredentials(): Promise<{ email: string; password: string }> {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  try {
    const email = await question(rl, "Email: ");
    rl.close();
    const password = await questionMasked("Password: ");
    return { email: email.trim(), password };
  } catch (error) {
    rl.close();
    throw error;
  }
}

async function loginRequest(
  apiUrl: string,
  email: string,
  password: string
): Promise<LoginResponse> {
  const url = `${apiUrl}/auth/login`;
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
  } catch (error: any) {
    throw new Error(
      `Network error: ${error.message || "Failed to connect to server"}`
    );
  }

  let apiResponse: BackendApiResponse;
  try {
    apiResponse = (await response.json()) as BackendApiResponse;
  } catch {
    throw new Error("Failed to parse response as JSON");
  }

  if (!response.ok || !apiResponse.success) {
    throw new Error(apiResponse.error || response.statusText || "Login failed");
  }

  const data = apiResponse.data;
  if (!data?.token || !data?.userId || !data?.tenantId) {
    throw new Error("Unexpected login response from server");
  }
  return data;
}

function openBrowserUrl(url: string): void {
  const cmd =
    process.platform === "darwin"
      ? "open"
      : process.platform === "win32"
        ? "cmd"
        : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  execFile(cmd, args, () => {
    // ignore browser spawn errors; URL is also printed
  });
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function callbackHtml(title: string, subtitle: string, ok: boolean): string {
  const accent = ok ? "#059669" : "#dc2626";
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${title}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Inter", sans-serif; background: #f6f7f9; color: #111827; display: grid; place-items: center; min-height: 100vh; margin: 0; }
    .card { background: #fff; border: 1px solid #e5e7eb; border-radius: 14px; padding: 28px 32px; max-width: 420px; text-align: center; box-shadow: 0 12px 32px rgba(0,0,0,0.06); }
    .dot { width: 42px; height: 42px; border-radius: 12px; background: ${accent}; color: #fff; display: inline-grid; place-items: center; font-size: 20px; font-weight: 700; margin-bottom: 14px; }
    h1 { font-size: 18px; margin: 0 0 8px; }
    p { font-size: 13px; color: #6b7280; margin: 0; line-height: 1.5; }
  </style>
</head>
<body>
  <div class="card">
    <div class="dot">${ok ? "✓" : "!"}</div>
    <h1>${title}</h1>
    <p>${subtitle}</p>
  </div>
</body>
</html>`;
}

async function browserOAuthPkceLogin(input: {
  target: ReturnType<typeof getConnectionTarget>;
  apiUrl: string;
  targetDescription: string;
  clientId: "backant-cli" | "backant-desktop";
  label?: string;
  quiet?: boolean;
}): Promise<{
  email?: string;
  label: string;
  id: string;
  storage: string;
}> {
  const codeVerifier = randomBytes(48).toString("base64url");
  const codeChallenge = createHash("sha256")
    .update(codeVerifier)
    .digest("base64url");
  const state = randomBytes(24).toString("base64url");

  let resolveCallback!: (result: { code: string; label?: string }) => void;
  let rejectCallback!: (err: Error) => void;
  const callbackPromise = new Promise<{ code: string; label?: string }>(
    (resolve, reject) => {
      resolveCallback = resolve;
      rejectCallback = reject;
    }
  );

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
    if (req.method !== "GET" || reqUrl.pathname !== "/callback") {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not found");
      return;
    }

    const returnedState = reqUrl.searchParams.get("state") || "";
    const error = reqUrl.searchParams.get("error");
    const code = reqUrl.searchParams.get("code") || "";
    const returnedLabel = reqUrl.searchParams.get("label") || undefined;

    if (!returnedState || !safeEqual(returnedState, state)) {
      res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
      res.end(
        callbackHtml(
          "Authorization Failed",
          "Invalid OAuth state parameter. Please retry sign-in.",
          false
        )
      );
      rejectCallback(new Error("OAuth state verification failed"));
      return;
    }

    if (error) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(
        callbackHtml(
          "Authorization Cancelled",
          "You cancelled sign-in. You can close this browser tab.",
          false
        )
      );
      rejectCallback(new Error(`Authorization denied (${error})`));
      return;
    }

    if (!code) {
      res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
      res.end(
        callbackHtml(
          "Missing Authorization Code",
          "No authorization code was returned. Please retry sign-in.",
          false
        )
      );
      rejectCallback(new Error("Missing authorization code in callback"));
      return;
    }

    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(
      callbackHtml(
        "Signed in to Backant",
        "Authentication complete. You can close this tab and return to Backant.",
        true
      )
    );
    resolveCallback({ code, label: returnedLabel });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const addr = server.address();
  if (!addr || typeof addr !== "object") {
    server.close();
    throw new Error("Could not bind local callback server on 127.0.0.1");
  }

  const redirectUri = `http://127.0.0.1:${addr.port}/callback`;
  const dashboardBase = getDashboardBaseUrl(input.apiUrl);
  const authUrl = new URL(`${dashboardBase}/cli-auth`);
  authUrl.searchParams.set("client_id", input.clientId);
  authUrl.searchParams.set("redirect_uri", redirectUri);
  authUrl.searchParams.set("code_challenge", codeChallenge);
  authUrl.searchParams.set("code_challenge_method", "S256");
  authUrl.searchParams.set("state", state);
  if (input.label?.trim()) {
    authUrl.searchParams.set("label", input.label.trim());
  }

  if (input.quiet) {
    console.error(`Opening browser to sign in to ${input.targetDescription}...`);
    console.error(`  ${authUrl.toString()}`);
  } else {
    console.log(`Opening browser to sign in to ${input.targetDescription}...`);
    console.log(`  If the browser does not open automatically, visit:\n  ${authUrl.toString()}`);
  }
  openBrowserUrl(authUrl.toString());

  const timeout = setTimeout(() => {
    rejectCallback(new Error("Timed out waiting for browser authorization (3 minutes)"));
  }, 3 * 60 * 1000);

  let callbackResult: { code: string; label?: string };
  try {
    callbackResult = await callbackPromise;
  } finally {
    clearTimeout(timeout);
    server.close();
  }

  // Exchange single-use authorization code + PKCE code_verifier
  const tokenRes = await fetch(`${input.apiUrl}/auth/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      grant_type: "authorization_code",
      client_id: input.clientId,
      code: callbackResult.code,
      redirect_uri: redirectUri,
      code_verifier: codeVerifier,
    }),
  });

  const tokenBody = (await tokenRes.json().catch(() => ({}))) as OAuthTokenResponse;
  const data = tokenBody.data;
  const accessToken = data?.access_token || data?.token;

  if (!tokenRes.ok || !tokenBody.success || !accessToken) {
    throw new Error(
      tokenBody.message ||
        tokenBody.error ||
        `Token exchange failed (HTTP ${tokenRes.status})`
    );
  }

  const saved = saveAccountSession({
    target: input.target,
    apiUrl: input.apiUrl,
    accessToken,
    refreshToken: data?.refresh_token,
    sessionId: data?.session_id,
    email: data?.user?.email,
    userId: data?.user?.id || data?.userId,
    tenantId: data?.user?.tenantId || data?.tenantId,
    label: callbackResult.label || input.label,
    makeActive: true,
  });

  return {
    email: saved.email,
    label: saved.label,
    id: saved.id,
    storage: saved.storage,
  };
}

async function loginCommand(options: {
  local?: boolean;
  staging?: boolean;
  url?: string;
  email?: string;
  password?: string;
  label?: string;
  web?: boolean;
  browser?: boolean;
  client?: string;
  json?: boolean;
}) {
  try {
    const apiUrl = getTargetApiUrl(options);
    const target = getConnectionTarget(options);
    const targetDesc = describeConnectionTarget(options);
    const email = options.email?.trim();
    const password = options.password;

    const useBrowser =
      Boolean(options.web) ||
      (options.browser !== false && !email && !password && process.stdin.isTTY);

    if (useBrowser) {
      const clientId =
        options.client === "backant-desktop" ? "backant-desktop" : "backant-cli";
      const result = await browserOAuthPkceLogin({
        target,
        apiUrl,
        targetDescription: targetDesc,
        clientId,
        label: options.label,
        quiet: Boolean(options.json),
      });

      if (options.json) {
        console.log(JSON.stringify({ success: true, account: result }, null, 2));
        return;
      }

      console.log(
        `✔ Signed in to ${targetDesc} as ${result.email || result.id} [${result.label}] (stored in ${result.storage})`
      );
      return;
    }

    const credentials =
      email && password ? { email, password } : await promptCredentials();

    const loginResponse = await loginRequest(
      apiUrl,
      credentials.email,
      credentials.password
    );

    const saved = saveAccountSession({
      target,
      apiUrl,
      accessToken: loginResponse.token,
      email: credentials.email,
      userId: loginResponse.userId,
      tenantId: loginResponse.tenantId,
      label: options.label,
      makeActive: true,
    });

    if (options.json) {
      console.log(
        JSON.stringify(
          {
            success: true,
            account: {
              id: saved.id,
              label: saved.label,
              email: saved.email,
              storage: saved.storage,
            },
          },
          null,
          2
        )
      );
      return;
    }

    console.log(
      `✔ Logged in to ${targetDesc} as ${credentials.email} [${saved.label}] (stored in ${saved.storage})`
    );
  } catch (error: any) {
    if (options.json) {
      console.log(
        JSON.stringify({ success: false, error: error?.message || "Login failed" })
      );
    } else {
      console.error("✖ Login failed");
      if (error?.message) {
        console.error(`  ${error.message}`);
      }
    }
    process.exit(1);
  }
}

export const loginCommandDefinition = addTargetOptions(
  new Command("login").description(
    "Authenticate with Backant Cloud (production), staging, or local via OAuth 2.1 + PKCE browser login or email/password"
  )
)
  .option("--web", "Force OAuth 2.1 + PKCE browser-based login")
  .option("--no-browser", "Use interactive terminal email/password prompt instead of browser login")
  .option("--label <label>", "Account label for multi-account switching (e.g. Personal, Work)")
  .option("--client <clientId>", "OAuth client ID (backant-cli or backant-desktop)", "backant-cli")
  .option("--email <email>", "Email for non-interactive password login")
  .option("--password <password>", "Password for non-interactive password login")
  .option("--json", "Output structured JSON")
  .addHelpText(
    "after",
    `
Examples:
  backant login
  backant login --label Work
  backant login --staging --label Personal
  backant login --no-browser
  backant login --staging --email you@example.com --password '***'
`
  )
  .action(loginCommand);
