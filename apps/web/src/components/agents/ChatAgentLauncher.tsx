import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import { Link } from "react-router-dom";
import { selfServiceConfigs } from "@/pages/self-service/config";
import {
  apiApproveRun,
  apiAdoptRecommendation,
  apiCancelRun,
  apiCreateSession,
  apiFinalizeConversation,
  apiGetBillingReconciliationSummary,
  apiGetGovernanceReport,
  apiGetQuota,
  apiGetRunCostBreakdown,
  apiGetTenantBillingSummary,
  apiUploadDocuments,
  apiCreateHelpdeskSession,
  apiGetRun,
  apiListRunEvents,
  ApiError,
  BASE_URL,
  type Agent,
  type RunEvent,
  type TenantBillingSummary,
  type UploadedDocumentInfo,
} from "@/lib/api";
import {
  buildLauncherHelpdeskSessionPayload,
  buildLauncherPersistenceTelemetry,
  createLauncherExecutionSnapshot,
  createLauncherPresentationSnapshot,
  buildInputPlaceholderForContext,
  detectLauncherRouteIntent,
  normalizeLauncherPersistedIntentResult,
  prepareLauncherRunExecution,
  resolveQuickReplyUsed,
  type EiahMode,
  resolveLauncherAgentProfile,
  resolveLauncherEiahUnifiedMode,
  resolveLauncherRunSummarySnapshot,
  resolveAttachmentIntake,
  resolveLauncherTurnDecision,
  resolveLauncherReception,
  resolveLauncherConversationOptions,
  resolveLauncherConversationOptionFailure,
  type LauncherReceptionSelection,
  resolveLauncherNavigationDecision,
  enrichLauncherDecisionWithImobRuntimeShadow,
  toMarkdownFromStructuredResponse,
  buildRenderableAssistantMarkdown,
} from "@/components/agents/chatLauncherEngine";
import {
  resolveSnapshotCompatibleRouteIntent,
  resolveSnapshotInputPlaceholder,
  resolveSnapshotQuickReplies,
  type MessagePresentationSnapshot,
} from "@/components/agents/chatPresentationSnapshot";
import { emitChatRouteTelemetry } from "@/components/agents/chatRouteTelemetry";
import {
  attachVerticalHandoffToSnapshot,
  enrichLauncherDecisionWithVerticalHandoff,
} from "@/components/agents/verticalHandoffEngine";
import { ChatVerticalHandoffCard } from "@/components/chat/ChatVerticalHandoffCard";
import LogisticaConversationJourney from "@/features/logistica/LogisticaConversationJourney";
import LogisticaPendingDecisionsPanel from "@/features/logistica/LogisticaPendingDecisionsPanel";
import PreDuimpConversationCard from "@/features/logistica/PreDuimpConversationCard";
import { attachPreDuimpCardToSnapshot } from "@/components/agents/preDuimpConversationEngine";
import ImobManagementConversationCard from "@/features/imob/ImobManagementConversationCard";
import ImobHistoryConversationCard from "@/features/imob/persistence/ImobHistoryConversationCard";
import { useImobAuthority } from "@/components/agents/useImobAuthority";
import { useImobConversationPersistence } from "@/features/imob/persistence/useImobConversationPersistence";
import { attachImobHistoryCardToSnapshot } from "@/components/agents/imobHistoryConversationEngine";
import { attachImobManagementCardToSnapshot } from "@/components/agents/imobManagementConversationEngine";
import { attachLogisticaPendingToSnapshot, fetchLogisticaPendingNotice, hasLogisticaPendingMessage } from "@/components/agents/logisticaPendingNoticeEngine";
import { enrichLauncherDecisionWithVerticalActivation } from "@/components/agents/verticalActivationEngine";
import { attachFrontDoorAccessCardToSnapshot, maskAccessCreationInput } from "@/components/agents/frontDoorAccessEngine";
import {
  attachVerticalAccessNoticeToSnapshot,
  describeUnshownNotices,
  enrichLauncherDecisionWithNoticeAck,
  fetchVerticalAccessNotices,
  noticeIdsShownInConversation,
} from "@/components/agents/verticalAccessNoticeEngine";
import { FrontDoorAccessPanel } from "@/components/verticalAccess/FrontDoorAccessPanel";
import { ChatActionRowsCard, VerticalApprovalChatCard } from "@/components/verticalAccess/VerticalApprovalChatCard";
import {
  attachFrontDoorBillingToSnapshot,
  billingCardRows,
  enrichLauncherDecisionWithFrontDoorBilling,
  findPendingFrontDoorActivationInMessages,
  findPendingFrontDoorBillingInMessages,
} from "@/components/agents/frontDoorBillingEngine";
import { enrichLauncherDecisionWithFrontDoorIntake } from "@/components/agents/frontDoorIntakeEngine";
import { attachFrontDoorDiscoveryToSnapshot, enrichLauncherDecisionWithFrontDoorDiscovery } from "@/components/agents/frontDoorDiscoveryEngine";
import {
  cancelOutcomeOfStatus,
  createRunTracking,
  credentialOf,
  describeAbandonResult,
  describeCancelOutcome,
  describeRunSettlement,
  GOVERNANCE_VERIFY_ATTEMPTS,
  GOVERNANCE_VERIFY_DELAY_MS,
  readPersistedTracking,
  reasonCodeOfRun,
  RUN_POLL_MAX_CONSECUTIVE_FAILURES,
  RUN_TRACKING_TIMEOUT_MS,
  terminalOfRunStatus,
  sameCredential,
  type AbandonResult,
  type CredentialSnapshot,
  type PersistedRunTracking,
  type RunSettlement,
  type RunTerminal,
  type RunTracking,
} from "@/components/agents/runLifecycle";
import {
  attachVerticalApprovalChatToSnapshot,
  enrichLauncherDecisionWithVerticalApprovalChat,
} from "@/components/agents/verticalApprovalChatEngine";
import { ImobActionMenuBar } from "@/features/imob/ImobActionMenuBar";
import { IMOB_ACTION_MENUS } from "@/features/imob/imobActionMenus";
import { ImobFrontDoorPart } from "@/features/imob/structured/ImobFrontDoorPart";
import { useImobFrontDoorForms } from "@/features/imob/structured/useImobFrontDoorForms";
import type { StructuredMessage } from "@/features/imob/structured/types";
import { extractDocAndRecs, type ExtractedRec } from "@/utils";
import { getSession, useSession } from "@/state/sessionStore";
import { launcherThreadKey, launcherHistoryOwner, readLauncherThreadHistory, mergeLauncherReception, type LauncherHistoryOwner } from "./launcherThreadHistory";
import { useScopedLauncherState } from "./useScopedLauncherState";
import { isImobSurfaceAvailable } from "@/lib/entitlements";
import FrontDoorSessionHeader from "./FrontDoorSessionHeader";
import FrontDoorSidebar from "./FrontDoorSidebar";
import FrontDoorConversationSequence from "./FrontDoorConversationSequence";
import { appendedAssistantReplyId, replyScrollTop } from "./conversationScroll";
import FrontDoorWaitingIndicator from "./FrontDoorWaitingIndicator";
import { createScopeKeyer, isFrontDoorWaiting, trackDecision, useFrontDoorPendingWork } from "@/lib/frontDoorPendingWork";
import { useAgentExecution } from "@/hooks/useAgentExecution";
import { useAgents } from "@/hooks/useAgents";
import {
  useConversation,
  type ConversationStatus,
  type ConversationPolicy,
  type IntentResult,
} from "@/hooks/useConversation";
import { ContextualCostPanel } from "@/components/billing/ContextualCostPanel";

type ChatMessage = {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  status?: "streaming" | "done";
  runId?: string;
  presentationSnapshot?: MessagePresentationSnapshot;
  /** Parte do IMOB (formulário, confirmação) quando a conversa está no IMOB (ADR-010, etapa D). */
  imobStructured?: StructuredMessage;
  /** Gravada no histórico persistido do IMOB (FD-IMOB-PERSISTENCE-001). */
  imobPersisted?: { conversationId: string; messageId: string };
};

type ThreadSnapshot = {
  messages: ChatMessage[];
  runId: string | null;
  owner?: LauncherHistoryOwner;
  /** Run acompanhada quando a conversa foi guardada: permite retomar o acompanhamento ao recarregar, em vez de abandoná-la em silêncio. */
  tracking?: PersistedRunTracking | null;
};

type RunFinanceSummary = {
  amountCents: number;
  estimatedAmountCents: number | null;
  tokens: number;
  issueLabel: string;
  hasGap: boolean;
};

type WorkspaceBillingContext = {
  workspaceCostCents: number;
  workspaceRuns: number;
  quotaPercent: number;
  monthUsageCents: number;
  softLimitCents: number;
  hardLimitCents: number;
};

function normalizeAgentKey(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function isHelpCenterAgent(params: { id?: string | null; slug?: string | null; title?: string | null }) {
  const id = normalizeAgentKey(String(params.id ?? ""));
  const slug = normalizeAgentKey(String(params.slug ?? ""));
  const titleRaw = String(params.title ?? "").toLowerCase();
  const title = normalizeAgentKey(titleRaw);
  if (id === "eiah" || slug === "eiah") return true;
  if (title.includes("centraldeajuda") || titleRaw.includes("central de ajuda")) return true;
  if (slug.includes("help") || id.includes("help") || title.includes("help")) return true;
  return false;
}

function isUnifiedEiahAgent(params: { id?: string | null; slug?: string | null; title?: string | null }) {
  const id = normalizeAgentKey(String(params.id ?? ""));
  const slug = normalizeAgentKey(String(params.slug ?? ""));
  const title = normalizeAgentKey(String(params.title ?? ""));
  return id === "eiah" || slug === "eiah" || title === "eiahcore" || title === "eiah";
}

function getCatalogAgentDisplayName(agent: { id?: string; name?: string }) {
  const normalizedId = (agent.id ?? "").trim().toLowerCase();
  const normalizedName = (agent.name ?? "").trim().toLowerCase();
  if (normalizedId === "eiah" || normalizedName === "eiah core") {
    return "EIAH";
  }
  return agent.name?.trim() || agent.id?.trim() || "Agente";
}

function formatAttachmentKindLabel(value: string) {
  const labels: Record<string, string> = {
    contract: "Contrato",
    clause: "Cláusula",
    addendum: "Aditivo",
    proposal: "Proposta",
    public_notice: "Edital",
    evidence: "Evidência",
    receipt: "Comprovante",
    notice: "Notificação",
    generic_document: "Documento",
    invoice: "Fatura",
    spreadsheet: "Planilha",
  };
  return labels[value] ?? value.replace(/_/g, " ");
}

function formatAttachmentAnalysisLabel(value: string) {
  const labels: Record<string, string> = {
    full_review: "Revisão completa",
    partial_review: "Revisão parcial",
    clause_review: "Revisão de cláusula",
    risk_scan: "Análise de risco",
    missing_fields: "Campos faltantes",
    evidence_validation: "Validação de evidência",
    financial_check: "Conferência financeira",
  };
  return labels[value] ?? value.replace(/_/g, " ");
}

export type LedgerEvent = {
  id: string;
  runId?: string;
  label: string;
  detail: string;
};

type GovernanceItem = {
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
};

const baseLedger = (): LedgerEvent[] => [];
const FALLBACK_AGENT = {
  id: "EIAH",
  slug: "curator",
  title: "EIAH",
  description: "",
};

const CHAT_ROLLOUT_STAGE = (
  typeof import.meta.env.VITE_CHAT_ROLLOUT_STAGE === "string" &&
  import.meta.env.VITE_CHAT_ROLLOUT_STAGE.trim().length > 0
    ? import.meta.env.VITE_CHAT_ROLLOUT_STAGE.trim().toLowerCase()
    : "shadow"
) as "shadow" | "pilot" | "small";

function formatLedgerDetail(payload?: RunEvent["payload"]) {
  if (!payload || typeof payload !== "object") return "event recebido";
  const record = payload as Record<string, unknown>;
  const parts: string[] = [];
  if (record.stepId) parts.push(`step: ${String(record.stepId)}`);
  if (record.action) parts.push(`action: ${String(record.action)}`);
  if (record.status) parts.push(`status: ${String(record.status)}`);
  if (record.reason) parts.push(`reason: ${String(record.reason)}`);
  if (record.error) parts.push(`error: ${String(record.error)}`);
  if (record.description) parts.push(String(record.description));
  return parts.length > 0 ? parts.join(" • ") : "event recebido";
}

function eventToAssistantMessage(event: RunEvent) {
  const payload = event.payload as Record<string, unknown> | undefined;
  if (event.type === "run.action.result" && payload?.status === "error") {
    return `Falha na ação: ${String(payload?.error ?? "erro desconhecido")}.`;
  }
  return null;
}

function formatResultPreview(result: unknown): string | null {
  if (!result) return null;
  let parsed: any = result;
  if (typeof result === "string") {
    const trimmed = result.trim();
    if (!trimmed) return null;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      const recommendationLines: string[] = [];
      const blockRegex = /"tatica"\s*:\s*"([^"]+)"[\s\S]*?"prioridade"\s*:\s*([0-9.]+)/gi;
      let match: RegExpExecArray | null;
      while ((match = blockRegex.exec(trimmed)) !== null) {
        recommendationLines.push(`- ${match[1]} (prioridade: ${match[2]})`);
      }
      if (recommendationLines.length > 0) {
        return `Resultado:\nRecomendações:\n${recommendationLines.join("\n")}`;
      }
      return `Resultado:\n${trimmed}`;
    }
  }

  if (parsed && typeof parsed === "object") {
    const recommendations = parsed.recomendacoes;
    if (Array.isArray(recommendations) && recommendations.length > 0) {
      const lines = recommendations.map((item: any, index: number) => {
        const title = item?.tatica ?? item?.titulo ?? item?.title ?? item?.key ?? `Item ${index + 1}`;
        const priority = item?.prioridade ?? item?.priority ?? "—";
        return `- ${String(title)} (prioridade: ${String(priority)})`;
      });
      return `Resultado:\nRecomendações:\n${lines.join("\n")}`;
    }
    if (typeof parsed.message === "string") {
      return `Resultado:\n${parsed.message}`;
    }
    if (typeof parsed.summary === "string") {
      return `Resultado:\n${parsed.summary}`;
    }
    return `Resultado:\n${JSON.stringify(parsed, null, 2)}`;
  }

  return `Resultado:\n${String(result)}`;
}

function normalizeIntentText(value: string) {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function formatReconciliationIssue(issue: string) {
  if (issue === "missing_breakdown") return "Sem breakdown";
  if (issue === "missing_ledger") return "Sem ledger";
  if (issue === "run_vs_breakdown_mismatch") return "Run divergente";
  if (issue === "breakdown_vs_ledger_mismatch") return "Ledger divergente";
  return issue || "—";
}

function formatCurrencyCents(amountCents: number) {
  return new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
  }).format((amountCents ?? 0) / 100);
}

function maskIdentity(value: string, fallbackPrefix: string) {
  const trimmed = value.trim();
  if (!trimmed) return `${fallbackPrefix}_…`;
  const prefix = `${fallbackPrefix}_`;
  if (trimmed.startsWith(prefix)) {
    if (trimmed.length <= prefix.length + 2) return `${prefix}…`;
    return `${trimmed.slice(0, prefix.length + 2)}…${trimmed.slice(-4)}`;
  }
  return `${prefix}…${trimmed.slice(-4)}`;
}

