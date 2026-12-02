import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  type ConnectionOptions,
  type ConnectionTarget,
  DEFAULT_API_URL,
  LOCAL_API_URL,
  STAGING_API_URL,
  describeConnectionTarget,
  getConnectionTarget,
  getDashboardBaseUrl,
  getTargetApiUrl,
  listSavedAuthProfiles,
  loginCommandHint,
  normalizeApiUrl,
  saveAuthProfile,
  targetFromApiUrl,
  targetLabel,
} from "./connection.js";
import {
  type CredentialStoreBackend,
  type StoredAccountSecret,
  deleteAccountSecret,
  readAccountSecret,
  saveAccountSecret,
} from "./keychain.js";
import { readProjectTargets } from "./project-registry.js";

export interface AccountRecord {
  id: string;
  label: string;
  target: ConnectionTarget;
  apiUrl: string;
  email?: string;
  userId?: string;
  tenantId?: string;
  sessionId?: string;
  storage: CredentialStoreBackend;
  loggedInAt: string;
}

interface AccountsStoreFile {
  version: 1;
  activeByTarget: Record<string, string>;
  accounts: AccountRecord[];
}

export interface ResolvedAccountConnection {
  accountId?: string;
  accountLabel?: string;
  email?: string;
  userId?: string;
  tenantId?: string;
  sessionId?: string;
  apiUrl: string;
  accessToken: string;
  refreshToken?: string;
  target: ConnectionTarget;
}

function accountsFilePath(): string {
  return path.join(os.homedir(), ".bestudio", "accounts.json");
}

function makeAccountId(target: ConnectionTarget, userId?: string, email?: string): string {
  const key = `${target}:${userId || email || Date.now()}`;
  const digest = createHash("sha256").update(key).digest("hex").slice(0, 12);
  const prefix = target.startsWith("custom:") ? "custom" : target;
  return `acc_${prefix}_${digest}`;
}

function writeAccountsStore(store: AccountsStoreFile): void {
  const filePath = accountsFilePath();
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(store, null, 2) + "\n", {
    encoding: "utf8",
    mode: 0o600,
  });
  fs.renameSync(tmpPath, filePath);
}

function readRawAccountsStore(): AccountsStoreFile | null {
  try {
    const parsed = JSON.parse(
      fs.readFileSync(accountsFilePath(), "utf8")
    ) as AccountsStoreFile;
    if (parsed && Array.isArray(parsed.accounts)) {
      return {
        version: 1,
        activeByTarget:
          parsed.activeByTarget && typeof parsed.activeByTarget === "object"
            ? parsed.activeByTarget
            : {},
        accounts: parsed.accounts,
      };
    }
  } catch {
    // missing or corrupt
  }
  return null;
}

function loadOrMigrateStore(): AccountsStoreFile {
  const existing = readRawAccountsStore();
  const store: AccountsStoreFile = existing || {
    version: 1,
    activeByTarget: {},
    accounts: [],
  };

  // Seamless one-way import from legacy ~/.bestudio/auth/*.json profiles
  const legacyProfiles = listSavedAuthProfiles();
  let mutated = !existing && legacyProfiles.length > 0;

  for (const legacy of legacyProfiles) {
    const alreadyPresent = store.accounts.some(
      (a) =>
        a.target === legacy.target &&
        ((legacy.userId && a.userId === legacy.userId) ||
          (legacy.email && a.email === legacy.email))
    );
    if (alreadyPresent) continue;

    const id = makeAccountId(legacy.target, legacy.userId, legacy.email);
    const backend = saveAccountSecret(id, {
      accessToken: legacy.accessToken,
    });
    const record: AccountRecord = {
      id,
      label:
        store.accounts.some((a) => a.target === legacy.target)
          ? legacy.email || "Account"
          : "Personal",
      target: legacy.target,
      apiUrl: normalizeApiUrl(legacy.apiUrl),
      email: legacy.email,
      userId: legacy.userId,
      tenantId: legacy.tenantId,
      storage: backend,
      loggedInAt: legacy.loggedInAt || new Date().toISOString(),
    };
    store.accounts.push(record);
    if (!store.activeByTarget[legacy.target]) {
      store.activeByTarget[legacy.target] = id;
    }
    mutated = true;
  }

  if (mutated) {
    writeAccountsStore(store);
  }
  return store;
}

