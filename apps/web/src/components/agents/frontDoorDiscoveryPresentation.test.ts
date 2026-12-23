import test from "node:test";
import assert from "node:assert/strict";
import { EMPTY_DISCOVERY_PROFILE } from "@eiah/contracts";
import { appendedAssistantReplyId, replyScrollTop } from "./conversationScroll";
import { listDiscoveryRecommendations, resolveDiscoveryAccessFacts, resolveFrontDoorDiscoveryGate } from "./frontDoorDiscoveryEngine";

test("IMOB usa o acesso do contexto atual sem transportar a instalação entre workspaces", () => {
  const state = (installedProducts: string[]) => listDiscoveryRecommendations(
    { ...EMPTY_DISCOVERY_PROFILE, segment: "real_estate", objectives: ["real_estate_operations"] },
    resolveDiscoveryAccessFacts({ accessContext: { installedProducts } }),
  ).find(item => item.solutionId === "imob_vertical")?.state;
  assert.equal(state([]), "pilot_not_installed");
  assert.equal(state(["IMOB"]), "pilot_installed");
  assert.equal(state([]), "pilot_not_installed");
});

test("descoberta preserva especialista, proposta, resposta canônica e seleção da recepção", () => {
  const initial = { input: "Quero organizar minha rotina", isUnifiedEiah: true, proposalMode: false,
    routeIntent: "help", hasReceptionSelection: false, localDecisionKind: null, exactTutorIntent: false,
    explicitSpecialistRequest: false, previousDiscovery: null };
  assert.equal(resolveFrontDoorDiscoveryGate(initial).claim, true);
  for (const patch of [{ explicitSpecialistRequest: true }, { proposalMode: true }, { exactTutorIntent: true },
    { hasReceptionSelection: true }, { isUnifiedEiah: false }, { input: "Como funciona a página Economy?" }]) {
    assert.equal(resolveFrontDoorDiscoveryGate({ ...initial, ...patch }).claim, false);
  }
});

test("restaurar mensagens e receber streaming não equivalem a anexar uma resposta", () => {
  const user = { id: "1", role: "user" };
  const answer = { id: "2", role: "assistant" };
  assert.equal(appendedAssistantReplyId([], [user, answer]), null);
  assert.equal(appendedAssistantReplyId(["old"], [user, answer]), null);
  assert.equal(appendedAssistantReplyId(["1"], [user, { ...answer, status: "streaming" }]), null);
  assert.equal(appendedAssistantReplyId(["1"], [user, answer]), "2");
});

test("rolagem distante só acompanha o turno atual por opção explícita", () => {
  const viewport = { height: 500, scrollTop: 100, scrollHeight: 3500 };
  const reply = { top: 1700, height: 800 };
  assert.equal(replyScrollTop(reply, viewport), null);
  assert.equal(replyScrollTop(reply, viewport, { followCurrentTurn: true }), 1800);
});
