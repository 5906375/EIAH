import type { ImobCrmPropertyType } from "./crm/imobCrmPropertyTypes";
import type { ImobReasonCode } from "./control/imobReasonCodeCatalog";
import type { ImobAgentActivityEvent } from "./agents/imobAgentActivity";
import type { ImobCanonicalLocation } from "./imobGeoCanonicalizer";
import type { ImobActionKey, ImobEntityKey } from "./imobActionCatalog";
import type {
  ImobCapabilityCategory,
  ImobCapabilityExecutionMode,
  ImobCapabilityRiskTier,
  ImobCapabilityRolloutStage,
  ImobCapabilityStatus,
} from "./imobCapabilityRegistry";

import type { ImobKnowledgeContext } from "./imobKnowledgeEngine";

export type ImobConversationMode = "consult" | "search" | "execute" | "search_knowledge" | "blocked";

export type ImobBackingSpecialistKey =
  | "commercial_intelligence"
  | "daily_ops"
  | "legal"
  | "financial"
  | "audit";

export type ImobChatWidgetKind =
  | "commercial_home"
  | "daily_routine"
  | "inventory_showcase"
  | "lead_summary"
  | "case_summary"
  | "proposal_summary"
  | "document_checklist"
  | "print_bundle"
  | "contract_intake_draft"
  | "contract_intake_result";

export type ImobBackingSpecialistContract = {
  key: ImobBackingSpecialistKey;
  primaryAgentId: string;
  responsibility: string;
  visibleToUserByDefault: false;
  escalationTriggers: string[];
};

export type ImobBackingSpecialistOutputType =
  | "advice"
  | "validation"
  | "evidence"
  | "financial_check"
  | "operational_support";

export type ImobBackingSpecialistReasonCode = ImobReasonCode;

/**
 * Disponibilidade REAL do especialista candidato no workspace (verificação canônica de agents.ts).
 * Ausente = candidato ainda não avaliado. Qualquer valor diferente de "available" nunca é apresentado como acionável.
 */
export type ImobBackingSpecialistAvailability = "available" | "unavailable" | "unverified";

export type ImobResolvedBackingSpecialist = ImobBackingSpecialistContract & {
  availability?: ImobBackingSpecialistAvailability;
  rationale: string;
  reasonCode?: ImobBackingSpecialistReasonCode;
  suggestedAction?: string | null;
  urgency?: "low" | "medium" | "high" | null;
  outputType?: ImobBackingSpecialistOutputType;
  requiredContext?: string[];
  ownershipBoundary?: string | null;
};

export type ImobChatExperienceContract = {
  sourceOfTruth: "imob_orchestrator_contract";
  visibleAgentId: "IMOB";
  dashboardRole: "managerial_console";
  marketplaceRole: "activation_only";
  widgets: ImobChatWidgetKind[];
  backingSpecialists: ImobBackingSpecialistContract[];
};

export type ImobContractIntakeRuntimePolicy = {
  actionId: "imob.contract.intake";
  operationalState: "kill_switch_controlled";
  defaultEnabled: false;
  flagScope: "tenant_workspace";
  failMode: "closed";
  reasonCode: "VERTICAL_CAPABILITY_NOT_AVAILABLE";
  blockingCondition: "pending_pr1c_atomic_dispatch";
  retryable: false;
  httpStatus: 503;
  message: string;
};

export type ImobConversationIntent =
  | "discover_rent"
  | "discover_sale"
  | "refine_search"
  | "knowledge_search"
  | "operational";

export type ImobPropertyType = ImobCrmPropertyType | null;

export type ImobSearchSlots = {
  goal: "locacao" | "venda" | "aluguel_por_temporada" | null;
  city: string | null;
  region: string | null;
  neighborhood: string | null;
  budgetMax: number | null;
  bedrooms: number | null;
  bathrooms: number | null;
  propertyType: ImobPropertyType;
};

export type ImobPendingSlot =
  | "none"
  | "city"
  | "budget"
  | "bedrooms"
  | "bathrooms"
  | "propertyType";

export type ImobThreadConversationState = {
  slots: ImobSearchSlots;
  mode: ImobConversationMode;
  pendingSlot: ImobPendingSlot;
  resultOffset: number;
  operational?: ImobOperationalState | null;
};

export type ImobIntent = "capture" | "match" | "lead" | "visit" | "listing" | "documents" | "proposal" | "deal" | "contract" | "rules" | "commission" | "adjustment";

export const IMOB_OPERATIONAL_FLOWS = [
  "owner.dedupe_review",
  "owner.create",
  "property.create",
  "property.market_scan",
  "listing.activate",
  "lead.qualify",
  "visit.schedule",
  "documents.collect",
  "proposal.create",
  "deal.review",
  "contract.prepare",
  "rules.configure",
  "commission.settle",
  "adjustment.apply",
] as const;

export type ImobOperationalFlow = (typeof IMOB_OPERATIONAL_FLOWS)[number];

export function isImobOperationalFlow(value: unknown): value is ImobOperationalFlow {
  return typeof value === "string" && (IMOB_OPERATIONAL_FLOWS as readonly string[]).includes(value);
}

export type ImobPendingActionStatus =
  | "awaiting_confirmation"
  | "confirmed"
  | "expired"
  | "cancelled"
  | "failed_closed";

export type ImobPendingActionEntityType =
  | "owner"
  | "property"
  | "lead"
  | "visit"
  | "listing"
  | "documents"
  | "proposal"
  | "deal"
  | "contract"
  | "commission";

export type ImobPendingActionSource = "command-center" | "chat";

export type ImobPendingAction = {
  actionId: string;
  sourceActionId: string;
  caseId: string;
  threadId: string;
  reasonCode?: ImobReasonCode | null;
  status: ImobPendingActionStatus;
  createdAt: string;
  expiresAt?: string | null;
  entityType: ImobPendingActionEntityType;
  journey: ImobCaseJourneyType;
  source: ImobPendingActionSource;
};

export type ImobOwnerPersona = "proprietario" | "vendedor" | "locador";

export type ImobOwnerDraft = {
  ownerPersona: ImobOwnerPersona;
  ownerName: string | null;
  ownerEmail: string | null;
  ownerPhone: string | null;
  ownerDocument: string | null;
};

export type ImobLeadPersona = "lead" | "comprador" | "locatario";

export type ImobLeadDiscoveryUrgency = "low" | "medium" | "high";

export type ImobLeadBudgetFlexibility = "strict" | "moderate" | "flexible";