export function listAccounts(target?: ConnectionTarget): Array<
  AccountRecord & { isActive: boolean; targetLabel: string; dashboardUrl: string }
> {
  const store = loadOrMigrateStore();
  return store.accounts
    .filter((a) => (!target ? true : a.target === target))
    .map((a) => ({
      ...a,
      isActive: store.activeByTarget[a.target] === a.id,
      targetLabel: targetLabel(a.target),
      dashboardUrl: `${getDashboardBaseUrl(a.apiUrl)}/dashboard`,
    }));
}

export function getActiveAccount(target: ConnectionTarget): AccountRecord | null {
  const store = loadOrMigrateStore();
  const activeId = store.activeByTarget[target];
  if (activeId) {
    const match = store.accounts.find((a) => a.id === activeId && a.target === target);
    if (match) return match;
  }
  return store.accounts.find((a) => a.target === target) || null;
}

export function findAccount(
  idOrLabelOrEmail: string,
  target?: ConnectionTarget
): AccountRecord | null {
  const q = idOrLabelOrEmail.trim().toLowerCase();
  if (!q) return null;
  const store = loadOrMigrateStore();
  const pool = target
    ? store.accounts.filter((a) => a.target === target)
    : store.accounts;
  return (
    pool.find((a) => a.id.toLowerCase() === q) ||
    pool.find((a) => a.label.toLowerCase() === q) ||
    pool.find((a) => (a.email || "").toLowerCase() === q) ||
    pool.find((a) => (a.userId || "").toLowerCase() === q) ||
    null
  );
}

export function saveAccountSession(input: {
  target: ConnectionTarget;
  apiUrl: string;
  accessToken: string;
  refreshToken?: string;
  sessionId?: string;
  email?: string;
  userId?: string;
  tenantId?: string;
  label?: string;
  makeActive?: boolean;
}): AccountRecord {
  const store = loadOrMigrateStore();
  const normalizedUrl = normalizeApiUrl(input.apiUrl);

  const existingIdx = store.accounts.findIndex(
    (a) =>
      a.target === input.target &&
      ((input.userId && a.userId === input.userId) ||
        (input.email && a.email && a.email.toLowerCase() === input.email.toLowerCase()))
  );

  const id =
    existingIdx >= 0
      ? store.accounts[existingIdx].id
      : makeAccountId(input.target, input.userId, input.email);

  const storage = saveAccountSecret(id, {
    accessToken: input.accessToken,
    ...(input.refreshToken ? { refreshToken: input.refreshToken } : {}),
  });

  const defaultLabel =
    input.label?.trim() ||
    (existingIdx >= 0 ? store.accounts[existingIdx].label : undefined) ||
    (store.accounts.some((a) => a.target === input.target)
      ? input.email || "Work"
      : "Personal");

  const record: AccountRecord = {
    id,
    label: defaultLabel,
    target: input.target,
    apiUrl: normalizedUrl,
    email: input.email || (existingIdx >= 0 ? store.accounts[existingIdx].email : undefined),
    userId: input.userId || (existingIdx >= 0 ? store.accounts[existingIdx].userId : undefined),
    tenantId: input.tenantId || (existingIdx >= 0 ? store.accounts[existingIdx].tenantId : undefined),
    sessionId: input.sessionId || (existingIdx >= 0 ? store.accounts[existingIdx].sessionId : undefined),
    storage,
    loggedInAt: new Date().toISOString(),
  };

  if (existingIdx >= 0) {
    store.accounts[existingIdx] = record;
  } else {
    store.accounts.push(record);
  }

  if (input.makeActive !== false || !store.activeByTarget[input.target]) {
    store.activeByTarget[input.target] = id;
  }

  writeAccountsStore(store);

  // Keep legacy single-target profile synced when this account is active
  if (store.activeByTarget[input.target] === id) {
    try {
      saveAuthProfile(input.target, normalizedUrl, {
        accessToken: input.accessToken,
        email: record.email,
        userId: record.userId,
        tenantId: record.tenantId,
        loggedInAt: record.loggedInAt,
      });
    } catch {
      // best effort
    }
  }

  return record;
}

