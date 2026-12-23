import test from "node:test";
import assert from "node:assert/strict";

import {
  buildImobContextEntryReply,
  resolveImobJourneyStage,
} from "./imobContextResolver.ts";

test("R5.3 IMOB apresenta as quatro modalidades contratuais", () => {
  const reply = buildImobContextEntryReply(
    "Já chegamos no contrato"
  );

  for (const term of [
    "locação",
    "compra e venda",
    "administração",
    "temporada",
  ]) {
    assert.ok(reply.includes(term), term);
  }
});

test("R5.3 IMOB preserva orientacao juridica", () => {
  const reply = buildImobContextEntryReply(
    "Já chegamos no contrato"
  );

  assert.match(reply, /revisar cláusulas/i);
  assert.match(reply, /Jurídico/i);
  assert.match(reply, /garantia/i);
  assert.match(reply, /responsabilidade/i);
});

test("R5.3 IMOB preserva jornada de locacao", () => {
  assert.equal(
    resolveImobJourneyStage("contrato de locação")?.stage,
    "locacao"
  );
});

test("R5.3 IMOB preserva busca de contratos e propostas", () => {
  assert.equal(
    resolveImobJourneyStage("Buscar contratos e propostas"),
    null
  );
});

test("R5.3 IMOB preserva especialista juridico", () => {
  const stage = resolveImobJourneyStage(
    "Já chegamos no contrato"
  );

  assert.equal(stage?.stage, "contrato");
  assert.ok(stage?.eligibleSpecialists.includes("legal"));
});

test("R5.3 IMOB nao promete liquidacao financeira", () => {
  const reply = buildImobContextEntryReply(
    "Já chegamos no contrato"
  );

  assert.doesNotMatch(
    reply,
    /settlement|webhook|liquidação automática|white label/i
  );
});