export type ImobLeadDecisionMaker = "solo" | "shared" | "third_party";

export type ImobLeadDiscoverySignalKey =
  | "urgency"
  | "painPoint"
  | "motivation"
  | "budgetFlexibility"
  | "decisionMaker"
  | "timeline";

export type ImobLeadDiscoverySignals = {
  urgency: ImobLeadDiscoveryUrgency | null;
  painPoint: string | null;
  motivation: string | null;
  budgetFlexibility: ImobLeadBudgetFlexibility | null;
  decisionMaker: ImobLeadDecisionMaker | null;
  timeline: string | null;
  pendingSignals: ImobLeadDiscoverySignalKey[];
};

export type ImobLeadDraft = {
  leadPersona: ImobLeadPersona;
  leadName: string | null;
  leadEmail: string | null;
  leadPhone: string | null;
  desiredGoal: "locacao" | "venda" | "aluguel_por_temporada" | null;
  desiredCity: string | null;
  desiredCityCanonical?: ImobCanonicalLocation | null;
  budgetMax: number | null;
  discoverySignals?: ImobLeadDiscoverySignals | null;
};

export type ImobProposalDraft = {
  buyerName: string | null;
  buyerEmail: string | null;
  buyerPhone: string | null;
  propertyId: string | null;
  offerAmount: number | null;
  counterofferAmount: number | null;
  contractType: "rent" | "sale" | "management" | null;
  negotiationStatus: "counteroffer_required" | "awaiting_response" | "accepted" | "rejected" | null;
  approvalRequired: boolean;
  approvalStatus: "pending" | "approved" | "rejected" | null;
};

export type ImobPropertyDraft = {
  propertyId: string | null;
  propertyType: ImobPropertyType;
  goal: "locacao" | "venda" | "aluguel_por_temporada" | null;
  cep: string | null;
  city: string | null;
  cityCanonical?: ImobCanonicalLocation | null;
  neighborhood: string | null;
  bedrooms: number | null;
  bathrooms: number | null;
  address: string | null;
  /** Nome do proprietário citado na frase ("… no proprietário Carlos"); o cliente escolhe o cadastro existente. */
  ownerNameHint?: string | null;
  /** Identificações estruturadas pelo intake IMOB, singulares ou múltiplas, ainda sem autorização de cadastro. */
  unitLabels?: string[] | null;
  origin?: {
    source: string;
    sourceId: string;
    providerId: string;
    retrievedAt: string;
    scanId: string;
  } | null;
};

export type ImobMarketScanContext = {
  cities: string[];
  cityCandidates: string[];
  uf: string | null;
  goals: string[];
  goalCandidates: string[];
  propertyTypes: ImobCrmPropertyType[];
  bedrooms: number[];
  priceRange: {
    min: number | null;
    max: number | null;
    currency: "BRL";
    period: "monthly" | "daily" | "total" | null;
    confidence: "high" | "medium" | "low";
    ambiguityReason?: string | null;
  } | null;
  readOnly: true;
  limitPerGroup: number;
};

export type ImobMarketScanResultItem = {
  source: string;
  sourceId: string;
  providerId: string;
  retrievedAt: string;
  city: string;
  uf?: string | null;
  goal: string;
  propertyType?: ImobCrmPropertyType | null;
  bedrooms?: number | null;
  price?: number | null;
  areaM2?: number | null;
  priceAreaM2?: number | null;
  currency?: "BRL" | null;
  neighborhood?: string | null;
  address?: string | null;
  title?: string | null;
  url?: string | null;
};

export type ImobMarketScanResultGroup = {
  city: string;
  goal: string;
  propertyType?: ImobCrmPropertyType | null;
  bedrooms?: number | null;
  items: ImobMarketScanResultItem[];
};

export type ImobMarketScanResultSnapshot = {
  scanId: string;
  providerId: string;
  sourceStatus: "completed" | "empty" | "unavailable";
  totalItems: number;
  groups: ImobMarketScanResultGroup[];
  readOnly: true;
  generatedAt: string;
  sourceDataQuality?: {
    status: "pass" | "degraded" | "blocked";
    fillRate: {
      price: number;
      areaM2: number;
      priceAreaM2: number;
    };
    confidencePenalty: number;
    reasonCodes: string[];
    message: string;
  } | null;
  intelligence?: {
    comparableCount: number;
    comparableSources?: Array<{
      providerId: string;
      source: string;
      count: number;
    }> | null;
    priceRange?: {
      min: number;
      max: number;
      currency: "BRL";
    } | null;
    liquidityScore: number;
    pricingRisk: "low" | "medium" | "high" | "unknown";
    sourceCoverageScore: number;
    confidenceScore: number;
    confidenceBand?: "high" | "medium" | "low" | "unknown";
  } | null;
};

export type ImobMarketSourceAccessMode =
  | "official_api"
  | "partner_feed"
  | "licensed_provider"
  | "internal_crm"
  | "tenant_inventory_import"
  | "manual_input"
  | "public_web_assisted";

export type ImobSourceAccessDecisionReasonCode =
  | "SOURCE_NOT_AUTHORIZED"
  | "SOURCE_TERMS_NOT_ACCEPTED"
  | "LOGIN_REQUIRED_SOURCE"
  | "CAPTCHA_BYPASS_BLOCKED"
  | "PAYWALL_BYPASS_BLOCKED"
  | "PII_EXPOSURE_RISK"
  | "BULK_SCRAPING_BLOCKED"
  | "OPERATION_NOT_ALLOWED"
  | "TENANT_CREDENTIAL_REQUIRED"
  | "TENANT_SCOPE_REQUIRED"
  | "WORKSPACE_SCOPE_REQUIRED";

export type ImobSourceAccessDecisionSnapshot =
  | {
      allowed: true;
      decision: "allowed_authorized" | "allowed_public_assisted" | "allowed_manual";
      sourceId: string;
      accessMode: ImobMarketSourceAccessMode;
      confidenceCap: number;
      piiPolicy: "mask" | "exclude";
      rateLimitProfile: "strict" | "standard";
      termsMode: "accepted" | "not_required";
    }
  | {
      allowed: false;
      decision: "blocked_fail_closed";
      sourceId: string;
      requestedMode: ImobMarketSourceAccessMode;
      reasonCode: ImobSourceAccessDecisionReasonCode;
      message: string;
    };

export type ImobMarketScanDisclosure = {
  coverage: "authorized_source" | "limited_public_web_sample" | "manual_input" | "unavailable";
  confidenceCap: number;
  limitations: string[];
};

