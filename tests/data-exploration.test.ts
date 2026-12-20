import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseJsonOption, parseSort, parseWhereOption, redactDocument, scopedFilter, scopedSort } from "../src/commands/data-exploration.js";

describe("data exploration helpers", () => {
  it("parses filters and translates model fields into the modelData data namespace", () => {
    assert.deepEqual(parseJsonOption('{"status":"ready"}', "filter"), { status: "ready" });
    assert.deepEqual(scopedFilter({ status: { $in: ["ready", "done"] }, $or: [{ title: "a" }, { "data.id": "b" }] }), {
      "data.status": { $in: ["ready", "done"] },
      $or: [{ "data.title": "a" }, { "data.id": "b" }],
    });
    assert.throws(() => scopedFilter({ serverId: "another-server" }), /reserved field/);
    assert.throws(() => scopedFilter({ $or: [{ env: "prod" }] }), /reserved field/);
    assert.throws(() => parseJsonOption("[]", "filter"), /valid JSON object/);
  });

  it("parses sort order and redacts sensitive schema and common fields", () => {
    assert.deepEqual(parseSort("createdAt:desc,title:asc"), [
      { field: "createdAt", direction: "desc" },
      { field: "title", direction: "asc" },
    ]);
    assert.throws(() => parseSort("title:sideways"), /--sort syntax/);
    assert.deepEqual(scopedSort(parseSort("createdAt:desc,title:asc")), [
      { field: "data.createdAt", direction: "desc" },
      { field: "data.title", direction: "asc" },
    ]);
    assert.deepEqual(redactDocument({ _id: "mongo-id", data: { id: "logical-id", title: "ok", email: "private", apiKey: "private" } }), {
      _id: "mongo-id", data: { id: "logical-id", title: "ok", email: "[REDACTED]", apiKey: "[REDACTED]" },
    });
    assert.deepEqual(redactDocument({ data: { name: "Algebra 101" } }), { data: { name: "Algebra 101" } });
    assert.deepEqual(redactDocument({ data: { fullName: "private" } }), { data: { fullName: "[REDACTED]" } });
    assert.deepEqual(redactDocument({ data: { custom: "private" } }, { fields: [{ name: "custom", sensitive: true }] }), {
      data: { custom: "[REDACTED]" },
    });
  });

  it("validates --where JSON filters for data clone and sync", () => {
    assert.equal(parseWhereOption(undefined), undefined);
    assert.deepEqual(parseWhereOption('{"workspaceId":"ws_1"}'), { workspaceId: "ws_1" });
    assert.throws(() => parseWhereOption("[]"), /--where must be a JSON object/);
    assert.throws(() => parseWhereOption("{bad-json"), /Invalid --where JSON/);
  });
});
