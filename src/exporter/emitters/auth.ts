import type { StudioSnapshot } from "../../commands/snapshot.js";
import type { ExportArchitecture, GeneratedFile } from "../types.js";

export function emitAuth(
  snapshot: StudioSnapshot,
  arch: ExportArchitecture
): GeneratedFile[] {
  if (arch.auth === "none") return [];

  const authConfig = snapshot.applicationAuth || {};
  const files: GeneratedFile[] = [];

  // 1. Pure Node crypto RFC 6238 TOTP & recovery codes (1-to-1 parity with backend application-auth-totp.ts)
  files.push({
    path: "src/lib/auth-totp.ts",
    content: `import { createHmac, randomBytes, createHash, timingSafeEqual } from "node:crypto";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function base32Encode(buffer: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = "";
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return output;
}

function base32Decode(input: string): Buffer {
  const normalized = input.replace(/=+$/g, "").toUpperCase();
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of normalized) {
    const index = BASE32_ALPHABET.indexOf(char);
    if (index < 0) throw new Error("Invalid base32 secret");
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

export function buildTotpUri(secret: string, accountName: string, issuer: string): string {
  const label = encodeURIComponent(\`\${issuer}:\${accountName}\`);
  const params = new URLSearchParams({ secret, issuer, algorithm: "SHA1", digits: "6", period: "30" });
  return \`otpauth://totp/\${label}?\${params.toString()}\`;
}

export function generateTotpCode(secretBase32: string, stepOffset = 0): string {
  const secret = base32Decode(secretBase32.replace(/\\s+/g, ""));
  const counter = Math.floor(Date.now() / 1000 / 30) + stepOffset;
  const counterBuffer = Buffer.alloc(8);
  counterBuffer.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac("sha1", secret).update(counterBuffer).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const code =
    ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff);
  return String(code % 1_000_000).padStart(6, "0");
}

export function verifyTotpCode(secretBase32: string, code: string, window = 1): boolean {
  if (!/^\\d{6}$/.test(code)) return false;
  for (let drift = -window; drift <= window; drift++) {
    const expected = generateTotpCode(secretBase32, drift);
    const expectedBuffer = Buffer.from(expected);
    const codeBuffer = Buffer.from(code);
    if (expectedBuffer.length === codeBuffer.length && timingSafeEqual(expectedBuffer, codeBuffer)) {
      return true;
    }
  }
  return false;
}

export function generateMfaRecoveryCodes(count = 8): string[] {
  return Array.from({ length: count }, () => randomBytes(5).toString("hex"));
}

export function hashMfaRecoveryCode(code: string): string {
  return createHash("sha256").update(code.trim().toLowerCase()).digest("hex");
}
`,
  });

  // 2. Exact RBAC & Model Data Policy Engine (1-to-1 parity with backend application-authorization.ts & model-data-policy.ts)
  files.push({
    path: "src/lib/auth-policy.ts",
    content: `import { HttpActionError } from "./context.js";

export type DataAccessOperation = "read" | "create" | "update" | "delete";

export interface ApplicationUserContext {
  id: string;
  email: string;
  roles: string[];
  permissions: string[];
  organizationId?: string;
}

export interface ApplicationOrganizationContext {
  id: string;
  name?: string;
  slug?: string;
  roles: string[];
  permissions: string[];
}

export interface ApplicationAuthorizationRequirements {
  required?: boolean;
  roles?: string[];
  permissions?: string[];
  organizationRequired?: boolean;
  organizationRoles?: string[];
  organizationPermissions?: string[];
  policies?: string[];
}

export interface ModelDataAccessRule {
  scope: "public" | "authenticated" | "user" | "organization" | "deny";
  ownerField?: string;
  organizationField?: string;
  roles?: string[];
  permissions?: string[];
  policies?: string[];
}

export interface StandaloneAuthConfig {
  enabled?: boolean;
  template?: string;
  organizationsEnabled?: boolean;
  dataAccessMode?: "allow-unconfigured" | "deny-unconfigured";
  customPolicies?: Record<string, ApplicationAuthorizationRequirements>;
  dataPolicies?: Record<string, Partial<Record<DataAccessOperation, ModelDataAccessRule>>>;
  [key: string]: unknown;
}

export const APPLICATION_AUTH_CONFIG: StandaloneAuthConfig = ${JSON.stringify(authConfig, null, 2)};

export function permissionsAllow(granted: string[], required: string[]): boolean {
  return required.every((permission) =>
    granted.some(
      (value) =>
        value === "*" ||
        value === "org:*" ||
        value === permission ||
        (value.endsWith(":*") && permission.startsWith(value.slice(0, -1)))
    )
  );
}

export function authorizeApplicationAccess(
  requirements: ApplicationAuthorizationRequirements,
  user: ApplicationUserContext | undefined,
  organization: ApplicationOrganizationContext | undefined,
  config: StandaloneAuthConfig | undefined = APPLICATION_AUTH_CONFIG
): { allowed: boolean; status: 401 | 403; code: string; message: string } {
  const deny = (code: string, message: string, status: 401 | 403 = 403) => ({
    allowed: false,
    status,
    code,
    message,
  });
  if (!user) return deny("AUTH_REQUIRED", "Application authentication required", 401);
  if (requirements.organizationRequired && !organization) {
    return deny("ORGANIZATION_REQUIRED", "Select an active organization membership");
  }
  if (requirements.roles?.length && !requirements.roles.some((r) => user.roles.includes(r))) {
    return deny("FORBIDDEN", "Required application role missing");
  }
  if (requirements.permissions?.length && !permissionsAllow(user.permissions, requirements.permissions)) {
    return deny("FORBIDDEN", "Missing required application permission");
  }
  if (
    requirements.organizationRoles?.length &&
    (!organization || !requirements.organizationRoles.some((r) => organization.roles.includes(r)))
  ) {
    return deny("FORBIDDEN", "Required organization role missing");
  }
  if (
    requirements.organizationPermissions?.length &&
    (!organization || !permissionsAllow(organization.permissions, requirements.organizationPermissions))
  ) {
    return deny("FORBIDDEN", "Missing required organization permission");
  }
  for (const name of requirements.policies || []) {
    const policy = config?.customPolicies?.[name];
    if (!policy) return deny("POLICY_NOT_CONFIGURED", "Authorization policy is not configured");
    const result = authorizeApplicationAccess(policy, user, organization, config);
    if (!result.allowed) return deny("FORBIDDEN", "Authorization policy denied access", result.status);
  }
  return { allowed: true, status: 403, code: "OK", message: "Allowed" };
}

function denyModelAccess(): never {
  throw new HttpActionError(403, "FORBIDDEN", "Model access policy denied this operation");
}

function getPathValue(target: Record<string, any>, path: string): unknown {
  return path.split(".").reduce<unknown>(
    (v, k) => (v && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined),
    target
  );
}

function setPathValue(target: Record<string, any>, path: string, value: unknown): void {
  const parts = path.split(".");
  let current = target;
  for (const part of parts.slice(0, -1)) {
    if (!current[part] || typeof current[part] !== "object" || Array.isArray(current[part])) {
      current[part] = {};
    }
    current = current[part];
  }
  current[parts[parts.length - 1]] = value;
}

export function enforceModelAccess(
  modelName: string,
  operation: DataAccessOperation,
  query: Record<string, any>,
  input: Record<string, any> | undefined,
  context: {
    user?: ApplicationUserContext;
    organization?: ApplicationOrganizationContext;
    config?: StandaloneAuthConfig;
  }
): { query: Record<string, any>; input?: Record<string, any> } {
  const config = context.config ?? APPLICATION_AUTH_CONFIG;
  if (!config?.enabled) return { query, input };

  const rule = config.dataPolicies?.[modelName]?.[operation];
  if (!rule) {
    if (config.dataAccessMode === "deny-unconfigured") denyModelAccess();
    return { query, input };
  }
  if (rule.scope === "deny") denyModelAccess();

  const user = context.user;
  const organization = context.organization;

  if ((rule.scope === "authenticated" || rule.scope === "user" || rule.scope === "organization") && !user) {
    denyModelAccess();
  }
  if (rule.roles?.length && (!user || !rule.roles.some((r) => user.roles.includes(r)))) {
    denyModelAccess();
  }
  if (rule.permissions?.length && (!user || !permissionsAllow(user.permissions, rule.permissions))) {
    denyModelAccess();
  }
  for (const name of rule.policies || []) {
    const policy = config.customPolicies?.[name];
    if (!policy) denyModelAccess();
    const res = authorizeApplicationAccess(policy, user, organization, config);
    if (!res.allowed) denyModelAccess();
  }

  let scopeField: string | undefined;
  let scopeValue: string | undefined;
  if (rule.scope === "user") {
    if (!user?.id || !rule.ownerField) denyModelAccess();
    scopeField = rule.ownerField;
    scopeValue = user.id;
  } else if (rule.scope === "organization") {
    if (!organization?.id || !rule.organizationField) denyModelAccess();
    scopeField = rule.organizationField;
    scopeValue = organization.id;
  }

  const scopedQuery = scopeField ? { $and: [query, { [scopeField]: scopeValue }] } : query;
  if (!input || !scopeField) return { query: scopedQuery, input };

  const nextInput = { ...input };
  const currentValue = getPathValue(nextInput, scopeField);
  if (currentValue !== undefined && currentValue !== scopeValue) {
    denyModelAccess();
  }
  setPathValue(nextInput, scopeField, scopeValue);
  return { query: scopedQuery, input: nextInput };
}

export function assertImmutableOwnership(
  update: Record<string, any>,
  rule: ModelDataAccessRule | undefined,
  context: { user?: ApplicationUserContext; organization?: ApplicationOrganizationContext }
): void {
  if (!rule || (rule.scope !== "user" && rule.scope !== "organization")) return;
  const field = rule.scope === "user" ? rule.ownerField : rule.organizationField;
  const expected = rule.scope === "user" ? context.user?.id : context.organization?.id;
  if (!field || !expected) denyModelAccess();
  const operators = Object.keys(update || {}).filter((k) => k.startsWith("$"));
  const entries = operators.length ? Object.entries(update) : ([["$set", update]] as Array<[string, any]>);
  for (const [op, payload] of entries) {
    if (!payload || typeof payload !== "object") continue;
    if (op === "$unset" && field in payload) denyModelAccess();
    if (field in payload && payload[field] !== expected) denyModelAccess();
  }
}

export function assertImmutableOwnershipForModel(
  update: Record<string, any>,
  modelName: string,
  operation: DataAccessOperation,
  context: { user?: ApplicationUserContext; organization?: ApplicationOrganizationContext; config?: StandaloneAuthConfig }
): void {
  const config = context.config ?? APPLICATION_AUTH_CONFIG;
  if (!config?.enabled) return;
  const rule = config.dataPolicies?.[modelName]?.[operation];
  assertImmutableOwnership(update, rule, context);
}
`,
  });

  // 3. Standalone Auth + MFA + Organizations Express Router & JWT Middleware (pure Node crypto, zero extra deps)
  files.push({
    path: "src/lib/auth-router.ts",
    content: `import crypto from "node:crypto";
import { Router, type NextFunction, type Request, type Response } from "express";
import type { Db } from "mongodb";
import {
  generateTotpSecret,
  buildTotpUri,
  verifyTotpCode,
  generateMfaRecoveryCodes,
  hashMfaRecoveryCode,
} from "./auth-totp.js";
import {
  APPLICATION_AUTH_CONFIG,
  type ApplicationOrganizationContext,
  type ApplicationUserContext,
} from "./auth-policy.js";

function getJwtSecret(): string {
  return process.env.AUTH_JWT_SECRET || "change-me-in-production-auth-jwt-secret";
}

function base64Url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64").replace(/=/g, "").replace(/\\+/g, "-").replace(/\\//g, "_");
}

function signJwt(payload: Record<string, any>, expiresInSec = 86400): string {
  const header = base64Url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const now = Math.floor(Date.now() / 1000);
  const body = base64Url(JSON.stringify({ ...payload, iat: now, exp: now + expiresInSec }));
  const sig = base64Url(crypto.createHmac("sha256", getJwtSecret()).update(\`\${header}.\${body}\`).digest());
  return \`\${header}.\${body}.\${sig}\`;
}

function verifyJwt(token: string): Record<string, any> | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [header, body, sig] = parts;
  const expected = base64Url(crypto.createHmac("sha256", getJwtSecret()).update(\`\${header}.\${body}\`).digest());
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"));
    if (typeof parsed.exp === "number" && parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return \`\${salt}:\${derived}\`;
}

function verifyPassword(password: string, stored: string): boolean {
  const [salt, expectedHex] = stored.split(":");
  if (!salt || !expectedHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, "hex");
  return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
}

export function createStandaloneAuthMiddleware(db: Db) {
  const usersCol = db.collection("app_users");
  const sessionsCol = db.collection("app_sessions");
  const membershipsCol = db.collection("app_memberships");
  const orgsCol = db.collection("app_organizations");

  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const authHeader = req.headers.authorization || "";
      if (!authHeader.startsWith("Bearer ")) return next();
      const token = authHeader.slice(7).trim();
      const claims = verifyJwt(token);
      if (!claims?.sub || !claims?.sid) return next();

      const session = await sessionsCol.findOne({ id: claims.sid, userId: claims.sub, revoked: { $ne: true } });
      if (!session) return next();

      const userDoc = await usersCol.findOne({ id: claims.sub });
      if (!userDoc) return next();

      const user: ApplicationUserContext = {
        id: String(userDoc.id),
        email: String(userDoc.email),
        roles: Array.isArray(userDoc.roles) ? userDoc.roles : ["user"],
        permissions: Array.isArray(userDoc.permissions) ? userDoc.permissions : [],
      };
      (req as any).user = user;
      (req as any).sessionId = claims.sid;

      const orgHeader = req.headers["x-organization-id"];
      if (typeof orgHeader === "string" && orgHeader.trim()) {
        const membership = await membershipsCol.findOne({
          userId: user.id,
          organizationId: orgHeader.trim(),
        });
        if (membership) {
          const orgDoc = await orgsCol.findOne({ id: orgHeader.trim() });
          const orgCtx: ApplicationOrganizationContext = {
            id: orgHeader.trim(),
            name: orgDoc?.name,
            slug: orgDoc?.slug,
            roles: Array.isArray(membership.roles) ? membership.roles : ["member"],
            permissions: Array.isArray(membership.permissions) ? membership.permissions : [],
          };
          (req as any).organization = orgCtx;
          user.organizationId = orgCtx.id;
        }
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}

export interface StandaloneAuthRouterOptions {
  onTokenIssued?: (evt: { purpose: "magic_link" | "email_otp" | "password_reset"; email: string; token: string }) => void;
  oauthFetcher?: typeof fetch;
}

export function createStandaloneAuthRouter(
  db: Db,
  routerOpts: StandaloneAuthRouterOptions = {}
): Router {
  const router = Router();
  const usersCol = db.collection("app_users");
  const sessionsCol = db.collection("app_sessions");
  const orgsCol = db.collection("app_organizations");
  const membershipsCol = db.collection("app_memberships");
  const invitesCol = db.collection("app_invitations");
  const tokensCol = db.collection("app_auth_tokens");
  const oauthStatesCol = db.collection("app_oauth_states");
  const oauthCodesCol = db.collection("app_oauth_codes");
  const fetchFn = routerOpts.oauthFetcher || fetch;

  function hashToken(raw: string): string {
    return crypto.createHash("sha256").update(raw).digest("hex");
  }

  function validateReturnTo(raw: unknown): string | undefined {
    if (typeof raw !== "string") return undefined;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > 1024 || !trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.includes("\\") || /[\\x00-\\x1f\\x7f]/.test(trimmed)) {
      return undefined;
    }
    try {
      const parsed = new URL(trimmed, "https://return.invalid");
      if (parsed.origin !== "https://return.invalid") return undefined;
      return \`\${parsed.pathname}\${parsed.search}\${parsed.hash}\`;
    } catch {
      return undefined;
    }
  }

  function resolveFrontendBase(requested?: unknown): string {
    const fallback = String(
      (APPLICATION_AUTH_CONFIG as any).email?.publicBaseUrl ||
      (APPLICATION_AUTH_CONFIG as any).oauth?.redirectBaseUrl ||
      process.env.AUTH_PUBLIC_BASE_URL ||
      "http://127.0.0.1:3000"
    ).replace(/\\/$/, "");
    if (typeof requested !== "string" || !requested.trim()) return fallback;
    const trimmed = requested.trim().replace(/\\/$/, "");
    const allowed: string[] = [
      fallback,
      ...(((APPLICATION_AUTH_CONFIG as any).email?.allowedBaseUrls || []) as string[]),
      ...(((APPLICATION_AUTH_CONFIG as any).oauth?.allowedRedirectBaseUrls || []) as string[]),
    ].map((u) => { try { return new URL(u).origin; } catch { return u.replace(/\\/$/, ""); } });
    try {
      const origin = new URL(trimmed).origin;
      return allowed.includes(origin) ? origin : fallback;
    } catch {
      return fallback;
    }
  }

  function safeUser(doc: any) {
    const hasPassword = doc.hasPassword !== false;
    return {
      id: doc.id,
      email: doc.email,
      roles: doc.roles || ["user"],
      emailVerified: Boolean(doc.emailVerifiedAt),
      hasPassword,
      authMethods: Array.isArray(doc.authMethods) ? doc.authMethods : hasPassword ? ["password"] : [],
    };
  }

  const passwordEnabled = (APPLICATION_AUTH_CONFIG as any).passwordEnabled !== false;
  const passwordMinLength = Number((APPLICATION_AUTH_CONFIG as any).passwordMinLength || 12);
  const emailOtpEnabled = Boolean((APPLICATION_AUTH_CONFIG as any).emailOtpEnabled);
  const magicLinkEnabled = (APPLICATION_AUTH_CONFIG as any).magicLinkEnabled !== false;

  async function issueSession(userId: string) {
    const sid = crypto.randomUUID();
    await sessionsCol.insertOne({ id: sid, userId, createdAt: new Date(), revoked: false });
    const token = signJwt({ sub: userId, sid });
    return { token, sessionId: sid };
  }

  router.get("/auth/config", (_req, res) => {
    const oauth = ((APPLICATION_AUTH_CONFIG as any).oauth || {}) as Record<string, any>;
    res.json({
      success: true,
      data: {
        enabled: true,
        registrationEnabled: (APPLICATION_AUTH_CONFIG as any).registrationEnabled !== false,
        passwordEnabled,
        passwordMinLength,
        magicLinkEnabled,
        emailOtpEnabled,
        emailVerificationEnabled: Boolean((APPLICATION_AUTH_CONFIG as any).email?.verificationEnabled),
        passwordResetEnabled: Boolean((APPLICATION_AUTH_CONFIG as any).email?.passwordResetEnabled) && passwordEnabled,
        mfaMode: (APPLICATION_AUTH_CONFIG as any).mfaRequired ? "required" : (APPLICATION_AUTH_CONFIG as any).mfaOptional ? "optional" : "off",
        organizationsEnabled: Boolean(APPLICATION_AUTH_CONFIG.organizationsEnabled),
        oauth: {
          google: Boolean(oauth.google && oauth.google.enabled !== false),
          github: Boolean(oauth.github && oauth.github.enabled !== false),
          apple: Boolean(oauth.apple && oauth.apple.enabled !== false),
        },
      },
    });
  });

  router.post("/auth/register", async (req, res) => {
    if (!passwordEnabled) {
      res.status(403).json({ success: false, error: "Password authentication is disabled" });
      return;
    }
    const email = String(req.body?.email || "").trim().toLowerCase();
    const password = String(req.body?.password || "");
    if (!email || password.length < passwordMinLength) {
      res.status(400).json({ success: false, error: \`Valid email and password (min \${passwordMinLength} chars) required\` });
      return;
    }
    const existing = await usersCol.findOne({ email });
    if (existing) {
      res.status(409).json({ success: false, error: "Email already registered" });
      return;
    }
    const id = crypto.randomUUID();
    const userDoc = {
      id,
      email,
      passwordHash: hashPassword(password),
      hasPassword: true,
      authMethods: ["password"],
      roles: ["user"],
      permissions: [],
      mfaEnabled: false,
      createdAt: new Date(),
    };
    await usersCol.insertOne(userDoc);
    const { token } = await issueSession(id);
    const returnTo = validateReturnTo(req.body?.returnTo);
    res.status(200).json({ success: true, data: { token, user: safeUser(userDoc), ...(returnTo && { returnTo }) } });
  });

  router.post("/auth/login", async (req, res) => {
    if (!passwordEnabled) {
      res.status(403).json({ success: false, error: "Password authentication is disabled" });
      return;
    }
    const email = String(req.body?.email || "").trim().toLowerCase();
    const password = String(req.body?.password || "");
    const userDoc = await usersCol.findOne({ email });
    if (!userDoc || !verifyPassword(password, String(userDoc.passwordHash || ""))) {
      res.status(401).json({ success: false, error: "Invalid email or password" });
      return;
    }
    if (userDoc.mfaEnabled) {
      const challengeToken = signJwt({ sub: userDoc.id, purpose: "mfa_challenge" }, 300);
      res.status(200).json({ success: true, data: { mfaRequired: true, challengeToken } });
      return;
    }
    const { token } = await issueSession(String(userDoc.id));
    res.status(200).json({
      success: true,
      data: { token, user: safeUser(userDoc) },
    });
  });

  router.post("/auth/password", async (req, res) => {
    if (!passwordEnabled) {
      res.status(403).json({ success: false, error: "Password authentication is disabled" });
      return;
    }
    const user = (req as any).user;
    if (!user?.id) {
      res.status(401).json({ success: false, error: "Authentication required" });
      return;
    }
    const newPassword = String(req.body?.newPassword || "");
    if (newPassword.length < passwordMinLength) {
      res.status(400).json({ success: false, error: \`Password must be at least \${passwordMinLength} chars\` });
      return;
    }
    const doc = await usersCol.findOne({ id: user.id });
    if (!doc) {
      res.status(404).json({ success: false, error: "User not found" });
      return;
    }
    if (doc.hasPassword !== false && !verifyPassword(String(req.body?.currentPassword || ""), String(doc.passwordHash || ""))) {
      res.status(401).json({ success: false, error: "Current password is incorrect" });
      return;
    }
    await usersCol.updateOne(
      { id: user.id },
      { $set: { passwordHash: hashPassword(newPassword), hasPassword: true }, $addToSet: { authMethods: "password" } }
    );
    if (req.body?.revokeOtherSessions === true) {
      await sessionsCol.updateMany({ userId: user.id, id: { $ne: (req as any).sessionId } }, { $set: { revoked: true } });
    }
    res.json({ success: true, data: { hasPassword: true } });
  });

  router.get("/auth/me", (req, res) => {
    const user = (req as any).user;
    if (!user) {
      res.status(401).json({ success: false, error: "Authentication required" });
      return;
    }
    res.json({ success: true, data: { user, organization: (req as any).organization ?? null } });
  });

  router.delete("/auth/me", async (req, res) => {
    const user = (req as any).user;
    if (!user?.id) {
      res.status(401).json({ success: false, error: "Authentication required" });
      return;
    }
    const ownedOrg = await orgsCol.findOne({ ownerUserId: user.id, status: { $ne: "deleted" } });
    if (ownedOrg) {
      res.status(409).json({ success: false, error: "Transfer organization ownership before deleting your account" });
      return;
    }
    await Promise.all([
      usersCol.deleteOne({ id: user.id }),
      sessionsCol.deleteMany({ userId: user.id }),
      membershipsCol.deleteMany({ userId: user.id }),
      tokensCol.deleteMany({ userId: user.id }),
    ]);
    res.status(204).end();
  });

  router.post("/auth/logout", async (req, res) => {
    const sid = (req as any).sessionId;
    if (sid) await sessionsCol.updateOne({ id: sid }, { $set: { revoked: true } });
    res.status(204).end();
  });

  router.post("/auth/logout-all", async (req, res) => {
    const user = (req as any).user;
    if (user?.id) await sessionsCol.updateMany({ userId: user.id }, { $set: { revoked: true } });
    res.status(204).end();
  });

  router.post("/auth/mfa/enroll", async (req, res) => {
    const user = (req as any).user;
    if (!user?.id) {
      res.status(401).json({ success: false, error: "Authentication required" });
      return;
    }
    const secret = generateTotpSecret();
    const issuer = String(process.env.AUTH_MFA_ISSUER || "BackantApp");
    await usersCol.updateOne({ id: user.id }, { $set: { pendingMfaSecret: secret } });
    res.json({ success: true, data: { secret, issuer, otpauthUrl: buildTotpUri(secret, user.email, issuer) } });
  });

  router.post("/auth/mfa/verify-enroll", async (req, res) => {
    const user = (req as any).user;
    const code = String(req.body?.code || "");
    if (!user?.id) {
      res.status(401).json({ success: false, error: "Authentication required" });
      return;
    }
    const doc = await usersCol.findOne({ id: user.id });
    if (!doc?.pendingMfaSecret || !verifyTotpCode(String(doc.pendingMfaSecret), code)) {
      res.status(400).json({ success: false, error: "Invalid TOTP code" });
      return;
    }
    const recoveryCodes = generateMfaRecoveryCodes();
    await usersCol.updateOne(
      { id: user.id },
      {
        $set: {
          mfaEnabled: true,
          mfaSecret: doc.pendingMfaSecret,
          mfaRecoveryHashes: recoveryCodes.map(hashMfaRecoveryCode),
        },
        $unset: { pendingMfaSecret: "" },
      }
    );
    res.json({ success: true, data: { recoveryCodes } });
  });

  router.post("/auth/mfa/challenge", async (req, res) => {
    const claims = verifyJwt(String(req.body?.challengeToken || ""));
    if (!claims?.sub || claims.purpose !== "mfa_challenge") {
      res.status(401).json({ success: false, error: "Invalid MFA challenge token" });
      return;
    }
    const doc = await usersCol.findOne({ id: claims.sub });
    const code = String(req.body?.code || "");
    const recoveryCode = String(req.body?.recoveryCode || "");
    let valid = Boolean(doc?.mfaSecret && code && verifyTotpCode(String(doc.mfaSecret), code));
    if (!valid && recoveryCode && Array.isArray(doc?.mfaRecoveryHashes)) {
      const hash = hashMfaRecoveryCode(recoveryCode);
      if (doc.mfaRecoveryHashes.includes(hash)) {
        valid = true;
        await usersCol.updateOne({ id: claims.sub }, { $pull: { mfaRecoveryHashes: hash } } as any);
      }
    }
    if (!valid) {
      res.status(401).json({ success: false, error: "Invalid MFA code" });
      return;
    }
    const { token } = await issueSession(String(claims.sub));
    res.json({ success: true, data: { token } });
  });

  router.get("/auth/organizations", async (req, res) => {
    const user = (req as any).user;
    if (!user?.id) {
      res.status(401).json({ success: false, error: "Authentication required" });
      return;
    }
    const memberships = await membershipsCol.find({ userId: user.id }).toArray();
    const results: Array<{ organization: any; roles: string[] }> = [];
    for (const m of memberships) {
      const org = await orgsCol.findOne({ id: m.organizationId });
      if (org) results.push({ organization: org, roles: m.roles || [] });
    }
    res.json({ success: true, data: results });
  });

  router.post("/auth/organizations", async (req, res) => {
    const user = (req as any).user;
    if (!user?.id) {
      res.status(401).json({ success: false, error: "Authentication required" });
      return;
    }
    if (!APPLICATION_AUTH_CONFIG.organizationsEnabled) {
      res.status(403).json({ success: false, error: "Organizations are not enabled" });
      return;
    }
    const name = String(req.body?.name || "").trim();
    if (!name) {
      res.status(400).json({ success: false, error: "Organization name is required" });
      return;
    }
    const id = crypto.randomUUID();
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
    const org = { id, name, slug, ownerUserId: user.id, status: "active", createdAt: new Date() };
    await orgsCol.insertOne(org);
    await membershipsCol.insertOne({ userId: user.id, organizationId: id, roles: ["owner"], permissions: ["org:*"] });
    res.status(201).json({ success: true, data: org });
  });

  router.post("/auth/invitations/:invitationId/accept", async (req, res) => {
    const user = (req as any).user;
    if (!user?.id) {
      res.status(401).json({ success: false, error: "Authentication required" });
      return;
    }
    const invite = await invitesCol.findOne({
      id: req.params.invitationId,
      token: String(req.body?.token || ""),
      status: "pending",
    });
    if (!invite) {
      res.status(404).json({ success: false, error: "Invitation not found or expired" });
      return;
    }
    await membershipsCol.insertOne({
      userId: user.id,
      organizationId: invite.organizationId,
      roles: invite.roles || ["member"],
      permissions: invite.permissions || [],
    });
    await invitesCol.updateOne({ id: invite.id }, { $set: { status: "accepted", acceptedAt: new Date() } });
    res.json({ success: true, data: { organizationId: invite.organizationId } });
  });

  // MFA disable (password, TOTP code, or recovery code)
  router.post("/auth/mfa/disable", async (req, res) => {
    const user = (req as any).user;
    if (!user?.id) {
      res.status(401).json({ success: false, error: "Authentication required" });
      return;
    }
    const doc = await usersCol.findOne({ id: user.id });
    if (!doc) {
      res.status(404).json({ success: false, error: "User not found" });
      return;
    }
    const password = String(req.body?.password || "");
    const code = String(req.body?.code || "");
    const recoveryCode = String(req.body?.recoveryCode || "");
    const ok =
      (password && verifyPassword(password, String(doc.passwordHash || ""))) ||
      (code && doc.mfaSecret && verifyTotpCode(String(doc.mfaSecret), code)) ||
      (recoveryCode &&
        Array.isArray(doc.mfaRecoveryHashes) &&
        doc.mfaRecoveryHashes.includes(hashMfaRecoveryCode(recoveryCode)));
    if (!ok) {
      res.status(401).json({ success: false, error: "Invalid credentials to disable MFA" });
      return;
    }
    await usersCol.updateOne(
      { id: user.id },
      { $set: { mfaEnabled: false }, $unset: { mfaSecret: "", mfaRecoveryHashes: "", pendingMfaSecret: "" } }
    );
    res.json({ success: true, data: { mfaEnabled: false } });
  });

  // Magic-link token lifecycle (single-use SHA-256 hashed, 15m TTL, returnTo + emailVerifiedAt)
  router.post("/auth/magic-link/request", async (req, res) => {
    const email = String(req.body?.email || "").trim().toLowerCase();
    if (!email || !email.includes("@")) {
      res.status(400).json({ success: false, error: "Valid email is required" });
      return;
    }
    const returnTo = validateReturnTo(req.body?.returnTo);
    const rawToken = crypto.randomBytes(24).toString("hex");
    await tokensCol.insertOne({
      tokenHash: hashToken(rawToken),
      purpose: "magic_link",
      email,
      ...(returnTo && { returnTo }),
      redirectBaseUrl: resolveFrontendBase(req.body?.redirectBaseUrl),
      used: false,
      expiresAt: new Date(Date.now() + 15 * 60 * 1000),
      createdAt: new Date(),
    });
    routerOpts.onTokenIssued?.({ purpose: "magic_link", email, token: rawToken });
    res.json({ success: true, data: { sent: true } });
  });

  router.post("/auth/magic-link/consume", async (req, res) => {
    const rawToken = String(req.body?.token || "");
    if (!rawToken) {
      res.status(400).json({ success: false, error: "Token is required" });
      return;
    }
    const record = await tokensCol.findOneAndUpdate(
      {
        tokenHash: hashToken(rawToken),
        purpose: "magic_link",
        used: false,
        expiresAt: { $gt: new Date() },
      },
      { $set: { used: true, usedAt: new Date() } },
      { returnDocument: "after" }
    );
    if (!record) {
      res.status(401).json({ success: false, error: "Invalid or expired magic-link token" });
      return;
    }
    let userDoc = await usersCol.findOne({ email: record.email });
    if (!userDoc) {
      const id = crypto.randomUUID();
      userDoc = {
        _id: undefined as any,
        id,
        email: record.email,
        passwordHash: "",
        hasPassword: false,
        authMethods: ["magic-link"],
        emailVerifiedAt: new Date(),
        roles: ["user"],
        permissions: [],
        mfaEnabled: false,
        createdAt: new Date(),
      };
      await usersCol.insertOne({ ...userDoc });
    } else if (!userDoc.emailVerifiedAt) {
      await usersCol.updateOne(
        { id: userDoc.id },
        { $set: { emailVerifiedAt: new Date() }, $addToSet: { authMethods: "magic-link" } }
      );
      userDoc.emailVerifiedAt = new Date();
    }
    const { token } = await issueSession(String(userDoc.id));
    res.json({
      success: true,
      data: { token, user: safeUser(userDoc), ...(record.returnTo && { returnTo: record.returnTo }) },
    });
  });

  // 6-digit Email OTP lifecycle (salted SHA-256, 10m TTL, max 5 wrong attempts, auto-signup + emailVerifiedAt)
  router.post("/auth/email-otp/request", async (req, res) => {
    if (!emailOtpEnabled) {
      res.status(404).json({ success: false, error: "Email OTP sign-in is not enabled" });
      return;
    }
    const email = String(req.body?.email || "").trim().toLowerCase();
    if (!email || !email.includes("@")) {
      res.status(400).json({ success: false, error: "Valid email is required" });
      return;
    }
    const returnTo = validateReturnTo(req.body?.returnTo);
    await tokensCol.updateMany(
      { purpose: "email_otp", email, used: false },
      { $set: { used: true, usedAt: new Date() } }
    );
    const code = crypto.randomInt(0, 1_000_000).toString().padStart(6, "0");
    const salt = crypto.randomBytes(16).toString("hex");
    await tokensCol.insertOne({
      tokenHash: hashToken(\`\${salt}:\${code}\`),
      salt,
      purpose: "email_otp",
      email,
      ...(returnTo && { returnTo }),
      failedAttempts: 0,
      used: false,
      expiresAt: new Date(Date.now() + 10 * 60 * 1000),
      createdAt: new Date(),
    });
    routerOpts.onTokenIssued?.({ purpose: "email_otp", email, token: code });
    res.status(202).json({ success: true, message: "If the account is eligible, a 6-digit sign-in code will be sent." });
  });

  router.post("/auth/email-otp/verify", async (req, res) => {
    if (!emailOtpEnabled) {
      res.status(404).json({ success: false, error: "Email OTP sign-in is not enabled" });
      return;
    }
    const email = String(req.body?.email || "").trim().toLowerCase();
    const code = String(req.body?.code || "").trim();
    if (!email || !/^\\d{6}$/.test(code)) {
      res.status(400).json({ success: false, error: "Valid email and 6-digit code required" });
      return;
    }
    const record = await tokensCol.findOne(
      { purpose: "email_otp", email, used: false, expiresAt: { $gt: new Date() } },
      { sort: { createdAt: -1 } }
    );
    if (!record?.salt) {
      res.status(400).json({ success: false, error: "Invalid or expired sign-in code" });
      return;
    }
    const expected = Buffer.from(hashToken(\`\${record.salt}:\${code}\`), "hex");
    const actual = Buffer.from(String(record.tokenHash), "hex");
    const matched = expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
    if (!matched) {
      const updated = await tokensCol.findOneAndUpdate(
        { _id: record._id, used: false },
        { $inc: { failedAttempts: 1 } },
        { returnDocument: "after" }
      );
      if (Number(updated?.failedAttempts || 0) >= 5) {
        await tokensCol.updateOne({ _id: record._id }, { $set: { used: true, usedAt: new Date() } });
      }
      res.status(400).json({ success: false, error: "Invalid or expired sign-in code" });
      return;
    }
    await tokensCol.updateOne({ _id: record._id }, { $set: { used: true, usedAt: new Date() } });
    let userDoc = await usersCol.findOne({ email });
    if (!userDoc) {
      const id = crypto.randomUUID();
      userDoc = {
        _id: undefined as any,
        id,
        email,
        passwordHash: "",
        hasPassword: false,
        authMethods: ["email-otp"],
        emailVerifiedAt: new Date(),
        roles: ["user"],
        permissions: [],
        mfaEnabled: false,
        createdAt: new Date(),
      };
      await usersCol.insertOne({ ...userDoc });
    } else if (!userDoc.emailVerifiedAt) {
      await usersCol.updateOne(
        { id: userDoc.id },
        { $set: { emailVerifiedAt: new Date() }, $addToSet: { authMethods: "email-otp" } }
      );
      userDoc.emailVerifiedAt = new Date();
    }
    const { token } = await issueSession(String(userDoc.id));
    res.json({
      success: true,
      data: { token, user: safeUser(userDoc), ...(record.returnTo && { returnTo: record.returnTo }) },
    });
  });

  // Password-reset token lifecycle (single-use SHA-256 hashed, 30m TTL, revokes all active sessions)
  router.post("/auth/password-reset/request", async (req, res) => {
    const email = String(req.body?.email || "").trim().toLowerCase();
    if (!email || !email.includes("@")) {
      res.status(400).json({ success: false, error: "Valid email is required" });
      return;
    }
    const userDoc = await usersCol.findOne({ email });
    if (userDoc) {
      const rawToken = crypto.randomBytes(24).toString("hex");
      await tokensCol.insertOne({
        tokenHash: hashToken(rawToken),
        purpose: "password_reset",
        email,
        userId: userDoc.id,
        used: false,
        expiresAt: new Date(Date.now() + 30 * 60 * 1000),
        createdAt: new Date(),
      });
      routerOpts.onTokenIssued?.({ purpose: "password_reset", email, token: rawToken });
    }
    res.json({ success: true, data: { sent: true } });
  });

  router.post("/auth/password-reset/confirm", async (req, res) => {
    const rawToken = String(req.body?.token || "");
    const password = String(req.body?.password || "");
    if (!rawToken || password.length < 8) {
      res.status(400).json({ success: false, error: "Valid token and password (min 8 chars) required" });
      return;
    }
    const record = await tokensCol.findOneAndUpdate(
      {
        tokenHash: hashToken(rawToken),
        purpose: "password_reset",
        used: false,
        expiresAt: { $gt: new Date() },
      },
      { $set: { used: true, usedAt: new Date() } },
      { returnDocument: "after" }
    );
    if (!record) {
      res.status(401).json({ success: false, error: "Invalid or expired password-reset token" });
      return;
    }
    await usersCol.updateOne({ id: record.userId }, { $set: { passwordHash: hashPassword(password) } });
    // Revoke all existing sessions after password reset
    await sessionsCol.updateMany({ userId: record.userId }, { $set: { revoked: true } });
    res.json({ success: true, data: { passwordUpdated: true } });
  });

  // OAuth Google / Apple / GitHub start, callback (GET + POST form_post), and single-use code exchange
  router.get("/auth/oauth/:provider/start", async (req, res) => {
    const provider = String(req.params.provider || "").toLowerCase();
    if (provider !== "google" && provider !== "github" && provider !== "apple") {
      res.status(400).json({ success: false, error: "Unsupported OAuth provider" });
      return;
    }
    const clientId =
      provider === "google"
        ? process.env.OAUTH_GOOGLE_CLIENT_ID || "google-client-id"
        : provider === "apple"
          ? process.env.OAUTH_APPLE_CLIENT_ID || "apple-client-id"
          : process.env.OAUTH_GITHUB_CLIENT_ID || "github-client-id";
    const publicBase = (process.env.AUTH_PUBLIC_BASE_URL || "http://127.0.0.1:3000").replace(/\\/$/, "");
    const redirectUri = \`\${publicBase}/auth/oauth/\${provider}/callback\`;
    const frontendBase = resolveFrontendBase(req.query.redirectBaseUrl);
    const returnTo = validateReturnTo(req.query.returnTo);
    const state = crypto.randomBytes(16).toString("hex");
    await oauthStatesCol.insertOne({
      state,
      provider,
      frontendBase,
      ...(returnTo && { returnTo }),
      used: false,
      expiresAt: new Date(Date.now() + 10 * 60 * 1000),
    });

    const authorizeUrl =
      provider === "google"
        ? \`https://accounts.google.com/o/oauth2/v2/auth?\${new URLSearchParams({
            client_id: clientId,
            redirect_uri: redirectUri,
            response_type: "code",
            scope: "openid email profile",
            state,
          }).toString()}\`
        : provider === "apple"
          ? \`https://appleid.apple.com/auth/authorize?\${new URLSearchParams({
              client_id: clientId,
              redirect_uri: redirectUri,
              response_type: "code",
              response_mode: "form_post",
              scope: "name email",
              state,
            }).toString()}\`
          : \`https://github.com/login/oauth/authorize?\${new URLSearchParams({
              client_id: clientId,
              redirect_uri: redirectUri,
              scope: "user:email",
              state,
            }).toString()}\`;

    res.redirect(302, authorizeUrl);
  });

  function generateAppleClientSecret(): string {
    const teamId = process.env.OAUTH_APPLE_TEAM_ID || "";
    const keyId = process.env.OAUTH_APPLE_KEY_ID || "";
    const clientId = process.env.OAUTH_APPLE_CLIENT_ID || "";
    const privateKey = (process.env.OAUTH_APPLE_PRIVATE_KEY || "").replace(/\\\\n/g, "\\n");
    const now = Math.floor(Date.now() / 1000);
    const header = base64Url(JSON.stringify({ alg: "ES256", kid: keyId, typ: "JWT" }));
    const payload = base64Url(JSON.stringify({ iss: teamId, iat: now, exp: now + 300, aud: "https://appleid.apple.com", sub: clientId }));
    const sig = crypto.sign("sha256", Buffer.from(\`\${header}.\${payload}\`), { key: privateKey, dsaEncoding: "ieee-p1363" });
    return \`\${header}.\${payload}.\${base64Url(sig)}\`;
  }

  async function handleOAuthCallback(req: Request, res: Response) {
    const provider = String(req.params.provider || "").toLowerCase();
    const source = req.method === "POST" ? req.body : req.query;
    const state = String(source?.state || "");
    const code = String(source?.code || "");
    if ((provider !== "google" && provider !== "github" && provider !== "apple") || !state || !code) {
      res.status(400).json({ success: false, error: "Missing OAuth provider, state, or code" });
      return;
    }
    const stateRecord = await oauthStatesCol.findOneAndUpdate(
      { state, provider, used: false, expiresAt: { $gt: new Date() } },
      { $set: { used: true } }
    );
    if (!stateRecord) {
      res.status(401).json({ success: false, error: "Invalid or expired OAuth state" });
      return;
    }

    const publicBase = (process.env.AUTH_PUBLIC_BASE_URL || "http://127.0.0.1:3000").replace(/\\/$/, "");
    const redirectUri = \`\${publicBase}/auth/oauth/\${provider}/callback\`;

    let email = "";
    if (provider === "google") {
      const tokenRes = await fetchFn("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          code,
          client_id: process.env.OAUTH_GOOGLE_CLIENT_ID || "",
          client_secret: process.env.OAUTH_GOOGLE_CLIENT_SECRET || "",
          redirect_uri: redirectUri,
          grant_type: "authorization_code",
        }),
      });
      const tokenJson = (await tokenRes.json()) as any;
      const userRes = await fetchFn("https://www.googleapis.com/oauth2/v2/userinfo", {
        headers: { Authorization: \`Bearer \${tokenJson.access_token}\` },
      });
      const userJson = (await userRes.json()) as any;
      email = String(userJson?.email || "").trim().toLowerCase();
    } else if (provider === "apple") {
      const tokenRes = await fetchFn("https://appleid.apple.com/auth/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          code,
          client_id: process.env.OAUTH_APPLE_CLIENT_ID || "",
          client_secret: generateAppleClientSecret(),
          redirect_uri: redirectUri,
          grant_type: "authorization_code",
        }),
      });
      const tokenJson = (await tokenRes.json()) as any;
      const idToken = String(tokenJson?.id_token || "");
      const [headerB64, payloadB64, sigB64] = idToken.split(".");
      if (headerB64 && payloadB64 && sigB64) {
        const jwksRes = await fetchFn("https://appleid.apple.com/auth/keys");
        const jwks = (await jwksRes.json()) as { keys?: any[] };
        const header = JSON.parse(Buffer.from(headerB64, "base64url").toString("utf8"));
        const jwk = (jwks.keys || []).find((k: any) => k.kid === header.kid);
        if (jwk) {
          const pub = crypto.createPublicKey({ key: jwk, format: "jwk" });
          const ok = crypto.verify("sha256", Buffer.from(\`\${headerB64}.\${payloadB64}\`), pub, Buffer.from(sigB64, "base64url"));
          const claims = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
          if (ok && claims.iss === "https://appleid.apple.com" && claims.aud === (process.env.OAUTH_APPLE_CLIENT_ID || "")) {
            email = String(claims.email || "").trim().toLowerCase();
          }
        }
      }
    } else {
      const tokenRes = await fetchFn("https://github.com/login/oauth/access_token", {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({
          code,
          client_id: process.env.OAUTH_GITHUB_CLIENT_ID || "",
          client_secret: process.env.OAUTH_GITHUB_CLIENT_SECRET || "",
          redirect_uri: redirectUri,
        }),
      });
      const tokenJson = (await tokenRes.json()) as any;
      const userRes = await fetchFn("https://api.github.com/user/emails", {
        headers: { Authorization: \`Bearer \${tokenJson.access_token}\`, "User-Agent": "backant-standalone" },
      });
      const emails = (await userRes.json()) as any[];
      const primary = Array.isArray(emails) ? emails.find((e) => e.primary) || emails[0] : null;
      email = String(primary?.email || "").trim().toLowerCase();
    }

    if (!email) {
      res.status(401).json({ success: false, error: "Could not resolve verified email from OAuth provider" });
      return;
    }

    let userDoc = await usersCol.findOne({ email });
    if (!userDoc) {
      const id = crypto.randomUUID();
      userDoc = {
        _id: undefined as any,
        id,
        email,
        passwordHash: "",
        hasPassword: false,
        authMethods: [provider],
        emailVerifiedAt: new Date(),
        roles: ["user"],
        permissions: [],
        mfaEnabled: false,
        createdAt: new Date(),
      };
      await usersCol.insertOne({ ...userDoc });
    } else if (!userDoc.emailVerifiedAt) {
      await usersCol.updateOne(
        { id: userDoc.id },
        { $set: { emailVerifiedAt: new Date() }, $addToSet: { authMethods: provider } }
      );
    }

    const oneTimeCode = crypto.randomBytes(20).toString("hex");
    await oauthCodesCol.insertOne({
      codeHash: hashToken(oneTimeCode),
      userId: userDoc.id,
      ...(stateRecord.returnTo && { returnTo: stateRecord.returnTo }),
      used: false,
      expiresAt: new Date(Date.now() + 5 * 60 * 1000),
    });

    const clientBase = String(stateRecord.frontendBase || publicBase).replace(/\\/$/, "");
    const clientRedirect = process.env.AUTH_CLIENT_CALLBACK_URL || \`\${clientBase}/oauth/callback\`;
    res.redirect(302, \`\${clientRedirect}#code=\${encodeURIComponent(oneTimeCode)}\`);
  }

  router.get("/auth/oauth/:provider/callback", handleOAuthCallback);
  router.post("/auth/oauth/:provider/callback", handleOAuthCallback);

  router.post("/auth/oauth/exchange", async (req, res) => {
    const code = String(req.body?.code || "");
    if (!code) {
      res.status(400).json({ success: false, error: "OAuth code is required" });
      return;
    }
    const record = await oauthCodesCol.findOneAndUpdate(
      { codeHash: hashToken(code), used: false, expiresAt: { $gt: new Date() } },
      { $set: { used: true, usedAt: new Date() } },
      { returnDocument: "after" }
    );
    if (!record) {
      res.status(401).json({ success: false, error: "Invalid or expired OAuth exchange code" });
      return;
    }
    const userDoc = await usersCol.findOne({ id: record.userId });
    const { token } = await issueSession(String(record.userId));
    res.json({
      success: true,
      data: {
        token,
        ...(userDoc && { user: safeUser(userDoc) }),
        ...(record.returnTo && { returnTo: record.returnTo }),
      },
    });
  });

  return router;
}
`,
  });

  return files;
}