export type ImobMarketScanRunSnapshot = {
  runId: string;
  tenantId: string;
  workspaceId: string;
  caseId?: string | null;
  status:
    | "requested"
    | "authorization"
    | "fetch"
    | "normalization"
    | "matching"
    | "scoring"
    | "recommendation"
    | "completed"
    | "blocked"
    | "failed";
  accessMode?: ImobMarketSourceAccessMode | null;
  sourceIds: string[];
  queryHash: string;
  evidenceBundleId?: string | null;
  sourceAccessDecision?: ImobSourceAccessDecisionSnapshot | null;
  disclosure?: ImobMarketScanDisclosure | null;
};

export type ImobOperationalOpportunity = {
  opportunityId: string;
  recommendedAction:
    | "captar"
    | "ajustar_preco"
    | "campanha"
    | "nao_seguir"
    | "pedir_documento"
    | "pedir_autorizacao";
  confidenceScore: number;
  sourceCoverageScore?: number | null;
  priceRange?: {
    min: number;
    max: number;
    currency: "BRL";
  } | null;
  liquidityScore?: number | null;
  pricingRisk?: "low" | "medium" | "high" | "unknown";
  nextStep: string;
  requiresHumanApproval: true;
  evidenceBundleId?: string | null;
};

export type ImobMarketScanSelection = {
  status: "pending_confirmation";
  scanId: string;
  source: string;
  sourceId: string;
  providerId: string;
  retrievedAt: string;
  city: string;
  goal: string;
  propertyType?: ImobCrmPropertyType | null;
  bedrooms?: number | null;
  price?: number | null;
  currency?: "BRL" | null;
  neighborhood?: string | null;
  address?: string | null;
  title?: string | null;
  url?: string | null;
};

export type ImobVisitDraft = {
  propertyId: string | null;
  /** Texto livre informado pelo usuário quando não há ID numérico resolvido. Precisa de lookup no DB antes de liberar agendamento. */
  propertyTextCandidate?: string | null;
  visitorName: string | null;
  visitorPhone: string | null;
  preferredDate: string | null;
  preferredWindow: "manha" | "tarde" | "noite" | null;
  status?: "pending_confirmation" | "scheduled" | "awaiting_reschedule" | "cancel_requested" | null;
  outcome?: "proposal_ready" | "follow_up_required" | "reengagement_required" | null;
};

export type ImobFollowUpDraft = {
  status: "pending" | "awaiting_response" | "reengagement_required" | null;
  trigger: "post_visit" | "no_response" | "post_visit_objection" | "decision_window" | "generic" | null;
  suggestedChannel: "internal" | "whatsapp" | "phone" | "email" | null;
};

export type ImobListingDraft = {
  propertyId: string | null;
  listingTitle: string | null;
  publicationChannels: string[];
  askingPrice: number | null;
  publicationGoal: "locacao" | "venda" | null;
};

export type ImobDocumentDraft = {
  referenceId: string | null;
  subjectType: "owner" | "property" | "lead" | "proposal" | "contract" | null;
  documentTypes: string[];
  deliveryChannel: "upload" | "email" | "whatsapp" | "drive" | null;
};

export type ImobContractDraft = {
  propertyId: string | null;
  ownerName: string | null;
  counterpartyName: string | null;
  contractType: "rent" | "sale" | "management" | null;
  documentPacketStatus: "pending" | "ready" | null;
  handoffTarget: "LEGAL" | null;
  approvalRequired: boolean;
};

export type ImobRulesDraft = {
  propertyId: string | null;
  propertyFinality: "aluguel_por_temporada" | "locacao" | "venda" | null;
  checkin: string | null;
  checkout: string | null;
  minHospedes: number | null;
  maxHospedes: number | null;
  regras: string | null;
  outrasRegras: string | null;
};

export type ImobDealDraft = {
  dealId: string | null;
  propertyId: string | null;
  reviewStage: "proposal" | "documentation" | "contract" | "closing" | null;
  blockers: string[];
  handoffTarget: "LEGAL" | "FINANCE" | "IMOB_OPS" | null;
  approvalRequired: boolean;
};

export type ImobCommissionDraft = {
  dealId: string | null;
  brokerRef: string | null;
  amountCents: number | null;
  settlementStatus: "pending" | "ready" | "paid" | null;
  payoutChannel: "pix" | "ted" | "boleto" | null;
  approvalRequired: boolean;
};

export type ImobCampaignDraft = {
  propertyId: string | null;
  campaignRef: string | null;
  objective: "capture_owner" | "promote_listing" | "reengage_lead" | "promote_imob_crm" | null;
  publicationChannels: string[];
  approvalRequired: boolean;
  approvalStatus: "pending" | "approved" | null;
  policyStatus: "pending" | "ready" | null;
  consentStatus: "pending" | "ready" | null;
  evidenceStatus: "pending" | "ready" | null;
  activationStatus: "draft" | "ready" | "published" | "sent" | null;
};

export type ImobMissionContext = {
  mission:
    | "capture_seasonal_property"
    | "capture_rental_property"
    | "capture_sale_property"
    | "qualify_lead"
    | "schedule_visit"
    | "collect_documents"
    | "prepare_contract"
    | "settle_commission"
    | "commercial_activation"
    | "case_review";
  defaultGoal?: "aluguel_por_temporada" | "locacao" | "venda" | null;
  startedFromMessage?: string | null;
  recipeId?: string | null;
  lockedUntilExplicitChange: boolean;
};

/** Conversational question only: never an approval or an execution credential. */
export type ImobProposalContinuityV1 = {
  version: "v1";
  phase: "review" | "clarification";
  pending: {
    ref: string;
    subject: "proposalDraft";
    purpose: "review_data" | "identify_correction";
    expectedResponse: "affirmation_or_correction" | "correction_details";
    caseId: string;
    threadId: string;
    draftRef: string;
    /** Correlation to the live interaction; never an authorization credential. */
    contextRef: string;
    expiresAt: string | null;
  } | null;
};

