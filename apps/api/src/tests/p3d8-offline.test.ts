import assert from "node:assert/strict";
import net from "node:net";
import test from "node:test";
import { installOutboundGuard, OutboundDeniedError } from "../homologation/outboundGuard";
import { calculateModelCostUsd, DEFAULT_MODEL_ID, findModelPolicyEntry } from "../services/modelPolicy";
import { inferApprovalStatusFromMetadata as approval } from "../services/runApprovalPolicy";

test("custo usa o catálogo e evita dupla contagem de cache e raciocínio", () => {
  const model = findModelPolicyEntry(DEFAULT_MODEL_ID)!;
  assert.equal(calculateModelCostUsd(model, { inputTokens: 911, outputTokens: 108 }), 0.0001451);
  assert.equal(calculateModelCostUsd(model, {
    inputTokens: 1000, outputTokens: 100, cachedInputTokens: 400, reasoningTokens: 60,
  }), 0.000114);
  assert.equal(calculateModelCostUsd(model, {
    inputTokens: 100, outputTokens: 0, cachedInputTokens: 101,
  }), 0.000001);
  assert.equal(calculateModelCostUsd({ ...model, pricing: null }, { inputTokens: 1, outputTokens: 1 }), null);
});

test("confirmação pode elevar a exigência de aprovação e nunca reduzir o risco", () => {
  for (const key of ["requiresConfirmation", "requiresApproval", "requires_confirmation", "approvalRequired"]) {
    assert.equal(approval({ [key]: true }), "pending");
  }
  for (const riskTier of ["high", "CRITICAL"]) {
    assert.equal(approval({ requiresConfirmation: false, riskTier }), "pending");
  }
  assert.equal(approval({ requiresConfirmation: false }), "not_required");
  assert.equal(approval({ requiresConfirmation: false, requiresApproval: true }), "pending");
});

test("guarda recusa TCP e IPC, respeita a porta e restaura o método sem abrir sockets reais", () => {
  const original = net.Socket.prototype.connect;
  let calls = 0;
  net.Socket.prototype.connect = function (this: net.Socket) {
    calls++;
    return this;
  } as typeof original;
  try {
    const stub = net.Socket.prototype.connect;
    const guard = installOutboundGuard([{ host: "example.invalid", port: 443 }]);
    try {
      const socket = new net.Socket();
      assert.throws(() => socket.connect(80, "example.invalid"), OutboundDeniedError);
      assert.throws(() => socket.connect({ host: "other.invalid", port: 443 }), OutboundDeniedError);
      assert.throws(() => socket.connect({ path: "/tmp/p3d8-test.sock" }), OutboundDeniedError);
      assert.equal(calls, 0);
      assert.equal(socket.connect({ host: "EXAMPLE.invalid", port: 443 }), socket);
      assert.equal(calls, 1);
      assert.deepEqual(guard.stats, { allowed: 1, denied: 3 });
    } finally {
      guard.restore();
    }
    assert.equal(net.Socket.prototype.connect, stub);
  } finally {
    net.Socket.prototype.connect = original;
  }
});
