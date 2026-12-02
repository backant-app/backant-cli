/**
 * Backant CLI Telemetry & Error Reporter
 *
 * - Auto-reports ONLY Backant-originated HTTP 5xx errors and unexpected CLI crashes.
 * - Strictly allowlists technical fields; never sends project files, schemas, .env,
 *   access tokens, flag values, or request/response bodies.
 * - Never forwards credentials automatically to custom/unverified URLs.
 * - Enforces 15-minute local deduplication and a 2500ms network timeout.
 * - Writes all telemetry notices to stderr so stdout (--json) is never corrupted.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  type ConnectionTarget,
  normalizeApiUrl,
} from "./connection.js";
import { getCliVersion } from "./package-info.js";
import {
  extractSafeFlagNames,
  redactSensitiveText,
  sanitizeEndpointPath,
  sanitizeStackTrace,
} from "./redactor.js";
import {
  computeReportFingerprint,
  type ReportCategory,
} from "./report-fingerprint.js";

export type ReportSource = "cli-auto" | "cli-manual";
export type VerifiedReportTarget = "cloud" | "staging" | "local";

export const REPORT_TIMEOUT_MS = 2500;
export const LOCAL_DEDUP_TTL_MS = 15 * 60 * 1000; // 15 minutes

export interface TelemetryConfig {
  autoReport: boolean;
}

export interface AllowlistedReportPayload {
  category: ReportCategory;
  source: ReportSource;
  target: VerifiedReportTarget | "custom";
  summary: string;
  details?: string;
  command?: string;
  flags?: string[];
  endpoint?: string;
  httpStatus?: number;
  errorCode?: string;
  errorMessage?: string;
  stackTrace?: string;
  traceId?: string;
  clientMeta: {
    cliVersion: string;
    nodeVersion: string;
    os: string;
    agent: string;
  };
}

export interface LastErrorRecord {
  category: "platform_error" | "cli_crash";
  target: VerifiedReportTarget | "custom";
  command?: string;
  flags?: string[];
  endpoint?: string;
  httpStatus?: number;
  traceId?: string;
  errorCode?: string;
  errorMessage: string;
  stackTrace?: string;
  recordedAt: string;
}

interface DedupCacheEntry {
  code?: string;
  reportedAt: number;
}

type DedupCacheFile = Record<string, DedupCacheEntry>;

export interface ReportSubmissionResult {
  sent: boolean;
  deduplicatedLocal?: boolean;
  code?: string;
  deduplicatedServer?: boolean;
  occurrenceCount?: number;
  traceLinked?: boolean;
  skippedReason?: string;
}

function bestudioDir(): string {
  return path.join(os.homedir(), ".bestudio");
}

export function telemetryConfigPath(): string {
  return path.join(bestudioDir(), "telemetry.json");
}

export function reportCachePath(): string {
  return path.join(bestudioDir(), "report-cache.json");
}

export function lastErrorPath(): string {
  return path.join(bestudioDir(), "last-error.json");
}

function writePrivateJson(filePath: string, data: unknown): void {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
    const tmpPath = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2) + "\n", {
      encoding: "utf8",
      mode: 0o600,
    });
    fs.renameSync(tmpPath, filePath);
  } catch {
    // Telemetry filesystem persistence must never break CLI commands.
  }
}

export function readTelemetryConfig(): TelemetryConfig {
  try {
    const raw = JSON.parse(fs.readFileSync(telemetryConfigPath(), "utf8")) as Partial<TelemetryConfig>;
    if (typeof raw.autoReport === "boolean") {
      return { autoReport: raw.autoReport };
    }
  } catch {
    // Missing or unreadable -> default enabled
  }
  return { autoReport: true };
}

export function writeTelemetryConfig(config: TelemetryConfig): void {
  writePrivateJson(telemetryConfigPath(), { autoReport: Boolean(config.autoReport) });
}

export function isTelemetryDisabledByEnv(): boolean {
  const val = (process.env.BACKANT_NO_REPORT || "").trim().toLowerCase();
  return val === "1" || val === "true" || val === "yes";
}

export function isAutoReportingEnabled(): boolean {
  if (isTelemetryDisabledByEnv()) return false;
  return readTelemetryConfig().autoReport;
}

export function isVerifiedBackantTarget(
  target: ConnectionTarget,
): target is VerifiedReportTarget {
  return target === "cloud" || target === "staging" || target === "local";
}

export function detectCodingAgent(): string {
  const env = process.env;
  if (env.CURSOR_TRACE_ID || env.CURSOR_AGENT || env.CURSOR_SESSION_ID) {
    return "cursor";
  }
  if (env.CLAUDECODE || env.CLAUDE_CODE || env.CLAUDE_CODE_ENTRYPOINT) {
    return "claude-code";
  }
  if (env.ANTIGRAVITY_AGENT || env.ANTIGRAVITY_CLI || env.AGY_CONVERSATION_ID) {
    return "antigravity";
  }
  if (env.CODEX_SANDBOX || env.CODEX_CLI || env.CODEX_THREAD_ID) {
    return "codex";
  }
  return "unknown";
}

function readDedupCache(now: number): DedupCacheFile {
  try {
    const raw = JSON.parse(fs.readFileSync(reportCachePath(), "utf8")) as DedupCacheFile;
    if (!raw || typeof raw !== "object") return {};
    const pruned: DedupCacheFile = {};
    for (const [key, entry] of Object.entries(raw)) {
      if (
        entry &&
        typeof entry.reportedAt === "number" &&
        now - entry.reportedAt < LOCAL_DEDUP_TTL_MS
      ) {
        pruned[key] = entry;
      }
    }
    return pruned;
  } catch {
    return {};
  }
}

function recordDedupCache(fingerprint: string, code: string | undefined, now: number): void {
  const cache = readDedupCache(now);
  cache[fingerprint] = { code, reportedAt: now };
  writePrivateJson(reportCachePath(), cache);
}

export function saveLastError(record: LastErrorRecord): void {
  const sanitized: LastErrorRecord = {
    category: record.category,
    target: record.target,
    ...(record.command && { command: redactSensitiveText(record.command, 64) }),
    ...(record.flags && record.flags.length > 0 && { flags: record.flags.slice(0, 20) }),
    ...(record.endpoint && { endpoint: redactSensitiveText(record.endpoint, 300) }),
    ...(record.httpStatus !== undefined && { httpStatus: record.httpStatus }),
    ...(record.traceId && { traceId: record.traceId.trim().slice(0, 80) }),
    ...(record.errorCode && { errorCode: redactSensitiveText(record.errorCode, 120) }),
    errorMessage: redactSensitiveText(record.errorMessage || "Unexpected error", 500),
    ...(record.stackTrace && { stackTrace: sanitizeStackTrace(record.stackTrace, 2000) }),
    recordedAt: record.recordedAt,
  };
  writePrivateJson(lastErrorPath(), sanitized);
}

export function readLastError(): LastErrorRecord | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(lastErrorPath(), "utf8")) as LastErrorRecord;
    if (!parsed || typeof parsed.errorMessage !== "string") return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Strictly constructs an allowlisted report payload. No arbitrary keys can enter.
 */
