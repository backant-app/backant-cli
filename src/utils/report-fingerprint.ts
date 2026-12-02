/**
 * Deterministic report fingerprint matching backend deduplication logic.
 */

import { createHash } from "node:crypto";

export type ReportCategory =
  | "platform_error"
  | "cli_crash"
  | "dx_issue"
  | "feature_request";

function normalizeMessageForFingerprint(message: string): string {
  return message
    .toLowerCase()
    .replace(/\btr_[a-f0-9]{8,32}\b/g, "<trace>")
    .replace(
      /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g,
      "<uuid>",
    )
    .replace(/\b[0-9a-f]{24}\b/g, "<oid>")
    .replace(/\b\d{4}-\d{2}-\d{2}t\d{2}:\d{2}:\d{2}(?:\.\d+)?z?\b/g, "<ts>")
    .replace(/\b\d+\b/g, "<n>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

export function computeReportFingerprint(parts: {
  category: ReportCategory;
  command?: string;
  endpoint?: string;
  httpStatus?: number;
  errorCode?: string;
  message?: string;
}): string {
  const normalized = [
    parts.category,
    (parts.command || "").toLowerCase().trim(),
    (parts.endpoint || "").toLowerCase().trim(),
    parts.httpStatus ? String(parts.httpStatus) : "",
    (parts.errorCode || "").toLowerCase().trim(),
    normalizeMessageForFingerprint(parts.message || ""),
  ].join("|");

  return createHash("sha256").update(normalized).digest("hex").slice(0, 24);
}
