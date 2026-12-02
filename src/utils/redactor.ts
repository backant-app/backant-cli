/**
 * Client-side secret redaction and allowlist helpers.
 * Runs before any diagnostic metadata leaves the user's machine.
 */

const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const BEARER_PATTERN = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi;
const API_KEY_PATTERN =
  /\b(?:sk-[A-Za-z0-9_-]{12,}|pk_(?:live|test)_[A-Za-z0-9_-]{12,}|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|\d{7,12}:[A-Za-z0-9_-]{30,})\b/g;
const DB_URI_CRED_PATTERN =
  /\b((?:mongodb(?:\+srv)?|postgres(?:ql)?|redis(?:s)?|mysql):\/\/)([^\s/]+)@/gi;
const KEY_VALUE_SECRET_PATTERN =
  /\b(password|passwd|secret|token|access_token|refresh_token|api[_-]?key|authorization|cookie)\s*([:=])\s*(?:"[^"]*"|'[^']*'|[^\s,;}\]]+)/gi;
const MAC_LINUX_HOME_PATTERN = /(?:\/Users\/|\/home\/)[^/\s:'"]+/g;
const WIN_HOME_PATTERN = /[A-Za-z]:\\Users\\[^\\\s:'"]+/g;

const SAFE_FLAG_REGEX = /^--?[a-zA-Z0-9][a-zA-Z0-9_-]{0,48}$/;

export function redactSensitiveText(input: string, maxLength?: number): string {
  let result = input
    .replace(JWT_PATTERN, "[REDACTED_JWT]")
    .replace(BEARER_PATTERN, "$1[REDACTED]")
    .replace(API_KEY_PATTERN, "[REDACTED_KEY]")
    .replace(DB_URI_CRED_PATTERN, "$1[REDACTED]@")
    .replace(KEY_VALUE_SECRET_PATTERN, "$1$2[REDACTED]")
    .replace(MAC_LINUX_HOME_PATTERN, "~")
    .replace(WIN_HOME_PATTERN, "~");

  if (typeof maxLength === "number" && maxLength > 0 && result.length > maxLength) {
    result = `${result.slice(0, Math.max(0, maxLength - 1))}…`;
  }

  return result;
}

/**
 * Extracts ONLY flag names (never flag values or positional arguments) from argv.
 * Example: ["node", "backant", "push", "--env", "prod", "--token=secret"] -> ["--env", "--token"]
 */
export function extractSafeFlagNames(argv: string[]): string[] {
  const flags: string[] = [];
  for (const arg of argv.slice(2)) {
    if (!arg.startsWith("-")) continue;
    if (arg === "--") break;
    const name = arg.split("=")[0]?.trim() || "";
    if (SAFE_FLAG_REGEX.test(name)) {
      flags.push(name);
    }
  }
  return Array.from(new Set(flags)).slice(0, 20);
}

/**
 * Extracts only the pathname from a URL or path, stripping host, query string, and fragment.
 */
export function sanitizeEndpointPath(urlOrPath: string): string {
  const trimmed = urlOrPath.trim();
  if (!trimmed) return "/";
  try {
    const parsed = new URL(trimmed);
    return redactSensitiveText(parsed.pathname || "/", 300);
  } catch {
    const withoutQuery = trimmed.split("?")[0]?.split("#")[0] || "/";
    return redactSensitiveText(withoutQuery, 300);
  }
}

export function sanitizeStackTrace(
  stack: string | undefined,
  maxLength = 2000,
): string | undefined {
  if (!stack || typeof stack !== "string") return undefined;
  const trimmed = stack.trim();
  if (!trimmed) return undefined;
  return redactSensitiveText(trimmed, maxLength);
}