export function buildSanitizedReportPayload(input: {
  category: ReportCategory;
  source: ReportSource;
  target: ConnectionTarget;
  summary: string;
  details?: string;
  command?: string;
  argv?: string[];
  flags?: string[];
  method?: string;
  endpointPath?: string;
  httpStatus?: number;
  errorCode?: string;
  errorMessage?: string;
  stackTrace?: string;
  traceId?: string;
}): AllowlistedReportPayload {
  const target: VerifiedReportTarget | "custom" = isVerifiedBackantTarget(input.target)
    ? input.target
    : "custom";

  const command = input.command
    ? redactSensitiveText(input.command.split(/\s+/)[0] || "", 64)
    : undefined;

  const flags =
    input.flags && input.flags.length > 0
      ? input.flags.slice(0, 20)
      : input.argv
        ? extractSafeFlagNames(input.argv)
        : undefined;

  const cleanPath = input.endpointPath
    ? sanitizeEndpointPath(input.endpointPath)
    : undefined;
  const endpoint = cleanPath
    ? input.method
      ? `${input.method.toUpperCase()} ${cleanPath}`
      : cleanPath
    : undefined;

  const summary = redactSensitiveText(input.summary.trim() || "Backant error report", 400);
  const details = input.details?.trim()
    ? redactSensitiveText(input.details.trim(), 2000)
    : undefined;
  const errorCode = input.errorCode?.trim()
    ? redactSensitiveText(input.errorCode.trim(), 120)
    : undefined;
  const errorMessage = input.errorMessage?.trim()
    ? redactSensitiveText(input.errorMessage.trim(), 1000)
    : undefined;
  const stackTrace = sanitizeStackTrace(input.stackTrace, 2000);
  const traceId = input.traceId?.trim() ? input.traceId.trim().slice(0, 80) : undefined;

  return {
    category: input.category,
    source: input.source,
    target,
    summary,
    ...(details ? { details } : {}),
    ...(command ? { command } : {}),
    ...(flags && flags.length > 0 ? { flags } : {}),
    ...(endpoint ? { endpoint } : {}),
    ...(input.httpStatus !== undefined ? { httpStatus: input.httpStatus } : {}),
    ...(errorCode ? { errorCode } : {}),
    ...(errorMessage ? { errorMessage } : {}),
    ...(stackTrace ? { stackTrace } : {}),
    ...(traceId ? { traceId } : {}),
    clientMeta: {
      cliVersion: getCliVersion(),
      nodeVersion: process.version,
      os: `${os.platform()}-${os.arch()}`,
      agent: detectCodingAgent(),
    },
  };
}

