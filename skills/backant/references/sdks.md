# Official Backant Frontend & Full-Stack SDKs

Use this reference when building or connecting a frontend/client application to a Backant backend. Do not invent SDK APIs, imports, or endpoints.

## Decision Matrix

| Use Case | Package | Install |
|---|---|---|
| End-user login, MFA, OAuth, organizations & R2 uploads | `@backant-app/auth-sdk` | `npm install @backant-app/auth-sdk` |
| Realtime SSE model queries (`useLive`) & FlowRun events (`watchFlowRun`) | `@backant-app/live-sdk` | `npm install @backant-app/live-sdk` |
| Branching AI chat UI (`useChat`), F5-safe resumable streams & server engine | `@backant-app/chat-sdk` | `npm install @backant-app/chat-sdk` |
| Read-only React Flow DAG debugger, traces & breakpoints | `@backant-app/flow-sdk` | `npm install @backant-app/flow-sdk` |

---

## 1. `@backant-app/chat-sdk` (AI Chat Tree/DAG, Resumable Streams & Tool Lifecycles)

Subpath exports:
- `@backant-app/chat-sdk`: `ChatClient`, `consumeSseStream`, pure DAG helpers (`resolveActivePath`, `getSiblings`, `switchBranch`, `createForkSnapshot`, `compareBranches`, `buildTreeIndex`, `findDeepestLeaf`), and TypeScript types (`ChatNode`, `ChatThread`, `ChatEvent`, `ChatPart`, `ChatArtifactState`).
- `@backant-app/chat-sdk/react`: headless `useChat(options)` hook (zero CSS, 100% BYO UI).
- `@backant-app/chat-sdk/server`: composable `createChatEngine(config)` for Backant Contract v2 Actions or standalone Express/Node backends.

### Backend Route (`@backant-app/chat-sdk/server` + `ctx.services.streams`)

```ts
// routes/chat/action.ts
import { createChatEngine, type ChatStoreAdapter } from "@backant-app/chat-sdk/server";

export default async function (ctx) {
  const body = ctx.req.body || {};

  const store: ChatStoreAdapter = {
    async getThread(threadId) {
      return await ctx.models.ChatThread.findOneById(threadId);
    },
    async upsertThread(thread) {
      const existing = await ctx.models.ChatThread.findOneById(thread.id);
      if (existing) {
        const res = await ctx.models.ChatThread.updateOne({ id: thread.id }, thread);
        return res.data;
      }
      const res = await ctx.models.ChatThread.create(thread);
      return res.data;
    },
    async listNodes(threadId) {
      return await ctx.models.ChatNode.find({ threadId }, { sort: { createdAt: 1 } });
    },
    async insertNode(node) {
      const res = await ctx.models.ChatNode.create(node);
      return res.data;
    },
    async updateNode(nodeId, patch) {
      const res = await ctx.models.ChatNode.updateOne({ id: nodeId }, patch);
      return res.data ?? null;
    },
  };

  const engine = createChatEngine({
    store,
    defaultModel: ["gemini/gemini-2.5-flash", "openai/gpt-4o-mini"],
    systemPrompt: "You are a helpful assistant.",
    streams: ctx.services.streams, // enables durable Redis Streams + ?afterSeq= replay
    streamText: (req) => ctx.services.ai.streamText(req),
    tools: [
      {
        name: "confirm_action",
        lifecycle: "suspend", // "server" | "suspend" | "artifact"
        parameters: { type: "object", properties: { summary: { type: "string" } } },
      },
    ],
  });

  const run = await engine.run(body, ctx.signal);
  return run.toSSEResponse();
}
```

### React Client (`@backant-app/chat-sdk/react`)

```tsx
import { useChat } from "@backant-app/chat-sdk/react";

const chat = useChat({
  threadId,
  endpoints: {
    send: `${baseUrl}/chat`,
    streamUrl: (channelId, afterSeq) =>
      `${baseUrl}/streams/${channelId}/events?afterSeq=${afterSeq}`,
  },
  getHeaders: () => ({ Authorization: `Bearer ${auth.getAccessToken()}` }),
});
```

Key `useChat` return properties & methods:
- State: `thread`, `nodes`, `activePath`, `status` (`"idle" | "streaming" | "waiting_input" | "error"`), `activeRunId`, `activeChannelId`, `lastSeq`, `error`, `artifacts`, `pendingSuspends`.
- Actions: `send({ text, attachments, parentId, model })`, `editAndRegenerate(userNodeId, newInput)`, `regenerate(assistantNodeId, opts)`, `switchBranch(targetNodeId)`, `siblingsOf(nodeId)`, `compareBranches(leafIds)`, `forkThread(fromNodeId, opts)`, `submitToolResult(toolCallId, result, opts)`, `updateArtifact(artifact, nodeId)`, `reconnect()`, `abort()`, `hydrate(thread, nodes)`.
- 3 Tool Lifecycles:
  - `server`: executes `execute(args, ctx)` on the backend and loops back into the model automatically.
  - `suspend`: pauses the run (`tool.suspend` event, `pendingSuspends`) until the UI calls `submitToolResult(toolCallId, result)`.
  - `artifact`: streams stateful canvas/document updates (`artifact.patch` events into `artifacts[artifactId]`).