export type ImobOperationalState = {
  flow: ImobOperationalFlow;
  status: "collecting" | "ready_for_review";
  outcome?: "created" | "updated" | "deduped_update" | "blocked" | "waiting_input" | null;
  pendingFields: string[];
  pendingAction?: ImobPendingAction | null;
  continuity?: ImobProposalContinuityV1 | null;
  leadStatus?: "draft" | "incomplete" | "qualified" | "blocked" | null;
  nextAction?:
    | "ask_missing_lead_field"
    | "link_lead_to_property"
    | "advance_commercial_step"
    | "consult_case"
    | null;
  missionContext?: ImobMissionContext;
  dedupeSelection?: {
    entity: "owner" | "lead" | "property";
    resolution: "update_existing" | "create_new" | "list_existing" | "pending_choice";
    selectedId?: string | null;
    selectedRef?: string | null;
    selectedName?: string | null;
  };
  ownerDraft?: ImobOwnerDraft;
  propertyDraft?: ImobPropertyDraft;
  marketScanContext?: ImobMarketScanContext;
  marketScanRun?: ImobMarketScanRunSnapshot;
  marketScanResult?: ImobMarketScanResultSnapshot;
  marketScanOpportunity?: ImobOperationalOpportunity | null;
  marketScanSnapshot?: ImobMarketScanResultSnapshot;
  marketScanSelection?: ImobMarketScanSelection | null;
  leadDraft?: ImobLeadDraft;
  visitDraft?: ImobVisitDraft;
  followUpDraft?: ImobFollowUpDraft;
  listingDraft?: ImobListingDraft;
  campaignDraft?: ImobCampaignDraft;
  documentDraft?: ImobDocumentDraft;
  proposalDraft?: ImobProposalDraft;
  dealDraft?: ImobDealDraft;
  contractDraft?: ImobContractDraft;
  rulesDraft?: ImobRulesDraft;
  commissionDraft?: ImobCommissionDraft;
};

export type ImobKnowledgeSourceFilter = "drive" | "upload" | "web" | "internal_doc";

export type ImobAccessContext = {
  tenantId?: string | null;
  workspaceId?: string | null;
  entitlements?: {
    REAL_ESTATE_CORE?: boolean;
    IMOB_INSTALLED?: boolean;
  } | null;
};

import type { ParsedImobIntent } from "./imobIntentCatalog";
import type { ImobPropertyUnitIntake } from "@eiah/contracts";

export type ImobResolveTurnRequest = {
  propertyUnitIntake?: ImobPropertyUnitIntake;
  message: string;
  semanticIntent?: ParsedImobIntent | null;
  semanticIntentSource?: "openai" | "parser_fallback" | null;
  threadLabel?: string | null;
  threadId?: string | null;
  caseId?: string | null;
  threadState?: ImobThreadConversationState | null;
  access?: ImobAccessContext;
  marketScanResult?: ImobMarketScanResultSnapshot | null;
  marketScanOpportunity?: ImobOperationalOpportunity | null;
};

export type ImobAttachmentCrmSuggestionMode = "include" | "edit" | "discard";

export type ImobAttachmentCrmSuggestionField = {
  field: "name" | "document" | "rg";
  label: string;
  currentValue?: string | null;
  suggestedValue?: string | null;
};

export type ImobAttachmentCrmSuggestion = {
  entityType: "owner";
  ownerId: string;
  ownerName: string;
  fields: ImobAttachmentCrmSuggestionField[];
  documentIds: string[];
  availableModes: ImobAttachmentCrmSuggestionMode[];
};

export type ImobPresentationCta = {
  id: string;
  label: string;
  kind?: "primary" | "secondary" | "neutral";
  href?: string;
  action?:
    | "confirm_execution"
    | "reject_execution"
    | "export_contract_pdf"
    | "continue_inventory_search"
    | "apply_attachment_crm_include"
    | "apply_attachment_crm_edit"
    | "apply_attachment_crm_discard"
    | "open_attachment_menu"
    | "send_suggested_message"
    | "print_card";
  nextMessage?: string;
  payload?: Record<string, unknown>;
};

export type ImobProofState = "not_required" | "pending" | "ready" | "failed";

export type ImobProofSurface = {
  required: boolean;
  ready: boolean;
  state: ImobProofState;
  runId?: string | null;
  txId?: string | null;
  receiptPath?: string | null;
  bundlePath?: string | null;
  verifyUrl?: string | null;
};

export type ImobPresentationCard = {
  title: string;
  lines: string[];
  ctas?: ImobPresentationCta[];
  actionsLayout?: "inline";
  proof?: ImobProofSurface;
};

export type ImobPresentationBlockPhase = "pre_execution" | "post_success";

export type ImobPresentationBlock = {
  kind: "confirmation" | "next_actions" | "summary" | "details";
  title?: string;
  text?: string;
  lines?: string[];
  ctas?: ImobPresentationCta[];
  actionsLayout?: "inline";
  persistent?: boolean;
  phase?: ImobPresentationBlockPhase;
};

export type ImobCommercialHomeWidget = {
  kind: "commercial_home";
  title: string;
  subtitle: string;
  quickActions: Array<{
    id: string;
    title: string;
    summary: string;
    autoprompt: string;
  }>;
  priorities?: Array<{
    id: string;
    title: string;
    detail: string;
    autoprompt: string;
  }>;
};

export type ImobInventoryShowcaseWidget = {
  kind: "inventory_showcase";
  title: string;
  subtitle?: string;
  items: Array<ImobInventoryOption & { autoprompt?: string | null }>;
};

export type ImobCaseSummaryWidget = {
  kind: "case_summary";
  title: string;
  journeyLabel: string;
  stageLabel: string;
  nextStep?: string | null;
  blocker?: string | null;
  recommendedActions: Array<{
    id: string;
    label: string;
    autoprompt?: string | null;
  }>;
  specialists: ImobResolvedBackingSpecialist[];
};

export type ImobDocumentChecklistWidget = {
  kind: "document_checklist";
  title: string;
  checklist: string[];
  blocker?: string | null;
  nextStep?: string | null;
  specialists: ImobResolvedBackingSpecialist[];
};

export type ImobPrintBundleWidget = {
  kind: "print_bundle";
  title: string;
  items: Array<{
    label: string;
    value: string;
  }>;
};

export type ImobContractIntakeDraftWidget = {
  kind: "contract_intake_draft";
  draftId: string;
  draftExpiresAt: string;
  documentKind: "lease_contract" | "other";
  contractType: "residential_lease" | "commercial_lease" | "seasonal_lease" | "unknown";
  documentHash: string;
  pendingItems: string[];
  riskFlags: string[];
  actionId: string;
  requiresConfirmation: true;
};

export type ImobContractIntakeResultWidget = {
  kind: "contract_intake_result";
  runId: string;
  stage: string;
  status: string;
  nextStep: string | null;
  pendingItems: string[];
  riskFlags: string[];
  documentHash: string;
};

