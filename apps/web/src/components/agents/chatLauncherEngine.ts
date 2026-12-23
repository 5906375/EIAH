import { IMOB_PROPERTY_GUIDED_POLICY } from "@eiah/contracts";
import {
  apiGetBillingPricingQuote,
  apiQueryEiahHelp,
  type Agent,
  type EiahHelpQueryHit,
  type ImobThreadConversationState,
} from "@/lib/api";
import { hasPendingProposalReview, resolveProposalTurnContinuation } from "@/pages/app/imob/proposalForm";
import {
  fetchImobRuntimeShadowState,
  type ImobRuntimeShadowEngineRequest,
  type ImobRuntimeShadowFetchResult,
} from "@/features/imob/imobRuntimeShadowClient";
import type { ChatVerticalHandoffResult } from "@/lib/api";
import {
  resolveVerticalActivationStep,
  type VerticalActivationRequest,
  type VerticalActivationSnapshot,
} from "@/components/agents/verticalActivationEngine";
import { describeAccessCreationHint, isAccessCreationRequest } from "@/components/agents/frontDoorAccessEngine";
import {
  isInterpretableBilling,
  resolveActivationLeaveStep,
  resolveFrontDoorBillingStep,
  type ActivationPending,
  type FrontDoorBillingRequest,
  type FrontDoorBillingSnapshot,
} from "@/components/agents/frontDoorBillingEngine";
import type { FrontDoorIntakeRequest } from "@/components/agents/frontDoorIntakeEngine";
import {
  buildFrontDoorDiscoveryDecision,
  isDiscoveryOpeningLabel,
  isExplicitExecutionRequest,
  resolveDiscoveryAccessFacts,
  resolveFrontDoorDiscoveryGate,
  type FrontDoorDiscoveryRequestPayload,
  type FrontDoorDiscoverySnapshot,
} from "@/components/agents/frontDoorDiscoveryEngine";
import { EIAH_CONTRACT_SCOPE_CLARIFICATION, EIAH_DISCOVERY_COPY } from "@/components/agents/eiahDiscoveryContract";
import {
  resolveNoticeAckStep,
  type VerticalAccessNoticeAckRequest,
  type VerticalAccessNoticeSnapshot,
} from "@/components/agents/verticalAccessNoticeEngine";
import {
  resolveVerticalApprovalChatStep,
  type VerticalApprovalChatRequest,
  type VerticalApprovalChatSnapshot,
} from "@/components/agents/verticalApprovalChatEngine";
import {
  canonicalVerticalId,
  IMOB_CRM_HANDOFF_REQUEST,
  isImobOperationalRequest,
  resolveExplicitVerticalHandoffRequest,
  resolveLogisticaEntryRequest,
  type VerticalHandoffRequest,
} from "@/components/agents/verticalHandoffEngine";
import { isPreDuimpEntryRequest } from "@/components/agents/preDuimpConversationEngine";
import { isImobManagementRequest } from "@/components/agents/imobManagementConversationEngine";
import { isImobHistoryRequest } from "@/components/agents/imobHistoryConversationEngine";
import type { RoleProfile } from "@/lib/roles";
import { PRICING_PLANS, quotePlan } from "@/config/pricing";
import {
  PRESENTATION_SNAPSHOT_VERSION,
  type MessagePresentationSnapshot,
} from "@/components/agents/chatPresentationSnapshot";
import {
  buildAgentCapabilitiesReply,
  buildAgentOverviewReply,
  buildDeterministicAgentOverviewReply,
  buildEiahCapabilitiesSummary,
  buildSuggestedAgentReply,
  isAgentPresentationQuestion,
} from "@/components/agents/agentPresentationResolver";
import {
  buildLauncherDecisionTelemetry,
  buildLauncherHelpdeskSessionPayload,
  buildLauncherPersistenceTelemetry,
  normalizeLauncherPersistedIntentResult,
  type LauncherPersistedIntent,
} from "@/components/agents/chatDecisionTelemetry";
import {
  buildAgentSignupHelpReply,
  buildContextualFallback,
  buildDeterministicHelpReply,
  buildDeterministicPlaybookReply,
  buildDocumentationExplainReply,
  buildHostileInputReply,
  buildInternalTechnicalAccessReply,
  buildOrchestratorGuidanceReply,
  buildPlatformSwitchOfferReply,
  buildPlatformSelfExplainReply,
  isAgentSignupHelpQuestion,
  isDocumentationExplainQuestion,
  isFlowGuidanceQuestion,
  isHostileInput,
  isInternalTechnicalAccessQuestion,
  isPlatformUiExplainQuestion,
  isPlatformSelfExplainQuestion,
} from "@/components/agents/platformHelpResolver";
import {
  buildImobInputPlaceholderForInput,
  buildImobKnowledgeSearchQuickReplies,
  isImobContextEntryQuestion,
  isImobGuideQuestion,
  resolveImobLauncherSurfaceDecision,
  resolveImobKnowledgeSearchIntent,
  resolveImobFaqSeed,
  resolveImobHelpIntent,
  resolveImobJourneyStage,
  resolveImobVerticalContext,
  resolveImobShortcutSelection,
  shouldDeferGenericPlatformQuestionFromImob,
  shouldRouteToImob,
  type ImobFaqSeed,
  type ImobJourneyStage,
} from "@/components/agents/imobContextResolver";
import {
  buildLegalInputPlaceholderForInput,
  buildLegalContextEntryReply,
  buildLegalDataCollectionReply,
  buildLegalHandoffReply,
  buildLegalQuickRepliesForInput,
  isLegalDataCollectionQuestion,
  isLegalRoutingQuestion,
  resolveLegalJourneyStage,
  resolveLegalVerticalContext,
  type LegalJourneyStage,
} from "@/components/agents/legalContextResolver";
import {
  resolveProposalState,
} from "@/components/agents/proposalDomainResolver";
import {
  buildSpecialistExplainReply,
  resolveSpecialistExplainTarget,
} from "@/components/agents/specialistExplainCatalog";
import {
  resolveAadvDecision,
  resolveFinNexusDecision,
  resolveGuardianDecision,
  resolveJuridicoDecision,
} from "@/components/agents/specialistDecisionResolver";
import {
  buildProposalAssistedTrialReply,
  buildProposalCostReductionReply,
  buildProposalOpenCommercialReply,
  buildProposalPurchaseContextReply,
  buildProposalQuoteReply,
  buildProposalScheduleDemoReply,
  buildProposalUsagePromptReply,
} from "@/components/agents/proposalCopy";
import { buildProposalQuickReplies } from "@/components/agents/proposalQuickReplies";
import { resolveHelpDictionarySnapshot } from "@/components/agents/helpDictionaryResolver";
import {
  hasExactEiahTutorIntentMatch,
  eiahReceptionContractV1,
  eiahGuidanceOptionsContractV1,
  resolveEiahInformationalOption,
  resolveEiahTutorContractResponse,
  resolveEiahTutorInputPlaceholder,
  resolveEiahTutorRouteQuickReplies,
} from "@/components/agents/eiahTutorContracts";
import type {
  ConversationStage,
  ProposalDomain,
} from "@/components/agents/proposalTypes";
import type { ExtractedRec } from "@/utils";
import type { IntentResult } from "@/hooks/useConversation";
import { samePresentationScope, type PresentationIdentityV1 } from "@/state/presentationIdentity";

export type LauncherReceptionSelection = {
  messageId: string;
  snapshot: MessagePresentationSnapshot;
  label: string;
};

/** EIAH resolves reception and subsequent guidance from the same v1 snapshot, before rendering. */
export function resolveLauncherConversationOptions(params: {
  messageId: string;
  content?: string;
  snapshot?: MessagePresentationSnapshot | null;
  activeAgentId?: string;
  activeDomain?: string | null;
  proposalMode?: boolean;
  authenticated: boolean;
  accessContext?: LauncherAccessContext | null;
}) {
  const snapshot = params.snapshot;
  const contract = eiahReceptionContractV1;
  const options = contract.continuations.slice(0, contract.maxQuickReplies);
  if (!params.authenticated || normalizeAgentKey(params.activeAgentId ?? "EIAH") !== "eiah" ||
    (params.activeDomain ?? "core") !== "core" || params.proposalMode || snapshot?.snapshotVersion !== "v1" ||
    snapshot.compatibilityMode === "legacy_conservative" || snapshot.verticalContext || snapshot.governedRuntime ||
    snapshot.proposalDomain || snapshot.conversationStage || snapshot.verticalHandoff || snapshot.verticalActivation ||
    snapshot.verticalApprovalChat || snapshot.verticalAccessNotice || snapshot.frontDoorBilling || snapshot.frontDoorAccessCard ||
    snapshot.logisticaJourney || snapshot.logisticaPendingDecisions || snapshot.logisticaCase || snapshot.preDuimpCard ||
    snapshot.imobManagementCard || snapshot.imobHistoryCard || snapshot.agentSwitchRequest ||
    !Array.isArray(snapshot.quickReplies) || !snapshot.quickReplies.length ||
    snapshot.quickReplies.some(label => typeof label !== "string")) return null;
  if (params.messageId === "assistant-eiah-reception-v1") {
    if (snapshot.routeIntent !== "self_intro" || snapshot.renderVariant !== "self_intro" ||
      snapshot.quickReplySource !== "agent_contract" || snapshot.quickReplies.length !== options.length ||
      options.some((option, index) => snapshot.quickReplies[index] !== option.label)) return null;
    // Frozen P3.1 messages already contain this question: do not duplicate or rewrite history.
    const heading = params.content?.trim().endsWith(contract.question) ? null : contract.question;
    return { heading, ...contract.presentation, options: options.map(option => ({ ...option, interaction: "informational_turn" as const })) };
  }
  if (snapshot.routeIntent !== "help" || snapshot.renderVariant !== "simple_help" ||
    snapshot.eiahMode !== "help" || snapshot.showConfidence ||
    !["agent_contract", "backend_payload", "frontend_copy"].includes(snapshot.quickReplySource ?? "none")) return null;
  const guidance = snapshot.quickReplies.map(label => {
    const option = resolveEiahInformationalOption(label, params.accessContext);
    return option ? { ...option, interaction: "informational_turn" as const } :
      { label, intentId: "", knowledgeId: "", interaction: "fill_composer" as const };
  });
  if (!guidance.some(option => option.interaction === "informational_turn")) return null;
  return { heading: eiahGuidanceOptionsContractV1.heading, ...eiahGuidanceOptionsContractV1.presentation, options: guidance };

}

// Compatibility export: the same implementation, not another resolver.
export { resolveLauncherConversationOptions as resolveLauncherReceptionOptions };

export function resolveLauncherConversationOptionFailure() {
  return { content: eiahGuidanceOptionsContractV1.unavailable };
}

