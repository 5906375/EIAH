import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import test from "node:test";
import { actor, auth, catalog, invoke, isolated, pending, policy } from "./support/runAuthzFixture";

type Op = "approve" | "adopt" | "reject" | "replay";
function scenario(op: Op = "approve", configured = true) {
  const run = pending();
  const flags = { active: true, grant: true, unavailable: false };
  const guard = isolated<typeof import("../middlewares/requireRunDecision")>("middlewares/requireRunDecision", {
    "@eiah/core": catalog,
    "../services/workspaceResponsibility": {
      readActiveWorkspaceMembership: async () => flags.active ? { permissions: [] } : null,
    },
  });
  // Ephemeral test-only keypair, never installed in the application.
  const keys = crypto.generateKeyPairSync("ed25519");
  const app = {} as Parameters<typeof guard.installRunDecisionVerifier>[0];
  const verifier = isolated<typeof import("../services/runDecisionAuthority")>("services/runDecisionAuthority", {
    "node:crypto": crypto, "../middlewares/requireRunDecision": guard, "./runExecutionAuthority": policy,
  }, configured ? {
    EIAH_RUN_DECISION_PUBLIC_KEY_PEM: keys.publicKey.export({ type: "spki", format: "pem" }).toString(),
    EIAH_RUN_DECISION_AUDIENCE: "unit",
  } : {});
  verifier.configureRunDecisionAuthority(app);
  const consumed = new Set<string>();
  const queries: unknown[] = [];
  const prisma = {
    run: { findFirst: async ({ where }: { where: unknown }) => { queries.push(where); return run; } },
    tenantMembership: { findFirst: async ({ where }: { where: unknown }) => {
      queries.push(where);
      return flags.grant ? { id: "grant" } : null;
    } },
    guardrailAuditLedger: { create: async ({ data }: { data: { id: string } }) => {
      if (flags.unavailable) throw new Error("offline");
      if (consumed.has(data.id)) throw Object.assign(new Error("duplicate"), { code: "P2002" });
      consumed.add(data.id);
    } },
  };
  const body = { reason: "review" };
  function signed(start = Date.now(), ttl = 60000, audience = "unit") {
    const nonce = "a".repeat(32);
    const digest = crypto.createHash("sha256").update(JSON.stringify(body)).digest("hex");
    const message = JSON.stringify(["EIAH/run-human-decision/v1", audience, actor.tenantId, actor.workspaceId,
      actor.userId, auth.tokenId, "runs.approve", op, run.id, run.updatedAt.toISOString(), digest, nonce, start, start + ttl]);
    const signature = crypto.sign(null, Buffer.from(message), keys.privateKey).toString("base64url");
    return ["v1", nonce, start, start + ttl, signature].join(".");
  }
  const header = signed();
  const req = { app, prisma, authContext: auth, body, params: { id: run.id },
    get: (name: string) => name === "X-EIAH-Run-Decision" ? header : undefined };
  return { run, req, guard, consumed, flags, queries, signed,
    send: (change = {}, operation = op) => invoke(guard.requireRunDecision(operation),
      Object.keys(change).length ? { ...req, ...change } : req) };
}

for (const op of ["approve", "adopt", "reject"] as const) {
  test(op + " requires scoped membership, signed decision and a single consumption", async () => {
    const f = scenario(op);
    assert.deepEqual(await f.send(), { status: 0, next: 1, code: "" });
    assert.deepEqual(f.queries, [
      { tenantId: "t1", workspaceId: "w1", id: "r1" },
      { tenantId: "t1", userId: "u1", customRole: { is: {
        tenantId: "t1", permissions: { some: { permission: "runs.approve" } },
      } } },
    ]);
    const request = f.req as unknown as Parameters<typeof f.guard.takeRunDecision>[0];
    assert.equal(f.guard.hasCurrentRunDecision(request, f.run.updatedAt), true);
    assert.equal(f.guard.takeRunDecision(request), null);
    assert.equal((await f.send({ body: { ...f.req.body } })).code, "RUN_HUMAN_DECISION_DENIED");
    assert.equal(f.consumed.size, 1);
  });
}

test("missing verifier, delegated token, revoked membership or missing grant fail closed", async () => {
  assert.equal((await scenario("approve", false).send()).status, 503);
  const f = scenario();
  assert.equal((await f.send({ authContext: undefined })).status, 401);
  assert.equal((await f.send({ delegationPolicy: {} })).code, "RUN_DIRECT_HUMAN_REQUIRED");
  f.flags.active = false;
  assert.equal((await f.send()).code, "RUN_ACTIVE_MEMBERSHIP_REQUIRED");
  f.flags.active = true;
  f.flags.grant = false;
  assert.equal((await f.send()).code, "RUN_HUMAN_DECISION_DENIED");
  f.flags.grant = true;
  f.flags.unavailable = true;
  assert.equal((await f.send()).status, 503);
  assert.equal(f.consumed.size, 0);
});

test("proof is bound to identity, payload, operation, audience, time window and revision", async () => {
  const f = scenario("adopt");
  const now = Date.now();
  for (const change of [
    ...Object.keys(auth).map(k => ({ authContext: { ...auth, [k]: "other" } })),
    { body: { reason: "other" } }, { params: { id: "other" } },
    ...["", "v1.invalid", f.signed(now - 90000), f.signed(now + 60000),
      f.signed(now, 120001), f.signed(now, 60000, "other")].map(value => ({ get: () => value })),
  ]) assert.deepEqual(await f.send(change), { next: 0, status: 403, code: "RUN_HUMAN_DECISION_DENIED" });
  assert.equal((await f.send({}, "reject")).status, 403);
  f.run.updatedAt = new Date(now + 1000);
  assert.equal((await f.send()).status, 403);
  assert.equal(f.consumed.size, 0);
});

test("replay cannot bypass approval and accepts a directly authorized ordinary run", async () => {
  const f = scenario("replay");
  assert.equal((await f.send()).status, 403);
  Object.assign(f.run, { status: "success", approvalStatus: "not_required", request: {} });
  assert.equal((await f.send({ get: () => f.signed() })).next, 1);
});

test("two concurrent requests with the same nonce have a single winner", async () => {
  const f = scenario();
  const pair = await Promise.all([f.send(), f.send({ params: { id: "r1" } })]);
  assert.deepEqual(pair.map(r => r.status).sort(), [0, 403]);
  assert.equal(f.consumed.size, 1);
});
