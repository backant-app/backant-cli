import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_API_URL, getTargetApiUrl, LOCAL_API_URL } from "../src/utils/connection.js";

const originalApiUrl = process.env.BESTUDIO_API_URL;

afterEach(() => {
  if (originalApiUrl === undefined) delete process.env.BESTUDIO_API_URL;
  else process.env.BESTUDIO_API_URL = originalApiUrl;
});

describe("connection target selection", () => {
  it("defaults to Cloud and selects local only when requested", () => {
    delete process.env.BESTUDIO_API_URL;
    assert.equal(getTargetApiUrl(), DEFAULT_API_URL);
    assert.equal(getTargetApiUrl({ local: true }), LOCAL_API_URL);
  });

  it("rejects legacy API URL environment selection to prevent an implicit target switch", () => {
    process.env.BESTUDIO_API_URL = "http://localhost:3000";
    assert.throws(() => getTargetApiUrl(), /Use --local for local BE Studio/);
  });
});
