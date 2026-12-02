import { Command } from "commander";
import readline from "readline";
import {
  addTargetOptions,
  describeConnectionTarget,
  getConnectionTarget,
  getTargetApiUrl,
  saveAuthProfile,
} from "../utils/connection.js";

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

function question(rl: readline.Interface, prompt: string): Promise<string> {
  return new Promise((resolve) => {
    rl.question(prompt, (answer) => {
      resolve(answer);
    });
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
      // Handle special characters
      if (char === "\u0003") {
        // Ctrl+C
        stdin.setRawMode(false);
        stdin.pause();
        stdin.removeListener("data", onData);
        process.exit(0);
      } else if (char === "\r" || char === "\n") {
        // Enter
        stdin.setRawMode(false);
        stdin.pause();
        stdin.removeListener("data", onData);
        process.stdout.write("\n");
        resolve(password);
      } else if (char === "\u007f" || char === "\b") {
        // Backspace
        if (password.length > 0) {
          password = password.slice(0, -1);
          process.stdout.write("\b \b");
        }
      } else {
        // Regular character
        password += char;
        process.stdout.write("*");
      }
    };

    stdin.on("data", onData);
  });
}

async function promptCredentials(): Promise<{
  email: string;
  password: string;
}> {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  try {
    const email = await question(rl, "Email: ");
    rl.close();
    const password = await questionMasked("Password: ");
    return { email, password };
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
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        email,
        password,
      }),
    });
  } catch (error: any) {
    throw new Error(
      `Network error: ${error.message || "Failed to connect to server"}`
    );
  }

  let apiResponse: BackendApiResponse;
  try {
    apiResponse = await response.json();
  } catch (error: any) {
    throw new Error("Failed to parse response as JSON");
  }

  // Backend returns { success: false, error: "..." } on failure
  if (!response.ok || !apiResponse.success) {
    const errorMessage =
      apiResponse.error || response.statusText || "Login failed";
    throw new Error(errorMessage);
  }

  // Validate response structure
  if (!apiResponse.data) {
    throw new Error("Response missing data field");
  }

  const data = apiResponse.data;

  if (!data.token) {
    throw new Error("Response missing token field");
  }

  if (!data.userId) {
    throw new Error("Response missing userId field");
  }

  if (!data.tenantId) {
    throw new Error("Response missing tenantId field");
  }

  return data;
}

function saveAuth(
  target: ReturnType<typeof getConnectionTarget>,
  apiUrl: string,
  email: string,
  loginResponse: LoginResponse
): void {
  saveAuthProfile(target, apiUrl, {
    accessToken: loginResponse.token,
    email,
    userId: loginResponse.userId,
    tenantId: loginResponse.tenantId,
    loggedInAt: new Date().toISOString(),
  });
}

async function loginCommand(options: {
  local?: boolean;
  staging?: boolean;
  url?: string;
  email?: string;
  password?: string;
}) {
  try {
    const apiUrl = getTargetApiUrl(options);
    const target = getConnectionTarget(options);
    const email = options.email?.trim();
    const password = options.password;
    const credentials =
      email && password
        ? { email, password }
        : await promptCredentials();

    // Make login request
    const loginResponse = await loginRequest(
      apiUrl,
      credentials.email,
      credentials.password
    );

    // Save auth data
    saveAuth(target, apiUrl, credentials.email, loginResponse);

    console.log(
      `✔ Logged in to ${describeConnectionTarget(options)} as ${credentials.email}`
    );
  } catch (error: any) {
    console.error("✖ Login failed");
    if (error.message) {
      console.error(`  ${error.message}`);
    }
    process.exit(1);
  }
}

export const loginCommandDefinition = addTargetOptions(
  new Command("login").description(
    "Authenticate with BE Studio Cloud (production), staging, or a custom/local instance"
  )
)
  .option("--email <email>", "Email for non-interactive login")
  .option("--password <password>", "Password for non-interactive login")
  .addHelpText(
    "after",
    `
Examples:
  backant login
  backant login --staging
  backant login --staging --email you@example.com --password '***'
  backant login --local

Cloud, staging, and local credentials are saved separately. Each target
requires a one-time login. Default (no flag) is Cloud / production.
`
  )
  .action(loginCommand);
