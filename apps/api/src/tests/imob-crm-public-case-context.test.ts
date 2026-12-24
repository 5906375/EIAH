import test from "node:test";
import assert from "node:assert/strict";

import type { ImobCrmCaseContext } from "../services/imob/crm/imobCrmAgentContract";
import { resolvePublicImobCaseContext } from "../services/imob/crm/imobCrmPublicCaseContext";
import { readPath } from "./support/unknownResultReader";
import { IMOB_OPERATIONAL_FLOWS, isImobOperationalFlow } from "../services/imob/imobConversationContract";

// Fronteira CRM → contrato público do contexto do caso: ausente, válido e presente-inválido são tratados de forma distinta.

test("contexto ausente (null/undefined) é ausência legítima, não falha", () => {
  assert.deepEqual(resolvePublicImobCaseContext(null), { status: "absent" });
  assert.deepEqual(resolvePublicImobCaseContext(undefined), { status: "absent" });
});

test("contexto válido preserva campos públicos e omite dados internos do CRM", () => {
  const crm: ImobCrmCaseContext = {
    caseId: "case-1",
    flow: "visit.schedule",
    stage: "post_visit",
    status: "in_progress",
    ownerResponsible: "Carlos Mendes",
    updatedAt: "2026-11-20T10:00:00.000Z",
    lead: { id: "lead-1", name: "Maria" },
    proof: null,
  };
  const result = resolvePublicImobCaseContext(crm);
  assert.equal(result.status, "valid");
  if (result.status !== "valid") return;
  assert.equal(result.caseContext.caseId, "case-1");
  assert.equal(result.caseContext.flow, "visit.schedule");
  assert.equal(Object.hasOwn(result.caseContext, "ownerResponsible"), false);
  assert.equal(result.caseContext.updatedAt, "2026-11-20T10:00:00.000Z");
  // Dados internos do CRM permanecem fora da resposta publica.
  assert.equal(readPath(result.caseContext, "lead"), undefined);
  assert.equal(Object.hasOwn(result.caseContext, "lead"), false);
});

test("updatedAt null no CRM é omitido no contexto público (não vira undefined explícito)", () => {
  const result = resolvePublicImobCaseContext({ caseId: "case-1", flow: "lead.qualify", stage: "s", status: "t", updatedAt: null });
  assert.equal(result.status, "valid");
  if (result.status !== "valid") return;
  assert.equal(Object.hasOwn(result.caseContext, "updatedAt"), false);
});

test("todos os fluxos operacionais do contrato são aceitos", () => {
  for (const flow of IMOB_OPERATIONAL_FLOWS) {
    assert.equal(isImobOperationalFlow(flow), true, flow);
    assert.equal(resolvePublicImobCaseContext({ caseId: "case-1", flow, stage: "s", status: "t" }).status, "valid", flow);
  }
});

test("contexto presente mas inválido não é descartado em silêncio: devolve o caseId conhecido e os motivos", () => {
  assert.deepEqual(
    resolvePublicImobCaseContext({ caseId: "case-legacy", flow: "legacy.flow", stage: "s", status: "t" }),
    { status: "invalid", caseId: "case-legacy", reasons: ["flow_not_operational"] },
  );
  assert.deepEqual(
    resolvePublicImobCaseContext({ flow: "lead.qualify", stage: "s", status: "t" }),
    { status: "invalid", caseId: null, reasons: ["case_id_missing"] },
  );
  assert.deepEqual(
    resolvePublicImobCaseContext({ caseId: "  ", flow: null, stage: "", status: null }),
    { status: "invalid", caseId: null, reasons: ["case_id_missing", "flow_not_operational", "stage_missing", "status_missing"] },
  );
  assert.deepEqual(
    resolvePublicImobCaseContext({}),
    { status: "invalid", caseId: null, reasons: ["case_id_missing", "flow_not_operational", "stage_missing", "status_missing"] },
  );
});


// E3.5-C PRIVACIDADE

const publicBase = {
  caseId: "case-publico",
  flow: "lead.qualify",
  stage: "qualificacao",
  status: "in_progress",
};

