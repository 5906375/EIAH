import type { FrontDoorDiscoveryRequest, LogisticaContextAccess } from "@eiah/contracts";
// Cliente minimalista com tipos e helpers.
// Ajuste BASE_URL e a forma de obter token/header do projeto.

import { interactiveProof, validateProof, type DecisionRequest, type DecisionContext } from "./runDecision";
export { runDecisionMessage } from "./runDecision";
import { getSession, subscribeSession, updateSession } from "@/state/sessionStore";
import { presentationIdentityFromProfile } from "@/state/presentationIdentity";
import type { ImobPropertyType } from "@/features/imob/propertyTypes";
import type { ImobPropertyGoal } from "@/features/imob/propertyGoals";
import type {
  EconomyOpportunitySnapshot,
  ExperienceDiagnosticSnapshot,
  FrictionEventSummary,
  OnboardingContext,
  OperationalInsightSnapshot,
  OptimizationRecommendationSnapshot,
  TenantRecipeContent,
  TenantRecipe,
  TenantRecipeStatus,
  TenantRecipeWorkspaceScope,
} from "@/types";

export type {
  OnboardingContext,
  TenantRecipeContent,
  TenantRecipe,
  TenantRecipeStatus,
  TenantRecipeWorkspaceScope,
} from "@/types";

const VITE_ENV = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env ?? {};

export const BASE_URL = VITE_ENV.VITE_API_URL || "https://dev.api.eiah.ai/api";

let cachedSession = getSession();
let decisionEpoch = 0;
subscribeSession((next) => {
  if (next.token !== cachedSession.token || next.userId !== cachedSession.userId ||
      next.tenantId !== cachedSession.tenantId || next.workspaceId !== cachedSession.workspaceId) decisionEpoch++;
  cachedSession = next;
});

export class ApiError extends Error {
  status: number;
  body?: unknown;

  constructor(status: number, message: string, body?: unknown) {
    super(`HTTP ${status} ${message}`);
    this.status = status;
    this.body = body;
  }
}

export type RunStatus = "pending" | "running" | "success" | "error" | "blocked";

export type Run = {
  id: string;
  workspaceId: string;
  tenantId?: string;
  projectId?: string;
  userId?: string | null;
  caseId?: string | null;
  threadId?: string | null;
  agent: string;
  status: RunStatus;
  request?: unknown;
  response?: unknown;
  costCents?: number;
  startedAt?: string;
  finishedAt?: string;
  createdAt?: string;
  updatedAt?: string;
  txId?: string | null;
  criticalHash?: string | null;
  meta?: { traceId?: string; tookMs?: number };
};

export type ImobArtifactCapabilityDecision = {
  allowed: boolean;
  reasonCode?: string;
};

export type ImobArtifactCapabilities = {
  canOpenChat: ImobArtifactCapabilityDecision;
  canViewCaseDossier: ImobArtifactCapabilityDecision;
  canViewCaseReceipt: ImobArtifactCapabilityDecision;
  canViewRunBundle: ImobArtifactCapabilityDecision;
};

export type CostSemanticSnapshot = {
  kind: "execution_cost" | "workspace_consumption" | "auditable_cost";
  title: string;
  summary: string;
  amountCents: number;
  currency: "BRL";
  status: "estimated" | "actual" | "reconciled" | "attention_required";
  scope: {
    tenantId?: string;
    workspaceId?: string;
    runId?: string;
    cycleStart?: string;
    cycleEnd?: string;
  };
  sourceOfTruth: "run" | "usage_ledger" | "billing_reconciliation";
};

export type CostOverviewBlock = {
  executionCost?: CostSemanticSnapshot;
  workspaceConsumption?: CostSemanticSnapshot;
  auditableCost?: CostSemanticSnapshot;
};

export type ImobFunnelHealth = {
  workspaceId: string;
  module: "imob";
  window: "7d" | "30d";
  generatedAt: string;
  summary: {
    blockedTotal: number;
    pendingApprovals: number;
    pendingLegal: number;
    salesKitPendingReview: number;
    partialSettlements: number;
  };
  byStatus: Array<{
    status: string;
    count: number;
    ageBuckets: { h24: number; h48: number; h72: number; gt72: number };
  }>;
  byReasonCode: Array<{
    reasonCode: string;
    count: number;
    severity: "BLOCK" | "CRITICAL";
  }>;
  topBlockedRuns: Array<{
    runId: string;
    status: string;
    reasonCodes: string[];
    ageHours: number;
    lastUpdatedAt: string;
    txId?: string | null;
    criticalHash?: string | null;
  }>;
  actions: Array<{ actionId: string; label: string; enabled: boolean }>;
};

export type RunEvent = {
  id: string;
  runId: string;
  type: string;
  payload?: unknown;
  criticalHash?: string | null;
  sclTxId?: string | null;
  createdAt: string;
  userId?: string | null;
};

export type GateDecision = "observed" | "allowed" | "blocked" | "error";
export type GateMode = "shadow" | "enforce";
export type Gate = "intent" | "trust" | "judge";

export type GateVerdict = {
  gate: Gate;
  decision: GateDecision;
  mode?: GateMode;
  score?: number;
  threshold?: number;
  reasonCodes?: string[];
  policyVersion?: string;
  model?: string;
  stepId?: string | null;
  createdAt?: string;
};

export type GovernanceSummary = {
  runId: string;
  workspaceId?: string;
  gates: {
    intent?: GateVerdict;
    trust?: GateVerdict;
    judge?: GateVerdict;
  };
  evidence?: { auditEventIds: string[] };
  canCalibrate?: boolean;
};

export type TrustPoint = { t: string; score: number };
export type TrustHistory = { workspaceId: string; window: string; points: TrustPoint[] };

export type Agent = {
  id: string;
  name: string;
  description?: string;
  pricing?: { perRunCents?: number; perMBcents?: number };
  profile?: { model: string };
  knowledgePolicy?: {
    deterministicSources: Array<{
      sourceId: string;
      kind: "db" | "ledger" | "event_store" | "document_index" | "api" | "snapshot";
      authorityLevel: "primary" | "secondary" | "advisory";
      required: boolean;
      version: string;
    }>;
    sourcePrecedence: string[];
    conflictResolution: "fail_closed" | "use_primary" | "human_review";
    llmUsageMode:
      | "none"
      | "format_only"
      | "grounded_reasoning"
      | "open_reasoning_restricted"
      | "disallowed_for_critical_execution";
    fallbackPolicy: "block" | "approved_snapshot" | "human_review";
    provenancePolicy: "required" | "recommended" | "none";
    maskingPolicy: "required" | "conditional" | "none";
  };
  governance?: {
    modelPolicy: string;
    toolCapabilities: string[];
    criticality: "low" | "medium" | "high" | "critical";
    approval: string;
    receiptPolicy: string;
    requiredScopes: string[];
  };
  cognitiveProfile?: {
    reasoningMode:
      | "synthesis"
      | "diagnostic"
      | "orchestration"
      | "simulation"
      | "monitoring"
      | "critique"
      | "compliance";
    initiativeLevel: "low" | "medium" | "high";
    ambiguityStrategy: "ask_first" | "infer_conservatively" | "route_to_core";
    confidenceBehavior: "explicit" | "implicit" | "gated";
    memoryStyle: "session_only" | "contextual" | "evidence_anchored";
    decisionPosture: "advisory" | "constrained_action" | "execution_guarded";
    delegationPolicy: "never" | "optional" | "preferred" | "mandatory_for_sensitive";
  };
  uxContract?: {
    primaryUserValue: string;
    responseShape:
      | "brief_answer"
      | "executive_summary"
      | "step_plan"
      | "options_matrix"
      | "risk_brief"
      | "alert_card"
      | "evidence_pack";
    toneProfile: "executive" | "operational" | "analytical" | "commercial" | "supportive";
    interactionPattern: "single_turn" | "guided_flow" | "review_loop" | "monitoring_loop";
    defaultCTA: string;
    maxCognitiveLoad: "low" | "medium" | "high";
    clarificationPolicy: "minimal" | "targeted" | "strict";
    progressExposure: "none" | "light" | "structured";
    trustSignals: string[];
  };
  chatCopy?: {
    whoIAm: string;
    whatIDo: string[];
    whenToUseMe: string[];
    whatINotDo?: string[];
    exampleRequests: string[];
    quickReplies?: string[];
    defaultNextStep?: string;
    blockedMessages?: {
      genericBlocked?: string;
      missingContext?: string;
      missingRequiredSource?: string;
    };
  };
  journeyContract?: {
    version: "v1";
    sourceOfTruth: "agent_contract";
    roleJourneys: Array<{
      roleProfile: "workspace_member" | "workspace_admin" | "tenant_admin" | "founder_global" | "service_operator";
      frontDoorSurface: "runs" | "agents" | "billing" | "economy" | "marketplace" | "self_service" | "profile" | "imob_chat" | "imob_dashboard";
      frontDoorLabel: string;
      firstStepLabel: string;
      firstStepDescription: string;
      beginnerExplanation: string;
      prioritySurfaces: Array<"runs" | "agents" | "billing" | "economy" | "marketplace" | "self_service" | "profile" | "imob_chat" | "imob_dashboard">;
      secondarySurfaces: Array<"runs" | "agents" | "billing" | "economy" | "marketplace" | "self_service" | "profile" | "imob_chat" | "imob_dashboard">;
      initialQuickReplies: string[];
    }>;
    domainOverrides?: Array<{
      domain: "core" | "imob";
      installedProduct?: "IMOB";
      appliesToRoles?: Array<"workspace_member" | "workspace_admin" | "tenant_admin" | "founder_global" | "service_operator">;
      overrideFrontDoorSurface?: "runs" | "agents" | "billing" | "economy" | "marketplace" | "self_service" | "profile" | "imob_chat" | "imob_dashboard";
      overrideFrontDoorLabel?: string;
      overrideFirstStepLabel?: string;
      overrideFirstStepDescription?: string;
      overrideBeginnerExplanation?: string;
      overridePrioritySurfaces?: Array<"runs" | "agents" | "billing" | "economy" | "marketplace" | "self_service" | "profile" | "imob_chat" | "imob_dashboard">;
      overrideSecondarySurfaces?: Array<"runs" | "agents" | "billing" | "economy" | "marketplace" | "self_service" | "profile" | "imob_chat" | "imob_dashboard">;
      overrideQuickReplies?: string[];
    }>;
  };
  chatRuntime?: {
    readiness: "ready" | "incomplete";
    resolver: "agent_driven" | "legacy_compatible";
    missingFields: string[];
    hasModeContracts: boolean;
    hasAttachmentIntake: boolean;
    onboardingPolicy: "fail_closed_for_new_agents";
    chatEnabled: boolean;
    catalogVisibility: "visible" | "blocked";
    blockingReason: "missing_minimum_contract" | null;
  };
  attachmentContract?: {
    acceptsAttachments: boolean;
    acceptedAttachmentKinds: string[];
    acceptedMimeTypes?: string[];
    intakeModes: Array<"upload_file" | "paste_text" | "structured_form">;
    analysisModes: Array<
      | "full_review"
      | "partial_review"
      | "clause_review"
      | "risk_scan"
      | "missing_fields"
      | "evidence_validation"
      | "financial_check"
    >;
    defaultAnalysisMode?:
      | "full_review"
      | "partial_review"
      | "clause_review"
      | "risk_scan"
      | "missing_fields"
      | "evidence_validation"
      | "financial_check";
    requiredMetadata?: string[];
    initialPrompts?: string[];
    uploadHelpText?: string;
  };
  participation?: {
    agentId: string;
    status: "active" | "restricted" | "experimental" | "future" | "deprecated";
    visibility: "visible" | "hidden" | "internal_only";
    canBeSuggested: boolean;
    canReceiveHandoff: boolean;
    requiresEntitlement: boolean;
    requiredModules?: string[];
    requiredWorkspaceCapabilities?: string[];
  };
  modeContracts?: Array<{
    mode: "help" | "orchestrator" | "proposal";
    label: string;
    description: string;
    knowledgePolicy?: Agent["knowledgePolicy"];
    cognitiveProfile?: Agent["cognitiveProfile"];
    uxContract?: Agent["uxContract"];
    chatCopy?: Agent["chatCopy"];
  }>;
};

export type AgentProtocolActionContract = {
  action: string;
  version: string;
  tier: "LOW" | "MEDIUM" | "HIGH";
  txIdRequired: boolean;
  inputSchema: Record<string, unknown>;
  receiptSchema: { specVersion: string };
  trustRequirements: {
    minTrustScore: number;
    requiresPoU: boolean;
  };
  defaultAgent: string;
};

export type MarketplaceItem = {
  id: string;
  type: "agent" | "action";
  name: string;
  version: string;
  description?: string | null;
  trustScore?: number | null;
  isPublic: boolean;
  publisherId: string;
  publisherName?: string | null;
  approvalStatus?: "pending" | "approved" | "rejected" | null;
  createdAt: string;
};

export type DelegationPolicy = {
  id: string;
  delegatorId: string;
  delegateeId: string;
  marketplaceId?: string | null;
  marketplaceName?: string | null;
  marketplaceType?: "agent" | "action" | string | null;
  publisherId?: string | null;
  publisherName?: string | null;
  scope: "read" | "execute" | "admin";
  trustMin: number;
  validUntil: string;
  policyHash: string;
  signatureHash: string;
  createdAt: string;
};

export type DelegationRenewalPreview = {
  policy: {
    renewalMode: "manual_only" | "assisted" | "auto_eligible";
    renewalWindowDays: number;
    extensionDays: number;
    minTrustToAutoRenew: number;
    failClosed: boolean;
    allowedScopes: Array<"read" | "execute" | "admin">;
  };
  evaluation: "eligible" | "review_required" | "too_early" | "blocked";
  summary: string;
  recommendedValidUntil?: string | null;
  daysUntilExpiry: number;
  canApplyRenewal: boolean;
  autoEligible: boolean;
};

export type TenantRecipeCreateInput = {
  agentId: string;
  title: string;
  summary: string;
  instructions?: string;
  status?: TenantRecipeStatus;
  workspaceScope?: TenantRecipeWorkspaceScope;
  tags?: string[];
  content?: TenantRecipeContent | null;
};

export type TenantRecipeUpdateInput = {
  agentId?: string;
  title?: string;
  summary?: string;
  instructions?: string | null;
  status?: TenantRecipeStatus;
  workspaceScope?: TenantRecipeWorkspaceScope;
  tags?: string[];
  content?: TenantRecipeContent | null;
};

export type UploadedDocumentInfo = {
  id: string;
  name: string;
  url: string;
  mimeType: string;
  sizeBytes: number;
  createdAt?: string;
};

export type PlanBranding = {
  brand_name: string;
  logo_url: string;
  primary_color: string;
  email_from: string;
};

export type PlanSpec = {
  plan_id: string;
  name: string;
  amount: number;
  currency: "BRL" | "USD";
  interval: "monthly" | "yearly";
  branding: PlanBranding;
  rules?: string[];
  metadata?: Record<string, unknown>;
  custom_texts?: Record<string, string>;
};

export type NeedMoreInfoField = {
  key: string;
  label: string;
  type?: "text" | "textarea" | "select";
  placeholder?: string;
  helper?: string;
  required?: boolean;
  options?: Array<{ value: string; label: string }>;
};

export type NeedMoreInfoPayload = {
  status: "need_more_info";
  title?: string;
  message?: string;
  fields: NeedMoreInfoField[];
};

export type OnboardingResponse = {
  ok: boolean;
  data?: {
    tenantId: string;
    workspaceId: string;
    userId: string;
    token: string | null;
    delegationId?: string | null;
    trustBaseline?: number;
    mode?: "provision" | "register_only";
  };
  error?: { code?: string; message?: string };
};

export type WorkspaceCreateResponse = {
  ok: boolean;
  data?: {
    workspaceId: string;
    name: string;
    createdAt?: string;
  };
  error?: { code?: string; message?: string; details?: unknown };
};

export type WorkspaceListResponse = {
  ok: boolean;
  data?: {
    currentWorkspaceId: string;
    items: Array<{
      id: string;
      name: string;
      createdAt?: string;
      isCurrent: boolean;
    }>;
  };
  error?: { code?: string; message?: string; details?: unknown };
};

export type ProfileResponse = {
  ok: boolean;
  data?: {
    fullName: string;
    email: string;
    phone: string;
    cep: string;
    role: string;
    website: string;
    city: string;
    country: string;
    tenant: {
      id: string;
      name: string;
    };
    workspace: {
      id: string;
      name: string;
      roleKey: string;
      roleLabel: string;
      responsibleLabel: string;
      roleOptions: Array<{
        key: string;
        label: string;
        defaultPermissions: string[];
      }>;
      permissions: string[];
      runDecisionAccess?: "granted" | "missing" | "unavailable";
      canManageMembers: boolean;
      members: Array<{
        userId: string;
        email: string;
        fullName: string;
        roleKey: string;
        roleLabel: string;
        permissions: string[];
        status: string;
        isCurrentUser: boolean;
        createdAt: string;
      }>;
      invitations: Array<{
        id: string;
        email: string;
        fullName: string;
        roleKey: string;
        roleLabel: string;
        permissions: string[];
        status: string;
        expiresAt: string;
        createdAt: string;
      }>;
    };
    experienceDiagnostics: ExperienceDiagnosticsBlock;
    workspaces: Array<{
      id: string;
      name: string;
      createdAt?: string;
      isCurrent: boolean;
    }>;
  };
  error?: { code?: string; message?: string; details?: unknown };
};

export type ExperienceDiagnosticsBlock = {
  window: "7d" | "30d";
  diagnosticSnapshot: ExperienceDiagnosticSnapshot;
  frictionSummary: FrictionEventSummary;
  optimizationSnapshot: OptimizationRecommendationSnapshot;
  economyOpportunitySnapshot: EconomyOpportunitySnapshot;
  operationalInsightSnapshot: OperationalInsightSnapshot;
};

export type TenantOperationalInsightResponse = {
  ok: boolean;
  data?: {
    window: "7d" | "30d";
    frictionSummary: FrictionEventSummary;
    optimizationSnapshot: OptimizationRecommendationSnapshot;
    economyOpportunitySnapshot: EconomyOpportunitySnapshot;
    operationalInsightSnapshot: OperationalInsightSnapshot;
  };
  error?: { code?: string; message?: string; details?: unknown };
};

export type TenantEconomyOpportunityResponse = {
  ok: boolean;
  data?: EconomyOpportunitySnapshot;
  error?: { code?: string; message?: string; details?: unknown };
};

export type ShadowExecutionContract = {
  shadowExecutionId: string;
  tenantId: string;
  workspaceId: string;
  agentId: string;
  inputRef: string;
  currentStage: "sandbox" | "preview" | "approval" | "promotion" | "production";
  sideEffectMode:
    | "zero_side_effect"
    | "simulated_external_write"
    | "preview_only"
    | "production_write";
  approvalStatus: "not_required" | "pending" | "approved" | "rejected";
  preview: {
    summary: string;
    estimatedCostCents: number;
    currency: string;
    warnings: string[];
    nextActions: string[];
  };
  promotion: {
    target: "none" | "workspace_production" | "tenant_production";
    promotedByUserId: string | null;
    promotedAt: string | null;
    productionRunId: string | null;
  };
  evidenceRefs: Array<{
    source: "run" | "run_receipt" | "billing_estimate" | "guardrail_audit" | "governance_ledger";
    refId: string;
    label: string;
  }>;
};

export type WorkspaceInvitationPreviewResponse = {
  ok: boolean;
  data?: {
    token: string;
    /** ADR-011 §2.7: o e-mail já tem conta; o link só adiciona a pessoa ao workspace pelo login. */
    accountExists?: boolean;
    tenantId: string;
    tenantName: string;
    workspaceId: string;
    workspaceName: string;
    email: string;
    fullName: string;
    roleKey: string;
    roleLabel: string;
    permissions: string[];
    status: string;
    expiresAt: string;
    expired: boolean;
  };
  error?: { code?: string; message?: string; details?: unknown };
};

export type WorkspaceInvitationAcceptResponse = {
  ok: boolean;
  data?: {
    token: string;
    tenantId: string;
    workspaceId: string;
    userId: string;
    email: string;
    fullName: string;
    roleKey: string;
    roleLabel: string;
    responsibleLabel: string;
    method: "password" | "token";
  };
  error?: { code?: string; message?: string; details?: unknown };
};

export type WorkspaceInvitationCreateResponse = {
  ok: boolean;
  data?: {
    id: string;
    token: string;
    email: string;
    fullName: string;
    roleKey: string;
    roleLabel: string;
    permissions: string[];
    status: string;
    expiresAt: string;
  };
  error?: { code?: string; message?: string; details?: unknown };
};

export type LegacyLoginResponse = {
  ok: boolean;
  data?: {
    token: string;
    tenantId: string;
    workspaceId: string;
    userId?: string | null;
    method: "password" | "token" | "wallet";
  };
  error?: { code?: string; message?: string; details?: unknown };
};

export type WalletChallengeResponse = {
  ok: boolean;
  data?: {
    challengeId: string;
    message: string;
    expiresAt: string;
  };
  error?: { code?: string; message?: string; details?: unknown };
};

export type SetLegacyPasswordResponse = {
  ok: boolean;
  data?: {
    email: string;
    method: "token" | "current_password" | "bootstrap" | "email_recovery";
    legacyAuthSource: "db";
  };
  error?: { code?: string; message?: string; details?: unknown };
};

