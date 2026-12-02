import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const KEYCHAIN_SERVICE = "app.backant.cli.credentials";

export interface StoredAccountSecret {
  accessToken: string;
  refreshToken?: string;
}

export type CredentialStoreBackend = "macos-keychain" | "file-0600";

function isMacKeychainEnabled(): boolean {
  if (process.platform !== "darwin") return false;
  if (process.env.BESTUDIO_DISABLE_KEYCHAIN === "1") return false;
  if (process.env.CI === "true" || process.env.CI === "1") return false;
  if (process.env.NODE_ENV === "test" || process.env.NODE_TEST_CONTEXT) return false;
  // If HOME is redirected to a temp directory (e.g. isolated unit tests), never pollute the real macOS Keychain
  const home = os.homedir();
  if (
    home.startsWith("/tmp/") ||
    home.startsWith("/private/tmp/") ||
    home.startsWith("/var/folders/") ||
    home.startsWith("/private/var/folders/")
  ) {
    return false;
  }
  return true;
}

function credentialsDir(): string {
  return path.join(os.homedir(), ".bestudio", "credentials");
}

function fallbackSecretPath(accountId: string): string {
  const safeId = accountId.replace(/[^A-Za-z0-9._-]/g, "_");
  return path.join(credentialsDir(), `${safeId}.json`);
}

function writeFallbackSecret(accountId: string, secret: StoredAccountSecret): void {
  const dir = credentialsDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dir, 0o700);
  } catch {
    // ignore on non-POSIX filesystems
  }
  const filePath = fallbackSecretPath(accountId);
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(secret, null, 2) + "\n", {
    encoding: "utf8",
    mode: 0o600,
  });
  fs.renameSync(tmpPath, filePath);
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // ignore
  }
}

function readFallbackSecret(accountId: string): StoredAccountSecret | null {
  try {
    const raw = JSON.parse(
      fs.readFileSync(fallbackSecretPath(accountId), "utf8")
    ) as StoredAccountSecret;
    if (typeof raw?.accessToken === "string" && raw.accessToken.length > 0) {
      return raw;
    }
  } catch {
    // missing or unreadable
  }
  return null;
}

function deleteFallbackSecret(accountId: string): void {
  try {
    fs.unlinkSync(fallbackSecretPath(accountId));
  } catch {
    // ignore missing
  }
}

export function getPreferredCredentialBackend(): CredentialStoreBackend {
  return isMacKeychainEnabled() ? "macos-keychain" : "file-0600";
}

export function saveAccountSecret(
  accountId: string,
  secret: StoredAccountSecret
): CredentialStoreBackend {
  const payload = JSON.stringify(secret);
  if (isMacKeychainEnabled()) {
    try {
      execFileSync(
        "/usr/bin/security",
        [
          "add-generic-password",
          "-U",
          "-s",
          KEYCHAIN_SERVICE,
          "-a",
          accountId,
          "-w",
          payload,
        ],
        { stdio: ["ignore", "ignore", "pipe"], timeout: 3000 }
      );
      // Clean up any legacy fallback file once stored in Keychain
      deleteFallbackSecret(accountId);
      return "macos-keychain";
    } catch {
      // Fall back to private 0600 file if Keychain is locked/unavailable
    }
  }

  writeFallbackSecret(accountId, secret);
  return "file-0600";
}

export function readAccountSecret(accountId: string): StoredAccountSecret | null {
  if (isMacKeychainEnabled()) {
    try {
      const stdout = execFileSync(
        "/usr/bin/security",
        [
          "find-generic-password",
          "-s",
          KEYCHAIN_SERVICE,
          "-a",
          accountId,
          "-w",
        ],
        { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 3000 }
      ).trim();
      if (stdout) {
        const parsed = JSON.parse(stdout) as StoredAccountSecret;
        if (typeof parsed?.accessToken === "string" && parsed.accessToken.length > 0) {
          return parsed;
        }
      }
    } catch {
      // Not in Keychain or locked — check fallback file below
    }
  }

  return readFallbackSecret(accountId);
}

export function deleteAccountSecret(accountId: string): void {
  if (isMacKeychainEnabled()) {
    try {
      execFileSync(
        "/usr/bin/security",
        [
          "delete-generic-password",
          "-s",
          KEYCHAIN_SERVICE,
          "-a",
          accountId,
        ],
        { stdio: ["ignore", "ignore", "ignore"], timeout: 3000 }
      );
    } catch {
      // ignore if absent
    }
  }
  deleteFallbackSecret(accountId);
}
