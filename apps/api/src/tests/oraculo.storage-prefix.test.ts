import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { ORACULO_UPLOAD_AGENT } from "@eiah/contracts";
import type { PrismaClient } from "@repo/db";
import { mockPrefixStorage } from "./support/mockPrefixStorage.js";
import { createPreparationEvidence, inspectPreparationEvidence } from "../services/logistica/oraculo/evidence.js";

const scope = { tenantId: "tenant1", workspaceId: "ws1" };
const key = "staging/uploads/tenant1/ws1/doc.pdf";

function fixture(t: TestContext) {
  const { data, writes } = mockPrefixStorage(t);
  data.set(key, Buffer.from("abc"));
  const doc = {
    ...scope, id: "doc", agentSlug: ORACULO_UPLOAD_AGENT, storageKey: key,
    fileName: "doc.pdf", mimeType: "application/pdf", sizeBytes: 3, createdAt: new Date(0),
  };
  const db = { uploadedDocument: {
    async findFirst({ where }: { where: unknown }) {
      assert.deepEqual(where, { id: doc.id, ...scope });
      return doc;
    },
  } } as unknown as PrismaClient;
  const link = () => createPreparationEvidence(db, scope, "test-actor", {
    documentId: doc.id, kind: "receipt", sourceDescription: "Synthetic", expectedRevision: 1,
  });
  return { db, doc, data, writes, link };
}

test("Oraculo: scoped evidence loads and detects same-size tampering", async (t) => {
  const { db, data, writes, link } = fixture(t);
  const evidence = await link();
  const inspect = () => inspectPreparationEvidence(db, scope, evidence);
  const ok = await inspect();
  assert.equal(ok.check.integrity, "available");
  assert.deepEqual(ok.buffer, Buffer.from("abc"));
  data.set(key, Buffer.from("xyz"));
  const changed = await inspect();
  assert.equal(changed.check.integrity, "integrity_mismatch");
  assert.equal(changed.buffer, null);
  assert.deepEqual(writes, []);
});

for (const invalid of [
  "staging/uploads/tenant2/ws1/doc.pdf",
  "staging/uploads/tenant1/ws2/doc.pdf",
  "production/uploads/tenant1/ws1/doc.pdf",
  "tenant1/ws1/doc.pdf",
  "staging/uploads/" + key,
]) {
  test("Oraculo: block before object lookup " + invalid, async (t) => {
    const { db, doc, data, writes, link } = fixture(t);
    const evidence = await link();
    const reads = t.mock.method(data, "get");
    doc.storageKey = invalid;
    await assert.rejects(link(), { status: 409, subreason: "storage_scope_mismatch" });
    const result = await inspectPreparationEvidence(db, scope, evidence);
    assert.equal(result.check.integrity, "integrity_mismatch");
    assert.equal(result.buffer, null);
    assert.equal(reads.mock.callCount(), 0);
    assert.deepEqual(writes, []);
  });
}