export type SessionContextResponse = {
  ok: boolean;
  data?: {
    tenantId: string;
    workspaceId: string;
    userId?: string | null;
    activeDomain: "core" | "imob" | "logistica";
    availableDomains: Array<"core" | "imob" | "logistica">;
    entitlements: {
      REAL_ESTATE_CORE: boolean;
      EXPORTS_ADDON: boolean;
      BILLING_INSIGHTS_ADDON: boolean;
      IMOB_INSTALLED?: boolean;
    };
    capabilities?: {
      logisticaContext?: LogisticaContextAccess;
      preDuimpShadow?: PreDuimpShadowCapability;
    };
    productInstallations?: Array<{
      product: string;
      status: string;
    }>;
    verticals?: Array<{
      verticalId: "IMOB" | "LEGAL" | "HEALTH" | "LOGISTICA";
      label: string;
      activeDomain: "core" | "imob" | "logistica";
      installedProduct: string | null;
      rolloutStage: "context_only" | "installed_surface" | "operationalized";
      enabled: boolean;
      frontDoorSurface:
        | "chat"
        | "runs"
        | "billing"
        | "economy"
        | "self_service"
        | "agents"
        | "marketplace"
        | "profile"
        | "imob_chat"
        | "imob_dashboard"
        | null;
      operationalHubSurface:
        | "runs"
        | "billing"
        | "economy"
        | "self_service"
        | "agents"
        | "marketplace"
        | "profile"
        | "imob_chat"
        | "imob_dashboard"
        | null;
      governanceHubSurface:
        | "runs"
        | "billing"
        | "economy"
        | "self_service"
        | "agents"
        | "marketplace"
        | "profile"
        | "imob_chat"
        | "imob_dashboard"
        | null;
      investigationSurfaces: Array<
        | "runs"
        | "billing"
        | "economy"
        | "self_service"
        | "agents"
        | "marketplace"
        | "profile"
        | "imob_chat"
        | "imob_dashboard"
      >;
      contextSpecRef: string;
    }>;
    roles: string[];
    experience?: {
      resolverVersion: string;
      roleProfile:
        | "workspace_member"
        | "workspace_admin"
        | "tenant_admin"
        | "founder_global"
        | "service_operator";
      landingSurface:
        | "chat"
        | "runs"
        | "billing"
        | "economy"
        | "self_service"
        | "agents"
        | "marketplace"
        | "profile"
        | "imob_chat"
        | "imob_dashboard";
      landingPath: string;
      primaryNavigation: Array<{
        surfaceId:
          | "chat"
          | "runs"
          | "billing"
          | "economy"
          | "self_service"
          | "agents"
          | "marketplace"
          | "profile"
          | "imob_chat"
          | "imob_dashboard";
        path: string;
        label: string;
      }>;
      recommendedActions: Array<{
        actionId: string;
        surfaceId:
          | "chat"
          | "runs"
          | "billing"
          | "economy"
          | "self_service"
          | "agents"
          | "marketplace"
          | "profile"
          | "imob_chat"
          | "imob_dashboard";
        path: string;
        label: string;
        priority: "primary" | "secondary";
      }>;
      allowedSurfaceClasses: Array<
        "front_door" | "operational_hub" | "governance_hub" | "investigation_surface"
      >;
      fallbackMode: "fail_closed" | "core_safe_default" | "context_incomplete";
      cachePolicy: {
        strategy: "session_context_only";
        sourceOfTruth: "runtime";
        mode: "fail_safe_accelerator";
      };
    };
    branding: {
      brandName: string;
      logoUrl: string | null;
      primaryColor: string;
      workspaceLabel: string;
    };
  };
  error?: {
    code?: string;
    reasonCode?: "IMOB_ENTITLEMENT_MISSING" | "IMOB_INSTALLATION_INACTIVE" | "IMOB_PERMISSION_DENIED";
    message?: string;
    traceId?: string;
    product?: "IMOB";
    capability?: "CENTRAL_OPERACIONAL" | "KNOWLEDGE_SYNC_STATUS" | "KNOWLEDGE_SEARCH";
    scope?: {
      tenantId: string;
      workspaceId: string;
    };
    cta?: {
      type: "INSTALL" | "ACTIVATE" | "CONTACT_ADMIN" | "OPEN_BILLING";
      label: string;
      target: string;
    };
    details?: {
      entitlementRequired?: "IMOB_ACTIVE_INSTALLATION";
      installationStatus?: "missing" | "inactive" | "active";
      stage?: string | null;
    };
  };
};

export type ExperienceAuditResponse = {
  ok: boolean;
  data?: {
    eventType: string;
    traceId?: string | null;
    resolverAuditEvent?: {
      eventId: string;
      resolverVersion: string;
      tenantId: string;
      workspaceId: string;
      role: "workspace_member" | "workspace_admin" | "tenant_admin" | "founder_global" | "service_operator";
      activeDomain: "core" | "imob" | "logistica";
      installedProducts: string[];
      surfaceId:
        | "chat"
        | "runs"
        | "billing"
        | "economy"
        | "self_service"
        | "agents"
        | "marketplace"
        | "profile"
        | "imob_chat"
        | "imob_dashboard";
      decisionType:
        | "landing_resolved"
        | "investigation_mode.entered"
        | "investigation_mode.exited"
        | "investigation_mode.changed";
      decisionValue: string;
      fallbackMode: "fail_closed" | "core_safe_default" | "context_incomplete";
      fromMode?: string;
      toMode?: string;
      reasonCodes?: string[];
      traceId?: string;
      occurredAt: string;
    };
  };
  error?: { code?: string; message?: string; details?: unknown };
};

type CreateRunBody = {
  agent: string;
  prompt: string;
  workspaceId?: string;
  metadata?: Record<string, unknown>;
};

