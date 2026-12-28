import { it } from "node:test";
import assert from "node:assert/strict";
import { createLocalStorageProvider, createObjectStorageProvider } from "../services/storageProvider";

const scope = { tenantId: "tenant1", workspaceId: "ws1" };
const prefix = "staging/uploads";
const doc = "tenant1/ws1/doc.pdf";
const scoped = createObjectStorageProvider({ bucket: "fake", prefix });

const cases: Array<[string, boolean]> = [
  [prefix + "/" + doc, true],
  [prefix + "/tenant2/ws1/doc.pdf", false],
  [prefix + "/tenant1/ws2/doc.pdf", false],
  [prefix + "/tenant2/ws2/doc.pdf", false],
  [prefix + "/tenant10/ws1/doc.pdf", false],
  [prefix + "/tenant1/ws10/doc.pdf", false],
  [prefix + "/tenant1/ws1/pasta/doc.pdf", true],
  [doc, false],
  ["production/uploads/" + doc, false],
  ["dev/uploads/" + doc, false],
  [prefix + "/" + prefix + "/" + doc, false],
  ["staging/" + doc, false],
  ["staging/uploads2/" + doc, false],
  [prefix + "//" + doc, false],
  ["", false],
  [prefix + "/tenant1/ws1/ape-weekly-cycle/evidence/ref.json", true],
];

for (const [key, expected] of cases) {
  it("matchesScope " + JSON.stringify(key), () => {
    assert.equal(scoped.matchesScope(key, scope), expected);
  });
}

const input = { scope, originalName: "doc.pdf", objectId: "doc" };

it("local storage keeps the logical key", () => {
  const local = createLocalStorageProvider({ rootDir: "." });
  assert.equal(local.resolveKey(input), doc);
  assert.equal(local.matchesScope(doc, scope), true);
});

for (const root of ["", prefix]) {
  it("resolveKey agrees with putObject for " + (root || "no prefix"), async () => {
    const expected = root ? root + "/" + doc : doc;
    const data = new Map<string, Buffer>();
    const provider = createObjectStorageProvider({
      bucket: "fake",
      prefix: root,
      client: {
        async putObject({ key, body }) { data.set(key, Buffer.from(body)); },
        async getObject({ key }) { return data.get(key) ?? null; },
        async exists({ key }) { return data.has(key); },
        async deleteObject() { throw new Error("unexpected delete"); },
      },
    });
    const key = provider.resolveKey(input);
    assert.equal(key, expected);
    assert.equal(await provider.exists(key), false);
    const saved = await provider.putObject({ ...input, buffer: Buffer.from("abc") });
    assert.equal(saved.storageKey, key);
    assert.equal(await provider.exists(key), true);
    assert.deepEqual(await provider.getObject(key), Buffer.from("abc"));
    assert.equal(data.size, 1);
  });
}
