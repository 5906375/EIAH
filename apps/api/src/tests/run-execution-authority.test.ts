import assert from "node:assert/strict";
import test from "node:test";
import {
  RUN_APPROVAL_PENDING_TTL_MS,
  RUN_APPROVED_START_TTL_MS,
  RUN_PRIVILEGED_APPROVAL_PERMISSION,
  buildRunExecutionBinding,
  evaluateRunApproval,
  evaluateRunRejection,
  evaluateWorkerExecutionAuthority,
  readExecutionAuthority,
  resolveRunApprovalRequirement,
  runQueueJobId,
  type ExecutionAuthorityRecord,
} from "../services/runExecutionAuthority";
import { inferApprovalStatusFromMetadata } from "../services/runApprovalPolicy";
import {
  approveRun,
  rejectRun,
  sanitizeDecisionReason,
  type ApprovalRunRecord,
  type ApprovalTransaction,
  type ApprovalWorkflowStore,
  type JsonObject,
} from "../services/runApprovalWorkflow";

/**
 * Etapa 1 — autoridade de execução de Runs (OFFLINE). Sem banco, fila, provider ou ferramenta real: a política é pura,
 * o fluxo de aprovação roda contra um store em memória que simula transação (commit/rollback) e falhas injetadas, e o
 * worker é exercitado por injeção de dependências. Efeitos financeiros e blockchain são SINTÉTICOS (só nomes de ação
 * e criticidade); nada é executado.
 */

/** Banco: SOMENTE a URL sintética inalcançável (definida explicitamente; uma URL real herdada reprova a suíte). */
const SYNTHETIC_DATABASE_URL = "postgresql://user:pass@127.0.0.1:1/test";
process.env.DATABASE_URL = SYNTHETIC_DATABASE_URL;
const assertSyntheticDatabase = () => assert.equal(process.env.DATABASE_URL, SYNTHETIC_DATABASE_URL, "DATABASE_URL não sintética: execução recusada");
const T = "tenant-a";
const W = "workspace-a";
const REQUESTER = "user-requester";
const MANAGER = "user-manager";
const OUTSIDER = "user-outsider";
const NOW = new Date("2026-12-22T15:00:00.000Z");

