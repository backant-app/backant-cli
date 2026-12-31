import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { emitAuth } from "../src/exporter/emitters/auth.js";

describe("auth v2 standalone export parity", () => {
  it("emits GET /auth/config, Email OTP, POST /auth/password, returnTo, emailVerifiedAt, and Apple OAuth", () => {
    const snap: any = {
      project: { schemaVersion: 2, name: "AuthV2", serverId: "srv-auth", env: "dev" },
      applicationAuth: {
        enabled: true,
        template: "basic-auth",
        registrationEnabled: true,
        passwordEnabled: false,
        passwordMinLength: 10,
        emailOtpEnabled: true,
        magicLinkEnabled: true,
        email: {
          appName: "Acme",
          publicBaseUrl: "https://app.example.test",
          allowedBaseUrls: ["https://dev.example.test"],
        },
        oauth: {
          google: { enabled: true, mode: "managed" },
          apple: { enabled: true, mode: "custom", clientId: "com.example.web", teamId: "TEAM123456", keyId: "KEY1234567" },
        },
      },
      models: [],
      routes: [],
      actions: [],
      flows: [],
      jobs: [],
      services: {},
    };
    const files = emitAuth(snap, {
      auth: "basic",
      services: [],
    } as any);
    const router = files.find((f) => f.path === "src/lib/auth-router.ts");
    assert.ok(router, "expected auth-router.ts");
    assert.match(router.content, /router\.get\("\/auth\/config"/);
    assert.match(router.content, /router\.post\("\/auth\/email-otp\/request"/);
    assert.match(router.content, /router\.post\("\/auth\/email-otp\/verify"/);
    assert.match(router.content, /router\.post\("\/auth\/password"/);
    assert.match(router.content, /router\.post\("\/auth\/oauth\/:provider\/callback"/);
    assert.match(router.content, /response_mode: "form_post"/);
    assert.match(router.content, /emailVerifiedAt: new Date\(\)/);
    assert.match(router.content, /hasPassword: false/);
    assert.match(router.content, /validateReturnTo/);
  });
});