export default function ChatAgentLauncher({
  activeAgentId,
  historyScope = "agent",
  onAgentChangeRequest,
  onLedgerChange,
  onRunIdChange,
  onSseStatusChange,
  onPolicyChange,
  onPlaybookClick,
  headerControls,
  workspaceId,
  launcherContext,
}: {
  activeAgentId?: string;
  historyScope?: "agent" | "conversation";
  onAgentChangeRequest?: (agentId: string) => void;
  onLedgerChange?: (ledger: LedgerEvent[]) => void;
  onRunIdChange?: (runId: string | null) => void;
  onSseStatusChange?: (status: "idle" | "connecting" | "live" | "polling" | "error") => void;
  onPolicyChange?: (state: {
    intent: string | null;
    policy: ConversationPolicy | null;
    status: ConversationStatus;
  }) => void;
  onPlaybookClick?: () => void;
  headerControls?: React.ReactNode;
  workspaceId?: string;
  launcherContext?: {
    topic?: string | null;
    planHint?: string | null;
    domainHint?: string | null;
    entryHint?: string | null;
  };
}) {
  const session = useSession();
  const effectiveWorkspaceId = workspaceId ?? session.workspaceId;
  const legacyThreadKey = useMemo(() => {
    const tenant = session.tenantId ?? "tenant";
    const workspace = effectiveWorkspaceId ?? "workspace";
    const agent = historyScope === "conversation" ? FALLBACK_AGENT.id : activeAgentId ?? FALLBACK_AGENT.id;
    const topic = typeof launcherContext?.topic === "string" && launcherContext.topic.trim().length > 0
      ? launcherContext.topic.trim().toLowerCase() : "default";
    return `eiah:chat:${tenant}:${workspace}:${agent}:${topic}`;
  }, [session.tenantId, effectiveWorkspaceId, activeAgentId, launcherContext?.topic, historyScope]);
  const historyOwner = launcherHistoryOwner({ userId: session.userId, tenantId: session.tenantId,
    workspaceId: effectiveWorkspaceId, authenticated: Boolean(session.token), identity: session.presentationIdentity });
  const threadKey = useMemo(() => launcherThreadKey(legacyThreadKey, historyOwner),
    [legacyThreadKey, historyOwner.userId, historyOwner.tenantId, historyOwner.workspaceId]);
  const agents = useMemo(
    () =>
      selfServiceConfigs.map((agent) => ({
        id: agent.agentId,
        slug: agent.slug,
        title: agent.title,
        description: agent.description,
      })),
    []
  );
  const [activeAgent, setActiveAgent] = useState(agents[0]);
  const [input, setInput] = useState("");
  const [messages, setMessages] = useScopedLauncherState<ChatMessage[]>(threadKey, []);
  const [ledger, setLedger] = useState<LedgerEvent[]>(baseLedger());
  const [isStreaming, setIsStreaming] = useState(false);
  const [runId, setRunId] = useScopedLauncherState<string | null>(threadKey, null);
  const [sseStatus, setSseStatus] = useState<"idle" | "connecting" | "live" | "polling" | "error">("idle");
  const [evidenceEvent, setEvidenceEvent] = useState<RunEvent | null>(null);
  const [hydratedHistory, setHydratedHistory] = useState<{ key: string; writable: boolean; receptionAllowed: boolean } | null>(null);
  const [receptionReset, setReceptionReset] = useState<{ key: string; counter: number } | null>(null);
  const [showIdentityDetails] = useState(false);
  const [copyToast, setCopyToast] = useState<string | null>(null);
  const [showGovernanceReport, setShowGovernanceReport] = useState(false);
  const [governanceItems, setGovernanceItems] = useState<GovernanceItem[]>([]);
  const [governanceLoading, setGovernanceLoading] = useState(false);
  const [governanceError, setGovernanceError] = useState<string | null>(null);
  const [conversationFinalizing, setConversationFinalizing] = useState(false);
  const [lastRouteIntent, setLastRouteIntent] = useState<"proposal" | "imob" | "playbook" | "help" | "orchestrator" | null>(null);
  const { items: catalogAgents } = useAgents();
  // M4: a jornada de preparação de Logística fica na ÚLTIMA mensagem que a abriu (uma só instância por conversa); o engine define, aqui só se renderiza.
  const lastLogisticaJourneyMessageId = useMemo(() => {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      if (messages[index]?.presentationSnapshot?.logisticaJourney) return messages[index]!.id;
    }
    return null;
  }, [messages]);
  // FD-PREDUIMP-001: o cartão do Pré-DUIMP também fica numa só mensagem (a última que o abriu).
  const lastPreDuimpMessageId = useMemo(() => {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      if (messages[index]?.presentationSnapshot?.preDuimpCard) return messages[index]!.id;
    }
    return null;
  }, [messages]);
  // FD-IMOB-PERSISTENCE-001: o cartão "Histórico IMOB" também fica numa só mensagem (a última que o abriu).
  const lastImobHistoryMessageId = useMemo(() => {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      if (messages[index]?.presentationSnapshot?.imobHistoryCard) return messages[index]!.id;
    }
    return null;
  }, [messages]);
  // FD-SINGLE-ENTRY-001: o cartão "Gestão IMOB" também fica numa só mensagem (a última que o abriu).
  const lastImobManagementMessageId = useMemo(() => {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      if (messages[index]?.presentationSnapshot?.imobManagementCard) return messages[index]!.id;
    }
    return null;
  }, [messages]);
  // J17: o cartão de pendências também fica numa só mensagem (a última que o abriu).
  const lastLogisticaPendingMessageId = useMemo(() => {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      if (messages[index]?.presentationSnapshot?.logisticaPendingDecisions) return messages[index]!.id;
    }
    return null;
  }, [messages]);
  const selectedCatalogAgent = useMemo(
    () => (activeAgentId ? (catalogAgents.find((item) => String(item?.id ?? "") === activeAgentId) ?? null) : null),
    [catalogAgents, activeAgentId]
  );
  const selectedAgentLabel = useMemo(
    () => (selectedCatalogAgent ? getCatalogAgentDisplayName(selectedCatalogAgent) : null),
    [selectedCatalogAgent]
  );
  const [runFinanceByRunId, setRunFinanceByRunId] = useState<Record<string, RunFinanceSummary>>({});
  const [workspaceBillingContext, setWorkspaceBillingContext] = useState<WorkspaceBillingContext | null>(null);
  const [attachmentMode, setAttachmentMode] = useState<"upload_file" | "paste_text">("upload_file");
  const [pastedArtifactText, setPastedArtifactText] = useState("");
  const [selectedAttachment, setSelectedAttachment] = useState<File | null>(null);
  const [attachmentDocumentType, setAttachmentDocumentType] = useState("contract");
  const [attachmentAnalysisMode, setAttachmentAnalysisMode] = useState("full_review");
  const [isUploadingAttachment, setIsUploadingAttachment] = useState(false);
  const [attachmentUploadError, setAttachmentUploadError] = useState<string | null>(null);
  const [pendingAgentReplayInput, setPendingAgentReplayInput] = useState<string | null>(null);
  const eventSourceRef = useRef<EventSource | null>(null);
  // Run acompanhada agora (identidade, contexto de origem, desfecho e pedido de cancelamento): lógica pura em runLifecycle.ts.
  const runTrackingRef = useRef<RunTracking | null>(null);
  const trackingTimerRef = useRef<number | null>(null);
  const pollFailuresRef = useRef(0);
  const [trackedRun, setTrackedRun] = useScopedLauncherState<PersistedRunTracking | null>(threadKey, null);
  // Cancelamento em fases: idle → sending (tentativa iniciada) → accepted (API aceitou). A confirmação só vem do estado do servidor.
  const [cancelPhase, setCancelPhase] = useState<"idle" | "sending" | "accepted">("idle");
  // Só quem criou a run (credencial conhecida) vê a ação de cancelar; run retomada de criador desconhecido é só acompanhada.
  const [cancelAvailable, setCancelAvailable] = useState(false);
  const pollTimerRef = useRef<number | null>(null);
  const seenEventsRef = useRef<Set<string>>(new Set());
  const lastEventIdRef = useRef<string | null>(null);
  const runSummaryLoadedRef = useRef<string | null>(null);
  const runPromptRef = useRef<Record<string, string>>({});
  const runIntentRef = useRef<Record<string, IntentResult>>({});
  const runPresentationRef = useRef<Record<string, MessagePresentationSnapshot>>({});
  const runGuardrailRef = useRef<
    Record<
      string,
      {
        rejected: boolean;
        fallbackUsed: boolean;
      }
    >
  >({});
  const loadingRunFinanceIdsRef = useRef<Set<string>>(new Set());
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const followConversationEnd = useRef(true);
  // Intenção do leitor: só gesto deliberado (roda, toque, teclas de subida) a liga; voltar ao fim ou enviar mensagem a desliga. Ao
  // contrário de followConversationEnd, não é alterada quando o conteúdo cresce sem rolagem (ex.: o card do handoff ao fim da digitação).
  const readerLeftEnd = useRef(false);
  // Resposta do assistente anexada à conversa sem passar pela digitação (resposta estruturada do IMOB, avisos, runs) ficava abaixo da
  // dobra. Vale para qualquer vertical e formato; só acompanha quem estava no fim (a leitura manual e a hidratação não mudam) e,
  // sendo mais alta que a área visível, mostra o início dela. A digitação progressiva continua acompanhando o fim por conta própria.
  const previousMessageIds = useRef<string[]>([]);
  useEffect(() => {
    const replyId = appendedAssistantReplyId(previousMessageIds.current, messages);
    previousMessageIds.current = messages.map((message) => message.id);
    const viewport = scrollRef.current;
    if (!replyId || !viewport || readerLeftEnd.current) return;
    const target = Array.from(viewport.querySelectorAll<HTMLElement>("[data-message-id]")).find((element) => element.dataset.messageId === replyId);
    if (!target) return;
    // A entrada anima com translateY: mede sem esse deslocamento para o início não ficar cortado depois da animação.
    const shift = new DOMMatrixReadOnly(getComputedStyle(target).transform).m42;
    const top = target.getBoundingClientRect().top - viewport.getBoundingClientRect().top - shift;
    const destination = replyScrollTop({ top, height: target.offsetHeight }, { height: viewport.clientHeight, scrollTop: viewport.scrollTop, scrollHeight: viewport.scrollHeight });
    if (destination !== null) viewport.scrollTo({ top: destination, behavior: "auto" });
  }, [messages]);
  const composerInputRef = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => {
    const textarea = composerInputRef.current;
    if (!textarea) return;
    textarea.style.height = "auto";
    textarea.style.height = `${input ? Math.min(textarea.scrollHeight, 128) : 44}px`;
  }, [input]);
  const attachmentInputRef = useRef<HTMLInputElement | null>(null);
  const clearAttachmentComposer = useCallback(
    (options?: { resetMode?: boolean }) => {
      setPastedArtifactText("");
      setSelectedAttachment(null);
      setAttachmentUploadError(null);
      if (options?.resetMode ?? true) {
        setAttachmentMode("upload_file");
      }
      if (attachmentInputRef.current) {
        attachmentInputRef.current.value = "";
      }
    },
    []
  );
  // AUTHZ-IMOB-HANDOFF-001: a superfície do IMOB só existe com a autoridade confirmada pelo Core (handoff somente leitura).
  const imobAuthorityAllowed = useImobAuthority({ session, scope: `${session.tenantId ?? ""}:${session.workspaceId ?? ""}:${session.userId ?? ""}`, messages });
  const showImobSurface = isImobSurfaceAvailable(session) && imobAuthorityAllowed;
  const workspaceDisplayLabel = session.branding?.workspaceLabel?.trim() || effectiveWorkspaceId || "workspace atual";
  const { executeAgent } = useAgentExecution();
  const conversation = useConversation();
  const conversationGenerationRef = useRef(0);
  const navigationRequestGenerationRef = useRef(0);
  const conversationKeyRef = useRef(threadKey);
  if (conversationKeyRef.current !== threadKey) {
    conversationKeyRef.current = threadKey;
    conversationGenerationRef.current += 1;
  }
  useEffect(() => () => { conversationGenerationRef.current += 1; }, []);
  // FD-IMOB-PERSISTENCE-001: histórico persistido do IMOB (chat IMOB existente) hospedado por esta conversa; a API autoriza.
  const imobPersistence = useImobConversationPersistence<ChatMessage>({
    scopeKey: `${session.tenantId ?? ""}:${effectiveWorkspaceId ?? ""}:${session.userId ?? ""}`,
    active: showImobSurface, messages, setMessages,
  });
  // Trabalho pendente compartilhado do Front Door (qualquer agente ou vertical): cada solicitação tem identidade própria e vale só para a
  // conversa em que nasceu. A geração da conversa já muda com tenant, workspace, agente e tópico (via threadKey); o que ela não cobre (usuário,
  // sessão ativa, agente em conversa única) entra pela chave de escopo, que distingue hidratação de troca real e de logout/remoção. Nada aqui conhece vertical.
  const scopeKeyerRef = useRef(createScopeKeyer());
  const pendingWork = useFrontDoorPendingWork(() => `${conversationGenerationRef.current}:${scopeKeyerRef.current({ user: session.userId, session: session.token ? "active" : undefined, agent: activeAgentId })}`);
  const imobFrontDoor = useImobFrontDoorForms<ChatMessage>({
    messages, setMessages, getConversationGeneration: () => conversationGenerationRef.current,
    getConversationScopeKey: () => activeAgentId ?? FALLBACK_AGENT.id,
    persistence: imobPersistence,
    trackPending: pendingWork.tracker.track,
  });
  // Um só indicador de espera para a mesma solicitação: trabalho pendente compartilhado ou run em andamento ainda sem texto aparecendo.
  // Aparece no fim da conversa, então só acompanha quem já estava no fim (mesma regra das respostas anexadas).
  const showWaiting = isFrontDoorWaiting({ pendingCount: pendingWork.pendingCount, isStreaming, hasStreamingMessage: messages.some((message) => message.status === "streaming") });
  const waitingIndicatorRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const viewport = scrollRef.current;
    const indicator = waitingIndicatorRef.current;
    if (!showWaiting || !viewport || !indicator || readerLeftEnd.current) return;
    const destination = replyScrollTop({ top: 0, height: indicator.offsetHeight }, { height: viewport.clientHeight, scrollTop: viewport.scrollTop, scrollHeight: viewport.scrollHeight });
    if (destination !== null) viewport.scrollTo({ top: destination, behavior: "auto" });
  }, [showWaiting]);
  const proposalMode =
    (launcherContext?.topic ?? "").trim().toLowerCase() === "proposal" &&
    normalizeAgentKey(activeAgent?.id ?? FALLBACK_AGENT.id) === "eiah";
  const isUnifiedEiahMode = isUnifiedEiahAgent({
      id: activeAgent?.id ?? FALLBACK_AGENT.id,
      slug: activeAgent?.slug ?? FALLBACK_AGENT.slug,
      title: activeAgent?.title ?? FALLBACK_AGENT.title,
    });
  const isHelpCenterMode =
    isUnifiedEiahMode && (launcherContext?.topic ?? "").trim().toLowerCase() !== "proposal";
  const activeRunFinance = runId ? runFinanceByRunId[runId] ?? null : null;
  const estimatedRunCostCents =
    typeof selectedCatalogAgent?.pricing?.perRunCents === "number" && selectedCatalogAgent.pricing.perRunCents > 0
      ? selectedCatalogAgent.pricing.perRunCents
      : null;
  useEffect(() => {
    if (!copyToast) return;
    const timer = window.setTimeout(() => setCopyToast(null), 2500);
    return () => window.clearTimeout(timer);
  }, [copyToast]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    stopStreaming();
    let restored: ReturnType<typeof readLauncherThreadHistory<ThreadSnapshot>>;
    try {
      restored = readLauncherThreadHistory<ThreadSnapshot>(window.sessionStorage, threadKey, legacyThreadKey, historyOwner);
    } catch {
      restored = { snapshot: null, writable: false, source: "storage_unavailable", legacyPreserved: true };
    }
    const parsed = restored.snapshot;
    setMessages(parsed?.messages ?? []);
    setRunId(parsed?.runId ?? null);
    onRunIdChange?.(parsed?.runId ?? null);
    setHydratedHistory({ key: threadKey, writable: restored.writable, receptionAllowed: restored.source !== "unverified_scoped" });
    // Resume only the current owner scope. Unattributed legacy data remains untouched.
    const persistedTracking = readPersistedTracking(parsed?.tracking);
    if (persistedTracking) void resumeTrackingRef.current(persistedTracking, parsed?.messages ?? []);
  }, [threadKey, session.token, receptionReset, onRunIdChange]);

  useEffect(() => {
    if (hydratedHistory?.key !== threadKey || !hydratedHistory.receptionAllowed) return;
    // The engine owns eligibility, copy and snapshot; UI only transports hydrated state.
    setMessages((previous) => mergeLauncherReception<ChatMessage>(previous, resolveLauncherReception({
      historyHydrated: true, messages: previous, authenticated: Boolean(session.token),
      scope: historyOwner, identity: session.presentationIdentity, activeAgentId,
      activeDomain: session.activeDomain, topic: launcherContext?.topic,
      domainHint: launcherContext?.domainHint, entryHint: launcherContext?.entryHint,
      localHour: new Date().getHours(), agentProfile: selectedCatalogAgent,
    })));
  }, [hydratedHistory, threadKey, session.token, session.presentationIdentity, activeAgentId, session.activeDomain,
    launcherContext?.topic, launcherContext?.domainHint, launcherContext?.entryHint]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    // A scope change cannot persist the previous render's messages into the next user's history.
    if (hydratedHistory?.key !== threadKey || !hydratedHistory.writable || !session.token || !session.userId) return;
    const payload: ThreadSnapshot = { owner: historyOwner, messages, runId, tracking: trackedRun };
    try { window.sessionStorage.setItem(threadKey, JSON.stringify(payload)); } catch { /* Memory-only conversation remains usable. */ }
  }, [threadKey, hydratedHistory, messages, runId, trackedRun, session.token, session.userId]);

  const explicitRunIds = useMemo(
    () =>
      Array.from(
        new Set(
          [runId, ...messages.map((message) => message.runId ?? null)].filter(
            (value): value is string => typeof value === "string" && value.trim().length > 0
          )
        )
      ),
    [messages, runId]
  );

  useEffect(() => {
    let cancelled = false;

    for (const currentRunId of explicitRunIds) {
      if (runFinanceByRunId[currentRunId] || loadingRunFinanceIdsRef.current.has(currentRunId)) continue;
      loadingRunFinanceIdsRef.current.add(currentRunId);
      void Promise.allSettled([
        apiGetRunCostBreakdown(currentRunId),
        apiGetBillingReconciliationSummary({ runId: currentRunId, limit: 1 }),
      ])
        .then((results) => {
          if (cancelled) return;
          const breakdownResult = results[0];
          if (breakdownResult.status !== "fulfilled") return;
          const reconciliationResult = results[1];
          const issue =
            reconciliationResult.status === "fulfilled"
              ? reconciliationResult.value.data.items.auditGaps[0]?.issue ?? null
              : null;
          setRunFinanceByRunId((prev) => ({
            ...prev,
            [currentRunId]: {
              amountCents: breakdownResult.value.data.totals.amountCents ?? 0,
              estimatedAmountCents: breakdownResult.value.data.estimate?.amountCents ?? null,
              tokens: breakdownResult.value.data.totals.tokens ?? 0,
              issueLabel: issue ? formatReconciliationIssue(issue) : "Reconciliado",
              hasGap: Boolean(issue),
            },
          }));
        })
        .finally(() => {
          loadingRunFinanceIdsRef.current.delete(currentRunId);
        });
    }

    return () => {
      cancelled = true;
    };
  }, [explicitRunIds, runFinanceByRunId]);

  useEffect(() => {
    if (!effectiveWorkspaceId) {
      setWorkspaceBillingContext(null);
      return;
    }
    let cancelled = false;
    void Promise.all([
      apiGetTenantBillingSummary().catch(() => null),
      apiGetQuota(effectiveWorkspaceId).catch(() => null),
    ]).then(([summaryResponse, quotaResponse]) => {
      if (cancelled) return;
      const billingSummary = summaryResponse?.data as TenantBillingSummary | undefined;
      const workspaceSummary = billingSummary?.byWorkspace?.find((item) => item.workspaceId === effectiveWorkspaceId);
      setWorkspaceBillingContext({
        workspaceCostCents: workspaceSummary?.costCents ?? 0,
        workspaceRuns: workspaceSummary?.runs ?? 0,
        quotaPercent: quotaResponse?.data?.percent ?? 0,
        monthUsageCents: quotaResponse?.data?.monthUsageCents ?? workspaceSummary?.costCents ?? 0,
        softLimitCents: quotaResponse?.data?.softLimitCents ?? 0,
        hardLimitCents: quotaResponse?.data?.hardLimitCents ?? 0,
      });
    });
    return () => {
      cancelled = true;
    };
  }, [effectiveWorkspaceId]);


  const updateSseStatus = (next: "idle" | "connecting" | "live" | "polling" | "error") => {
    setSseStatus(next);
    onSseStatusChange?.(next);
  };

  useEffect(() => {
    stopStreaming();
    const resetLedger = baseLedger();
    setLedger(resetLedger);
    onLedgerChange?.(resetLedger);
    setInput("");
    updateSseStatus("idle");

    if (!activeAgentId) {
      setActiveAgent(FALLBACK_AGENT);
      return;
    }

    const normalized = normalizeAgentKey(activeAgentId);
    const next =
      agents.find((agent) => normalizeAgentKey(agent.id) === normalized) ??
      agents.find((agent) => normalizeAgentKey(agent.slug) === normalized) ??
      null;
    setActiveAgent(
      next ?? {
        id: activeAgentId,
        slug: activeAgentId,
        title: activeAgentId,
        description: "",
      }
    );
  }, [activeAgentId, agents]);

  // Botões de cartão na conversa (ex.: Aprovar/Recusar um pedido) enviam o texto direto, sem passar pelo "Enviar".
  const [autoSendInput, setAutoSendInput] = useState<string | null>(null);
  const [receptionSending, setReceptionSending] = useScopedLauncherState(threadKey, false);
  const receptionDispatchRef = useRef<{ key: string; busy: boolean } | null>(null);
  const sendReplyNow = (text: string) => {
    setInput(text);
    setAutoSendInput(text);
  };

  useEffect(() => {
    if (!pendingAgentReplayInput) return;
    if (normalizeAgentKey(activeAgentId ?? "") !== "eiah") return;
    setInput(pendingAgentReplayInput);
    setPendingAgentReplayInput(null);
  }, [activeAgentId, pendingAgentReplayInput]);

  const pushMessage = (message: ChatMessage) => {
    if (message.role === "user") { followConversationEnd.current = true; readerLeftEnd.current = false; }
    setMessages((prev) => [...prev, message]);
    requestAnimationFrame(() => {
      if (followConversationEnd.current) scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "auto" });
    });
  };

  const pushAssistantMessageWithTyping = useCallback(
    async (params: {
      idPrefix: string;
      content: string;
      runId?: string | null;
      presentationSnapshot?: MessagePresentationSnapshot;
      /** Se informado e o contexto do turno mudar durante a digitação, a digitação para e a mensagem parcial é removida. Devolve false nesse caso. */
      isCurrent?: () => boolean;
    }): Promise<boolean> => {
      const chunks = params.content
        .split(/(\s+)/)
        .filter((chunk) => chunk.length > 0);
      // Sufixo aleatório: o id é exclusivo desta invocação, então remover a mensagem parcial nunca atinge outra mensagem.
      const messageId = `${params.idPrefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const discard = () => setMessages((prev) => prev.filter((message) => message.id !== messageId));

      setMessages((prev) => [
        ...prev,
        {
          id: messageId,
          role: "assistant",
          content: "",
          status: "streaming",
          ...(params.runId ? { runId: params.runId } : {}),
          ...(params.presentationSnapshot ? { presentationSnapshot: params.presentationSnapshot } : {}),
        } as ChatMessage,
      ]);

      let rendered = "";
      for (const chunk of chunks) {
        if (params.isCurrent && !params.isCurrent()) { discard(); return false; }
        rendered += chunk;
        setMessages((prev) =>
          prev.map((message) =>
            message.id === messageId
              ? {
                  ...message,
                  content: rendered,
                  status: "streaming",
                }
              : message
          )
        );
        requestAnimationFrame(() => {
          if (followConversationEnd.current) scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "auto" });
        });
        // Mantém o ritmo de escrita sem travar a interface.
        // Respostas curtas ficam naturais; respostas longas continuam rápidas.
        await new Promise((resolve) => window.setTimeout(resolve, chunk.trim() ? 18 : 8));
      }
      // Também depois do último await: não finaliza nem devolve sucesso se o contexto mudou no término da digitação.
      if (params.isCurrent && !params.isCurrent()) { discard(); return false; }

      setMessages((prev) =>
        prev.map((message) =>
          message.id === messageId
            ? {
                ...message,
                content: rendered,
                status: "done",
              }
            : message
        )
      );
      // A completed current turn must be readable even after clicking an earlier reception option.
      // Reuse the shared geometry policy; never override a deliberate reading gesture or a changed scope.
      requestAnimationFrame(() => {
        if (!params.isCurrent?.() || readerLeftEnd.current) return;
        const viewport = scrollRef.current;
        const target = viewport && Array.from(viewport.querySelectorAll<HTMLElement>("[data-message-id]")).find((element) => element.dataset.messageId === messageId);
        if (!viewport || !target) return;
        const shift = new DOMMatrixReadOnly(getComputedStyle(target).transform).m42;
        const top = target.getBoundingClientRect().top - viewport.getBoundingClientRect().top - shift;
        const destination = replyScrollTop({ top, height: target.offsetHeight },
          { height: viewport.clientHeight, scrollTop: viewport.scrollTop, scrollHeight: viewport.scrollHeight }, { followCurrentTurn: true });
        if (destination !== null) viewport.scrollTo({ top: destination, behavior: "auto" });
      });
      return true;
    },
    [setMessages]
  );

  const persistHelpdeskSession = useCallback(
    (params: {
      runId?: string | null;
      message: string;
      response: string;
      intentResult: IntentResult;
      responseRejected?: boolean;
      fallbackUsed?: boolean;
      clarificationIssued?: boolean;
      handoffOffered?: boolean;
      handoffEligible?: boolean;
      quickReplyUsed?: boolean;
      quickRepliesShown?: number;
      routeIntent?: MessagePresentationSnapshot["routeIntent"] | null;
      verticalContext?: MessagePresentationSnapshot["verticalContext"];
      proposalDomain?: MessagePresentationSnapshot["proposalDomain"];
      conversationStage?: MessagePresentationSnapshot["conversationStage"];
      proposalContextRecovered?: boolean;
      proposalContextLost?: boolean;
      proposalDomainMismatch?: boolean;
      decisionKind?: string | null;
      genericTutorialObserved?: boolean;
      threadContinuityObserved?: boolean;
      verticalSwitchObserved?: boolean;
      feature?: "knowledge_search" | "document_intake" | "proof" | "receipt" | "bundle" | null;
      recommendedPlan?: string | null;
      estimatedValue?: number | null;
      persist?: boolean;
    }) => {
      emitChatRouteTelemetry({
        event: "turn_observed",
        surfaceRoute: "/app/chat",
        domainHint: launcherContext?.domainHint ?? session.activeDomain ?? null,
        selectedVertical: params.verticalContext ?? null,
        routeIntent: params.routeIntent ?? null,
        decisionKind: params.decisionKind ?? null,
        feature: params.feature ?? null,
        genericFallbackObserved: params.fallbackUsed ?? false,
        genericTutorialObserved: params.genericTutorialObserved ?? false,
        threadContinuityObserved: params.threadContinuityObserved ?? false,
        verticalSwitchObserved: params.verticalSwitchObserved ?? false,
        failClosedObserved: false,
      });
      const payload = buildLauncherHelpdeskSessionPayload({
        tenantId: session.tenantId,
        workspaceId: effectiveWorkspaceId,
        runId: params.runId ?? null,
        message: params.message,
        response: params.response,
        intentResult: params.intentResult,
        responseRejected: params.responseRejected,
        fallbackUsed: params.fallbackUsed,
        clarificationIssued: params.clarificationIssued,
        handoffOffered: params.handoffOffered,
        handoffEligible: params.handoffEligible,
        quickReplyUsed: params.quickReplyUsed,
        quickRepliesShown: params.quickRepliesShown,
        routeIntent: params.routeIntent ?? null,
        verticalContext: params.verticalContext,
        proposalDomain: params.proposalDomain ?? null,
        conversationStage: params.conversationStage ?? null,
        proposalContextRecovered: params.proposalContextRecovered ?? false,
        proposalContextLost: params.proposalContextLost ?? false,
        proposalDomainMismatch: params.proposalDomainMismatch ?? false,
        recommendedPlan: params.recommendedPlan ?? null,
        estimatedValue: params.estimatedValue ?? null,
        persist: params.persist,
        rolloutStage: CHAT_ROLLOUT_STAGE,
        threadKey,
        activeAgentId: activeAgentId ?? FALLBACK_AGENT.id,
        activeAgentName: selectedCatalogAgent?.name ?? activeAgent?.title ?? FALLBACK_AGENT.title,
        chatRuntimeReadiness: selectedCatalogAgent?.chatRuntime?.readiness ?? "incomplete",
        chatRuntimeResolver: selectedCatalogAgent?.chatRuntime?.resolver ?? "legacy_compatible",
        chatRuntimeMissingFields: selectedCatalogAgent?.chatRuntime?.missingFields ?? [],
        attachmentOffered: attachmentIntake.enabled,
        attachmentKinds: attachmentIntake.acceptedKinds ?? [],
        attachmentIntakeModes: attachmentIntake.intakeModes ?? [],
        attachmentAnalysisModes: attachmentIntake.analysisModes ?? [],
        attachmentUsed: Boolean(selectedAttachment) || Boolean(pastedArtifactText.trim()),
        attachmentMode: selectedAttachment || pastedArtifactText.trim() ? attachmentMode : null,
      });
      if (!payload) return;
      void apiCreateHelpdeskSession(payload).catch(() => {
        // fire-and-forget sem bloquear UX
      });
    },
    [
      activeAgentId,
      activeAgent?.title,
      attachmentMode,
      effectiveWorkspaceId,
      pastedArtifactText,
      selectedCatalogAgent?.chatRuntime?.missingFields,
      selectedCatalogAgent?.name,
      selectedCatalogAgent?.chatRuntime?.readiness,
      selectedCatalogAgent?.chatRuntime?.resolver,
      selectedAttachment,
      session.tenantId,
      session.activeDomain,
      threadKey,
      launcherContext?.domainHint,
    ]
  );

  const stopStreaming = () => {
    if (trackingTimerRef.current !== null) {
      window.clearTimeout(trackingTimerRef.current);
      trackingTimerRef.current = null;
    }
    runTrackingRef.current = null;
    pollFailuresRef.current = 0;
    setTrackedRun(null);
    setCancelPhase("idle");
    setCancelAvailable(false);
    if (eventSourceRef.current) {
      eventSourceRef.current.close();
      eventSourceRef.current = null;
    }
    if (pollTimerRef.current) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    setIsStreaming(false);
    updateSseStatus("idle");
  };

  const handleIncomingEvent = (event: RunEvent) => {
    // Só a run acompanhada, no contexto em que nasceu: evento de outra run, de contexto obsoleto, duplicado ou tardio é descartado.
    const tracking = runTrackingRef.current;
    if (!tracking) return;
    const decision = tracking.accept(event, pendingWork.tracker.scope());
    if (decision.action === "ignore") {
      if (decision.reason === "stale_context") void abandonTracking();
      return;
    }
    if (seenEventsRef.current.has(event.id)) return;
    seenEventsRef.current.add(event.id);
    lastEventIdRef.current = event.id;

    setLedger((prev) => {
      const next = [
        {
          id: event.id,
          runId: event.runId,
          label: event.type,
          detail: formatLedgerDetail(event.payload),
        },
        ...prev,
      ];
      onLedgerChange?.(next);
      return next;
    });

    const message = eventToAssistantMessage(event);
    if (message) {
      pushMessage({
        id: `assistant-${event.id}`,
        role: "assistant",
        content: message,
        status: "done",
        runId: event.runId,
        presentationSnapshot:
          event.runId && runPresentationRef.current[event.runId]
            ? {
                ...runPresentationRef.current[event.runId],
                showConfidence: true,
              }
            : undefined,
      });
    }

    // Encerramento por estado terminal REAL (concluída, falha, cancelamento confirmado, bloqueio). `run.orchestrator.finished` é só progresso.
    if (decision.action === "settle") void concludeTracking(tracking, decision.terminal, decision.reasonCode);
    // Bloqueio por governança: o evento sozinho não encerra (em modo permissivo a run continua); o estado persistido decide.
    if (decision.action === "verify_status") void verifyGovernanceBlock(tracking);
  };

  // --- Ciclo de vida da run acompanhada (regras puras em runLifecycle.ts; aqui só se liga SSE, polling e API e se apresenta o estado) ---
  const releaseTracking = (tracking: RunTracking) => {
    if (runTrackingRef.current === tracking) stopStreaming();
  };

  const pushSettlementMessage = (settlement: RunSettlement, tracking: RunTracking, reasonCode?: string | null) => {
    const text = describeRunSettlement(settlement, { cancelRequested: tracking.cancelRequested, reasonCode });
    if (text) pushMessage({ id: `assistant-run-${settlement}-${tracking.runId}`, role: "assistant", content: text, status: "done" });
  };

  /** Desfecho terminal vindo do servidor. O resultado de uma execução concluída é carregado ANTES de encerrar a espera (nada se perde). */
  const concludeTracking = async (tracking: RunTracking, terminal: RunTerminal, reasonCode: string | null) => {
    // Identidade e contexto: só encerra a run que ainda é a acompanhada, no contexto em que nasceu (resposta tardia não encerra outra run).
    if (runTrackingRef.current !== tracking || pendingWork.tracker.scope() !== tracking.contextId || !tracking.settle(terminal)) return;
    if (trackingTimerRef.current !== null) { window.clearTimeout(trackingTimerRef.current); trackingTimerRef.current = null; }
    const stillCurrent = () => pendingWork.tracker.scope() === tracking.contextId;
    if (terminal === "completed") {
      const loaded = await fetchRunSummary(tracking.runId, stillCurrent);
      if (!loaded && stillCurrent()) {
        pushMessage({ id: `assistant-run-noresult-${tracking.runId}`, role: "assistant", content: "A execução terminou, mas não consegui carregar o resultado dela agora.", status: "done" });
      }
    }
    if (stillCurrent()) pushSettlementMessage(terminal, tracking, reasonCode);
    releaseTracking(tracking);
  };

  /** Fim da espera LOCAL (limite de tempo, ação do usuário ou conexão perdida). A execução NÃO é cancelada no servidor. */
  const settleLocally = (settlement: "timed_out" | "interrupted_locally" | "connection_lost") => {
    const tracking = runTrackingRef.current;
    if (!tracking || !tracking.settle(settlement)) return;
    if (pendingWork.tracker.scope() === tracking.contextId) pushSettlementMessage(settlement, tracking);
    releaseTracking(tracking);
  };

  /** Rede de segurança: estado persistido da run quando um evento terminal não chegou (SSE caído, evento perdido). */
  const checkRunStatus = async (tracking: RunTracking): Promise<boolean> => {
    try {
      const run = await apiGetRun(tracking.runId);
      // A resposta pode chegar tarde: revalida identidade e contexto DEPOIS da consulta e antes de concluir.
      if (runTrackingRef.current !== tracking || tracking.settlement || pendingWork.tracker.scope() !== tracking.contextId) return false;
      const terminal = terminalOfRunStatus(run as { status?: string; errorCode?: string | null });
      if (!terminal) return false;
      await concludeTracking(tracking, terminal, reasonCodeOfRun(run as { errorCode?: string | null }));
      return true;
    } catch {
      return false;
    }
  };

  // Esgotar as tentativas NÃO classifica a run: o acompanhamento normal e o limite de espera seguem valendo.
  const verifyingBlockRef = useRef<RunTracking | null>(null);
  const verifyGovernanceBlock = async (tracking: RunTracking) => {
    if (verifyingBlockRef.current === tracking) return;
    verifyingBlockRef.current = tracking;
    try {
      for (let attempt = 0; attempt < GOVERNANCE_VERIFY_ATTEMPTS; attempt += 1) {
        if (runTrackingRef.current !== tracking || tracking.settlement) return;
        if (await checkRunStatus(tracking)) return;
        await new Promise((resolve) => window.setTimeout(resolve, GOVERNANCE_VERIFY_DELAY_MS));
      }
    } finally {
      if (verifyingBlockRef.current === tracking) verifyingBlockRef.current = null;
    }
  };

  const onTrackingTimeout = async () => {
    const tracking = runTrackingRef.current;
    if (!tracking || tracking.settlement) return;
    if (await checkRunStatus(tracking)) return;
    settleLocally("timed_out");
  };

  const beginTracking = (targetRunId: string, credential?: CredentialSnapshot) => {
    const tracking = createRunTracking({ runId: targetRunId, contextId: pendingWork.tracker.scope(), credential });
    runTrackingRef.current = tracking;
    pollFailuresRef.current = 0;
    setCancelPhase("idle");
    setCancelAvailable(tracking.mayCancelWith(credentialOf(getSession())));
    setTrackedRun({ runId: tracking.runId, startedAt: tracking.startedAt });
    if (trackingTimerRef.current !== null) window.clearTimeout(trackingTimerRef.current);
    trackingTimerRef.current = window.setTimeout(() => void onTrackingTimeout(), RUN_TRACKING_TIMEOUT_MS);
    return tracking;
  };

  /** Pedido de cancelamento à API: devolve o que a API respondeu (aceito, já terminada ou falha). Nunca engole o erro. */
  const requestRunCancel = async (targetRunId: string): Promise<"sent" | "already_finished" | "failed"> => {
    try {
      await apiCancelRun(targetRunId);
      return "sent";
    } catch (error) {
      const outcome = cancelOutcomeOfStatus(error instanceof ApiError ? error.status : null);
      if (outcome === "failed") console.warn("[ChatAgentLauncher] pedido de cancelamento falhou", error instanceof ApiError ? error.status : "sem resposta");
      return outcome;
    }
  };

  /**
   * Contexto da run mudou (nova conversa, troca de usuário/sessão/workspace/agente). A interface é limpa na hora; depois:
   *  - mesma credencial que criou a run: o cancelamento é PEDIDO e o resultado real (aceito, já terminada, falha) é devolvido;
   *  - credencial diferente ou desconhecida: NADA é pedido (a API usaria a credencial do contexto novo); só descarte local, e a run segue no servidor.
   */
  const abandonTracking = async (): Promise<AbandonResult | null> => {
    const tracking = runTrackingRef.current;
    if (!tracking || !tracking.settle("interrupted_locally")) return null;
    const mayCancel = tracking.mayCancelWith(credentialOf(getSession()));
    releaseTracking(tracking);
    if (!mayCancel) return "discarded_locally";
    const outcome = await requestRunCancel(tracking.runId);
    return outcome === "sent" ? "cancel_accepted" : outcome === "already_finished" ? "cancel_already_finished" : "cancel_failed";
  };

  /** Pedido de cancelamento pelo mecanismo existente (`POST /runs/:id/cancel`). Enviar o pedido não confirma o cancelamento. */
  const handleCancelRun = async () => {
    const tracking = runTrackingRef.current;
    if (!tracking || tracking.settlement || tracking.cancelRequested) return;
    // Credencial trocada antes do efeito de abandono rodar (ou criador desconhecido): não pede cancelamento com a credencial de outro contexto.
    if (!tracking.mayCancelWith(credentialOf(getSession()))) { void abandonTracking(); return; }
    tracking.markCancelRequested();
    setCancelPhase("sending");
    const outcome = await requestRunCancel(tracking.runId);
    // A resposta pode chegar tarde: só atualiza a conversa se ainda for ESTA run, no contexto dela e com a credencial que a criou.
    if (runTrackingRef.current !== tracking || pendingWork.tracker.scope() !== tracking.contextId || !tracking.mayCancelWith(credentialOf(getSession()))) return;
    if (outcome === "failed") { tracking.clearCancelRequested(); setCancelPhase("idle"); } else setCancelPhase("accepted");
    pushMessage({ id: `assistant-cancel-${outcome}-${Date.now()}`, role: "assistant", content: describeCancelOutcome(outcome), status: "done" });
    // 409: a run já terminou; o estado terminal confirma o desfecho real (evento ou status).
    if (outcome === "already_finished") void checkRunStatus(tracking);
  };

  /** Retomada depois de recarregar: lê o estado real da run em vez de deixá-la abandonada em silêncio. */
  const resumeTracking = async (persisted: PersistedRunTracking, restored: ChatMessage[]) => {
    // Sessão e escopo ANTES da consulta; depois dela, a resposta só vale se ambos continuam os mesmos (não é atribuída a um contexto novo).
    const resumeScope = pendingWork.tracker.scope();
    const resumeCredential = credentialOf(getSession());
    try {
      const run = await apiGetRun(persisted.runId);
      if (pendingWork.tracker.scope() !== resumeScope || !sameCredential(resumeCredential, credentialOf(getSession()))) return;
      // GET /runs/:id é autorizado por tenant/workspace, não por criador: o sucesso da consulta NÃO prova quem criou a run. O criador vem do
      // próprio registro (`userId`); run de outro usuário não é acompanhada, e sem criador conhecido é só acompanhada (sem ação de cancelar).
      if (run.userId && resumeCredential.userId && run.userId !== resumeCredential.userId) return;
      const creatorIsCurrentUser = Boolean(run.userId) && run.userId === resumeCredential.userId;
      const terminal = terminalOfRunStatus(run as { status?: string; errorCode?: string | null });
      if (!terminal) {
        setIsStreaming(true);
        beginTracking(persisted.runId, creatorIsCurrentUser ? resumeCredential : undefined);
        await startSse(persisted.runId);
        return;
      }
      const tracking = createRunTracking({ runId: persisted.runId, contextId: pendingWork.tracker.scope() });
      tracking.settle(terminal);
      if (terminal === "completed" && !restored.some((message) => message.id === `assistant-summary-${persisted.runId}`)) {
        if (!(await fetchRunSummary(persisted.runId))) {
          pushMessage({ id: `assistant-run-noresult-${persisted.runId}`, role: "assistant", content: "A execução terminou, mas não consegui carregar o resultado dela agora.", status: "done" });
        }
      }
      pushSettlementMessage(terminal, tracking);
    } catch {
      pushMessage({ id: `assistant-run-resume-failed-${persisted.runId}`, role: "assistant", content: "Não consegui verificar a execução da conversa anterior. Ela pode ter continuado no servidor.", status: "done" });
    }
  };
  const resumeTrackingRef = useRef(resumeTracking);
  resumeTrackingRef.current = resumeTracking;

  // Troca real de contexto (usuário, agente, conversa) com uma run acompanhada: o cancelamento é pedido e o indicador não vaza para o contexto novo.
  const trackingScope = pendingWork.tracker.scope();
  useEffect(() => {
    const tracking = runTrackingRef.current;
    if (tracking && !tracking.settlement && tracking.contextId !== trackingScope) void abandonTracking();
  }, [trackingScope]);

  /** `isCurrent`: quando informado e falso depois da consulta, o resultado não é anexado (outro contexto). Devolve se o resultado foi carregado. */
  const fetchRunSummary = async (targetRunId?: string | null, isCurrent: () => boolean = () => true): Promise<boolean> => {
    if (!targetRunId) return false;
    if (runSummaryLoadedRef.current === targetRunId) return true;
    runSummaryLoadedRef.current = targetRunId;
    try {
      const run = await apiGetRun(targetRunId);
      if (!isCurrent()) return true;
      const responseText =
        typeof run.response === "string"
          ? run.response
          : JSON.stringify(run.response ?? "");
      const extracted = extractDocAndRecs(responseText);
      const meta = extracted.metaJson
        ? {
            agent: extracted.metaJson.agent,
            run_id: extracted.metaJson.run_id,
            recomendacoes: extracted.metaJson.recomendacoes ?? [],
            diagnostico: extracted.metaJson.diagnostico,
          }
        : null;
      const content = meta
        ? `${JSON.stringify(meta, null, 2)}\n---\n${extracted.docMarkdown}`
        : extracted.docMarkdown;
      if (content) {
        const intentResult = runIntentRef.current[targetRunId] ?? { intent: "unknown", confidence: 0 };
        const guarded = toMarkdownFromStructuredResponse(content, intentResult.intent);
        runGuardrailRef.current[targetRunId] = {
          rejected: guarded.rejected,
          fallbackUsed: guarded.fallbackUsed,
        };
        const summarySnapshot = resolveLauncherRunSummarySnapshot({
          existingSnapshot: runPresentationRef.current[targetRunId],
          selectedAgent: selectedCatalogAgent,
          isUnifiedEiah: isUnifiedEiahMode,
          launcherTopic: launcherContext?.topic,
          lastRouteIntent,
          activeEiahMode,
          intentResult,
          runId: targetRunId,
          isHelpCenterMode: isUnifiedEiahMode,
          proposalMode,
          attachmentIntake,
          usedReplyInputs: [...usedQuickReplyKeys],
        });
        pushMessage({
          id: `assistant-summary-${targetRunId}`,
          role: "assistant",
          content: guarded.content,
          status: "done",
          presentationSnapshot: {
            ...summarySnapshot,
            showConfidence: true,
            confidencePercent: Math.round(intentResult.confidence * 100),
          },
        });
        persistHelpdeskSession({
          runId: targetRunId,
          message: runPromptRef.current[targetRunId] ?? "",
          response: guarded.content,
          intentResult,
          responseRejected: guarded.rejected,
          fallbackUsed: guarded.fallbackUsed,
          quickRepliesShown: summarySnapshot.quickReplies.length,
          routeIntent: summarySnapshot.routeIntent,
          verticalContext: summarySnapshot.verticalContext ?? null,
          proposalDomain: summarySnapshot.proposalDomain ?? null,
          conversationStage: summarySnapshot.conversationStage ?? null,
        });
        return true;
      }
      return false;
    } catch (error) {
      console.warn("[ChatAgentLauncher] falha ao buscar resumo do run", error);
      runSummaryLoadedRef.current = null; // permite nova tentativa
      return false;
    }
  };

  const startPolling = (targetRunId: string) => {
    updateSseStatus("polling");
    const poll = async () => {
      const tracking = runTrackingRef.current;
      if (!tracking || tracking.runId !== targetRunId || tracking.settlement) return;
      try {
        const response = await apiListRunEvents(targetRunId, {
          cursor: lastEventIdRef.current ?? undefined,
        });
        pollFailuresRef.current = 0;
        response.items.forEach(handleIncomingEvent);
        // Evento terminal que não veio: o estado persistido da run encerra o acompanhamento.
        if (!tracking.settlement) await checkRunStatus(tracking);
      } catch {
        updateSseStatus("error");
        pollFailuresRef.current += 1;
        // Sem conexão com o servidor por várias consultas seguidas: para de aguardar COM aviso (a execução não é cancelada).
        if (pollFailuresRef.current >= RUN_POLL_MAX_CONSECUTIVE_FAILURES) settleLocally("connection_lost");
      }
    };
    poll();
    pollTimerRef.current = window.setInterval(poll, 4000);
  };

  const startSse = async (targetRunId: string) => {
    updateSseStatus("connecting");
    try {
      await apiCreateSession();
      const streamUrl = new URL(`${BASE_URL}/runs/${targetRunId}/stream`);
      if (lastEventIdRef.current) {
        streamUrl.searchParams.set("cursor", lastEventIdRef.current);
      }
      const source = new EventSource(streamUrl.toString(), { withCredentials: true });
      eventSourceRef.current = source;

      source.onmessage = (event) => {
        try {
          const parsed = JSON.parse(event.data) as RunEvent;
          handleIncomingEvent(parsed);
          updateSseStatus("live");
        } catch {
          updateSseStatus("error");
        }
      };

      source.onerror = () => {
        source.close();
        eventSourceRef.current = null;
        startPolling(targetRunId);
      };
    } catch {
      startPolling(targetRunId);
    }
  };

  // `handover`: espera que passa da decisão do turno para o encaminhamento adiante (cobre a digitação das mensagens intermediárias).
  const launcherAccessContext = {
          tenantId: session.tenantId,
          workspaceId: effectiveWorkspaceId,
          roleProfile: session.experience?.roleProfile ?? null,
          activeDomain: session.activeDomain ?? null,
          installedProducts: session.installedProducts ?? null,
          entitlements: session.entitlements ?? null,
        };

  const sendTurn = async (handover: { release: () => void }, receptionSelection?: LauncherReceptionSelection) => {
    // Informational selection has its own input; the user's composer and attachment drafts stay untouched.
    const turnAttachment = receptionSelection ? null : selectedAttachment;
    const clearTurnAttachments = () => { if (!receptionSelection) clearAttachmentComposer(); };
    const trimmed = (receptionSelection?.label ?? input).trim();
    const artifactText = receptionSelection ? "" : pastedArtifactText.trim();
    const hasAttachmentPayload = Boolean(turnAttachment) || Boolean(artifactText);
    if ((!trimmed && !hasAttachmentPayload) || isStreaming) return;
    // Contexto de origem do turno: a mesma chave do estado de espera (conversa, usuário, sessão e agente; hidratação da sessão não conta como troca).
    // Garantia efetiva: se o contexto mudar durante a decisão ou a digitação do aviso, o turno para ali; não encaminha a consulta, não conclui a digitação
    // (a mensagem parcial é removida) e não executa o restante do turno, incluindo persistHelpdeskSession. NÃO desfaz o que já ocorreu antes da troca
    // (mensagem do usuário, upload, requisições em andamento). Toda saída passa pelo finally de `handleSend`, que solta só a ponte deste turno.
    const turnScope = pendingWork.tracker.scope();
    const turnIsCurrent = () => pendingWork.tracker.scope() === turnScope;
    // Credencial no INÍCIO do turno (antes do POST que cria a run): se a sessão mudar durante o POST, a resposta tardia não é atribuída à sessão nova.
    const creationCredential = credentialOf(getSession());
    const resolvedAgentId = activeAgentId ?? FALLBACK_AGENT.id;
    let uploadedArtifacts: UploadedDocumentInfo[] = [];
    if (attachmentIntake.enabled && turnAttachment) {
      const formData = new FormData();
      formData.append("files", turnAttachment);
      setIsUploadingAttachment(true);
      setAttachmentUploadError(null);
      try {
        const uploadResponse = await apiUploadDocuments(formData, normalizeAgentKey(resolvedAgentId));
        uploadedArtifacts = uploadResponse.data ?? [];
      } catch (error) {
        setIsUploadingAttachment(false);
        setAttachmentUploadError(error instanceof Error ? error.message : "Falha ao enviar arquivo.");
        return;
      } finally {
        setIsUploadingAttachment(false);
      }
    }
    const attachmentSummary = turnAttachment
      ? `Arquivo anexado: ${turnAttachment.name} (${Math.max(1, Math.round(turnAttachment.size / 1024))} KB, ${turnAttachment.type || "tipo não informado"}).`
      : "";
    const uploadedArtifactsBlock =
      uploadedArtifacts.length > 0
        ? [
            "[ARTEFATOS_UPLOADADOS]",
            ...uploadedArtifacts.map(
              (artifact) =>
                `- ${artifact.name} (${artifact.mimeType}, ${Math.max(1, Math.round(artifact.sizeBytes / 1024))} KB) -> ${artifact.url}`
            ),
          ].join("\n")
        : "";
    const effectiveInput = trimmed || (turnAttachment ? "Quero revisar o arquivo anexado." : "Quero analisar o texto colado.");
    const intakeContext =
      attachmentIntake.enabled && hasAttachmentPayload
        ? [
            "[INTAKE_DE_ARTEFATO]",
            `modo=${attachmentMode}`,
            `document_type=${attachmentDocumentType}`,
            `analysis_mode=${attachmentAnalysisMode}`,
            attachmentSummary,
            uploadedArtifactsBlock,
            artifactText ? `texto_colado:\n${artifactText}` : "",
          ]
            .filter(Boolean)
            .join("\n")
        : "";
    const turnInput = [effectiveInput, intakeContext].filter(Boolean).join("\n\n");
    const quickReplyUsed = resolveQuickReplyUsed({
      previousAssistantSnapshot: lastAssistantSnapshot,
      input: effectiveInput,
    });
    const routeIntent = isUnifiedEiahMode ? detectLauncherRouteIntent(effectiveInput, proposalMode) : "help";
    const turnEiahMode = resolveLauncherEiahUnifiedMode({
      isUnifiedEiah: isUnifiedEiahMode,
      launcherTopic: launcherContext?.topic,
      routeIntent,
    });
    const turnAgentProfile = resolveLauncherAgentProfile({
      selectedAgent: selectedCatalogAgent,
      eiahMode: turnEiahMode,
    });
    const isEiahHelpCenter = turnEiahMode === "help";
    if (isUnifiedEiahMode) setLastRouteIntent(routeIntent);
    if (!receptionSelection) setInput("");
    pushMessage({
      id: `user-${Date.now()}`,
      role: "user",
      // ADR-011 §2.7: num pedido de acesso, o histórico guarda o e-mail mascarado.
      content: [maskAccessCreationInput(effectiveInput), attachmentSummary].filter(Boolean).join("\n"),
    });
    navigationRequestGenerationRef.current += 1;
    const localIntentResult = conversation.analyze(effectiveInput);
    // A espera pela decisão (avaliação do handoff, ativação, cobrança, reivindicação) é trabalho pendente desde a mensagem do usuário.
    const turnDecision = await trackDecision(pendingWork.tracker, handover, async () => enrichLauncherDecisionWithFrontDoorDiscovery(await enrichLauncherDecisionWithNoticeAck(await enrichLauncherDecisionWithVerticalApprovalChat(await enrichLauncherDecisionWithFrontDoorIntake(await enrichLauncherDecisionWithFrontDoorBilling(await enrichLauncherDecisionWithVerticalActivation(await enrichLauncherDecisionWithVerticalHandoff(
      await enrichLauncherDecisionWithImobRuntimeShadow(
      await resolveLauncherTurnDecision({
        input: turnInput,
        trimmedInput: effectiveInput,
        receptionSelection,
        routeIntent,
        proposalMode,
        isUnifiedEiah: isUnifiedEiahMode,
        eiahMode: turnEiahMode,
        agentProfile: turnAgentProfile,
        catalogAgents,
        intentUnknown: localIntentResult.intent === "unknown",
        confidence: localIntentResult.confidence,
        previousUserMessage: lastUserMessage,
        previousAssistantMessage: lastAssistantMessage,
        previousAssistantSnapshot: lastAssistantSnapshot,
        // A etapa de billing pendente é da conversa, não só da última mensagem: respostas intermediárias não a apagam.
        pendingFrontDoorBilling: findPendingFrontDoorBillingInMessages(messages),
        pendingFrontDoorActivation: findPendingFrontDoorActivationInMessages(messages),
        imobOperationalContinuation: {
          propertyCaptureContext: imobFrontDoor.getPropertyCaptureContext(),
          threadState: imobFrontDoor.getConversationState(),
          available: showImobSurface,
          consume: imobFrontDoor.consumeOperationalTurn,
        },
        accessContext: launcherAccessContext,
      }),
      { tenantId: session.tenantId, workspaceId: effectiveWorkspaceId },
      ),
    ))))))));
    if (!turnIsCurrent()) return;
    if (turnDecision?.turnConsumed) {
      clearTurnAttachments();
      return;
    }
    if (turnDecision?.content) {
      setLastRouteIntent(turnDecision.launcherRouteIntent);
      const confidenceFloor = turnDecision.persistIntent?.confidenceFloor;
      const persistedIntentResult = normalizeLauncherPersistedIntentResult({
        intentResult: localIntentResult,
        decision: turnDecision,
      });
      const persistenceTelemetry = buildLauncherPersistenceTelemetry({
        decision: turnDecision,
        quickReplyUsed,
      });
      const localSnapshot = attachFrontDoorDiscoveryToSnapshot(attachImobHistoryCardToSnapshot(attachImobManagementCardToSnapshot(attachPreDuimpCardToSnapshot(attachFrontDoorBillingToSnapshot(attachFrontDoorAccessCardToSnapshot(attachVerticalAccessNoticeToSnapshot(attachVerticalApprovalChatToSnapshot(attachVerticalHandoffToSnapshot(createLauncherPresentationSnapshot({
        selectedAgent: selectedCatalogAgent,
        routeIntent: turnDecision.presentationRouteIntent,
        eiahMode: turnDecision.eiahMode ?? turnEiahMode,
        confidence:
          typeof confidenceFloor === "number"
            ? Math.max(localIntentResult.confidence, confidenceFloor)
            : localIntentResult.confidence,
        renderVariant: turnDecision.renderVariant,
        excludeReplyInputs: [trimmed],
        sourceInput: effectiveInput,
        proposalDomain: turnDecision.proposalDomain ?? null,
        conversationStage: turnDecision.conversationStage ?? null,
        resolvedQuickReplies: turnDecision.resolvedQuickReplies,
        journeyContext: turnDecision.journeyContext ?? null,
        agentSwitchRequest: turnDecision.agentSwitchRequest,
        isHelpCenterMode: isUnifiedEiahMode,
        proposalMode,
        attachmentIntake,
        usedReplyInputs: [...usedQuickReplyKeys],
      }), turnDecision), turnDecision), turnDecision.verticalAccessNotice), turnDecision), turnDecision), turnDecision), turnDecision), turnDecision), turnDecision);
      if (turnDecision.agentSwitchRequest?.switchImmediately && onAgentChangeRequest) {
        setPendingAgentReplayInput(turnDecision.agentSwitchRequest.replayInput ?? null);
        onAgentChangeRequest(turnDecision.agentSwitchRequest.targetAgentId);
        clearTurnAttachments();
        return;
      }
      const typed = await pushAssistantMessageWithTyping({
        idPrefix: `assistant-${turnDecision.kind}`,
        content: turnDecision.content,
        presentationSnapshot: localSnapshot,
        isCurrent: turnIsCurrent,
      });
      if (!typed || !turnIsCurrent()) return;
      if (turnDecision.verticalHandoffForwardInput) {
        void imobFrontDoor.forwardToImob(turnDecision.verticalHandoffForwardInput);
        // O encaminhamento já está registrado como pendente (sem intervalo): solta a espera que cobriu a digitação do aviso de handoff.
        handover.release();
      }
      persistHelpdeskSession({
        message: turnInput,
        response: turnDecision.content,
        intentResult: persistedIntentResult,
        responseRejected: persistenceTelemetry.responseRejected,
        fallbackUsed: persistenceTelemetry.fallbackUsed,
        quickReplyUsed: persistenceTelemetry.quickReplyUsed,
        quickRepliesShown: localSnapshot.quickReplies.length,
        routeIntent: localSnapshot.routeIntent,
        verticalContext: localSnapshot.verticalContext ?? null,
        proposalDomain: localSnapshot.proposalDomain ?? null,
        conversationStage: localSnapshot.conversationStage ?? null,
        proposalContextRecovered: persistenceTelemetry.proposalContextRecovered,
        proposalContextLost: persistenceTelemetry.proposalContextLost,
        proposalDomainMismatch: persistenceTelemetry.proposalDomainMismatch,
        clarificationIssued: persistenceTelemetry.clarificationIssued,
        handoffOffered: persistenceTelemetry.handoffOffered,
        handoffEligible: persistenceTelemetry.handoffEligible,
        decisionKind: turnDecision.kind,
        genericTutorialObserved: persistenceTelemetry.genericTutorialObserved,
        threadContinuityObserved: Boolean(lastAssistantSnapshot),
        verticalSwitchObserved: Boolean(
          lastAssistantSnapshot?.verticalContext &&
          localSnapshot.verticalContext &&
          lastAssistantSnapshot.verticalContext !== localSnapshot.verticalContext
        ),
        feature: turnAttachment || artifactText ? "document_intake" : null,
      });
      clearTurnAttachments();
      return;
    }
    stopStreaming();
    onRunIdChange?.(null);
    setIsStreaming(true);
    const resetLedger = baseLedger();
    setLedger(resetLedger);
    onLedgerChange?.(resetLedger);
    seenEventsRef.current = new Set();
    lastEventIdRef.current = null;
    runSummaryLoadedRef.current = null;
    const intentResult = localIntentResult;

    try {
      const preparedRun = await prepareLauncherRunExecution({
        turnInput,
        effectiveInput,
        routeIntent,
        eiahMode: turnEiahMode,
        isEiahHelpCenter,
        agentProfile: turnAgentProfile,
        requiresConfirmation: Boolean(conversation.policy?.requiresConfirmation),
        planHint: launcherContext?.planHint ?? null,
        agentFallback: !activeAgentId,
      });

      const response = await conversation.executeWithPolicy(resolvedAgentId, {
        agent: resolvedAgentId,
        prompt: preparedRun.prompt,
        workspaceId: effectiveWorkspaceId,
        metadata: preparedRun.metadata,
      });
      const created = response.data;
      if (!sameCredential(creationCredential, credentialOf(getSession()))) {
        // A sessão mudou durante a criação: a run pertence à credencial anterior. Não é acompanhada nem atribuída à sessão nova, e nada é
        // cancelado com a credencial do contexto novo (descarte local; a run segue no servidor).
        if (!runTrackingRef.current) setIsStreaming(false);
        return;
      }
      if (!turnIsCurrent()) {
        // Mesma credencial, mas a conversa ou o agente mudou durante a criação: não acompanha; o cancelamento é pedido e o resultado real é dito
        // só se o contexto atual ainda for o mesmo de quando o pedido saiu (escopo e credencial, não só a geração).
        if (!runTrackingRef.current) setIsStreaming(false);
        const requestScope = pendingWork.tracker.scope();
        const requestCredential = credentialOf(getSession());
        void requestRunCancel(created.id).then((outcome) => {
          const text = describeAbandonResult(outcome === "sent" ? "cancel_accepted" : outcome === "already_finished" ? "cancel_already_finished" : "cancel_failed");
          if (text && pendingWork.tracker.scope() === requestScope && sameCredential(requestCredential, credentialOf(getSession()))) {
            pushMessage({ id: `assistant-abandoned-run-${created.id}`, role: "assistant", content: text, status: "done" });
          }
        });
        return;
      }
      setRunId(created.id);
      onRunIdChange?.(created.id);
      runPromptRef.current[created.id] = turnInput;
      runIntentRef.current[created.id] = intentResult;
      runPresentationRef.current[created.id] = createLauncherExecutionSnapshot({
        agentProfile: turnAgentProfile,
        routeIntent,
        eiahMode: turnEiahMode,
        confidence: intentResult.confidence,
        runId: created.id,
        sourceInput: effectiveInput,
        phase: "run_created",
        isHelpCenterMode: isUnifiedEiahMode,
        proposalMode,
        attachmentIntake,
        usedReplyInputs: [...usedQuickReplyKeys],
      });
      pushMessage({
        id: `system-${created.id}`,
        role: "system",
        content: `Run criada: ${created.id}. Aguardando eventos...`,
      });
      beginTracking(created.id, creationCredential);
      await startSse(created.id);
      clearTurnAttachments();
    } catch (error) {
      // Erro de um turno cujo contexto já mudou não vira mensagem no contexto novo nem derruba o acompanhamento dele.
      if (!turnIsCurrent() || !sameCredential(creationCredential, credentialOf(getSession()))) {
        if (!runTrackingRef.current) setIsStreaming(false);
        return;
      }
      stopStreaming();
      updateSseStatus("error");
      const message = formatLauncherError(error);
      pushMessage({
        id: `assistant-error-${Date.now()}`,
        role: "assistant",
        content: message,
        status: "done",
        presentationSnapshot: createLauncherExecutionSnapshot({
          agentProfile: turnAgentProfile,
          routeIntent,
          eiahMode: turnEiahMode,
          confidence: intentResult.confidence,
          sourceInput: effectiveInput,
          phase: "run_error",
          isHelpCenterMode: isUnifiedEiahMode,
          proposalMode,
          attachmentIntake,
          usedReplyInputs: [...usedQuickReplyKeys],
        }),
      });
      clearTurnAttachments();
    }
  };

  // Envio de mensagem, quick reply e ação de cartão passam todos por aqui. A ponte de espera é solta em qualquer saída do turno.
  const handleSend = async (receptionSelection?: LauncherReceptionSelection) => {
    if (!receptionSelection && receptionDispatchRef.current?.busy) return;
    let dispatch: NonNullable<typeof receptionDispatchRef.current> | null = null;
    if (receptionSelection) {
      const key = `${threadKey}:${receptionReset?.key === threadKey ? receptionReset.counter : 0}`;
      if (receptionDispatchRef.current?.key !== key) receptionDispatchRef.current = { key, busy: false };
      dispatch = receptionDispatchRef.current;
      if (!dispatch || dispatch.busy || showWaiting || isStreaming) return;
      dispatch.busy = true;
      setReceptionSending(true);
    }
    const handover = { release: () => {} };
    const dispatchScope = pendingWork.tracker.scope();
    try {
      await sendTurn(handover, receptionSelection);
    } catch (error) {
      if (!receptionSelection) throw error;
      if (pendingWork.tracker.scope() === dispatchScope) {
        await pushAssistantMessageWithTyping({ idPrefix: "assistant-guidance-error",
          ...resolveLauncherConversationOptionFailure(), isCurrent: () => pendingWork.tracker.scope() === dispatchScope });
      }
    } finally {
      handover.release();
      if (dispatch) { dispatch.busy = false; if (receptionDispatchRef.current === dispatch) setReceptionSending(false); }
    }
  };

  useEffect(() => {
    if (!autoSendInput || input !== autoSendInput || isStreaming) return;
    setAutoSendInput(null);
    void handleSend();
    // handleSend lê o input já atualizado; só dispara quando o texto do botão chegou na caixa.
  }, [autoSendInput, input, isStreaming]);

  const handleApprove = async () => {
    if (!runId) return;
    try {
      const response = await pendingWork.tracker.track(() => apiApproveRun(runId, { parentRunId: runId }));
      conversation.markApproved();
      pushMessage({
        id: `system-approve-${runId}`,
        role: "system",
        content: "✅ Ação aprovada. O sistema está finalizando a execução e registrando no Ledger.",
        status: "done",
      });
      setEvidenceEvent(response.event ?? null);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Falha ao registrar aprovacao.";
      pushMessage({ id: `system-approve-error-${Date.now()}`, role: "system", content: message, status: "done" });
    }
  };

  const handleAdoptRec = async (targetRunId: string, rec: ExtractedRec) => {
    if (!targetRunId) {
      setCopyToast("Run ID nao encontrado.");
      return;
    }
    try {
      await pendingWork.tracker.track(() => apiAdoptRecommendation(targetRunId, {
        key: rec.key,
        tatica: rec.tatica,
        adopted: true,
      }));
      setCopyToast("Recomendacao marcada como adotada.");
    } catch {
      setCopyToast("Falha ao marcar recomendacao.");
    }
  };

  const handleFinalizeConversation = async () => {
    if (!runId || conversationFinalizing) return;
    setConversationFinalizing(true);
    try {
      const transcript = messages
        .filter((msg) => msg.role === "user" || msg.role === "assistant")
        .map((msg) => {
          if (msg.role === "assistant") {
            const extracted = extractDocAndRecs(msg.content);
            return `Assistente: ${extracted.docMarkdown || msg.content}`;
          }
          return `Usuario: ${msg.content}`;
        })
        .join("\n\n");
      const runIds = Array.from(
        new Set(
          messages
            .map((msg) => extractDocAndRecs(msg.content).runId)
            .filter((id) => Boolean(id))
        )
      ) as string[];
      await apiFinalizeConversation(runId, {
        document: transcript,
        runIds: runIds.length > 0 ? runIds : [runId],
        policySnapshot: {
          intent: conversation.intent,
          policy: conversation.policy,
        },
      });
      setCopyToast("Documento de conversa gerado no relatorio.");
    } catch {
      setCopyToast("Falha ao gerar documento.");
    } finally {
      setConversationFinalizing(false);
    }
  };

  const handleNewConversation = () => {
    // Run em andamento da conversa que está sendo deixada: o cancelamento é pedido e o resultado REAL (aceito, falha, já terminada) é dito na conversa nova.
    const abandoning = abandonTracking();
    conversationGenerationRef.current += 1;
    const resetScope = pendingWork.tracker.scope();
    const resetCredential = credentialOf(getSession());
    imobPersistence.startNew();
    stopStreaming();
    setMessages([]);
    setRunId(null);
    onRunIdChange?.(null);
    const resetLedger = baseLedger();
    setLedger(resetLedger);
    onLedgerChange?.(resetLedger);
    setEvidenceEvent(null);
    setCopyToast("Nova conversa iniciada.");
    seenEventsRef.current = new Set();
    lastEventIdRef.current = null;
    runSummaryLoadedRef.current = null;
    runPromptRef.current = {};
    runIntentRef.current = {};
    runPresentationRef.current = {};
    runGuardrailRef.current = {};
    setLastRouteIntent(null);
    clearAttachmentComposer();
    setAttachmentDocumentType("contract");
    setAttachmentAnalysisMode("full_review");
    if (typeof window !== "undefined") {
      if (hydratedHistory?.key === threadKey && hydratedHistory.writable) {
        try { window.sessionStorage.removeItem(threadKey); } catch { /* Do not clear other histories. */ }
      }
    }
    setReceptionReset((previous) => ({ key: threadKey, counter: (previous?.counter ?? 0) + 1 }));
    // Mensagens de papel "system" não aparecem na conversa (só a identidade): o aviso é do assistente para ser visto. Só entra se o contexto
    // (escopo e credencial) ainda for o da conversa nova quando a API responder.
    void abandoning.then((result) => {
      const text = result ? describeAbandonResult(result) : null;
      if (text && pendingWork.tracker.scope() === resetScope && sameCredential(resetCredential, credentialOf(getSession()))) {
        pushMessage({ id: `assistant-abandoned-run-${Date.now()}`, role: "assistant", content: text, status: "done" });
      }
    });
  };

  const loadGovernanceReport = async () => {
    setGovernanceLoading(true);
    setGovernanceError(null);
    try {
      const response = await apiGetGovernanceReport({ limit: 200 });
      setGovernanceItems(response.items ?? []);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Falha ao carregar relatorio.";
      setGovernanceError(message);
    } finally {
      setGovernanceLoading(false);
    }
  };

  const openGovernanceReport = async () => {
    setShowGovernanceReport(true);
    if (governanceItems.length > 0 || governanceLoading) return;
    await loadGovernanceReport();
  };

  const buildSupportCopy = (items: GovernanceItem[]) => {
    const lines = [
      session.userId ? `User: ${session.userId}` : "User: n/a",
      session.tenantId ? `Tenant: ${session.tenantId}` : "Tenant: n/a",
      effectiveWorkspaceId ? `Workspace: ${effectiveWorkspaceId}` : "Workspace: n/a",
      "",
      "Adotadas:",
    ];
    items
      .filter((item) => item.type === "run.recommendation.adopted")
      .forEach((item) => {
        const title = item.payload.tatica ?? item.payload.key ?? "Recomendacao";
        const hash = item.ledgerHash ? `0x${item.ledgerHash}` : "0x?";
        lines.push(`- ${title} | run=${item.runId} | hash=${hash} | ${item.createdAt}`);
      });
    lines.push("", "Aprovadas:");
    items
      .filter((item) => item.type === "run.approved")
      .forEach((item) => {
        const hash = item.ledgerHash ? `0x${item.ledgerHash}` : "0x?";
        lines.push(`- Execucao aprovada | run=${item.runId} | hash=${hash} | ${item.createdAt}`);
      });
    lines.push("", "Conversas:");
    items
      .filter((item) => item.type === "conversation.finalized")
      .forEach((item) => {
        const hash = item.ledgerHash ? `0x${item.ledgerHash}` : "0x?";
        lines.push(`- Documento de conversa | run=${item.runId} | hash=${hash} | ${item.createdAt}`);
      });
    return lines.join("\n");
  };

  const exportGovernanceReport = (items: GovernanceItem[]) => {
    const createdAt = new Date().toLocaleString("pt-BR");
    const adopted = items.filter((item) => item.type === "run.recommendation.adopted");
    const approved = items.filter((item) => item.type === "run.approved");
    const conversations = items.filter((item) => item.type === "conversation.finalized");
    const rows = (list: GovernanceItem[]) =>
      list
        .map((item) => {
          const title = item.payload.tatica ?? item.payload.key ?? "Recomendacao";
          const hash = item.ledgerHash ? `0x${item.ledgerHash}` : "0x?";
          return `<tr><td>${title}</td><td>${item.runId}</td><td>${item.agent ?? "-"}</td><td>${hash}</td><td>${item.createdAt}</td></tr>`;
        })
        .join("");

    const html = `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8"/>
  <title>Relatorio de Governanca</title>
  <style>
    body { font-family: Arial, sans-serif; padding: 24px; color: #0f172a; }
    h1 { margin: 0 0 8px; }
    h2 { margin: 24px 0 8px; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th, td { border: 1px solid #e2e8f0; padding: 8px; text-align: left; }
    th { background: #f8fafc; }
    .meta { font-size: 12px; color: #475569; margin-bottom: 16px; }
  </style>
</head>
<body>
  <h1>Relatorio de Governanca</h1>
  <div class="meta">Gerado em ${createdAt}</div>
  <div class="meta">User: ${session.userId ?? "n/a"} | Tenant: ${session.tenantId ?? "n/a"} | Workspace: ${effectiveWorkspaceId ?? "n/a"}</div>
  <h2>Recomendacoes adotadas (${adopted.length})</h2>
  <table>
    <thead><tr><th>Recomendacao</th><th>Run</th><th>Agente</th><th>Ledger Hash</th><th>Data</th></tr></thead>
    <tbody>${rows(adopted)}</tbody>
  </table>
  <h2>Aprovacoes (${approved.length})</h2>
  <table>
    <thead><tr><th>Acao</th><th>Run</th><th>Agente</th><th>Ledger Hash</th><th>Data</th></tr></thead>
    <tbody>${rows(approved)}</tbody>
  </table>
  <h2>Conversas (${conversations.length})</h2>
  <table>
    <thead><tr><th>Documento</th><th>Run</th><th>Agente</th><th>Ledger Hash</th><th>Data</th></tr></thead>
    <tbody>${rows(conversations)}</tbody>
  </table>
</body>
</html>`;

    const reportWindow = window.open("", "_blank");
    if (!reportWindow) {
      setCopyToast("Nao foi possivel abrir o relatorio.");
      return;
    }
    reportWindow.document.write(html);
    reportWindow.document.close();
    reportWindow.focus();
    reportWindow.print();
  };

  useEffect(() => {
    onPolicyChange?.({
      intent: conversation.intent,
      policy: conversation.policy,
      status: conversation.status,
    });
  }, [conversation.intent, conversation.policy, conversation.status, onPolicyChange]);

  useEffect(() => {
    return () => {
      stopStreaming();
    };
  }, []);

  const adoptedItems = governanceItems.filter((item) => item.type === "run.recommendation.adopted");
  const approvedItems = governanceItems.filter((item) => item.type === "run.approved");
  const conversationItems = governanceItems.filter((item) => item.type === "conversation.finalized");
  const activeAgentTitle = selectedAgentLabel ?? activeAgent?.title ?? "Curator";
  const activeEiahMode = resolveLauncherEiahUnifiedMode({
    isUnifiedEiah: isUnifiedEiahMode,
    launcherTopic: launcherContext?.topic,
    routeIntent: lastRouteIntent,
  });
  const activeAgentProfile = resolveLauncherAgentProfile({
    selectedAgent: selectedCatalogAgent,
    eiahMode: activeEiahMode,
  });
  const attachmentIntake = useMemo(
    () => resolveAttachmentIntake(activeAgentProfile),
    [activeAgentProfile]
  );
  const usedQuickReplyKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const message of messages) {
      if (message.role !== "user") continue;
      keys.add(normalizeIntentText(message.content));
    }
    return keys;
  }, [messages]);

  useEffect(() => {
    if (!proposalMode) return;
    const storageKey = `eiah:proposal-mode-greeted:${threadKey}`;
    if (typeof window !== "undefined") {
      const storage = window.sessionStorage;
      if (storage.getItem(storageKey) === "1") return;
      storage.setItem(storageKey, "1");
    }
    pushMessage({
      id: `assistant-proposal-mode-${Date.now()}`,
      role: "assistant",
      content:
        "Estou em modo atendimento de proposta. Posso te recomendar o melhor plano e estimar valor mensal. Para começar, me diga: quantos usuários e quantos runs/mês você estima?",
      status: "done",
      presentationSnapshot: createLauncherPresentationSnapshot({
        selectedAgent: selectedCatalogAgent,
        routeIntent: "proposal",
        eiahMode: activeEiahMode,
        confidence: 0.85,
        renderVariant: "proposal",
        proposalDomain: "saas",
        conversationStage: "proposal_collecting_usage",
        isHelpCenterMode: isUnifiedEiahMode,
        proposalMode,
        attachmentIntake,
        usedReplyInputs: [...usedQuickReplyKeys],
      }),
    });
  }, [activeEiahMode, attachmentIntake, isUnifiedEiahMode, proposalMode, selectedCatalogAgent, threadKey, usedQuickReplyKeys]);

  // Route hints are transported to the engine. Only its backend-evaluated result is rendered;
  // no user message is fabricated and no activation/operational request is submitted here.
  useEffect(() => {
    let active = true;
    const generation = conversationGenerationRef.current;
    const requestGeneration = ++navigationRequestGenerationRef.current;
    const initialSession = getSession();
    const isCurrent = () => {
      const current = getSession();
      return active && generation === conversationGenerationRef.current
        && requestGeneration === navigationRequestGenerationRef.current
        && current.token === initialSession.token && current.userId === initialSession.userId
        && current.tenantId === initialSession.tenantId && current.workspaceId === initialSession.workspaceId;
    };
    // History hydration runs first; the entry stays in the existing conversation key.
    const timer = window.setTimeout(() => {
      void (async () => {
        if (!isCurrent()) return;
        // A avaliação de entrada (inclui o handoff) também é espera real do Front Door: usa o mesmo estado compartilhado.
        const resolved = await pendingWork.tracker.track(async () => {
          const decision = await resolveLauncherNavigationDecision({
            domainHint: launcherContext?.domainHint,
            entryHint: launcherContext?.entryHint,
            isUnifiedEiah: isUnifiedEiahMode,
            continuation: { threadState: imobFrontDoor.getConversationState(), consume: imobFrontDoor.consumeOperationalTurn },
          });
          return enrichLauncherDecisionWithVerticalHandoff(decision, undefined, undefined, undefined, isCurrent);
        });
        if (!isCurrent() || !resolved?.content) return;
        const snapshot = attachPreDuimpCardToSnapshot(attachVerticalHandoffToSnapshot(createLauncherPresentationSnapshot({
          selectedAgent: selectedCatalogAgent, routeIntent: resolved.presentationRouteIntent,
          eiahMode: resolved.eiahMode, renderVariant: resolved.renderVariant,
          resolvedQuickReplies: resolved.resolvedQuickReplies,
          isHelpCenterMode: isUnifiedEiahMode, proposalMode, attachmentIntake,
        }), resolved), resolved);
        pushMessage({ id: `assistant-vertical-entry-${Date.now()}`, role: "assistant", content: resolved.content,
          status: "done", presentationSnapshot: snapshot });
      })();
    }, 0);
    return () => { active = false; window.clearTimeout(timer); };
  }, [threadKey, launcherContext?.domainHint, launcherContext?.entryHint, isUnifiedEiahMode, activeAgentId, session.token, session.userId]);

  // ADR-011 §2.4: avisos da liberação EIAH chegam como mensagem na conversa, uma vez por conversa.
  useEffect(() => {
    if (!isUnifiedEiahMode || proposalMode) return;
    let active = true;
    void fetchVerticalAccessNotices().then((notices) => {
      if (!active || notices.length === 0) return;
      setMessages((prev) => {
        const presentation = describeUnshownNotices(
          notices,
          noticeIdsShownInConversation(prev.map((message) => message.presentationSnapshot)),
        );
        if (!presentation) return prev;
        return [
          ...prev,
          {
            id: `assistant-vertical-access-notice-${Date.now()}`,
            role: "assistant",
            content: presentation.content,
            status: "done",
            presentationSnapshot: attachVerticalAccessNoticeToSnapshot(
              createLauncherPresentationSnapshot({
                selectedAgent: selectedCatalogAgent,
                routeIntent: "help",
                eiahMode: "help",
                confidence: 0.9,
                renderVariant: "simple_help",
                resolvedQuickReplies: presentation.quickReplies,
                isHelpCenterMode: isUnifiedEiahMode,
                proposalMode,
                attachmentIntake,
              }),
              presentation.notice,
            ),
          },
        ];
      });
    });
    return () => {
      active = false;
    };
    // Só ao abrir a conversa (ou trocar de conversa); a lista de mensagens não reabre avisos.
  }, [threadKey, isUnifiedEiahMode, proposalMode]);

  // FD-CHAT-ONLY-001: pendências de decisão humana (J17) chegam como mensagem da conversa, uma vez por conversa, só a quem tem algo a ver.
  useEffect(() => {
    if (!isUnifiedEiahMode || proposalMode) return;
    let active = true;
    void fetchLogisticaPendingNotice().then((notice) => {
      if (!active || !notice) return;
      setMessages((prev) => {
        if (hasLogisticaPendingMessage(prev.map((message) => message.presentationSnapshot))) return prev;
        return [
          ...prev,
          {
            id: `assistant-logistica-pending-${Date.now()}`,
            role: "assistant",
            content: notice.content,
            status: "done",
            presentationSnapshot: attachLogisticaPendingToSnapshot(
              createLauncherPresentationSnapshot({
                selectedAgent: selectedCatalogAgent,
                routeIntent: "help",
                eiahMode: "help",
                confidence: 0.9,
                renderVariant: "simple_help",
                resolvedQuickReplies: [],
                isHelpCenterMode: isUnifiedEiahMode,
                proposalMode,
                attachmentIntake,
              }),
            ),
          },
        ];
      });
    });
    return () => { active = false; };
    // Só ao abrir a conversa (ou trocar de conversa), como os avisos da liberação.
  }, [threadKey, isUnifiedEiahMode, proposalMode]);

  const lastUserMessage = useMemo(
    () => [...messages].reverse().find((message) => message.role === "user")?.content ?? null,
    [messages]
  );
  const lastAssistantMessage = useMemo(
    () => [...messages].reverse().find((message) => message.role === "assistant")?.content ?? null,
    [messages]
  );
  const lastAssistantSnapshot = useMemo(
    () =>
      [...messages]
        .reverse()
        .find((message) => message.role === "assistant" && message.presentationSnapshot)
        ?.presentationSnapshot ?? null,
    [messages]
  );

  const quickReplies = useMemo(() => {
    return resolveSnapshotQuickReplies(lastAssistantSnapshot).filter(
      (reply) => !usedQuickReplyKeys.has(normalizeIntentText(reply))
    );
  }, [
    lastAssistantSnapshot,
    usedQuickReplyKeys,
  ]);
  const markdownComponents = useMemo(
    () => ({
      a: ({ href, children, ...props }: React.ComponentPropsWithoutRef<"a">) => {
        const resolvedHref = typeof href === "string" ? href : "";
        const className = "font-medium text-accent underline underline-offset-4 hover:text-accent/80";

        if (resolvedHref.startsWith("/")) {
          return (
            <Link to={resolvedHref} className={className}>
              {children}
            </Link>
          );
        }

        return (
          <a {...props} href={resolvedHref} target="_blank" rel="noreferrer" className={className}>
            {children}
          </a>
        );
      },
    }),
    []
  );
  const inputPlaceholder = useMemo(() => {
    const snapshotPlaceholder = resolveSnapshotInputPlaceholder(lastAssistantSnapshot);
    if (snapshotPlaceholder) {
      return snapshotPlaceholder;
    }
    return buildInputPlaceholderForContext({
      routeIntent: lastRouteIntent ?? "help",
      input: lastUserMessage,
    });
  }, [lastAssistantSnapshot, lastRouteIntent, lastUserMessage]);
  const attachmentHelpText =
    lastAssistantSnapshot?.attachmentHelpText?.trim() || attachmentIntake.helpText || "";
  const attachmentPrimaryActionLabel =
    lastAssistantSnapshot?.attachmentPrimaryActionLabel?.trim() || attachmentIntake.primaryActionLabel || "Anexar arquivo";
  const attachmentSecondaryActionLabel =
    lastAssistantSnapshot?.attachmentSecondaryActionLabel?.trim() || attachmentIntake.secondaryActionLabel || "Colar texto";
  const attachmentAnalysisOptions = attachmentIntake.analysisModes ?? [];
  const attachmentDocumentOptions = attachmentIntake.acceptedKinds ?? [];
  const canSend =
    Boolean(input.trim() || pastedArtifactText.trim() || selectedAttachment) && !isStreaming && !isUploadingAttachment;
  const mainComposerPlaceholder =
    attachmentIntake.enabled && (selectedAttachment || attachmentMode === "paste_text")
      ? "Descreva o ponto que você quer analisar neste documento"
      : inputPlaceholder;
  const formatLauncherError = useCallback(
    (error: unknown) => {
      if (error instanceof ApiError && error.body && typeof error.body === "object") {
        const payload = error.body as {
          error?: {
            code?: string;
            context?: {
              agentKey?: string;
            };
          };
        };

        if (payload.error?.code === "AGENT_NOT_ENABLED_IN_WORKSPACE") {
          const agentLabel = payload.error.context?.agentKey?.trim() || activeAgentId || "este agente";
          return `O agente ${agentLabel} ainda não está habilitado no workspace ${workspaceDisplayLabel}.`;
        }
      }

      return error instanceof Error ? error.message : "Falha ao iniciar run.";
    },
    [activeAgentId, workspaceDisplayLabel]
  );

  return (
    <section className="front-door-launcher relative flex min-w-0 flex-col rounded-3xl border border-white/10 bg-surface/70 p-2 sm:p-3">
      <div className="front-door-workspace relative z-10 flex min-h-0 flex-1 flex-col gap-2 lg:flex-row lg:gap-3">
        <FrontDoorSidebar
          heading={<FrontDoorSessionHeader activeDomain={session.activeDomain}>{null}</FrontDoorSessionHeader>}
          actions={<button type="button" data-sidebar-navigation="true" onClick={handleNewConversation}>Nova conversa</button>}
          sequence={<FrontDoorConversationSequence messages={messages} onNavigate={(messageId) => {
            const target = Array.from(scrollRef.current?.querySelectorAll<HTMLElement>("[data-message-id]") ?? []).find((element) => element.dataset.messageId === messageId);
            if (target && scrollRef.current) {
              scrollRef.current.scrollTo({ top: target.getBoundingClientRect().top - scrollRef.current.getBoundingClientRect().top + scrollRef.current.scrollTop, behavior: "smooth" });
              target.focus({ preventScroll: true });
            }
          }} />}
          status={
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              {copyToast ? (
                <div className="rounded-full border border-emerald-400/30 bg-emerald-400/10 px-3 py-1 text-[10px] uppercase tracking-[0.25em] text-emerald-200">
                  {copyToast}
                </div>
              ) : null}
              {runId || activeRunFinance || estimatedRunCostCents != null || workspaceBillingContext ? (
                <ContextualCostPanel
                  compact
                  run={{
                    runId,
                    actualCostCents: activeRunFinance?.amountCents ?? null,
                    estimatedCostCents: activeRunFinance?.estimatedAmountCents ?? estimatedRunCostCents ?? null,
                    tokens: activeRunFinance?.tokens ?? null,
                    issueLabel: activeRunFinance?.issueLabel ?? null,
                    hasGap: activeRunFinance?.hasGap ?? false,
                  }}
                  workspace={workspaceBillingContext}
                />
              ) : null}
            </div>
          }
          controls={<>
            {headerControls}
            {onPlaybookClick ? (
              <button
                type="button"
                onClick={onPlaybookClick}
                className="inline-flex h-10 items-center justify-center rounded-xl border border-white/10 bg-surface-strong/70 px-4 text-xs font-semibold uppercase tracking-[0.2em] text-foreground shadow-lg shadow-black/20 transition hover:border-accent/40"
              >
                Playbook
              </button>
            ) : null}
          </>}
        >
          {showImobSurface ? (
            <ImobActionMenuBar
              layout="sidebar"
              embedded
              menus={IMOB_ACTION_MENUS}
              onSelect={(item) => (item.kind === "front_door" ? (setInput(item.prompt), setAutoSendInput(item.prompt)) : imobFrontDoor.structuredForms.handleActionMenuSelect(item))}
            />
          ) : null}
        </FrontDoorSidebar>
        <div className="front-door-workspace-main flex min-h-0 min-w-0 flex-1 flex-col gap-2">
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <div
              ref={scrollRef}
              data-testid="launcher-conversation-surface"
              role="region"
              aria-label="Conversa"
              onScroll={(event) => {
                const viewport = event.currentTarget;
                followConversationEnd.current = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= 48;
                if (followConversationEnd.current) readerLeftEnd.current = false;
              }}
              onWheel={(event) => {
                if (event.deltaY < 0) { followConversationEnd.current = false; readerLeftEnd.current = true; }
              }}
              onTouchMove={() => { followConversationEnd.current = false; readerLeftEnd.current = true; }}
              onKeyDown={(event) => {
                if (["ArrowUp", "PageUp", "Home"].includes(event.key)) { followConversationEnd.current = false; readerLeftEnd.current = true; }
              }}
              tabIndex={0}
              className="no-scrollbar min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain rounded-xl p-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent sm:p-2"
            >
              <div className="front-door-reading-column space-y-4">
                {messages
                  .filter(
                    (message) =>
                      message.role !== "system" || message.id.startsWith("system-identity")
                  )
                  .map((message) => {
                    if (message.role === "assistant") {
                      return (
                        <div
                          key={message.id}
                          data-message-id={message.id}
                          tabIndex={-1}
                          className="flex w-full min-w-0 max-w-full animate-in flex-col gap-3 fade-in slide-in-from-bottom-2"
                        >
                          <div className="min-w-0 px-2 py-1 sm:px-3">
                            {message.imobStructured ? (
                              <ImobFrontDoorPart
                                message={message.imobStructured}
                                frontDoor={imobFrontDoor}
                                isLast={message.id === messages[messages.length - 1]?.id}
                              />
                            ) : (() => {
                              const { recs, docMarkdown, technicalRaw, runId: extractedRunId } =
                                extractDocAndRecs(message.content);
                              const displayRunId = extractedRunId || message.runId || "";
                              const messageRunFinance = message.runId ? runFinanceByRunId[message.runId] ?? null : null;
                              const messageSnapshot = message.presentationSnapshot;
                              const receptionPresentation = resolveLauncherConversationOptions({
                                messageId: message.id, content: message.content, snapshot: messageSnapshot, activeAgentId,
                                activeDomain: session.activeDomain, proposalMode,
                                authenticated: Boolean(session.token && historyOwner.userId),
                                accessContext: launcherAccessContext,
                              });
                              const messageQuickReplies =
                                messageSnapshot?.quickReplies && messageSnapshot.quickReplies.length > 0
                                  ? messageSnapshot.quickReplies
                                  : [];

                              return (
                                <div className="flex w-full flex-col gap-4 overflow-hidden">
                                  {recs.length > 0 ? (
                                    <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                                      {recs.map((rec, i) => (
                                        <button
                                          key={i}
                                          onClick={() => handleAdoptRec(displayRunId, rec)}
                                          className="flex min-h-[44px] flex-col p-3 text-left text-accent transition hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
                                        >
                                          <span className="text-[9px] font-bold uppercase tracking-tighter text-accent">
                                            Sugerido
                                          </span>
                                          <span className="line-clamp-2 text-sm font-semibold text-foreground">
                                            {rec.tatica ?? rec.key ?? "Recomendacao"}
                                          </span>
                                        </button>
                                      ))}
                                    </div>
                                  ) : null}

                                  <div className="prose prose-invert prose-sm max-w-full break-words leading-relaxed prose-pre:border-0 prose-pre:bg-transparent">
                                    <ReactMarkdown components={markdownComponents}>
                                      {(() => {
                                        return buildRenderableAssistantMarkdown({
                                          messageContent: message.content,
                                          docMarkdown: docMarkdown ?? "",
                                          technicalRaw,
                                          recs,
                                          isHelpCenterMode,
                                          agentProfile: activeAgentProfile,
                                          routeIntent: resolveSnapshotCompatibleRouteIntent(messageSnapshot),
                                          intentResult: {
                                            intent: conversation.intentResult.intent,
                                            confidence:
                                              typeof messageSnapshot?.confidencePercent === "number"
                                                ? messageSnapshot.confidencePercent / 100
                                                : conversation.intentResult.confidence,
                                            fallbackReason: conversation.intentResult.fallbackReason,
                                          },
                                          runId: displayRunId || runId,
                                          presentationSnapshot: messageSnapshot,
                                        });
                                      })()}
                                    </ReactMarkdown>
                                  </div>

                                  {messageSnapshot?.verticalHandoff ? (
                                    <ChatVerticalHandoffCard result={messageSnapshot.verticalHandoff} />
                                  ) : null}

                                  {/* M4: preparação de Logística & Comex dentro da conversa (acesso decidido pelo servidor). */}
                                  {messageSnapshot?.logisticaJourney && message.id === lastLogisticaJourneyMessageId ? (
                                    <LogisticaConversationJourney serverCase={messageSnapshot.logisticaCase ?? null} />
                                  ) : null}

                                  {/* FD-PREDUIMP-001: Pré-DUIMP (modo shadow) NA conversa; o acesso é decidido pelo servidor no cartão. */}
                                  {messageSnapshot?.preDuimpCard && message.id === lastPreDuimpMessageId ? (
                                    <PreDuimpConversationCard />
                                  ) : null}

                                  {/* FD-SINGLE-ENTRY-001: gestão do IMOB NA conversa; os dados e as ações são autorizados pela API do IMOB. */}
                                  {messageSnapshot?.imobManagementCard && message.id === lastImobManagementMessageId ? (
                                    <ImobManagementConversationCard />
                                  ) : null}

                                  {/* FD-IMOB-PERSISTENCE-001: histórico persistido do IMOB NA conversa; a API autoriza. */}
                                  {messageSnapshot?.imobHistoryCard && message.id === lastImobHistoryMessageId ? (
                                    <ImobHistoryConversationCard persistence={imobPersistence} />
                                  ) : null}

                                  {/* J17: pendências de decisão humana NA conversa (acesso e elegibilidade decididos pelo servidor). */}
                                  {messageSnapshot?.logisticaPendingDecisions && message.id === lastLogisticaPendingMessageId ? (
                                    <LogisticaPendingDecisionsPanel />
                                  ) : null}

                                  {/* ADR-011 §2.3: fila de liberações com botões por pedido, só na última mensagem. */}
                                  {messageSnapshot?.verticalApprovalChat && message.id === messages[messages.length - 1]?.id ? (
                                    <VerticalApprovalChatCard
                                      snapshot={messageSnapshot.verticalApprovalChat}
                                      onReply={sendReplyNow}
                                      disabled={isStreaming}
                                    />
                                  ) : null}

                                  {/* ADR-011 §2.8: planos, criação da conta e primeira mensalidade simulada, só na última mensagem. */}
                                  {messageSnapshot?.frontDoorBilling && message.id === messages[messages.length - 1]?.id ? (
                                    <ChatActionRowsCard
                                      rows={billingCardRows(messageSnapshot.frontDoorBilling)}
                                      onReply={sendReplyNow}
                                      disabled={isStreaming}
                                      testId="billing"
                                    />
                                  ) : null}

                                  {/* ADR-011 §2.7: cartão "Criar acesso" só na última mensagem; e-mail e link ficam fora do histórico. */}
                                  {messageSnapshot?.frontDoorAccessCard && message.id === messages[messages.length - 1]?.id ? (
                                    <FrontDoorAccessPanel />
                                  ) : null}

                                  {messageRunFinance ? (
                                    <div className="flex flex-wrap gap-2 text-[10px]">
                                      <span className="rounded-full border border-white/10 bg-white/5 px-3 py-1 text-muted-foreground">
                                        Custo: {formatCurrencyCents(messageRunFinance.amountCents)}
                                      </span>
                                      <span className="rounded-full border border-white/10 bg-white/5 px-3 py-1 text-muted-foreground">
                                        Tokens: {new Intl.NumberFormat("pt-BR").format(messageRunFinance.tokens)}
                                      </span>
                                      <span
                                        className={`rounded-full border px-3 py-1 ${
                                          messageRunFinance.hasGap
                                            ? "border-amber-300/30 bg-amber-500/10 text-amber-100"
                                            : "border-emerald-300/30 bg-emerald-500/10 text-emerald-100"
                                        }`}
                                      >
                                        {messageRunFinance.issueLabel}
                                      </span>
                                    </div>
                                  ) : null}

                                  {receptionPresentation ? (
                                    <div className="eiah-reception-options" data-testid="eiah-reception-options" style={{ maxWidth: receptionPresentation.maxWidth }}>
                                      {receptionPresentation.heading ? <span className="text-xs text-muted-foreground">{receptionPresentation.heading}</span> : null}
                                      <div className="grid min-w-0 gap-2">
                                        {receptionPresentation.options.map((option) => (
                                          <button key={option.label} type="button" data-eiah-conversation-option="true" data-eiah-reception-option={message.id === "assistant-eiah-reception-v1" ? "true" : undefined}
                                            data-option-interaction={option.interaction} aria-busy={receptionSending || showWaiting || isStreaming}
                                            disabled={receptionSending || showWaiting || isStreaming}
                                            onClick={() => { if (option.interaction === "fill_composer") setInput(option.label);
                                              else if (messageSnapshot) void handleSend({ messageId: message.id, snapshot: messageSnapshot, label: option.label }); }}>
                                            <span className="min-w-0 flex-1">{option.label}</span>
                                            <span aria-hidden="true" className="shrink-0 text-muted-foreground">›</span>
                                          </button>
                                        ))}
                                      </div>
                                    </div>
                                  ) : messageQuickReplies.length > 0 ? (
                                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                                    <span>Quer aprofundar algo?</span>
                                    <div className="flex flex-wrap gap-2">
                                      {messageQuickReplies.map((reply) => (
                                        <button
                                          key={reply}
                                          type="button"
                                          onClick={() => {
                                            setInput(reply);
                                          }}
                                          className="min-h-[44px] px-3 py-1 text-[10px] uppercase tracking-[0.2em] text-muted-foreground transition hover:text-accent hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
                                        >
                                          {reply}
                                        </button>
                                      ))}
                                    </div>
                                  </div>
                                  ) : null}

                                  {null}
                                </div>
                              );
                            })()}
                          </div>
                        </div>
                      );
                    }

                    return (
                      <div
                        key={message.id}
                        data-message-role={message.role}
                        data-message-id={message.id}
                        tabIndex={-1}
                        className={`max-w-[85%] break-words px-4 py-3 text-sm leading-relaxed ${
                          message.role === "user"
                            ? "ml-auto text-accent"
                            : "mx-auto text-muted-foreground"
                        }`}
                      >
                        <p className="whitespace-pre-line">{message.content}</p>
                        {message.role === "system" && showIdentityDetails ? (
                          <div className="mt-2 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-[11px] uppercase tracking-[0.2em] text-muted-foreground">
                            {session.userId ? `User ID: ${session.userId}` : null}
                            {session.userId && session.tenantId ? " • " : null}
                            {session.tenantId ? `Company ID: ${session.tenantId}` : null}
                          </div>
                        ) : null}
                        {message.status === "streaming" ? (
                          <span className="mt-2 inline-block text-[10px] uppercase tracking-[0.2em] text-accent/70">
                            streaming...
                          </span>
                        ) : null}
                      </div>
                    );
                  })}
                {showWaiting ? (
                  <FrontDoorWaitingIndicator
                    ref={waitingIndicatorRef}
                    {...(trackedRun
                      ? {
                          actions: [
                            ...(cancelAvailable
                              ? [{ label: cancelPhase === "accepted" ? "Cancelamento solicitado" : cancelPhase === "sending" ? "Enviando pedido..." : "Cancelar execução", onClick: () => void handleCancelRun(), disabled: cancelPhase !== "idle" }]
                              : []),
                            { label: "Parar de aguardar", onClick: () => settleLocally("interrupted_locally") },
                          ],
                          note: cancelPhase === "sending" ? "Enviando o pedido de cancelamento ao servidor..." : cancelPhase === "accepted" ? "O servidor aceitou o pedido; aguardando a confirmação do cancelamento." : undefined,
                        }
                      : {})}
                  />
                ) : null}
              </div>
            </div>

          </div>

	          <div className="front-door-composer front-door-reading-column grid shrink-0 grid-cols-[minmax(0,1fr)_44px] items-end gap-2 border-t border-white/10 pt-2">
            <div className="min-w-0 space-y-2">
              {attachmentIntake.enabled ? (
                <div className="rounded-2xl border border-white/10 bg-black/20 p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      ref={attachmentInputRef}
                      type="file"
                      accept={attachmentIntake.acceptedMimeTypes?.join(",")}
                      className="hidden"
                      onChange={(event) => {
                        setSelectedAttachment(event.target.files?.[0] ?? null);
                        setAttachmentMode("upload_file");
                        setPastedArtifactText("");
                        setAttachmentUploadError(null);
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => attachmentInputRef.current?.click()}
                      className="rounded-full border border-white/10 bg-white/5 px-3 py-1 text-[10px] font-semibold uppercase tracking-[0.2em] text-foreground transition hover:border-accent/40"
                    >
                      {attachmentPrimaryActionLabel}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setAttachmentMode("paste_text");
                        setSelectedAttachment(null);
                        if (attachmentInputRef.current) {
                          attachmentInputRef.current.value = "";
                        }
                        setAttachmentUploadError(null);
                      }}
                      className={`rounded-full border px-3 py-1 text-[10px] font-semibold uppercase tracking-[0.2em] transition ${
                        attachmentMode === "paste_text"
                          ? "border-accent/40 bg-accent/15 text-accent"
                          : "border-white/10 bg-white/5 text-foreground"
                      }`}
                    >
                      {attachmentSecondaryActionLabel}
                    </button>
                    {attachmentDocumentOptions.length > 0 ? (
                      <select
                        value={attachmentDocumentType}
                        onChange={(event) => setAttachmentDocumentType(event.target.value)}
                        className="rounded-full border border-white/10 bg-white/5 px-3 py-1 text-[10px] uppercase tracking-[0.16em] text-foreground outline-none"
                      >
                        {attachmentDocumentOptions.map((option) => (
                          <option key={option} value={option}>
                            {formatAttachmentKindLabel(option)}
                          </option>
                        ))}
                      </select>
                    ) : null}
                    {attachmentAnalysisOptions.length > 0 ? (
                      <select
                        value={attachmentAnalysisMode}
                        onChange={(event) => setAttachmentAnalysisMode(event.target.value)}
                        className="rounded-full border border-white/10 bg-white/5 px-3 py-1 text-[10px] uppercase tracking-[0.16em] text-foreground outline-none"
                      >
                        {attachmentAnalysisOptions.map((option) => (
                          <option key={option} value={option}>
                            {formatAttachmentAnalysisLabel(option)}
                          </option>
                        ))}
                      </select>
                    ) : null}
                  </div>
                  {attachmentHelpText ? (
                    <p className="mt-2 text-xs text-muted-foreground">{attachmentHelpText}</p>
                  ) : null}
                  {attachmentUploadError ? <p className="mt-2 text-xs text-red-400">{attachmentUploadError}</p> : null}
                  {selectedAttachment ? (
                    <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-xs text-foreground">
                      <span>{selectedAttachment.name}</span>
                      <span className="text-muted-foreground">
                        {Math.max(1, Math.round(selectedAttachment.size / 1024))} KB
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          clearAttachmentComposer({ resetMode: false });
                        }}
                        className="rounded-full border border-white/10 bg-black/20 px-2 py-0.5 text-[10px] uppercase tracking-[0.16em] text-muted-foreground transition hover:border-accent/40"
                      >
                        Remover
                      </button>
                    </div>
                  ) : null}
                  {attachmentMode === "paste_text" ? (
                    <textarea
                      value={pastedArtifactText}
                      onChange={(event) => setPastedArtifactText(event.target.value)}
                      placeholder="Cole aqui a cláusula, o trecho do contrato ou o texto que você quer analisar"
                      className="mt-3 min-h-[96px] w-full resize-none rounded-2xl border border-white/10 bg-black/20 px-4 py-3 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-accent/30"
                    />
                  ) : null}
                </div>
              ) : null}
              <textarea
                ref={composerInputRef}
                rows={1}
                value={input}
                onChange={(event) => setInput(event.target.value)}
                placeholder={mainComposerPlaceholder}
                className="min-h-[44px] max-h-[128px] w-full resize-none rounded-2xl border border-white/10 bg-black/20 px-4 py-3 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-accent/40"
              />
            </div>
	            {conversation.policy?.requiresConfirmation && runId ? (
	              <button
                type="button"
                onClick={handleApprove}
                style={{ gridColumn: "1 / -1", gridRow: 2 }}
                data-front-door-primary="true"
                className="min-h-[44px] px-4 py-2.5 text-xs font-semibold uppercase tracking-[0.2em] sm:py-1.5 text-accent transition hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
              >
                Aprovar
              </button>
            ) : null}
	            <button
	              type="button"
	              onClick={() => { void handleSend(); }}
              aria-label={isUploadingAttachment ? "Enviando mensagem" : "Enviar mensagem"}
              title={isUploadingAttachment ? "Enviando mensagem" : "Enviar mensagem"}
              aria-busy={isUploadingAttachment}
              data-front-door-send="true"
              data-front-door-primary="true"
              className="min-h-[44px] px-4 py-2.5 text-xs font-semibold uppercase tracking-[0.2em] sm:py-1.5 text-foreground transition hover:text-accent hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-50"
              disabled={!canSend}
            >
              <svg aria-hidden="true" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 19V5m-6 6 6-6 6 6" />
              </svg>
            </button>
          </div>
        </div>

      </div>

      {showGovernanceReport ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 px-4">
          <div className="w-full max-w-4xl overflow-hidden rounded-3xl border border-white/10 bg-surface/95 shadow-2xl">
            <div className="flex flex-wrap items-start justify-between gap-4 border-b border-white/10 px-6 py-5">
              <div>
                <p className="text-xs font-semibold uppercase tracking-[0.3em] text-accent">Governanca</p>
                <h3 className="mt-2 text-2xl font-semibold text-foreground">Relatorio de Governanca</h3>
                <p className="mt-1 text-xs text-muted-foreground">
                  User: {session.userId ?? "n/a"} • Tenant: {session.tenantId ?? "n/a"} • Workspace: {effectiveWorkspaceId ?? "n/a"}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs uppercase tracking-[0.2em]">
                <button
                  type="button"
                  onClick={() => {
                    const details = buildSupportCopy(governanceItems);
                    navigator.clipboard
                      .writeText(details)
                      .then(() => setCopyToast("IDs completos copiados para suporte."))
                      .catch(() => setCopyToast("Nao foi possivel copiar."));
                  }}
                  className="rounded-full border border-white/10 bg-white/5 px-3 py-1.5 font-semibold text-foreground transition hover:border-accent/40"
                >
                  Copiar para suporte
                </button>
                <button
                  type="button"
                  onClick={() => exportGovernanceReport(governanceItems)}
                  className="rounded-full border border-accent/60 bg-accent/20 px-3 py-1.5 font-semibold text-accent transition hover:border-accent hover:bg-accent/30"
                >
                  Exportar PDF de Auditoria
                </button>
                <button
                  type="button"
                  onClick={() => setShowGovernanceReport(false)}
                  className="rounded-full border border-white/10 bg-white/5 px-3 py-1.5 font-semibold text-foreground transition hover:border-accent/40"
                >
                  Fechar
                </button>
              </div>
            </div>

            <div className="max-h-[70vh] overflow-y-auto px-6 py-6">
              {governanceLoading ? (
                <div className="rounded-2xl border border-white/10 bg-white/5 px-4 py-3 text-sm text-muted-foreground">
                  Carregando relatorio...
                </div>
              ) : governanceError ? (
                <div className="rounded-2xl border border-rose-400/30 bg-rose-400/10 px-4 py-3 text-sm text-rose-200">
                  {governanceError}
                </div>
              ) : (
                <>
                  <div className="grid gap-6 lg:grid-cols-2">
                    <section className="space-y-3">
                      <header className="flex items-center justify-between">
                        <h4 className="text-sm font-semibold text-foreground">Recomendacoes adotadas</h4>
                        <span className="pill text-[11px] text-muted-foreground">{adoptedItems.length}</span>
                      </header>
                      {adoptedItems.length === 0 ? (
                        <div className="rounded-2xl border border-white/10 bg-white/5 px-4 py-3 text-xs text-muted-foreground">
                          Nenhuma recomendacao adotada registrada.
                        </div>
                      ) : (
                        <div className="space-y-3">
                          {adoptedItems.map((item) => {
                            const title = item.payload.tatica ?? item.payload.key ?? "Recomendacao";
                            const hash = item.ledgerHash ? `0x${item.ledgerHash}` : "0x?";
                            return (
                              <article key={item.id} className="rounded-2xl border border-white/10 bg-white/5 p-4 text-xs text-muted-foreground">
                                <p className="text-sm font-semibold text-foreground">{title}</p>
                                <p className="mt-1">Run: {item.runId} • Agente: {item.agent ?? "-"}</p>
                                <p className="mt-1">Ledger Hash: {hash}</p>
                                <p className="mt-1">Timestamp: {item.createdAt}</p>
                              </article>
                            );
                          })}
                        </div>
                      )}
                    </section>

                    <section className="space-y-3">
                      <header className="flex items-center justify-between">
                        <h4 className="text-sm font-semibold text-foreground">Acoes aprovadas</h4>
                        <span className="pill text-[11px] text-muted-foreground">{approvedItems.length}</span>
                      </header>
                      {approvedItems.length === 0 ? (
                        <div className="rounded-2xl border border-white/10 bg-white/5 px-4 py-3 text-xs text-muted-foreground">
                          Nenhuma aprovacao registrada.
                        </div>
                      ) : (
                        <div className="space-y-3">
                          {approvedItems.map((item) => {
                            const hash = item.ledgerHash ? `0x${item.ledgerHash}` : "0x?";
                            return (
                              <article key={item.id} className="rounded-2xl border border-white/10 bg-white/5 p-4 text-xs text-muted-foreground">
                                <p className="text-sm font-semibold text-foreground">Execucao aprovada</p>
                                <p className="mt-1">Run: {item.runId} • Agente: {item.agent ?? "-"}</p>
                                <p className="mt-1">Ledger Hash: {hash}</p>
                                <p className="mt-1">Timestamp: {item.createdAt}</p>
                              </article>
                            );
                          })}
                        </div>
                      )}
                    </section>
                  </div>
                  <section className="mt-6 space-y-3">
                    <header className="flex items-center justify-between">
                      <h4 className="text-sm font-semibold text-foreground">Conversas finalizadas</h4>
                      <span className="pill text-[11px] text-muted-foreground">{conversationItems.length}</span>
                    </header>
                    {conversationItems.length === 0 ? (
                      <div className="rounded-2xl border border-white/10 bg-white/5 px-4 py-3 text-xs text-muted-foreground">
                        Nenhuma conversa finalizada registrada.
                      </div>
                    ) : (
                      <div className="space-y-3">
                        {conversationItems.map((item) => {
                          const hash = item.ledgerHash ? `0x${item.ledgerHash}` : "0x?";
                          const document = item.payload.document ?? "";
                          return (
                            <article
                              key={item.id}
                              className="rounded-2xl border border-white/10 bg-white/5 p-4 text-xs text-muted-foreground"
                            >
                              <p className="text-sm font-semibold text-foreground">Documento de conversa</p>
                              <p className="mt-1">Run: {item.runId} • Agente: {item.agent ?? "-"}</p>
                              <p className="mt-1">Ledger Hash: {hash}</p>
                              <p className="mt-1">Timestamp: {item.createdAt}</p>
                              {document ? (
                                <details className="mt-2">
                                  <summary className="cursor-pointer text-[10px] uppercase tracking-widest text-muted-foreground/60">
                                    Ver documento
                                  </summary>
                                  <pre className="mt-2 whitespace-pre-wrap break-words rounded-lg border border-white/10 bg-black/40 p-3 text-[10px] text-emerald-200/80">
                                    {document}
                                  </pre>
                                </details>
                              ) : null}
                            </article>
                          );
                        })}
                      </div>
                    )}
                  </section>
                </>
              )}
            </div>
          </div>
        </div>
      ) : null}

      {evidenceEvent ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 px-4">
          <div className="w-full max-w-lg rounded-3xl border border-white/10 bg-surface/95 p-6 shadow-2xl">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-xs font-semibold uppercase tracking-[0.3em] text-accent">Evidência</p>
                <h3 className="mt-2 text-xl font-semibold text-foreground">Registro no Ledger</h3>
              </div>
              <button
                type="button"
                onClick={() => setEvidenceEvent(null)}
                className="rounded-full border border-white/10 bg-white/5 px-3 py-1 text-xs font-semibold uppercase tracking-[0.2em] text-foreground transition hover:border-accent/40"
              >
                Fechar
              </button>
            </div>
            <div className="mt-4 space-y-3 text-xs text-muted-foreground">
              <div className="rounded-2xl border border-white/10 bg-black/30 px-3 py-2">
                Evidência ID: {evidenceEvent.id}
              </div>
              <div className="rounded-2xl border border-white/10 bg-black/30 px-3 py-2">
                Evento: {evidenceEvent.type}
              </div>
              <div className="rounded-2xl border border-white/10 bg-black/30 px-3 py-2">
                Timestamp: {new Date(evidenceEvent.createdAt).toLocaleString("pt-BR")}
              </div>
              <p className="text-[11px]">
                Esta evidência comprova que a aprovação humana foi registrada e vinculada ao ledger de auditoria.
              </p>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