export type ImobPresentationWidget =
  | ImobCommercialHomeWidget
  | ImobInventoryShowcaseWidget
  | ImobCaseSummaryWidget
  | ImobDocumentChecklistWidget
  | ImobPrintBundleWidget
  | ImobContractIntakeDraftWidget
  | ImobContractIntakeResultWidget;

export type ImobPresentationFormFieldOption = {
  value: string;
  label: string;
  group?: string;
};

export type ImobPresentationFormFieldLookup = {
  kind: "cep";
  autoFillTargets: Partial<Record<"address" | "city" | "neighborhood", string>>;
};

export type ImobPresentationFormField = {
  name: string;
  label: string;
  type: "text" | "tel" | "email" | "select";
  required?: boolean;
  placeholder?: string;
  value?: string | null;
  helperText?: string;
  allowAttachment?: boolean;
  attachmentLabel?: string;
  inputMode?: "text" | "numeric";
  maxLength?: number;
  options?: ImobPresentationFormFieldOption[];
  /** Opções carregadas no cliente a partir do CRM do workspace (ex.: imóveis cadastrados). */
  optionsSource?: "imob_properties" | "imob_owners";
  /** Nome a procurar entre as opções carregadas (só seleciona quando há um único cadastro compatível). */
  preferredOptionLabel?: string;
  lookup?: ImobPresentationFormFieldLookup;
};

export type ImobPresentationFormAction = {
  id: "cancel" | "submit";
  label: string;
  kind?: "primary" | "secondary" | "neutral";
};

export type ImobPresentationForm = {
  entity: string;
  action: string;
  label: string;
  description?: string;
  subjectId?: string;
  /**
   * Formulário estruturado: o cliente envia os campos direto para a rota
   * indicada, sem execução de agente e sem transformar em texto de conversa.
   */
  submitTarget?: "imob.owners.create" | "imob.properties.create" | "imob.rentals.create";
  fields: ImobPresentationFormField[];
  actions?: ImobPresentationFormAction[];
};

export type ImobExecutionRequest = {
  intent: ImobIntent;
  operation: ImobOperationalFlow;
  action: string;
  prompt: string;
  input: Record<string, unknown>;
};

export type ImobSearchInventoryRequest = {
  query: string;
  region?: string | null;
  segment?: "locacao" | "venda" | "ambos" | null;
  slots?: Partial<ImobSearchSlots> | null;
  offset?: number;
  limit?: number;
};

export type ImobInventoryOption = {
  id: string;
  title: string;
  city: string;
  region: string;
  neighborhood?: string;
  segment: "locacao" | "venda";
  priceLabel: string;
  priceAmount?: number | null;
  bedrooms?: number;
  bathrooms?: number;
  propertyType?: string;
};

export type ImobSearchInventoryResponse = {
  query: string;
  region: string;
  segment: "locacao" | "venda" | "ambos";
  items: ImobInventoryOption[];
  total: number;
  offset: number;
  limit: number;
  presentation: {
    text: string;
    card?: ImobPresentationCard;
    widget?: ImobPresentationWidget;
  };
};

export type ImobOperationalOwner = "Corretor" | "Jurídico" | "Financeiro" | "Cliente" | "IMOB Ops";

export const IMOB_CASE_JOURNEY_TYPES = [
  "property_capture",
  "lead_qualification",
  "proposal",
  "visit_follow_up",
  "negotiation",
  "documentation",
  "contract",
  "closing",
  "commission",
  "temporada_rules",
  "operations",
] as const;

export type ImobCaseJourneyType = (typeof IMOB_CASE_JOURNEY_TYPES)[number];

export const IMOB_CASE_PARTY_ROLES = [
  "broker",
  "manager",
  "owner",
  "buyer",
  "seller",
  "tenant",
  "landlord",
  "operator",
] as const;

export type ImobCasePartyRole = (typeof IMOB_CASE_PARTY_ROLES)[number];

export const IMOB_CASE_COMMERCIAL_GOALS = [
  "captacao",
  "qualificacao",
  "proposta",
  "visita",
  "negociacao",
  "documentacao",
  "contrato",
  "fechamento",
  "comissao",
  "temporada",
  "operacao",
] as const;

export type ImobCaseCommercialGoal = (typeof IMOB_CASE_COMMERCIAL_GOALS)[number];

export type ImobCaseRecommendedAction = {
  id: string;
  label: string;
  actionType: "consultive" | "operational" | "governed";
  inputHint?: string;
  reasonCode?: ImobReasonCode;
};

export type ImobCanonicalCase = {
  journeyType?: ImobCaseJourneyType;
  partyRole?: ImobCasePartyRole;
  commercialGoal?: ImobCaseCommercialGoal;
  recommendedActions?: ImobCaseRecommendedAction[];
  blockedActions?: string[];
  missingContext?: string[];
  reasonCodes?: ImobReasonCode[];
};

export type ImobHumanJourneyPhase =
  | "captacao"
  | "qualificacao"
  | "atendimento_ativo"
  | "visita"
  | "proposta"
  | "negociacao"
  | "documentacao"
  | "fechamento"
  | "pos_venda";

export type ImobHumanJourney = {
  phase: ImobHumanJourneyPhase;
  phaseObjective: string;
};

export type ImobHumanWorkflow = {
  currentObjective?: string | null;
  waitingOn?: "lead" | "owner" | "broker" | "legal" | "finance" | "internal" | null;
  urgency?: "low" | "medium" | "high" | "critical" | null;
  agingHours?: number | null;
  followUpRisk?: "low" | "medium" | "high" | null;
  nextActionOwner?: string | null;
  lastMeaningfulContactAt?: string | null;
  doneDefinition?: string | null;
  likelyFailureMode?: string | null;
};

export type ImobCaseContext = {
  caseId: string;
  flow: ImobOperationalFlow;
  stage: string;
  status: string;
  ownerResponsible?: ImobOperationalOwner | null;
  nextStep?: string | null;
  blocker?: string | null;
  pendingItems?: string[];
  threadId?: string | null;
  updatedAt?: string;
  canonical?: ImobCanonicalCase;
  humanJourney?: ImobHumanJourney | null;
  humanWorkflow?: ImobHumanWorkflow | null;
};

