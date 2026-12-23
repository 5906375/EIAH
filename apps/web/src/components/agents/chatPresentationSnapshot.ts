import type { VerticalActivationSnapshot } from "@/components/agents/verticalActivationEngine";
import type { VerticalApprovalChatSnapshot } from "@/components/agents/verticalApprovalChatEngine";
import type { VerticalAccessNoticeSnapshot } from "@/components/agents/verticalAccessNoticeEngine";
import type { FrontDoorBillingSnapshot } from "@/components/agents/frontDoorBillingEngine";
import type { FrontDoorDiscoverySnapshot } from "@/components/agents/frontDoorDiscoveryEngine";
import type { ChatVerticalHandoffResult } from "@/lib/api";
import type { Agent } from "@/lib/api";
import type { ConversationStage, ProposalDomain } from "@/components/agents/proposalTypes";

export const PRESENTATION_SNAPSHOT_VERSION = "v1" as const;

export type MessagePresentationSnapshot = {
  snapshotVersion: typeof PRESENTATION_SNAPSHOT_VERSION;
  compatibilityMode?: "snapshot" | "legacy_conservative";
  quickReplySource?: "backend_payload" | "agent_contract" | "frontend_copy" | "none";
  verticalContext?: "IMOB" | "LEGAL" | "LOGISTICA" | null;
  /** Handoff para vertical na mesma conversa, já avaliado no servidor (chat.vertical_handoff.v2). */
  verticalHandoff?: ChatVerticalHandoffResult | null;
  /** Handoff de Logística permitido: esta mensagem abre a jornada de preparação na conversa (M4). Sinal de apresentação, não de autorização. */
  logisticaJourney?: boolean | null;
  /** FD-CHAT-ONLY-001: mensagem proativa com o cartão de pendências de decisão humana (J17). */
  logisticaPendingDecisions?: boolean | null;
  /** FD-PREDUIMP-001: abre o cartão do Pré-DUIMP (modo shadow) NA conversa. */
  preDuimpCard?: boolean | null;
  /** FD-SINGLE-ENTRY-001: abre o cartão "Gestão IMOB" (aprovações, prioridades, gargalos, funil, casos) NA conversa. */
  imobManagementCard?: boolean | null;
  /** FD-IMOB-PERSISTENCE-001: abre o cartão "Histórico IMOB" (conversas, threads, entrevista) NA conversa. */
  imobHistoryCard?: boolean | null;
  /** Veredito do servidor sobre a referência de caso enviada no handoff de Logística (sem dados do caso). */
  logisticaCase?: { status: "resolved" | "unavailable"; caseRef: string } | null;
  /** Ativação de vertical pela conversa; "proposed" guarda a proposta que aguarda confirmação explícita. */
  verticalActivation?: VerticalActivationSnapshot | null;
  /** Decisão de liberação pelo administrador EIAH na conversa (ADR-011 §2.3); aguarda confirmação explícita. */
  verticalApprovalChat?: VerticalApprovalChatSnapshot | null;
  /** Aviso da liberação EIAH entregue na conversa (ADR-011 §2.4); "pending" até o "Entendi". */
  verticalAccessNotice?: VerticalAccessNoticeSnapshot | null;
  /** Esta mensagem traz o cartão "Criar acesso" (ADR-011 §2.7); o e-mail e o link nunca entram no snapshot. */
  frontDoorAccessCard?: boolean | null;
  /** Cartão de billing antes do pedido de liberação (ADR-011 §2.8); nunca guarda score nem dado de pagamento. */
  frontDoorBilling?: FrontDoorBillingSnapshot | null;
  /** P3.2: estado estruturado da descoberta (perfil validado, origem da interpretação); nunca texto livre do usuário. */
  frontDoorDiscovery?: FrontDoorDiscoverySnapshot | null;
  proposalDomain?: ProposalDomain | null;
  conversationStage?: ConversationStage | null;
  routeIntent:
    | "proposal"
    | "imob"
    | "playbook"
    | "help"
    | "orchestrator"
    | "self_intro"
    | "capabilities_summary"
    | "legal_handoff";
  eiahMode?: "help" | "orchestrator" | "proposal" | null;
  showConfidence: boolean;
  confidencePercent?: number;
  provenanceMode: "none" | "recommended" | "required";
  signals: string[];
  nextDecision?: string;
  quickReplies: string[];
  journeyContext?: {
    frontDoorLabel: string;
    firstStepLabel: string;
  } | null;
  renderVariant: "simple_help" | "self_intro" | "handoff" | "guided_flow" | "proposal";
  responseShape?: Agent["uxContract"] extends { responseShape: infer T } ? T : string;
  maxCognitiveLoad?: Agent["uxContract"] extends { maxCognitiveLoad: infer T } ? T : string;
  inputPlaceholder?: string;
  attachmentEnabled?: boolean;
  attachmentKinds?: string[];
  attachmentIntakeModes?: string[];
  attachmentAnalysisModes?: string[];
  attachmentPrimaryActionLabel?: string;
  attachmentSecondaryActionLabel?: string;
  attachmentHelpText?: string;
  governedRuntime?: {
    domain: "IMOB";
    contractVersion: "imob.crm.governed.v1";
    launcherPolicy: "render_only";
    quickRepliesSource: "backend_payload";
    recommendedActionsSource: "backend_payload";
    agentActivitiesSource: "backend_payload";
  } | null;
  agentSwitchRequest?: {
    targetAgentId: string;
    replayInput?: string;
    switchImmediately?: boolean;
    trigger?: "affirmative";
  } | null;
};

