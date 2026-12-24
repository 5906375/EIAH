import test from "node:test";
import assert from "node:assert/strict";
import {
  resolveEconomyReceiptActivation as resolve,
  assertEconomyReceiptActivationCompatible as check,
  EconomyReceiptActivationBlockedError,
} from "../services/economyReceiptActivation";

const key = "ECONOMY_RECEIPT_V1_ENABLED";
const code = "ECONOMY_RECEIPT_V1_PERSISTENCE_INCOMPATIBLE";
const off = { enabled: false, blocked: false };
const requested = Object.freeze({ [key]: "true" });

test("Ausência da chave mantém o recibo desativado", () => {
  assert.deepEqual(resolve({}), off);
  assert.doesNotThrow(() => check({}));
});

test("Somente true literal em minúsculas solicita ativação", () => {
  for (const value of [undefined, "", "false", "0", "1", "TRUE", "True", " true", "true ", "yes"]) {
    const env = Object.freeze({ [key]: value });
    assert.deepEqual(resolve(env), off, String(value));
    assert.doesNotThrow(() => check(env));
  }
});

test("Persistência incompatível bloqueia a ativação solicitada", () => {
  const decision = resolve(requested);
  if (!decision.blocked) return assert.fail("Ativação sem bloqueio");
  assert.equal(decision.enabled, true);
  assert.equal(decision.reasonCode, code);
  assert.match(decision.message, /GuardrailLedger/);
});

test("A validação lança o erro tipado antes de continuar", () => {
  let continued = false;
  assert.throws(() => {
    check(requested);
    continued = true;
  }, (error: unknown) =>
    error instanceof EconomyReceiptActivationBlockedError &&
    error.name === "EconomyReceiptActivationBlockedError" &&
    error.reasonCode === code
  );
  assert.equal(continued, false);
});

test("Decisão repetível, sem mutação ou exposição de outros valores", () => {
  const env = Object.freeze({ ...requested, OTHER: "marcador-sintetico" });
  const first = resolve(env);
  assert.deepEqual(first, resolve(env));
  assert.deepEqual(first, resolve(requested));
  assert.doesNotMatch(JSON.stringify(first), /marcador-sintetico/);
  assert.deepEqual(env, { [key]: "true", OTHER: "marcador-sintetico" });
});