export type ImobPresentationConfidence = {
  entity: ImobEntityKey | null;
  source?: "openai" | "parser_fallback";
  action: ImobActionKey | null;
  matchedEntityAlias: string | null;
  matchedActionAlias: string | null;
  entityScore: number;
  actionScore: number;
  pluralityHint: "singular" | "plural" | null;
  canonicalLabel: string | null;
  lowConfidence?: boolean;
};

export type ImobPresentationChoiceStyle = "inline";

export type ImobAgentRuntimeMetadata = {
  contractId: "imob.case_concierge.v1";
  contractVersion: 1;
  visibleAgentId: "IMOB";
  visibleName: "IMOB";
  role: "vertical_case_concierge";
  sourceOfTruth: ImobChatExperienceContract["sourceOfTruth"];
  surfaces: {
    primary: "chat";
    management: "dashboard";
    activation: "marketplace";
  };
  ownershipModel: {
    visibleAgentKeepsCaseOwnership: true;
    backingSpecialistsVisibleByDefault: false;
  };
  backingSpecialists: string[];
  initialIntents: string[];
  capabilities: {
    total: number;
    runtimeExtensions: ImobCapabilityRegistrySnapshot[];
    externalIntegrations: ImobCapabilityRegistrySnapshot[];
    workerOrchestration: ImobCapabilityRegistrySnapshot[];
  };
  runtimePolicies: {
    contractIntake: ImobContractIntakeRuntimePolicy;
  };
  promotionReviewSurface?: ImobPromotionReviewSurfaceSnapshot;
};

export type ImobCapabilityRegistrySnapshot = {
  capabilityId: string;
  category: ImobCapabilityCategory;
  ownerAgent: string;
  visibleAgentId: "IMOB";
  status: ImobCapabilityStatus;
  executionMode: ImobCapabilityExecutionMode;
  riskTier: ImobCapabilityRiskTier;
  rolloutStage: ImobCapabilityRolloutStage;
  requiresConsent: boolean;
  requiresHumanApproval: boolean;
  requiresEvidence: boolean;
  policyRequired: boolean;
  initialImplementation: string;
  dependsOn: readonly string[];
};

export type ImobCaseContextInvalidReason = "case_id_missing" | "flow_not_operational" | "stage_missing" | "status_missing";

export type ImobPresentationMetadata = {
  /**
   * Falha de REPRESENTAÇÃO do caso: o contexto do caso devolvido pelo CRM não cumpre o contrato público e por isso `caseContext` foi
   * omitido da resposta, que mantém o desfecho do próprio caminho (consulta, cadastro, etc.). Preserva o `caseId` conhecido e os motivos
   * para o cliente consultar o caso em vez de perder o vínculo em silêncio.
   */
  caseContextDiagnostic?: {
    reasonCode: "CASE_CONTEXT_INVALID";
    caseId: string | null;
    reasons: ImobCaseContextInvalidReason[];
  };
  confidence?: ImobPresentationConfidence;
  choiceStyle?: ImobPresentationChoiceStyle;
  frontDoorAgentId?: "EIAH" | string;
  reasonCode?: string;
  canonicalSnapshot?: {
    authoritative: true;
    source: "imob_crm_turn_engine";
    variant:
      | "collecting_fields"
      | "form_draft"
      | "success_created"
      | "success_updated"
      | "success_deduped_update"
      | "blocked_missing_data"
      | "blocked_scope"
      | "consult"
      | "fallback";
  };
  agentRuntime?: ImobAgentRuntimeMetadata;
  governedIntent?: {
    version: string;
    candidates: Array<{
      intent: ImobIntent;
      score: number;
      reason: string;
    }>;
  };
};

export type ImobCaseBrief = {
  summary: string;
  phaseObjective?: string | null;
  primaryRisk?: string | null;
  waitingOn?: ImobHumanWorkflow["waitingOn"];
  nextActionOwner?: string | null;
  nextSafeStep?: string | null;
  specialistAgentId?: string | null;
};

export type ImobPreparedMessageVariant = {
  id: string;
  label: string;
  tone: "direct" | "consultive";
  text: string;
};

export type ImobPreparedFollowUp = {
  objective: string;
  recipientRole: "lead" | "owner" | "broker" | "legal" | "finance" | "internal";
  trigger: string;
  expectedReply?: string | null;
  escalationHint?: string | null;
  variants: ImobPreparedMessageVariant[];
};

export type ImobActionableChecklistItem = {
  id: string;
  title: string;
  criticality: "critical" | "supporting";
  owner: string;
  unlocks: string;
  urgency: "low" | "medium" | "high" | "critical";
};

export type ImobActionableChecklist = {
  title: string;
  items: ImobActionableChecklistItem[];
};

export type ImobHandoffPack = {
  targetArea: string;
  reason: string;
  summary: string;
  blocker?: string | null;
  needsValidation: string[];
  remainsWithBroker: string[];
  urgency?: "low" | "medium" | "high" | "critical" | null;
  ownershipBoundary?: string | null;
};

export type ImobEvidenceRef = {
  kind: "case_field" | "workflow_signal" | "recommended_action" | "specialist_hint";
  ref: string;
  label: string;
  value?: string | number | boolean | null;
};

export type ImobPromotionReadinessLabel = "ready" | "shadow" | "hold" | "regress";

export type ImobPromotionReviewFlowCard = {
  flowType: "assisted_reengagement_flow" | "assisted_calendar_flow" | "assisted_listing_flow" | "shadow_capture_enrichment_flow";
  currentStage: string;
  recommendedStage: string;
  eligible: boolean;
  nextOperationalAction: "keep_shadow" | "promote_to_pilot" | "maintain_pilot" | "hold_rollout" | "regress_to_shadow";
  reasonCodes: string[];
  metrics: {
    totalRuns: number;
    completedRuns: number;
    blockRate: number;
    duplicateRate: number;
    averageEvidenceRefs: number;
    ownershipPreserved: boolean;
    flowsExecuted: number;
    flowsBlocked: number;
    flowsCompleted: number;
    flowsShadowRecorded: number;
    gateBlockRate: number;
    sandboxSuccessRate: number;
    averageFlowResolutionTime: number;
  };
  readinessLabel: ImobPromotionReadinessLabel;
  evidenceRefs?: ImobEvidenceRef[];
  businessImpact: string;
  operatorNote: string;
  riskSummary: string;
};

export type ImobPromotionReviewSurfaceSnapshot = {
  generatedAt: string;
  visibleAgentId: "IMOB";
  summary: string;
  flows: ImobPromotionReviewFlowCard[];
  nextOperationalActions: string[];
};