test("E3.5-C1 omite dados privados e propriedades desconhecidas", () => {
  const input = {
    ...publicBase,
    lead: { id: "lead-privado", name: "Nome privado" },
    property: { id: "imovel-privado" },
    owner: { id: "owner-privado" },
    tenantId: "tenant-interno",
    workspaceId: "workspace-interno",
    secretInternal: "segredo-interno",
    proof: null,
    evidence: null,
    commercialFollowUp: null,
  };

  const result = resolvePublicImobCaseContext(input);

  assert.equal(result.status, "valid");
  if (result.status !== "valid") return;

  assert.deepEqual(result.caseContext, publicBase);
});

test("E3.5-C2 omite campos internos aninhados nas recomendacoes", () => {
  const input = {
    ...publicBase,
    canonical: {
      journeyType: "lead_qualification",
      internalToken: "interno",
      recommendedActions: [{
        id: "qualify_lead",
        label: "Qualificar lead",
        actionType: "operational" as const,
        privateNote: "confidencial",
      }],
    },
  };

  const result = resolvePublicImobCaseContext(input);

  assert.equal(result.status, "valid");
  if (result.status !== "valid") return;

  assert.deepEqual(result.caseContext.canonical, {
    journeyType: "lead_qualification",
    recommendedActions: [{
      id: "qualify_lead",
      label: "Qualificar lead",
      actionType: "operational",
    }],
  });
});

test("E3.5-C3 preserva responsavel autorizado e omite nome livre", () => {
  const valid = resolvePublicImobCaseContext({
    ...publicBase,
    ownerResponsible: "Corretor",
  });

  const restricted = resolvePublicImobCaseContext({
    ...publicBase,
    ownerResponsible: "Nome confidencial",
  });

  assert.equal(valid.status, "valid");
  assert.equal(restricted.status, "valid");

  if (valid.status !== "valid" || restricted.status !== "valid") return;

  assert.equal(valid.caseContext.ownerResponsible, "Corretor");

  assert.equal(
    Object.hasOwn(restricted.caseContext, "ownerResponsible"),
    false,
  );
});

test("E3.5-C4 nao altera o objeto original nem compartilha listas", () => {
  const input = {
    ...publicBase,
    pendingItems: ["documento"],
    canonical: {
      blockedActions: ["revisao"],
      missingContext: ["endereco"],
    },
  };

  const before = structuredClone(input);
  const result = resolvePublicImobCaseContext(input);

  assert.equal(result.status, "valid");
  if (result.status !== "valid") return;

  assert.deepEqual(input, before);

  assert.notEqual(
    result.caseContext.pendingItems,
    input.pendingItems,
  );

  assert.notEqual(
    result.caseContext.canonical?.blockedActions,
    input.canonical.blockedActions,
  );

  result.caseContext.pendingItems?.push("novo");

  assert.deepEqual(input, before);
});


// E3.5-D1 GOVERNANCA

test("E3.5-D1 preserva jornada, papel e objetivo comercial validos", () => {
  const canonical = {
    journeyType: "lead_qualification",
    partyRole: "broker",
    commercialGoal: "qualificacao",
  };

  const result = resolvePublicImobCaseContext({
    ...publicBase,
    canonical,
  });

  assert.equal(result.status, "valid");
  if (result.status !== "valid") return;

  assert.deepEqual(result.caseContext.canonical, canonical);
  assert.notEqual(result.caseContext.canonical, canonical);
});

test("E3.5-D2 omite valores fora dos dominios canonicos", () => {
  const result = resolvePublicImobCaseContext({
    ...publicBase,
    canonical: {
      journeyType: "unknown_journey",
      partyRole: "super_admin",
      commercialGoal: "unknown_goal",
    },
  });

  assert.equal(result.status, "valid");
  if (result.status !== "valid") return;

  assert.equal(result.caseContext.canonical, undefined);
});

