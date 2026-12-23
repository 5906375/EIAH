import test from "node:test";
import assert from "node:assert/strict";
import { resolveAccessPersistenceMode, useMigratedAccessStore } from "../services/accessPersistence";

test("legacy mode preserves initialization without querying migrated stores", async () => {
  let calls = 0;
  const db = { $queryRaw: async () => { calls++; return []; } };
  assert.equal(await useMigratedAccessStore(db, ["legacy_auth_credentials"], "legacy"), false);
  assert.equal(calls, 0);
});

test("migrated mode verifies all stores using only a parameterized read", async () => {
  const db = { $queryRaw: async (sql: TemplateStringsArray, values: unknown) => {
    assert.match(sql.join("?"), /^\s*SELECT/);
    assert.deepEqual(values, ["legacy_auth_credentials", "eiah_user_profiles"]);
    return [{ name: "legacy_auth_credentials", present: true }, { name: "eiah_user_profiles", present: true }];
  } };
  assert.equal(await useMigratedAccessStore(db, ["legacy_auth_credentials", "eiah_user_profiles"], "migrated"), true);
});

test("a missing migrated store fails closed without fallback to DDL", async () => {
  const db = { $queryRaw: async () => [{ name: "legacy_auth_credentials", present: false }] };
  await assert.rejects(useMigratedAccessStore(db, ["legacy_auth_credentials"], "migrated"),
    { code: "ACCESS_STORE_MIGRATION_REQUIRED" });
});

test("unknown and empty store contracts fail before database access", async () => {
  const db = { $queryRaw: async () => { throw new Error("Must not query"); } };
  await assert.rejects(useMigratedAccessStore(db, [], "migrated"), { code: "ACCESS_STORE_CONTRACT_INVALID" });
  await assert.rejects(useMigratedAccessStore(db, ["unknown_store"], "migrated"), { code: "ACCESS_STORE_CONTRACT_INVALID" });
});

test("invalid persistence configuration fails closed", () => {
  assert.equal(resolveAccessPersistenceMode("legacy"), "legacy");
  assert.equal(resolveAccessPersistenceMode("migrated"), "migrated");
  assert.throws(() => resolveAccessPersistenceMode(""), { code: "ACCESS_PERSISTENCE_MODE_INVALID" });
  assert.throws(() => resolveAccessPersistenceMode("true"), { code: "ACCESS_PERSISTENCE_MODE_INVALID" });
});

test("database verification failure propagates", async () => {
  const failure = new Error("Read failed");
  const db = { $queryRaw: async () => { throw failure; } };
  await assert.rejects(useMigratedAccessStore(db, ["legacy_auth_credentials"], "migrated"), failure);
});