export type ImobDecisionRationale = {
  summary: string;
  confidence: "low" | "medium" | "high";
  reasonCodes: string[];
  sourceRefs: ImobEvidenceRef[];
  missingEvidence?: string[];
  generatedAt: string;
};

export type ImobLeadScoreBand = "HOT" | "WARM" | "COLD" | "UNKNOWN";

export type ImobLeadScoreFactor = {
  key:
    | "budget_fit"
    | "urgency"
    | "engagement_readiness"
    | "decision_clarity"
    | "commercial_readiness"
    | "timeline_pressure";
  label: string;
  contribution: number;
  rationale: string;
};

export type ImobLeadScoringSnapshot = {
  scoreBand: ImobLeadScoreBand;
  scoreValue: number;
  scoreVersion: "imob.lead_scoring.v1.1";
  summary: string;
  confidence: "low" | "medium" | "high";
  reasonCodes: string[];
  factors: ImobLeadScoreFactor[];
  missingEvidence?: string[];
  shadowMode: true;
  generatedAt: string;
};

export type ImobLeadDiscoveryCoverage = "complete" | "partial" | "insufficient";

export type ImobLeadDiscoverySnapshot = {
  coverage: ImobLeadDiscoveryCoverage;
  discoveryVersion: "imob.lead_discovery.v1";
  summary: string;
  capturedSignals: string[];
  missingSignals: ImobLeadDiscoverySignalKey[];
  recommendedNextMove: string;
  shadowMode: true;
  generatedAt: string;
};

export type ImobLeadProfileReportStatus = "ready" | "partial" | "insufficient";

export type ImobLeadProfileReportSnapshot = {
  profileVersion: "imob.lead_profile_report.v1";
  profileStatus: ImobLeadProfileReportStatus;
  commercialReadiness: "high" | "medium" | "low" | "unknown";
  financialReadiness: "high" | "medium" | "low" | "unknown";
  consentScope: "internal_only";
  summary: string;
  strengths: string[];
  risks: string[];
  missingEvidence: string[];
  recommendedNextMove: string;
  shadowMode: true;
  generatedAt: string;
};

export type ImobViabilityMarketAnalysisSnapshot = {
  analysisVersion: "imob.viability_market_analysis.v1";
  marketStatus: "viable" | "watch" | "fragile" | "insufficient_context";
  viabilityScore: number;
  liquiditySignal: "high" | "medium" | "low" | "unknown";
  priceConfidence: "high" | "medium" | "low" | "unknown";
  summary: string;
  anchorSignals: string[];
  missingEvidence: string[];
  recommendedNextMove: string;
  shadowMode: true;
  generatedAt: string;
};

export type ImobClosingDocumentsSnapshot = {
  documentStateVersion: "imob.closing_documents_real.v1";
  readinessStatus: "ready" | "partial" | "blocked" | "insufficient_context";
  packetReadiness: "ready" | "partial" | "blocked" | "unknown";
  legalHandoffRecommended: boolean;
  summary: string;
  pendingDocuments: string[];
  blockingIssues: string[];
  nextValidationOwner: "corretor" | "juridico" | "proprietario" | "lead" | "interno";
  recommendedNextMove: string;
  shadowMode: true;
  generatedAt: string;
};

export type ImobMissionOrchestrationSnapshot = {
  missionVersion: "imob.mission_orchestration.v1";
  missionId: string;
  missionStatus: "ready" | "watch" | "blocked" | "insufficient_context";
  ownerAgentId: "IMOB";
  ownerCapability: string;
  supportingAgents: string[];
  missionReasonCodes: string[];
  summary: string;
  pendingHandoffs: string[];
  blockingIssues: string[];
  recommendedNextMove: string;
  evidenceRefs: ImobEvidenceRef[];
  shadowMode: true;
  createdAt: string;
  closedAt?: string | null;
  generatedAt: string;
};

export type ImobPilotFlowType =
  | "assisted_reengagement_flow"
  | "assisted_calendar_flow"
  | "assisted_listing_flow"
  | "shadow_capture_enrichment_flow";

export type ImobPilotFlowStatus =
  | "blocked"
  | "queued"
  | "completed"
  | "shadow_recorded"
  | "duplicate";

export type ImobPilotFlowSnapshot = {
  flowRunId: string;
  flowId: string;
  flowType: ImobPilotFlowType;
  missionId: string;
  visibleAgentId: "IMOB";
  capabilityId: string;
  caseId: string | null;
  leadId: string | null;
  gateDecision: {
    allowed: boolean;
    capability: {
      capabilityId: string;
      ownerAgent: string;
      visibleAgentId: "IMOB";
      status: ImobCapabilityStatus;
      executionMode: ImobCapabilityExecutionMode;
      riskTier: ImobCapabilityRiskTier;
      rolloutStage: ImobCapabilityRolloutStage;
      category: ImobCapabilityCategory;
    } | null;
    reasonCodes: string[];
  };
  jobId?: string | null;
  trackingId?: string | null;
  evidenceRefs: ImobEvidenceRef[];
  status: ImobPilotFlowStatus;
  nextHumanAction: string;
  generatedAt: string;
};

export type ImobPilotOperationalStatus = "inactive" | "approval_required" | "blocked" | "pilot_active" | "shadow";

export type ImobPilotOperationalSnapshot = {
  activePilotFlow: "assisted_calendar_flow" | null;
  flowRunId?: string | null;
  rolloutStage: ImobCapabilityRolloutStage;
  approvalRef?: string | null;
  approvalDecision?: "approved" | "rejected" | null;
  trackingId?: string | null;
  evidenceRefs: ImobEvidenceRef[];
  status: ImobPilotOperationalStatus;
  nextHumanAction: string;
  canRegressToShadow: boolean;
  visibleAgentId: "IMOB";
  generatedAt: string;
};

export type ImobPilotControlAction =
  | "approve"
  | "start_pilot"
  | "hold_pilot"
  | "regress_to_shadow"
  | "read_status";

export type ImobPilotControlStateSnapshot = {
  flowType: "assisted_calendar_flow";
  status: "approval_recorded" | "approval_required" | "pilot_active" | "shadow" | "inactive" | "blocked";
  rolloutStage: ImobCapabilityRolloutStage;
  approvalRef: string | null;
  trackingId: string | null;
  jobId: string | null;
  summary: string;
  nextHumanAction: string;
  availableActions: Array<{
    action: ImobPilotControlAction;
    label: string;
  }>;
  evidenceRefs: ImobEvidenceRef[];
  visibleAgentId: "IMOB";
  generatedAt: string;
};