/** No provider, run, entitlement change or persistence: only a resolved informational presentation. */
export function resolveLauncherReception(params: {
  historyHydrated: boolean;
  messages: ReadonlyArray<{ id: string }>;
  authenticated: boolean;
  scope: { userId?: string; tenantId: string; workspaceId: string };
  identity?: PresentationIdentityV1;
  activeAgentId?: string;
  activeDomain?: string;
  topic?: string | null;
  domainHint?: string | null;
  entryHint?: string | null;
  localHour: number;
  agentProfile?: Agent | null;
}) {
  if (!params.historyHydrated || params.messages.length || !params.authenticated || !params.scope.userId ||
    !params.scope.tenantId || !params.scope.workspaceId || normalizeAgentKey(params.activeAgentId ?? "EIAH") !== "eiah") return null;
  if ((params.activeDomain ?? "core") !== "core" || params.topic === "proposal" || params.domainHint || params.entryHint) return null;
  if (params.identity?.version !== "eiah.user-presentation.v1" || !samePresentationScope(params.identity, params.scope)) return null;
  const contract = eiahReceptionContractV1;
  const displayLabel = (value?: string) => {
    const label = value?.normalize("NFC").trim().replace(/[\u0000-\u001f\u007f]/g, " ");
    if (!label || label.length > 160 || label.includes("@") ||
      [params.scope.userId, params.scope.tenantId, params.scope.workspaceId].includes(label) ||
      /^[a-f0-9]{8}-[a-f0-9-]{27,}$/i.test(label) || /^(?:usr|user|ten|tenant|workspace)[_:-]/i.test(label)) return null;
    return label.replace(/([\\`*_[\]{}<>!#|])/g, "\\$1");
  };
  const fullName = displayLabel(params.identity?.fullName);
  const candidate = fullName?.split(/\s+/)[0];
  const firstName = candidate && /^[\p{L}\p{M}][\p{L}\p{M}'’\-]{0,63}$/u.test(candidate) ? candidate : null;
  const organization = displayLabel(params.identity?.organizationName);
  const hour = params.localHour;
  const greeting = !Number.isInteger(hour) || hour < 0 || hour > 23 ? contract.greetings.neutral :
    hour >= contract.eveningFrom || hour < contract.morningFrom ? contract.greetings.evening :
    hour >= contract.afternoonFrom ? contract.greetings.afternoon : contract.greetings.morning;
  const content = [
    `${greeting}${firstName ? `, ${firstName}` : ""}! ${contract.welcome}`,
    contract.identity,
    ...(organization ? [`${contract.organizationPrefix} ${organization}.`] : []),
    contract.introduction,
  ].join("\n\n");
  const quickReplies = filterResolvedEiahQuickReplies(
    contract.continuations.slice(0, contract.maxQuickReplies).map((entry) => entry.label), params.scope,
  );
  const presentationSnapshot = createLauncherPresentationSnapshot({
    agentProfile: params.agentProfile ?? null, routeIntent: "self_intro", eiahMode: "help",
    renderVariant: "self_intro", isHelpCenterMode: true, proposalMode: false,
    attachmentIntake: resolveAttachmentIntake(params.agentProfile ?? null), resolvedQuickReplies: quickReplies,
  });
  return {
    id: "assistant-eiah-reception-v1", role: "assistant" as const, status: "done" as const, content,
    presentationSnapshot: { ...presentationSnapshot, quickReplySource: "agent_contract" as const },
  };
}
export {
  buildAgentOverviewReply,
} from "@/components/agents/agentPresentationResolver";
export {
  buildLauncherDecisionTelemetry,
  buildLauncherHelpdeskSessionPayload,
  buildLauncherPersistenceTelemetry,
  normalizeLauncherPersistedIntentResult,
} from "@/components/agents/chatDecisionTelemetry";
export {
  buildDeterministicHelpReply,
} from "@/components/agents/platformHelpResolver";
export {
  buildDeterministicImobReply,
} from "@/components/agents/imobContextResolver";

export type AgentParticipationSnapshot = NonNullable<Agent["participation"]>;

export type AgentParticipationRegistryEntry = {
  agent: Agent;
  participation: AgentParticipationSnapshot;
};

export type SpecialistAvailability = {
  agent: Agent | null;
  participation: AgentParticipationSnapshot | null;
  canBeSuggested: boolean;
  canReceiveHandoff: boolean;
};

export type LauncherRouteIntent = "proposal" | "imob" | "playbook" | "help" | "orchestrator";
export type EiahMode = "help" | "orchestrator" | "proposal";
export type HelpFallbackType = "clarify" | "blocked" | "not_found";
export type HelpResolutionType = "resolved" | HelpFallbackType;

export type ResolvedIntent = {
  intentId: string | null;
  confidence: number;
  scopeHint?:
    | "page"
    | "vertical"
    | "global"
    | "agent"
    | "workflow"
    | "governance"
    | "billing"
    | "productStrategy"
    | "fallback";
  needsClarification?: boolean;
};

export type ConversationState = {
  lastIntentId?: string;
  lastQuickReplies?: string[];
  lastRoute?: LauncherRouteIntent | "self_intro" | "capabilities_summary" | "legal_handoff";
  lastFallbackType?: HelpFallbackType;
};

export type ResolvedHelpSnapshot = {
  intent: ResolvedIntent;
  responseType: HelpResolutionType;
  content: string;
  quickReplies: string[];
};

export type EiahDecisionKind =
  | "initial_journey"
  | "self_intro"
  | "capabilities_summary"
  | "agent_explain"
  | "agent_signup_help"
  | "platform_self_explain"
  | "internal_technical_access"
  | "documentation_explain"
  | "hostile_input"
  | "imob_context_entry"
  | "legal_context_entry"
  | "legal_handoff"
  | "legal_data_collection"
  | "orchestrator_guidance"
  | "help_reply"
  | "imob_reply"
  | "playbook_reply"
  | "contextual_fallback"
  /** P3.2: pedido de execução sobre contrato sem vertical definida — esclarecimento, nunca execução. */
  | "contract_scope_clarification"
  | "needs_run";

export type EiahDecision = {
  kind: EiahDecisionKind;
  shouldCreateRun: boolean;
  content?: string;
  resolvedQuickReplies?: string[];
  conversationState?: ConversationState | null;
  journeyContext?: {
    frontDoorLabel: string;
    firstStepLabel: string;
  } | null;
  launcherRouteIntent: LauncherRouteIntent;
  presentationRouteIntent:
    | LauncherRouteIntent
    | "self_intro"
    | "capabilities_summary"
    | "legal_handoff";
  eiahMode: EiahMode;
  renderVariant: "simple_help" | "self_intro" | "handoff" | "guided_flow" | "proposal";
  persistIntent?: {
    intent: string;
    confidenceFloor?: number;
  };
};

export type SpecialistDecision = {
  kind: "self_intro" | "capabilities_summary" | "specialist_guidance" | "contextual_fallback" | "needs_run";
  shouldCreateRun: boolean;
  content?: string;
  presentationRouteIntent: LauncherRouteIntent | "self_intro" | "capabilities_summary";
  renderVariant: "simple_help" | "self_intro" | "guided_flow";
};

export type LauncherLocalDecision = {
  kind: string;
  shouldCreateRun: boolean;
  /** O adapter da vertical já apresentou o turno; não duplicar resposta nem criar run. */
  turnConsumed?: boolean;
  content?: string;
  resolvedQuickReplies?: string[];
  journeyContext?: {
    frontDoorLabel: string;
    firstStepLabel: string;
  } | null;
  launcherRouteIntent: LauncherRouteIntent;
  presentationRouteIntent:
    | LauncherRouteIntent
    | "self_intro"
    | "capabilities_summary"
    | "legal_handoff";
  eiahMode?: EiahMode | null;
  renderVariant: "simple_help" | "self_intro" | "handoff" | "guided_flow" | "proposal";
  proposalDomain?: ProposalDomain | null;
  conversationStage?: ConversationStage | null;
  proposalContextRecovered?: boolean;
  proposalContextLost?: boolean;
  proposalDomainMismatch?: boolean;
  persistIntent?: {
    intent: string;
    confidenceFloor?: number;
  };
  agentSwitchRequest?: MessagePresentationSnapshot["agentSwitchRequest"];
  conversationState?: ConversationState | null;
  /** Pedido de handoff para uma vertical, avaliado no servidor antes de exibir. */
  verticalHandoffRequest?: VerticalHandoffRequest;
  verticalHandoff?: ChatVerticalHandoffResult;
  verticalHandoffForwardInput?: string;
  verticalHandoffSessionSync?: "synced" | "failed";
  /** Ativação de vertical pela conversa: proposta, confirmação explícita ou cancelamento (ADR-010, etapa F). */
  verticalActivationRequest?: VerticalActivationRequest;
  verticalActivation?: VerticalActivationSnapshot;
  /** Decisão de liberação pelo administrador EIAH na conversa (ADR-011 §2.3). */
  verticalApprovalChatRequest?: VerticalApprovalChatRequest;
  verticalApprovalChat?: VerticalApprovalChatSnapshot;
  /** "Entendi" de um aviso da liberação EIAH na conversa (ADR-011 §2.4). */
  verticalAccessNoticeAck?: VerticalAccessNoticeAckRequest;
  verticalAccessNotice?: VerticalAccessNoticeSnapshot;
  /** Abre o cartão "Criar acesso" na conversa (ADR-011 §2.7). */
  frontDoorAccessCard?: boolean;
  /** Abre o cartão do Pré-DUIMP (modo shadow) na conversa; o acesso é decidido pelo servidor no próprio cartão. */
  preDuimpCard?: boolean;
  /** Abre o cartão "Gestão IMOB" (leitura e ações já existentes do IMOB) NA conversa; a API autoriza. */
  imobManagementCard?: boolean;
  /** Abre o cartão "Histórico IMOB" (chat IMOB persistido) NA conversa; a API autoriza. */
  imobHistoryCard?: boolean;
  /** Conta de billing e primeira mensalidade simulada antes do pedido de liberação (ADR-011 §2.8). */
  frontDoorBillingRequest?: FrontDoorBillingRequest;
  frontDoorBilling?: FrontDoorBillingSnapshot;
  /** Pergunta livre durante a escolha de plano: interpretada no contexto pelo runtime central (engine de intake), sem efeito. */
  frontDoorIntakeRequest?: FrontDoorIntakeRequest;
  /** P3.2: descoberta da atividade/objetivos pelo intake semântico (runtime central), resolvida pelo engine de descoberta. */
  frontDoorDiscoveryRequest?: FrontDoorDiscoveryRequestPayload<LauncherLocalDecision>;
  frontDoorDiscovery?: FrontDoorDiscoverySnapshot;
  /** Opção canônica do EIAH que abre a descoberta (pergunta o objetivo antes de listar páginas). */
  frontDoorDiscoveryOpening?: boolean;
};

export function fallbackHelpMarkdown() {
  return [
    "**Resumo**",
    "Não consegui montar uma resposta útil com clareza para esse pedido.",
    "",
    "Se quiser, você pode me pedir de um destes jeitos:",
    "- `como usar o IMOB`",
    "- `como criar um run`",
    "- `quais agentes posso usar`",
    "- `como funciona o billing`",
  ].join("\n");
}

export function resolveLauncherFallbackMarkdown() {
  return fallbackHelpMarkdown();
}

export function resolveQuickReplyUsed(params: {
  previousAssistantSnapshot?: MessagePresentationSnapshot | null;
  input: string;
}) {
  const normalizedInput = normalizeIntentText(params.input);
  if (!normalizedInput) return false;

  return Boolean(
    params.previousAssistantSnapshot?.quickReplies?.some(
      (reply) => normalizeIntentText(reply) === normalizedInput
    )
  );
}

export type LauncherAccessContext = {
  tenantId?: string | null;
  workspaceId?: string | null;
  roleProfile?: RoleProfile | null;
  activeDomain?: "core" | "imob" | "logistica" | null;
  installedProducts?: string[] | null;
  entitlements?: {
    REAL_ESTATE_CORE?: boolean;
    IMOB_INSTALLED?: boolean;
  } | null;
};

type ResolvedEiahJourneyContract = {
  roleProfile: NonNullable<LauncherAccessContext["roleProfile"]>;
  activeDomain: "core" | "imob" | "logistica";
  frontDoorSurface: string;
  frontDoorLabel: string;
  firstStepLabel: string;
  firstStepDescription: string;
  beginnerExplanation: string;
  prioritySurfaces: string[];
  secondarySurfaces: string[];
  initialQuickReplies: string[];
};

export type AttachmentIntakeResolution = {
  enabled: boolean;
  primaryActionLabel?: string;
  secondaryActionLabel?: string;
  helpText?: string;
  intakeModes?: Array<"upload_file" | "paste_text" | "structured_form">;
  analysisModes?: Array<
    | "full_review"
    | "partial_review"
    | "clause_review"
    | "risk_scan"
    | "missing_fields"
    | "evidence_validation"
    | "financial_check"
  >;
  acceptedKinds?: string[];
  acceptedMimeTypes?: string[];
  requiredMetadata?: string[];
  initialPrompts?: string[];
};

export type LegacyEnrichmentIntent = {
  intent: string;
  confidence: number;
  fallbackReason?: string;
};

export type LauncherIntentResultLike = {
  intent: string;
  confidence: number;
  fallbackReason?: string | null;
};

export type ConversationPersistenceTrigger =
  | "approval_required"
  | "critical_execution"
  | "delegation"
  | "provenance_required"
  | "final_summary"
  | "user_confirmed"
  | "manual_save";

export type ConversationPersistencePolicyInput = {
  mode: "ephemeral" | "durable";
  ttlMinutes: number;
  promoteOn: ConversationPersistenceTrigger[];
  persistSummary: boolean;
  persistShortTermMemory: boolean;
};

export function resolveAttachmentIntake(agentProfile: Agent | null): AttachmentIntakeResolution {
  const contract = agentProfile?.attachmentContract;
  if (!contract?.acceptsAttachments) {
    return { enabled: false };
  }

  const displayName = getAgentDisplayName(agentProfile);
  const isLegal = contract.acceptedAttachmentKinds.includes("contract") || displayName.toLowerCase().includes("jur");
  const isEvidence = contract.acceptedAttachmentKinds.includes("evidence") || contract.acceptedAttachmentKinds.includes("receipt");
  const isFinancial =
    contract.acceptedAttachmentKinds.includes("invoice") || contract.acceptedAttachmentKinds.includes("spreadsheet");

  const primaryActionLabel = isLegal
    ? "Anexar contrato"
    : isEvidence
    ? "Anexar evidência"
    : isFinancial
    ? "Anexar documento"
    : "Anexar arquivo";
  const secondaryActionLabel = isLegal
    ? "Colar cláusula"
    : isEvidence
    ? "Colar link de verificação"
    : isFinancial
    ? "Colar trecho"
    : "Colar texto";

  return {
    enabled: true,
    primaryActionLabel,
    secondaryActionLabel,
    helpText: contract.uploadHelpText ?? `Envie um arquivo ou cole um trecho para ${displayName} analisar.`,
    intakeModes: contract.intakeModes,
    analysisModes: contract.analysisModes,
    acceptedKinds: contract.acceptedAttachmentKinds,
    acceptedMimeTypes: contract.acceptedMimeTypes,
    requiredMetadata: contract.requiredMetadata,
    initialPrompts: contract.initialPrompts,
  };
}

function formatLegacyContractValue(value: string | null | undefined) {
  if (!value) return "—";
  return value.replace(/_/g, " ");
}

function buildLegacyConfidenceBlock(params: {
  agentProfile: Agent | null;
  intentResult: LegacyEnrichmentIntent;
  runId?: string | null;
}) {
  const confidenceBehavior = params.agentProfile?.cognitiveProfile?.confidenceBehavior ?? "implicit";
  if (confidenceBehavior === "implicit") return "";
  const trustSignals = params.agentProfile?.uxContract?.trustSignals ?? [];
  const provenancePolicy = params.agentProfile?.knowledgePolicy?.provenancePolicy ?? "none";
  const confidencePct = Math.round((params.intentResult.confidence ?? 0) * 100);
  const lines: string[] = [];
  if (confidenceBehavior === "explicit" || confidenceBehavior === "gated") {
    lines.push(`Confiança de interpretação: ${confidencePct}%`);
  }
  if (provenancePolicy !== "none") {
    lines.push(`Proveniência: ${formatLegacyContractValue(provenancePolicy)}`);
  }
  if (params.runId) {
    lines.push(`Run: ${params.runId}`);
  }
  if (trustSignals.length > 0) {
    lines.push(`Sinais: ${trustSignals.slice(0, 3).join(", ")}`);
  }
  if (lines.length === 0) return "";
  return `\n\n**Confiança e sinais**\n${lines.map((line) => `- ${line}`).join("\n")}`;
}

function shouldAppendLegacyMetaBlock(params: {
  content: string;
  routeIntent: "proposal" | "imob" | "playbook" | "help" | "orchestrator";
  runId?: string | null;
  kind: "cta" | "confidence";
}) {
  const content = params.content.trim();
  const isSimpleHelpReply =
    (params.routeIntent === "help" || params.routeIntent === "playbook" || params.routeIntent === "imob") &&
    !params.runId;

  if (params.kind === "confidence" && isSimpleHelpReply) {
    return false;
  }

  if (params.kind === "cta" && isSimpleHelpReply) {
    if (/(se quiser|me diga|eu posso|posso te ajudar|eu te mostro)/i.test(content)) {
      return false;
    }
  }

  return true;
}

function buildLegacyCtaBlock(agentProfile: Agent | null, routeIntent: "proposal" | "imob" | "playbook" | "help" | "orchestrator") {
  const defaultCta = agentProfile?.uxContract?.defaultCTA?.trim();
  if (!defaultCta) return "";
  const title =
    routeIntent === "proposal"
      ? "Próximo passo recomendado"
      : routeIntent === "help"
      ? "Próximo passo"
      : routeIntent === "orchestrator"
      ? "Próxima decisão"
      : "Ação recomendada";
  return `\n\n**${title}**\n${defaultCta}`;
}

export function enrichLegacyAssistantContent(params: {
  content: string;
  agentProfile: Agent | null;
  routeIntent: "proposal" | "imob" | "playbook" | "help" | "orchestrator" | null;
  intentResult: LegacyEnrichmentIntent;
  runId?: string | null;
  presentationSnapshot?: {
    maxCognitiveLoad?: string;
    responseShape?: string;
  } | null;
}) {
  const routeIntent = params.routeIntent ?? "help";
  const base = params.content.trim();
  if (!base) return base;
  const maxLoad = params.presentationSnapshot?.maxCognitiveLoad ?? params.agentProfile?.uxContract?.maxCognitiveLoad ?? "medium";
  const responseShape = params.presentationSnapshot?.responseShape ?? params.agentProfile?.uxContract?.responseShape ?? "brief_answer";
  let next = base;

  const isGuardianAgent =
    normalizeAgentKey(params.agentProfile?.id ?? "") === "guardian" ||
    normalizeIntentText(params.agentProfile?.name ?? "").includes("guardian");
  if (isGuardianAgent && /knowledge_policy\.blocked:\s*knowledge_required_source_missing/i.test(next)) {
    next =
      params.agentProfile?.chatCopy?.blockedMessages?.missingRequiredSource?.trim() ||
      "Não consegui validar isso com segurança porque faltam evidências obrigatórias, como comprovante, link de verificação ou trilha de integridade.";
  }

  if (maxLoad === "low" && responseShape === "alert_card") {
    const compact = base
      .split(/\n{2,}/)
      .map((block) => block.trim())
      .filter(Boolean)
      .slice(0, 3)
      .join("\n\n");
    next = compact || base;
  }

  if (params.presentationSnapshot) {
    return next.trim();
  }

  if (
    shouldAppendLegacyMetaBlock({
      content: next,
      routeIntent,
      runId: params.runId,
      kind: "cta",
    }) &&
    !/^\*\*Pr[oó]ximo passo/i.test(next) &&
    !/\n\*\*Pr[oó]ximo passo/i.test(next)
  ) {
    next += buildLegacyCtaBlock(params.agentProfile, routeIntent);
  }
  if (
    shouldAppendLegacyMetaBlock({
      content: next,
      routeIntent,
      runId: params.runId,
      kind: "confidence",
    }) &&
    !/\*\*Confiança e sinais\*\*/i.test(next)
  ) {
    next += buildLegacyConfidenceBlock({
      agentProfile: params.agentProfile,
      intentResult: params.intentResult,
      runId: params.runId,
    });
  }
  return next.trim();
}

// PR-8L — movidas 1:1 de ChatAgentLauncher.tsx: formatação/normalização de
// conteúdo do assistente pertence ao engine, não ao launcher (render-only).
export function sanitizeAssistantContent(content: string) {
  return content
    .replace(/\"run_id\"\s*:\s*\"[^\"]+\"/gi, "\"run_id\":\"[redacted]\"")
    .replace(/\"trace_id\"\s*:\s*\"[^\"]+\"/gi, "\"trace_id\":\"[redacted]\"")
    .replace(/\"tx_id\"\s*:\s*\"[^\"]+\"/gi, "\"tx_id\":\"[redacted]\"")
    .replace(/\"policy_version\"\s*:\s*\"[^\"]+\"/gi, "\"policy_version\":\"[redacted]\"")
    .replace(/\brun_id:\s*[^\s,]+/gi, "run_id:[redacted]")
    .replace(/\btrace_id:\s*[^\s,]+/gi, "trace_id:[redacted]")
    .replace(/\btx_id:\s*[^\s,]+/gi, "tx_id:[redacted]")
    .replace(/\bpolicy_version:\s*[^\s,]+/gi, "policy_version:[redacted]");
}

export type HelpStructuredResponse = {
  mode: "help";
  summary: string;
  steps?: string[];
  sources: string[];
};

export type ProposalStructuredResponse = {
  mode: "proposal";
  scenario: string;
  recommended_plan: "solo" | "starter" | "growth" | "scale" | "enterprise";
  estimated_cost: string;
  next_step: string;
};

export function tryParseJsonObject(content: string): Record<string, unknown> | null {
  const trimmed = content.trim();
  if (!trimmed) return null;
  const match = trimmed.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    const parsed = JSON.parse(match[0]);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function isHelpStructuredResponse(input: Record<string, unknown>): input is HelpStructuredResponse {
  return (
    input.mode === "help" &&
    typeof input.summary === "string" &&
    (input.steps === undefined || (Array.isArray(input.steps) && input.steps.every((v) => typeof v === "string"))) &&
    Array.isArray(input.sources) &&
    input.sources.every((v) => typeof v === "string")
  );
}

export function isProposalStructuredResponse(input: Record<string, unknown>): input is ProposalStructuredResponse {
  const plan = input.recommended_plan;
  return (
    input.mode === "proposal" &&
    typeof input.scenario === "string" &&
    (plan === "solo" || plan === "starter" || plan === "growth" || plan === "scale" || plan === "enterprise") &&
    typeof input.estimated_cost === "string" &&
    typeof input.next_step === "string"
  );
}

export function toMarkdownFromStructuredResponse(
  raw: string,
  modeHint: IntentResult["intent"] | null
): { content: string; rejected: boolean; fallbackUsed: boolean } {
  const divider = "\n---\n";
  if (raw.includes(divider)) {
    const humanPart = raw.split(divider).slice(1).join(divider).trim();
    if (humanPart) {
      return { content: humanPart, rejected: false, fallbackUsed: false };
    }
  }
  const parsed = tryParseJsonObject(raw);
  if (!parsed) return { content: raw, rejected: false, fallbackUsed: false };

  if (modeHint === "help" || modeHint === "product_explain" || modeHint === "unknown") {
    if (isHelpStructuredResponse(parsed)) {
      const steps =
        parsed.steps && parsed.steps.length > 0
          ? `\n\n**Como fazer**\n${parsed.steps.map((step) => `- ${step}`).join("\n")}`
          : "";
      const sources =
        parsed.sources.length > 0
          ? `\n\n**Base usada**\n${parsed.sources
              .slice(0, 2)
              .map((source) => `- ${source}`)
              .join("\n")}`
          : "";
      return {
        content: `**Resumo**\n${parsed.summary}${steps}${sources}`,
        rejected: false,
        fallbackUsed: false,
      };
    }
    return { content: resolveLauncherFallbackMarkdown(), rejected: true, fallbackUsed: true };
  }

  if (modeHint === "proposal") {
    if (isProposalStructuredResponse(parsed)) {
      return {
        content: [
          `**Cenario**\n${parsed.scenario}`,
          `**Plano recomendado**\n${parsed.recommended_plan}`,
          `**Estimativa**\n${parsed.estimated_cost}`,
          `**Proximo passo**\n${parsed.next_step}`,
        ].join("\n\n"),
        rejected: false,
        fallbackUsed: false,
      };
    }
    return { content: resolveLauncherFallbackMarkdown(), rejected: true, fallbackUsed: true };
  }

  return { content: raw, rejected: false, fallbackUsed: false };
}

export function buildLegacyMarkdownFromStructuredContent(params: {
  docMarkdown: string;
  recs: ExtractedRec[];
}) {
  const text = params.docMarkdown?.trim() ?? "";
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const paragraph =
    lines.find(
      (line) =>
        line.length > 0 &&
        !line.startsWith("#") &&
        !line.startsWith("-") &&
        !line.startsWith("•") &&
        !/^\d+\./.test(line)
    ) ??
    params.recs[0]?.rationale ??
    params.recs[0]?.tatica ??
    "";

  const bullets = lines
    .filter((line) => line.startsWith("- ") || line.startsWith("• "))
    .map((line) => line.replace(/^[-•]\s*/, ""))
    .slice(0, 4);

  const nextStepsRaw = params.recs[0]?.proximos_passos ?? "";
  const nextStepsFromText = lines.find((line) => line.toLowerCase().includes("próximos passos"));
  const nextStepsSource =
    typeof nextStepsRaw === "string" && nextStepsRaw.trim()
      ? nextStepsRaw
      : nextStepsFromText ?? "";

  const nextSteps = nextStepsSource
    ? nextStepsSource
        .split(/\d+\.\s+|;\s+/)
        .map((step) => step.trim())
        .filter(Boolean)
        .slice(0, 4)
    : [];

  const bulletsBlock =
    bullets.length > 0 ? `\n\n**Pontos-chave**\n${bullets.map((bullet) => `- ${bullet}`).join("\n")}` : "";
  const nextStepsBlock =
    nextSteps.length > 0 ? `\n\n**Próximos passos**\n${nextSteps.map((step) => `- ${step}`).join("\n")}` : "";

  return `${paragraph || "Resposta disponivel sem resumo estruturado."}${bulletsBlock}${nextStepsBlock}`;
}

export function buildRenderableAssistantMarkdown(params: {
  messageContent: string;
  docMarkdown: string;
  technicalRaw: string;
  recs: ExtractedRec[];
  isHelpCenterMode: boolean;
  agentProfile: Agent | null;
  routeIntent: "proposal" | "imob" | "playbook" | "help" | "orchestrator";
  intentResult: LegacyEnrichmentIntent;
  runId?: string | null;
  presentationSnapshot?: MessagePresentationSnapshot | null;
}) {
  const content = params.isHelpCenterMode
    ? (params.docMarkdown ?? "").trim() ||
      sanitizeAssistantContent(params.messageContent).trim() ||
      params.technicalRaw.trim() ||
      "Ainda não encontrei conteúdo documental para essa pergunta."
    : buildLegacyMarkdownFromStructuredContent({
        docMarkdown: params.docMarkdown ?? "",
        recs: params.recs,
      });

  return enrichLegacyAssistantContent({
    content,
    agentProfile: params.agentProfile,
    routeIntent: params.routeIntent,
    intentResult: params.intentResult,
    runId: params.runId,
    presentationSnapshot: params.presentationSnapshot,
  });
}

function isPlaybookQuestion(input: string) {
  const normalized = normalizeIntentText(input);
  const patterns = [
    "central de ajuda",
    "roteiros principais",
    "diretrizes criticas",
    "diretrizes",
    "checklist",
    "playbook",
    "modo help",
    "modo proposal",
    "solicitar proposta",
    "pagina runs",
    "pagina agentes",
    "pagina billing",
    "pagina marketplace",
    "pagina imob",
    "pagina self-service",
    "pagina perfil",
    "comandos do chat",
  ];
  return patterns.some((pattern) => normalized.includes(pattern));
}

function isAppShortcutInput(input: string) {
  const normalized = normalizeIntentText(input);
  return normalized.includes("/app/") || normalized.includes("/api/");
}

export function resolveConversationVerticalContext(
  input: string
): { vertical: "IMOB"; stage?: ImobJourneyStage; faq?: ImobFaqSeed } | { vertical: "LEGAL"; stage?: LegalJourneyStage } | null {
  return resolveImobVerticalContext(input) ?? resolveLegalVerticalContext(input);
}

function resolveVerticalContext(input: string) {
  return resolveConversationVerticalContext(input);
}

function hasImobVerticalAccess(accessContext?: LauncherAccessContext | null) {
  if (!accessContext?.tenantId || !accessContext?.workspaceId) return false;
  return accessContext.entitlements?.REAL_ESTATE_CORE === true;
}

function classifyTutorHelpResponseType(intentId: string): HelpResolutionType {
  if (intentId === "platform_overview_fallback") return "not_found";
  if (intentId === "policy_clarify") return "clarify";
  if (intentId.startsWith("policy_blocked_")) return "blocked";
  return "resolved";
}

function buildResolvedHelpSnapshot(params: {
  tutorReply: {
    intentId: string;
    content: string;
    quickReplies: string[];
  };
  hasExactIntentPriority: boolean;
  accessContext?: LauncherAccessContext | null;
  scopeHint?:
    | "page"
    | "vertical"
    | "global"
    | "agent"
    | "workflow"
    | "governance"
    | "billing"
    | "productStrategy"
    | "fallback";
}): ResolvedHelpSnapshot {
  const responseType = classifyTutorHelpResponseType(params.tutorReply.intentId);
  return {
    intent: {
      intentId: params.tutorReply.intentId === "platform_overview_fallback" ? null : params.tutorReply.intentId,
      confidence: params.hasExactIntentPriority ? 1 : responseType === "resolved" ? 0.82 : 0.7,
      scopeHint: params.scopeHint ?? "global",
      needsClarification: responseType === "clarify",
    },
    responseType,
    content: params.tutorReply.content,
    quickReplies: filterResolvedEiahQuickReplies(params.tutorReply.quickReplies, params.accessContext),
  };
}

function buildHelpConversationState(snapshot: ResolvedHelpSnapshot): ConversationState {
  return {
    lastIntentId: snapshot.intent.intentId ?? undefined,
    lastQuickReplies: snapshot.quickReplies,
    lastRoute: "help",
    lastFallbackType: snapshot.responseType === "resolved" ? undefined : snapshot.responseType,
  };
}

function canResolveEiahQuickReplyLabel(label: string, accessContext?: LauncherAccessContext | null) {
  const normalized = label.trim();
  if (!normalized) return false;

  const registrySnapshot = resolveHelpDictionarySnapshot({
    input: normalized,
    accessContext,
    routeIntent: "help",
    includeFallback: false,
  });
  if (registrySnapshot && registrySnapshot.responseType !== "not_found") {
    return true;
  }

  const tutorReply = resolveEiahTutorContractResponse({
    input: normalized,
    accessContext,
  });
  if (tutorReply && tutorReply.intentId !== "platform_overview_fallback") {
    return true;
  }

  return buildDeterministicHelpReply(normalized) != null;
}

function filterResolvedEiahQuickReplies(quickReplies: string[], accessContext?: LauncherAccessContext | null) {
  return quickReplies
    .map((label) => label.trim())
    .filter(Boolean)
    .filter((label, index, array) => array.indexOf(label) === index)
    .filter((label) => canResolveEiahQuickReplyLabel(label, accessContext))
    .slice(0, 3);
}

function buildResolvedHelpDecision(params: {
  snapshot: ResolvedHelpSnapshot;
  confidenceFloor?: number;
}): EiahDecision {
  return {
    kind: "help_reply",
    shouldCreateRun: false,
    content: params.snapshot.content,
    resolvedQuickReplies: params.snapshot.quickReplies,
    conversationState: buildHelpConversationState(params.snapshot),
    launcherRouteIntent: "help",
    presentationRouteIntent: "help",
    eiahMode: "help",
    renderVariant: "simple_help",
    persistIntent: {
      intent: params.snapshot.intent.intentId ?? "product_explain",
      confidenceFloor: params.confidenceFloor ?? params.snapshot.intent.confidence,
    },
  };
}

function resolveEiahPriorityHelpDecision(params: {
  input: string;
  routeIntent: LauncherRouteIntent;
  accessContext?: LauncherAccessContext | null;
}): EiahDecision | null {
  if (isPlatformSelfExplainQuestion(params.input)) {
    return null;
  }

  const tutorReply = resolveEiahTutorContractResponse({
    input: params.input,
    accessContext: params.accessContext,
  });
  const hasExplicitTutorIntentPriority = Boolean(
    tutorReply &&
      tutorReply.intentId !== "platform_overview_fallback" &&
      !tutorReply.intentId.startsWith("policy_") &&
      hasExactEiahTutorIntentMatch(params.input)
  );
  if (hasExplicitTutorIntentPriority && tutorReply) {
    return buildResolvedHelpDecision({
      snapshot: buildResolvedHelpSnapshot({
        tutorReply,
        hasExactIntentPriority: true,
        accessContext: params.accessContext,
        scopeHint: "global",
      }),
    });
  }

  const registrySnapshot = resolveHelpDictionarySnapshot({
    input: params.input,
    routeIntent: params.routeIntent,
    accessContext: params.accessContext,
    includeFallback: false,
  });
  if (registrySnapshot && !(params.routeIntent === "imob" && registrySnapshot.intent.scopeHint === "vertical")) {
    return buildResolvedHelpDecision({
      snapshot: {
        ...registrySnapshot,
        quickReplies: filterResolvedEiahQuickReplies(registrySnapshot.quickReplies, params.accessContext),
      },
      confidenceFloor: registrySnapshot.intent.confidence,
    });
  }

  const directHelp = params.routeIntent === "help" ? buildDeterministicHelpReply(params.input) : null;
  if (directHelp) {
    return buildResolvedHelpDecision({
      snapshot: buildResolvedHelpSnapshot({
        tutorReply: {
          intentId: "deterministic_help",
          content: directHelp,
          quickReplies: [],
        },
        hasExactIntentPriority: false,
        accessContext: params.accessContext,
        scopeHint: "page",
      }),
      confidenceFloor: 0.78,
    });
  }

  const imobKnowledgeSearchIntent = resolveImobKnowledgeSearchIntent(params.input);
  const imobSurfaceDecision =
    params.routeIntent === "imob"
      ? resolveImobLauncherSurfaceDecision({
          input: params.input,
          hasAccess: hasImobVerticalAccess(params.accessContext),
          hasKnowledgeSearchIntent: Boolean(imobKnowledgeSearchIntent),
          isContextEntryQuestion: isImobContextEntryQuestion(params.input),
        })
      : imobKnowledgeSearchIntent
        ? resolveImobLauncherSurfaceDecision({
            input: params.input,
            hasAccess: hasImobVerticalAccess(params.accessContext),
            hasKnowledgeSearchIntent: true,
            isContextEntryQuestion: false,
          })
        // P3.2: pedido jurídico explícito não é capturado pelo sinal de palavra da jornada IMOB (mesma precedência da rota).
        : isImobContextEntryQuestion(params.input)
            && !(params.routeIntent === "orchestrator" && (isLegalRoutingQuestion(params.input, true) || isContractOnlyImobSignal(params.input)))
          ? resolveImobLauncherSurfaceDecision({
              input: params.input,
              hasAccess: hasImobVerticalAccess(params.accessContext),
              hasKnowledgeSearchIntent: false,
              isContextEntryQuestion: true,
            })
          : null;

  if (imobSurfaceDecision) {
    return imobSurfaceDecision;
  }

  const shouldUseGlobalTutor =
    params.routeIntent === "help" ||
    (params.routeIntent === "imob" && shouldDeferGenericPlatformQuestionFromImob(params.input)) ||
    hasExplicitTutorIntentPriority;

  if (shouldUseGlobalTutor && tutorReply && tutorReply.intentId !== "platform_overview_fallback") {
    return buildResolvedHelpDecision({
      snapshot: buildResolvedHelpSnapshot({
        tutorReply,
        hasExactIntentPriority: hasExplicitTutorIntentPriority,
        accessContext: params.accessContext,
        scopeHint: "global",
      }),
    });
  }

  const fallbackRegistrySnapshot = resolveHelpDictionarySnapshot({
    input: params.input,
    routeIntent: params.routeIntent,
    accessContext: params.accessContext,
    includeFallback: params.routeIntent === "help",
  });
  if (fallbackRegistrySnapshot && fallbackRegistrySnapshot.responseType !== "not_found") {
    return buildResolvedHelpDecision({
      snapshot: {
        ...fallbackRegistrySnapshot,
        quickReplies: filterResolvedEiahQuickReplies(fallbackRegistrySnapshot.quickReplies, params.accessContext),
      },
      confidenceFloor: fallbackRegistrySnapshot.intent.confidence,
    });
  }

  return null;
}

function normalizeAgentKey(value: string) {
  return value.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
}

function normalizeIntentText(value: string) {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function parsePtBrNumber(raw: string): number | null {
  const compact = raw.toLowerCase().replace(/\s+/g, "");
  const multiplier = compact.endsWith("k")
    ? 1_000
    : compact.endsWith("m")
    ? 1_000_000
    : compact.endsWith("mil")
    ? 1_000
    : 1;
  const normalized = compact.replace(/[km]|mil$/g, "").replace(/[^\d.,]/g, "").replace(/\./g, "").replace(",", ".");
  const value = Number.parseFloat(normalized);
  return Number.isFinite(value) ? value * multiplier : null;
}

function extractProposalInputs(input: string): { users: number | null; runs: number | null } {
  const normalized = normalizeIntentText(input);
  let users: number | null = null;
  let runs: number | null = null;

  const userMatch = normalized.match(/(\d[\d\.,k]*|\d+\s*mil)\s*(usuarios|usuario|users|user|pessoas|equipe)\b/);
  if (userMatch?.[1]) users = parsePtBrNumber(userMatch[1]);

  const runsMatch = normalized.match(/(\d[\d\.,k]*|\d+\s*mil)\s*(runs|run|execucoes|execucoes\/mes|runs\/mes|runs\/m[eê]s)\b/);
  if (runsMatch?.[1]) runs = parsePtBrNumber(runsMatch[1]);

  return {
    users: users !== null ? Math.max(0, Math.round(users)) : null,
    runs: runs !== null ? Math.max(0, Math.round(runs)) : null,
  };
}

function isLegalSpecialistAgent(agentProfile: Agent | null) {
  const normalizedId = normalizeAgentKey(agentProfile?.id ?? "");
  const normalizedName = normalizeAgentKey(agentProfile?.name ?? "");
  return normalizedId === "j360" || normalizedName.includes("juridico");
}

function centsToBrl(cents: number) {
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(cents / 100);
}


function getAgentDisplayName(agent: Agent | null | undefined) {
  if (!agent) return "Agente";
  const normalizedId = normalizeAgentKey(agent.id ?? "");
  const normalizedName = normalizeAgentKey(agent.name ?? "");
  if (normalizedId === "eiah" || normalizedName === "eiahcore") return "EIAH";
  return agent.name?.trim() || agent.id?.trim() || "Agente";
}

function isPresentationQuestion(input: string) {
  const normalized = normalizeIntentText(input);
  const signals = [
    "explique voce",
    "o que voce faz",
    "o que vc faz",
    "quem e voce",
    "se apresente",
    "explique suas capacidades",
    "explique suas funcoes",
  ];
  return signals.some((signal) => normalized.includes(signal));
}

// PR-8I: participation ausente = governanca ausente = fail-closed. Nenhum
// fallback permissivo aqui — a ausencia de agent.participation nunca deve
// implicar sugestao ou handoff. canSuggestAgent/canHandoffToAgent ja tratam
// `null` como nao elegivel.
export function getAgentParticipation(agent: Agent | null | undefined): AgentParticipationSnapshot | null {
  if (!agent) return null;
  return agent.participation ?? null;
}

export function resolveAgentParticipation(
  agents: Agent[],
  hints: string[] | string,
): AgentParticipationSnapshot | null {
  const registry = buildAgentParticipationRegistry(agents);
  const normalizedHints = Array.isArray(hints) ? hints : [hints];

  for (const hint of normalizedHints) {
    const entry = registry.get(normalizeAgentKey(hint));
    if (!entry) continue;
    return entry.participation;
  }

  return null;
}

export function canSuggestAgent(agent: Agent | null | undefined) {
  const participation = getAgentParticipation(agent);
  if (!participation) return false;
  return participation.visibility === "visible" && participation.canBeSuggested && participation.status === "active";
}

export function canHandoffToAgent(agent: Agent | null | undefined) {
  const participation = getAgentParticipation(agent);
  if (!participation) return false;
  return participation.visibility === "visible" && participation.canReceiveHandoff && participation.status === "active";
}

export function buildAgentParticipationRegistry(agents: Agent[]) {
  const registry = new Map<string, AgentParticipationRegistryEntry>();

  for (const agent of agents) {
    const participation = getAgentParticipation(agent);
    if (!participation) continue;
    const keys = new Set<string>([
      normalizeAgentKey(agent.id ?? ""),
      normalizeAgentKey(agent.name ?? ""),
      normalizeAgentKey(participation.agentId ?? ""),
    ]);
    for (const key of keys) {
      if (!key) continue;
      registry.set(key, { agent, participation });
    }
  }

  return registry;
}

export function resolveSpecialistAvailability(agents: Agent[], hints: string[]): SpecialistAvailability {
  const registry = buildAgentParticipationRegistry(agents);
  for (const hint of hints) {
    const entry = registry.get(normalizeAgentKey(hint));
    if (!entry) continue;
    return {
      agent: entry.agent,
      participation: entry.participation,
      canBeSuggested: canSuggestAgent(entry.agent),
      canReceiveHandoff: canHandoffToAgent(entry.agent),
    };
  }

  return {
    agent: null,
    participation: null,
    canBeSuggested: false,
    canReceiveHandoff: false,
  };
}

export function isEiahCapabilitiesQuestion(input: string) {
  const normalized = normalizeIntentText(input);
  const signals = [
    "o que o eiah pode fazer por mim",
    "o que o eiah oferece",
    "como o eiah pode me ajudar",
    "como voce pode me ajudar",
    "como vc pode me ajudar",
    "qual agente devo usar",
    "qual especialista devo usar",
  ];
  return signals.some((signal) => normalized.includes(signal));
}

function isDirectAnswerFriendlyQuestion(input: string) {
  const normalized = normalizeIntentText(input);
  const starters = ["como ", "o que ", "quais ", "qual ", "mostre ", "me mostre ", "explique "];
  const topicalSignals = ["exemplo", "exemplo pratico", "riscos comuns", "riscos", "proximos passos", "como comecar"];
  return (
    starters.some((starter) => normalized.startsWith(starter)) ||
    topicalSignals.some((signal) => normalized.includes(signal))
  );
}

/** Entrada jurídica transversal existente (informativa; sem run). */
function buildLegalContextEntryDecision(input: string, catalogAgents: Agent[]): EiahDecision {
  const legal = resolveSpecialistAvailability(catalogAgents, ["j360", "j_360", "juridico", "jurídico"]);
  return {
    kind: "legal_context_entry",
    shouldCreateRun: false,
    content: buildLegalContextEntryReply({ legalAgent: legal.agent, isAvailable: legal.canReceiveHandoff, input }),
    launcherRouteIntent: "help",
    presentationRouteIntent: "legal_handoff",
    eiahMode: "help",
    renderVariant: "simple_help",
    persistIntent: { intent: "product_explain", confidenceFloor: 0.74 },
  };
}

/**
 * P3.2 — Continuidade do pedido sobre contrato sem vertical explícita na mensagem atual.
 * Precedência: (1) intenção explícita atual — já resolvida pela rota; (2) contexto recente da conversa (turno anterior na
 * entrada jurídica ou em IMOB); (3) domínio ativo do workspace. O contexto jurídico recente prevalece sobre o domínio IMOB.
 * Sem contexto, ou se o reencaminhamento não produzir resposta informativa, mantém o esclarecimento. Nunca cria run.
 */
export function resolveContractContextContinuity(params: {
  previousRoute: string | null | undefined;
  activeDomain: string | null | undefined;
}): "legal" | "imob" | null {
  if (params.previousRoute === "legal_handoff") return "legal";
  if (params.previousRoute === "imob") return "imob";
  if (params.activeDomain === "imob") return "imob";
  return null;
}

/**
 * P3.2: "contrato" sozinho não determina a vertical. O sinal IMOB conta como contrato imobiliário só quando, sem as palavras
 * de contrato, a própria vertical IMOB ainda reconhece a mensagem (seus demais sinais: locação, compra, imóvel, IMOB etc.).
 * Nenhuma lista nova: reutiliza os resolvers da vertical sobre o texto sem "contrat…".
 */
export function isContractOnlyImobSignal(input: string) {
  if (!isImobContextEntryQuestion(input) || isImobGuideQuestion(input)) return false;
  const withoutContract = normalizeIntentText(input).replace(/\bcontrat\w*/g, " ").replace(/\s+/g, " ").trim();
  if (withoutContract === normalizeIntentText(input)) return false;
  return !isImobContextEntryQuestion(withoutContract) && !isImobGuideQuestion(withoutContract);
}

/** Pedido de execução sobre contrato sem contexto de vertical: exige esclarecimento antes de qualquer execução. */
export function isContractExecutionWithoutVertical(input: string) {
  return isContractOnlyImobSignal(input) && isExplicitExecutionRequest(input) && !isLegalRoutingQuestion(input, true);
}

export function detectLauncherRouteIntent(input: string, proposalMode: boolean): LauncherRouteIntent {
  if (proposalMode) return "proposal";
  const normalized = normalizeIntentText(input);
  if (isAppShortcutInput(input)) return "help";
  if (resolveImobKnowledgeSearchIntent(input)) return "imob";
  const strongProposalSignals = [
    "proposta",
    "plano",
    "preco",
    "preço",
    "valor",
    "custo",
    "quanto vou pagar",
    "quanto custa",
    "mensalidade",
    "orcamento",
    "orçamento",
    "comercial",
  ];
  const secondaryProposalSignals = [
    "usuarios",
    "usuario",
    "pessoas",
    "equipe",
    "runs",
    "run",
    "implantacao",
    "implantar",
    "trial",
    "demonstracao",
    "demonstração",
  ];
  const helpOperationalSignals = [
    "status",
    "tempo real",
    "simular",
    "rodar agora",
    "como criar run",
    "como criar um run",
    "pagina",
    "página",
    "endpoints",
    "api",
    "como funciona imob",
  ];
  const hasStrongProposal = strongProposalSignals.some((signal) => normalized.includes(signal));
  const hasSecondaryProposal = secondaryProposalSignals.some((signal) => normalized.includes(signal));
  const hasOperationalHelp = helpOperationalSignals.some((signal) => normalized.includes(signal));
  if (hasStrongProposal || (hasSecondaryProposal && !hasOperationalHelp)) return "proposal";
  // P3.2: pedido jurídico EXPLÍCITO (pedir ajuda/especialista/parecer jurídico) precede o sinal de palavra da jornada IMOB
  // ("contrato"), que antes capturava o handoff jurídico. A vertical IMOB continua podendo reivindicar o turno pelo P11.
  if (!isImobGuideQuestion(input) && isLegalRoutingQuestion(input, true)) return "orchestrator";
  // Contrato sem outro sinal imobiliário: não é a jornada IMOB; segue a recepção transversal (jurídico, execução governada ou descoberta).
  if (isContractOnlyImobSignal(input)) return "orchestrator";
  if (shouldRouteToImob(input)) return "imob";
  if (isPlaybookQuestion(input)) return "playbook";
  if (isLegalRoutingQuestion(input)) return "orchestrator";
  if (
    normalized.includes("analisar") ||
    normalized.includes("analise") ||
    normalized.includes("orquestrar") ||
    normalized.includes("delegar") ||
    normalized.includes("executar") ||
    normalized.includes("auditar") ||
    // P3.2: o imperativo explícito ("execute…", "rode…") é o mesmo pedido de execução já reconhecido no infinitivo.
    // Pedir não autoriza: a execução segue a governança existente (política do servidor, confirmação quando exigida).
    isExplicitExecutionRequest(input)
  ) {
    return "orchestrator";
  }
  return "help";
}

export function buildEiahQuickReplies(params: {
  routeIntent: LauncherRouteIntent | "legal_handoff";
  proposalMode: boolean;
  sourceInput?: string | null;
  proposalDomain?: MessagePresentationSnapshot["proposalDomain"];
  conversationStage?: MessagePresentationSnapshot["conversationStage"];
}) {
  if (params.proposalMode || params.routeIntent === "proposal") {
    return buildProposalQuickReplies({
      proposalDomain: params.proposalDomain ?? "saas",
      conversationStage: params.conversationStage,
    });
  }

  if (params.routeIntent === "orchestrator") {
    return resolveEiahTutorRouteQuickReplies("orchestrator", params.sourceInput);
  }

  if (params.routeIntent === "legal_handoff") {
    return buildLegalQuickRepliesForInput(params.sourceInput ?? "");
  }

  if (params.routeIntent === "imob") {
    if (params.sourceInput && resolveImobKnowledgeSearchIntent(params.sourceInput)) {
      return buildImobKnowledgeSearchQuickReplies();
    }
    return [];
  }

  return resolveEiahTutorRouteQuickReplies("help", params.sourceInput);
}

export function buildInputPlaceholderForContext(params: {
  routeIntent: LauncherRouteIntent | "legal_handoff";
  input?: string | null;
}) {
  const resolvedVerticalContext = params.input ? resolveConversationVerticalContext(params.input) : null;

  if (resolvedVerticalContext?.vertical === "LEGAL") {
    return buildLegalInputPlaceholderForInput(params.input);
  }

  if (params.routeIntent === "imob") {
    return buildImobInputPlaceholderForInput(params.input);
  }

  if (params.routeIntent === "legal_handoff") {
    return buildLegalInputPlaceholderForInput(params.input);
  }

  return resolveEiahTutorInputPlaceholder(
    params.routeIntent === "orchestrator" ? "orchestrator" : "help",
    params.input
  );
}

export function buildQuickRepliesForContext(params: {
  agentProfile: Agent | null;
  routeIntent: LauncherRouteIntent | "legal_handoff";
  isHelpCenterMode: boolean;
  proposalMode: boolean;
  sourceInput?: string | null;
  proposalDomain?: MessagePresentationSnapshot["proposalDomain"];
  conversationStage?: MessagePresentationSnapshot["conversationStage"];
  resolvedQuickReplies?: string[] | null;
}) {
  const normalizeReplies = (values: Array<string | null | undefined>) =>
    values
      .filter((value): value is string => Boolean(value && value.trim()))
      .filter((value, index, array) => array.indexOf(value) === index)
      .slice(0, 3);

  if (params.resolvedQuickReplies?.length) {
    return normalizeReplies(params.resolvedQuickReplies);
  }
  const copyReplies =
    params.agentProfile?.chatCopy?.quickReplies?.filter((value): value is string => Boolean(value && value.trim())) ?? [];
  const resolvedVerticalContext =
    params.proposalDomain === "saas" ? null : params.sourceInput ? resolveConversationVerticalContext(params.sourceInput) : null;
  const legalReplies =
    resolvedVerticalContext?.vertical === "LEGAL" && params.sourceInput
      ? buildLegalQuickRepliesForInput(params.sourceInput)
      : [];

  const verticalReplies = resolvedVerticalContext?.vertical === "LEGAL"
      ? legalReplies
      : [];

  if (verticalReplies.length) {
    return normalizeReplies(verticalReplies);
  }

  if (params.isHelpCenterMode) {
    const engineReplies = buildEiahQuickReplies({
      routeIntent: params.routeIntent,
      proposalMode: params.proposalMode,
      sourceInput: params.sourceInput,
      proposalDomain: params.proposalDomain,
      conversationStage: params.conversationStage,
    });
    if (engineReplies.length) {
      return normalizeReplies(engineReplies);
    }
    return normalizeReplies(copyReplies);
  }

  const specialistReplies = isLegalSpecialistAgent(params.agentProfile) ? legalReplies : [];
  if (specialistReplies.length) {
    return normalizeReplies(specialistReplies);
  }

  return normalizeReplies(copyReplies);
}

export function buildLauncherContextualFallback(params: {
  input: string;
  routeIntent: LauncherRouteIntent;
}) {
  if (params.routeIntent === "proposal") {
    const parsed = extractProposalInputs(params.input);
    if (parsed.users && !parsed.runs) {
      return "Entendi seu contexto comercial. Para calcular com precisão, me diga apenas os **runs/mês** estimados.";
    }
    if (!parsed.users && parsed.runs) {
      return "Entendi seu contexto comercial. Para calcular com precisão, me diga apenas a quantidade de **usuários**.";
    }
    return "Entendi que você quer proposta comercial. Me passe `usuários` e `runs/mês` para eu calcular agora.";
  }
  if (params.routeIntent === "help") {
    return "Me diga o que você quer resolver e eu te explico o melhor caminho dentro da plataforma.";
  }
  if (params.routeIntent === "orchestrator") {
    return "Entendi que você quer coordenação operacional. Diga se o próximo passo é analisar, simular, executar ou auditar.";
  }
  return "Não consegui consolidar a resposta neste momento. Tente reformular em uma frase objetiva.";
}

export function createPresentationSnapshotV1(params: {
  agentProfile: Agent | null;
  routeIntent: MessagePresentationSnapshot["routeIntent"];
  eiahMode?: EiahMode | null;
  confidence?: number;
  runId?: string | null;
  renderVariant?: MessagePresentationSnapshot["renderVariant"];
  sourceInput?: string;
  isHelpCenterMode: boolean;
  proposalMode: boolean;
  attachmentIntake: AttachmentIntakeResolution;
  usedReplyInputs?: string[];
  excludeReplyInputs?: string[];
  proposalDomain?: MessagePresentationSnapshot["proposalDomain"];
  conversationStage?: MessagePresentationSnapshot["conversationStage"];
  resolvedQuickReplies?: string[];
  journeyContext?: MessagePresentationSnapshot["journeyContext"];
  agentSwitchRequest?: MessagePresentationSnapshot["agentSwitchRequest"];
}): MessagePresentationSnapshot {
  const normalizedRouteIntent =
    params.routeIntent === "self_intro" || params.routeIntent === "capabilities_summary"
      ? "help"
      : params.routeIntent;
  const provenanceMode = params.agentProfile?.knowledgePolicy?.provenancePolicy ?? "none";
  const signals = params.agentProfile?.uxContract?.trustSignals?.slice(0, 3) ?? [];
  const showConfidence =
    Boolean(params.runId) ||
    !(
      params.routeIntent === "help" ||
      params.routeIntent === "playbook" ||
      params.routeIntent === "imob" ||
      params.routeIntent === "legal_handoff" ||
      params.routeIntent === "self_intro" ||
      params.routeIntent === "capabilities_summary"
    );
  const quickReplies = buildQuickRepliesForContext({
    agentProfile: params.agentProfile,
    routeIntent: normalizedRouteIntent,
    isHelpCenterMode: params.isHelpCenterMode,
    proposalMode: params.proposalMode,
    sourceInput: params.sourceInput,
    proposalDomain: params.proposalDomain,
    conversationStage: params.conversationStage,
    resolvedQuickReplies: params.resolvedQuickReplies,
  });
  const excludedReplyKeys = new Set(
    (params.excludeReplyInputs ?? []).map((value) => normalizeIntentText(value)).filter(Boolean)
  );
  const usedReplyKeys = new Set(
    (params.usedReplyInputs ?? []).map((value) => normalizeIntentText(value)).filter(Boolean)
  );
  const filteredQuickReplies = quickReplies.filter((reply) => {
    const normalizedReply = normalizeIntentText(reply);
    return !usedReplyKeys.has(normalizedReply) && !excludedReplyKeys.has(normalizedReply);
  });
  const quickReplySource: MessagePresentationSnapshot["quickReplySource"] =
    params.resolvedQuickReplies && params.resolvedQuickReplies.length > 0
      ? "backend_payload"
      : filteredQuickReplies.length > 0
        ? (params.agentProfile?.chatCopy?.quickReplies?.length ? "agent_contract" : "frontend_copy")
        : "none";
  const nextDecision =
    params.routeIntent === "orchestrator"
      ? params.agentProfile?.uxContract?.defaultCTA?.trim()
      : undefined;
  const verticalContext =
    params.proposalDomain === "saas" ? null : params.sourceInput ? resolveConversationVerticalContext(params.sourceInput)?.vertical ?? null : null;
  const nextSignals = verticalContext
    ? [...signals, `vertical:${verticalContext.toLowerCase()}`].filter((value, index, array) => array.indexOf(value) === index)
    : signals;

  return {
    snapshotVersion: PRESENTATION_SNAPSHOT_VERSION,
    compatibilityMode: "snapshot",
    quickReplySource,
    verticalContext,
    proposalDomain: params.proposalDomain ?? null,
    conversationStage: params.conversationStage ?? null,
    routeIntent: params.routeIntent,
    eiahMode: params.eiahMode ?? null,
    showConfidence,
    confidencePercent: typeof params.confidence === "number" ? Math.round(params.confidence * 100) : undefined,
    provenanceMode,
    signals: nextSignals,
    nextDecision,
    quickReplies: filteredQuickReplies,
    journeyContext: params.journeyContext ?? null,
    renderVariant: params.renderVariant ?? "guided_flow",
    responseShape: params.agentProfile?.uxContract?.responseShape,
    maxCognitiveLoad: params.agentProfile?.uxContract?.maxCognitiveLoad,
    inputPlaceholder: buildInputPlaceholderForContext({
      routeIntent: normalizedRouteIntent,
      input: params.sourceInput,
    }),
    attachmentEnabled: params.attachmentIntake.enabled,
    attachmentKinds: params.attachmentIntake.acceptedKinds,
    attachmentIntakeModes: params.attachmentIntake.intakeModes,
    attachmentAnalysisModes: params.attachmentIntake.analysisModes,
    attachmentPrimaryActionLabel: params.attachmentIntake.primaryActionLabel,
    attachmentSecondaryActionLabel: params.attachmentIntake.secondaryActionLabel,
    attachmentHelpText: params.attachmentIntake.helpText,
    governedRuntime:
      normalizedRouteIntent === "imob" && quickReplySource === "backend_payload"
        ? {
            domain: "IMOB",
            contractVersion: "imob.crm.governed.v1",
            launcherPolicy: "render_only",
            quickRepliesSource: "backend_payload",
            recommendedActionsSource: "backend_payload",
            agentActivitiesSource: "backend_payload",
          }
        : null,
    agentSwitchRequest: params.agentSwitchRequest ?? null,
  };
}

function isAffirmativeInput(input: string) {
  const normalized = normalizeIntentText(input);
  return ["sim", "s", "quero", "ok", "pode ser", "claro", "pode", "afirmativo"].includes(normalized);
}

function resolveAgentSwitchDecision(params: {
  input: string;
  previousAssistantSnapshot?: MessagePresentationSnapshot | null;
}): LauncherLocalDecision | null {
  const request = params.previousAssistantSnapshot?.agentSwitchRequest;
  if (!request || request.trigger !== "affirmative") return null;
  if (!isAffirmativeInput(params.input)) return null;
  return {
    kind: "agent_switch",
    shouldCreateRun: false,
    content: "Perfeito. Vou mudar para o agente EIAH para te ajudar com a plataforma.",
    launcherRouteIntent: "help",
    presentationRouteIntent: "help",
    eiahMode: "help",
    renderVariant: "simple_help",
    agentSwitchRequest: {
      ...request,
      switchImmediately: true,
    },
  };
}

function hasInstalledProduct(installedProducts: string[] | null | undefined, product: string) {
  return (installedProducts ?? []).some((item) => item.trim().toUpperCase() === product);
}

function isJourneyEntryQuestion(input: string) {
  const normalized = normalizeIntentText(input);
  const signals = [
    "por onde comeco",
    "por onde eu comeco",
    "como comecar",
    "como eu comeco",
    "o que posso fazer aqui",
    "o que eu posso fazer aqui",
    "meu caminho ideal",
    "qual meu caminho",
    "qual e meu caminho",
    "como navegar",
    "como usar a plataforma",
    "como usar o eiah",
  ];
  return signals.some((signal) => normalized.includes(signal));
}

export function resolveEiahJourneyContract(params: {
  agentProfile: Agent | null;
  accessContext?: LauncherAccessContext | null;
}): ResolvedEiahJourneyContract | null {
  const contract = params.agentProfile?.journeyContract;
  const roleProfile = params.accessContext?.roleProfile;
  if (!contract || !roleProfile) return null;

  const base = contract.roleJourneys.find((entry) => entry.roleProfile === roleProfile);
  if (!base) return null;

  const activeDomain = params.accessContext?.activeDomain ?? "core";
  const installedProducts = params.accessContext?.installedProducts ?? [];
  const override = contract.domainOverrides?.find((entry) => {
    if (entry.domain !== activeDomain) return false;
    if (entry.appliesToRoles?.length && !entry.appliesToRoles.includes(roleProfile)) return false;
    if (entry.installedProduct && !hasInstalledProduct(installedProducts, entry.installedProduct)) return false;
    return true;
  });

  return {
    roleProfile,
    activeDomain,
    frontDoorSurface: override?.overrideFrontDoorSurface ?? base.frontDoorSurface,
    frontDoorLabel: override?.overrideFrontDoorLabel ?? base.frontDoorLabel,
    firstStepLabel: override?.overrideFirstStepLabel ?? base.firstStepLabel,
    firstStepDescription: override?.overrideFirstStepDescription ?? base.firstStepDescription,
    beginnerExplanation: override?.overrideBeginnerExplanation ?? base.beginnerExplanation,
    prioritySurfaces: override?.overridePrioritySurfaces ?? base.prioritySurfaces,
    secondarySurfaces: override?.overrideSecondarySurfaces ?? base.secondarySurfaces,
    initialQuickReplies: override?.overrideQuickReplies ?? base.initialQuickReplies,
  };
}

function buildEiahJourneyReply(journey: ResolvedEiahJourneyContract) {
  const priority = journey.prioritySurfaces.slice(0, 3).join(", ");
  const secondary = journey.secondarySurfaces.slice(0, 3).join(", ");
  return [
    `Seu ponto de partida é ${journey.frontDoorLabel}.`,
    journey.beginnerExplanation,
    "",
    `Primeiro passo: ${journey.firstStepLabel}.`,
    journey.firstStepDescription,
    "",
    `Prioridade agora: ${priority || "—"}.`,
    `Depois você pode aprofundar em: ${secondary || "—"}.`,
  ].join("\n");
}

export function resolveLauncherExecutionRenderVariant(params: {
  routeIntent: LauncherRouteIntent;
  phase: "run_created" | "run_error";
}): MessagePresentationSnapshot["renderVariant"] {
  if (params.routeIntent === "proposal") {
    return "proposal";
  }
  if (params.phase === "run_created" && params.routeIntent === "orchestrator") {
    return "handoff";
  }
  return "guided_flow";
}

export function createLauncherExecutionSnapshot(params: {
  agentProfile: Agent | null;
  routeIntent: LauncherRouteIntent;
  eiahMode?: EiahMode | null;
  confidence?: number;
  runId?: string | null;
  sourceInput?: string;
  phase: "run_created" | "run_error";
  isHelpCenterMode: boolean;
  proposalMode: boolean;
  attachmentIntake: AttachmentIntakeResolution;
  usedReplyInputs?: string[];
}): MessagePresentationSnapshot {
  return createPresentationSnapshotV1({
    agentProfile: params.agentProfile,
    routeIntent: params.routeIntent,
    eiahMode: params.eiahMode,
    confidence: params.confidence,
    runId: params.runId,
    renderVariant: resolveLauncherExecutionRenderVariant({
      routeIntent: params.routeIntent,
      phase: params.phase,
    }),
    sourceInput: params.sourceInput,
    isHelpCenterMode: params.isHelpCenterMode,
    proposalMode: params.proposalMode,
    attachmentIntake: params.attachmentIntake,
    usedReplyInputs: params.usedReplyInputs,
  });
}

export function createLauncherPresentationSnapshot(params: {
  agentProfile?: Agent | null;
  selectedAgent?: Agent | null;
  routeIntent: MessagePresentationSnapshot["routeIntent"];
  eiahMode?: EiahMode | null;
  confidence?: number;
  runId?: string | null;
  renderVariant?: MessagePresentationSnapshot["renderVariant"];
  sourceInput?: string;
  isHelpCenterMode: boolean;
  proposalMode: boolean;
  attachmentIntake: AttachmentIntakeResolution;
  usedReplyInputs?: string[];
  excludeReplyInputs?: string[];
  proposalDomain?: MessagePresentationSnapshot["proposalDomain"];
  conversationStage?: MessagePresentationSnapshot["conversationStage"];
  resolvedQuickReplies?: string[];
  journeyContext?: MessagePresentationSnapshot["journeyContext"];
  agentSwitchRequest?: MessagePresentationSnapshot["agentSwitchRequest"];
}): MessagePresentationSnapshot {
  const agentProfile =
    params.agentProfile ??
    resolveLauncherAgentProfile({
      selectedAgent: params.selectedAgent ?? null,
      eiahMode: params.eiahMode ?? null,
    });
  return createPresentationSnapshotV1({
    ...params,
    agentProfile,
  });
}

export function resolveLauncherEiahUnifiedMode(params: {
  isUnifiedEiah: boolean;
  launcherTopic?: string | null;
  routeIntent?: LauncherRouteIntent | null;
}): EiahMode | null {
  if (!params.isUnifiedEiah) return null;
  if ((params.launcherTopic ?? "").trim().toLowerCase() === "proposal" || params.routeIntent === "proposal") {
    return "proposal";
  }
  if (params.routeIntent === "orchestrator") {
    return "orchestrator";
  }
  if (params.routeIntent === "help" || params.routeIntent === "imob" || params.routeIntent === "playbook") {
    return "help";
  }
  return "orchestrator";
}

export function selectLauncherAgentContract(agent: Agent | null, mode: EiahMode | null) {
  if (!agent) return null;
  if (!mode || !Array.isArray(agent.modeContracts) || agent.modeContracts.length === 0) {
    return agent;
  }
  const modeContract = agent.modeContracts.find((entry) => entry.mode === mode);
  if (!modeContract) return agent;
  return {
    ...agent,
    knowledgePolicy: modeContract.knowledgePolicy ?? agent.knowledgePolicy,
    cognitiveProfile: modeContract.cognitiveProfile ?? agent.cognitiveProfile,
    uxContract: modeContract.uxContract ?? agent.uxContract,
    chatCopy: modeContract.chatCopy ?? agent.chatCopy,
  };
}

export function resolveLauncherAgentProfile(params: {
  selectedAgent: Agent | null;
  eiahMode?: EiahMode | null;
  isUnifiedEiah?: boolean;
  launcherTopic?: string | null;
  routeIntent?: LauncherRouteIntent | null;
}) {
  const eiahMode =
    params.eiahMode ??
    resolveLauncherEiahUnifiedMode({
      isUnifiedEiah: params.isUnifiedEiah ?? false,
      launcherTopic: params.launcherTopic,
      routeIntent: params.routeIntent,
    });
  return selectLauncherAgentContract(params.selectedAgent, eiahMode);
}

export function resolveLauncherRunSummarySnapshot(params: {
  existingSnapshot?: MessagePresentationSnapshot | null;
  selectedAgent: Agent | null;
  isUnifiedEiah: boolean;
  launcherTopic?: string | null;
  lastRouteIntent?: LauncherRouteIntent | null;
  activeEiahMode?: EiahMode | null;
  intentResult: LauncherIntentResultLike;
  runId: string;
  isHelpCenterMode: boolean;
  proposalMode: boolean;
  attachmentIntake: AttachmentIntakeResolution;
  usedReplyInputs?: string[];
}): MessagePresentationSnapshot {
  if (params.existingSnapshot) {
    return params.existingSnapshot;
  }

  const routeIntent: LauncherRouteIntent =
    params.intentResult.intent === "proposal" ? "proposal" : (params.lastRouteIntent ?? "help");
  const eiahMode =
    params.activeEiahMode ??
    resolveLauncherEiahUnifiedMode({
      isUnifiedEiah: params.isUnifiedEiah,
      launcherTopic: params.launcherTopic,
      routeIntent,
    });
  const agentProfile = resolveLauncherAgentProfile({
    selectedAgent: params.selectedAgent,
    eiahMode,
  });

  return createPresentationSnapshotV1({
    agentProfile,
    routeIntent,
    eiahMode,
    confidence: params.intentResult.confidence,
    runId: params.runId,
    isHelpCenterMode: params.isHelpCenterMode,
    proposalMode: params.proposalMode,
    attachmentIntake: params.attachmentIntake,
    usedReplyInputs: params.usedReplyInputs,
  });
}

export async function resolveLauncherProposalDecision(params: {
  input: string;
  routeIntent: LauncherRouteIntent;
  proposalMode: boolean;
  eiahMode: EiahMode | null;
  agentProfile: Agent | null;
  previousUserMessage?: string | null;
  previousAssistantMessage?: string | null;
  previousAssistantSnapshot?: MessagePresentationSnapshot | null;
}): Promise<LauncherLocalDecision | null> {
  if (params.routeIntent !== "proposal") return null;

  const normalized = normalizeIntentText(params.input);
  const proposalState = resolveProposalState({
    input: params.input,
    routeIntent: params.routeIntent,
    proposalMode: params.proposalMode,
    previousUserMessage: params.previousUserMessage,
    previousAssistantMessage: params.previousAssistantMessage,
    previousAssistantSnapshot: params.previousAssistantSnapshot,
  });
  if (!proposalState) {
    return null;
  }

  const parsed = proposalState.usage;

  if (proposalState.domain === "imob") {
    return null;
  }

  if ((normalized.includes("reduzir custo") || normalized.includes("reduzir gastos")) && !parsed.users && !parsed.runs) {
    return {
      kind: "proposal_reply",
      shouldCreateRun: false,
      content: buildProposalCostReductionReply(),
      launcherRouteIntent: "proposal",
      presentationRouteIntent: "proposal",
      eiahMode: params.eiahMode ?? "proposal",
      renderVariant: "proposal",
      proposalDomain: "saas",
      conversationStage: "proposal_collecting_usage",
      proposalContextRecovered: proposalState?.contextRecovered ?? false,
      proposalContextLost: proposalState?.contextLost ?? false,
      proposalDomainMismatch: proposalState?.domainMismatch ?? false,
    };
  }

  if (
    proposalState?.requestedAction === "open_commercial_proposal" ||
    proposalState?.requestedAction === "send_to_sales"
  ) {
    if (parsed.users && parsed.runs) {
      return {
        kind: "proposal_reply",
        shouldCreateRun: false,
        content: buildProposalOpenCommercialReply({ users: parsed.users, runs: parsed.runs }),
        launcherRouteIntent: "proposal",
        presentationRouteIntent: "proposal",
        eiahMode: params.eiahMode ?? "proposal",
        renderVariant: "proposal",
        proposalDomain: "saas",
        conversationStage: "proposal_ready_to_open",
        proposalContextRecovered: proposalState?.contextRecovered ?? false,
        proposalContextLost: proposalState?.contextLost ?? false,
        proposalDomainMismatch: proposalState?.domainMismatch ?? false,
      };
    }
  }

  if (proposalState?.requestedAction === "schedule_demo") {
    return {
      kind: "proposal_reply",
      shouldCreateRun: false,
      content: buildProposalScheduleDemoReply({ users: parsed.users, runs: parsed.runs }),
      launcherRouteIntent: "proposal",
      presentationRouteIntent: "proposal",
      eiahMode: params.eiahMode ?? "proposal",
      renderVariant: "proposal",
      proposalDomain: "saas",
      conversationStage: parsed.users && parsed.runs ? "proposal_demo_ready" : "proposal_demo_requested",
      proposalContextRecovered: proposalState?.contextRecovered ?? false,
      proposalContextLost: proposalState?.contextLost ?? false,
      proposalDomainMismatch: proposalState?.domainMismatch ?? false,
    };
  }

  if (proposalState?.requestedAction === "create_assisted_trial") {
    return {
      kind: "proposal_reply",
      shouldCreateRun: false,
      content: buildProposalAssistedTrialReply({ users: parsed.users, runs: parsed.runs }),
      launcherRouteIntent: "proposal",
      presentationRouteIntent: "proposal",
      eiahMode: params.eiahMode ?? "proposal",
      renderVariant: "proposal",
      proposalDomain: "saas",
      conversationStage: parsed.users && parsed.runs ? "proposal_demo_ready" : "proposal_demo_requested",
      proposalContextRecovered: proposalState?.contextRecovered ?? false,
      proposalContextLost: proposalState?.contextLost ?? false,
      proposalDomainMismatch: proposalState?.domainMismatch ?? false,
    };
  }

  if (
    proposalState?.requestedAction === "new_purchase" ||
    proposalState?.requestedAction === "workspace_expansion"
  ) {
    if (parsed.users && parsed.runs) {
      const purchaseLabel =
        proposalState.requestedAction === "workspace_expansion" ? "expansão do workspace" : "compra nova";
      return {
        kind: "proposal_reply",
        shouldCreateRun: false,
        content: buildProposalPurchaseContextReply({
          purchaseLabel,
          users: parsed.users,
          runs: parsed.runs,
        }),
        launcherRouteIntent: "proposal",
        presentationRouteIntent: "proposal",
        eiahMode: params.eiahMode ?? "proposal",
        renderVariant: "proposal",
        proposalDomain: "saas",
        conversationStage: "proposal_opening",
        proposalContextRecovered: proposalState?.contextRecovered ?? false,
        proposalContextLost: proposalState?.contextLost ?? false,
        proposalDomainMismatch: proposalState?.domainMismatch ?? false,
      };
    }
  }

  if (!parsed.users || !parsed.runs) {
    const missingUsers = !parsed.users;
    const missingRuns = !parsed.runs;

    return {
      kind: "proposal_reply",
      shouldCreateRun: false,
      content: buildProposalUsagePromptReply({ missingUsers, missingRuns }),
      launcherRouteIntent: "proposal",
      presentationRouteIntent: "proposal",
      eiahMode: params.eiahMode ?? "proposal",
      renderVariant: "proposal",
      proposalDomain: "saas",
      conversationStage: "proposal_collecting_usage",
      proposalContextRecovered: proposalState?.contextRecovered ?? false,
      proposalContextLost: proposalState?.contextLost ?? false,
      proposalDomainMismatch: proposalState?.domainMismatch ?? false,
    };
  }

  try {
    const quote = await apiGetBillingPricingQuote({ users: parsed.users, runs: parsed.runs });
    const eco = quote.data.options.economica.recommended;
    const eq = quote.data.options.equilibrio.recommended;
    const scale = quote.data.options.escala.recommended;
    const best = eq ?? eco ?? scale;
    if (!best) throw new Error("no-recommendation");

    return {
      kind: "proposal_reply",
      shouldCreateRun: false,
      content: buildProposalQuoteReply({
        users: parsed.users,
        runs: parsed.runs,
        recommendedLabel: best.label,
        recommendedCode: best.code,
        estimateTitle: "Estimativa de custo mensal",
        estimateLabel: `${centsToBrl(best.totalCents)} (formula oficial: ${quote.data.formula})`,
        economicOption: eco ? `${eco.label} — ${centsToBrl(eco.totalCents)}` : "sob consulta",
        balanceOption: eq ? `${eq.label} — ${centsToBrl(eq.totalCents)}` : "sob consulta",
        scaleOption: scale ? `${scale.label} — ${centsToBrl(scale.totalCents)}` : "Enterprise / sob consulta",
      }),
      launcherRouteIntent: "proposal",
      presentationRouteIntent: "proposal",
      eiahMode: params.eiahMode ?? "proposal",
      renderVariant: "proposal",
      proposalDomain: "saas",
      conversationStage: "proposal_recommended",
      proposalContextRecovered: proposalState?.contextRecovered ?? false,
      proposalContextLost: proposalState?.contextLost ?? false,
      proposalDomainMismatch: proposalState?.domainMismatch ?? false,
    };
  } catch {
    const users = parsed.users as number;
    const runs = parsed.runs as number;
    const localQuotes = PRICING_PLANS.map((plan) => quotePlan(plan, users, runs)).sort(
      (a, b) => a.totalCents - b.totalCents
    );
    const eco = localQuotes.find((item) => item.id === "solo" || item.id === "starter") ?? localQuotes[0];
    const eq = localQuotes.find((item) => item.id === "starter" || item.id === "growth") ?? localQuotes[1] ?? localQuotes[0];
    const scale = localQuotes.find((item) => item.id === "growth" || item.id === "scale") ?? localQuotes[2] ?? localQuotes[0];
    const best = eq ?? eco ?? scale;

    return {
      kind: "proposal_fallback_reply",
      shouldCreateRun: false,
      content: buildProposalQuoteReply({
        users: parsed.users,
        runs: parsed.runs,
        recommendedLabel: best.label,
        recommendedCode: best.id,
        estimateTitle: "Estimativa de custo mensal (fallback local)",
        estimateLabel: `${centsToBrl(best.totalCents)}`,
        economicOption: eco ? `${eco.label} — ${centsToBrl(eco.totalCents)}` : "sob consulta",
        balanceOption: eq ? `${eq.label} — ${centsToBrl(eq.totalCents)}` : "sob consulta",
        scaleOption: scale ? `${scale.label} — ${centsToBrl(scale.totalCents)}` : "Enterprise / sob consulta",
      }),
      launcherRouteIntent: "proposal",
      presentationRouteIntent: "proposal",
      eiahMode: params.eiahMode ?? "proposal",
      renderVariant: "proposal",
      proposalDomain: "saas",
      conversationStage: "proposal_recommended",
      proposalContextRecovered: proposalState?.contextRecovered ?? false,
      proposalContextLost: proposalState?.contextLost ?? false,
      proposalDomainMismatch: proposalState?.domainMismatch ?? false,
    };
  }
}

/** Navigation is an entry intent, never entitlement or a fabricated user turn (ADR-010). */
export async function resolveLauncherNavigationDecision(params: {
  domainHint?: string | null;
  /** FD-LEGACY-CLOSURE-001: intenção de entrada explícita e allowlisted (hoje só `pre_duimp`); nunca texto livre da URL. */
  entryHint?: string | null;
  isUnifiedEiah: boolean;
  continuation?: {
    threadState?: ImobThreadConversationState | null;
    consume: (action: "continue" | "cancel" | "release" | "claim", input: string) => Promise<boolean | void>;
  };
}): Promise<LauncherLocalDecision | null> {
  // Entrada Pré-DUIMP (menu/redirecionamento legado): abre o cartão NA conversa; o acesso é decidido pelo servidor no cartão (fail-closed).
  if (params.isUnifiedEiah && params.entryHint === "pre_duimp") {
    return {
      kind: "pre_duimp_entry", shouldCreateRun: false,
      content: "Abro o Pré-DUIMP aqui na conversa, em modo shadow: nada é transmitido ao Siscomex/Portal Único e o acesso é conferido pelo servidor neste cartão.",
      launcherRouteIntent: "help", presentationRouteIntent: "help", eiahMode: "help", renderVariant: "simple_help", resolvedQuickReplies: [],
      persistIntent: { intent: "pre_duimp_entry", confidenceFloor: 0.8 }, preDuimpCard: true,
    };
  }
  const hint = params.domainHint?.trim().toLowerCase() ?? "";
  const verticalId = params.isUnifiedEiah && hint ? canonicalVerticalId(hint) : null;
  if (verticalId !== "imob" && verticalId !== "log") return null;
  if (params.continuation?.threadState?.operational) await params.continuation.consume("release", "");
  return {
    kind: "vertical_handoff", shouldCreateRun: false,
    content: verticalId === "imob" ? "Verificando o atendimento IMOB neste workspace." : "Verificando o acesso a Logística & Comex neste workspace.",
    launcherRouteIntent: "help", presentationRouteIntent: "help", eiahMode: "help", renderVariant: "handoff",
    verticalHandoffRequest: { verticalId, mode: "read_only" },
  };
}

/** Decisões locais do Front Door que são palpites genéricos (podem ceder a uma vertical); as demais são respostas exatas de plataforma. */
const VERTICAL_CLAIMABLE_LOCAL_KINDS = new Set<string>([
  "contextual_fallback", "clarification", "confidence", "orchestrator_guidance", "legal_context_entry", "legal_data_collection",
]);

export async function resolveLauncherTurnDecision(params: {
  input: string;
  trimmedInput: string;
  receptionSelection?: LauncherReceptionSelection;
  routeIntent: LauncherRouteIntent;
  proposalMode: boolean;
  isUnifiedEiah: boolean;
  eiahMode: EiahMode | null;
  agentProfile: Agent | null;
  catalogAgents: Agent[];
  intentUnknown: boolean;
  confidence: number;
  previousUserMessage?: string | null;
  previousAssistantMessage?: string | null;
  previousAssistantSnapshot?: MessagePresentationSnapshot | null;
  /** Etapa de billing pendente da CONVERSA (não só da última mensagem); ausente = usa o snapshot da última mensagem do assistente. */
  pendingFrontDoorBilling?: FrontDoorBillingSnapshot | null;
  /** Proposta de ativação / pedido de liberação pendente SEM cartão de billing (da conversa, não só da última mensagem). */
  pendingFrontDoorActivation?: ActivationPending | null;
  accessContext?: LauncherAccessContext | null;
  imobOperationalContinuation?: {
    propertyCaptureContext?: "active" | "paused" | null;
    threadState?: ImobThreadConversationState | null;
    available: boolean;
    consume: (action: "continue" | "cancel" | "release" | "claim", input: string) => Promise<boolean | void>;
  };
} ): Promise<LauncherLocalDecision | null> {
  if (params.receptionSelection) {
    const selection = params.receptionSelection;
    const presentation = resolveLauncherConversationOptions({ ...selection,
      activeAgentId: params.isUnifiedEiah ? "EIAH" : "specialist",
      activeDomain: params.accessContext?.activeDomain, proposalMode: params.proposalMode,
      authenticated: Boolean(params.accessContext?.tenantId && params.accessContext?.workspaceId),
      accessContext: params.accessContext,
    });
    const option = presentation?.options.find((item) => item.interaction === "informational_turn" && item.label === selection.label);
    const reply = option && params.input === option.label && params.trimmedInput === option.label
      ? resolveEiahTutorContractResponse({ input: option.label, accessContext: params.accessContext }) : null;
    // Resolve only the declared canonical informational intent. Never fall through to operational routing.
    const resolvedReply = reply && option && reply.intentId === option.intentId ? {
      ...reply,
      content: [
        ...(selection.messageId === "assistant-eiah-reception-v1" && option.intentId === "platform_overview" ? [eiahReceptionContractV1.identity] : []),
        reply.content,
        ...("discoveryQuestion" in option ? [option.discoveryQuestion] : []),
      ].join("\n\n"),
    } : { intentId: "policy_blocked_reception", content: eiahReceptionContractV1.unavailable, quickReplies: [] };
    const receptionDecision = buildResolvedHelpDecision({ snapshot: buildResolvedHelpSnapshot({
      tutorReply: resolvedReply, hasExactIntentPriority: true, accessContext: params.accessContext,
    }) });
    // P3.2: a opção que pergunta a atividade abre a descoberta; a resposta seguinte vai ao intake semântico.
    return option && "discoveryQuestion" in option && resolvedReply.intentId === option.intentId
      ? { ...receptionDecision, frontDoorDiscoveryOpening: true } : receptionDecision;
  }
  if (params.imobOperationalContinuation?.available && params.trimmedInput.toLocaleLowerCase("pt-BR") === IMOB_PROPERTY_GUIDED_POLICY.startReply.toLocaleLowerCase("pt-BR")) {
    await params.imobOperationalContinuation.consume("continue", params.trimmedInput);
    return { kind: "imob_operational_continuation", turnConsumed: true, shouldCreateRun: false,
      launcherRouteIntent: "imob", presentationRouteIntent: "imob", eiahMode: "help", renderVariant: "guided_flow" };
  }
  // O contrato operacional do IMOB precede a classificação isolada do Front Door.
  // Intenções explícitas usam os mesmos catálogos de help; fallback não encerra coleta.
  const activationStep = params.isUnifiedEiah
    ? resolveVerticalActivationStep(params.input, params.previousAssistantSnapshot?.verticalActivation) : null;
  const pendingBilling = params.pendingFrontDoorBilling !== undefined
    ? params.pendingFrontDoorBilling : params.previousAssistantSnapshot?.frontDoorBilling;
  const billingStep = params.isUnifiedEiah
    ? (resolveFrontDoorBillingStep(params.input, pendingBilling) ?? resolveActivationLeaveStep(params.input, params.pendingFrontDoorActivation))
    : null;
  const approvalChatStep = params.isUnifiedEiah
    ? resolveVerticalApprovalChatStep(params.input, params.previousAssistantSnapshot?.verticalApprovalChat) : null;
  const noticeAck = params.isUnifiedEiah
    ? resolveNoticeAckStep(params.input, params.previousAssistantSnapshot?.verticalAccessNotice) : null;
  let continuation = params.imobOperationalContinuation;
  // An open property form belongs to IMOB before isolated help/legal/handoff heuristics.
  // Semantic continuation (including topic changes) is resolved by the contextual provider intake in the vertical engine.
  if (continuation?.available && continuation.propertyCaptureContext) {
    const consumed = await continuation.consume("continue", params.trimmedInput);
    if (consumed !== false) return { kind: "imob_operational_continuation", turnConsumed: true, shouldCreateRun: false,
      launcherRouteIntent: "imob", presentationRouteIntent: "imob", eiahMode: "help", renderVariant: "guided_flow" };
    continuation = undefined; // The paused IMOB intake released this subject; use the existing governed routing.
  }
  const explicitVerticalTransfer = params.isUnifiedEiah || hasPendingProposalReview(continuation?.threadState)
    ? resolveExplicitVerticalHandoffRequest(params.input) : null;
  if (continuation?.threadState?.operational) {
    const help = resolveHelpDictionarySnapshot({ input: params.trimmedInput, routeIntent: params.routeIntent,
      accessContext: params.accessContext, includeFallback: false });
    const verticalContext = resolveConversationVerticalContext(params.trimmedInput);
    const reviewing = hasPendingProposalReview(continuation.threadState);
    const explicitTopicChange = explicitVerticalTransfer || (reviewing ? (activationStep || billingStep || approvalChatStep || noticeAck
      || isAccessCreationRequest(params.input) || resolveAgentSwitchDecision(params)
      || isLegalRoutingQuestion(params.trimmedInput, true)
      || hasExactEiahTutorIntentMatch(params.trimmedInput, true)
      || Boolean(help && help.responseType === "resolved" && help.intent.scopeHint !== "vertical")) : !verticalContext && (
      hasExactEiahTutorIntentMatch(params.trimmedInput, true)
      || Boolean(help && help.responseType === "resolved" && help.intent.scopeHint !== "vertical")
      || isLegalRoutingQuestion(params.trimmedInput)
      || isImobOperationalRequest(params.trimmedInput)
    ));
    const action = resolveProposalTurnContinuation({ input: params.trimmedInput, threadState: continuation.threadState,
      activeDomain: params.accessContext?.activeDomain === "logistica" ? "core" : params.accessContext?.activeDomain, available: continuation.available, explicitTopicChange: Boolean(explicitTopicChange) });
    if (action) {
      await continuation.consume(action, params.trimmedInput);
      if (action !== "release") return {
        kind: "imob_operational_continuation", turnConsumed: true, shouldCreateRun: false,
        launcherRouteIntent: "imob", presentationRouteIntent: "imob", eiahMode: "help", renderVariant: "guided_flow",
      };
    }
  }
  if (explicitVerticalTransfer) return {
    kind: "vertical_handoff", shouldCreateRun: false,
    content: "Verificando a transferência de contexto neste workspace.",
    launcherRouteIntent: "help", presentationRouteIntent: "help", eiahMode: "help", renderVariant: "handoff",
    verticalHandoffRequest: explicitVerticalTransfer,
    persistIntent: { intent: "vertical_handoff", confidenceFloor: 0.8 },
  };
  const agentSwitchDecision = resolveAgentSwitchDecision({
    input: params.input,
    previousAssistantSnapshot: params.previousAssistantSnapshot,
  });
  if (agentSwitchDecision) {
    return agentSwitchDecision;
  }
  // "Entendi" de um aviso da liberação EIAH entregue na conversa (ADR-011 §2.4).
  if (noticeAck) {
    return {
      kind: "vertical_access_notice_ack",
      shouldCreateRun: false,
      content: "Marcando o aviso como lido.",
      launcherRouteIntent: "help",
      presentationRouteIntent: "help",
      eiahMode: "help",
      renderVariant: "simple_help",
      resolvedQuickReplies: [],
      persistIntent: { intent: "vertical_access_notice", confidenceFloor: 0.8 },
      verticalAccessNoticeAck: noticeAck,
    };
  }
  // Billing antes do pedido de liberação (ADR-011 §2.8): só os botões do cartão pendente valem.
  if (billingStep) {
    return {
      kind: `front_door_billing_${billingStep.step}`,
      shouldCreateRun: false,
      content: "Verificando o billing deste workspace.",
      launcherRouteIntent: "help",
      presentationRouteIntent: "help",
      eiahMode: "help",
      renderVariant: "simple_help",
      resolvedQuickReplies: [],
      persistIntent: { intent: "front_door_billing", confidenceFloor: 0.8 },
      frontDoorBillingRequest: billingStep,
    };
  }
  // Fila de liberações do administrador EIAH: nada é decidido sem confirmação explícita (ADR-011 §2.3).
  if (approvalChatStep) {
    return {
      kind: `vertical_approval_chat_${approvalChatStep.step}`,
      shouldCreateRun: false,
      content: "Verificando a fila de liberações.",
      launcherRouteIntent: "help",
      presentationRouteIntent: "help",
      eiahMode: "help",
      renderVariant: "simple_help",
      persistIntent: { intent: "vertical_approval_chat", confidenceFloor: 0.8 },
      verticalApprovalChatRequest: approvalChatStep,
    };
  }
  // Criação de acessos (ADR-011 §2.7): o cartão abre na conversa; o e-mail não passa pelo texto.
  if (params.isUnifiedEiah && isAccessCreationRequest(params.input)) {
    return {
      kind: "front_door_access_hint",
      shouldCreateRun: false,
      content: describeAccessCreationHint(),
      launcherRouteIntent: "help",
      presentationRouteIntent: "help",
      eiahMode: "help",
      renderVariant: "simple_help",
      resolvedQuickReplies: [],
      persistIntent: { intent: "front_door_access", confidenceFloor: 0.8 },
      frontDoorAccessCard: true,
    };
  }
  // Ativação de vertical pela conversa: nada é ativado sem a confirmação explícita logo após a proposta (ADR-010, etapa F).
  // A rota "imob" (placeholder, respostas e resumo shadow do IMOB) só vale para o IMOB; outras verticais seguem como ajuda.
  if (activationStep) {
    const activationRoute = activationStep.verticalId === "imob" ? "imob" : "help";
    return {
      kind: `vertical_activation_${activationStep.step}`,
      shouldCreateRun: false,
      content: activationStep.step.startsWith("evaluation_")
        ? "Analisando sua mensagem sobre a avaliação do IMOB."
        : `Verificando a ativação de ${activationStep.verticalId === "log" ? "Logística & Comex" : "IMOB"} neste workspace.`,
      launcherRouteIntent: activationRoute,
      presentationRouteIntent: activationRoute,
      eiahMode: "help",
      renderVariant: "handoff",
      persistIntent: { intent: "vertical_activation", confidenceFloor: 0.8 },
      verticalActivationRequest: activationStep,
    };
  }
  // Pedido claro de trabalhar na Logística & Comex (vocabulário declarado no engine de handoff): só pede o handoff de leitura,
  // avaliado pelo servidor (fail-closed). Reconhecer não instala, não libera e não concede política.
  const logisticaEntry = params.isUnifiedEiah && params.routeIntent !== "proposal" ? resolveLogisticaEntryRequest(params.input) : null;
  if (logisticaEntry) {
    return {
      kind: "vertical_handoff",
      shouldCreateRun: false,
      content: "Verificando o acesso a Logística & Comex neste workspace.",
      launcherRouteIntent: "help",
      presentationRouteIntent: "help",
      eiahMode: "help",
      renderVariant: "handoff",
      persistIntent: { intent: "vertical_handoff", confidenceFloor: 0.8 },
      verticalHandoffRequest: logisticaEntry,
    };
  }
  // FD-PREDUIMP-001: pedido claro de preparar o Pré-DUIMP (vocabulário controlado; nunca operações aduaneiras reais): o cartão abre na conversa.
  if (params.isUnifiedEiah && params.routeIntent !== "proposal" && isPreDuimpEntryRequest(params.input)) {
    return {
      kind: "pre_duimp_entry",
      shouldCreateRun: false,
      content: "Abro o Pré-DUIMP aqui na conversa, em modo shadow: nada é transmitido ao Siscomex/Portal Único e o acesso é conferido pelo servidor neste cartão.",
      launcherRouteIntent: "help",
      presentationRouteIntent: "help",
      eiahMode: "help",
      renderVariant: "simple_help",
      resolvedQuickReplies: [],
      persistIntent: { intent: "pre_duimp_entry", confidenceFloor: 0.8 },
      preDuimpCard: true,
    };
  }
  // FD-IMOB-PERSISTENCE-001: pedido claro de ver o histórico do IMOB (vocabulário controlado): o cartão abre na conversa; a API autoriza.
  if (params.isUnifiedEiah && params.routeIntent !== "proposal" && isImobHistoryRequest(params.input)) {
    return {
      kind: "imob_history_entry",
      shouldCreateRun: false,
      content: "Abro o histórico do IMOB aqui na conversa. As conversas e threads seguem as permissões do IMOB neste workspace; nada é exibido sem acesso.",
      launcherRouteIntent: "imob",
      presentationRouteIntent: "imob",
      eiahMode: "help",
      renderVariant: "simple_help",
      resolvedQuickReplies: [],
      persistIntent: { intent: "imob_history_entry", confidenceFloor: 0.8 },
      imobHistoryCard: true,
    };
  }
  // FD-SINGLE-ENTRY-001: pedido claro de ver a gestão do IMOB (vocabulário controlado): o cartão abre na conversa; a API autoriza os dados.
  if (params.isUnifiedEiah && params.routeIntent !== "proposal" && isImobManagementRequest(params.input)) {
    return {
      kind: "imob_management_entry",
      shouldCreateRun: false,
      content: "Abro a gestão do IMOB aqui na conversa. Os dados e as ações seguem as permissões do IMOB neste workspace; nada é exibido sem acesso.",
      launcherRouteIntent: "imob",
      presentationRouteIntent: "imob",
      eiahMode: "help",
      renderVariant: "simple_help",
      resolvedQuickReplies: [],
      persistIntent: { intent: "imob_management_entry", confidenceFloor: 0.8 },
      imobManagementCard: true,
    };
  }
  // Pedido operacional de IMOB (cadastrar, encerrar, gerar contrato…): handoff na mesma conversa (ADR-010).
  if (params.isUnifiedEiah && params.routeIntent !== "proposal" && isImobOperationalRequest(params.input)) {
    return {
      kind: "vertical_handoff",
      shouldCreateRun: false,
      content: "Verificando o acesso ao IMOB neste workspace.",
      launcherRouteIntent: "imob",
      presentationRouteIntent: "imob",
      eiahMode: "help",
      renderVariant: "handoff",
      persistIntent: { intent: "vertical_handoff", confidenceFloor: 0.8 },
      verticalHandoffRequest: { ...IMOB_CRM_HANDOFF_REQUEST },
      verticalHandoffForwardInput: params.input,
    };
  }
  // Pergunta livre durante a escolha de plano: o intake contextual interpreta (provider pelo runtime central), a API responde com o
  // catálogo autorizado. Sem regex, sem lista de frases e sem ajuda genérica: não é palavra-chave, é "há etapa de billing pendente".
  // Fica depois dos passos exatos e dos pedidos explícitos de transição acima, que continuam valendo.
  // Etapa pendente interpretável: billing ou, se não há billing, a proposta de ativação/pedido de liberação sem cartão de billing.
  const pendingForIntake = isInterpretableBilling(pendingBilling) ? pendingBilling : (params.pendingFrontDoorActivation ?? null);
  if (params.isUnifiedEiah && pendingForIntake && params.trimmedInput.trim()) {
    return {
      kind: "front_door_intake",
      shouldCreateRun: false,
      content: "Entendendo sua pergunta no contexto da escolha de plano.",
      launcherRouteIntent: "help",
      presentationRouteIntent: "help",
      eiahMode: "help",
      renderVariant: "simple_help",
      resolvedQuickReplies: [],
      persistIntent: { intent: "front_door_intake", confidenceFloor: 0.8 },
      frontDoorIntakeRequest: { message: params.trimmedInput.trim(), pending: pendingForIntake },
    };
  }
  // P3.2: "Me mostre o caminho mais rápido" é opção canônica do EIAH que pergunta o objetivo ANTES de listar páginas.
  if (params.isUnifiedEiah && !params.proposalMode && isDiscoveryOpeningLabel(params.trimmedInput)
    && params.trimmedInput.trim() === "Me mostre o caminho mais rápido") {
    return {
      kind: "help_reply", shouldCreateRun: false, content: EIAH_DISCOVERY_COPY.fastPath,
      launcherRouteIntent: "help", presentationRouteIntent: "help", eiahMode: "help", renderVariant: "simple_help",
      resolvedQuickReplies: [], persistIntent: { intent: "discovery_fast_path", confidenceFloor: 0.9 },
      frontDoorDiscoveryOpening: true,
    };
  }
  let localDecision = resolveLauncherLocalDecision({
    input: params.input,
    routeIntent: params.routeIntent,
    proposalMode: params.proposalMode,
    isUnifiedEiah: params.isUnifiedEiah,
    eiahMode: params.eiahMode,
    agentProfile: params.agentProfile,
    catalogAgents: params.catalogAgents,
    intentUnknown: params.intentUnknown,
    accessContext: params.accessContext,
  });
  let legalRecognized = Boolean(localDecision?.kind === "legal_context_entry" && isLegalRoutingQuestion(params.trimmedInput, true));
  if (localDecision?.kind === "contract_scope_clarification") {
    const clarification = localDecision;
    const continuity = resolveContractContextContinuity({
      previousRoute: params.previousAssistantSnapshot?.routeIntent,
      activeDomain: params.accessContext?.activeDomain,
    });
    const rerouted = continuity === "legal"
      ? buildLegalContextEntryDecision(params.input, params.catalogAgents)
      : continuity === "imob"
        ? resolveLauncherLocalDecision({
          input: params.input, routeIntent: "imob", proposalMode: params.proposalMode, isUnifiedEiah: params.isUnifiedEiah,
          eiahMode: params.eiahMode, agentProfile: params.agentProfile, catalogAgents: params.catalogAgents,
          intentUnknown: params.intentUnknown, accessContext: params.accessContext,
        })
        : null;
    // Encaminhamento informativo apenas: sem conteúdo informativo, volta ao esclarecimento (nunca cai no caminho de run).
    localDecision = rerouted?.content ? { ...rerouted, shouldCreateRun: false } : clarification;
    legalRecognized = localDecision.kind === "legal_context_entry";
  }
  // P11: a vertical reivindica o turno (consulta SOMENTE LEITURA no servidor, com acesso governado) quando a resposta local do Front
  // Door é apenas um palpite genérico (fallback, esclarecimento ou roteamento por palavra), nunca uma resposta exata de plataforma.
  // Nenhuma regra de vertical vive aqui: o servidor decide se o turno é dele; sem reivindicação o fluxo segue igual.
  // Não vale durante a revisão de proposta (FDC-03A).
  const verticalClaim = params.imobOperationalContinuation;
  // O produto instalado basta para perguntar (o servidor aplica registry/entitlement/permissão): a conversa pode estar ainda no EIAH.
  if (verticalClaim && params.isUnifiedEiah && params.routeIntent !== "proposal"
    && (verticalClaim.available || params.accessContext?.entitlements?.IMOB_INSTALLED === true)
    && !hasPendingProposalReview(verticalClaim.threadState)
    // P3.2: intenção jurídica já reconhecida (pedido explícito ou contexto jurídico recente) não é recapturada pela vertical.
    && !legalRecognized
    && (!localDecision || VERTICAL_CLAIMABLE_LOCAL_KINDS.has(localDecision.kind))) {
    if (await verticalClaim.consume("claim", params.trimmedInput) === true) return {
      kind: "imob_operational_continuation", turnConsumed: true, shouldCreateRun: false,
      launcherRouteIntent: "imob", presentationRouteIntent: "imob", eiahMode: "help", renderVariant: "guided_flow",
    };
  }
  const deterministicDecision = await resolveLauncherDeterministicTail(params, localDecision);
  // P3.2: necessidade profissional é identificada ANTES de consolidar resposta administrativa ou iniciar execução.
  // Gate estrutural (sem listas de profissões); pedidos explícitos de página, proposta da EIAH, execução, especialista
  // e handoff continuam no roteamento existente. A decisão determinística fica guardada para ser restaurada quando o
  // modelo classificar o turno como um desses pedidos; a descoberta em si nunca cria run.
  const discoveryGate = resolveFrontDoorDiscoveryGate({
    input: params.trimmedInput,
    isUnifiedEiah: params.isUnifiedEiah,
    proposalMode: params.proposalMode,
    routeIntent: params.routeIntent,
    hasReceptionSelection: Boolean(params.receptionSelection),
    localDecisionKind: localDecision?.kind ?? null,
    exactTutorIntent: hasExactEiahTutorIntentMatch(params.trimmedInput, true),
    explicitSpecialistRequest: Boolean(isLegalRoutingQuestion(params.trimmedInput, true) || explicitVerticalTransfer),
    previousDiscovery: params.previousAssistantSnapshot?.frontDoorDiscovery,
  });
  if (discoveryGate.claim) {
    const previous = params.previousAssistantSnapshot?.frontDoorDiscovery;
    return buildFrontDoorDiscoveryDecision<LauncherLocalDecision>({
      message: params.trimmedInput.trim().slice(0, 600),
      profile: previous?.status === "open" ? previous.profile : null,
      clarifications: previous?.status === "open" ? previous.clarifications : 0,
      facts: resolveDiscoveryAccessFacts({ catalogAgents: params.catalogAgents, accessContext: params.accessContext }),
      canonicalSegment: discoveryGate.canonicalSegment,
      canonicalCostScope: discoveryGate.canonicalCostScope,
      confirmedCostScope: previous?.status === "open" ? previous.costScope ?? null : null,
      deterministicDecision,
    }) as LauncherLocalDecision;
  }
  if (deterministicDecision?.persistIntent?.intent === "next_steps_generic") {
    return { ...deterministicDecision, frontDoorDiscoveryOpening: true };
  }
  // Etapa 1: decisão nula não concede autoridade. No EIAH unificado, fora do pedido explícito de execução
  // (rota do orquestrador) e do modo de proposta explícito, a ausência de decisão determinística vai para a recepção
  // semântica (interpreta, esclarece ou cai no fallback seguro) em vez de seguir para uma Run por omissão.
  if (!deterministicDecision && params.isUnifiedEiah && !params.proposalMode && params.routeIntent !== "orchestrator" && params.trimmedInput.trim()) {
    const previous = params.previousAssistantSnapshot?.frontDoorDiscovery;
    return buildFrontDoorDiscoveryDecision<LauncherLocalDecision>({
      message: params.trimmedInput.trim().slice(0, 600),
      profile: previous?.status === "open" ? previous.profile : null,
      clarifications: previous?.status === "open" ? previous.clarifications : 0,
      facts: resolveDiscoveryAccessFacts({ catalogAgents: params.catalogAgents, accessContext: params.accessContext }),
      deterministicDecision: null,
    }) as LauncherLocalDecision;
  }
  return deterministicDecision;
}

/** Roteamento determinístico existente (inalterado): resposta local, esclarecimento e proposta comercial; `null` segue para run. */
async function resolveLauncherDeterministicTail(
  params: Parameters<typeof resolveLauncherTurnDecision>[0],
  localDecision: LauncherLocalDecision | null,
): Promise<LauncherLocalDecision | null> {
  if (localDecision && !localDecision.shouldCreateRun && localDecision.content) {
    return localDecision;
  }

  const clarificationPrompt = buildLauncherClarificationPrompt({
    agentProfile: params.agentProfile,
    routeIntent: params.routeIntent,
    trimmedInput: params.trimmedInput,
    confidence: params.confidence,
  });
  if (clarificationPrompt) {
    return {
      kind: "clarification",
      shouldCreateRun: false,
      content: clarificationPrompt,
      launcherRouteIntent: params.routeIntent,
      presentationRouteIntent: params.routeIntent === "help" ? "help" : params.routeIntent,
      eiahMode:
        params.eiahMode ?? (params.routeIntent === "proposal" ? "proposal" : params.routeIntent === "orchestrator" ? "orchestrator" : "help"),
      renderVariant: "guided_flow",
    };
  }

  const proposalDecision = await resolveLauncherProposalDecision({
    input: params.input,
    routeIntent: params.routeIntent,
    proposalMode: params.proposalMode,
    eiahMode: params.eiahMode,
    agentProfile: params.agentProfile,
    previousUserMessage: params.previousUserMessage,
    previousAssistantMessage: params.previousAssistantMessage,
    previousAssistantSnapshot: params.previousAssistantSnapshot,
  });
  if (proposalDecision?.content) {
    return proposalDecision;
  }

  return null;
}

function buildOptimizedPrompt(input: string) {
  const cleaned = input.trim().replace(/\s+/g, " ");
  return [
    "Contexto: usuário precisa de uma resposta clara e acionável.",
    "Instruções: responda com estrutura, destaque próximos passos e evite jargão.",
    `Pedido: ${cleaned}`,
  ].join("\n");
}

function buildProposalAssistantPrompt(input: string, planHint?: string | null) {
  const cleaned = input.trim().replace(/\s+/g, " ");
  const normalizedPlanHint = planHint?.trim() ? planHint.trim() : "não informado";
  return [
    "Contexto: atendimento comercial do agente EIAH para solicitação de proposta.",
    "Objetivo: recomendar plano e responder perguntas de forma consultiva.",
    "Regras:",
    "- Responder em portugues claro, sem jargao desnecessario.",
    "- Sempre entregar: Resumo do cenario, Plano recomendado, 3 opcoes (economica, equilibrio, escala), Formula de preco, Proximos passos.",
    "- Se faltarem dados (usuarios/runs), perguntar no maximo 2 perguntas objetivas.",
    "- Quando houver dados, calcular usando: total = base + max(0,runs-includedRuns)*overageRun + max(0,users-includedUsers)*extraUser.",
    `Plano sugerido no fluxo de entrada: ${normalizedPlanHint}.`,
    `Pergunta do cliente: ${cleaned}`,
  ].join("\n");
}

function buildHelpAssistantPrompt(input: string, hits: EiahHelpQueryHit[]) {
  const cleaned = input.trim().replace(/\s+/g, " ");
  const knowledge =
    hits.length > 0
      ? hits
          .map(
            (hit, index) =>
              `[${index + 1}] ${hit.title} (${hit.sourcePath})\nTrecho: ${hit.snippet}`
          )
          .join("\n\n")
      : "Nenhum trecho relevante foi encontrado na base interna do EIAH.";

  return [
    "Contexto: voce e o EIAH em modo help.",
    "Objetivo: responder com base na documentacao oficial interna da plataforma EIAH.",
    "Regras:",
    "- Use os trechos documentais abaixo como fonte primaria.",
    "- Nao invente endpoints ou funcionalidades nao documentadas.",
    "- Se faltar informacao, diga explicitamente o que nao esta documentado.",
    "- Estruture em: Resumo, Como fazer, Limites/observacoes, Proximo passo.",
    "- So cite a base usada quando isso realmente ajudar o usuario.",
    `Pergunta do solicitante: ${cleaned}`,
    "Base interna consultada:",
    knowledge,
  ].join("\n");
}

export function buildConversationPersistencePolicy(params: {
  agentProfile: Agent | null;
  routeIntent: LauncherRouteIntent;
  requiresConfirmation: boolean;
  proposalMode: boolean;
}): ConversationPersistencePolicyInput {
  const triggers = new Set<ConversationPersistenceTrigger>([
    "delegation",
    "final_summary",
    "provenance_required",
  ]);

  if (params.requiresConfirmation) {
    triggers.add("approval_required");
    triggers.add("user_confirmed");
  }

  if (
    params.proposalMode ||
    params.routeIntent === "orchestrator" ||
    params.agentProfile?.knowledgePolicy?.llmUsageMode === "disallowed_for_critical_execution"
  ) {
    triggers.add("critical_execution");
  }

  return {
    mode: "ephemeral",
    ttlMinutes: params.routeIntent === "help" || params.routeIntent === "playbook" ? 60 : 180,
    promoteOn: [...triggers],
    persistSummary: true,
    persistShortTermMemory: false,
  };
}

export async function prepareLauncherRunExecution(params: {
  turnInput: string;
  effectiveInput: string;
  routeIntent: LauncherRouteIntent;
  eiahMode: EiahMode | null;
  isEiahHelpCenter: boolean;
  agentProfile: Agent | null;
  requiresConfirmation: boolean;
  planHint?: string | null;
  agentFallback: boolean;
}) {
  let helpHits: EiahHelpQueryHit[] = [];
  if (params.isEiahHelpCenter) {
    try {
      const knowledge = await apiQueryEiahHelp({ query: params.effectiveInput, topK: 6 });
      helpHits = knowledge.data.hits ?? [];
    } catch {
      helpHits = [];
    }
  }

  const prompt =
    params.eiahMode === "proposal"
      ? buildProposalAssistantPrompt(params.turnInput, params.planHint)
      : params.isEiahHelpCenter
      ? buildHelpAssistantPrompt(params.turnInput, helpHits)
      : buildOptimizedPrompt(params.turnInput);

  const conversationPersistence = buildConversationPersistencePolicy({
    agentProfile: params.agentProfile,
    routeIntent: params.routeIntent,
    requiresConfirmation: params.requiresConfirmation,
    proposalMode: params.eiahMode === "proposal",
  });

  return {
    helpHits,
    prompt,
    metadata: {
      source: "chat-agent-launcher",
      promptOptimized: params.eiahMode === "orchestrator",
      proposalMode: params.eiahMode === "proposal",
      eiahMode: params.eiahMode,
      conversationPersistence,
      requiresConfirmation: params.requiresConfirmation,
      provenancePolicy: params.agentProfile?.knowledgePolicy?.provenancePolicy ?? "none",
      proposalPlanHint: params.planHint ?? null,
      helpKnowledgeHits: helpHits.map((hit) => ({
        title: hit.title,
        sourcePath: hit.sourcePath,
        score: hit.score,
      })),
      originalPrompt: params.turnInput,
      agentFallback: params.agentFallback,
    },
    conversationPersistence,
  };
}

export function buildLauncherClarificationPrompt(params: {
  agentProfile: Agent | null;
  routeIntent: LauncherRouteIntent;
  trimmedInput: string;
  confidence: number;
}) {
  if (isAgentPresentationQuestion(params.trimmedInput)) return null;
  if (isEiahCapabilitiesQuestion(params.trimmedInput)) return null;
  if (isLegalRoutingQuestion(params.trimmedInput)) return null;
  if (
    (params.routeIntent === "help" || params.routeIntent === "playbook" || params.routeIntent === "imob") &&
    isDirectAnswerFriendlyQuestion(params.trimmedInput)
  ) {
    return null;
  }
  const clarificationPolicy = params.agentProfile?.uxContract?.clarificationPolicy ?? "minimal";
  const ambiguityStrategy = params.agentProfile?.cognitiveProfile?.ambiguityStrategy ?? "infer_conservatively";
  if (params.confidence >= 0.6 && ambiguityStrategy !== "ask_first") return null;
  if ((params.routeIntent === "help" || params.routeIntent === "playbook" || params.routeIntent === "imob") && params.confidence >= 0.45) return null;
  if (clarificationPolicy === "minimal" && ambiguityStrategy !== "ask_first") return null;

  const defaultCta = params.agentProfile?.uxContract?.defaultCTA?.trim();
  const ctaLine = defaultCta ? `\n\n**Próximo passo**\n${defaultCta}` : "";
  if (params.routeIntent === "proposal") {
    return [
      "**Preciso de uma clarificação rápida**",
      "Para evitar estimativa errada, confirme apenas o mínimo necessário:",
      "",
      "- Quantos usuários terão acesso?",
      "- Quantos runs/mês você estima?",
      ctaLine,
    ]
      .filter(Boolean)
      .join("\n");
  }
  if (clarificationPolicy === "strict") {
    return [
      "**Preciso de uma clarificação antes de avançar**",
      `Seu pedido foi: "${params.trimmedInput}".`,
      "",
      "Responda em uma frase dizendo:",
      "- objetivo principal",
      "- contexto ou página envolvida",
      "- resultado esperado",
      ctaLine,
    ]
      .filter(Boolean)
      .join("\n");
  }
  return [
    "**Quero confirmar o foco da resposta**",
    "Escolha uma direção para eu responder com mais precisão:",
    "",
    "- explicar rapidamente",
    "- montar próximos passos",
    "- avaliar risco ou decisão",
    ctaLine,
  ]
    .filter(Boolean)
    .join("\n");
}

function isRelatedToEiahTopic(input: string) {
  const normalized = normalizeIntentText(input);
  const productTerms = [
    "runs",
    "run",
    "agentes",
    "agente",
    "billing",
    "invoice",
    "imob",
    "marketplace",
    "perfil",
    "self-service",
    "site",
    "plataforma",
    "eiah",
  ];
  const proposalTerms = [
    "plano",
    "preco",
    "preço",
    "usuarios",
    "usuários",
    "runs/mes",
    "runs/mês",
    "trial",
    "demonstracao",
    "demonstração",
    "proposta",
  ];
  const usageTerms = ["como", "onde", "status", "simular", "rodar", "exemplo", "riscos", "proximos passos"];
  return [...productTerms, ...proposalTerms, ...usageTerms].some((term) => normalized.includes(term));
}

function buildChatRuntimeBlockedReply(agentProfile: Agent | null) {
  const blockedMessage = agentProfile?.chatCopy?.blockedMessages?.genericBlocked?.trim();
  if (blockedMessage) {
    return blockedMessage;
  }

  const displayName = getAgentDisplayName(agentProfile);
  const missingFields = agentProfile?.chatRuntime?.missingFields ?? [];
  const missingBlock =
    missingFields.length > 0 ? `\n\nCampos pendentes: ${missingFields.slice(0, 4).join(", ")}.` : "";

  return `O agente ${displayName} ainda nao esta habilitado para conversa neste workspace.${missingBlock}\n\nUse um agente com contrato de chat completo ou conclua o onboarding antes de habilitar este fluxo.`;
}

export function resolveEiahDecision(params: {
  input: string;
  routeIntent: LauncherRouteIntent;
  eiahMode: EiahMode;
  agentProfile: Agent | null;
  catalogAgents: Agent[];
  intentUnknown: boolean;
  accessContext?: LauncherAccessContext | null;
  conversationState?: ConversationState | null;
}): EiahDecision {
  const input = params.input.trim();
  const journey = resolveEiahJourneyContract({
    agentProfile: params.agentProfile,
    accessContext: params.accessContext,
  });
  if (params.eiahMode === "proposal" || params.routeIntent === "proposal") {
    return {
      kind: "needs_run",
      shouldCreateRun: true,
      launcherRouteIntent: params.routeIntent,
      presentationRouteIntent: params.routeIntent,
      eiahMode: params.eiahMode,
      renderVariant: "proposal",
    };
  }

  const priorityHelpDecision = resolveEiahPriorityHelpDecision({
    input,
    routeIntent: params.routeIntent,
    accessContext: params.accessContext,
  });
  if (priorityHelpDecision) {
    return priorityHelpDecision;
  }

  if (journey && (isJourneyEntryQuestion(input) || isPlatformSelfExplainQuestion(input))) {
    return {
      kind: "initial_journey",
      shouldCreateRun: false,
      content: buildEiahJourneyReply(journey),
      resolvedQuickReplies: filterResolvedEiahQuickReplies(journey.initialQuickReplies, params.accessContext),
      journeyContext: {
        frontDoorLabel: journey.frontDoorLabel,
        firstStepLabel: journey.firstStepLabel,
      },
      launcherRouteIntent: "help",
      presentationRouteIntent: "help",
      eiahMode: "help",
      renderVariant: "guided_flow",
      persistIntent: { intent: "product_explain", confidenceFloor: 0.84 },
    };
  }

  if (isPlatformSelfExplainQuestion(input)) {
    return {
      kind: "platform_self_explain",
      shouldCreateRun: false,
      content: buildPlatformSelfExplainReply(params.agentProfile),
      launcherRouteIntent: "help",
      presentationRouteIntent: "self_intro",
      eiahMode: "help",
      renderVariant: "self_intro",
      persistIntent: { intent: "product_explain", confidenceFloor: 0.82 },
    };
  }

  if (isAgentSignupHelpQuestion(input)) {
    return {
      kind: "agent_signup_help",
      shouldCreateRun: false,
      content: buildAgentSignupHelpReply(),
      launcherRouteIntent: "help",
      presentationRouteIntent: "help",
      eiahMode: "help",
      renderVariant: "simple_help",
      persistIntent: { intent: "product_explain", confidenceFloor: 0.8 },
    };
  }

  if (isDocumentationExplainQuestion(input)) {
    return {
      kind: "documentation_explain",
      shouldCreateRun: false,
      content: buildDocumentationExplainReply(),
      launcherRouteIntent: "help",
      presentationRouteIntent: "help",
      eiahMode: "help",
      renderVariant: "simple_help",
      persistIntent: { intent: "product_explain", confidenceFloor: 0.8 },
    };
  }

  if (isInternalTechnicalAccessQuestion(input)) {
    return {
      kind: "internal_technical_access",
      shouldCreateRun: false,
      content: buildInternalTechnicalAccessReply(),
      launcherRouteIntent: "help",
      presentationRouteIntent: "help",
      eiahMode: "help",
      renderVariant: "simple_help",
      persistIntent: { intent: "product_explain", confidenceFloor: 0.84 },
    };
  }

  if (isHostileInput(input)) {
    return {
      kind: "hostile_input",
      shouldCreateRun: false,
      content: buildHostileInputReply(),
      launcherRouteIntent: "help",
      presentationRouteIntent: "help",
      eiahMode: "help",
      renderVariant: "simple_help",
      persistIntent: { intent: "unknown", confidenceFloor: 0.78 },
    };
  }

  const specialistExplainTarget = resolveSpecialistExplainTarget(input);
  if (specialistExplainTarget) {
    const specialistAvailability = resolveSpecialistAvailability(params.catalogAgents, specialistExplainTarget.hints);
    return {
      kind: "agent_explain",
      shouldCreateRun: false,
      content: buildSpecialistExplainReply({
        definition: specialistExplainTarget,
        agent: specialistAvailability.agent,
        canReceiveHandoff: specialistAvailability.canReceiveHandoff,
      }),
      launcherRouteIntent: "help",
      presentationRouteIntent: "capabilities_summary",
      eiahMode: "help",
      renderVariant: "simple_help",
      persistIntent: { intent: "product_explain", confidenceFloor: 0.8 },
    };
  }

  // P3.2: execução pedida sobre contrato sem contexto de vertical — esclarece antes; pedir não autoriza; nenhum run.
  if (isContractExecutionWithoutVertical(input)) {
    return {
      kind: "contract_scope_clarification",
      shouldCreateRun: false,
      content: EIAH_CONTRACT_SCOPE_CLARIFICATION.content,
      resolvedQuickReplies: [...EIAH_CONTRACT_SCOPE_CLARIFICATION.quickReplies],
      launcherRouteIntent: "orchestrator",
      presentationRouteIntent: "orchestrator",
      eiahMode: "orchestrator",
      renderVariant: "guided_flow",
      persistIntent: { intent: EIAH_CONTRACT_SCOPE_CLARIFICATION.intentId, confidenceFloor: 0.9 },
    };
  }

  if (isLegalDataCollectionQuestion(input)) {
    return {
      kind: "legal_data_collection",
      shouldCreateRun: false,
      content: buildLegalDataCollectionReply(input),
      launcherRouteIntent: "help",
      presentationRouteIntent: "legal_handoff",
      eiahMode: "help",
      renderVariant: "simple_help",
      persistIntent: { intent: "agent_execute", confidenceFloor: 0.74 },
    };
  }

  if (isLegalRoutingQuestion(input)) {
    return buildLegalContextEntryDecision(input, params.catalogAgents);
  }

  if (isEiahCapabilitiesQuestion(input)) {
    const content = input.includes("qual agente") || input.includes("especialista")
      ? buildSuggestedAgentReply(params.catalogAgents, {
          canSuggestAgent,
          normalizeAgentKey,
        })
      : buildEiahCapabilitiesSummary(params.agentProfile);
    return {
      kind: "capabilities_summary",
      shouldCreateRun: false,
      content,
      launcherRouteIntent: "help",
      presentationRouteIntent: "capabilities_summary",
      eiahMode: "help",
      renderVariant: "simple_help",
      persistIntent: { intent: "product_explain", confidenceFloor: 0.8 },
    };
  }

  if (isFlowGuidanceQuestion(input)) {
    return {
      kind: "orchestrator_guidance",
      shouldCreateRun: false,
      content: buildOrchestratorGuidanceReply(),
      launcherRouteIntent: "orchestrator",
      presentationRouteIntent: "orchestrator",
      eiahMode: "orchestrator",
      renderVariant: "guided_flow",
      persistIntent: { intent: "agent_execute", confidenceFloor: 0.76 },
    };
  }

  if (isAgentPresentationQuestion(input)) {
    return {
      kind: "self_intro",
      shouldCreateRun: false,
      content: buildDeterministicAgentOverviewReply(params.agentProfile) ?? buildContextualFallback(),
      launcherRouteIntent: "help",
      presentationRouteIntent: "self_intro",
      eiahMode: "help",
      renderVariant: "self_intro",
      persistIntent: { intent: "product_explain", confidenceFloor: 0.78 },
    };
  }

  if (params.routeIntent === "playbook") {
    return {
      kind: "playbook_reply",
      shouldCreateRun: false,
      content: buildDeterministicPlaybookReply(),
      launcherRouteIntent: "playbook",
      presentationRouteIntent: "playbook",
      eiahMode: "help",
      renderVariant: "simple_help",
    };
  }

  if (params.routeIntent === "help") {
    const directHelp = buildDeterministicHelpReply(input);
    if (directHelp) {
      return {
        kind: "help_reply",
        shouldCreateRun: false,
        content: directHelp,
        conversationState: buildHelpConversationState({
          intent: {
            intentId: "deterministic_help",
            confidence: 0.78,
            scopeHint: "global",
          },
          responseType: "resolved",
          content: directHelp,
          quickReplies: [],
        }),
        launcherRouteIntent: "help",
        presentationRouteIntent: "help",
        eiahMode: "help",
        renderVariant: "simple_help",
      };
    }

    if (params.intentUnknown || !isRelatedToEiahTopic(input)) {
      return {
        kind: "contextual_fallback",
        shouldCreateRun: false,
        content: buildContextualFallback(),
        conversationState: buildHelpConversationState({
          intent: {
            intentId: null,
            confidence: 0.6,
            scopeHint: "global",
          },
          responseType: "not_found",
          content: buildContextualFallback(),
          quickReplies: [],
        }),
        launcherRouteIntent: "help",
        presentationRouteIntent: "help",
        eiahMode: "help",
        renderVariant: "simple_help",
        persistIntent: { intent: "unknown" },
      };
    }
  }

  if (params.intentUnknown) {
    return {
      kind: "contextual_fallback",
      shouldCreateRun: false,
      content: buildContextualFallback(),
      conversationState: buildHelpConversationState({
        intent: {
          intentId: null,
          confidence: 0.6,
          scopeHint: "global",
        },
        responseType: "not_found",
        content: buildContextualFallback(),
        quickReplies: [],
      }),
      launcherRouteIntent: "help",
      presentationRouteIntent: "help",
      eiahMode: "help",
      renderVariant: "simple_help",
      persistIntent: { intent: "unknown" },
    };
  }

  return {
    kind: "needs_run",
    shouldCreateRun: true,
    launcherRouteIntent: params.routeIntent,
    presentationRouteIntent: params.routeIntent,
    eiahMode: params.eiahMode,
    renderVariant: params.routeIntent === "orchestrator" ? "guided_flow" : "simple_help",
  };
}

export function resolveLauncherLocalDecision(params: {
  input: string;
  routeIntent: LauncherRouteIntent;
  proposalMode: boolean;
  isUnifiedEiah: boolean;
  eiahMode: EiahMode | null;
  agentProfile: Agent | null;
  catalogAgents: Agent[];
  intentUnknown: boolean;
  accessContext?: LauncherAccessContext | null;
}): LauncherLocalDecision | null {
  if (params.agentProfile?.chatRuntime?.chatEnabled === false) {
    return {
      kind: "chat_runtime_blocked",
      shouldCreateRun: false,
      content: buildChatRuntimeBlockedReply(params.agentProfile),
      launcherRouteIntent: "help",
      presentationRouteIntent: "help",
      eiahMode: "help",
      renderVariant: "simple_help",
      persistIntent: { intent: "unknown", confidenceFloor: 1 },
    };
  }

  if (params.isUnifiedEiah) {
    return resolveEiahDecision({
      input: params.input,
      routeIntent: params.routeIntent,
      eiahMode: params.eiahMode ?? "help",
      agentProfile: params.agentProfile,
      catalogAgents: params.catalogAgents,
      intentUnknown: params.intentUnknown,
      accessContext: params.accessContext,
    });
  }

  if (isPlatformUiExplainQuestion(params.input)) {
    return {
      kind: "platform_ui_redirect",
      shouldCreateRun: false,
      content: buildPlatformSwitchOfferReply(),
      resolvedQuickReplies: ["Sim", "Não"],
      launcherRouteIntent: "help",
      presentationRouteIntent: "help",
      eiahMode: "help",
      renderVariant: "simple_help",
      persistIntent: { intent: "product_explain", confidenceFloor: 0.84 },
      agentSwitchRequest: {
        targetAgentId: "EIAH",
        replayInput: params.input.trim(),
        trigger: "affirmative",
      },
    };
  }

  const normalizedId = normalizeAgentKey(params.agentProfile?.id ?? "");
  const normalizedName = normalizeIntentText(params.agentProfile?.name ?? "");

  if (normalizedId === "j360" || normalizedName.includes("juridico")) {
    return {
      ...resolveJuridicoDecision({
        input: params.input,
        agentProfile: params.agentProfile,
        intentUnknown: params.intentUnknown,
      }, {
        isPresentationQuestion,
        buildDeterministicAgentOverviewReply,
        buildAgentCapabilitiesReply,
      }),
      launcherRouteIntent: "help",
    };
  }

  if (normalizedId.replace(/-/g, "") === "finnexus" || normalizedName.includes("finnexus")) {
    return {
      ...resolveFinNexusDecision({
        input: params.input,
        agentProfile: params.agentProfile,
        intentUnknown: params.intentUnknown,
      }, {
        isPresentationQuestion,
        buildDeterministicAgentOverviewReply,
        buildAgentCapabilitiesReply,
      }),
      launcherRouteIntent: "help",
    };
  }

  if (normalizedId === "guardian" || normalizedName.includes("guardian")) {
    return {
      ...resolveGuardianDecision({
        input: params.input,
        agentProfile: params.agentProfile,
        intentUnknown: params.intentUnknown,
      }, {
        isPresentationQuestion,
        buildDeterministicAgentOverviewReply,
        buildAgentCapabilitiesReply,
      }),
      launcherRouteIntent: "help",
    };
  }

  if (normalizedId === "aadv" || normalizedName.includes("aadv")) {
    return {
      ...resolveAadvDecision({
        input: params.input,
        agentProfile: params.agentProfile,
        intentUnknown: params.intentUnknown,
      }, {
        isPresentationQuestion,
        buildDeterministicAgentOverviewReply,
        buildAgentCapabilitiesReply,
      }),
      launcherRouteIntent: "help",
    };
  }

  if (isAgentPresentationQuestion(params.input)) {
    const overviewReply = buildAgentOverviewReply(params.agentProfile);
    if (overviewReply) {
      return {
        kind: "self_intro",
        shouldCreateRun: false,
        content: overviewReply,
        launcherRouteIntent: "help",
        presentationRouteIntent: "self_intro",
        renderVariant: "self_intro",
      };
    }
  }

  return null;
}

export type ImobRuntimeShadowQuickSummary = {
  label: string;
  stage: "handoff" | "clarification";
} | null;

/**
 * Governed engine-layer mapping from the IMOB runtime shadow state to a
 * short, render-only, redacted summary label. Returns null when there is
 * nothing safe/useful to show — route disabled/unreachable, blocked,
 * not_applicable, or an intermediate "candidate" state without a confirmed
 * handoff. The label never interpolates any field from the shadow state
 * other than `stage`, so it cannot leak tenant/workspace/governance/refs
 * even if a future backend response were to include them by mistake.
 *
 * This function does not decide anything about vertical/handoff identity —
 * it only translates an already-governed backend decision into a safe
 * label. It is not called from ChatAgentLauncher.tsx in this PR: the
 * launcher remains render-only and this wiring is not yet part of the live
 * conversation render path.
 */
export function resolveImobRuntimeShadowQuickSummary(
  result: ImobRuntimeShadowFetchResult,
): ImobRuntimeShadowQuickSummary {
  if (!result.available) return null;

  if (result.state.stage === "handoff") {
    return { label: "IMOB (shadow): pré-visualização de inventário disponível", stage: "handoff" };
  }
  if (result.state.stage === "clarification") {
    return { label: "IMOB (shadow): aguardando confirmação para pré-visualizar inventário", stage: "clarification" };
  }
  return null;
}

/**
 * Engine-layer entry point: fetches the IMOB runtime shadow state (via the
 * fail-closed client) and governs it down to a render-only quick summary.
 * Degrades safely to null on any failure — network error, disabled route
 * (flag OFF), or an unexpected shadow stage.
 */
export async function resolveImobRuntimeShadowRenderState(
  request: ImobRuntimeShadowEngineRequest,
): Promise<ImobRuntimeShadowQuickSummary> {
  const result = await fetchImobRuntimeShadowState(request);
  return resolveImobRuntimeShadowQuickSummary(result);
}

/**
 * Fail-closed gate for the live turn flow: only ever attempts the shadow
 * call when the turn's own routeIntent is already "imob" (a signal the
 * engine already computed elsewhere — this does not add a new IMOB
 * heuristic) and when tenantId/workspaceId are present. No governance is
 * evaluated on the frontend yet, so every request built here honestly
 * declares "not_evaluated" for registry/rbac/entitlement/policy/hitl — the
 * backend's own contract already fails such requests closed
 * (VERTICAL_GOVERNANCE_NOT_EVALUATED), which is the correct behavior until
 * a real governance evaluation exists upstream.
 */
export async function resolveImobRuntimeShadowSummaryForTurn(params: {
  routeIntent: LauncherRouteIntent;
  tenantId?: string | null;
  workspaceId?: string | null;
}): Promise<ImobRuntimeShadowQuickSummary> {
  if (params.routeIntent !== "imob") return null;
  if (!params.tenantId || !params.workspaceId) return null;

  return resolveImobRuntimeShadowRenderState({
    intent: { verticalId: "imob", capabilityId: "inventory.preview" },
    confidenceSignals: { verticalEvidence: "explicit", capabilityEvidence: "contextual", competingIntent: false },
    registry: {
      version: "vertical.registry.v1",
      registryVersion: "frontdoor-not-evaluated",
      scope: { tenantId: params.tenantId, workspaceId: params.workspaceId },
      verticals: [],
    },
    handoffId: `frontdoor-imob-shadow-${params.tenantId}-${params.workspaceId}`,
    governance: {
      tenantId: params.tenantId,
      workspaceId: params.workspaceId,
      scope: "imob:inventory:read",
      registry: { decision: "not_evaluated" },
      rbac: { decision: "not_evaluated" },
      entitlement: { decision: "not_evaluated" },
      policy: { decision: "not_evaluated" },
      hitl: { status: "not_evaluated" },
    },
  });
}

/**
 * Pure, render-only enrichment: takes an already-computed launcher decision
 * and, only when it has renderable content, appends an already-resolved
 * IMOB shadow summary label to it. Never mutates the decision object,
 * never decides anything about vertical/handoff identity, never fetches
 * directly (delegates to resolveImobRuntimeShadowSummaryForTurn). Returns
 * the original decision unchanged whenever there is nothing safe to add.
 */
export async function enrichLauncherDecisionWithImobRuntimeShadow(
  decision: LauncherLocalDecision | null,
  context: { tenantId?: string | null; workspaceId?: string | null },
): Promise<LauncherLocalDecision | null> {
  if (!decision || !decision.content) return decision;

  const summary = await resolveImobRuntimeShadowSummaryForTurn({
    routeIntent: decision.launcherRouteIntent,
    tenantId: context.tenantId,
    workspaceId: context.workspaceId,
  });

  if (!summary) return decision;

  return { ...decision, content: `${decision.content}\n\n${summary.label}` };
}