---

## 2. `@backant-app/live-sdk` (Live Query SSE & FlowRun Events)

```ts
import { createLiveSDK, watchFlowRun } from "@backant-app/live-sdk";

export const { defineQuery, useLive, useFetch, fetchQuery } = createLiveSDK<LiveModels>({
  baseUrl: "https://api.backant.app",
  serverId: "<serverId>",
  env: "dev",
  authToken: () => auth.getAccessToken(),
  organizationId: () => auth.getOrganizationId(),
});

// In a React component (`useLive` auto-reconnects and resubscribes on drop):
const q = defineQuery("task", { status: "open" })
  .fields(["id", "title", "status"])
  .orderBy("createdAt", "desc")
  .limit(20);
const { data, initialLoading, isUpdating, error } = useLive(q);

// Stream live Durable Flow execution events:
const sub = watchFlowRun({
  baseUrl: "https://api.backant.app",
  serverId: "<serverId>",
  env: "dev",
  runId: "<runId>",
  streamToken: "<streamToken>",
  resolveAssets: true,
  onEvent: (event) => console.log(event.type, event.data),
});
```

---

## 3. `@backant-app/auth-sdk` (Application Auth, Email OTP, Magic Link, OAuth, MFA, Orgs & R2 Storage)

```ts
import { createAuthSDK } from "@backant-app/auth-sdk";

export const auth = createAuthSDK({
  baseUrl: "https://api.backant.app",
  serverId: "<serverId>",
  env: "dev",
});
```

- Discovery & Sessions: `getConfig()`, `register(email, password, { redirectBaseUrl?, returnTo? })`, `login`, `me()` (returns `hasPassword` & `authMethods`), `setPassword({ currentPassword?, newPassword, revokeOtherSessions? })`, `logout`, `logoutAll`, `deleteAccount`, `getLiveQueryAuthHeaders`.
- Passwordless (Auto-Signup & Cross-Device): `requestEmailOtp(email, { returnTo? })`, `verifyEmailOtp(email, code)`, `requestMagicLink(email, { redirectBaseUrl?, returnTo? })`, `consumeMagicLink(token)`, `requestEmailVerification(email, { redirectBaseUrl?, returnTo? })`, `verifyEmail(token)`, `requestPasswordReset(email, { redirectBaseUrl? })`. Browser calls automatically send `window.location.origin` as `redirectBaseUrl`.
- OAuth & MFA: `getOAuthStartUrl("google" | "apple" | "github", { redirectBaseUrl?, returnTo? })`, `exchangeOAuthCode(code)`, `enrollMfa`, `verifyMfaEnrollment`, `completeMfaChallenge`, `disableMfa`.
- Organizations: `listOrganizations`, `setOrganizationId(orgId)`, `acceptInvite`, `rejectInvite`.
- Storage (`auth.storage.*`, requires active `auth.login()` / OAuth / OTP session): `upload(file, { visibility, onProgress })`, `getSignedUrl(assetId, { download })`, `list({ limit })`, `delete(assetId)`. For unauthenticated apps, issue presigned PUT URLs from a backend Action via `ctx.assets.getUploadUrl()` + `ctx.assets.completeUpload(uploadId)`.

### Headless React Flow (`@backant-app/auth-sdk/react`)

Use `useAuthFlow(auth, options)` to build a Notion/Linear-style unified Social + Passwordless-First login screen with zero CSS assumptions, automatic `GET /auth/config` discovery, automatic hash callback handling (`/oauth/callback#code=...`, `/magic-link#token=...`, `/verify-email#token=...`), resend cooldowns, and server-side `returnTo` restoration:

```tsx
import { useAuthFlow } from "@backant-app/auth-sdk/react";

const flow = useAuthFlow(auth, {
  returnTo: "/invite/abc",
  onAuthenticated: ({ user, returnTo }) => navigate(returnTo || "/"),
});
// flow.step: "loading" | "identify" | "email_otp" | "magic_link_sent" | "password" | "password_reset_sent" | "mfa_challenge" | "mfa_enroll" | "authenticated"
// flow.enabledSocialProviders: ["google", "apple", "github"]
// flow.primaryEmailMethod: "email-otp" | "magic-link" | "password"
// Actions: flow.startOAuth(provider), flow.submitEmail(), flow.verifyOtp(code), flow.resendEmail(), flow.switchToPassword(), flow.submitPassword(pw)
```

---

## 4. `@backant-app/flow-sdk` (React Flow Debugger & Step Inspector)

```tsx
import { BackantFlowViewer } from "@backant-app/flow-sdk";
import "@backant-app/flow-sdk/styles.css";

<BackantFlowViewer
  flow={flowDefinition}
  traces={tracesByNodeId}
  nodeParamSchemas={paramSchemas}
  onRunNode={async (nodeId, params, testInput) => runIsolatedNode(nodeId, params, testInput)}
  breakpoints={breakpoints}
  onToggleBreakpoint={(nodeId, enabled) => toggleBp(nodeId, enabled)}
  theme="dark"
  direction="TB"
  fullscreen={false}
/>
```

- Also exports `buildFlowGraph(flow, traces, direction)` for custom `@xyflow/react` layouts (automatically renders `onError` recovery branches as dashed red edges).