function pendingRun(params: { level?: "user_confirmation" | "privileged"; metadata?: Record<string, unknown>; createdAt?: Date; userId?: string | null } = {}): ApprovalRunRecord {
  const metadata = params.metadata ?? { requiresConfirmation: true };
  const prompt = "analisar custos operacionais (sintético)";
  const authority: ExecutionAuthorityRecord = {
    policyVersion: "run-execution-authority.v1",
    level: params.level ?? "user_confirmation",
    reasons: ["sintético"],
    bindingFingerprint: buildRunExecutionBinding({ tenantId: T, workspaceId: W, agent: "EIAH", prompt, metadata }),
    approval: null,
    rejection: null,
  };
  return {
    id: "run-1", tenantId: T, workspaceId: W, userId: params.userId === undefined ? REQUESTER : params.userId, agent: "EIAH",
    status: "awaiting_approval", approvalStatus: "pending", approvedAt: null, approvedBy: null,
    createdAt: params.createdAt ?? new Date(NOW.getTime() - 60_000), updatedAt: new Date(NOW.getTime() - 60_000),
    request: { prompt, metadata: { ...metadata, executionAuthority: JSON.parse(JSON.stringify(authority)) } },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Store em memória: transação com snapshot/rollback, transição condicional (estado + updatedAt), falhas injetáveis.

type Failure = "insertGovernanceLedger" | "insertRunEvent" | "registerGuardrailIdempotency" | "syncShadowApproval" | "publishRun";

function memoryStore(initial: ApprovalRunRecord[], options: { permissions?: Record<string, string[] | null>; fail?: Set<Failure> } = {}) {
  const runs = new Map(initial.map((run) => [run.id, structuredClone(run)]));
  const ledger: Array<{ runId: string; actionType: string; idempotencyKey: string }> = [];
  const events: Array<{ id: string; runId: string; type: string; payload: JsonObject; userId: string | null }> = [];
  const published: Array<{ runId: string; jobId: string; metadata: JsonObject; prompt: string }> = [];
  const guardrail: string[] = [];
  const shadow: Array<{ runId: string; approvedByUserId: string | null }> = [];
  const notified: string[] = [];
  let tick = 0;
  const fail = options.fail ?? new Set<Failure>();
  // Transações do MOCK serializadas para proteger snapshot e rollback. Isto NÃO demonstra o isolamento do banco real:
  // as garantias aqui são da lógica de transição condicional; a integração com Postgres/BullMQ não é exercitada.
  let lock: Promise<unknown> = Promise.resolve();
  const store: ApprovalWorkflowStore = {
    async transaction(work) {
      const previous = lock;
      let release: () => void = () => undefined;
      lock = new Promise<void>((resolve) => { release = resolve; });
      await previous;
      try {
      const snapshot = { runs: structuredClone([...runs.entries()]), ledger: ledger.length, events: events.length };
      const tx: ApprovalTransaction = {
        async conditionalRunUpdate(update) {
          const run = runs.get(update.runId);
          if (!run || run.tenantId !== update.tenantId || run.workspaceId !== update.workspaceId) return 0;
          if (run.approvalStatus !== update.expect.approvalStatus || run.status !== update.expect.status) return 0;
          if (run.updatedAt.getTime() !== update.expect.updatedAt.getTime()) return 0;
          run.approvalStatus = update.data.approvalStatus;
          run.status = update.data.status;
          if (update.data.approvedBy !== undefined) run.approvedBy = update.data.approvedBy;
          if (update.data.approvedAt) run.approvedAt = update.data.approvedAt;
          run.request = update.data.request;
          run.updatedAt = new Date(NOW.getTime() + ++tick);
          return 1;
        },
        async insertGovernanceLedger(entry) {
          if (fail.has("insertGovernanceLedger")) throw new Error("falha sintética: ledger");
          ledger.push({ runId: entry.runId, actionType: entry.actionType, idempotencyKey: entry.idempotencyKey });
          return `hash-${entry.idempotencyKey}`;
        },
        async insertRunEvent(event) {
          if (fail.has("insertRunEvent")) throw new Error("falha sintética: evento");
          const record = { id: `evt-${events.length + 1}`, runId: event.runId, type: event.type, payload: event.payload, userId: event.userId };
          events.push(record);
          return { id: record.id, type: record.type };
        },
      };
      try {
        return await work(tx);
      } catch (error) {
        runs.clear();
        for (const [id, run] of snapshot.runs) runs.set(id, run);
        ledger.length = snapshot.ledger;
        events.length = snapshot.events;
        throw error;
      }
      } finally {
        release();
      }
    },
    async readRun(scope) {
      const run = runs.get(scope.runId);
      return run && run.tenantId === scope.tenantId && run.workspaceId === scope.workspaceId ? structuredClone(run) : null;
    },
    async readPermissions(scope) {
      return options.permissions?.[scope.userId] ?? null;
    },
    async readDecisionRecords(scope) {
      return {
        eventIds: events.filter((event) => event.runId === scope.runId && event.type === scope.actionType).map((event) => event.id),
        ledgerRows: ledger.filter((row) => row.runId === scope.runId && row.actionType === scope.actionType).length + guardrail.filter((key) => key.startsWith(`${scope.runId}:${scope.actionType}`)).length,
      };
    },
    notifyRunEvent(event) {
      notified.push(event.id);
    },
    async registerGuardrailIdempotency(entry) {
      if (fail.has("registerGuardrailIdempotency")) throw new Error("falha sintética: guardrail");
      guardrail.push(`${entry.runId}:${entry.actionType}:${entry.idempotencyKey}`);
    },
    async syncShadowApproval(entry) {
      if (fail.has("syncShadowApproval")) throw new Error("falha sintética: shadow");
      shadow.push({ runId: entry.runId, approvedByUserId: entry.approvedByUserId });
    },
    async publishRun(entry) {
      if (fail.has("publishRun")) throw new Error("falha sintética: fila");
      published.push({ runId: entry.runId, jobId: entry.jobId, metadata: entry.metadata, prompt: entry.prompt });
    },
    async recordRecoveryEvent(event) {
      const record = { id: `evt-${events.length + 1}`, runId: event.runId, type: event.type, payload: event.payload, userId: event.userId };
      events.push(record);
      return { id: record.id, type: record.type };
    },
  };
  return { store, runs, ledger, events, published, guardrail, shadow, notified, fail };
}

const actor = (userId: string | null, tenantId = T, workspaceId = W) => ({ tenantId, workspaceId, userId });
const PERMS = { [MANAGER]: [RUN_PRIVILEGED_APPROVAL_PERMISSION], [REQUESTER]: ["imob.chat.use"], [OUTSIDER]: ["imob.chat.use"] };

// ---------------------------------------------------------------------------------------------------------------------
// Política de exigência (servidor)

test("exigência: sem ação crítica nem pedido de confirmação => não requerida (automação pré-autorizada preservada)", () => {
  const requirement = resolveRunApprovalRequirement({ metadata: { domain: "core" }, actionCriticality: null });
  assert.equal(requirement.required, false);
  assert.equal(requirement.level, "none");
});

test("exigência: ferramentas financeiras e blockchain sintéticas (criticidade registrada alta/crítica) => privilegiada", () => {
  for (const [action, criticality] of [["finance.registerPayable", "high"], ["defi.broadcastTransaction", "critical"], ["billing.create_white_label_plan", "high"]] as const) {
    const requirement = resolveRunApprovalRequirement({ metadata: { action }, actionCriticality: criticality });
    assert.equal(requirement.level, "privileged", action);
    assert.equal(requirement.required, true);
  }
});

test("exigência: o cliente não reduz a segurança (flags false não removem criticidade nem risco)", () => {
  const requirement = resolveRunApprovalRequirement({
    metadata: { action: "defi.broadcastTransaction", requiresConfirmation: false, requiresApproval: false, approvalRequired: false, riskTier: "low" },
    actionCriticality: "critical",
  });
  assert.equal(requirement.level, "privileged");
  const risk = resolveRunApprovalRequirement({ metadata: { riskTier: "critical", requiresApproval: false }, actionCriticality: null });
  assert.equal(risk.level, "privileged");
});

test("exigência: requiresConfirmation (camelCase do launcher) e variantes legadas elevam para confirmação", () => {
  for (const flag of ["requiresConfirmation", "requiresApproval", "requires_confirmation", "approvalRequired"]) {
    assert.equal(resolveRunApprovalRequirement({ metadata: { [flag]: true }, actionCriticality: null }).level, "user_confirmation", flag);
    assert.equal(inferApprovalStatusFromMetadata({ [flag]: true }), "pending", flag);
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// Aprovação

test("aprovação válida pelo solicitante (confirmação): transação grava Run + ledger + evento; publica com estado persistido; jobId estável", async () => {
  const m = memoryStore([pendingRun()], { permissions: PERMS });
  const result = await approveRun(m.store, { runId: "run-1", actor: actor(REQUESTER), now: NOW });
  assert.equal(result.ok, true);
  const run = m.runs.get("run-1");
  assert.equal(run?.approvalStatus, "approved");
  assert.equal(run?.status, "pending");
  assert.equal(m.ledger.filter((row) => row.actionType === "run.approved").length, 1);
  assert.equal(m.events.filter((event) => event.type === "run.approved").length, 1);
  assert.equal(m.published.length, 1);
  assert.equal(m.published[0].jobId, runQueueJobId("run-1"));
  const publishedAuthority = readExecutionAuthority({ metadata: m.published[0].metadata });
  assert.equal(publishedAuthority?.approval?.approvedBy, REQUESTER, "publicação usa metadados PERSISTIDOS após a aprovação");
  assert.deepEqual(m.shadow, [{ runId: "run-1", approvedByUserId: REQUESTER }]);
});

test("permissão insuficiente: terceiro não aprova confirmação; solicitante não aprova nível privilegiado", async () => {
  const m = memoryStore([pendingRun()], { permissions: PERMS });
  const outsider = await approveRun(m.store, { runId: "run-1", actor: actor(OUTSIDER), now: NOW });
  assert.deepEqual(outsider, { ok: false, code: "RUN_APPROVAL_FORBIDDEN", committed: false });
  const p = memoryStore([pendingRun({ level: "privileged", metadata: { action: "finance.registerPayable" } })], { permissions: PERMS });
  const requester = await approveRun(p.store, { runId: "run-1", actor: actor(REQUESTER), now: NOW });
  assert.equal(requester.ok, false);
  assert.equal(requester.ok ? null : requester.code, "RUN_APPROVAL_FORBIDDEN");
  const manager = await approveRun(p.store, { runId: "run-1", actor: actor(MANAGER), now: NOW });
  assert.equal(manager.ok, true);
  assert.equal(p.published.length, 1);
});

test("tenant ou workspace incompatível: Run não encontrada no escopo do ator; nada é gravado nem publicado", async () => {
  const m = memoryStore([pendingRun()], { permissions: PERMS });
  for (const wrong of [actor(MANAGER, "tenant-b"), actor(MANAGER, T, "workspace-b")]) {
    const result = await approveRun(m.store, { runId: "run-1", actor: wrong, now: NOW });
    assert.deepEqual(result, { ok: false, code: "NOT_FOUND", committed: false });
  }
  assert.equal(m.ledger.length + m.events.length + m.published.length, 0);
  const direct = evaluateRunApproval({ run: pendingRun(), actor: { ...actor(MANAGER, "tenant-b"), permissions: [RUN_PRIVILEGED_APPROVAL_PERMISSION] }, now: NOW });
  assert.deepEqual(direct, { allowed: false, reasonCode: "RUN_APPROVAL_SCOPE_MISMATCH" });
});

test("aprovação expirada: pendente além do prazo não é aprovada", async () => {
  const m = memoryStore([pendingRun({ createdAt: new Date(NOW.getTime() - RUN_APPROVAL_PENDING_TTL_MS - 1) })], { permissions: PERMS });
  const result = await approveRun(m.store, { runId: "run-1", actor: actor(REQUESTER), now: NOW });
  assert.equal(result.ok ? null : result.code, "RUN_APPROVAL_EXPIRED");
  assert.equal(m.published.length, 0);
});

test("alteração material: vínculo divergente do persistido impede a aprovação", async () => {
  const run = pendingRun();
  const request = run.request as { prompt: string; metadata: JsonObject };
  request.prompt = "executar transferência (alterado após o pedido)";
  const m = memoryStore([run], { permissions: PERMS });
  const result = await approveRun(m.store, { runId: "run-1", actor: actor(REQUESTER), now: NOW });
  assert.equal(result.ok ? null : result.code, "RUN_APPROVAL_BINDING_MISMATCH");
  assert.equal(m.published.length, 0);
});

test("mudança concorrente entre leitura e decisão (updatedAt divergente): transição condicional falha sem gravar", async () => {
  const m = memoryStore([pendingRun()], { permissions: PERMS });
  const original = m.store.readRun.bind(m.store);
  let reads = 0;
  m.store.readRun = async (scope) => {
    const run = await original(scope);
    if (run && reads++ === 0) {
      const live = m.runs.get(run.id);
      if (live) live.updatedAt = new Date(NOW.getTime() + 999); // outra escrita entre a leitura e a transação
    }
    return run;
  };
  const result = await approveRun(m.store, { runId: "run-1", actor: actor(REQUESTER), now: NOW });
  assert.deepEqual(result, { ok: false, code: "RUN_APPROVAL_CONFLICT", committed: false });
  assert.equal(m.ledger.length + m.events.length + m.published.length, 0);
  assert.equal(m.runs.get("run-1")?.approvalStatus, "pending");
});

test("aprovações concorrentes: só uma transição vence; a outra não cria segunda aprovação (republicação idempotente)", async () => {
  const m = memoryStore([pendingRun()], { permissions: PERMS });
  const [a, b] = await Promise.all([
    approveRun(m.store, { runId: "run-1", actor: actor(REQUESTER), now: NOW }),
    approveRun(m.store, { runId: "run-1", actor: actor(MANAGER), now: NOW }),
  ]);
  assert.equal([a, b].filter((result) => result.ok).length, 1, "exatamente uma aprovação vence");
  const loser = [a, b].find((result) => !result.ok);
  assert.equal(loser && !loser.ok ? loser.code : null, "RUN_APPROVAL_CONFLICT");
  assert.equal(m.events.filter((event) => event.type === "run.approved").length, 1, "uma única aprovação registrada");
  assert.equal(m.ledger.filter((row) => row.actionType === "run.approved").length, 1);
  assert.ok(m.published.every((entry) => entry.jobId === runQueueJobId("run-1")), "toda publicação usa o mesmo jobId");
});

test("falha DENTRO da transação (ledger/evento): rollback integral; nada publicado; Run continua pendente", async () => {
  for (const failure of ["insertGovernanceLedger", "insertRunEvent"] as const) {
    const m = memoryStore([pendingRun()], { permissions: PERMS, fail: new Set([failure]) });
    await assert.rejects(approveRun(m.store, { runId: "run-1", actor: actor(REQUESTER), now: NOW }));
    assert.equal(m.runs.get("run-1")?.approvalStatus, "pending", failure);
    assert.equal(m.ledger.length + m.events.length + m.published.length, 0, failure);
  }
});

test("falha entre aprovação e publicação: compromisso registrado; recuperação republica com aprovador/data/vínculo ORIGINAIS", async () => {
  const m = memoryStore([pendingRun()], { permissions: PERMS, fail: new Set<Failure>(["publishRun"]) });
  const first = await approveRun(m.store, { runId: "run-1", actor: actor(REQUESTER), now: NOW });
  assert.deepEqual(first, { ok: false, code: "ENQUEUE_FAILED", committed: true });
  assert.equal(m.runs.get("run-1")?.approvalStatus, "approved");
  const originalAuthority = readExecutionAuthority(m.runs.get("run-1")?.request);
  m.fail.delete("publishRun");
  const later = new Date(NOW.getTime() + 60_000);
  const recovered = await approveRun(m.store, { runId: "run-1", actor: actor(MANAGER), now: later });
  assert.equal(recovered.ok, true);
  if (recovered.ok) {
    assert.equal(recovered.value.transition, "republish_approved");
    assert.equal(recovered.value.approvedBy, REQUESTER, "não atribui nova aprovação a quem só recupera a fila");
    assert.equal(recovered.value.approvedAt, originalAuthority?.approval?.approvedAt);
    assert.equal(recovered.value.bindingFingerprint, originalAuthority?.bindingFingerprint);
  }
  assert.equal(m.events.filter((event) => event.type === "run.approved").length, 1, "nenhuma nova aprovação");
  assert.equal(m.events.filter((event) => event.type === "run.enqueue_recovery_requested").length, 1);
  assert.equal(m.published.length, 1);
  assert.deepEqual(m.shadow.map((entry) => entry.approvedByUserId), [REQUESTER, REQUESTER]);
});

test("falha pós-commit no registro de idempotência do guardrail: republicação completa o registro antes de publicar", async () => {
  const m = memoryStore([pendingRun()], { permissions: PERMS, fail: new Set<Failure>(["registerGuardrailIdempotency"]) });
  const first = await approveRun(m.store, { runId: "run-1", actor: actor(REQUESTER), now: NOW });
  assert.deepEqual(first, { ok: false, code: "POST_COMMIT_STEP_FAILED", committed: true });
  assert.equal(m.published.length, 0, "não publica sem completar os registros");
  m.fail.delete("registerGuardrailIdempotency");
  const recovered = await approveRun(m.store, { runId: "run-1", actor: actor(REQUESTER), now: NOW });
  assert.equal(recovered.ok, true);
  assert.equal(m.guardrail.length, 1);
  assert.equal(m.published.length, 1);
});

test("republicação exige registros obrigatórios: aprovação sem evento/ledger (estado inconsistente) é recusada", async () => {
  const run = pendingRun();
  run.approvalStatus = "approved";
  run.status = "pending";
  run.approvedAt = NOW;
  const request = run.request as { prompt: string; metadata: JsonObject };
  const authority = readExecutionAuthority(run.request);
  request.metadata.executionAuthority = JSON.parse(JSON.stringify({ ...authority, approval: { approvedBy: REQUESTER, approvedAt: NOW.toISOString(), bindingFingerprint: authority?.bindingFingerprint } }));
  const m = memoryStore([run], { permissions: PERMS });
  const result = await approveRun(m.store, { runId: "run-1", actor: actor(REQUESTER), now: NOW });
  assert.deepEqual(result, { ok: false, code: "RUN_APPROVAL_RECORDS_INCOMPLETE", committed: false });
  assert.equal(m.published.length, 0);
});

test("parentRunId informado pelo cliente só é aceito se existir no mesmo tenant/workspace", async () => {
  const m = memoryStore([pendingRun()], { permissions: PERMS });
  const invalid = await approveRun(m.store, { runId: "run-1", actor: actor(REQUESTER), parentRunId: "run-de-outro-tenant", now: NOW });
  assert.deepEqual(invalid, { ok: false, code: "PARENT_RUN_NOT_FOUND", committed: false });
  const parent = { ...pendingRun(), id: "run-parent", status: "success", approvalStatus: "not_required" };
  const n = memoryStore([pendingRun(), parent], { permissions: PERMS });
  const ok = await approveRun(n.store, { runId: "run-1", actor: actor(REQUESTER), parentRunId: "run-parent", now: NOW });
  assert.equal(ok.ok, true);
  assert.equal(n.events.find((event) => event.type === "run.approved")?.payload.parentRunId, "run-parent");
});

// ---------------------------------------------------------------------------------------------------------------------
// Recusa e revogação

test("recusa (pendente) e revogação (aprovada, não iniciada) são distintas, auditáveis e com motivo sanitizado", async () => {
  const m = memoryStore([pendingRun()], { permissions: PERMS });
  const rejected = await rejectRun(m.store, { runId: "run-1", actor: actor(REQUESTER), reason: "não autorizo\u0007 contato: joao@example.com tel +55 11 99999-0000 sk-ABCDEFGHIJ123", now: NOW });
  assert.equal(rejected.ok, true);
  if (rejected.ok) {
    assert.equal(rejected.value.mode, "rejected");
    assert.doesNotMatch(rejected.value.reason ?? "", /joao@example\.com|99999|sk-ABCDEFGHIJ123|\u0007/);
  }
  assert.equal(m.runs.get("run-1")?.status, "blocked");
  assert.equal(m.ledger.filter((row) => row.actionType === "run.rejected").length, 1);

  const n = memoryStore([pendingRun()], { permissions: PERMS });
  await approveRun(n.store, { runId: "run-1", actor: actor(REQUESTER), now: NOW });
  const revoked = await rejectRun(n.store, { runId: "run-1", actor: actor(REQUESTER), reason: "mudei de ideia", now: NOW });
  assert.equal(revoked.ok, true);
  assert.equal(revoked.ok ? revoked.value.mode : null, "revoked");
  assert.equal(n.events.filter((event) => event.type === "run.approval_revoked").length, 1);
  assert.equal(n.ledger.filter((row) => row.actionType === "run.approval_revoked").length, 1);
});

test("concorrência aprovação × recusa: exatamente uma transição prevalece", async () => {
  const m = memoryStore([pendingRun()], { permissions: PERMS });
  const [approval, rejection] = await Promise.all([
    approveRun(m.store, { runId: "run-1", actor: actor(REQUESTER), now: NOW }),
    rejectRun(m.store, { runId: "run-1", actor: actor(MANAGER), now: NOW }),
  ]);
  const decisions = m.events.filter((event) => event.type === "run.approved" || event.type === "run.rejected");
  assert.equal(decisions.length, 1, "uma única decisão gravada");
  assert.equal([approval, rejection].filter((result) => result.ok).length, 1, "exatamente uma transição vence");
  const loser = [approval, rejection].find((result) => !result.ok);
  assert.equal(loser && !loser.ok ? loser.code : null, "RUN_APPROVAL_CONFLICT");
});

test("revogação depois do início da execução é recusada (worker venceu a reivindicação)", () => {
  const run = pendingRun();
  run.approvalStatus = "approved";
  run.status = "running";
  const decision = evaluateRunRejection({ run, actor: { ...actor(REQUESTER), permissions: null } });
  assert.deepEqual(decision, { allowed: false, reasonCode: "RUN_ALREADY_STARTED" });
});

test("sanitização do motivo: controle, e-mail, telefone, CPF e token removidos; tamanho limitado", () => {
  const sanitized = sanitizeDecisionReason(`a\u0000b bearer XYZ123456789 123.456.789-09 ${"x".repeat(500)}`) ?? "";
  assert.doesNotMatch(sanitized, /\u0000|XYZ123456789|123\.456\.789-09/);
  assert.ok(sanitized.length <= 300);
  assert.equal(sanitizeDecisionReason(42), null);
});

// ---------------------------------------------------------------------------------------------------------------------
// Worker: revalidação pela Run persistida

const noRequirement = resolveRunApprovalRequirement({ metadata: {}, actionCriticality: null });
const approvedRun = () => {
  const run = pendingRun();
  const authority = readExecutionAuthority(run.request);
  run.approvalStatus = "approved";
  run.status = "pending";
  run.approvedAt = NOW;
  (run.request as { metadata: JsonObject }).metadata.executionAuthority = JSON.parse(JSON.stringify({ ...authority, approval: { approvedBy: REQUESTER, approvedAt: NOW.toISOString(), bindingFingerprint: authority?.bindingFingerprint } }));
  return run;
};
const payloadOf = (run: ApprovalRunRecord) => ({ agent: run.agent, prompt: (run.request as { prompt: string }).prompt, metadata: (run.request as { metadata: JsonObject }).metadata });

test("worker: pendente, recusada, expirada, sem registro ou com exigência não satisfeita => não executa", () => {
  const pending = pendingRun();
  const requirement = resolveRunApprovalRequirement({ metadata: { requiresConfirmation: true }, actionCriticality: null });
  assert.deepEqual(evaluateWorkerExecutionAuthority({ run: pending, payload: payloadOf(pending), requirement, now: NOW }), { execute: false, reasonCode: "RUN_AWAITING_APPROVAL", terminal: false });
  const rejected = { ...approvedRun(), approvalStatus: "rejected" };
  assert.equal(evaluateWorkerExecutionAuthority({ run: rejected, payload: payloadOf(rejected), requirement, now: NOW }).execute, false);
  const expired = approvedRun();
  assert.deepEqual(evaluateWorkerExecutionAuthority({ run: expired, payload: payloadOf(expired), requirement, now: new Date(NOW.getTime() + RUN_APPROVED_START_TTL_MS + 1) }),
    { execute: false, reasonCode: "RUN_APPROVAL_EXPIRED", terminal: false });
  const legacy = { ...pendingRun(), status: "pending", approvalStatus: "not_required" };
  const critical = resolveRunApprovalRequirement({ metadata: { action: "defi.broadcastTransaction" }, actionCriticality: "critical" });
  assert.deepEqual(evaluateWorkerExecutionAuthority({ run: legacy, payload: payloadOf(legacy), requirement: critical, now: NOW }), { execute: false, reasonCode: "RUN_APPROVAL_REQUIRED", terminal: false });
});

test("worker: aprovação válida executa; payload da fila divergente do persistido (mudança material) não executa", () => {
  const run = approvedRun();
  assert.deepEqual(evaluateWorkerExecutionAuthority({ run, payload: payloadOf(run), requirement: noRequirement, now: NOW }), { execute: true });
  const tampered = { ...payloadOf(run), prompt: "outro prompt injetado na fila" };
  assert.deepEqual(evaluateWorkerExecutionAuthority({ run, payload: tampered, requirement: noRequirement, now: NOW }), { execute: false, reasonCode: "RUN_QUEUE_PAYLOAD_MISMATCH", terminal: false });
  const actionSwap = { ...payloadOf(run), metadata: { ...payloadOf(run).metadata, action: "defi.broadcastTransaction" } };
  assert.equal(evaluateWorkerExecutionAuthority({ run, payload: actionSwap, requirement: noRequirement, now: NOW }).execute, false);
});

test("worker: reentrega/duplicata de Run terminal é descartada sem alterar a Run (sem cobrança repetida)", () => {
  for (const status of ["success", "error", "blocked"]) {
    const run = { ...approvedRun(), status };
    assert.deepEqual(evaluateWorkerExecutionAuthority({ run, payload: payloadOf(run), requirement: noRequirement, now: NOW }), { execute: false, reasonCode: "RUN_TERMINAL_STATUS", terminal: true });
  }
});

test("worker (processRunPayload): bloqueia antes de qualquer efeito e não chama perfil/LLM; reivindicação perdida também não executa", async () => {
  assertSyntheticDatabase();
  const { processRunPayload } = await import("../workers/runWorker");
  const baseDeps = (run: ApprovalRunRecord, calls: string[], claim = true) => ({
    getRun: (async () => run) as never,
    isRunUserCancelled: async () => false,
    finalizeCancelledRunPartial: async (): Promise<never> => { calls.push("finalizeCancelled"); throw new Error("inesperado"); },
    getAgentProfile: (async () => { calls.push("getAgentProfile"); throw new Error("SENTINEL_EXECUTION_REACHED"); }) as never,
    getRegisteredActionDefinitions: (() => ({})) as never,
    resolveScopeDecision: (async () => ({ allowed: true })) as never,
    emitRunEvent: (async () => { calls.push("emitRunEvent"); return {}; }) as never,
    updateRunStatus: (async () => { calls.push("updateRunStatus"); return null; }) as never,
    claimRunExecution: async () => { calls.push("claim"); return claim; },
    blockRunExecution: async (params: { reasonCode: string }) => { calls.push(`block:${params.reasonCode}`); },
  });
  const payload = (run: ApprovalRunRecord) => ({ runId: run.id, tenantId: run.tenantId, workspaceId: run.workspaceId, userId: REQUESTER, ...payloadOf(run) });
  assert.equal(payload(approvedRun()).agent, "EIAH", "payloadOf fornece o agente persistido");

  const pendingCalls: string[] = [];
  await processRunPayload(payload(pendingRun()), baseDeps(pendingRun(), pendingCalls));
  assert.deepEqual(pendingCalls, [], "aguardando aprovação: job descartado sem efeito");

  const revokedRun = { ...approvedRun(), approvalStatus: "rejected" };
  const revokedCalls: string[] = [];
  await processRunPayload(payload(revokedRun), baseDeps(revokedRun, revokedCalls));
  assert.deepEqual(revokedCalls, ["block:RUN_APPROVAL_REJECTED"]);

  const lostCalls: string[] = [];
  await processRunPayload(payload(approvedRun()), baseDeps(approvedRun(), lostCalls, false));
  assert.deepEqual(lostCalls, ["claim"], "reivindicação perdida (duplicata/concorrência): nada executa");

  const okCalls: string[] = [];
  await assert.rejects(processRunPayload(payload(approvedRun()), baseDeps(approvedRun(), okCalls, true)), /SENTINEL_EXECUTION_REACHED/);
  assert.deepEqual(okCalls, ["claim", "getAgentProfile"], "aprovação válida: reivindica e só então prossegue para a execução");
});

// ---------------------------------------------------------------------------------------------------------------------
// Concorrência e reentrega com CONTADORES. Demonstrado pelo mock: lógica de transição condicional (uma vencedora),
// registros sem duplicação e reivindicação única. NÃO demonstrado (depende de banco/fila reais): isolamento do Postgres,
// deduplicação física de jobs do BullMQ e a restrição única de cobrança (run_usage_breakdown_idempotency_unique).

test("disputa simultânea aprovação × recusa × revogação: uma transição vencedora; sem duplicação de decisão", async () => {
  const m = memoryStore([pendingRun()], { permissions: PERMS });
  const results = await Promise.all([
    approveRun(m.store, { runId: "run-1", actor: actor(REQUESTER), now: NOW }),
    approveRun(m.store, { runId: "run-1", actor: actor(MANAGER), now: NOW }),
    rejectRun(m.store, { runId: "run-1", actor: actor(MANAGER), reason: "recusa concorrente", now: NOW }),
    rejectRun(m.store, { runId: "run-1", actor: actor(REQUESTER), reason: "revogação concorrente", now: NOW }),
  ]);
  const decisions = m.events.filter((event) => ["run.approved", "run.rejected", "run.approval_revoked"].includes(event.type));
  assert.equal(results.filter((result) => result.ok).length, 1, "uma única transição vencedora");
  assert.equal(decisions.length, 1, "uma única decisão gravada");
  assert.equal(m.events.filter((event) => event.type === "run.approved").length <= 1, true, "sem aprovação duplicada");
  assert.equal(m.ledger.length, 1, "um único registro de governança");
  assert.ok(m.published.length <= 1, "no máximo uma publicação");
});

test("reentrega e publicações repetidas: uma única reivindicação e uma única execução (efeito operacional e cobrança alcançados uma vez)", async () => {
  assertSyntheticDatabase();
  const { processRunPayload } = await import("../workers/runWorker");
  const m = memoryStore([pendingRun()], { permissions: PERMS, fail: new Set<Failure>(["publishRun"]) });
  // Falha na publicação, recuperação e republicação repetida (idempotente na decisão; duas publicações do mesmo jobId).
  assert.equal((await approveRun(m.store, { runId: "run-1", actor: actor(REQUESTER), now: NOW })).ok, false);
  m.fail.delete("publishRun");
  assert.equal((await approveRun(m.store, { runId: "run-1", actor: actor(REQUESTER), now: NOW })).ok, true);
  assert.equal((await approveRun(m.store, { runId: "run-1", actor: actor(MANAGER), now: NOW })).ok, true);
  assert.equal(m.published.length, 2);
  assert.ok(m.published.every((entry) => entry.jobId === runQueueJobId("run-1")));
  assert.equal(m.events.filter((event) => event.type === "run.approved").length, 1, "uma única aprovação");
  // Reivindicação condicional em memória (pending -> running): o efeito só é alcançado por quem vence.
  let executions = 0;
  let claims = 0;
  const deps = {
    getRun: (async () => m.runs.get("run-1")) as never,
    isRunUserCancelled: async () => false,
    finalizeCancelledRunPartial: async (): Promise<never> => { throw new Error("inesperado"); },
    getAgentProfile: (async () => { executions++; throw new Error("SENTINEL_EXECUTION_REACHED"); }) as never,
    getRegisteredActionDefinitions: (() => ({})) as never,
    resolveScopeDecision: (async () => ({ allowed: true })) as never,
    emitRunEvent: (async () => ({})) as never,
    updateRunStatus: (async () => null) as never,
    claimRunExecution: async () => {
      claims++;
      const run = m.runs.get("run-1");
      if (!run || run.status !== "pending" || !["not_required", "approved"].includes(run.approvalStatus ?? "")) return false;
      run.status = "running";
      return true;
    },
    blockRunExecution: async () => undefined,
  };
  const deliveries = [...m.published, ...m.published].map((entry) => ({ runId: entry.runId, tenantId: T, workspaceId: W, userId: REQUESTER, agent: "EIAH", prompt: entry.prompt, metadata: entry.metadata }));
  const outcomes = await Promise.allSettled(deliveries.map((delivery) => processRunPayload(delivery, deps)));
  assert.equal(claims, 4, "quatro entregas tentaram reivindicar");
  assert.equal(executions, 1, "apenas uma entrega alcança a execução (e, depois dela, a cobrança)");
  assert.equal(outcomes.filter((outcome) => outcome.status === "rejected").length, 1, "só a vencedora chegou ao sentinela de execução");
  // Revogação depois do início: recusada (a reivindicação já venceu).
  const late = await rejectRun(m.store, { runId: "run-1", actor: actor(REQUESTER), now: NOW });
  assert.equal(late.ok ? null : late.code, "RUN_ALREADY_STARTED");
});