export type ImobCommercialPreference = {
  key:
    | "goal"
    | "target_city"
    | "budget"
    | "budget_flexibility"
    | "pain_point"
    | "motivation";
  label: string;
  value: string;
  source: "declared" | "conversation" | "crm_case";
};

export type ImobCommercialObjection = {
  key:
    | "budget"
    | "timing"
    | "decision_maker"
    | "documentation"
    | "follow_up_risk"
    | "readiness";
  label: string;
  summary: string;
  status: "active" | "mitigated" | "unknown";
};

export type ImobCommercialTrigger = {
  kind:
    | "follow_up"
    | "decision_window"
    | "document_pending"
    | "budget_revalidation"
    | "readiness_check";
  summary: string;
};

export type ImobCommercialMemorySnapshot = {
  memoryVersion: "imob.commercial_memory.v1.1";
  summary: string;
  confidence: "low" | "medium" | "high";
  reasonCodes: string[];
  preferences: ImobCommercialPreference[];
  objections: ImobCommercialObjection[];
  urgencySignals: string[];
  lastUsefulAction?: string | null;
  nextTrigger?: ImobCommercialTrigger | null;
  missingEvidence?: string[];
  generatedAt: string;
};

export type ImobReengagementReason =
  | "follow_up_risk"
  | "decision_window"
  | "document_pending"
  | "budget_revalidation"
  | "readiness_check";

export type ImobReengagementSuggestion = {
  reason: ImobReengagementReason;
  summary: string;
  recommendedTiming: "now" | "today" | "this_week";
  suggestedChannel: "whatsapp" | "phone" | "email" | "internal";
  messageBase?: string | null;
  anchorSignals: string[];
  missingEvidence?: string[];
  shadowMode: true;
  generatedAt: string;
};

export type ImobInventoryWatchStatus =
  | "matching"
  | "weak_match"
  | "no_match"
  | "insufficient_context";

export type ImobInventoryWatchMatchStrength = "high" | "medium" | "low" | "unknown";

export type ImobInventoryWatchSnapshot = {
  watchStatus: ImobInventoryWatchStatus;
  matchStrength: ImobInventoryWatchMatchStrength;
  watchVersion: "imob.inventory_watch.v1";
  summary: string;
  anchorSignals: string[];
  missingCriteria: string[];
  recommendedNextMove: string;
  shadowMode: true;
  generatedAt: string;
};

export type ImobOperationalPresentation = {
  text: string;
  metadata?: ImobPresentationMetadata;
  card?: ImobPresentationCard;
  proof?: ImobProofSurface;
  agentActivities?: ImobAgentActivityEvent[];
  blocks?: ImobPresentationBlock[];
  quickReplies?: string[];
  widget?: ImobPresentationWidget;
  form?: ImobPresentationForm;
  suggestedNextAction?: string;
  owner?: ImobOperationalOwner;
  nextStep?: string;
  blocker?: string | null;
  caseBrief?: ImobCaseBrief;
  preparedFollowUp?: ImobPreparedFollowUp;
  actionableChecklist?: ImobActionableChecklist;
  handoffPack?: ImobHandoffPack;
  decisionRationale?: ImobDecisionRationale;
  leadDiscovery?: ImobLeadDiscoverySnapshot;
  leadProfileReport?: ImobLeadProfileReportSnapshot;
  viabilityMarketAnalysis?: ImobViabilityMarketAnalysisSnapshot;
  closingDocuments?: ImobClosingDocumentsSnapshot;
  missionOrchestration?: ImobMissionOrchestrationSnapshot;
  pilotFlow?: ImobPilotFlowSnapshot;
  pilotOperationalState?: ImobPilotOperationalSnapshot;
  pilotControlState?: ImobPilotControlStateSnapshot;
  leadScore?: ImobLeadScoringSnapshot;
  commercialMemory?: ImobCommercialMemorySnapshot;
  reengagementSuggestion?: ImobReengagementSuggestion;
  inventoryWatch?: ImobInventoryWatchSnapshot;
  marketScanResult?: ImobMarketScanResultSnapshot;
  pendingFieldLabels?: string[];
  dedupeKey?: string;
};

export type ImobAttachmentValidationComparisonStatus = "confere" | "diverge" | "ilegivel";
export type ImobAttachmentValidationDecision = "approved" | "review_needed";

export type ImobAttachmentValidationFieldResult = {
  field: "nome" | "cpf" | "rg";
  label: string;
  status: ImobAttachmentValidationComparisonStatus;
  extractedValue?: string | null;
  caseValue?: string | null;
  note?: string;
};

export const IMOB_IDENTITY_ATTACHMENT_VALIDATION_CONTRACT = {
  id: "imob.identity_document_validation.v2",
  acceptedKinds: ["identity_document", "supporting_photo"],
  supportedMimeTypesForAutoValidation: ["text/plain", "application/pdf", "image/png", "image/jpeg"],
  extractedFields: ["nome", "cpf", "rg"],
  comparisonStatuses: ["confere", "diverge", "ilegivel"],
  decisions: ["approved", "review_needed"],
  autoApprovalRule: {
    description: "Aprovar automaticamente apenas quando nome confere e ao menos um identificador documental disponível no caso confere sem divergência crítica.",
    required: ["nome"],
    oneOf: ["cpf", "rg"],
    fallback: "review_needed",
  },
  biometricValidation: "not_in_scope",
} as const;

export type ImobResolveTurnResponse = {
  propertyUnitIntake?: ImobPropertyUnitIntake;
  mode: ImobConversationMode;
  action: string;
  threadLabel: string;
  conversationState: ImobThreadConversationState;
  presentation: ImobOperationalPresentation;
  caseContext?: ImobCaseContext;
  executionRequest?: ImobExecutionRequest;
  searchRequest?: ImobSearchInventoryRequest;
  knowledgeContext?: ImobKnowledgeContext;
  knowledgeRequest?: {
    query: string;
    filters: {
      region?: string | null;
      segment?: "locacao" | "venda" | "ambos" | null;
      sourceTypes?: ImobKnowledgeSourceFilter[];
    };
  };
};

export const IMOB_MAX_USER_OPTIONS = 3;

export function createEmptyImobSlots(): ImobSearchSlots {
  return {
    goal: null,
    city: null,
    region: null,
    neighborhood: null,
    budgetMax: null,
    bedrooms: null,
    bathrooms: null,
    propertyType: null,
  };
}
