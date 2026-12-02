/**
 * Shared Backant API Response & 5xx Auto-Reporting Helper
 *
 * Centralizes X-Backant-Trace-Id extraction (with JSON body fallback) and
 * automatic 5xx platform error reporting across CLI commands.
 */

import { targetFromApiUrl, type ConnectionTarget } from "./connection.js";
import { reportApiPlatformError } from "./error-reporter.js";

export interface BackantApiError extends Error {
  status?: number;
  traceId?: string;
  autoReportedCode?: string;
}

export function extractTraceId(
  response: Pick<Response, "headers">,
  body?: unknown,
): string | undefined {
  const fromHeader = response.headers?.get?.("x-backant-trace-id")?.trim();
  if (fromHeader) return fromHeader;

  if (body && typeof body === "object" && "traceId" in body) {
    const fromBody = (body as { traceId?: unknown }).traceId;
    if (typeof fromBody === "string" && fromBody.trim()) {
      return fromBody.trim();
    }
  }
  return undefined;
}

export function extractErrorMessageFromBody(
  body: unknown,
  fallback: string,
): { message: string; code?: string } {
  if (body && typeof body === "object") {
    const obj = body as Record<string, unknown>;
    if (typeof obj.error === "string" && obj.error.trim()) {
      return {
        message: obj.error.trim(),
        code: typeof obj.code === "string" ? obj.code : undefined,
      };
    }
    if (obj.error && typeof obj.error === "object") {
      const errObj = obj.error as Record<string, unknown>;
      const msg =
        typeof errObj.message === "string" && errObj.message.trim()
          ? errObj.message.trim()
          : fallback;
      const code =
        typeof errObj.code === "string"
          ? errObj.code
          : typeof obj.code === "string"
            ? obj.code
            : undefined;
      return { message: msg, code };
    }
    if (typeof obj.message === "string" && obj.message.trim()) {
      return {
        message: obj.message.trim(),
        code: typeof obj.code === "string" ? obj.code : undefined,
      };
    }
  }
  return { message: fallback };
}

/**
 * Inspects a failed API response, auto-reports 5xx (including non-JSON 5xx gateway
 * responses) without duplicating logic per command, and returns a structured Error.
 */
export async function handleApiErrorResponse(input: {
  response: Response;
  body?: unknown;
  nonJson?: boolean;
  apiUrl: string;
  accessToken?: string;
  target?: ConnectionTarget;
  command: string;
  method: string;
  endpointPath: string;
  defaultMessage?: string;
  argv?: string[];
  silentNotice?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<BackantApiError> {
  const traceId = extractTraceId(input.response, input.body);
  const status = input.response.status;
  const fallbackMsg = input.nonJson
    ? `BE Studio returned a non-JSON response (HTTP ${status}).`
    : input.defaultMessage || input.response.statusText || `Request failed (HTTP ${status})`;

  const extracted = input.nonJson
    ? { message: fallbackMsg, code: `HTTP_${status}_NON_JSON` }
    : extractErrorMessageFromBody(input.body, fallbackMsg);

  const resolvedTarget = input.target ?? targetFromApiUrl(input.apiUrl);
  let autoReportedCode: string | undefined;

  if (status >= 500) {
    const reportRes = await reportApiPlatformError({
      apiUrl: input.apiUrl,
      accessToken: input.accessToken,
      target: resolvedTarget,
      command: input.command,
      method: input.method,
      endpointPath: input.endpointPath,
      httpStatus: status,
      traceId,
      errorCode: extracted.code,
      errorMessage: extracted.message,
      argv: input.argv,
      silentNotice: input.silentNotice,
      fetchImpl: input.fetchImpl,
    });
    autoReportedCode = reportRes.code;
  }

  const err = new Error(extracted.message) as BackantApiError;
  err.status = status;
  err.traceId = traceId;
  err.autoReportedCode = autoReportedCode;
  return err;
}
