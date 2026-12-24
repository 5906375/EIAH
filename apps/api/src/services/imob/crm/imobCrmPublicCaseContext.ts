import {
  IMOB_CASE_JOURNEY_TYPES,
  IMOB_CASE_PARTY_ROLES,
  IMOB_CASE_COMMERCIAL_GOALS,
  type ImobCanonicalCase,
  type ImobCaseRecommendedAction,
} from "../imobConversationContract";
import { IMOB_REASON_CODE_VALUES } from "../control/imobReasonCodeCatalog";

import { isImobOperationalFlow, type ImobCaseContext, type ImobCaseContextInvalidReason } from "../imobConversationContract";
import type { ImobCrmCaseContext } from "./imobCrmAgentContract";

/**
 * Projecao explicita do contexto CRM para o contrato publico.
 * Dados internos permanecem no contexto original.
 * A autorizacao do caso compete ao consumidor.
 * Projecao canonica limitada aos campos definidos.
 */
export type ImobPublicCaseContextResult =
  | { status: "absent" }
  | { status: "valid"; caseContext: ImobCaseContext }
  | { status: "invalid"; caseId: string | null; reasons: ImobCaseContextInvalidReason[] };


function isAllowed<T extends string>(
  values: readonly T[],
  value: unknown,
): value is T {
  return typeof value === "string"
    && (values as readonly string[]).includes(value);
}

function projectPublicCanonical(
  input: ImobCrmCaseContext["canonical"],
): ImobCanonicalCase | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return undefined;
  }

  const output: ImobCanonicalCase = {};

  if (isAllowed(IMOB_CASE_JOURNEY_TYPES, input.journeyType)) {
    output.journeyType = input.journeyType;
  }

  if (isAllowed(IMOB_CASE_PARTY_ROLES, input.partyRole)) {
    output.partyRole = input.partyRole;
  }

  if (isAllowed(IMOB_CASE_COMMERCIAL_GOALS, input.commercialGoal)) {
    output.commercialGoal = input.commercialGoal;
  }

  if (Array.isArray(input.recommendedActions)) {
    const actions: ImobCaseRecommendedAction[] = [];

    for (const item of input.recommendedActions) {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        continue;
      }

      if (
        typeof item.id !== "string" || !item.id.trim()
        || typeof item.label !== "string" || !item.label.trim()
      ) continue;

      if (
        item.actionType !== "consultive"
        && item.actionType !== "operational"
        && item.actionType !== "governed"
      ) continue;

      const action: ImobCaseRecommendedAction = {
        id: item.id,
        label: item.label,
        actionType: item.actionType,
      };

      if (typeof item.inputHint === "string") {
        action.inputHint = item.inputHint;
      }

      if (isAllowed(IMOB_REASON_CODE_VALUES, item.reasonCode)) {
        action.reasonCode = item.reasonCode;
      }

      actions.push(action);
    }

    output.recommendedActions = actions;
  }

  for (const key of ["blockedActions", "missingContext"] as const) {
    const values = input[key];

    if (
      Array.isArray(values)
      && values.every(value => typeof value === "string")
    ) {
      output[key] = [...values];
    }
  }

  if (Array.isArray(input.reasonCodes)) {
    output.reasonCodes = input.reasonCodes.filter(
      code => isAllowed(IMOB_REASON_CODE_VALUES, code)
    );
  }

  return Object.keys(output).length > 0 ? output : undefined;
}

export function resolvePublicImobCaseContext(context: ImobCrmCaseContext | null | undefined): ImobPublicCaseContextResult {
  if (context === null || context === undefined) return { status: "absent" };
  const { caseId, flow, stage, status, updatedAt } = context;
  if (
    typeof caseId === "string" && caseId.trim().length > 0
    && isImobOperationalFlow(flow)
    && typeof stage === "string" && stage.trim().length > 0
    && typeof status === "string" && status.trim().length > 0
  ) {
    const publicContext: ImobCaseContext = {
      caseId,
      flow,
      stage,
      status,
    };

    if (typeof updatedAt === "string") {
      publicContext.updatedAt = updatedAt;
    }

    for (const key of ["threadId", "nextStep", "blocker"] as const) {
      const value = context[key];
      if (typeof value === "string" || value === null) {
        publicContext[key] = value;
      }
    }

    if (
      Array.isArray(context.pendingItems)
      && context.pendingItems.every(item => typeof item === "string")
    ) {
      publicContext.pendingItems = [...context.pendingItems];
    }

    const owner = context.ownerResponsible;

    if (
      owner === null
      || owner === "Corretor"
      || owner === "Jurídico"
      || owner === "Financeiro"
      || owner === "Cliente"
      || owner === "IMOB Ops"
    ) {
      publicContext.ownerResponsible = owner;
    }

    const journey = context.humanJourney;

    if (journey === null) {
      publicContext.humanJourney = null;
    } else if (
      journey
      && typeof journey === "object"
      && !Array.isArray(journey)
      && isAllowed([
        "captacao", "qualificacao", "atendimento_ativo",
        "visita", "proposta", "negociacao",
        "documentacao", "fechamento", "pos_venda",
      ] as const, journey.phase)
      && typeof journey.phaseObjective === "string"
    ) {
      publicContext.humanJourney = {
        phase: journey.phase,
        phaseObjective: journey.phaseObjective,
      };
    }

    const workflow = context.humanWorkflow;

    if (workflow === null) {
      publicContext.humanWorkflow = null;
    } else if (
      workflow
      && typeof workflow === "object"
      && !Array.isArray(workflow)
    ) {
      const projected: NonNullable<ImobCaseContext["humanWorkflow"]> = {};

      for (const key of [
        "currentObjective",
        "nextActionOwner",
        "lastMeaningfulContactAt",
        "doneDefinition",
        "likelyFailureMode",
      ] as const) {
        const value = workflow[key];
        if (typeof value === "string" || value === null) {
          projected[key] = value;
        }
      }

      if (
        workflow.waitingOn === null
        || isAllowed([
          "lead", "owner", "broker",
          "legal", "finance", "internal",
        ] as const, workflow.waitingOn)
      ) {
        projected.waitingOn = workflow.waitingOn;
      }

      if (
        workflow.urgency === null
        || isAllowed([
          "low", "medium", "high", "critical",
        ] as const, workflow.urgency)
      ) {
        projected.urgency = workflow.urgency;
      }

      if (
        workflow.followUpRisk === null
        || isAllowed([
          "low", "medium", "high",
        ] as const, workflow.followUpRisk)
      ) {
        projected.followUpRisk = workflow.followUpRisk;
      }

      if (
        workflow.agingHours === null
        || (
          typeof workflow.agingHours === "number"
          && Number.isFinite(workflow.agingHours)
          && workflow.agingHours >= 0
        )
      ) {
        projected.agingHours = workflow.agingHours;
      }

      publicContext.humanWorkflow = projected;
    }

    const canonical = projectPublicCanonical(context.canonical);

    if (canonical) {
      publicContext.canonical = canonical;
    }

    return { status: "valid", caseContext: publicContext };
  }

  const reasons: ImobCaseContextInvalidReason[] = [];
  if (typeof caseId !== "string" || caseId.trim().length === 0) reasons.push("case_id_missing");
  if (!isImobOperationalFlow(flow)) reasons.push("flow_not_operational");
  if (typeof stage !== "string" || stage.trim().length === 0) reasons.push("stage_missing");
  if (typeof status !== "string" || status.trim().length === 0) reasons.push("status_missing");
  return { status: "invalid", caseId: typeof caseId === "string" && caseId.trim().length > 0 ? caseId : null, reasons };
}
