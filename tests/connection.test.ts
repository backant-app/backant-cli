import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_API_URL,
  getConnectionTarget,
  getTargetApiUrl,
  LOCAL_API_URL,
  STAGING_API_URL,
} from "../src/utils/connection.js";

const originalApiUrl = process.env.BESTUDIO_API_URL;

afterEach(() => {
  if (originalApiUrl === undefined) delete process.env.BESTUDIO_API_URL;
  else process.env.BESTUDIO_API_URL = originalApiUrl;
});

describe("connection target selection", () => {
  it("defaults to Cloud and selects staging or local when requested", () => {
    delete process.env.BESTUDIO_API_URL;
    assert.equal(getTargetApiUrl(), DEFAULT_API_URL);
    assert.equal(getConnectionTarget({}), "cloud");
    assert.equal(getTargetApiUrl({ staging: true }), STAGING_API_URL);
    assert.equal(getConnectionTarget({ staging: true }), "staging");
    assert.equal(getTargetApiUrl({ local: true }), LOCAL_API_URL);
    assert.equal(getConnectionTarget({ local: true }), "local");
  });

  it("rejects combining target flags", () => {
    assert.throws(
      () => getTargetApiUrl({ staging: true, local: true }),
      /only one of --local, --staging, or --url/
    );
    assert.throws(
      () => getTargetApiUrl({ staging: true, url: "https://example.com" }),
      /only one of --local, --staging, or --url/
    );
  });

  it("rejects legacy API URL environment selection to prevent an implicit target switch", () => {
    process.env.BESTUDIO_API_URL = "http://localhost:3000";
    assert.throws(() => getTargetApiUrl(), /--staging|--local|Cloud/);
  });
});