export function updateAccountEmail(accountId: string, email: string): void {
  const store = loadOrMigrateStore();
  const idx = store.accounts.findIndex((a) => a.id === accountId);
  if (idx < 0 || store.accounts[idx].email === email) return;
  store.accounts[idx] = { ...store.accounts[idx], email };
  writeAccountsStore(store);
}

export function switchActiveAccount(
  idOrLabelOrEmail: string,
  target?: ConnectionTarget
): AccountRecord {
  const store = loadOrMigrateStore();
  const match = findAccount(idOrLabelOrEmail, target);
  if (!match) {
    throw new Error(
      `Account "${idOrLabelOrEmail}" not found. Run \`backant accounts list\` to see saved accounts.`
    );
  }
  store.activeByTarget[match.target] = match.id;
  writeAccountsStore(store);

  // Sync legacy auth file to newly active account so older scripts keep working
  const secret = readAccountSecret(match.id);
  if (secret?.accessToken) {
    try {
      saveAuthProfile(match.target, match.apiUrl, {
        accessToken: secret.accessToken,
        email: match.email,
        userId: match.userId,
        tenantId: match.tenantId,
        loggedInAt: match.loggedInAt,
      });
    } catch {
      // best effort
    }
  }
  return match;
}

export function renameAccount(
  idOrLabelOrEmail: string,
  newLabel: string
): AccountRecord {
  const trimmed = newLabel.trim();
  if (!trimmed) throw new Error("New label cannot be empty.");
  const store = loadOrMigrateStore();
  const match = findAccount(idOrLabelOrEmail);
  if (!match) {
    throw new Error(`Account "${idOrLabelOrEmail}" not found.`);
  }
  const idx = store.accounts.findIndex((a) => a.id === match.id);
  store.accounts[idx] = { ...store.accounts[idx], label: trimmed };
  writeAccountsStore(store);
  return store.accounts[idx];
}

export async function logoutAccount(
  idOrLabelOrEmail: string,
  target?: ConnectionTarget
): Promise<AccountRecord> {
  const store = loadOrMigrateStore();
  const match = findAccount(idOrLabelOrEmail, target);
  if (!match) {
    throw new Error(`Account "${idOrLabelOrEmail}" not found.`);
  }

  const secret = readAccountSecret(match.id);

  // Best-effort server-side session revocation
  if (secret?.refreshToken || match.sessionId) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3500);
      await fetch(`${normalizeApiUrl(match.apiUrl)}/auth/oauth/revoke`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(secret?.accessToken
            ? { Authorization: `Bearer ${secret.accessToken}` }
            : {}),
        },
        body: JSON.stringify({
          ...(secret?.refreshToken ? { refresh_token: secret.refreshToken } : {}),
          ...(match.sessionId ? { session_id: match.sessionId } : {}),
        }),
        signal: controller.signal,
      });
      clearTimeout(timer);
    } catch {
      // Offline revoke is fine — still remove local credentials cleanly
    }
  }

  deleteAccountSecret(match.id);
  store.accounts = store.accounts.filter((a) => a.id !== match.id);

  if (store.activeByTarget[match.target] === match.id) {
    const nextForTarget = store.accounts.find((a) => a.target === match.target);
    if (nextForTarget) {
      store.activeByTarget[match.target] = nextForTarget.id;
      const nextSecret = readAccountSecret(nextForTarget.id);
      if (nextSecret?.accessToken) {
        try {
          saveAuthProfile(nextForTarget.target, nextForTarget.apiUrl, {
            accessToken: nextSecret.accessToken,
            email: nextForTarget.email,
            userId: nextForTarget.userId,
            tenantId: nextForTarget.tenantId,
            loggedInAt: nextForTarget.loggedInAt,
          });
        } catch {
          // ignore
        }
      }
    } else {
      delete store.activeByTarget[match.target];
      // Also clear legacy target auth file so removed account cannot be resurrected
      try {
        const legacyFile = path.join(
          os.homedir(),
          ".bestudio",
          "auth",
          `${match.target}.json`
        );
        if (fs.existsSync(legacyFile)) fs.unlinkSync(legacyFile);
      } catch {
        // ignore
      }
    }
  }

  writeAccountsStore(store);
  return match;
}