export async function postReportPayload(input: {
  apiUrl: string;
  accessToken: string;
  payload: AllowlistedReportPayload;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<{
  ok: boolean;
  code?: string;
  deduplicated?: boolean;
  occurrenceCount?: number;
  traceLinked?: boolean;
  error?: string;
}> {
  const fetcher = input.fetchImpl ?? globalThis.fetch;
  const url = `${normalizeApiUrl(input.apiUrl)}/system/reports`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? REPORT_TIMEOUT_MS);
  try {
    const response = await fetcher(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${input.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input.payload),
      signal: controller.signal,
    });

    const body = (await response.json().catch(() => ({}))) as {
      success?: boolean;
      data?: {
        code?: string;
        deduplicated?: boolean;
        occurrenceCount?: number;
        traceLinked?: boolean;
      };
      error?: string;
    };

    if (!response.ok || body.success === false) {
      return {
        ok: false,
        error: body.error || `HTTP ${response.status}`,
      };
    }

    return {
      ok: true,
      code: body.data?.code,
      deduplicated: body.data?.deduplicated,
      occurrenceCount: body.data?.occurrenceCount,
      traceLinked: body.data?.traceLinked,
    };
  } catch (error: any) {
    return {
      ok: false,
      error: error?.name === "TimeoutError" || error?.name === "AbortError"
        ? "Report request timed out"
        : error?.message || "Failed to reach Backant reports API",
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function reportApiPlatformError(input: {
  apiUrl: string;
  accessToken?: string;
  target: ConnectionTarget;
  command: string;
  method: string;
  endpointPath: string;
  httpStatus: number;
  traceId?: string;
  errorCode?: string;
  errorMessage: string;
  argv?: string[];
  silentNotice?: boolean;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<ReportSubmissionResult> {
  // Auto-report strictly for HTTP 5xx (Backant platform/gateway failures) only.
  if (input.httpStatus < 500 || input.httpStatus > 599) {
    return { sent: false, skippedReason: "non_5xx_status" };
  }

  const payload = buildSanitizedReportPayload({
    category: "platform_error",
    source: "cli-auto",
    target: input.target,
    summary: input.errorMessage || `HTTP ${input.httpStatus} on ${input.command}`,
    command: input.command,
    argv: input.argv ?? process.argv,
    method: input.method,
    endpointPath: input.endpointPath,
    httpStatus: input.httpStatus,
    errorCode: input.errorCode,
    errorMessage: input.errorMessage,
    traceId: input.traceId,
  });

  saveLastError({
    category: "platform_error",
    target: payload.target,
    command: payload.command,
    flags: payload.flags,
    endpoint: payload.endpoint,
    httpStatus: payload.httpStatus,
    traceId: payload.traceId,
    errorCode: payload.errorCode,
    errorMessage: payload.errorMessage || payload.summary,
    recordedAt: new Date().toISOString(),
  });

  if (!isAutoReportingEnabled()) {
    return { sent: false, skippedReason: "telemetry_disabled" };
  }

  // Never automatically forward user access token to custom/unverified API URLs.
  if (!isVerifiedBackantTarget(input.target)) {
    return { sent: false, skippedReason: "unverified_target" };
  }

  if (!input.accessToken) {
    return { sent: false, skippedReason: "not_authenticated" };
  }

  const fingerprint = computeReportFingerprint({
    category: payload.category,
    command: payload.command,
    endpoint: payload.endpoint,
    httpStatus: payload.httpStatus,
    errorCode: payload.errorCode,
    message: payload.errorMessage || payload.summary,
  });

  const now = Date.now();
  const cache = readDedupCache(now);
  if (cache[fingerprint]) {
    return {
      sent: false,
      deduplicatedLocal: true,
      code: cache[fingerprint].code,
      skippedReason: "local_dedup",
    };
  }

  const res = await postReportPayload({
    apiUrl: input.apiUrl,
    accessToken: input.accessToken,
    payload,
    timeoutMs: input.timeoutMs,
    fetchImpl: input.fetchImpl,
  });

  if (!res.ok) {
    return { sent: false, skippedReason: "network_or_api_error" };
  }

  recordDedupCache(fingerprint, res.code, now);

  if (!input.silentNotice && res.code) {
    process.stderr.write(
      `\n📨 Automatically reported to Backant (${res.code})\n`,
    );
  }

  return {
    sent: true,
    code: res.code,
    deduplicatedServer: res.deduplicated,
    occurrenceCount: res.occurrenceCount,
    traceLinked: res.traceLinked,
  };
}

const EXPECTED_USER_ERROR_CODES = new Set([
  "ENOENT",
  "EACCES",
  "EPERM",
  "EISDIR",
  "ENOTDIR",
  "EEXIST",
  "EADDRINUSE",
]);

export function isUnexpectedCliCrash(error: unknown): boolean {
  if (!error || typeof error !== "object") return true;
  const err = error as { name?: string; code?: string };
  if (err.name === "CommanderError") return false;
  if (typeof err.code === "string" && err.code.startsWith("commander.")) return false;
  if (typeof err.code === "string" && EXPECTED_USER_ERROR_CODES.has(err.code)) {
    return false;
  }
  return true;
}

export async function reportCliCrash(input: {
  error: unknown;
  command?: string;
  argv?: string[];
  apiUrl: string;
  accessToken?: string;
  target: ConnectionTarget;
  silentNotice?: boolean;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<ReportSubmissionResult> {
  if (!isUnexpectedCliCrash(input.error)) {
    return { sent: false, skippedReason: "expected_user_error" };
  }

  const errObj = input.error instanceof Error ? input.error : null;
  const rawMessage = errObj?.message || String(input.error || "Unexpected CLI crash");
  const rawCode =
    errObj && "code" in errObj && typeof (errObj as { code?: unknown }).code === "string"
      ? (errObj as { code: string }).code
      : errObj?.name || "CLI_CRASH";

  const payload = buildSanitizedReportPayload({
    category: "cli_crash",
    source: "cli-auto",
    target: input.target,
    summary: rawMessage,
    command: input.command || (input.argv ?? process.argv)[2],
    argv: input.argv ?? process.argv,
    errorCode: rawCode,
    errorMessage: rawMessage,
    stackTrace: errObj?.stack,
  });

  saveLastError({
    category: "cli_crash",
    target: payload.target,
    command: payload.command,
    flags: payload.flags,
    errorCode: payload.errorCode,
    errorMessage: payload.errorMessage || payload.summary,
    stackTrace: payload.stackTrace,
    recordedAt: new Date().toISOString(),
  });

  if (!isAutoReportingEnabled()) {
    return { sent: false, skippedReason: "telemetry_disabled" };
  }

  if (!isVerifiedBackantTarget(input.target)) {
    return { sent: false, skippedReason: "unverified_target" };
  }

  if (!input.accessToken) {
    return { sent: false, skippedReason: "not_authenticated" };
  }

  const fingerprint = computeReportFingerprint({
    category: payload.category,
    command: payload.command,
    errorCode: payload.errorCode,
    message: payload.errorMessage || payload.summary,
  });

  const now = Date.now();
  const cache = readDedupCache(now);
  if (cache[fingerprint]) {
    return {
      sent: false,
      deduplicatedLocal: true,
      code: cache[fingerprint].code,
      skippedReason: "local_dedup",
    };
  }

  const res = await postReportPayload({
    apiUrl: input.apiUrl,
    accessToken: input.accessToken,
    payload,
    timeoutMs: input.timeoutMs,
    fetchImpl: input.fetchImpl,
  });

  if (!res.ok) {
    return { sent: false, skippedReason: "network_or_api_error" };
  }

  recordDedupCache(fingerprint, res.code, now);

  if (!input.silentNotice && res.code) {
    process.stderr.write(
      `\n📨 Automatically reported CLI crash to Backant (${res.code})\n`,
    );
  }

  return {
    sent: true,
    code: res.code,
    deduplicatedServer: res.deduplicated,
    occurrenceCount: res.occurrenceCount,
  };
}
