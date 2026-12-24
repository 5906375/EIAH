/**
 * Ativação do EconomyReceipt v1 (`ECONOMY_RECEIPT_V1_ENABLED`) — alternativa B do PR-02
 * (docs/ops/plano-prs-environment-settlement-pou-2026-07-31.md).
 *
 * O contrato do recibo (`contracts/economy-receipt.v1.baseline.json`) declara `persistedIn: "guardrailLedger"` com chave
 * `economy.receipt.v1:{tenantId}:{workspaceId}:{runId}:{settlementId}` e payload JSON, mas o modelo ativo `GuardrailLedger` NÃO tem
 * `eventKey`, `workspaceId` nem `payload` (tem `actionType`, `criticalHash`, `payloadHash`, `txId`, `signature`…: semântica diferente). Não há
 * lugar compatível para persistir o recibo sem alterar o schema ou adaptar dados a campos semanticamente diferentes, e nenhuma das duas
 * coisas é permitida nesta etapa. Enquanto a persistência estiver incompatível, a funcionalidade NÃO pode ser ativada: a configuração é
 * rejeitada ANTES de qualquer efeito financeiro (liquidação, registro de evento, DDL), e o processamento com a funcionalidade desativada
 * segue intacto.
 */

export const ECONOMY_RECEIPT_V1_ENV_KEY = "ECONOMY_RECEIPT_V1_ENABLED" as const;
export const ECONOMY_RECEIPT_V1_PERSISTENCE_INCOMPATIBLE = "ECONOMY_RECEIPT_V1_PERSISTENCE_INCOMPATIBLE" as const;

export type EconomyReceiptActivationDecision =
  | { enabled: false; blocked: false }
  | { enabled: true; blocked: true; reasonCode: typeof ECONOMY_RECEIPT_V1_PERSISTENCE_INCOMPATIBLE; message: string };

/** Só o valor exato `"true"` ativa (mesma regra do código anterior); qualquer outro valor é "desativado". */
export function resolveEconomyReceiptActivation(env: Readonly<Record<string, string | undefined>>): EconomyReceiptActivationDecision {
  if (env[ECONOMY_RECEIPT_V1_ENV_KEY] !== "true") return { enabled: false, blocked: false };
  return {
    enabled: true,
    blocked: true,
    reasonCode: ECONOMY_RECEIPT_V1_PERSISTENCE_INCOMPATIBLE,
    message:
      "ECONOMY_RECEIPT_V1_ENABLED=true foi rejeitado: o modelo GuardrailLedger ativo não tem eventKey/workspaceId/payload; "
      + "a persistência do EconomyReceipt v1 está incompatível. Desative a variável até a persistência ser definida (PR-02).",
  };
}

export class EconomyReceiptActivationBlockedError extends Error {
  readonly reasonCode = ECONOMY_RECEIPT_V1_PERSISTENCE_INCOMPATIBLE;
  constructor(message: string) {
    super(message);
    this.name = "EconomyReceiptActivationBlockedError";
  }
}

/** Validação de configuração na inicialização: falha fechada (lança) se a ativação estiver pedida. */
export function assertEconomyReceiptActivationCompatible(env: Readonly<Record<string, string | undefined>>): void {
  const decision = resolveEconomyReceiptActivation(env);
  if (decision.blocked) throw new EconomyReceiptActivationBlockedError(decision.message);
}