function jwtExpiresWithinMs(token: string, windowMs: number): boolean {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return false;
    const payload = JSON.parse(
      Buffer.from(parts[1], "base64url").toString("utf8")
    ) as { exp?: number };
    if (typeof payload.exp !== "number") return false;
    return payload.exp * 1000 - Date.now() <= windowMs;
  } catch {
    return false;
  }
}

export async function getValidSecretForAccount(
  account: AccountRecord
): Promise<StoredAccountSecret | null> {
  const secret = readAccountSecret(account.id);
  if (!secret?.accessToken) return null;

  // Automatically rotate refresh token if access JWT expires within 10 minutes
  if (secret.refreshToken && jwtExpiresWithinMs(secret.accessToken, 10 * 60 * 1000)) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const res = await fetch(`${normalizeApiUrl(account.apiUrl)}/auth/oauth/token`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          grant_type: "refresh_token",
          refresh_token: secret.refreshToken,
        }),
        signal: controller.signal,
      });
      clearTimeout(timer);
      const body = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        data?: {
          access_token?: string;
          refresh_token?: string;
          session_id?: string;
          user?: { id?: string; email?: string; tenantId?: string };
        };
      };
      if (res.ok && body.success && body.data?.access_token) {
        const rotated: StoredAccountSecret = {
          accessToken: body.data.access_token,
          refreshToken: body.data.refresh_token || secret.refreshToken,
        };
        saveAccountSession({
          target: account.target,
          apiUrl: account.apiUrl,
          accessToken: rotated.accessToken,
          refreshToken: rotated.refreshToken,
          sessionId: body.data.session_id || account.sessionId,
          email: body.data.user?.email || account.email,
          userId: body.data.user?.id || account.userId,
          tenantId: body.data.user?.tenantId || account.tenantId,
          label: account.label,
          makeActive: false,
        });
        return rotated;
      }
    } catch {
      // Fall through to current token if refresh endpoint unreachable
    }
  }

  return secret;
}

/**
 * Resolves credentials for a project command (e.g., `backant push`).
 *
 * Strict project-pinned account rule (zero silent fallback):
 * 1. If explicit `--token` is passed, use it directly.
 * 2. If explicit `--account <id|label|email>` is passed, require that exact account.
 * 3. If project `.bestudio/targets.json` pins an `accountId` for this target,
 *    require THAT exact account and NEVER fall back silently to another account.
 * 4. Otherwise (new/unlinked project), use the active account for this target.
 */