export function isSnapshotV1(value: unknown): value is MessagePresentationSnapshot {
  return Boolean(value) && typeof value === "object" && (value as { snapshotVersion?: string }).snapshotVersion === PRESENTATION_SNAPSHOT_VERSION;
}

export function resolveSnapshotCompatibleRouteIntent(
  snapshot: MessagePresentationSnapshot | null | undefined
): "proposal" | "imob" | "playbook" | "help" | "orchestrator" {
  if (!snapshot) return "help";
  if (
    snapshot.routeIntent === "self_intro" ||
    snapshot.routeIntent === "capabilities_summary" ||
    snapshot.routeIntent === "legal_handoff"
  ) {
    return "help";
  }
  return snapshot.routeIntent;
}

export function resolveSnapshotQuickReplies(
  snapshot: MessagePresentationSnapshot | null | undefined
): string[] {
  if (!isSnapshotV1(snapshot)) return [];
  if (snapshot.compatibilityMode === "legacy_conservative") return [];
  if (snapshot.governedRuntime && !hasGovernedImobSnapshotContract(snapshot)) return [];
  return Array.isArray(snapshot.quickReplies) ? snapshot.quickReplies : [];
}

export function isBackendGovernedImobSnapshot(
  snapshot: MessagePresentationSnapshot | null | undefined
): boolean {
  return Boolean(
    isSnapshotV1(snapshot)
      && snapshot.compatibilityMode === "snapshot"
      && snapshot.routeIntent === "imob"
      && snapshot.governedRuntime?.domain === "IMOB"
      && snapshot.governedRuntime?.contractVersion === "imob.crm.governed.v1"
      && snapshot.governedRuntime?.launcherPolicy === "render_only"
      && snapshot.quickReplySource === "backend_payload",
  );
}

export function hasGovernedImobSnapshotContract(
  snapshot: MessagePresentationSnapshot | null | undefined
): boolean {
  if (!isSnapshotV1(snapshot)) return false;
  if (!snapshot.governedRuntime) return false;
  return Boolean(
    snapshot.compatibilityMode === "snapshot"
      && snapshot.routeIntent === "imob"
      && snapshot.governedRuntime.domain === "IMOB"
      && snapshot.governedRuntime.contractVersion === "imob.crm.governed.v1"
      && snapshot.governedRuntime.launcherPolicy === "render_only"
      && snapshot.governedRuntime.quickRepliesSource === "backend_payload"
      && snapshot.governedRuntime.recommendedActionsSource === "backend_payload"
      && snapshot.governedRuntime.agentActivitiesSource === "backend_payload"
      && snapshot.quickReplySource === "backend_payload"
  );
}

export function resolveSnapshotInputPlaceholder(
  snapshot: MessagePresentationSnapshot | null | undefined
): string | null {
  if (!isSnapshotV1(snapshot)) return null;
  if (typeof snapshot.inputPlaceholder !== "string" || !snapshot.inputPlaceholder.trim()) return null;
  return snapshot.inputPlaceholder;
}