async function http<T>(path: string, init?: RequestInit): Promise<T> {
  const token = cachedSession.token;
  const tenantId = cachedSession.tenantId;
  const workspaceId = cachedSession.workspaceId;

  const headers = new Headers(init?.headers as HeadersInit | undefined);
  const bodyIsFormData = typeof FormData !== "undefined" && init?.body instanceof FormData;

  if (!bodyIsFormData && init?.body !== undefined && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  if (token && !headers.has("authorization")) headers.set("authorization", `Bearer ${token}`);

  if (tenantId) {
    if (!headers.has("x-eiah-tenant")) headers.set("x-eiah-tenant", tenantId);
    if (!headers.has("x-tenant-id")) headers.set("x-tenant-id", tenantId);
  }

  if (workspaceId) {
    if (!headers.has("x-eiah-workspace")) headers.set("x-eiah-workspace", workspaceId);
    if (!headers.has("x-workspace-id")) headers.set("x-workspace-id", workspaceId);
  }

  const requestInit: RequestInit = {
    ...init,
    headers,
  };

  const res = await fetch(`${BASE_URL}${path}`, requestInit);

  if (!res.ok) {
    if (res.status === 401 && !token && typeof window !== "undefined") {
      const current = `${window.location.pathname}${window.location.search}`;
      if (!current.startsWith("/access")) {
        window.location.assign(`/access?next=${encodeURIComponent(current)}`);
      }
    }

    const contentType = res.headers.get("content-type") ?? "";
    let body: unknown;

    if (contentType.includes("application/json")) {
      body = await res.json().catch(() => undefined);
    } else {
      body = await res.text().catch(() => "");
    }

    let message = res.statusText || "Request failed";

    if (body && typeof body === "object") {
      const payload = body as Record<string, unknown>;
      const errorContent = payload.error;

      if (typeof errorContent === "string") {
        message = errorContent;
      } else if (
        errorContent &&
        typeof errorContent === "object" &&
        typeof (errorContent as { message?: unknown }).message === "string"
      ) {
        message = (errorContent as { message: string }).message;
      }
    } else if (typeof body === "string" && body.trim().length > 0) {
      message = body.trim();
    }

    throw new ApiError(res.status, message, body);
  }

  if (res.status === 204) {
    return undefined as T;
  }

  return res.json();
}

/** Agents */
export async function apiListAgents(): Promise<{ items: Agent[] }> {
  return http(`/agents`, { method: "GET" });
}

export async function apiAgentsDiscovery(body: {
  domain?: string;
  actions?: string[];
}): Promise<{
  ok: boolean;
  data: {
    protocolVersion: string;
    domain: string;
    tenantId: string;
    workspaceId: string;
    actions: AgentProtocolActionContract[];
    discoveredAt: string;
  };
}> {
  return http(`/agents/discovery`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export async function apiAgentsNegotiate(body: {
  domain?: string;
  action: string;
  version?: string;
}): Promise<{
  ok: boolean;
  data: {
    protocolVersion: string;
    domain: string;
    contract: AgentProtocolActionContract;
    execution: { endpoint: string; method: string };
    verification: { endpointTemplate: string; receiptSpecVersion: string };
    negotiatedAt: string;
  };
}> {
  return http(`/agents/negotiate`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export async function apiAgentsExecute(body: {
  domain?: string;
  action: string;
  version?: string;
  input?: Record<string, unknown>;
  prompt?: string;
  metadata?: Record<string, unknown>;
  parentRunId?: string;
}): Promise<{
  ok: boolean;
  data: {
    runId: string;
    status: string;
    action: string;
    version: string;
    parentRunId?: string | null;
    verify: {
      txId: "required" | null;
      ledgerEndpointTemplate: string;
      runBundlePath: string;
      artifactCapabilities: {
        canViewRunBundle: ImobArtifactCapabilityDecision;
      };
    };
  };
}> {
  return http(`/agents/execute`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export async function apiListMarketplace(params?: {
  type?: "agent" | "action";
  publisherId?: string;
}): Promise<{ items: MarketplaceItem[] }> {
  const query = new URLSearchParams();
  if (params?.type) query.append("type", params.type);
  if (params?.publisherId) query.append("publisherId", params.publisherId);
  const qs = query.toString() ? `?${query.toString()}` : "";
  return http(`/marketplace${qs}`, { method: "GET" });
}

/** Autoridade comercial da pessoa atual (servidor). Só leitura; a API reaplica a autoridade em toda contratação. */
export async function apiGetCommercialAuthorityStatus(): Promise<unknown> {
  return http("/commercial-authority/status");
}

export async function apiSubscribeMarketplace(
  id: string,
  body?: {
    scope?: "read" | "execute" | "admin";
    trustMin?: number;
    validUntil?: string;
    policyHash?: string;
    signatureHash?: string;
  }
): Promise<{ ok: boolean; delegationId: string }> {
  return http(`/marketplace/${id}/subscribe`, {
    method: "POST",
    body: JSON.stringify(body ?? {}),
  });
}

/** ADR-011: estado da liberação da vertical pela EIAH neste workspace (sem score nem billing). */
export type VerticalAccessClientStatus =
  | "nao_solicitado"
  | "pendente"
  | "em_analise"
  | "aguardando_humano"
  | "aprovado"
  | "recusado"
  | "revogado"
  // Avaliação gratuita: `pre_ativacao` = decisão da EIAH e/ou aceite, SEM uso; `encerrado` = fim regular por validade.
  | "pre_ativacao"
  | "encerrado";

/** Fase da avaliação gratuita (derivada no servidor). Pedido, aprovação, aceite e ativação são fases distintas. */
export type EvaluationPhaseClient = "requested" | "terms_pending_acceptance" | "accepted_pending_activation" | "active" | "ended";

/** ADR-011 §2.5: modos de revogação escolhidos pelo administrador EIAH. */
export type VerticalRevocationMode = "somente_leitura" | "bloqueio_total" | "sem_nova_ativacao";

export type VerticalAccessClientView = {
  vertical: string;
  status: VerticalAccessClientStatus;
  /** Uso permitido pela liberação: tudo, só consulta ou nada. */
  usage: "full" | "read_only" | "blocked";
  revocationMode: VerticalRevocationMode | null;
  requestedAt: string | null;
  decidedAt: string | null;
  /** A oferta só aparece (`offerAvailable`) quando habilitada por configuração autorizada; nunca revela o motivo de estar desligada. */
  evaluation?: { offerAvailable: boolean; phase: EvaluationPhaseClient | null };
};

/** Pedido de avaliação: qualificação já confirmada pela pessoa (o servidor revalida tudo). */
export type EvaluationRequestBody = { problem: string; teamSize: number; expectedOutcome: string; additionalInfo?: string; confirmed: true };

export async function apiGetVerticalAccess(vertical: "IMOB" | "LOGISTICA" = "IMOB") {
  return http<{ ok: true; data: VerticalAccessClientView }>(`/vertical-access?vertical=${vertical}`);
}

export async function apiRequestVerticalAccess(body: { vertical: "IMOB" | "LOGISTICA"; channel?: "marketplace" | "chat"; evaluation?: EvaluationRequestBody }) {
  return http<{ ok: true; data: VerticalAccessClientView & { outcome: "requested" | "already_requested" | "already_approved" } }>(
    `/vertical-access/request`,
    { method: "POST", body: JSON.stringify(body) },
  );
}

/** ADR-011 §2.3: fila do administrador da plataforma EIAH (404 para quem não é administrador). */
export type VerticalApprovalScoreReason = { rule: string; ok: boolean; points: number; maxPoints: number; message: string };

export type VerticalApprovalAdminItem = {
  id: string;
  tenantName: string;
  workspaceName: string;
  vertical: string;
  status: Exclude<VerticalAccessClientStatus, "nao_solicitado">;
  source: "request" | "migration";
  revocationMode: VerticalRevocationMode | null;
  requestedBy: string | null;
  requestedAt: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  note: string | null;
  score: number | null;
  recommendation: "recomendado" | "revisar" | "nao_recomendado" | null;
  scoreReasons: VerticalApprovalScoreReason[] | null;
  scoreRuleVersion: string | null;
  /** Avaliação gratuita: presentes só em pedidos de avaliação. */
  grantKind?: "evaluation" | null;
  evaluationPhase?: EvaluationPhaseClient | null;
  requestContext?: { problem?: string; teamSize?: number; expectedOutcome?: string; additionalInfo?: string } | null;
  grantTerms?: { durationDays?: number; allowedActions?: string[]; closureMode?: string } | null;
  grantAcceptedAt?: string | null;
  grantStartedAt?: string | null;
  grantValidUntil?: string | null;
  grantClosedReason?: string | null;
};

/** Estado da oferta de avaliação, visível só ao administrador (motivos de bloqueio incluídos). */
export type EvaluationOfferAdminView = {
  state: "disabled" | "blocked" | "enabled";
  reasons: string[];
  limits: { maxDurationDays: number; allowedActions: string[]; closureModes: Array<"somente_leitura" | "bloqueio_total">; conditionsVersion: string } | null;
};

export async function apiListVerticalApprovals() {
  return http<{ ok: true; data: { awaiting: number; items: VerticalApprovalAdminItem[]; evaluationOffer?: EvaluationOfferAdminView } }>(`/admin/vertical-approvals`);
}

export async function apiDecideVerticalApproval(
  approvalId: string,
  body: {
    decision: "aprovar" | "recusar";
    note?: string;
    channel?: "tela" | "chat";
    /** Só em pedido de avaliação: o que o administrador decide (limites vêm da configuração do servidor). */
    evaluation?: { durationDays: number; allowedActions: string[]; closureMode: "somente_leitura" | "bloqueio_total" };
  },
) {
  return http<{ ok: true; data: unknown }>(`/admin/vertical-approvals/${encodeURIComponent(approvalId)}/decision`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export async function apiChangeVerticalApprovalRevocation(
  approvalId: string,
  body: { action: "revogar" | "alterar_modo" | "restaurar"; mode?: VerticalRevocationMode; note?: string; channel?: "tela" | "chat" },
) {
  return http<{ ok: true; data: unknown }>(`/admin/vertical-approvals/${encodeURIComponent(approvalId)}/revocation`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

/** Avaliação: condições propostas pela EIAH (texto composto no servidor). `available:false` = nada a mostrar ou versão não vigente. */
export type EvaluationTermsView =
  | { phase: EvaluationPhaseClient | null; available: false; stale?: boolean }
  | { phase: EvaluationPhaseClient | null; available: true; termsHash: string; accepted: boolean; requesterIsViewer: boolean; text: string[] };

export async function apiGetEvaluationTerms() {
  return http<{ ok: true; data: EvaluationTermsView }>(`/vertical-access/evaluation/terms`);
}

/** O aceite NÃO ativa nem libera uso (`activated:false`): a ativação é um passo seguinte, com confirmação própria. */
export async function apiAcceptEvaluationTerms(body: { termsHash: string }) {
  return http<{ ok: true; data: { outcome: "accepted" | "already_accepted"; activated: false } }>(`/vertical-access/evaluation/accept`, {
    method: "POST",
    body: JSON.stringify({ vertical: "IMOB", termsHash: body.termsHash, confirmed: true }),
  });
}

export async function apiDeclineEvaluationTerms() {
  return http<{ ok: true; data: { outcome: "declined" | "already_declined" } }>(`/vertical-access/evaluation/decline`, {
    method: "POST",
    body: JSON.stringify({ vertical: "IMOB", confirmed: true }),
  });
}

/** Qualificação do pedido de avaliação: o provider só interpreta; o servidor valida e compõe a resposta. Nunca envia o pedido. */
export type EvaluationIntakeDraft = { problem?: string; teamSize?: number; expectedOutcome?: string; additionalInfo?: string };
export type EvaluationIntakeResult = {
  outcome: "need_more" | "confirm" | "answered" | "clarify" | "out_of_context" | "leave" | "not_permitted" | "offer_unavailable" | "unavailable" | "timeout" | "invalid";
  content: string;
  endsContext: boolean;
  draft: EvaluationIntakeDraft;
  missing: Array<"problem" | "teamSize" | "expectedOutcome">;
};

export async function apiEvaluationIntake(body: { message: string; stage: "qualifying" | "confirm"; draft?: EvaluationIntakeDraft }, signal?: AbortSignal) {
  return http<{ ok: true; data: EvaluationIntakeResult }>(`/front-door/intake/evaluation`, { method: "POST", body: JSON.stringify(body), signal });
}

/** ADR-011 §2.4: avisos da liberação no app (sem score nem billing), lidos por pessoa. */
export type VerticalAccessNotice = { id: string; vertical: string; kind: string; message: string; createdAt: string };

export async function apiListVerticalAccessNotices() {
  return http<{ ok: true; data: { notices: VerticalAccessNotice[] } }>(`/vertical-access/notices`);
}

export async function apiMarkVerticalAccessNoticeRead(noticeId: string) {
  return http<{ ok: true }>(`/vertical-access/notices/${encodeURIComponent(noticeId)}/read`, { method: "POST", body: "{}" });
}

/** Mensagem do servidor num erro da API (ex.: 403 de liberação), quando houver. */
export function apiErrorMessage(error: unknown): string | null {
  if (!(error instanceof ApiError)) return null;
  return (error.body as { error?: { message?: string } } | undefined)?.error?.message ?? null;
}

export async function apiActivateMarketplaceInstallation(body: {
  product: "IMOB" | "LOGISTICA";
}): Promise<{
  ok: boolean;
  installation: {
    tenantId: string;
    workspaceId: string;
    product: string;
    status: string;
    activatedAt: string;
    activatedByUserId?: string | null;
  };
  releasedRoutes: string[];
}> {
  return http(`/marketplace/installations/activate`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export async function apiListMarketplaceInstallations(): Promise<{
  ok: boolean;
  items: Array<{
    tenantId: string;
    workspaceId: string;
    product: string;
    status: string;
    activatedAt: string;
    activatedByUserId?: string | null;
  }>;
}> {
  return http(`/marketplace/installations`, { method: "GET" });
}

export async function apiOnboarding(body: {
  email: string;
  name: string;
  orgName: string;
  marketplaceId?: string;
  mode?: "provision" | "register_only";
  /** ADR-011 §2.7: a própria pessoa define a senha no cadastro. */
  password?: string;
}): Promise<OnboardingResponse> {
  return http(`/auth/onboarding`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export async function apiGetOnboardingContext(): Promise<{ ok: boolean; data: OnboardingContext }> {
  return http(`/onboarding/context`, { method: "GET" });
}

export async function apiGetTenantEconomyOpportunities(params?: {
  scope?: "tenant" | "workspace";
  cycle?: "current" | "previous";
}): Promise<TenantEconomyOpportunityResponse> {
  const query = new URLSearchParams();
  if (params?.scope) query.set("scope", params.scope);
  if (params?.cycle) query.set("cycle", params.cycle);
  const qs = query.toString() ? `?${query.toString()}` : "";
  return http(`/economy-opportunities/tenant/summary${qs}`, { method: "GET" });
}

export async function apiListTenantRecipes(params?: {
  view?: "workspace" | "tenant";
}): Promise<{ items: TenantRecipe[] }> {
  const query = new URLSearchParams();
  if (params?.view) query.append("view", params.view);
  const qs = query.toString() ? `?${query.toString()}` : "";
  return http(`/tenant-recipes${qs}`, { method: "GET" });
}

export async function apiCreateTenantRecipe(
  body: TenantRecipeCreateInput
): Promise<{ ok: boolean; item: TenantRecipe }> {
  return http(`/tenant-recipes`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export async function apiUpdateTenantRecipe(
  id: string,
  body: TenantRecipeUpdateInput
): Promise<{ ok: boolean; item: TenantRecipe }> {
  return http(`/tenant-recipes/${id}`, {
    method: "PATCH",
    body: JSON.stringify(body),
  });
}

export async function apiPreviewWorkspaceInvitation(token: string): Promise<WorkspaceInvitationPreviewResponse> {
  return http(`/auth/workspace-invitations/preview`, {
    method: "POST",
    body: JSON.stringify({ token }),
  });
}

export async function apiAcceptWorkspaceInvitation(body: {
  token: string;
  loginToken?: string;
  email?: string;
  fullName?: string;
  password?: string;
}): Promise<WorkspaceInvitationAcceptResponse> {
  return http(`/auth/workspace-invitations/accept`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export async function apiLegacyLogin(body: {
  email?: string;
  password?: string;
  token?: string;
}): Promise<LegacyLoginResponse> {
  const res = await fetch(`${BASE_URL}/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

  const contentType = res.headers.get("content-type") ?? "";
  const payload = contentType.includes("application/json")
    ? await res.json().catch(() => undefined)
    : await res.text().catch(() => undefined);

  if (!res.ok) {
    let message = res.statusText || "Login failed";
    if (payload && typeof payload === "object") {
      const asObj = payload as { error?: { message?: string } };
      if (asObj.error?.message) message = asObj.error.message;
    } else if (typeof payload === "string" && payload.trim()) {
      message = payload.trim();
    }
    throw new ApiError(res.status, message, payload);
  }

  return payload as LegacyLoginResponse;
}

export async function apiSetLegacyPassword(body: {
  email: string;
  newPassword: string;
  confirmPassword?: string;
  currentPassword?: string;
  token?: string;
}): Promise<SetLegacyPasswordResponse> {
  const res = await fetch(`${BASE_URL}/auth/password/set`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

  const contentType = res.headers.get("content-type") ?? "";
  const payload = contentType.includes("application/json")
    ? await res.json().catch(() => undefined)
    : await res.text().catch(() => undefined);

  if (!res.ok) {
    let message = res.statusText || "Password update failed";
    if (payload && typeof payload === "object") {
      const asObj = payload as { error?: { message?: string } };
      if (asObj.error?.message) message = asObj.error.message;
    } else if (typeof payload === "string" && payload.trim()) {
      message = payload.trim();
    }
    throw new ApiError(res.status, message, payload);
  }

  return payload as SetLegacyPasswordResponse;
}

export async function apiCreateWalletChallenge(body: {
  address: string;
}): Promise<WalletChallengeResponse> {
  const res = await fetch(`${BASE_URL}/auth/wallet/challenge`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

  const contentType = res.headers.get("content-type") ?? "";
  const payload = contentType.includes("application/json")
    ? await res.json().catch(() => undefined)
    : await res.text().catch(() => undefined);

  if (!res.ok) {
    let message = res.statusText || "Wallet challenge failed";
    if (payload && typeof payload === "object") {
      const asObj = payload as { error?: { message?: string } };
      if (asObj.error?.message) message = asObj.error.message;
    } else if (typeof payload === "string" && payload.trim()) {
      message = payload.trim();
    }
    throw new ApiError(res.status, message, payload);
  }

  return payload as WalletChallengeResponse;
}

export async function apiWalletLogin(body: {
  address: string;
  challengeId: string;
  signature: string;
}): Promise<LegacyLoginResponse> {
  const res = await fetch(`${BASE_URL}/auth/wallet/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

  const contentType = res.headers.get("content-type") ?? "";
  const payload = contentType.includes("application/json")
    ? await res.json().catch(() => undefined)
    : await res.text().catch(() => undefined);

  if (!res.ok) {
    let message = res.statusText || "Wallet login failed";
    if (payload && typeof payload === "object") {
      const asObj = payload as { error?: { message?: string } };
      if (asObj.error?.message) message = asObj.error.message;
    } else if (typeof payload === "string" && payload.trim()) {
      message = payload.trim();
    }
    throw new ApiError(res.status, message, payload);
  }

  return payload as LegacyLoginResponse;
}

export async function apiListDelegations(params?: {
  role?: "delegator" | "delegatee" | "all";
  workspaceScoped?: boolean;
}): Promise<{ items: DelegationPolicy[] }> {
  const query = new URLSearchParams();
  if (params?.role) query.append("role", params.role);
  if (typeof params?.workspaceScoped === "boolean") {
    query.append("workspaceScoped", String(params.workspaceScoped));
  }
  const qs = query.toString() ? `?${query.toString()}` : "";
  return http(`/delegations${qs}`, { method: "GET" });
}

export async function apiPreviewDelegationRenewal(
  id: string
): Promise<{ ok: boolean; preview: DelegationRenewalPreview }> {
  return http(`/delegations/${id}/renewal-preview`, { method: "GET" });
}

export async function apiRenewDelegation(
  id: string
): Promise<{ ok: boolean; item: DelegationPolicy; preview: DelegationRenewalPreview }> {
  return http(`/delegations/${id}/renew`, { method: "POST" });
}

export async function apiAutoRenewDelegations(): Promise<{
  ok: boolean;
  data: {
    processed: number;
    renewed: number;
    results: Array<{
      delegationId: string;
      evaluation: string;
      renewed: boolean;
      nextValidUntil?: string | null;
    }>;
  };
}> {
  return http(`/delegations/renew-expiring`, { method: "POST" });
}

/** Runs */
export async function apiListRuns(params: {
  agent?: string;
  status?: RunStatus;
  from?: string;
  to?: string;
  page?: number;
  size?: number;
  workspaceId?: string;
}) {
  const { workspaceId, ...rest } = params || {};
  const query = new URLSearchParams();
  if (workspaceId) {
    query.append("projectId", workspaceId);
  }
  Object.entries(rest).forEach(([key, value]) => {
    if (value !== undefined) {
      query.append(key, String(value));
    }
  });
  const qs = query.toString() ? `?${query.toString()}` : "";
  return http<{ items: Run[]; total: number }>(`/runs${qs}`, { method: "GET" });
}

export async function apiGetRun(id: string): Promise<Run> {
  return http<Run>(`/runs/${id}`, { method: "GET" });
}

export type RunCostBreakdown = {
  run: {
    id: string;
    workspaceId: string;
    caseId?: string | null;
    threadId?: string | null;
    agent: string;
    agentVersion?: string | null;
    status: string;
    costCents: number;
    traceId?: string | null;
    createdAt?: string;
    updatedAt?: string;
  };
  totals: {
    amountCents: number;
    tokens: number;
  };
  estimate: {
    amountCents: number | null;
    available: boolean;
    source: "backend_pricing" | null;
    varianceCents: number | null;
  };
  costOverview?: CostOverviewBlock;
  items: Array<{
    id: string;
    requestId: string;
    traceId?: string | null;
    agent: string;
    agentVersion?: string | null;
    provider: string;
    model: string;
    pricingVersion: string;
    meterType: string;
    requestClass: string;
    promptTokens: number;
    completionTokens: number;
    cachedTokens: number;
    totalTokens: number;
    amountCents: number;
    currency: string;
    estimated: boolean;
    createdAt: string;
  }>;
};

export async function apiGetRunCostBreakdown(id: string) {
  return http<{ ok: boolean; data: RunCostBreakdown }>(`/runs/${encodeURIComponent(id)}/cost-breakdown`, {
    method: "GET",
  });
}

export async function apiGetImobFunnelHealth(params?: {
  workspaceId?: string;
  window?: "7d" | "30d";
}) {
  const query = new URLSearchParams();
  if (params?.workspaceId) query.append("workspaceId", params.workspaceId);
  if (params?.window) query.append("window", params.window);
  const qs = query.toString() ? `?${query.toString()}` : "";
  return http<{ ok: true; data: ImobFunnelHealth }>(`/imob/command-center/funnel-health${qs}`, {
    method: "GET",
  });
}

export async function apiListImobBlockedRuns(params?: {
  workspaceId?: string;
  status?: string;
  reasonCode?: string;
  minAgeHours?: number;
  limit?: number;
}) {
  const query = new URLSearchParams();
  if (params?.workspaceId) query.append("workspaceId", params.workspaceId);
  if (params?.status) query.append("status", params.status);
  if (params?.reasonCode) query.append("reasonCode", params.reasonCode);
  if (typeof params?.minAgeHours === "number") query.append("minAgeHours", String(params.minAgeHours));
  if (typeof params?.limit === "number") query.append("limit", String(params.limit));
  const qs = query.toString() ? `?${query.toString()}` : "";
  return http<{
    ok: true;
    data: {
      items: Array<{
        runId: string;
        status: string;
        reasonCodes: string[];
        ageHours: number;
        bundleHash: string | null;
        txId: string | null;
        updatedAt: string;
      }>;
      page: { nextCursor: string | null; hasMore: boolean };
      meta: { generatedAt: string; snapshotVersion: string };
    };
  }>(`/imob/command-center/blocked-runs${qs}`, { method: "GET" });
}

export type ImobChatConversation = {
  conversationId: string;
  title: string;
  status: "active" | "archived";
  createdAt: string;
  updatedAt: string;
  lastMessagePreview: string | null;
  lastMessageAt?: string | null;
  lastMessageRole?: "user" | "assistant" | "system" | null;
  lastRunId?: string | null;
  lastTxId?: string | null;
};

export type ImobChatMessage = {
  id: string;
  conversationId: string;
  role: "user" | "assistant" | "system";
  content: string;
  intent?: string | null;
  action?: string | null;
  threadId?: string | null;
  threadLabel?: string | null;
  threadStatus?: "active" | "waiting" | "done" | "blocked" | null;
  runId?: string | null;
  txId?: string | null;
  receiptPath?: string | null;
  bundlePath?: string | null;
  proof?: {
    required: boolean;
    ready: boolean;
    state: "not_required" | "pending" | "ready" | "failed";
    runId?: string | null;
    txId?: string | null;
    receiptPath?: string | null;
    bundlePath?: string | null;
    verifyUrl?: string | null;
  } | null;
  metadata?: Record<string, unknown> | null;
  createdAt: string;
};

export type ImobChatThread = {
  threadId: string;
  label: string;
  status: "active" | "waiting" | "done" | "blocked";
  firstMessageAt: string;
  lastMessageAt: string;
  messageCount: number;
};

export type ImobContractPreview = {
  contractType: "locacao" | "compra_venda" | "administracao" | "temporada";
  schemaVersion: string;
  legalVersion: string;
  legalBase: string[];
  review: {
    riskLevel: "LOW" | "MEDIUM" | "HIGH";
    warnings: string[];
  };
  hash: string;
  clauses: Array<{
    id: string;
    number: number;
    title: string;
    category: string;
    legalBase: string[];
  }>;
  contractText: string;
  evidence: {
    eventId: string;
    createdAt: string;
  };
  widget: ImobContractIntakeResultWidget | null;
};

export type ImobOwner = {
  id: string;
  tenantId: string;
  workspaceId: string;
  name: string;
  document: string | null;
  email: string | null;
  phone: string | null;
  personType: string;
  status: string;
  pendingItems: unknown;
  metadata: unknown;
  createdAt: string;
  updatedAt: string;
};

export type ImobProperty = {
  id: string;
  tenantId: string;
  workspaceId: string;
  ownerId: string | null;
  propertyType: string | null;
  goal: string | null;
  address: string | null;
  city: string | null;
  neighborhood: string | null;
  bedrooms: number | null;
  bathrooms: number | null;
  areaM2: number | null;
  garageSpots: number | null;
  askingPriceCents: number | null;
  description: string | null;
  status: string;
  pendingItems: unknown;
  metadata: unknown;
  createdAt: string;
  updatedAt: string;
  owner?: { id: string; name: string } | null;
};

export type ImobLead = {
  id: string;
  tenantId: string;
  workspaceId: string;
  name: string;
  document: string | null;
  email: string | null;
  phone: string | null;
  goal: string | null;
  targetCity: string | null;
  targetNeighborhood: string | null;
  budgetMaxCents: number | null;
  stage: string;
  temperature: string;
  pendingItems: unknown;
  metadata: unknown;
  createdAt: string;
  updatedAt: string;
};

export type ImobCase = {
  id: string;
  tenantId: string;
  workspaceId: string;
  threadId: string | null;
  flow: string;
  stage: string;
  status: string;
  ownerResponsible: string | null;
  nextStep: string | null;
  blockers: unknown;
  pendingItems: unknown;
  ownerId: string | null;
  propertyId: string | null;
  leadId: string | null;
  externalDealId: string | null;
  metadata: unknown;
  createdAt: string;
  updatedAt: string;
  canonical?: ImobCanonicalCase;
  owner?: { id: string; name: string } | null;
  property?: { id: string; propertyType: string | null; city: string | null; neighborhood: string | null } | null;
  lead?: { id: string; name: string } | null;
  _count?: { events: number };
  artifactCapabilities?: ImobArtifactCapabilities;
};

export type ImobCrmFollowUpItem = {
  caseId: string;
  threadId: string | null;
  flow: string;
  stage: string;
  status: string;
  ownerResponsible: string | null;
  ruleId: string;
  title: string;
  severity: "low" | "medium" | "high";
  reason: string;
  nextAction: string;
  suggestedMessage: string;
  dueAt: string;
  overdueHours: number;
  isOverdue: boolean;
};

export type ImobCaseCostSnapshot = {
  period: { from: string; to: string };
  items: Array<{
    caseId: string;
    threadId: string | null;
    costCents: number;
    runs: number;
  }>;
  coverage: {
    runsCount: number;
    linkedRunsCount: number;
    unlinkedRunsCount: number;
  };
};

export type ImobKpiFunnel = {
  period: { from: string; to: string };
  totals: {
    cases: number;
    qualified: number;
    visits: number;
    proposals: number;
    closings: number;
  };
  conversions: {
    caseToQualifiedPct: number;
    qualifiedToVisitPct: number;
    visitToProposalPct: number;
    proposalToClosingPct: number;
  };
  totalRunCostCents: number;
  casesWithRunCount: number;
  costByJourney: Array<{
    label: string;
    cases: number;
    costCents: number;
    runs: number;
  }>;
  costCoverage: {
    runsCount: number;
    linkedRunsCount: number;
    unlinkedRunsCount: number;
  };
  averageDurationHours: number | null;
  docsResolved48hPct: number;
  coverage: {
    durationSampleSize: number;
    resolutionSampleSize: number;
  };
  steps: Array<{
    id: "opened" | "qualified" | "visit" | "proposal" | "closing";
    label: string;
    count: number;
    conversionPct: number;
  }>;
  generatedAt: string;
};

export type ImobKpiPerformance = {
  period: { from: string; to: string };
  windowDays: number;
  metricSource: "derived" | "primary" | "synthetic" | "unavailable";
  totals: {
    brokers: number;
    cases: number;
    closings: number;
    estimatedListingValueCents: number;
  };
  unassigned: {
    label: string;
    cases: number;
    closings: number;
    estimatedListingValueCents: number;
    assignmentSource: "unassigned_internal";
  };
  ranking: Array<{
    broker: string;
    cases: number;
    closings: number;
    closingRatePct: number;
    avgPendingItems: number;
    avgCycleHours: number;
    estimatedListingValueCents: number;
    assignmentSource: "broker_canonical" | "owner_responsible_fallback" | "unassigned_internal";
    updatedAt: string;
  }>;
  generatedAt: string;
};

export type ImobContractInterviewState = {
  contractType: "locacao" | "compra_venda" | "administracao" | "temporada" | null;
  currentStep: number;
  answers: Record<string, unknown>;
  status: "collecting" | "review" | "generating" | "generated";
  runId?: string;
  updatedAt: string;
};

export type ImobKnowledgeSearchItem = {
  id: string;
  sourceType: "drive" | "upload" | "web" | "internal_doc";
  source: {
    type: "drive" | "upload" | "web" | "internal_doc";
    label: string;
    system: "drive" | "upload" | "web" | "internal_doc";
    origin: "drive_snapshot" | "web_snapshot" | "workspace_upload" | "seed_catalog";
    externalId: string;
    driveFileId?: string | null;
    folder?: string | null;
    hrefKind: "drive_search" | "drive_file" | "drive_folder" | "web_url" | "internal_route";
    syncedFromDrive: boolean;
    syncedAt?: string | null;
  };
  title: string;
  href: string;
  mimeType: string;
  region: string;
  segment: "locacao" | "venda" | "ambos";
  documentType: string;
  operationType: string;
  tags: string[];
  updatedAt: string;
  snippet: string;
};

export type ImobSearchSlotState = {
  goal: ImobPropertyGoal | null;
  city: string | null;
  region: string | null;
  neighborhood: string | null;
  budgetMax: number | null;
  bedrooms: number | null;
  bathrooms: number | null;
  propertyType: ImobPropertyType | null;
};

export type ImobOwnerDraftState = {
  ownerName: string | null;
  ownerEmail: string | null;
  ownerPhone: string | null;
  ownerDocument: string | null;
};

export type ImobLeadDraftState = {
  leadName: string | null;
  leadEmail: string | null;
  leadPhone: string | null;
  desiredGoal: ImobPropertyGoal | null;
  desiredCity: string | null;
  budgetMax: number | null;
  discoverySignals?: {
    urgency: "low" | "medium" | "high" | null;
    painPoint: string | null;
    motivation: string | null;
    budgetFlexibility: "strict" | "moderate" | "flexible" | null;
    decisionMaker: "solo" | "shared" | "third_party" | null;
    timeline: string | null;
    pendingSignals: Array<
      "urgency" |
      "painPoint" |
      "motivation" |
      "budgetFlexibility" |
      "decisionMaker" |
      "timeline"
    >;
  } | null;
};

export type ImobPropertyDraftState = {
  /** Identificações estruturadas pelo intake IMOB; não autoriza cadastro. */
  unitLabels?: string[] | null;
  propertyId: string | null;
  propertyType: ImobPropertyType | null;
  goal: ImobPropertyGoal | null;
  cep: string | null;
  city: string | null;
  neighborhood: string | null;
  bedrooms: number | null;
  bathrooms: number | null;
  address: string | null;
};

export type ImobVisitDraftState = {
  propertyId: string | null;
  visitorName: string | null;
  visitorPhone: string | null;
  preferredDate: string | null;
  preferredWindow: "manha" | "tarde" | "noite" | null;
};

export type ImobListingDraftState = {
  propertyId: string | null;
  listingTitle: string | null;
  publicationChannels: string[];
  askingPrice: number | null;
  publicationGoal: "locacao" | "venda" | null;
};

export type ImobDocumentDraftState = {
  referenceId: string | null;
  subjectType: "owner" | "property" | "lead" | "proposal" | "contract" | null;
  documentTypes: string[];
  deliveryChannel: "upload" | "email" | "whatsapp" | "drive" | null;
};

export type ImobContractDraftState = {
  propertyId: string | null;
  ownerName: string | null;
  counterpartyName: string | null;
  contractType: "rent" | "sale" | "management" | null;
  documentPacketStatus: "pending" | "ready" | null;
  handoffTarget: "LEGAL" | null;
  approvalRequired: boolean;
};

export type ImobDealDraftState = {
  dealId: string | null;
  propertyId: string | null;
  reviewStage: "proposal" | "documentation" | "contract" | "closing" | null;
  blockers: string[];
  handoffTarget: "LEGAL" | "FINANCE" | "IMOB_OPS" | null;
  approvalRequired: boolean;
};

export type ImobCommissionDraftState = {
  dealId: string | null;
  brokerRef: string | null;
  amountCents: number | null;
  settlementStatus: "pending" | "ready" | "paid" | null;
  payoutChannel: "pix" | "ted" | "boleto" | null;
  approvalRequired: boolean;
};

export type ImobProposalDraftState = {
  buyerName: string | null;
  buyerEmail: string | null;
  buyerPhone: string | null;
  propertyId: string | null;
  offerAmount: number | null;
  contractType: "rent" | "sale" | "management" | null;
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
  flow: "owner.create" | "property.create" | "lead.qualify" | "visit.schedule" | "listing.activate" | "documents.collect" | "proposal.create" | "deal.review" | "contract.prepare" | "rules.configure" | "commission.settle";
  status: "collecting" | "ready_for_review";
  pendingFields: string[];
  continuity?: ImobProposalContinuityV1 | null;
  leadStatus?: "draft" | "incomplete" | "qualified" | "blocked" | null;
  nextAction?: "ask_missing_lead_field" | "link_lead_to_property" | "advance_commercial_step" | "consult_case" | null;
  dedupeSelection?: {
    entity: "owner" | "lead" | "property";
    resolution: "update_existing" | "create_new" | "list_existing" | "pending_choice";
    selectedId?: string | null;
    selectedRef?: string | null;
    selectedName?: string | null;
  };
  ownerDraft?: ImobOwnerDraftState;
  propertyDraft?: ImobPropertyDraftState;
  leadDraft?: ImobLeadDraftState;
  visitDraft?: ImobVisitDraftState;
  listingDraft?: ImobListingDraftState;
  documentDraft?: ImobDocumentDraftState;
  proposalDraft?: ImobProposalDraftState;
  dealDraft?: ImobDealDraftState;
  contractDraft?: ImobContractDraftState;
  commissionDraft?: ImobCommissionDraftState;
};

export type ImobThreadConversationState = {
  slots: ImobSearchSlotState;
  mode: "consult" | "search" | "execute" | "search_knowledge" | "blocked";
  pendingSlot: "none" | "city" | "budget" | "bedrooms" | "bathrooms" | "propertyType";
  resultOffset: number;
  operational?: ImobOperationalState | null;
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

export type ImobPresentationCard = {
  title: string;
  lines: string[];
  ctas?: ImobPresentationCta[];
  actionsLayout?: "inline";
};

export type ImobPresentationBlockPhase = "pre_execution" | "post_success";

export type ImobPresentationBlock = {
  kind: "confirmation" | "next_actions" | "summary" | "details" | "agent_timeline";
  title?: string;
  text?: string;
  lines?: string[];
  agentActivities?: ImobAgentActivityEvent[];
  ctas?: ImobPresentationCta[];
  actionsLayout?: "inline";
  persistent?: boolean;
  phase?: ImobPresentationBlockPhase;
};

export type ImobResolvedBackingSpecialist = {
  key: "commercial_intelligence" | "daily_ops" | "legal" | "financial" | "audit";
  primaryAgentId: string;
  responsibility: string;
  visibleToUserByDefault: false;
  escalationTriggers: string[];
  /** Disponibilidade real no workspace, resolvida pelo backend. Ausente = não verificada (nenhuma ação é exibida). */
  availability?: "available" | "unavailable" | "unverified";
  rationale: string;
  reasonCode?: ImobReasonCode;
  suggestedAction?: string | null;
  urgency?: "low" | "medium" | "high" | null;
  outputType?: "advice" | "validation" | "evidence" | "financial_check" | "operational_support";
  requiredContext?: string[];
  ownershipBoundary?: string | null;
};

export type ImobReasonCode =
  | "COMMERCIAL_PRIORITY"
  | "FOLLOW_UP_DISCIPLINE"
  | "DOCUMENT_BLOCKER"
  | "FINANCIAL_BLOCKER"
  | "AUDIT_BLOCKER";

export type ImobControlSurfaceSpecialist = {
  specialistId: string;
  reasonCode: ImobReasonCode;
  urgency?: "low" | "medium" | "high" | null;
  suggestedAction?: string | null;
  outputType?: "advice" | "validation" | "evidence" | "financial_check" | "operational_support";
};

export type ImobControlSurface = {
  caseId: string;
  threadId?: string | null;
  humanJourneyPhase?: string | null;
  currentObjective?: string | null;
  waitingOn?: "lead" | "owner" | "broker" | "legal" | "finance" | "internal" | null;
  urgency?: "low" | "medium" | "high" | "critical" | null;
  agingHours?: number | null;
  followUpRisk?: "low" | "medium" | "high" | null;
  nextActionOwner?: string | null;
  doneDefinition?: string | null;
  likelyFailureMode?: string | null;
  nextStep?: string | null;
  blocker?: string | null;
  specialists: ImobControlSurfaceSpecialist[];
};

export type ImobPriorityQueueItem = {
  caseId: string;
  threadId?: string | null;
  title: string;
  priorityScore: number;
  urgency?: ImobControlSurface["urgency"];
  followUpRisk?: ImobControlSurface["followUpRisk"];
  waitingOn?: ImobControlSurface["waitingOn"];
  agingHours?: number | null;
  currentObjective?: string | null;
  nextStep?: string | null;
  autoprompt: string;
};

export type ImobWaitingOnBucket = {
  waitingOn: NonNullable<ImobControlSurface["waitingOn"]>;
  total: number;
  items: ImobPriorityQueueItem[];
};

export type ImobHeatmapCell = {
  phase: NonNullable<ImobControlSurface["humanJourneyPhase"]>;
  reasonCode: ImobReasonCode;
  waitingOn?: NonNullable<ImobControlSurface["waitingOn"]> | null;
  total: number;
  weightedScore: number;
};

export type ImobSpecialistLoadMetric = {
  specialistId: string;
  reasonCode: ImobReasonCode;
  total: number;
  weightedScore: number;
};

export type ImobRescueMetric = {
  scope: "phase";
  key: string;
  rescued: number;
  totalCritical: number;
  rescueRate: number;
};

export type ImobApprovalContextItem = {
  caseId: string;
  threadId?: string | null;
  specialistId: string;
  reasonCode: ImobReasonCode;
  reasonLabel: string;
  category: "commercial" | "operations" | "legal" | "financial" | "audit";
  requiresApproval: boolean;
  requiresEvidence: boolean;
  evidenceCount: number;
  humanJourneyPhase?: ImobControlSurface["humanJourneyPhase"];
  waitingOn?: ImobControlSurface["waitingOn"];
  urgency?: ImobControlSurface["urgency"];
  agingHours?: number | null;
  currentObjective?: string | null;
  nextStep?: string | null;
  suggestedAction?: string | null;
  priorityScore: number;
  autoprompt: string;
};

export type ImobApprovalContext = {
  items: ImobApprovalContextItem[];
};

export type ImobConsultiveSpecialistSupport = {
  agentId: string;
  reasonCode?: ImobReasonCode;
  why?: string | null;
  suggestedAction?: string | null;
  ownershipBoundary?: string | null;
};

export type ImobCaseBrief = {
  summary: string;
  phaseObjective?: string | null;
  primaryRisk?: string | null;
  waitingOn?: "lead" | "owner" | "broker" | "legal" | "finance" | "internal" | null;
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
export type ImobLeadDiscoverySignalKey =
  | "urgency"
  | "painPoint"
  | "motivation"
  | "budgetFlexibility"
  | "decisionMaker"
  | "timeline";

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
      status: string;
      executionMode: string;
      riskTier: string;
      rolloutStage: string;
      category: string;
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
  rolloutStage: string;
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
  rolloutStage: string;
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

export type ImobConsultiveResponseMinimum = {
  phase?: string | null;
  blocker?: string | null;
  waitingOn?: "lead" | "owner" | "broker" | "legal" | "finance" | "internal" | null;
  nextActionOwner?: string | null;
  nextSafeStep?: string | null;
  specialists?: ImobConsultiveSpecialistSupport[];
};

export type ImobApprovalActionInput = {
  caseId: string;
  action: "approve" | "delegate" | "escalate";
  reasonCode: ImobReasonCode;
  specialistId?: string | null;
  delegatedTo?: string | null;
  escalationTarget?: string | null;
  note?: string | null;
  evidenceRef?: string | null;
  evidenceRefs?: string[];
  runId?: string | null;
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
  items: Array<{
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
    autoprompt?: string | null;
  }>;
};

/**
 * Capacidade transversal descoberta pelo backend (somente leitura). O Front Door apenas apresenta: estado, modelos e
 * a próxima ação legítima. `actionDomain` separa habilitação de AGENTE de convite de PESSOA (que não existe aqui).
 */
export type ImobTransversalCapability = {
  need: { needId: string; domain: string; capability: string; label?: string };
  state: "habilitado" | "habilitavel" | "indisponivel" | "nao_verificado";
  /** Autoridade da pessoa atual para contratar (resolvida no servidor). `habilitavel` não implica autorizada. */
  authority?: { status: "contratacao_autorizada" | "somente_consulta"; reasonCode: string };
  reasons: string[];
  provider: {
    agentId: string;
    name: string;
    description: string | null;
    declaredCapabilities: string[];
    origin: "agent_registry" | "marketplace";
  } | null;
  recipes: {
    status: "ok" | "nao_verificado" | "nao_aplicavel";
    items: Array<{ id: string; title: string; summary: string; tags: string[]; homologatedAt: string | null }>;
  };
  enablement: { marketplaceItemId: string; visibility: "public" | "own_tenant"; conditions: string[] } | null;
  nextAction:
    | { kind: "open_commercial_details"; actionDomain: "agent_enablement"; requiresHumanConfirmation: true; marketplaceItemId: string; workspaceId: string; path: string }
    | { kind: "request_approval"; actionDomain: "agent_enablement"; enabled: false; reason: "APPROVAL_REQUEST_NOT_IMPLEMENTED"; requiredAuthority: "marketplace.subscribe"; marketplaceItemId: string; workspaceId: string; detailsPath: string }
    | { kind: "request_work"; actionDomain: "agent_work"; enabled: false; reason: "OPERATIONAL_HANDOFF_NOT_IMPLEMENTED" }
    | { kind: "none"; actionDomain: null };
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
  transversalCapabilities?: ImobTransversalCapability[];
};

export type ImobDocumentChecklistWidget = {
  kind: "document_checklist";
  title: string;
  checklist: string[];
  blocker?: string | null;
  nextStep?: string | null;
  specialists: ImobResolvedBackingSpecialist[];
  transversalCapabilities?: ImobTransversalCapability[];
};

export type ImobPrintBundleWidget = {
  kind: "print_bundle";
  title: string;
  items: Array<{
    label: string;
    value: string;
  }>;
};

// ─── Contract Intake widgets ───────────────────────────────────────────────────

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

export type ImobConversationSnapshot = {
  conversationId: string;
  title: string;
  status: string;
  createdAt: string | null;
  lastMessageAt: string | null;
  recoverable: boolean;
  recoveryPrompt: string | null;
  caseContext: ImobCaseContext | null;
  widget: ImobPresentationWidget | null;
  printBundle: ImobPrintBundleWidget;
  business: {
    uploadedDocuments: number;
    validatedAttachments: number;
    linkedRuns: number;
    linkedReceipts: number;
    linkedBundles: number;
  };
};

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
  /** "file": seletor de arquivo local; o valor guardado é só o nome do arquivo. */
  type: "text" | "tel" | "email" | "select" | "file";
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
  id: "cancel" | "submit" | "archive";
  label: string;
  kind?: "primary" | "secondary" | "neutral";
};

export type ImobPresentationForm = {
  entity: string;
  action: string;
  label: string;
  description?: string;
  /** Linhas informativas exibidas sob a descrição (ex.: imóveis do proprietário escolhido). */
  infoLines?: string[];
  subjectId?: string;
  /**
   * Formulário estruturado: o cliente envia os campos direto para a rota
   * indicada, sem execução de agente e sem transformar em texto de conversa.
   */
  submitTarget?:
    | "imob.owners.create"
    | "imob.owners.update"
    | "imob.properties.create"
    | "imob.properties.batch"
    | "imob.properties.update"
    | "imob.properties.archive_batch"
    | "imob.rentals.create"
    | "imob.tokenization.interest"
    | "imob.documents.link"
    | "imob.contracts.rental"
    | "imob.contracts.sale"
    | "imob.rentals.update"
    | "imob.rentals.close"
    | "imob.rentals.history"
    | "imob.deals.create";
  fields: ImobPresentationFormField[];
  actions?: ImobPresentationFormAction[];
};

export type ImobExecutionRequest = {
  intent: "capture" | "match" | "lead" | "visit" | "listing" | "documents" | "proposal" | "deal" | "contract" | "commission" | "adjustment";
  operation:
    | "owner.create"
    | "property.create"
    | "listing.activate"
    | "lead.qualify"
    | "visit.schedule"
    | "documents.collect"
    | "proposal.create"
    | "deal.review"
    | "contract.prepare"
    | "commission.settle"
    | "adjustment.apply";
  action: string;
  prompt: string;
  input: Record<string, unknown>;
};

export type ImobOperationalOwner = "Corretor" | "Jurídico" | "Financeiro" | "Cliente" | "IMOB Ops";

export type ImobCaseJourneyType =
  | "property_capture"
  | "lead_qualification"
  | "proposal"
  | "visit_follow_up"
  | "negotiation"
  | "documentation"
  | "contract"
  | "closing"
  | "commission"
  | "temporada_rules"
  | "operations";

export type ImobCasePartyRole =
  | "broker"
  | "manager"
  | "owner"
  | "buyer"
  | "seller"
  | "tenant"
  | "landlord"
  | "operator";

export type ImobCaseCommercialGoal =
  | "captacao"
  | "qualificacao"
  | "proposta"
  | "visita"
  | "negociacao"
  | "documentacao"
  | "contrato"
  | "fechamento"
  | "comissao"
  | "temporada"
  | "operacao";

export type ImobCaseRecommendedAction = {
  id: string;
  label: string;
  actionType: "consultive" | "operational" | "governed";
  inputHint?: string;
  reasonCode?: string;
};

export type ImobEntityKey =
  | "owner"
  | "property"
  | "lead"
  | "visit"
  | "listing"
  | "documents"
  | "proposal"
  | "deal"
  | "contract"
  | "commission"
  | "adjustment";

export type ImobActionKey =
  | "create"
  | "update"
  | "search"
  | "qualify"
  | "schedule"
  | "activate"
  | "collect"
  | "review"
  | "prepare"
  | "settle"
  | "adjust";

export type ImobCanonicalCase = {
  journeyType?: ImobCaseJourneyType;
  partyRole?: ImobCasePartyRole;
  commercialGoal?: ImobCaseCommercialGoal;
  recommendedActions?: ImobCaseRecommendedAction[];
  blockedActions?: string[];
  missingContext?: string[];
  reasonCodes?: string[];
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
  flow: string;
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

export type ImobAgentActivityRole = "owner" | "supporting" | "guardian";

export type ImobAgentActivityMode =
  | "read_only"
  | "draft"
  | "propose_action"
  | "execute"
  | "audit";

export type ImobAgentActivityStatus =
  | "queued"
  | "analyzing"
  | "working"
  | "blocked"
  | "completed"
  | "requires_confirmation";

export type ImobAgentActivityEvent = {
  agentId: string;
  agentLabel: string;
  displayPrefix?: "Agente";
  role: ImobAgentActivityRole;
  mode: ImobAgentActivityMode;
  status: ImobAgentActivityStatus;
  visibleMessage: string;
  reasonCode?: string;
  evidenceId?: string;
  startedAt?: string;
  completedAt?: string;
};

export type ImobAgentRuntimeMetadata = {
  contractId: "imob.case_concierge.v1";
  contractVersion: 1;
  visibleAgentId: "IMOB";
  visibleName: "IMOB";
  role: "vertical_case_concierge";
  sourceOfTruth: "imob_orchestrator_contract";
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
    runtimeExtensions: Array<{
      capabilityId: string;
      category: "runtime_extension" | "external_integration" | "worker_orchestration";
      ownerAgent: string;
      visibleAgentId: "IMOB";
      status: "proposed" | "mapped" | "partial" | "ready_for_shadow" | "shadow" | "pilot" | "active";
      executionMode: "manual" | "assisted" | "shadow" | "pilot" | "automated";
      riskTier: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
      rolloutStage: "backlog" | "design" | "shadow" | "pilot" | "small" | "broad";
      requiresConsent: boolean;
      requiresHumanApproval: boolean;
      requiresEvidence: boolean;
      policyRequired: boolean;
      initialImplementation: string;
      dependsOn: readonly string[];
    }>;
    externalIntegrations: Array<{
      capabilityId: string;
      category: "runtime_extension" | "external_integration" | "worker_orchestration";
      ownerAgent: string;
      visibleAgentId: "IMOB";
      status: "proposed" | "mapped" | "partial" | "ready_for_shadow" | "shadow" | "pilot" | "active";
      executionMode: "manual" | "assisted" | "shadow" | "pilot" | "automated";
      riskTier: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
      rolloutStage: "backlog" | "design" | "shadow" | "pilot" | "small" | "broad";
      requiresConsent: boolean;
      requiresHumanApproval: boolean;
      requiresEvidence: boolean;
      policyRequired: boolean;
      initialImplementation: string;
      dependsOn: readonly string[];
    }>;
    workerOrchestration: Array<{
      capabilityId: string;
      category: "runtime_extension" | "external_integration" | "worker_orchestration";
      ownerAgent: string;
      visibleAgentId: "IMOB";
      status: "proposed" | "mapped" | "partial" | "ready_for_shadow" | "shadow" | "pilot" | "active";
      executionMode: "manual" | "assisted" | "shadow" | "pilot" | "automated";
      riskTier: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
      rolloutStage: "backlog" | "design" | "shadow" | "pilot" | "small" | "broad";
      requiresConsent: boolean;
      requiresHumanApproval: boolean;
      requiresEvidence: boolean;
      policyRequired: boolean;
      initialImplementation: string;
      dependsOn: readonly string[];
    }>;
  };
};

export type ImobPresentationMetadata = {
  confidence?: ImobPresentationConfidence;
  choiceStyle?: ImobPresentationChoiceStyle;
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
      intent:
        | "capture"
        | "match"
        | "lead"
        | "visit"
        | "listing"
        | "documents"
        | "proposal"
        | "deal"
        | "contract"
        | "rules"
        | "commission"
        | "adjustment";
      score: number;
      reason: string;
    }>;
  };
};

export type ImobOperationalPresentation = {
  text: string;
  metadata?: ImobPresentationMetadata;
  card?: ImobPresentationCard;
  proof?: {
    required: boolean;
    ready: boolean;
    state: "not_required" | "pending" | "ready" | "failed";
    runId?: string | null;
    txId?: string | null;
    receiptPath?: string | null;
    bundlePath?: string | null;
    verifyUrl?: string | null;
  };
  blocks?: ImobPresentationBlock[];
  agentActivities?: ImobAgentActivityEvent[];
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
  pendingFieldLabels?: string[];
  dedupeKey?: string;
  /** Payload estruturado de coleta de slots — emitido pelo engine, renderizado pelo frontend sem lógica cognitiva. */
  slotCollection?: {
    mission: string;
    title: string;
    description?: string;
    fields: string[];
    prefilled?: Record<string, string>;
    propertyCandidates?: Array<{ id: string; label: string }>;
  };
};

export type ImobResolveTurnResponse = {
  propertyCapture?: import("@eiah/contracts").ImobPropertyCaptureResult;
  propertyUnitIntake?: import("@eiah/contracts").ImobPropertyUnitIntake;
  mode: "consult" | "search" | "execute" | "search_knowledge" | "blocked";
  action: string;
  threadLabel: string;
  conversationState: ImobThreadConversationState;
  presentation: ImobOperationalPresentation;
  executionRequest?: ImobExecutionRequest;
  searchRequest?: {
    query: string;
    region?: string | null;
    segment?: "locacao" | "venda" | "ambos" | null;
    slots?: Partial<ImobSearchSlotState> | null;
    offset?: number;
    limit?: number;
  };
  knowledgeRequest?: {
    query: string;
    filters: {
      region?: string | null;
      segment?: "locacao" | "venda" | "ambos" | null;
      sourceTypes?: Array<"drive" | "upload" | "web" | "internal_doc">;
    };
  };
  entitlements?: {
    REAL_ESTATE_CORE: boolean;
    IMOB_INSTALLED?: boolean;
  };
  caseContext?: ImobCaseContext | null;
};

export type ImobInventorySearchResponse = {
  query: string;
  region: string;
  segment: "locacao" | "venda" | "ambos";
  items: Array<{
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
  }>;
  total: number;
  offset: number;
  limit: number;
  presentation: {
    text: string;
    card?: ImobPresentationCard;
    widget?: ImobPresentationWidget;
  };
  tenantId: string;
  workspaceId: string;
  entitlements: {
    REAL_ESTATE_CORE: boolean;
    IMOB_INSTALLED?: boolean;
  };
};

export type ImobKnowledgeSearchResponse = {
  query: string;
  appliedFilters: {
    region?: string | null;
    segment?: "locacao" | "venda" | "ambos" | null;
    documentType?: string | null;
    operationType?: string | null;
    tags?: string[] | null;
    sourceTypes?: Array<"drive" | "upload" | "web" | "internal_doc"> | null;
  };
  searchContext: {
    resolvedRegion: string;
    resolvedSegment: "locacao" | "venda" | "ambos";
    sourceTypes: Array<"drive" | "upload" | "web" | "internal_doc">;
    sourceLabels: string[];
    explicitFilterCount: number;
    scopeLabel: string;
    documentType?: string | null;
    operationType?: string | null;
    tags?: string[] | null;
    provenance: {
      driveSyncActive: boolean;
      driveSnapshotSyncedAt?: string | null;
      totalDriveSnapshotDocuments: number;
      webSyncActive: boolean;
      webSnapshotSyncedAt?: string | null;
      totalWebSnapshotDocuments: number;
      totalWorkspaceUploadDocuments: number;
      totalSeedDocuments: number;
      origins: Array<{
        origin: "drive_snapshot" | "web_snapshot" | "workspace_upload" | "seed_catalog";
        count: number;
      }>;
    };
  };
  total: number;
  items: ImobKnowledgeSearchItem[];
  tenantId: string;
  workspaceId: string;
  entitlements: {
    REAL_ESTATE_CORE: boolean;
    IMOB_INSTALLED?: boolean;
  };
};

export async function apiListImobChatConversations(params?: { limit?: number; q?: string }) {
  const query = new URLSearchParams();
  if (typeof params?.limit === "number") query.append("limit", String(params.limit));
  if (params?.q?.trim()) query.append("q", params.q.trim());
  const qs = query.toString() ? `?${query.toString()}` : "";
  return http<{ ok: true; items: ImobChatConversation[]; capabilities?: { search?: boolean; rename?: boolean; delete?: boolean } }>(`/imob/chat/conversations${qs}`, { method: "GET" });
}

export async function apiRenameImobChatConversation(conversationId: string, title: string) {
  return http<{ ok: true; conversationId: string; title: string }>(`/imob/chat/conversations/${encodeURIComponent(conversationId)}`, {
    method: "PATCH", body: JSON.stringify({ title }),
  });
}

export async function apiDeleteImobChatConversation(conversationId: string) {
  return http<{ ok: true; conversationId: string; deleted: true }>(`/imob/chat/conversations/${encodeURIComponent(conversationId)}`, {
    method: "DELETE", body: JSON.stringify({ confirm: true }),
  });
}

export async function apiCreateImobChatConversation(body?: {
  title?: string;
  metadata?: Record<string, unknown>;
}) {
  return http<{ ok: true; conversation: ImobChatConversation }>(`/imob/chat/conversations`, {
    method: "POST",
    body: JSON.stringify(body ?? {}),
  });
}

export async function apiListImobChatMessages(conversationId: string, params?: { limit?: number }) {
  const query = new URLSearchParams();
  if (typeof params?.limit === "number") query.append("limit", String(params.limit));
  const qs = query.toString() ? `?${query.toString()}` : "";
  return http<{ ok: true; items: ImobChatMessage[] }>(`/imob/chat/conversations/${conversationId}/messages${qs}`, {
    method: "GET",
  });
}

export async function apiListImobChatThreads(conversationId: string) {
  return http<{ ok: true; items: ImobChatThread[] }>(
    `/imob/chat/conversations/${conversationId}/threads`,
    { method: "GET" }
  );
}

export async function apiCreateImobChatMessage(
  conversationId: string,
  body: {
    role: "user" | "assistant" | "system";
    content: string;
    intent?: string;
    action?: string;
    threadId?: string;
    threadLabel?: string;
    threadStatus?: "active" | "waiting" | "done" | "blocked";
    runId?: string;
    txId?: string;
    receiptPath?: string;
    bundlePath?: string;
    metadata?: Record<string, unknown>;
  }
) {
  return http<{ ok: true; message: ImobChatMessage }>(`/imob/chat/conversations/${conversationId}/messages`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export async function apiGenerateImobContract(body: {
  contractType: "locacao" | "compra_venda" | "administracao" | "temporada";
  answers: Record<string, unknown>;
  conversationId?: string;
  legalVersion?: string;
  runId?: string;
}) {
  return http<{ ok: true; data: ImobContractPreview }>(`/imob/contracts/generate`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export async function apiGetImobChatInterviewState(conversationId: string) {
  return http<{
    ok: true;
    state: ImobContractInterviewState | null;
    updatedAt: string | null;
  }>(`/imob/chat/conversations/${conversationId}/interview-state`, {
    method: "GET",
  });
}

export async function apiUpsertImobChatInterviewState(
  conversationId: string,
  body: { state: ImobContractInterviewState }
) {
  return http<{
    ok: true;
    state: ImobContractInterviewState;
    updatedAt: string;
  }>(`/imob/chat/conversations/${conversationId}/interview-state`, {
    method: "PUT",
    body: JSON.stringify(body),
  });
}

export async function apiCreateImobChatTelemetry(
  body: {
    conversationId: string;
    event:
      | "message_to_plan_ms"
      | "plan_to_execute_ms"
      | "chat_to_run_link_coverage"
      | "message_persist_success_rate"
      | "ux_interaction";
    value: number;
    metadata?: Record<string, unknown>;
  }
) {
  return http<{ ok: true; telemetry: { id: string; createdAt: string } }>(`/imob/chat/telemetry`, {
    method: "POST",
    body: JSON.stringify({
      ...body,
      metadata: {
        surfaceRoute: "/app/imob/chat",
        ...(body.metadata ?? {}),
      },
    }),
  });
}

export async function apiResolveImobTurn(body: {
  /** Intake consultivo do mesmo runtime IMOB, antes de enviar o cadastro estruturado. */
  intake?: "property_units" | "property_draft";
  propertyCapture?: import("@eiah/contracts").ImobPropertyCaptureRequest;
  message: string;
  threadLabel?: string | null;
  threadId?: string | null;
  caseId?: string | null;
  recipeId?: string | null;
  threadState?: ImobThreadConversationState | null;
  actionId?: string | null;
  continuityReplyRef?: string | null;
  /** Explicit support for conversational continuity v1, scoped to this live interaction. */
  continuityContextRef?: string | null;
}, signal?: AbortSignal) {
  return http<{ ok: true; data: ImobResolveTurnResponse }>(`/imob/chat/resolve-turn`, {
    method: "POST",
    body: JSON.stringify(body),
    signal,
  });
}

/**
 * P11: o Front Door pergunta ao IMOB, SOMENTE LEITURA, se o turno é uma necessidade/contratação transversal (`claimOnly`).
 * `claimed:false` não grava nada e deixa o Front Door seguir com o seu fluxo normal.
 */
export async function apiClaimImobTurn(body: Parameters<typeof apiResolveImobTurn>[0]) {
  return http<
    | { ok: true; claimed: false; data: null; reasonCode?: string }
    | { ok: true; claimed: true; data: ImobResolveTurnResponse }
  >(`/imob/chat/resolve-turn`, {
    method: "POST",
    body: JSON.stringify({ ...body, claimOnly: true }),
  });
}

export async function apiCancelImobPendingAction(
  caseId: string,
  body?: { actionId?: string | null; threadId?: string | null },
) {
  return http<{ ok: true; data: { status: string; reasonCode: string; actionId: string; caseId: string } }>(
    `/imob/cases/${encodeURIComponent(caseId)}/cancel-pending-action`,
    { method: "POST", body: JSON.stringify(body ?? {}) },
  );
}

export type ImobCepLookupResponse = {
  cep: string;
  city: string;
  state: string;
  neighborhood: string | null;
  street: string | null;
  address: string | null;
};

export async function apiLookupImobCep(cep: string) {
  return http<{ ok: true; data: ImobCepLookupResponse }>(`/imob/lookup/cep/${encodeURIComponent(cep)}`, {
    method: "GET",
  });
}

export async function apiListImobOwners() {
  return http<{ ok: true; data: { items: ImobOwner[] } }>(`/imob/owners`, {
    method: "GET",
  });
}

export type ImobOwnerCreateRequest = {
  name: string;
  personType: "person" | "company";
  document: string | null;
  phone: string | null;
  email: string | null;
  status: string;
  pendingItems: string[];
  metadata: Record<string, unknown>;
};

export async function apiCreateImobOwner(body: ImobOwnerCreateRequest) {
  return http<{ ok: true; data: ImobOwner }>(`/imob/owners`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export type ImobOwnerUpdateRequest = Omit<ImobOwnerCreateRequest, "metadata">;

export async function apiUpdateImobOwner(ownerId: string, body: ImobOwnerUpdateRequest) {
  return http<{ ok: true; data: ImobOwner }>(`/imob/owners/${encodeURIComponent(ownerId)}`, {
    method: "PATCH",
    body: JSON.stringify(body),
  });
}

export async function apiArchiveImobOwner(ownerId: string) {
  return http<{ ok: true; data: ImobOwner }>(`/imob/owners/${encodeURIComponent(ownerId)}`, {
    method: "DELETE",
  });
}

export type ImobPropertyCreateRequest = {
  ownerId?: string;
  propertyType: string;
  /** Destinação inicial do ativo; ausente = ainda não informada (≠ "sem_destinacao"). */
  goal?: string;
  address: string;
  city: string;
  neighborhood: string | null;
  areaM2?: number;
  bedrooms?: number;
  bathrooms?: number;
  garageSpots?: number;
  status: string;
  metadata: Record<string, unknown>;
};

export type ImobPropertyUpdateRequest = {
  ownerId: string | null;
  propertyType: string;
  /** Ausente = destinação inalterada. */
  goal?: string;
  address: string;
  city: string;
  neighborhood: string | null;
  areaM2: number | null | undefined;
  bedrooms: number | null | undefined;
  bathrooms: number | null | undefined;
  garageSpots: number | null | undefined;
  metadata: Record<string, unknown>;
};

export async function apiUpdateImobProperty(propertyId: string, body: ImobPropertyUpdateRequest) {
  return http<{ ok: true; data: ImobProperty }>(`/imob/properties/${encodeURIComponent(propertyId)}`, {
    method: "PATCH",
    body: JSON.stringify(body),
  });
}

export async function apiArchiveImobProperty(propertyId: string) {
  return http<{ ok: true; data: ImobProperty }>(`/imob/properties/${encodeURIComponent(propertyId)}`, {
    method: "DELETE",
  });
}

export async function apiCreateImobProperty(body: ImobPropertyCreateRequest) {
  return http<{ ok: true; data: ImobProperty }>(`/imob/properties`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export type ImobRentalChargePayer = "inquilino" | "proprietario" | "dispensado" | "nao_existe" | "desconhecido";

export type ImobRentalLeaseCreateRequest = {
  propertyId: string;
  tenantName: string;
  tenantDocument: string | null;
  tenantPhone: string | null;
  tenantEmail: string | null;
  agreementType: "escrito" | "verbal" | "desconhecido";
  startDate: string | null;
  endDate: string | null;
  rentCents: number | null;
  dueDay: number | null;
  adjustmentIndex: string | null;
  adjustmentMonth: number | null;
  guaranteeType: "caucao" | "fiador" | "seguro_fianca" | "titulo_capitalizacao" | "nenhuma" | "desconhecido";
  guaranteeAmountCents: number | null;
  iptu: ImobRentalChargePayer;
  condominio: ImobRentalChargePayer;
  condominioAmountCents: number | null;
  /** Presente = locação histórica (já encerrada): nasce no histórico e não ocupa o imóvel. */
  closure?: { endedOn: string; reason: ImobRentalCloseReason; notes?: string | null };
};

export type ImobRentalLeaseCreateResponse = {
  caseId: string;
  propertyId: string;
  propertyLabel: string;
  tenantName: string;
  tenantDocumentMasked: string | null;
  pendingItems: string[];
  historical?: boolean;
};

export async function apiCreateImobRentalLease(body: ImobRentalLeaseCreateRequest) {
  return http<{ ok: true; data: ImobRentalLeaseCreateResponse }>(`/imob/rentals`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export type ImobRentalCloseReason = "fim_contrato" | "rescisao_locatario" | "rescisao_locador" | "inadimplencia" | "venda_imovel" | "outro";

export type ImobActiveRentalLease = {
  caseId: string;
  values: ImobRentalLeaseCreateRequest & { notes?: string | null };
  pendingItems: string[];
};

export type ImobRentalHistoryItem = {
  caseId: string;
  status: "active" | "closed";
  tenantName: string | null;
  tenantDocumentMasked: string | null;
  startDate: string | null;
  endDate: string | null;
  endedOn: string | null;
  closeReason: ImobRentalCloseReason | null;
  rentCents: number | null;
  documents: Array<{ documentId: string; category: string; fileName: string; url: string | null }>;
  registeredAt: string;
};

export async function apiGetImobActiveRentalLease(propertyId: string) {
  const qs = new URLSearchParams({ propertyId });
  return http<{ ok: true; data: ImobActiveRentalLease }>(`/imob/rentals/active?${qs.toString()}`, { method: "GET" });
}

export async function apiUpdateImobRentalLease(body: ImobRentalLeaseCreateRequest) {
  return http<{
    ok: true;
    data: { caseId: string; changed: string[]; pendingItems: string[]; tenantDocumentMasked?: string | null; unchanged: boolean };
  }>(`/imob/rentals/active`, { method: "PATCH", body: JSON.stringify(body) });
}

export async function apiCloseImobRentalLease(body: { propertyId: string; endedOn: string; reason: ImobRentalCloseReason; notes?: string | null }) {
  return http<{ ok: true; data: { caseId: string; endedOn: string; reason: ImobRentalCloseReason } }>(`/imob/rentals/close`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export async function apiGetImobRentalHistory(propertyId: string) {
  const qs = new URLSearchParams({ propertyId });
  return http<{ ok: true; data: { propertyId: string; items: ImobRentalHistoryItem[] } }>(`/imob/rentals/history?${qs.toString()}`, { method: "GET" });
}

export type ImobAssetDealCreateRequest = {
  propertyId: string;
  kind: "venda" | "permuta";
  state: "em_andamento" | "concluida";
  askingPriceCents?: number | null;
  counterpartyName?: string | null;
  receivedAssetDescription?: string | null;
  receivedValueCents?: number | null;
  tornaCents?: number | null;
  notes?: string | null;
};

export type ImobAssetDealCreateResponse = {
  caseId: string;
  propertyId: string;
  propertyLabel: string;
  kind: "venda" | "permuta";
  state: "em_andamento" | "concluida";
  askingPriceCents: number | null;
  propertyProjection: "applied" | "kept_in_deal_only" | "not_applicable";
};

export async function apiCreateImobAssetDeal(body: ImobAssetDealCreateRequest) {
  return http<{ ok: true; data: ImobAssetDealCreateResponse }>(`/imob/deals`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export async function apiCompleteImobAssetDeal(body: { caseId: string; notes?: string | null }) {
  return http<{ ok: true; data: { caseId: string; kind: "venda" | "permuta"; propertyId: string | null } }>(`/imob/deals/complete`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export async function apiListImobProperties() {
  return http<{ ok: true; data: { items: ImobProperty[] } }>(`/imob/properties`, {
    method: "GET",
  });
}

export type ImobCaseCreateRequest = {
  flow: string;
  stage: string;
  status: string;
  ownerId?: string;
  propertyId?: string;
  nextStep?: string;
  metadata?: Record<string, unknown>;
};

export async function apiCreateImobCase(body: ImobCaseCreateRequest) {
  return http<{ ok: true; data: ImobCase }>(`/imob/cases`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export type ImobDocumentLinkRequest = {
  subjectType: "owner" | "property" | "rental";
  /** owner → ownerId; property e rental → propertyId (a locação é a ativa do imóvel). */
  subjectId: string;
  category: string;
  documentIds: string[];
  notes?: string | null;
};

export type ImobLinkedDocument = {
  documentId: string;
  category: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  url: string;
  linkedAt: string;
};

export async function apiLinkImobDocuments(body: ImobDocumentLinkRequest) {
  return http<{
    ok: true;
    data: {
      subjectType: "owner" | "property" | "rental";
      subjectId: string;
      added: ImobLinkedDocument[];
      total: number;
      pendingItems?: string[];
      contractPendingCleared?: boolean;
    };
  }>(`/imob/documents/link`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export type ImobRentalContractPrefill = {
  propertyId: string;
  leaseCaseId: string;
  landlordName: string | null;
  landlordDocument: string | null;
  tenantName: string | null;
  tenantDocument: string | null;
  propertyAddress: string | null;
  purpose: "residencial" | "comercial" | null;
  registryNumber: string | null;
  startDate: string | null;
  durationMonths: number | null;
  rentCents: number | null;
  dueDay: number | null;
  adjustmentIndex: string | null;
  adjustmentMonth: number | null;
  guaranteeType: string | null;
  guaranteeAmountCents: number | null;
  guarantorName: string | null;
  iptu: string | null;
  condominio: string | null;
  condominioAmountCents: number | null;
  forumCity: string | null;
  gaps: string[];
};

export type ImobRentalContractGenerateRequest = {
  propertyId: string;
  landlordName: string;
  landlordDocument: string;
  tenantName: string;
  tenantDocument: string;
  propertyAddress: string;
  purpose: "residencial" | "comercial";
  registryNumber?: string | null;
  startDate: string;
  durationMonths: number;
  rentCents: number;
  dueDay: number;
  adjustmentIndex?: "IPCA" | "IGP-M" | "INPC" | null;
  adjustmentMonth?: number | null;
  guaranteeType: "caucao" | "fiador" | "seguro_fianca" | "titulo_capitalizacao" | "nenhuma" | "desconhecido";
  guaranteeAmountCents?: number | null;
  guarantorName?: string | null;
  iptu: string;
  condominio: string;
  condominioAmountCents?: number | null;
  forumCity: string;
  extraClause?: string | null;
};

export async function apiGetImobRentalContractPrefill(propertyId: string) {
  const qs = new URLSearchParams({ propertyId });
  return http<{ ok: true; data: ImobRentalContractPrefill }>(`/imob/contracts/rental/prefill?${qs.toString()}`, { method: "GET" });
}

export async function apiGenerateImobRentalContract(body: ImobRentalContractGenerateRequest) {
  return http<{
    ok: true;
    data: { leaseCaseId: string; propertyId: string; contractText: string; endDate: string; writtenBack: string[]; fileName: string };
  }>(`/imob/contracts/rental/generate`, { method: "POST", body: JSON.stringify(body) });
}

export type ImobSaleContractPrefill = {
  propertyId: string;
  saleCaseId: string | null;
  sellerName: string | null;
  sellerDocument: string | null;
  buyerName: string | null;
  buyerDocument: string | null;
  propertyAddress: string | null;
  registryNumber: string | null;
  priceCents: number | null;
  downPaymentCents: number | null;
  paymentMethod: string | null;
  balanceTerms: string | null;
  deedDeadlineDays: number | null;
  possession: string | null;
  commissionPercent: number | null;
  forumCity: string | null;
  gaps: string[];
};

export type ImobSaleContractGenerateRequest = {
  propertyId: string;
  sellerName: string;
  sellerDocument: string;
  buyerName: string;
  buyerDocument: string;
  propertyAddress: string;
  registryNumber?: string | null;
  priceCents: number;
  downPaymentCents?: number | null;
  paymentMethod: "a_vista" | "financiamento" | "parcelado";
  balanceTerms?: string | null;
  deedDeadlineDays: number;
  possession: "assinatura" | "escritura" | "quitacao";
  commissionPercent?: number | null;
  forumCity: string;
  extraClause?: string | null;
};

export async function apiGetImobSaleContractPrefill(propertyId: string) {
  const qs = new URLSearchParams({ propertyId });
  return http<{ ok: true; data: ImobSaleContractPrefill }>(`/imob/contracts/sale/prefill?${qs.toString()}`, { method: "GET" });
}

export async function apiGenerateImobSaleContract(body: ImobSaleContractGenerateRequest) {
  return http<{
    ok: true;
    data: { saleCaseId: string; propertyId: string; contractText: string; writtenBack: string[]; fileName: string };
  }>(`/imob/contracts/sale/generate`, { method: "POST", body: JSON.stringify(body) });
}

export async function apiListImobCases(params?: { flow?: string; status?: string; workspaceId?: string }) {
  const query = new URLSearchParams();
  if (params?.flow) query.append("flow", params.flow);
  if (params?.status) query.append("status", params.status);
  if (params?.workspaceId) query.append("workspaceId", params.workspaceId);
  const qs = query.toString() ? `?${query.toString()}` : "";
  return http<{ ok: true; data: { items: ImobCase[] } }>(`/imob/cases${qs}`, {
    method: "GET",
  });
}

export async function apiListImobPriorityQueue(params?: { limit?: number }) {
  const query = new URLSearchParams();
  if (typeof params?.limit === "number" && Number.isFinite(params.limit)) query.set("limit", String(params.limit));
  const qs = query.toString() ? `?${query.toString()}` : "";
  return http<{
    ok: true;
    data: {
      generatedAt: string;
      items: ImobPriorityQueueItem[];
    };
  }>(`/imob/control/priority-queue${qs}`, { method: "GET" });
}

export async function apiListImobWaitingOnBoard() {
  return http<{
    ok: true;
    data: {
      generatedAt: string;
      items: ImobWaitingOnBucket[];
    };
  }>(`/imob/control/waiting-on-board`, { method: "GET" });
}

export async function apiListImobBottleneckHeatmap() {
  return http<{
    ok: true;
    data: {
      generatedAt: string;
      items: ImobHeatmapCell[];
    };
  }>(`/imob/control/bottleneck-heatmap`, { method: "GET" });
}

export async function apiGetImobExecutiveSummary() {
  return http<{
    ok: true;
    data: {
      generatedAt: string;
      specialistLoad: ImobSpecialistLoadMetric[];
      rescueIndex: ImobRescueMetric[];
    };
  }>(`/imob/control/executive-summary`, { method: "GET" });
}

export async function apiListImobApprovalContext(params?: { limit?: number }) {
  const query = new URLSearchParams();
  if (typeof params?.limit === "number" && Number.isFinite(params.limit)) query.set("limit", String(params.limit));
  const qs = query.toString() ? `?${query.toString()}` : "";
  return http<{
    ok: true;
    data: {
      generatedAt: string;
    } & ImobApprovalContext;
  }>(`/imob/control/approval-context${qs}`, { method: "GET" });
}

export async function apiPostImobApprovalAction(body: ImobApprovalActionInput) {
  return http<{
    ok: true;
    data: {
      action: ImobApprovalActionInput["action"];
      reasonCode: ImobReasonCode;
      specialistId: string;
      requiresApproval: boolean;
      requiresEvidence: boolean;
      evidenceRefs: string[];
      case: ImobCase;
    };
  }>(`/imob/control/approval-actions`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export async function apiListImobFollowUps(params?: { onlyOverdue?: boolean; limit?: number; caseId?: string }) {
  const query = new URLSearchParams();
  if (params?.onlyOverdue !== undefined) query.set("onlyOverdue", params.onlyOverdue ? "true" : "false");
  if (typeof params?.limit === "number" && Number.isFinite(params.limit)) query.set("limit", String(params.limit));
  if (params?.caseId) query.set("caseId", params.caseId);
  const qs = query.toString() ? `?${query.toString()}` : "";
  return http<{
    ok: true;
    data: {
      generatedAt: string;
      totals: { items: number; overdue: number; highSeverity: number };
      items: ImobCrmFollowUpItem[];
    };
  }>(`/imob/followups/pending${qs}`, { method: "GET" });
}

export async function apiRunImobFollowUps(body?: { dryRun?: boolean; onlyOverdue?: boolean; limit?: number; caseId?: string | null }) {
  return http<{
    ok: true;
    data: {
      dryRun: boolean;
      scanned: number;
      triggered: number;
      suppressed: number;
      items: ImobCrmFollowUpItem[];
    };
  }>(`/imob/followups/run`, {
    method: "POST",
    body: JSON.stringify(body ?? {}),
  });
}

export async function apiGetImobKpiFunnel(params?: { windowDays?: number; from?: string; to?: string }) {
  const query = new URLSearchParams();
  if (typeof params?.windowDays === "number" && Number.isFinite(params.windowDays)) query.set("windowDays", String(params.windowDays));
  if (params?.from) query.set("from", params.from);
  if (params?.to) query.set("to", params.to);
  const qs = query.toString() ? `?${query.toString()}` : "";
  return http<{ ok: true; data: ImobKpiFunnel }>(`/imob/kpis/funnel${qs}`, { method: "GET" });
}

export async function apiListImobCaseCosts(params?: { windowDays?: number; caseIds?: string[]; workspaceId?: string }) {
  const query = new URLSearchParams();
  if (typeof params?.windowDays === "number" && Number.isFinite(params.windowDays)) query.set("windowDays", String(params.windowDays));
  if (params?.caseIds?.length) query.set("caseIds", params.caseIds.join(","));
  if (params?.workspaceId) query.append("workspaceId", params.workspaceId);
  const qs = query.toString() ? `?${query.toString()}` : "";
  return http<{ ok: true; data: ImobCaseCostSnapshot }>(`/imob/cases/costs${qs}`, { method: "GET" });
}

export async function apiGetImobKpiPerformance(params?: { windowDays?: number; from?: string; to?: string }) {
  const query = new URLSearchParams();
  if (typeof params?.windowDays === "number" && Number.isFinite(params.windowDays)) query.set("windowDays", String(params.windowDays));
  if (params?.from) query.set("from", params.from);
  if (params?.to) query.set("to", params.to);
  const qs = query.toString() ? `?${query.toString()}` : "";
  return http<{ ok: true; data: ImobKpiPerformance }>(`/imob/kpis/performance${qs}`, { method: "GET" });
}

export async function apiSearchImobInventory(body: {
  query: string;
  region?: string | null;
  segment?: "locacao" | "venda" | "ambos" | null;
  slots?: Partial<ImobSearchSlotState> | null;
  offset?: number;
  limit?: number;
}) {
  return http<{ ok: true; data: ImobInventorySearchResponse }>(`/imob/search/inventory`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

/**
 * IMOB runtime shadow state (chat.vertical_runtime_shadow_state.v1).
 * Read-only, sideEffects=0. The backend route is gated by
 * EIAH_CHAT_IMOB_RUNTIME_SHADOW_ROUTE_ENABLED (default OFF) and returns 404
 * when disabled — callers must handle that as a normal, expected outcome,
 * not an exceptional one. See apps/web/src/features/imob/imobRuntimeShadowClient.ts
 * for the fail-closed wrapper.
 */
export type ImobRuntimeShadowEngineRequest = {
  intent: { verticalId: string | null; label?: string | null; capabilityId?: string | null };
  confidenceSignals: {
    verticalEvidence: "explicit" | "contextual" | "absent";
    capabilityEvidence: "explicit" | "contextual" | "absent";
    competingIntent: boolean;
  };
  registry: unknown;
  handoffId: string;
  refs?: {
    conversationId?: string;
    threadId?: string;
    caseId?: string;
    entityRef?: { type: string; id: string };
  };
  governance: {
    tenantId: string;
    workspaceId: string;
    scope: string;
    registry: { decision: "allowed" | "denied" | "not_evaluated" };
    rbac: { decision: "allowed" | "denied" | "not_required" | "not_evaluated" };
    entitlement: { decision: "allowed" | "denied" | "not_required" | "not_evaluated" };
    policy: { decision: "allowed" | "denied" | "not_required" | "not_evaluated" };
    hitl: { status: "not_required" | "required" | "approved" | "rejected" | "expired" | "not_evaluated" };
  };
  reply?: string;
};

export type ImobRuntimeShadowStateResponse = {
  kind: "chat.vertical_runtime_shadow_state.v1";
  verticalId: "imob";
  stage: "candidate" | "clarification" | "handoff" | "blocked" | "not_applicable";
  source: "runtime_shadow";
  sideEffects: 0;
  handoff?: {
    kind: "chat.vertical_handoff_preflight.v1";
    verticalId: "imob";
    capabilityId: string;
    handoffIntentKey: string;
    source: "high_confidence" | "clarification_confirmed";
    allowedNextActions: string[];
    defaultNextAction: string;
    sideEffects: 0;
  };
  clarification?: {
    kind: "chat.vertical_clarification.v1";
    verticalId: "imob";
    capabilityId: string;
    reason: string;
    questionKey: string;
    allowedReplies: string[];
    defaultReply: string;
    sideEffects: 0;
  };
  reasonCode?: string;
};

export async function apiGetImobRuntimeShadowState(
  body: ImobRuntimeShadowEngineRequest,
): Promise<ImobRuntimeShadowStateResponse> {
  return http<ImobRuntimeShadowStateResponse>(`/imob/chat/runtime-shadow-state`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export async function apiSearchImobKnowledge(body: {
  query: string;
  filters?: {
    region?: string | null;
    segment?: "locacao" | "venda" | "ambos" | null;
    documentType?: string | null;
    operationType?: string | null;
    tags?: string[];
    sourceTypes?: Array<"drive" | "upload" | "web" | "internal_doc">;
  };
}) {
  return http<{ ok: true; data: ImobKnowledgeSearchResponse }>(`/imob/knowledge/search`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export async function apiGetImobChatTelemetrySummary(params?: {
  conversationId?: string;
  windowHours?: number;
}) {
  const query = new URLSearchParams();
  if (params?.conversationId) query.append("conversationId", params.conversationId);
  if (typeof params?.windowHours === "number") query.append("windowHours", String(params.windowHours));
  const qs = query.toString() ? `?${query.toString()}` : "";
  return http<{
    ok: true;
    data: {
      conversationId: string | null;
      windowHours: number;
      generatedAt: string;
      totals: {
        events: number;
        messageToPlanAvgMs: number | null;
        planToExecuteAvgMs: number | null;
        chatToRunCoveragePct: number;
        persistSuccessRatePct: number;
      };
      metrics: Array<{
        event: string;
        count: number;
        avg: number;
        p95: number;
        min: number;
        max: number;
      }>;
      commercial: {
        recommendedActionSelections: number;
        widgetActionSelections: number;
        businessExports: number;
        caseRecoveries: number;
        attachmentReads: number;
      };
      byJourney: Array<{
        journeyType: string;
        events: number;
        stages: string[];
        actions: string[];
      }>;
    };
  }>(`/imob/chat/telemetry/summary${qs}`, { method: "GET" });
}

export async function apiGetImobChatConversationSnapshot(conversationId: string) {
  return http<{
    ok: true;
    snapshot: ImobConversationSnapshot;
  }>(`/imob/chat/conversations/${conversationId}/snapshot`, {
    method: "GET",
  });
}

export async function apiGetImobChatConversationExport(conversationId: string) {
  return http<{
    ok: true;
    export: {
      generatedAt: string;
      tenantId: string;
      workspaceId: string;
      conversation: {
        conversationId: string;
        title: string;
        status: string;
        createdAt: string;
        messageCount: number;
      };
      links: {
        runsBase: string;
        ledgerBase: string;
      };
      messages: Array<{
        id: string;
        role: "user" | "assistant" | "system";
        content: string;
        intent: string | null;
        action: string | null;
        threadId: string | null;
        threadLabel: string | null;
        threadStatus: "active" | "waiting" | "done" | "blocked" | null;
        runId: string | null;
        txId: string | null;
        receiptPath: string | null;
        bundlePath: string | null;
        proof?: {
          required: boolean;
          ready: boolean;
          state: "not_required" | "pending" | "ready" | "failed";
          runId?: string | null;
          txId?: string | null;
          receiptPath?: string | null;
          bundlePath?: string | null;
          verifyUrl?: string | null;
        } | null;
        createdAt: string;
      }>;
      threads: Array<{
        threadId: string;
        label: string;
        status: "active" | "waiting" | "done" | "blocked";
        firstMessageAt: string;
        lastMessageAt: string;
        messageCount: number;
      }>;
      snapshot: ImobConversationSnapshot;
      business: {
        summary: {
          journeyType: string | null;
          stage: string | null;
          status: string | null;
          nextStep: string | null;
          blocker: string | null;
        };
        opportunities: {
          recommendedActions: string[];
          missingContext: string[];
          blockedActions: string[];
          reasonCodes: string[];
        };
        attachments: {
          uploadedDocuments: number;
          validatedAttachments: number;
        };
        governance: {
          linkedRuns: number;
          linkedReceipts: number;
          linkedBundles: number;
        };
        printableSections: Array<{
          label: string;
          value: string;
        }>;
      };
      telemetry: {
        totals: {
          messageToPlanAvgMs: number | null;
          planToExecuteAvgMs: number | null;
          chatToRunCoveragePct: number;
          persistSuccessRatePct: number;
        };
        metrics: Array<{
          event: string;
          count: number;
          avg: number;
          p95: number;
          min: number;
          max: number;
        }>;
        commercial: {
          recommendedActionSelections: number;
          widgetActionSelections: number;
          businessExports: number;
          caseRecoveries: number;
          attachmentReads: number;
        };
        byJourney: Array<{
          journeyType: string;
          events: number;
          stages: string[];
          actions: string[];
        }>;
      };
      audit: {
        hash: string;
        hashAlgo: "sha256";
      };
    };
  }>(`/imob/chat/conversations/${conversationId}/export`, { method: "GET" });
}

// The trusted signing surface supplies a fresh proof for this exact body and revision.
let runProofProvider: ((request: DecisionRequest) => Promise<string>) | undefined;
export function setRunDecisionProofProvider(provider: typeof runProofProvider) {
  decisionEpoch++;
  runProofProvider = provider;
}

const decisionsInFlight = new Set<string>();
async function runDecisionPost<T extends { ok: boolean }>(
  operation: DecisionRequest["operation"], runId: string, data: unknown, proof?: string,
): Promise<T> {
  const { tenantId, workspaceId, token, userId } = cachedSession;
  if (!token || !tenantId || !workspaceId || !runId.trim() || /[/?#\\]/.test(runId) || runId === "." || runId === "..")
    throw new Error("RUN_DECISION_CONTEXT_CHANGED");
  const epoch = decisionEpoch;
  const current = () => epoch === decisionEpoch && token === cachedSession.token && userId === cachedSession.userId &&
    tenantId === cachedSession.tenantId && workspaceId === cachedSession.workspaceId;
  const base = "/runs/" + encodeURIComponent(runId);
  const suffix = { approve: "approve", adopt: "recommendations/adopt", reject: "recommendations/reject", replay: "replay" };
  const body = JSON.stringify(data ?? {});
  const request = Object.freeze({ operation, runId, body, tenantId, workspaceId });
  if (decisionsInFlight.has(runId)) throw new Error("RUN_DECISION_BUSY");
  decisionsInFlight.add(runId);
  try {
    const signature = proof ?? await (runProofProvider ? runProofProvider(request) :
      interactiveProof(VITE_ENV.VITE_RUN_DECISION_AUTHORIZER_URL, request, async () => {
        const context = await http<DecisionContext>(base + "/decision-context", {
          method: "GET", cache: "no-store", redirect: "error",
        });
        if (userId && context.userId !== userId) throw new Error("RUN_DECISION_CONTEXT_CHANGED");
        return context;
      }, current));
    if (!current()) throw new Error("RUN_DECISION_CONTEXT_CHANGED");
    const result = await http<T>(base + "/" + suffix[operation], {
      method: "POST", body, headers: { "X-EIAH-Run-Decision": validateProof(signature) },
      redirect: "error", cache: "no-store",
    });
    if (!current() || result?.ok !== true) throw new Error("RUN_DECISION_CONTEXT_CHANGED");
    return result;
  } finally {
    decisionsInFlight.delete(runId);
  }
}

export async function apiApproveRun(id: string, body?: { parentRunId?: string | null }, proof?: string) {
  return runDecisionPost<{ ok: boolean; event: RunEvent }>("approve", id, body, proof);
}

export async function apiCancelRun(id: string) {
  return http<{ ok: boolean; data: Run; event?: RunEvent }>(`/runs/${id}/cancel`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export async function apiAdoptRecommendation(
  runId: string,
  body: { key?: string; tatica?: string; adopted?: boolean },
  proof?: string
) {
  return runDecisionPost<{
    ok: boolean;
    updatedResponse: boolean;
    recommendation: { key: string; adopted: boolean; status: string };
    event: RunEvent;
  }>("adopt", runId, body, proof);
}

export async function apiRejectRecommendation(
  runId: string,
  body: { key?: string; tatica?: string; reason?: string },
  proof?: string
) {
  return runDecisionPost<{
    ok: boolean;
    updatedResponse: boolean;
    recommendation: { key: string; adopted: boolean; status: string };
    event: RunEvent;
  }>("reject", runId, body, proof);
}

export async function apiSubmitRunFeedback(
  runId: string,
  body: { rating: number; tags?: string[] }
) {
  return http<{ ok: boolean; event: RunEvent }>(`/runs/${runId}/feedback`, {
    method: "POST",
    body: JSON.stringify(body ?? {}),
  });
}

export async function apiGetGovernanceReport(params?: { limit?: number }) {
  const query = new URLSearchParams();
  if (params?.limit) query.append("limit", String(params.limit));
  const qs = query.toString() ? `?${query.toString()}` : "";
  return http<{
    ok: boolean;
    items: Array<{
      id: string;
      runId: string;
      agent: string | null;
      type: string;
      createdAt: string;
      ledgerHash: string | null;
      payload: {
        key: string | null;
        tatica: string | null;
        adopted: boolean | null;
        approvedBy: string | null;
        approvedAt: string | null;
        document?: string | null;
        runIds?: string[] | null;
      };
    }>;
  }>(`/governance/report${qs}`, { method: "GET" });
}

export async function apiFinalizeConversation(
  runId: string,
  body: { document: string; runIds?: string[]; policySnapshot?: Record<string, unknown> }
) {
  return http<{ ok: boolean; event: RunEvent }>(`/runs/${runId}/conversation/finalize`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export async function apiCreateRun(body: {
  agent: string;
  prompt: string;
  workspaceId?: string;
  metadata?: Record<string, unknown>;
}) {
  return apiCreateRunWithHeaders(body);
}

export async function apiCreateRunWithHeaders(
  body: CreateRunBody,
  headers?: HeadersInit
) {
  const payload: Record<string, unknown> = {
    agent: body.agent,
    prompt: body.prompt,
    metadata: body.metadata,
  };

  if (body.workspaceId) {
    payload.projectId = body.workspaceId;
  }

  return http<{
    ok: boolean;
    data: Run;
    shadowExecutionId?: string;
    warnings?: Array<{
      code: string;
      message: string;
      details?: unknown;
    }>;
  }>(`/runs`, {
    method: "POST",
    body: JSON.stringify(payload),
    headers,
  });
}

/** Billing */
export async function apiEstimateCost(body: {
  agent: string;
  inputBytes: number;
  tools?: string[];
  workspaceId: string;
}) {
  const payload = {
    agent: body.agent,
    inputBytes: body.inputBytes,
    tools: body.tools,
    projectId: body.workspaceId,
  };

  return http<{
    ok: boolean;
    data: { estimateCents: number; currency: string };
  }>(`/billing/estimate`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function apiChargeUsage(body: {
  runId: string;
  workspaceId: string;
  costCents: number;
}) {
  const payload = {
    runId: body.runId,
    costCents: body.costCents,
    projectId: body.workspaceId,
  };

  return http<{ ok: boolean }>(`/billing/charge`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function apiSettleRealestateCommission(body: {
  runId: string;
  amountCents: number;
  provider?: "stripe" | "crypto" | "bank";
  requestId?: string;
  agentId?: string;
}) {
  return http<{
    ok: boolean;
    data: {
      paymentIntent: unknown;
      settlement: unknown;
      reconciliation: {
        runId: string;
        ledgerEntries: unknown[];
        hasSettlementLedger: boolean;
        duplicateSideEffects: number;
      };
    };
  }>(`/billing/realestate/commission/settle`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export async function apiGetQuota(workspaceId: string) {
  const qs = `?projectId=${encodeURIComponent(workspaceId)}`;
  return http<{
    ok: boolean;
    data: {
      softLimitCents: number;
      hardLimitCents: number;
      monthUsageCents: number;
      percent: number;
    };
  }>(`/plans/quotas${qs}`, { method: "GET" });
}

export type TenantBillingSummary = {
  tenantId: string;
  cycleStart: string;
  cycleEnd: string;
  account: {
    planCode: string;
    currency: string;
    status: string;
    cycleAnchorDay: number;
  } | null;
  policy: {
    softLimitPct: number;
    hardLimitPct: number;
    monthlyRunsLimit: number | null;
    monthlyCostCentsLimit: number | null;
  } | null;
  plan: {
    code: "solo" | "starter" | "growth" | "scale";
    label: string;
    basePriceCents: number;
    includedUsers: number;
    includedRuns: number;
    includedWorkspaces: number;
    overageRunCents: number;
    extraUserCents: number;
  };
  entitlements: {
    usersActive: number;
    usersOverage: number;
    userOverageCents: number;
    runsIncludedEffective: number;
    runOverage: number;
    runOverageCents: number;
    estimatedInvoiceCents: number;
  };
  totals: {
    runs: number;
    costCents: number;
    currency: string;
  };
  usage: {
    runs: number;
    costCents: number;
    tokens: number;
    storageMb: number;
    updatedAt: string;
  } | null;
  costOverview?: CostOverviewBlock;
  optimizationRecommendations?: OptimizationRecommendationBundle;
  optimizationSnapshot?: OptimizationRecommendationSnapshot;
  economyOpportunitySnapshot?: EconomyOpportunitySnapshot;
  operationalInsightSnapshot?: OperationalInsightSnapshot;
  byAgent?: AgentBillingSummaryItem[];
  byModel?: Array<{
    provider: string;
    model: string;
    costCents: number;
    tokens: number;
  }>;
  byWorkspace: Array<{
    workspaceId: string;
    workspaceName: string;
    runs: number;
    costCents: number;
  }>;
};

export type OptimizationRecommendationEvidenceRef = {
  source:
    | "tenant_billing_summary"
    | "agent_billing_summary"
    | "run_cost_breakdown"
    | "billing_reconciliation"
    | "usage_ledger";
  refId: string;
  label: string;
};

export type OptimizationRecommendation = {
  id: string;
  tenantId: string;
  workspaceId?: string;
  recommendationType:
    | "fleet_policy_change"
    | "model_switch"
    | "workspace_rebalance"
    | "agent_efficiency_review"
    | "cost_opportunity";
  subjectType: "tenant" | "workspace" | "agent" | "model";
  subjectId: string;
  title: string;
  summary: string;
  timeWindow: {
    label: string;
    from: string;
    to: string;
  };
  currentCostCents: number;
  projectedCostCents: number;
  estimatedSavingsCents: number;
  confidence: number;
  evidenceRefs: OptimizationRecommendationEvidenceRef[];
  status: "proposed" | "accepted" | "rejected" | "applied" | "expired";
  applyMode: "manual_review" | "one_click_apply" | "policy_backed";
};

export type OptimizationRecommendationBundle = {
  tenantId: string;
  workspaceId?: string;
  generatedAt: string;
  items: OptimizationRecommendation[];
};

export type BillingPricingQuotePlan = {
  code: "solo" | "starter" | "growth" | "scale";
  label: string;
  basePriceCents: number;
  includedUsers: number;
  includedRuns: number;
  overageRunCents: number;
  extraUserCents: number;
  totalCents: number;
  runOverage: number;
  userOverage: number;
  runOverageCents: number;
  userOverageCents: number;
};

export type BillingPricingQuote = {
  tenantId: string;
  inputs: {
    users: number;
    runs: number;
  };
  formula: string;
  plans: BillingPricingQuotePlan[];
  options: {
    economica: {
      track: "economica";
      candidates: BillingPricingQuotePlan[];
      recommended: BillingPricingQuotePlan | null;
    };
    equilibrio: {
      track: "equilibrio";
      candidates: BillingPricingQuotePlan[];
      recommended: BillingPricingQuotePlan | null;
    };
    escala: {
      track: "escala";
      candidates: BillingPricingQuotePlan[];
      recommended: BillingPricingQuotePlan | null;
      enterprise: {
        code: "enterprise";
        label: string;
        custom: true;
        note: string;
      };
    };
  };
};

export type EiahHelpQueryHit = {
  key: string;
  docId?: string;
  title: string;
  sourcePath: string;
  score: number;
  snippet: string;
  tags?: string[];
  track?: "P0" | "P1" | "P2" | "P3" | "P4";
  status?: "evidenciado" | "parcial" | "proposta" | "canonica";
  sourceFiles?: string[];
};

export type EiahHelpQueryResult = {
  seededNow: boolean;
  indexedDocs: number;
  indexedChunks: number;
  hits: EiahHelpQueryHit[];
  sourcesUsed?: string[];
  docIdsUsed?: string[];
  responseStatus?: "evidenciado" | "parcial" | "proposta" | "canonica";
};

export type TenantBillingWorkspaceItem = {
  workspaceId: string;
  workspaceName: string;
  isActiveWorkspace: boolean;
  grant: {
    enabled: boolean;
    localRunLimit: number | null;
    localCostCentsLimit: number | null;
    updatedAt: string;
  } | null;
  usage: {
    runs: number;
    costCents: number;
  };
};

export type WorkspaceAgentAssignmentItem = {
  id: string;
  tenantId: string;
  workspaceId: string;
  agentKey: string;
  agentVersion: string;
  enabled: boolean;
  signedAt: string | null;
  signatureRef: string | null;
};

export type TenantBillingLedgerItem = {
  id: string;
  tenantId: string;
  workspaceId: string | null;
  workspaceName: string | null;
  runId: string | null;
  entryType: string;
  amountCents: number;
  currency: string;
  description: string | null;
  requestId: string | null;
  provider: string | null;
  model: string | null;
  createdAt: string;
};

export type AgentBillingSummaryItem = {
  agent: string;
  agentVersion?: string | null;
  runs: number;
  costCents: number;
  tokens: number;
  byModel?: Array<{
    provider: string;
    model: string;
    runs: number;
    costCents: number;
    tokens: number;
  }>;
};

export type BillingReconciliationRunGap = {
  runId: string;
  workspaceId: string;
  agent: string;
  traceId: string | null;
  runCostCents: number;
  breakdownCostCents: number;
  ledgerCostCents: number;
  issue: "missing_breakdown" | "missing_ledger" | "run_vs_breakdown_mismatch" | "breakdown_vs_ledger_mismatch";
};

export type BillingReconciliationDuplicateCharge = {
  runId: string | null;
  workspaceId: string | null;
  requestId: string | null;
  count: number;
  amountCents: number;
};

export type BillingReconciliationOrphanUsage = {
  runId: string;
  workspaceId: string;
  requestId: string;
  meterType: string;
  amountCents: number;
};

export type BillingReconciliationLedgerGap = {
  ledgerId: string;
  runId: string | null;
  workspaceId: string | null;
  requestId: string | null;
  amountCents: number;
  issue: "missing_workspace" | "ledger_without_run";
};

export type BillingReconciliationSummary = {
  filters: {
    tenantId: string;
    workspaceId: string | null;
    runId: string | null;
    agent: string | null;
    from: string | null;
    to: string | null;
    limit: number;
  };
  totals: {
    runsChecked: number;
    breakdownRows: number;
    ledgerRows: number;
    auditGapCount: number;
    orphanUsageCount: number;
    duplicateChargesCount: number;
    ledgerGapCount: number;
    missingBreakdownCount: number;
    missingLedgerCount: number;
    costMismatchCount: number;
  };
  items: {
    auditGaps: BillingReconciliationRunGap[];
    orphanUsage: BillingReconciliationOrphanUsage[];
    duplicateCharges: BillingReconciliationDuplicateCharge[];
    ledgerGaps: BillingReconciliationLedgerGap[];
  };
};

export async function apiGetTenantBillingSummary(params?: { from?: string; to?: string }) {
  const query = new URLSearchParams();
  if (params?.from) query.set("from", params.from);
  if (params?.to) query.set("to", params.to);
  const qs = query.toString() ? `?${query.toString()}` : "";
  return http<{ ok: boolean; data: TenantBillingSummary }>(`/billing/tenant/summary${qs}`, {
    method: "GET",
  });
}

export async function apiGetAgentBillingSummary(params?: {
  workspaceId?: string;
  from?: string;
  to?: string;
}) {
  const query = new URLSearchParams();
  if (params?.workspaceId) query.set("workspaceId", params.workspaceId);
  if (params?.from) query.set("from", params.from);
  if (params?.to) query.set("to", params.to);
  const qs = query.toString() ? `?${query.toString()}` : "";
  return http<{
    ok: boolean;
    data: {
      tenantId: string;
      workspaceId: string | null;
      cycleStart: string | null;
      cycleEnd: string | null;
      items: AgentBillingSummaryItem[];
    };
  }>(`/billing/agents/summary${qs}`, {
    method: "GET",
  });
}

export async function apiGetBillingPricingQuote(params: { users: number; runs: number }) {
  const query = new URLSearchParams();
  query.set("users", String(params.users));
  query.set("runs", String(params.runs));
  return http<{ ok: boolean; data: BillingPricingQuote }>(`/billing/pricing/quote?${query.toString()}`, {
    method: "GET",
  });
}

export async function apiQueryEiahHelp(params: { query: string; topK?: number }) {
  const query = new URLSearchParams();
  query.set("q", params.query);
  if (typeof params.topK === "number") query.set("topK", String(params.topK));
  return http<{ ok: boolean; data: EiahHelpQueryResult }>(`/help/eiah/query?${query.toString()}`, {
    method: "GET",
  });
}

export async function apiReindexEiahHelp() {
  return http<{ ok: boolean; data: { seeded: boolean; docs: number; chunks: number } }>(`/help/eiah/reindex`, {
    method: "POST",
  });
}

export type HelpdeskSessionCreatePayload = {
  tenantId: string;
  workspaceId: string;
  runId?: string | null;
  intent: "help" | "proposal" | "product_explain" | "unknown";
  confidence: number;
  fallbackReason?: string | null;
  message: string;
  response: string;
  recommendedPlan?: string | null;
  estimatedValue?: number | null;
  metadata?: Record<string, unknown>;
};

export type CanonicalChatDomain = "imob" | "legal" | "mkt" | "fin" | "log" | "core";

export type ChatRouteTelemetryPayload = {
  event: "route_entry" | "turn_observed" | "feature_observed" | "vertical_context_changed" | "error_observed";
  surfaceRoute: "/app/chat" | "/app/imob/chat";
  entryKind?: "plain" | "deep_link" | null;
  domainHint?: CanonicalChatDomain | null;
  selectedVertical?: string | null;
  routeIntent?: string | null;
  decisionKind?: string | null;
  feature?: "knowledge_search" | "document_intake" | "proof" | "receipt" | "bundle" | null;
  genericFallbackObserved?: boolean;
  genericTutorialObserved?: boolean;
  threadContinuityObserved?: boolean;
  verticalSwitchObserved?: boolean;
  failClosedObserved?: boolean;
  reasonCode?: string | null;
};

export type HelpdeskUxIssueCategory =
  | "clarification_overuse"
  | "generic_fallback"
  | "too_systemic"
  | "natural_request_not_understood"
  | "unnecessary_run_creation"
  | "healthy_or_inconclusive";

export type HelpdeskSessionExport = {
  workspaceId: string;
  generatedAt: string;
  totalSessions: number;
  totalRunGroups: number;
  summary: Record<string, number>;
  rolloutMetrics?: {
    rolloutStageCounts: Record<string, number>;
    chips: {
      avgShownPerTurn: number;
      quickReplyClicks: number;
      quickReplyClickRate: number;
    };
    clarifications: {
      total: number;
      ratePerTurn: number;
    };
    handoff: {
      offered: number;
      eligible: number;
      successfulRate: number;
    };
    proposal: {
      domains: Record<string, number>;
      stages: Record<string, number>;
      contextRecovered: number;
      contextLost: number;
      contextRecoveryRate: number;
      domainMismatch: number;
    };
    abandonment: {
      estimatedThreads: number;
      estimatedRate: number;
    };
    qualitativeReview: {
      needsReview: number;
      healthySamples: number;
    };
  };
  groups: Array<{
    runId: string;
    agent: string | null;
    status: string | null;
    entries: number;
    lastInteractionAt: string | null;
    uxIssueCategory: HelpdeskUxIssueCategory;
    uxIssueLabel: string;
    interactions: Array<{
      id: string;
      runId: string;
      agent: string | null;
      status: string | null;
      intent: string;
      confidence: number;
      fallbackReason: string | null;
      message: string;
      response: string;
      recommendedPlan: string | null;
      estimatedValue: number | null;
      createdAt: string;
      uxIssueCategory: HelpdeskUxIssueCategory;
    }>;
  }>;
  reportText: string;
};

export type HelpdeskContractCoverageResponse = {
  window: {
    dateFrom: string;
    dateTo: string;
    granularity: "day" | "week" | "month";
  };
  filters: {
    workspaceId: string;
    routeIntent?: string;
    agentId?: string;
    includeUnknownSource?: boolean;
  };
  summary: {
    totalEvents: number;
    contractEvents: number;
    fallbackEvents: number;
    contractCoveragePct: number;
    fallbackRatePct: number;
    netContractCoveragePct: number;
  };
  byWorkspace: Array<{
    workspaceId: string;
    totalEvents: number;
    contractEvents: number;
    fallbackEvents: number;
    contractCoveragePct: number;
    fallbackRatePct: number;
    netContractCoveragePct: number;
  }>;
  timeseries: Array<{
    date: string;
    totalEvents: number;
    contractEvents: number;
    fallbackEvents: number;
    contractCoveragePct: number;
    fallbackRatePct: number;
    netContractCoveragePct: number;
  }>;
};

export async function apiCreateHelpdeskSession(payload: HelpdeskSessionCreatePayload) {
  return http<{ ok: boolean; data: { id: string } }>(`/helpdesk/session`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function apiCreateChatRouteTelemetry(payload: ChatRouteTelemetryPayload) {
  return http<{ ok: true; data: { id: string } }>(`/helpdesk/telemetry`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function apiListHelpdeskSessions(params?: { workspaceId?: string; limit?: number }) {
  const query = new URLSearchParams();
  if (params?.workspaceId) query.set("workspaceId", params.workspaceId);
  if (typeof params?.limit === "number") query.set("limit", String(params.limit));
  const qs = query.toString() ? `?${query.toString()}` : "";
  return http<{ ok: boolean; data: HelpdeskSessionExport }>(`/helpdesk/sessions${qs}`, {
    method: "GET",
  });
}

export async function apiGetHelpdeskContractCoverage(params: {
  workspaceId: string;
  dateFrom: string;
  dateTo: string;
  granularity?: "day" | "week" | "month";
  routeIntent?: string;
  agentId?: string;
  includeUnknownSource?: boolean;
}) {
  const query = new URLSearchParams();
  query.set("workspaceId", params.workspaceId);
  query.set("dateFrom", params.dateFrom);
  query.set("dateTo", params.dateTo);
  if (params.granularity) query.set("granularity", params.granularity);
  if (params.routeIntent) query.set("routeIntent", params.routeIntent);
  if (params.agentId) query.set("agentId", params.agentId);
  if (typeof params.includeUnknownSource === "boolean") {
    query.set("includeUnknownSource", params.includeUnknownSource ? "1" : "0");
  }
  return http<{ ok: boolean; data: HelpdeskContractCoverageResponse }>(
    `/helpdesk/contract-coverage?${query.toString()}`,
    {
      method: "GET",
    }
  );
}

export async function apiGetTenantBillingUsage(params?: { from?: string; to?: string }) {
  const query = new URLSearchParams();
  if (params?.from) query.set("from", params.from);
  if (params?.to) query.set("to", params.to);
  const qs = query.toString() ? `?${query.toString()}` : "";
  return http<{
    ok: boolean;
    data: {
      tenantId: string;
      items: Array<{
        id: string;
        tenantId: string;
        cycleStart: string;
        cycleEnd: string;
        runs: number;
        costCents: number;
        tokens: number;
        storageMb: number;
        updatedAt: string;
      }>;
    };
  }>(`/billing/tenant/usage${qs}`, {
    method: "GET",
  });
}

export async function apiGetTenantBillingWorkspaces() {
  return http<{
    ok: boolean;
    data: {
      tenantId: string;
      cycleStart: string;
      cycleEnd: string;
      items: TenantBillingWorkspaceItem[];
    };
  }>(`/billing/tenant/workspaces`, {
    method: "GET",
  });
}

export async function apiGetWorkspaceAgentAssignments(workspaceId: string) {
  return http<{
    ok: boolean;
    data: {
      tenantId: string;
      workspaceId: string;
      workspaceName: string;
      items: WorkspaceAgentAssignmentItem[];
    };
  }>(`/billing/workspaces/${encodeURIComponent(workspaceId)}/agents`, {
    method: "GET",
  });
}

/**
 * Justificativa obrigatória das escritas financeiras (AUTHZ-FIN-1, proposta; ver docs/ops/billing-financial-authority-spec.md).
 * A API só aceita a escrita de quem tem autoridade financeira DESIGNADA; esta tela apenas envia o pedido e mostra a resposta do servidor.
 */
export type FinancialWriteJustification = {
  reason: string;
  evidenceRef: string;
  confirmed: true;
};

export async function apiPatchTenantWorkspaceGrant(
  workspaceId: string,
  body: {
    enabled?: boolean;
    localRunLimit?: number;
    localCostCentsLimit?: number;
  } & FinancialWriteJustification
) {
  return http<{ ok: boolean; data: TenantBillingWorkspaceItem["grant"] }>(
    `/billing/tenant/workspaces/${encodeURIComponent(workspaceId)}/grant`,
    {
      method: "PATCH",
      body: JSON.stringify(body),
    }
  );
}

export async function apiPatchTenantQuotas(body: {
  softLimitPct?: number;
  hardLimitPct?: number;
  monthlyRunsLimit?: number;
  monthlyCostCentsLimit?: number;
} & FinancialWriteJustification) {
  return http<{
    ok: boolean;
    data: {
      softLimitPct: number;
      hardLimitPct: number;
      monthlyRunsLimit: number | null;
      monthlyCostCentsLimit: number | null;
    };
  }>(`/billing/tenant/quotas`, {
    method: "PATCH",
    body: JSON.stringify(body),
  });
}

export async function apiGetTenantBillingLedger(params?: {
  from?: string;
  to?: string;
  type?: string;
  workspaceId?: string;
  limit?: number;
}) {
  const query = new URLSearchParams();
  if (params?.from) query.set("from", params.from);
  if (params?.to) query.set("to", params.to);
  if (params?.type) query.set("type", params.type);
  if (params?.workspaceId) query.set("workspaceId", params.workspaceId);
  if (typeof params?.limit === "number") query.set("limit", String(params.limit));
  const qs = query.toString() ? `?${query.toString()}` : "";
  return http<{
    ok: boolean;
    data: {
      tenantId: string;
      items: TenantBillingLedgerItem[];
    };
  }>(`/billing/tenant/ledger${qs}`, {
    method: "GET",
  });
}

export async function apiGetBillingReconciliationSummary(params?: {
  workspaceId?: string;
  runId?: string;
  agent?: string;
  from?: string;
  to?: string;
  limit?: number;
}) {
  const query = new URLSearchParams();
  if (params?.workspaceId) query.set("workspaceId", params.workspaceId);
  if (params?.runId) query.set("runId", params.runId);
  if (params?.agent) query.set("agent", params.agent);
  if (params?.from) query.set("from", params.from);
  if (params?.to) query.set("to", params.to);
  if (typeof params?.limit === "number") query.set("limit", String(params.limit));
  const qs = query.toString() ? `?${query.toString()}` : "";
  return http<{
    ok: boolean;
    data: BillingReconciliationSummary;
  }>(`/billing/reconciliation/summary${qs}`, {
    method: "GET",
  });
}

export async function apiCreateTenantBillingAdjustment(body: {
  amountCents: number;
  workspaceId?: string;
  runId?: string;
  currency?: "BRL";
  description?: string;
  /** Obrigatório: chave de idempotência do pedido (o mesmo `requestId` nunca duplica lançamento nem uso). */
  requestId: string;
  provider?: string;
  model?: string;
} & FinancialWriteJustification) {
  return http<{
    ok: boolean;
    data: {
      inserted: boolean;
      ledger: TenantBillingLedgerItem;
      usage: {
        runs: number;
        costCents: number;
        tokens: number;
        storageMb: number;
      };
      cycleStart: string;
      cycleEnd: string;
    };
  }>(`/billing/tenant/adjustment`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export type FinancialWriteFailure = {
  /** `denied`: a pessoa não tem autoridade (ou o ajuste aguarda aprovação); `unavailable`: infraestrutura; `invalid`: dados; `other`. */
  kind: "denied" | "approval_unavailable" | "unavailable" | "invalid" | "other";
  code: string | null;
  message: string;
};

/**
 * Traduz a resposta do servidor numa mensagem clara, sem sugerir poder de autorização que o servidor não concedeu.
 * Erros 403/503 das escritas financeiras nunca significam que algo foi alterado.
 */
export function describeFinancialWriteFailure(error: unknown): FinancialWriteFailure {
  if (!(error instanceof ApiError)) {
    return { kind: "other", code: null, message: error instanceof Error ? error.message : "Falha na operação financeira." };
  }
  const payload = error.body && typeof error.body === "object" ? (error.body as { error?: unknown }).error : undefined;
  const code =
    payload && typeof payload === "object" && typeof (payload as { code?: unknown }).code === "string"
      ? (payload as { code: string }).code
      : null;
  if (code === "BILLING_ADJUSTMENT_APPROVAL_REQUIRED") {
    return {
      kind: "approval_unavailable",
      code,
      message: "Ajuste financeiro indisponível: ele exige aprovação por duas pessoas distintas, e esse mecanismo ainda não está habilitado. Nenhum pedido foi registrado e nada foi alterado.",
    };
  }
  if (code === "BILLING_LIMIT_EXCEEDED") {
    return { kind: "denied", code, message: "O valor excede o teto de ajuste da sua designação financeira. Nada foi alterado." };
  }
  if (error.status === 403 && code && code.startsWith("BILLING_")) {
    return {
      kind: "denied",
      code,
      message: "Você não tem autoridade financeira designada para esta operação. Peça a quem administra a autoridade financeira do tenant. Nada foi alterado.",
    };
  }
  if (error.status === 503) {
    return { kind: "unavailable", code, message: "O serviço financeiro está indisponível no momento. Nada foi alterado; tente novamente mais tarde." };
  }
  if (error.status === 400 && code === "INVALID_PAYLOAD") {
    return { kind: "invalid", code, message: "Dados inválidos: informe o motivo, a referência de evidência e os valores corretamente." };
  }
  return { kind: "other", code, message: error.message };
}

export async function apiSimulatePlan(spec: PlanSpec) {
  return http<{
    ok: boolean;
    data: { spec: PlanSpec; needMoreInfo: NeedMoreInfoPayload | null };
  }>(`/plans/simulate`, {
    method: "POST",
    body: JSON.stringify(spec),
  });
}

export async function apiCreatePlan(spec: PlanSpec, options?: { idempotencyKey?: string }) {
  const payload: Record<string, unknown> = { ...spec };
  if (options?.idempotencyKey) {
    payload.idempotencyKey = options.idempotencyKey;
  }

  return http<{
    ok: boolean;
    data: {
      planId: string;
      jobId: string | number | null;
      idempotencyKey: string;
      needsAdditionalInfo: boolean;
    };
  }>(`/plans`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function apiListRunEvents(runId: string, params?: { cursor?: string | null }) {
  const query = new URLSearchParams();
  if (params?.cursor) query.append("cursor", params.cursor);
  const qs = query.toString() ? `?${query.toString()}` : "";
  return http<{ items: RunEvent[] }>(`/runs/${runId}/events${qs}`, {
    method: "GET",
  });
}

export async function apiGetRunGovernance(runId: string) {
  return http<GovernanceSummary>(`/runs/${runId}/governance`, { method: "GET" });
}

export async function apiGetTrustHistory(workspaceId: string, window: "7d" | "30d" = "30d") {
  const qs = new URLSearchParams({ window });
  return http<TrustHistory>(`/workspaces/${workspaceId}/trust-history?${qs.toString()}`, {
    method: "GET",
  });
}

export async function apiCreateWorkspace(body: { name: string }) {
  return http<WorkspaceCreateResponse>("/workspaces", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export async function apiListWorkspaces() {
  return http<WorkspaceListResponse>("/workspaces", { method: "GET" });
}

export async function apiCreateWorkspaceInvitation(body: {
  email: string;
  fullName?: string;
  roleKey: string;
  permissions?: string[];
}) {
  return http<WorkspaceInvitationCreateResponse>("/profile/workspace-members/invitations", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

/** ADR-011 §2.7: reemitir o link de um convite pendente (o anterior deixa de valer; o novo aparece só aqui). */
export async function apiReissueWorkspaceInvitation(invitationId: string) {
  return http<WorkspaceInvitationCreateResponse>(
    `/profile/workspace-members/invitations/${encodeURIComponent(invitationId)}/reissue`,
    { method: "POST", body: "{}" },
  );
}

/** ADR-011 §2.7: criação de acessos pelo front door. */
export type FrontDoorAccessOptions = {
  allowed: boolean;
  reason: "MEMBERS_FORBIDDEN" | "NO_APPROVED_VERTICAL" | null;
  message: string | null;
  roles: Array<{ key: string; label: string; grantsActivation: boolean }>;
  expiresInHours: number;
};

export type FrontDoorAccessCreated = {
  invitationId: string;
  token: string;
  maskedEmail: string;
  roleLabel: string;
  expiresAt: string;
  accountExists: boolean;
};

export async function apiGetFrontDoorAccessOptions() {
  return http<{ ok: true; data: FrontDoorAccessOptions }>(`/front-door/accesses/options`);
}

export async function apiCreateFrontDoorAccess(body: { email: string; fullName?: string; roleKey: string }) {
  return http<{ ok: true; data: FrontDoorAccessCreated }>(`/front-door/accesses`, { method: "POST", body: JSON.stringify(body) });
}

/** ADR-011 §2.8: conta de billing e primeira mensalidade (simulada) pela conversa do front door. */
export type FrontDoorBillingPlanCode = "solo" | "starter" | "growth" | "scale";

export type FrontDoorBillingPlan = {
  code: FrontDoorBillingPlanCode;
  label: string;
  monthlyPriceCents: number;
  includedUsers: number;
  includedRuns: number;
  includedWorkspaces: number;
};

export type FrontDoorBillingAccount = {
  planCode: FrontDoorBillingPlanCode;
  planLabel: string;
  monthlyPriceCents: number;
  status: string;
  currency: string;
  createdAt: string;
};

export type FrontDoorBillingState = {
  canManage: boolean;
  account: FrontDoorBillingAccount | null;
  accountActive: boolean;
  firstPayment: { mode: "simulated"; paidAt: string; description: string | null } | null;
  paymentMode: "simulated" | "full";
  plans: FrontDoorBillingPlan[];
};

export async function apiGetFrontDoorBilling() {
  return http<{ ok: true; data: FrontDoorBillingState }>(`/front-door/billing`);
}

export async function apiCreateFrontDoorBillingAccount(body: { planCode: FrontDoorBillingPlanCode; confirmed: true }) {
  return http<{ ok: true; data: { outcome: "created" | "already_exists"; account: FrontDoorBillingAccount } }>(
    `/front-door/billing/account`,
    { method: "POST", body: JSON.stringify(body) },
  );
}

export async function apiPayFrontDoorFirstMonth(body: { confirmed: true }) {
  return http<{
    ok: true;
    data: { outcome: "paid" | "already_paid"; account: FrontDoorBillingAccount; payment: NonNullable<FrontDoorBillingState["firstPayment"]> };
  }>(`/front-door/billing/first-payment`, { method: "POST", body: JSON.stringify(body) });
}

/** Intake contextual do Front Door na escolha de plano: o provider só interpreta; a resposta vem do catálogo; a consulta nunca tem efeito. */
export type FrontDoorIntakeOutcome = "answered" | "clarify" | "out_of_context" | "leave" | "not_permitted" | "context_mismatch" | "unavailable" | "timeout" | "invalid";
export type FrontDoorIntakeResult = {
  outcome: FrontDoorIntakeOutcome;
  content: string;
  endsContext: boolean;
  interpretation?: { intent: string; topic: string | null; confidence: number };
};

export async function apiFrontDoorIntake(
  body: { message: string; context: { verticalId: "imob" | "log"; step: "intro" | "offer" | "confirm_account" | "pay_offer" | "request_offer" | "activation_proposed"; planLabel?: string } },
  signal?: AbortSignal,
) {
  return http<{ ok: true; data: FrontDoorIntakeResult }>(`/front-door/intake`, { method: "POST", body: JSON.stringify(body), signal });
}

/** P3.2: descoberta da atividade e dos objetivos. O provider só interpreta (schema fechado); a resposta é composta no engine. */
export async function apiFrontDoorDiscovery(body: FrontDoorDiscoveryRequest, signal?: AbortSignal) {
  return http<{ ok: true; data: unknown }>(`/front-door/discovery`, { method: "POST", body: JSON.stringify(body), signal });
}

export async function apiGetProfile(window: "7d" | "30d" = "7d") {
  const initial = getSession();
  const qs = new URLSearchParams({ window });
  const response = await http<ProfileResponse>(`/profile/me?${qs.toString()}`, { method: "GET" });
  if (response.ok && response.data) {
    const identity = presentationIdentityFromProfile(initial, response.data, getSession());
    if (identity) updateSession({ presentationIdentity: identity });
  }
  return response;
}

export async function apiGetTenantOperationalInsight(window: "7d" | "30d" = "7d") {
  const qs = new URLSearchParams({ window });
  return http<TenantOperationalInsightResponse>(`/operational-insights/tenant/summary?${qs.toString()}`, {
    method: "GET",
  });
}

export async function apiCreateShadowExecutionPreview(body: {
  agent: string;
  prompt: string;
  workspaceId?: string;
  metadata?: Record<string, unknown>;
  tools?: string[];
  inputRef?: string;
}) {
  return http<{ ok: boolean; data: ShadowExecutionContract }>("/shadow-executions/preview", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export async function apiGetShadowExecution(id: string) {
  return http<{ ok: boolean; data: ShadowExecutionContract }>(`/shadow-executions/${encodeURIComponent(id)}`, {
    method: "GET",
  });
}

export async function apiListShadowExecutions(params?: {
  workspaceId?: string;
  limit?: number;
  currentStage?: ShadowExecutionContract["currentStage"];
  approvalStatus?: ShadowExecutionContract["approvalStatus"];
  agentId?: string;
}) {
  const qs = new URLSearchParams();
  if (params?.workspaceId) qs.set("workspaceId", params.workspaceId);
  if (typeof params?.limit === "number") qs.set("limit", String(params.limit));
  if (params?.currentStage) qs.set("currentStage", params.currentStage);
  if (params?.approvalStatus) qs.set("approvalStatus", params.approvalStatus);
  if (params?.agentId) qs.set("agentId", params.agentId);
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return http<{
    ok: boolean;
    data: {
      items: ShadowExecutionContract[];
      count: number;
      workspaceId: string;
      filters: {
        currentStage: ShadowExecutionContract["currentStage"] | null;
        approvalStatus: ShadowExecutionContract["approvalStatus"] | null;
        agentId: string | null;
      };
    };
  }>(`/shadow-executions${suffix}`, {
    method: "GET",
  });
}

export async function apiPromoteShadowExecution(id: string, body?: { target?: "workspace_production" }) {
  return http<{
    ok: boolean;
    data: {
      shadowExecution: ShadowExecutionContract | null;
      productionRun: Run;
    };
  }>(`/shadow-executions/${encodeURIComponent(id)}/promote-to-production`, {
    method: "POST",
    body: JSON.stringify(body ?? {}),
  });
}

export async function apiUpdateProfile(body: {
  fullName?: string;
  email?: string;
  phone?: string;
  cep?: string;
  role?: string;
  website?: string;
  city?: string;
  country?: string;
  tenantName?: string;
  workspaceName?: string;
  workspaceRoleKey?: string;
  workspaceRoleOptions?: Array<{
    label: string;
    permissions?: string[];
  }>;
}) {
  return http<ProfileResponse>("/profile/me", {
    method: "PUT",
    body: JSON.stringify(body),
  });
}

export async function apiCreateCalibration(payload: {
  runId: string;
  stepId?: string;
  gate: Gate;
  label: "false_positive" | "false_negative";
  comment?: string;
}) {
  return http<{ ok: boolean }>(`/governance/calibrations`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function apiCreateSession() {
  const token = cachedSession.token;
  if (!token) {
    throw new ApiError(401, "Missing token for session");
  }

  const res = await fetch(`${BASE_URL}/session`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
    },
    credentials: "include",
  });

  if (!res.ok) {
    const contentType = res.headers.get("content-type") ?? "";
    let body: unknown;
    if (contentType.includes("application/json")) {
      body = await res.json().catch(() => undefined);
    } else {
      body = await res.text().catch(() => undefined);
    }
    throw new ApiError(res.status, res.statusText, body);
  }

  return res.json();
}

export async function apiDeleteSession() {
  const res = await fetch(`${BASE_URL}/session`, {
    method: "DELETE",
    credentials: "include",
  });
  if (!res.ok) {
    const contentType = res.headers.get("content-type") ?? "";
    const body = contentType.includes("application/json")
      ? await res.json().catch(() => undefined)
      : await res.text().catch(() => undefined);
    throw new ApiError(res.status, res.statusText || "Session delete failed", body);
  }
  return res.json();
}

export async function apiSwitchWorkspaceSession(workspaceId: string) {
  const token = cachedSession.token;
  if (!token) {
    throw new ApiError(401, "Missing token for workspace switch");
  }
  const res = await fetch(`${BASE_URL}/session/workspace`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    credentials: "include",
    body: JSON.stringify({ workspaceId }),
  });
  if (!res.ok) {
    const contentType = res.headers.get("content-type") ?? "";
    const body = contentType.includes("application/json")
      ? await res.json().catch(() => undefined)
      : await res.text().catch(() => undefined);
    throw new ApiError(res.status, res.statusText || "Workspace switch failed", body);
  }
  return res.json() as Promise<{
    ok: boolean;
    data?: {
      token: string;
      tenantId: string;
      workspaceId: string;
      userId?: string | null;
    };
    error?: { code?: string; message?: string; details?: unknown };
  }>;
}

export async function apiGetSessionContext(domain?: "core" | "imob" | "logistica", signal?: AbortSignal) {
  const query = domain ? `?domain=${encodeURIComponent(domain)}` : "";
  return http<SessionContextResponse>(`/session/context${query}`, { method: "GET", signal });
}

export async function apiPostExperienceAudit(
  payload:
    | {
        auditType?: "investigation_mode";
        surfaceId: "runs" | "billing";
        action: "entered" | "exited" | "changed";
        fromMode?: string;
        toMode?: string;
        reasonCodes?: string[];
        metadata?: Record<string, unknown>;
      }
      | {
        auditType: "landing_action_alignment";
        surfaceId:
          | "chat"
          | "runs"
          | "billing"
          | "economy"
          | "self_service"
          | "agents"
          | "marketplace"
          | "profile"
          | "imob_chat"
          | "imob_dashboard";
        action: "aligned" | "diverged";
        landingPath: string;
        primaryActionId?: string;
        primaryActionPath?: string;
        reasonCodes?: string[];
        metadata?: Record<string, unknown>;
      },
  domain?: "core" | "imob" | "logistica"
) {
  const query = domain ? `?domain=${encodeURIComponent(domain)}` : "";
  return http<ExperienceAuditResponse>(`/session/experience/audit${query}`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}
export async function apiUploadDocuments(formData: FormData, agentSlug: string) {
  const qs = new URLSearchParams({ agentSlug });
  return http<{ ok: boolean; data: UploadedDocumentInfo[] }>(`/uploads?${qs.toString()}`, {
    method: "POST",
    body: formData,
  });
}

export async function apiResolveImobAttachment(input: {
  caseId?: string | null;
  threadId?: string | null;
  conversationId?: string | null;
  documentIds: string[];
}) {
  return http<{ ok: boolean; data: { resolved: boolean; caseContext?: ImobCaseContext | null; presentation: ImobOperationalPresentation } }>(`/imob/attachments/resolve`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function apiFetchUploadBlob(path: string) {
  const token = cachedSession.token;
  const tenantId = cachedSession.tenantId;
  const workspaceId = cachedSession.workspaceId;
  const headers = new Headers();
  if (token) headers.set("authorization", `Bearer ${token}`);
  if (tenantId) {
    headers.set("x-eiah-tenant", tenantId);
    headers.set("x-tenant-id", tenantId);
  }
  if (workspaceId) {
    headers.set("x-eiah-workspace", workspaceId);
    headers.set("x-workspace-id", workspaceId);
  }

  const normalizedPath = path.startsWith("/api/") ? path.slice(4) : path;
  const res = await fetch(`${BASE_URL}${normalizedPath}`, {
    method: "GET",
    headers,
  });

  if (!res.ok) {
    const contentType = res.headers.get("content-type") ?? "";
    const body = contentType.includes("application/json")
      ? await res.json().catch(() => undefined)
      : await res.text().catch(() => undefined);
    throw new ApiError(res.status, res.statusText || "Upload fetch failed", body);
  }

  return {
    blob: await res.blob(),
    contentType: res.headers.get("content-type") ?? undefined,
  };
}

export async function apiApplyImobAttachmentCrmSuggestion(input: {
  caseId?: string | null;
  threadId?: string | null;
  conversationId?: string | null;
  documentIds: string[];
  mode: "include" | "edit" | "discard";
}) {
  return http<{
    ok: boolean;
    data: {
      applied: boolean;
      caseContext?: ImobCaseContext | null;
      presentation: ImobOperationalPresentation;
    };
  }>(`/imob/attachments/crm-suggestion`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function apiReplayRun(id: string, proof?: string) {
  return runDecisionPost<{ ok: boolean; data: Run; replayed: boolean }>("replay", id, {}, proof);
}

// ─── IMOB Contract Intake API ──────────────────────────────────────────────────

export type ImobContractIntakeUploadResponse = {
  ok: boolean;
  draft: Omit<ImobContractIntakeDraftWidget, "kind">;
  extractionOk: boolean;
  parserVersion: string;
};

export type ImobContractIntakeConfirmResponse = {
  ok: boolean;
  runId: string;
  runStatus: string;
  actionId: string;
  message: string;
};

export type ImobContractIntakePdfGuidanceResponse = {
  ok: false;
  reasonCode: "PDF_DELEGATED_TO_FRONTEND";
  strategy: string;
  htmlExportUrl: string;
  message: string;
};

export async function apiImobIntakeUpload(file: File): Promise<ImobContractIntakeUploadResponse> {
  const formData = new FormData();
  formData.append("file", file);
  return http<ImobContractIntakeUploadResponse>("/imob/chat/intake/upload", {
    method: "POST",
    body: formData,
  });
}

export async function apiImobIntakeConfirm(draftId: string): Promise<ImobContractIntakeConfirmResponse> {
  return http<ImobContractIntakeConfirmResponse>(
    `/imob/chat/intake/confirm/${encodeURIComponent(draftId)}`,
    { method: "POST" },
  );
}

// Fetches a binary export file and triggers browser download.
// Handles auth token from cachedSession (same as http()).
export async function apiImobIntakeExportDownload(runId: string, format: "html" | "docx"): Promise<void> {
  const token = cachedSession.token;
  const headers = new Headers();
  if (token) headers.set("authorization", `Bearer ${token}`);
  const res = await fetch(
    `${BASE_URL}/imob/runs/${encodeURIComponent(runId)}/intake/export?format=${format}`,
    { headers },
  );
  if (!res.ok) {
    throw new Error(`Export download failed: ${res.status}`);
  }
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = objectUrl;
  a.download = `intake-${runId}.${format}`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(objectUrl);
}

export async function apiImobIntakePdfGuidance(runId: string): Promise<ImobContractIntakePdfGuidanceResponse> {
  return http<ImobContractIntakePdfGuidanceResponse>(
    `/imob/runs/${encodeURIComponent(runId)}/intake/export?format=pdf`,
  );
}

// ─── Logística / PRE_DUIMP shadow front door ─────────────────────────────────

export const PRE_DUIMP_ACCESS_DENIAL_REASON_CODES = [
  "PRE_DUIMP_RUNTIME_DISABLED",
  "PRE_DUIMP_INSTALLATION_MISSING",
  "PRE_DUIMP_INSTALLATION_INACTIVE",
  "PRE_DUIMP_INSTALLATION_INVALID",
  "PRE_DUIMP_PILOT_GRANT_MISSING",
  "PRE_DUIMP_PILOT_GRANT_DISABLED",
  "PRE_DUIMP_ACTION_POLICY_DENIED",
  "PRE_DUIMP_ACCESS_UNAVAILABLE",
] as const;

export type PreDuimpAccessDenialReasonCode =
  (typeof PRE_DUIMP_ACCESS_DENIAL_REASON_CODES)[number];

export type PreDuimpShadowCapability =
  | {
      version: "v1";
      allowed: true;
      mode: "shadow";
      externalTransmissionAllowed: false;
      reasonCode: null;
      pilotPolicyVersion?: string;
      actionPolicyVersion?: string;
    }
  | {
      version: "v1";
      allowed: false;
      mode: "shadow";
      externalTransmissionAllowed: false;
      reasonCode: PreDuimpAccessDenialReasonCode;
    };

export type PreDuimpActionRequest = {
  action: "log.duimp_context.create";
  context: {
    tenantId: string;
    workspaceId: string;
    verticalId: "log";
    recordType: "log.comex_duimp_context";
    recordId: string;
    mode: "shadow";
    externalTransmissionAllowed: false;
  };
};

export type PreDuimpAuthorizedShadowResponse = {
  ok: true;
  decision: "authorized_shadow";
  action: "log.duimp_context.create";
  mode: "shadow";
  externalTransmissionAllowed: false;
};

export async function apiCreatePreDuimpContext(
  request: PreDuimpActionRequest,
): Promise<PreDuimpAuthorizedShadowResponse> {
  return http<PreDuimpAuthorizedShadowResponse>("/logistica/pre-duimp/actions", {
    method: "POST",
    body: JSON.stringify(request),
  });
}

/** Front door: verticais do workspace (`vertical.registry.v1`, projeção sem IDs de governança). */
export type ChatVerticalRegistrySurface = {
  version: "vertical.registry.v1";
  registryVersion: string;
  verticals: Array<{
    id: string;
    label: string;
    status: "enabled" | "disabled";
    capabilities: Array<{ id: string; allowedModes: Array<"read_only" | "requires_write" | "critical_action"> }>;
    rolloutStage: "context_only" | "installed_surface" | "operationalized";
  }>;
};

/** Front door: handoff para uma vertical na mesma conversa (`chat.vertical_handoff.v2`, projeção da superfície). */
export type ChatVerticalHandoffSurfaceV2 = {
  version: "chat.vertical_handoff.v2";
  handoffId: string;
  vertical: { id: string; label?: string; registryVersion: string };
  capability: { id: string; mode: "read_only" | "requires_write" | "critical_action" };
  presentation: { source: "fixture" | "shadow" | "operational"; variant: "blocked" | "chat_card" | "result_list" | "cockpit_link" };
  outcome: "allowed" | "blocked" | "preview_only";
  reasonCode: string;
};

/**
 * Resultado aditivo do handoff de Logística quando o pedido levou `caseRef` (FD-E2E-003). Não traz dados do caso. `caseRef` é o que o
 * próprio cliente enviou (no `unavailable` o servidor não o repete): serve só para a conversa saber QUAL referência foi recusada.
 */
export type ChatVerticalHandoffCaseContext = { status: "resolved" | "unavailable"; caseRef: string };

export type ChatVerticalHandoffResult =
  | { ok: true; handoff: ChatVerticalHandoffSurfaceV2; caseContext?: ChatVerticalHandoffCaseContext }
  /** `verticalId` é acrescentado só no cliente, para as verticais que não são o IMOB (ausência = IMOB). */
  | { ok: false; reasonCode: string; verticalId?: string };

export async function apiGetChatVerticalRegistry() {
  return http<{ ok: true; data: ChatVerticalRegistrySurface }>(`/chat/vertical-registry`, { method: "GET" });
}

export async function apiRequestChatVerticalHandoff(body: {
  verticalId: string;
  capabilityId: string;
  mode: "read_only" | "requires_write" | "critical_action";
  refs?: { conversationId?: string; threadId?: string; caseRef?: string };
}) {
  return http<{ ok: true; data: ChatVerticalHandoffResult }>(`/chat/vertical-handoff`, { method: "POST", body: JSON.stringify(body) });
}

export type ChatVerticalActivationPreview =
  | { status: "already_active"; verticalId: string; registryVersion: string }
  | { status: "not_permitted"; verticalId: string }
  | {
      status: "approval_required";
      verticalId: string;
      approval: VerticalApprovalBlock;
      canRequest?: boolean;
      /** A avaliação só é anunciada quando a oferta está habilitada e este workspace pode pedi-la. */
      evaluationOffer?: boolean;
      evaluationPhase?: EvaluationPhaseClient | null;
    }
  | { status: "evaluation_terms"; verticalId: string; terms: { termsHash: string; text: string[]; accepted: boolean; requesterIsViewer: boolean } }
  | { status: "available"; verticalId: string; product: string; registryVersion: string; effects: string[] };

/** ADR-011: liberação da vertical pela EIAH antes de ativar. */
export type VerticalApprovalBlock = {
  code:
    | "VERTICAL_NOT_APPROVED"
    | "VERTICAL_APPROVAL_PENDING"
    | "VERTICAL_APPROVAL_REFUSED"
    | "VERTICAL_APPROVAL_REVOKED"
    | "VERTICAL_EVALUATION_NOT_ACTIVATABLE"
    | "VERTICAL_EVALUATION_ENDED";
  message: string;
  accessStatus: string | null;
};

export type ChatVerticalActivationConfirmResult =
  | { status: "already_active"; verticalId: string; registryVersion: string }
  | { status: "activated"; verticalId: string; registryVersion: string | null; releasedRoutes: string[] };

export async function apiPreviewChatVerticalActivation(body: { verticalId: "imob" | "log" }) {
  return http<{ ok: true; data: ChatVerticalActivationPreview }>(`/chat/vertical-activation/preview`, { method: "POST", body: JSON.stringify(body) });
}

export async function apiConfirmChatVerticalActivation(body: { verticalId: "imob" | "log"; registryVersion: string; confirmed: true }) {
  return http<{ ok: true; data: ChatVerticalActivationConfirmResult }>(`/chat/vertical-activation/confirm`, { method: "POST", body: JSON.stringify(body) });
}

// Preparation persistence is separate from operational Oráculo and PRE-DUIMP actions.
export async function apiListOraculoPreparations(signal?: AbortSignal) {
  return http<{ ok: true; data: { items: import("@eiah/contracts").OraculoPreparationRecordV1[]; writeAllowed: boolean } }>("/logistica/oraculo/preparations", { signal });
}
export async function apiGetOraculoPreparation(caseId: string, signal?: AbortSignal) {
  return http<{ ok: true; data: import("@eiah/contracts").OraculoPreparationRecordV1 }>(`/logistica/oraculo/preparations/${encodeURIComponent(caseId)}`, { signal });
}
export async function apiSaveOraculoPreparation(context: import("@eiah/contracts").OraculoEmptyReturnPreparationV1["context"], current?: { caseId: string; revision: number }, operationReference?: import("@eiah/contracts").OraculoOperationReferenceV1) {
  return http<{ ok: true; data: import("@eiah/contracts").OraculoPreparationRecordV1 }>(`/logistica/oraculo/preparations${current ? `/${encodeURIComponent(current.caseId)}` : ""}`, {
    method: current ? "PATCH" : "POST", body: JSON.stringify({ context, ...(operationReference !== undefined ? { operationReference } : {}), ...(current ? { expectedRevision: current.revision } : {}) }),
  });
}
export async function apiListOraculoPreparationRevisions(caseId: string, signal?: AbortSignal) {
  return http<{ ok: true; data: { items: import("@eiah/contracts").OraculoPreparationRecordV1[] } }>(`/logistica/oraculo/preparations/${encodeURIComponent(caseId)}/revisions`, { signal });
}

export async function apiLinkOraculoEvidence(caseId: string, input: import("@eiah/contracts").OraculoEvidenceLinkV1) {
  return http<{ ok: true; data: import("@eiah/contracts").OraculoPreparationRecordV1 }>(`/logistica/oraculo/preparations/${encodeURIComponent(caseId)}/evidence`, { method: "POST", body: JSON.stringify(input) });
}
export async function apiListOraculoEvidence(caseId: string, signal?: AbortSignal) {
  return http<{ ok: true; data: { revision: number; items: import("@eiah/contracts").OraculoEvidenceCheckV1[]; contentReview: "not_performed" | "recorded"; operationalValidation: "not_performed" } }>(`/logistica/oraculo/preparations/${encodeURIComponent(caseId)}/evidence`, { signal });
}

export async function apiListOraculoDocumentReviews(caseId: string, signal?: AbortSignal) {
  return http<{ ok: true; data: { revision: number; items: import("@eiah/contracts").OraculoDocumentReviewStateV1[]; reviewAllowed: boolean; referenceOrigin: "user_declared"; operationalValidation: "not_performed" } }>(`/logistica/oraculo/preparations/${encodeURIComponent(caseId)}/document-reviews`, { signal });
}
export async function apiGetOraculoDecisionInbox(signal?: AbortSignal) {
  return http<{ ok: true; data: import("@eiah/contracts").OraculoDecisionInboxV1 }>("/logistica/oraculo/preparations/decision-inbox", { signal });
}
export async function apiGetOraculoDecisions(caseId: string, signal?: AbortSignal) {
  return http<{ ok: true; data: import("@eiah/contracts").OraculoDecisionViewV1 }>(`/logistica/oraculo/preparations/${encodeURIComponent(caseId)}/decisions`, { signal });
}
export async function apiRequestOraculoDecision(caseId: string, input: import("@eiah/contracts").OraculoDecisionRequestInputV1) {
  return http<{ ok: true; data: import("@eiah/contracts").OraculoPreparationRecordV1 }>(`/logistica/oraculo/preparations/${encodeURIComponent(caseId)}/decision-requests`, { method: "POST", body: JSON.stringify(input) });
}
export async function apiRecordOraculoDecision(caseId: string, input: import("@eiah/contracts").OraculoDecisionInputV1) {
  return http<{ ok: true; data: import("@eiah/contracts").OraculoPreparationRecordV1 }>(`/logistica/oraculo/preparations/${encodeURIComponent(caseId)}/decisions`, { method: "POST", body: JSON.stringify(input) });
}
export async function apiReviewOraculoDocument(caseId: string, input: import("@eiah/contracts").OraculoDocumentReviewRequestV1) {
  return http<{ ok: true; data: import("@eiah/contracts").OraculoPreparationRecordV1 }>(`/logistica/oraculo/preparations/${encodeURIComponent(caseId)}/document-reviews`, { method: "POST", body: JSON.stringify(input) });
}

type KeyStatus = { origin:string; canRegister:boolean; active:{ref:string; createdAt:string} | null };
const keyEndpoint = "/profile/me/passkeys/";
export const profileKeys = () => http<KeyStatus>(keyEndpoint + "status",
  { method:"POST", body:"{}", cache:"no-store", redirect:"error" });

export async function changeProfileKey(state: KeyStatus, code: string) {
  const target = new URL(VITE_ENV.VITE_RUN_DECISION_AUTHORIZER_URL || "");
  if (!window.isSecureContext || target.protocol !== "https:" || target.origin === location.origin ||
      target.origin !== state.origin || target.username || target.password || target.pathname !== "/" ||
      target.search || target.hash) throw Error("PASSKEY_ORIGIN");
  const epoch = decisionEpoch;
  const current = () => epoch === decisionEpoch;
  const action = state.active ? "revoke" : "register";
  const popup = window.open(target.origin + "/manage", "_blank", "popup,width=540,height=720");
  if (!popup) throw Error("PASSKEY_POPUP");
  const payload = await new Promise<object>((resolve, reject) => {
    let started = false, stopped = false, id = "";
    const finish = (data?: object) => {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      window.removeEventListener("message", receive);
      window.removeEventListener("pagehide", cancel);
      try { popup.close(); } catch { /* detached */ }
      if (data) resolve(data);
      else reject(Error("PASSKEY_CANCELLED"));
    };
    const cancel = () => finish();
    const deadline = Date.now() + 120000;
    const timer = window.setInterval(() => {
      if (!current() || popup.closed || Date.now() >= deadline) cancel();
    }, 250);
    async function receive(event: MessageEvent) {
      if (event.source !== popup || event.origin !== target.origin || stopped) return;
      if (!current() || event.data?.type === "passkey.cancel") return cancel();
      if (!started && event.data?.type === "passkey.ready") {
        started = true;
        try {
          const request = await http<{id:string;origin:string;action:string}>(keyEndpoint + action,
            {method:"POST",body:JSON.stringify(state.active ? {ref:state.active.ref} : {code}),redirect:"error",cache:"no-store"});
          if (!current() || stopped || request.origin !== target.origin || request.action !== action || !request.id)
            return cancel();
          id = request.id;
          popup.postMessage({type:"passkey.request",request},target.origin);
        } catch { cancel(); }
      } else if (id && event.data?.type === "passkey.result" && event.data.id === id) {
        finish({id, assertion:event.data.assertion, registration:event.data.registration});
      }
    }
    window.addEventListener("message", receive);
    window.addEventListener("pagehide", cancel);
  });
  if (!current()) throw Error("PASSKEY_CANCELLED");
  const result = await http<{ok:boolean}>(keyEndpoint + "finish", {method:"POST",
    body:JSON.stringify({...payload, ...(action === "register" ? {code} : {})}), redirect:"error", cache:"no-store"});
  if (!current() || result.ok !== true) throw Error("PASSKEY_REFUSED");
}