export async function resolveProjectConnection(input: {
  options: ConnectionOptions & { account?: string };
  projectRoot?: string;
}): Promise<ResolvedAccountConnection> {
  const { options, projectRoot } = input;
  const apiUrl = getTargetApiUrl(options);
  const target = getConnectionTarget(options);
  const explicitToken = options.token?.trim();

  if (!explicitToken && process.env.BESTUDIO_TOKEN?.trim()) {
    throw new Error(
      "BESTUDIO_TOKEN is not used because tokens are scoped to an API URL. Run `backant login` for the selected target."
    );
  }

  if (explicitToken) {
    return { apiUrl, accessToken: explicitToken, target };
  }

  const store = loadOrMigrateStore();

  // Explicit --account override
  if (options.account?.trim()) {
    const requested = findAccount(options.account.trim(), target);
    if (!requested) {
      throw new Error(
        `Account "${options.account.trim()}" not found for ${describeConnectionTarget(options)}. Run \`backant accounts list\` to inspect accounts.`
      );
    }
    const secret = await getValidSecretForAccount(requested);
    if (!secret?.accessToken) {
      throw new Error(
        `Credentials missing for account "${requested.label}" (${requested.email || requested.id}). Run \`${loginCommandHint(options)}\` to sign in again.`
      );
    }
    return {
      accountId: requested.id,
      accountLabel: requested.label,
      email: requested.email,
      userId: requested.userId,
      tenantId: requested.tenantId,
      sessionId: requested.sessionId,
      apiUrl: requested.apiUrl,
      accessToken: secret.accessToken,
      refreshToken: secret.refreshToken,
      target,
    };
  }

  // Project-pinned account check (NO silent fallback!)
  if (projectRoot) {
    const targetLink = readProjectTargets(projectRoot)[target];
    if (targetLink?.accountId) {
      const pinned = store.accounts.find((a) => a.id === targetLink.accountId);
      if (!pinned) {
        const pinnedLabel = targetLink.accountLabel || targetLink.email || targetLink.accountId;
        throw new Error(
          `This project is linked to account "${pinnedLabel}" on ${describeConnectionTarget(options)}, which is no longer signed in.\n  Refusing to fall back to another account.\n  Run \`${loginCommandHint(options)}\` to sign back in, or pass \`--account <label>\` to explicitly relink.`
        );
      }
      const secret = await getValidSecretForAccount(pinned);
      if (!secret?.accessToken) {
        throw new Error(
          `Session credentials for pinned account "${pinned.label}" (${pinned.email || pinned.id}) are missing or expired.\n  Refusing to fall back to another account.\n  Run \`${loginCommandHint(options)}\` to sign in again.`
        );
      }
      return {
        accountId: pinned.id,
        accountLabel: pinned.label,
        email: pinned.email,
        userId: pinned.userId,
        tenantId: pinned.tenantId,
        sessionId: pinned.sessionId,
        apiUrl: pinned.apiUrl,
        accessToken: secret.accessToken,
        refreshToken: secret.refreshToken,
        target,
      };
    }
  }

  // Default: active account for this target
  const active = getActiveAccount(target);
  if (!active) {
    throw new Error(
      `Not logged in to ${describeConnectionTarget(options)}. Run \`${loginCommandHint(options)}\` first.`
    );
  }
  const secret = await getValidSecretForAccount(active);
  if (!secret?.accessToken) {
    throw new Error(
      `Credentials missing for "${active.label}". Run \`${loginCommandHint(options)}\` to sign in again.`
    );
  }

  return {
    accountId: active.id,
    accountLabel: active.label,
    email: active.email,
    userId: active.userId,
    tenantId: active.tenantId,
    sessionId: active.sessionId,
    apiUrl: active.apiUrl,
    accessToken: secret.accessToken,
    refreshToken: secret.refreshToken,
    target,
  };
}

export function getAllKnownTargets(): Array<{ target: ConnectionTarget; apiUrl: string }> {
  const base: Array<{ target: ConnectionTarget; apiUrl: string }> = [
    { target: "cloud", apiUrl: DEFAULT_API_URL },
    { target: "staging", apiUrl: STAGING_API_URL },
    { target: "local", apiUrl: LOCAL_API_URL },
  ];
  const store = loadOrMigrateStore();
  for (const acc of store.accounts) {
    if (!base.some((b) => b.target === acc.target)) {
      base.push({ target: targetFromApiUrl(acc.apiUrl), apiUrl: acc.apiUrl });
    }
  }
  return base;
}
