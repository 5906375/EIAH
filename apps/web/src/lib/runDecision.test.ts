import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign, verify, createHash } from "node:crypto";
import { apiApproveRun, apiAdoptRecommendation, apiRejectRecommendation, apiReplayRun,
  setRunDecisionProofProvider } from "./api";
import { updateSession } from "../state/sessionStore";
import { interactiveProof, validateProof, type DecisionRequest } from "./runDecision";

const session = { tenantId: "tenant", workspaceId: "workspace", userId: "user", token: "test-only" };
const binding = { tenantId: "tenant", workspaceId: "workspace", userId: "user", tokenId: "session-id",
  audience: "unit", runId: "run", scope: "runs.approve", revision: "2026-01-01T00:00:00.000Z" };
const keys = generateKeyPairSync("ed25519");
function material(operation: string, body: string, nonce: string, iat: number, exp: number) {
  return Buffer.from(JSON.stringify(["EIAH/run-human-decision/v1", binding.audience, binding.tenantId,
    binding.workspaceId, binding.userId, binding.tokenId, binding.scope, operation, "run",
    binding.revision, createHash("sha256").update(body).digest("hex"), nonce, iat, exp]));
}
function issue(req: DecisionRequest) {
  const nonce = crypto.randomUUID().replaceAll("-", "");
  const iat = Date.now(), exp = iat + 60000;
  return ["v1", nonce, iat, exp, sign(null, material(req.operation, req.body, nonce, iat, exp), keys.privateKey).toString("base64url")].join(".");
}

const cases = [
  ["approve", "approve", () => apiApproveRun("run", { parentRunId: "run" })],
  ["adopt", "recommendations/adopt", () => apiAdoptRecommendation("run", { key: "x", adopted: true })],
  ["reject", "recommendations/reject", () => apiRejectRecommendation("run", { key: "x", reason: "revisão" })],
  ["replay", "replay", () => apiReplayRun("run")],
] as const;

for (const [op, path, send] of cases) {
  test("Web binds a single signed " + op + " to the exact POST", async t => {
    updateSession(session);
    const original = globalThis.fetch;
    t.after(() => { globalThis.fetch = original; setRunDecisionProofProvider(undefined); });
    let calls = 0;
    setRunDecisionProofProvider(async request => {
      assert.equal(request.operation, op);
      assert.equal(Object.hasOwn(request, "token"), false);
      return issue(request);
    });
    globalThis.fetch = async (url, init) => {
      calls++;
      assert.ok(String(url).endsWith("/runs/run/" + path));
      assert.equal(init?.method, "POST");
      assert.equal(init?.redirect, "error");
      const headers = new Headers(init?.headers);
      assert.equal(headers.get("authorization"), "Bearer test-only");
      const [, nonce, issued, expires, sig] = headers.get("X-EIAH-Run-Decision")!.split(".");
      assert.ok(verify(null, material(op, String(init?.body), nonce, +issued, +expires),
        keys.publicKey, Buffer.from(sig, "base64url")));
      return Response.json({ ok: true });
    };
    await send();
    assert.equal(calls, 1);
  });
}

test("No unsigned fallback, stale session, invalid proof or double submission", async t => {
  updateSession(session);
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; setRunDecisionProofProvider(undefined); });
  let calls = 0;
  globalThis.fetch = async () => { calls++; return Response.json({ ok: true }); };
  for (const [, , send] of cases) {
    setRunDecisionProofProvider(async () => "");
    await assert.rejects(async () => send(), /PROOF_INVALID/);
  }
  setRunDecisionProofProvider(async req => {
    updateSession({ workspaceId: "other" });
    updateSession(session);
    return issue(req);
  });
  await assert.rejects(apiReplayRun("run"), /CONTEXT_CHANGED/);
  let cancel!: () => void;
  setRunDecisionProofProvider(() => new Promise((_, reject) => { cancel = () => reject(new Error("cancel")); }));
  const pending = apiApproveRun("run");
  await assert.rejects(apiReplayRun("run"), /BUSY/);
  cancel();
  await assert.rejects(pending, /cancel/);
  assert.equal(calls, 0);
});

test("Dedicated issuer checks origin, window, correlation, expiry and cleanup", async () => {
  const req = { operation: "reject", runId: "run", body: "{}", tenantId: "tenant", workspaceId: "workspace" } as const;
  const url = "https://issuer.example.test/authorize";
  const messages: unknown[] = [];
  let closed = false;
  const popup = { closed: false, close() { closed = true; }, postMessage(msg: unknown, target: string) {
    assert.equal(target, new URL(url).origin);
    messages.push(msg);
  } };
  const listeners = new Map<string, Function>();
  const browser = { crypto, location: { origin: "https://web.example.test" }, isSecureContext: true,
    open: () => popup, setTimeout, clearTimeout, setInterval, clearInterval,
    addEventListener: (name: string, cb: Function) => listeners.set(name, cb),
    removeEventListener: (name: string) => listeners.delete(name) } as unknown as Window;
  const start = (address: string) => interactiveProof(address, req, async () => binding, () => true, browser);
  for (const bad of ["", "http://insecure.test", browser.location.origin]) assert.throws(() => start(bad));
  const pending = start(url);
  const receive = listeners.get("message")!;
  const ready = { origin: new URL(url).origin, source: popup, data: { type: "eiah.decision.ready.v1" } };
  await receive({ ...ready, origin: "https://other.example.test" });
  await receive({ ...ready, source: {} });
  assert.equal(messages.length, 0);
  await receive(ready);
  await receive(ready);
  assert.equal(messages.length, 1);
  const proof = issue(req);
  const data = { type: "eiah.decision.proof.v1", proof, id: "wrong" };
  await receive({ ...ready, data });
  assert.equal(closed, false);
  await receive({ ...ready, data: { ...data, id: (messages[0] as { id: string }).id } });
  assert.equal(await pending, proof);
  assert.equal(closed, true);
  assert.equal(listeners.size, 0);
  assert.throws(() => validateProof(proof, Date.now() + 121000));
});

test("Cancelled or out-of-scope context never receives the decision", async () => {
  const req = { operation: "approve", runId: "run", body: "{}", tenantId: "tenant", workspaceId: "workspace" } as const;
  for (const mode of ["cancel", "scope", "timeout"]) {
    const listeners = new Map<string, Function>();
    let sent = 0;
    const popup = { closed: false, close() { this.closed = true; }, postMessage() { sent++; } };
    const browser = { crypto, location: { origin: "https://web.example.test" }, isSecureContext: true,
      open: () => popup, setTimeout: (cb: Function) => listeners.set("timeout", cb),
      clearTimeout: () => listeners.delete("timeout"), setInterval, clearInterval,
      addEventListener: (name: string, cb: Function) => listeners.set(name, cb),
      removeEventListener: (name: string) => listeners.delete(name) } as unknown as Window;
    const origin = "https://issuer.example.test";
    const pending = interactiveProof(origin, req, async () => ({ ...binding, workspaceId: "other" }), () => true, browser);
    const denied = assert.rejects(pending, mode === "scope" ? /CONTEXT_CHANGED/ : mode === "cancel" ? /CANCELLED/ : /TIMEOUT/);
    if (mode === "scope") await listeners.get("message")!({ origin, source: popup, data: { type: "eiah.decision.ready.v1" } });
    else listeners.get(mode === "cancel" ? "pagehide" : "timeout")!();
    await denied;
    assert.equal(sent, 0);
    assert.equal(popup.closed, true);
    assert.equal(listeners.size, 0);
  }
});