test("E3.5-D3 preserva bloqueios, pendencias e motivos reconhecidos", () => {
  const result = resolvePublicImobCaseContext({
    ...publicBase,
    canonical: {
      blockedActions: ["Revisao documental"],
      missingContext: ["Documento pendente"],
      reasonCodes: ["BLOCKERS_PRESENT", "PENDING_ITEMS_PRESENT"],
      recommendedActions: [{
        id: "review_blockers",
        label: "Revisar bloqueios",
        actionType: "consultive",
        reasonCode: "BLOCKERS_PRESENT",
      }],
    },
  });

  assert.equal(result.status, "valid");
  if (result.status !== "valid") return;

  const canonical = result.caseContext.canonical;

  assert.deepEqual(canonical?.blockedActions, ["Revisao documental"]);
  assert.deepEqual(canonical?.missingContext, ["Documento pendente"]);

  assert.deepEqual(canonical?.reasonCodes, [
    "BLOCKERS_PRESENT",
    "PENDING_ITEMS_PRESENT",
  ]);

  assert.equal(
    canonical?.recommendedActions?.[0]?.id,
    "review_blockers",
  );

  assert.equal(
    canonical?.recommendedActions?.[0]?.reasonCode,
    "BLOCKERS_PRESENT",
  );
});


// E3.5-D2 CONTINUIDADE

test("E3.5-D4 preserva jornada humana sem campos internos", () => {
  const journey = {
    phase: "qualificacao" as const,
    phaseObjective: "Confirmar necessidades",
    internalNote: "Restrito",
  };

  const result = resolvePublicImobCaseContext({
    ...publicBase,
    humanJourney: journey,
  });

  assert.equal(result.status, "valid");
  if (result.status !== "valid") return;

  assert.deepEqual(result.caseContext.humanJourney, {
    phase: "qualificacao",
    phaseObjective: "Confirmar necessidades",
  });
});

test("E3.5-D5 preserva acompanhamento valido e rejeita idade negativa", () => {
  const workflow = {
    currentObjective: "Confirmar documento",
    waitingOn: "lead" as const,
    urgency: "high" as const,
    followUpRisk: "medium" as const,
    agingHours: 12,
    internalObservation: "Restrito",
  };

  const result = resolvePublicImobCaseContext({
    ...publicBase,
    humanWorkflow: workflow,
  });

  assert.equal(result.status, "valid");
  if (result.status !== "valid") return;

  assert.deepEqual(result.caseContext.humanWorkflow, {
    currentObjective: "Confirmar documento",
    waitingOn: "lead",
    urgency: "high",
    followUpRisk: "medium",
    agingHours: 12,
  });

  const invalid = resolvePublicImobCaseContext({
    ...publicBase,
    humanWorkflow: { agingHours: -5 },
  });

  assert.equal(invalid.status, "valid");
  if (invalid.status !== "valid") return;

  assert.equal(
    invalid.caseContext.humanWorkflow?.agingHours,
    undefined,
  );
});

test("E3.5-D6 preserva continuidade do caso e da conversa", () => {
  const input = {
    ...publicBase,
    threadId: "thread-001",
    nextStep: "Agendar visita",
    blocker: null,
    pendingItems: ["Confirmar horario"],
    updatedAt: "2026-12-23T12:00:00.000Z",
    humanJourney: null,
    humanWorkflow: null,
  };

  const first = resolvePublicImobCaseContext(input);
  const second = resolvePublicImobCaseContext(input);

  assert.equal(first.status, "valid");
  assert.deepEqual(first, second);

  if (first.status !== "valid") return;

  assert.deepEqual(first.caseContext, input);

  assert.equal(first.caseContext.threadId, "thread-001");
  assert.equal(first.caseContext.caseId, "case-publico");
});

// P3-D.12.3
for (const [name, stage, status, reasons] of [
  ["etapa em branco", "   ", "open", ["stage_missing"]],
  ["status em branco", "visit", "\t", ["status_missing"]],
  ["ambos em branco", "\n", " ", ["stage_missing", "status_missing"]],
] as const) {
  test("P3-D.12.3 IMOB " + name, () => {
    const result = resolvePublicImobCaseContext({
      caseId: "case-1", flow: "visit.schedule", stage, status,
    });
    assert.deepEqual(result, { status: "invalid", caseId: "case-1", reasons });
  });
}
