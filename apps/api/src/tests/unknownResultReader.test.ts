import assert from "node:assert/strict";
import test from "node:test";

import { readPath, requireTextAt } from "./support/unknownResultReader";

test("readPath lê campos aninhados e trata segmento intermediário ausente/nulo como undefined", () => {
  const value = { a: { b: { c: 1 } }, empty: null };
  assert.equal(readPath(value, "a", "b", "c"), 1);
  assert.equal(readPath(value, "a", "x", "c"), undefined);
  assert.equal(readPath(value, "empty", "c"), undefined);
  assert.deepEqual(readPath(value), value);
});

test("readPath reprova raiz ausente, nula, array ou primitiva (resposta malformada não pode virar 'campo ausente')", () => {
  for (const root of [undefined, null, [], ["executionRequest"], "texto", 0, true]) {
    assert.throws(() => readPath(root, "executionRequest"), assert.AssertionError, `raiz ${JSON.stringify(root)}`);
  }
});

test("readPath reprova segmento presente que não seja objeto onde ainda há caminho", () => {
  assert.throws(() => readPath({ a: "texto" }, "a", "b"), assert.AssertionError);
  assert.throws(() => readPath({ a: [1] }, "a", "0"), assert.AssertionError);
});

test("requireTextAt exige texto presente: ausência, outro tipo e raiz inválida reprovam", () => {
  assert.equal(requireTextAt({ presentation: { text: "olá" } }, "presentation", "text"), "olá");
  assert.equal(requireTextAt({ presentation: { text: "" } }, "presentation", "text"), "", "texto vazio é texto");
  assert.throws(() => requireTextAt({ presentation: {} }, "presentation", "text"), assert.AssertionError);
  assert.throws(() => requireTextAt({ presentation: { text: 1 } }, "presentation", "text"), assert.AssertionError);
  assert.throws(() => requireTextAt({}, "presentation", "text"), assert.AssertionError);
  assert.throws(() => requireTextAt(null, "presentation", "text"), assert.AssertionError);
});
