# Reason Code Canon v1

## Fonte canônica

A fonte única versionada é
`packages/core/src/reasons/reasonCatalog.ts`. Ela define `ReasonCode`,
`ReasonCodeDefinition`, os metadados de governança e as funções
`isReasonCode()`, `assertReasonCode()`, `isActiveReasonCode()`,
`assertActiveReasonCode()` e `normalizeReason()`. Conhecimento e
enforçabilidade são separados: `assertReasonCode()` aceita entradas
catalogadas como `proposed`, enquanto `assertActiveReasonCode()` não aceita.

O checker global inicial é `scripts/checkReasonCodeCanon.ts`, executado por
`pnpm check:reason-code-canon`. Ele rejeita códigos desconhecidos nos
arquivos-alvo nomeados, códigos `active` sem owner/approver/evidenceRef,
bootstrap fora do baseline cercado e drift entre este documento, a fonte
canônica e os validadores de domínio.

## Origem e correção do drift

Esta fonte foi **(re)criada no RC-0**; ela não foi restaurada da linhagem de
`main`. O discovery R4 read-only confirmou:

- `reasonCatalog.ts` existiu no commit lateral `1428a1bc`, contido em
  `chore/publish-batches`, mas esse commit nunca foi ancestral de `main`;
- este documento passou a apontar para o arquivo no commit `516c34b6`, quando
  nem esse commit nem seu pai continham a fonte;
- portanto, o ponteiro nasceu órfão na linhagem principal.

O RC-0 corrige o ponteiro e cria enforcement conservador. Ele não ratifica os
códigos bloqueados de MCP, RBAC ou notification.

## Status e bootstrap

- `active`: código já enforçado pelo baseline pré-RC-0 de um validador de
  domínio real. Exige owner, approver e evidenceRef.
- `proposed`: código conhecido, mas não enforçável nem ratificado.
- `deprecated`: código mantido para compatibilidade, sem uso novo.

O bootstrap `active` é uma exceção cercada e imutável para os conjuntos IMOB
(`z.enum(IMOB_REASON_CODE_VALUES)`) e Chat→Vertical
(`z.enum(VERTICAL_HANDOFF_REASON_CODES)` + checker de sincronização). Citação
documental, uso runtime ou presença em teste não bastam para bootstrap.

## Ratificação

Um código novo entra como `proposed`. A transição `proposed → active` exige PR
dedicado com:

1. owner identificado;
2. approver humano identificado;
3. `evidenceRef` autenticada da aprovação;
4. ratificação registrada de Carlos Alberto Merlo;
5. atualização da fonte canônica, deste catálogo documental e dos validadores
   nomeados aplicáveis.

Automação não pode ratificar o próprio código. Preencher os campos no mesmo PR
que propõe o código não substitui aprovação humana autenticada.

<a id="ratificacao-ape-release-containment-2026-08-20"></a>

## Ratificação APE release containment — 2026-08-20

Carlos Alberto Merlo ratificou `APE_TELEMETRY_NOT_AVAILABLE` como `active`
para bloquear de forma fail-closed a publicação de artefatos em `release.yml`
enquanto não existir telemetria `ape.weekly-cycle.v3` válida, recente, completa
e ratificada. O owner é `Release governance / APE telemetry`; a decisão
normativa autenticada está em
`docs/ops/ape-audit-telemetry-decision.md#12-ratificação`.

Neste estágio, o código significa exclusivamente que a telemetria v3 ainda
não está disponível. Ele não afirma que existe telemetria vencida, cobertura
incompleta, receipt inválido ou ciclo sem ratificação. Esses estados continuam
normativamente definidos, mas seus reason codes só poderão ser ativados quando
o contrato v3 e os respectivos ramos de validação existirem.

O enforcement ocorre antes de `publish_cli`, `publish_api_image` e
`publish_worker_image`. Ele não bloqueia a criação de tags, não renova
evidências e não altera os approvals dos GitHub Environments.

<a id="ratificacao-pr1a-assignment-fail-closed-2026-08-12"></a>

## Ratificação PR1a Assignment fail-closed — 2026-08-12

Carlos Alberto Merlo ratificou `AGENT_ASSIGNMENT_REQUIRED` como `active` para
o bloqueio fail-closed da execução quando não existir uma atribuição exata,
preexistente e habilitada para tenant, workspace, agente e versão. No PR1a,
`enabled=true` significa somente `HABILITACAO_OPERACIONAL_ATUAL`; não representa
aprovação formal, assinatura, identidade do aprovador, revisão humana ou
vigência temporal. O status HTTP externo esperado é `403`. A recusa ocorre
antes da criação do run, não pode provisionar ou reabilitar assignment e deve
produzir registro de auditoria sanitizado.

O código não substitui `AGENT_NOT_ENABLED_IN_WORKSPACE`, preservado para
compatibilidade com o caso legado já existente. Aprovação formal, assinatura,
identidade do aprovador e expiração permanecem `PENDING_PR1B`.

<a id="ratificacao-rc-a0b-01-2026-08-24"></a>

## Ratificação RC-A0b-01 — 2026-08-24

Carlos Alberto Merlo ratificou em `2026-08-24 17:15 -03:00` os códigos
`POLICY_NOT_FOUND`, `ACTION_POLICY_SCOPE_DENIED`, `ACTION_POLICY_DISABLED`,
`ACTION_POLICY_STORE_UNAVAILABLE` e `RUN_SCOPE_NOT_RESOLVED` como `active` na
fronteira observacional de Action Policy pré-execução. O owner é
`Execution governance / Action Policy`.

O mapper público preserva `POLICY_NOT_FOUND`, projeta `SCOPE_NOT_ALLOWED` e
`WORKSPACE_SCOPE_MISMATCH` como `ACTION_POLICY_SCOPE_DENIED`, projeta
`TENANT_POLICY_DISABLED` como `ACTION_POLICY_DISABLED` e projeta
`POLICY_STORE_UNAVAILABLE` como `ACTION_POLICY_STORE_UNAVAILABLE`.
`SCOPE_ALLOWED` produz `reasonCode:null`; os códigos internos do
`TenantPolicyStore` não são renomeados.

`RUN_SCOPE_NOT_RESOLVED` interrompe o worker quando `runId + tenantId +
workspaceId` não resolvem um Run existente ou quando a transição para
`running` não confirma o mesmo escopo. Esse caso não autoriza a criação de
`RunEvent` baseada somente no envelope da fila.

Runs genéricos sem ação declarada e `domain=imob, kind=conversation_audit`
permanecem `not_applicable`, sem evento de avaliação. IMOB fora dessa exceção
continua exigindo ação canônica. Esta ratificação não implementa RBAC,
entitlement ou enforcement geral de Action Policy.

## Ratificacao RC-MCP-1A — 2026-07-28

Carlos Alberto Merlo ratificou como `active` os códigos
`MCP_TOOL_CONTRACT_MISSING`, `DB_SCOPE_MISSING` e
`DB_MODEL_NOT_ALLOWLISTED` para enforcement fail-closed de MCP/Tool Security.
Quando expostos por HTTP, o status externo canônico é `403`. O deny ocorre
antes de qualquer side effect e usa audit/receipt sanitizado quando o caller
já possuir mecanismo de auditoria.

Semântica ratificada:

- `MCP_TOOL_CONTRACT_MISSING`: nenhum ToolContract ativo exato existe para
  tenant/action/version solicitados. É emitido antes da execução e não
  representa policy deny, DB scope inválido ou modelo fora da allowlist. Retry
  somente após provisionamento ou ativação do contrato.
- `DB_SCOPE_MISSING`: o contexto autenticado não contém tenant/workspace
  obrigatório para um modelo DB scoped. É emitido antes de acessar
  Prisma/delegate e não representa divergência de scope ou input inválido. Não
  há retry sem novo contexto autenticado.
- `DB_MODEL_NOT_ALLOWLISTED`: o modelo DB solicitado não pertence à allowlist
  governada. É emitido antes do acesso ao Prisma e não representa policy deny
  ou scope incorreto. Não há retry sem mudança da allowlist.

Permanecem fora desta promoção:

- `DB_SCOPE_VIOLATION` permanece `proposed` até separar input inválido de
  violação cross-tenant real;
- `POLICY_NOT_FOUND` permanece fora do escopo MCP; sua promoção a `active`
  pertence exclusivamente à fronteira Action Policy ratificada no RC-A0b-01;
- `MCP_POLICY_NOT_RESOLVED` não será criado enquanto suas causas não forem
  divididas;
- `MCP_POLICY_DENIED` permanece `proposed` e não será ativado antes de existir
  enforcement comum que o produza.

<a id="rc-mcp-2a-proposals"></a>

## Propostas MCP policy e DB input — RC-MCP-2A — 2026-07-28

Os códigos MCP policy abaixo são conhecidos pelo canon como `proposed`. Esta
inclusão não os torna enforçáveis, não altera runtime e não substitui
ratificação humana para uma futura promoção a `active`. `DB_INPUT_INVALID`
entrou como `proposed` neste ciclo e foi posteriormente promovido pelo
RC-DB-1A.

- `MCP_POLICY_REFERENCE_MISSING`: o contrato exige policy, mas `policyId` está
  ausente ou vazio. O status HTTP externo esperado é `403`. Retry somente após
  atualização do contrato.
- `MCP_POLICY_TARGET_NOT_FOUND`: `policyId` está presente, mas o lookup
  tenant/workspace scoped não encontra o target. O status HTTP externo
  esperado é `403`. Retry após provisionar ou ativar a policy.
- `MCP_POLICY_STORE_UNAVAILABLE`: timeout, indisponibilidade ou erro
  operacional no lookup MCP. O status HTTP externo esperado é `503`. É
  retryable com backoff limitado.
- `MCP_POLICY_DENIED`: a policy resolvida retorna deny explícito. O status HTTP
  externo esperado é `403`. Não é retryable sob a mesma policy e contexto.
- `MCP_POLICY_CONTEXT_MISSING`: o contexto autenticado obrigatório está
  ausente. O status HTTP externo esperado é `403`. Retry somente com novo
  contexto autenticado.
- `MCP_POLICY_CONTEXT_VIOLATION`: tenant, workspace ou scope diverge do
  permitido. O status HTTP externo esperado é `403`. Não é retryable com o
  mesmo contexto e payload.
`DB_SCOPE_VIOLATION` permanece `proposed` e reservado para futura separação da
violação cross-tenant/workspace real. Não foram criados os agregados ambíguos
`MCP_POLICY_NOT_RESOLVED` ou `MCP_POLICY_CONTEXT_INVALID`.

## Ratificacao RC-DB-1A — 2026-07-28

Carlos Alberto Merlo ratificou `DB_INPUT_INVALID` como `active`, sob ownership
de Governance Layer / MCP DB Authorization.

`DB_INPUT_INVALID` representa input DB MCP estruturalmente inválido, incluindo
`where` ou futura `query` malformada. Deve ser emitido antes de carregar ou
acessar Prisma, delegate, banco de dados ou qualquer side effect. Quando
exposto por HTTP, o status externo esperado é `400`; não é retryable com o
mesmo input.

O código não representa scope ausente ou divergente, modelo fora da allowlist,
policy deny, falha operacional, ausência de ToolContract ou erro de
infraestrutura. Audit/receipt, quando já suportados pelo caller, devem ser
sanitizados e não podem registrar payload sensível nem valores integrais de
filtros.

Esta ratificação altera somente o canon. Ela não autoriza emissão runtime antes
do PR runtime separado, não ativa `DB_SCOPE_VIOLATION`, não altera
`POLICY_NOT_FOUND` e não modifica `runWorker`, action-runner ou `MCPExecutor`.

## Proposta de guard de conexão — DB-CALLER-3 — 2026-07-29

`REDIS_URL_REQUIRED` é conhecido pelo canon como `proposed` para identificar
programaticamente a ausência de URL Redis obrigatória. O guard permanece
fail-closed, sem fallback localhost, e não registra URL, credencial ou segredo
na mensagem. Esta inclusão não torna o código `active` nem substitui
ratificação humana futura.

## Catálogo sincronizado

O bloco abaixo é machine-checkable. Alterações manuais que não correspondam à
fonte canônica falham em `check:reason-code-canon`.

<!-- reason-code-canon:start -->
| Code | Status |
| --- | --- |
| `COMMERCIAL_PRIORITY` | active |
| `FOLLOW_UP_DISCIPLINE` | active |
| `DOCUMENT_BLOCKER` | active |
| `FINANCIAL_BLOCKER` | active |
| `AUDIT_BLOCKER` | active |
| `BLOCKERS_PRESENT` | active |
| `PENDING_ITEMS_PRESENT` | active |
| `NEXT_STEP_AVAILABLE` | active |
| `CASE_STATUS_BLOCKED` | active |
| `CASE_RESPONSIBLE_REQUIRED` | active |
| `CASE_OWNER_ASSIGNMENT_FORBIDDEN` | active |
| `MEMBER_NOT_ELIGIBLE_AS_RESPONSIBLE` | active |
| `RESPONSIBLE_ACTOR_CONTRACT_INVALID` | active |
| `INVALID_ACTION_TYPE` | active |
| `CASE_TRANSITION_EVENT_REQUIRED` | active |
| `PENDING_ACTION_MISSING` | active |
| `PENDING_ACTION_MISMATCH` | active |
| `PENDING_ACTION_EXPIRED` | active |
| `PENDING_ACTION_CANCELLED_BY_USER` | active |
| `CONFIRMATION_TARGET_AMBIGUOUS` | active |
| `DIRECTED_ACTION_CONTEXT_LOST` | active |
| `DIRECTED_ACTION_ENTITY_MISMATCH` | active |
| `DIRECTED_ACTION_JOURNEY_MISMATCH` | active |
| `VERTICAL_NOT_REGISTERED` | active |
| `VERTICAL_DISABLED` | active |
| `VERTICAL_ENTITLEMENT_REQUIRED` | active |
| `VERTICAL_SCOPE_DENIED` | active |
| `VERTICAL_CAPABILITY_NOT_AVAILABLE` | active |
| `VERTICAL_REGISTRY_VERSION_MISMATCH` | active |
| `VERTICAL_POLICY_DENIED` | active |
| `VERTICAL_HITL_REQUIRED` | active |
| `VERTICAL_GOVERNANCE_NOT_EVALUATED` | active |
| `VERTICAL_PRESENTATION_INVALID` | active |
| `VERTICAL_HANDOFF_ALLOWED` | active |
| `VERTICAL_PREVIEW_ONLY` | active |
| `AGENT_ASSIGNMENT_REQUIRED` | active |
| `POLICY_NOT_FOUND` | active |
| `ACTION_POLICY_SCOPE_DENIED` | active |
| `ACTION_POLICY_DISABLED` | active |
| `ACTION_POLICY_STORE_UNAVAILABLE` | active |
| `RUN_SCOPE_NOT_RESOLVED` | active |
| `APE_TELEMETRY_NOT_AVAILABLE` | active |
| `invalid_txid_format` | proposed |
| `txid_not_found` | proposed |
| `pou_txid_mismatch` | proposed |
| `missing_trust_snapshot_for_pou` | proposed |
| `missing_run_for_txid` | proposed |
| `missing_bundle_hash_for_run` | proposed |
| `run_txid_mismatch` | proposed |
| `run_critical_hash_mismatch` | proposed |
| `missing_scl_for_txid` | proposed |
| `missing_scl_signature` | proposed |
| `scl_critical_hash_mismatch` | proposed |
| `delegation_pending_approval` | proposed |
| `EXECUTION_FAILED` | proposed |
| `MCP_TOOL_CONTRACT_MISSING` | active |
| `SIMULATED_OUTPUT_IN_CRITICAL_CHAIN` | proposed |
| `AUDIT_WRITE_FAILED` | proposed |
| `REDIS_URL_REQUIRED` | proposed |
| `DB_MODEL_NOT_ALLOWLISTED` | active |
| `DB_SCOPE_VIOLATION` | proposed |
| `DB_INPUT_INVALID` | active |
| `DB_SCOPE_MISSING` | active |
| `MCP_POLICY_REFERENCE_MISSING` | proposed |
| `MCP_POLICY_TARGET_NOT_FOUND` | proposed |
| `MCP_POLICY_STORE_UNAVAILABLE` | proposed |
| `MCP_POLICY_DENIED` | proposed |
| `MCP_POLICY_CONTEXT_MISSING` | proposed |
| `MCP_POLICY_CONTEXT_VIOLATION` | proposed |
| `RBAC_OWNER_DEFERRAL` | proposed |
| `RBAC_BUILD_ARTIFACT_DRIFT` | proposed |
| `NOTIFICATION_NON_DELIVERY_ESCALATION` | proposed |
| `NOTIFICATION_BLOCKED_FREEZE` | proposed |
| `NOTIFICATION_BLOCKED_SECRET_PROVENANCE` | proposed |
| `NOTIFICATION_BLOCKED_REASON_CODE_MISSING` | proposed |
| `NOTIFICATION_BLOCKED_RUN_MISSING` | proposed |
| `ORACULO_CONTEXT_DENIED` | proposed |
| `ORACULO_PREPARATION_WRITE_DENIED` | proposed |
| `ORACULO_PREPARATION_REVISION_CONFLICT` | proposed |
| `ORACULO_PREPARATION_INTEGRITY_VIOLATION` | proposed |
| `ORACULO_PREPARATION_INPUT_INVALID` | proposed |
| `PRE_DUIMP_ACTION_UNKNOWN` | proposed |
| `PRE_DUIMP_EXTERNAL_TRANSMISSION_BLOCKED` | proposed |
| `PRE_DUIMP_ISOLATION_VIOLATION` | proposed |
| `PRE_DUIMP_SCOPE_DENIED` | proposed |
| `PRE_DUIMP_ENTITLEMENT_DENIED` | proposed |
| `PRE_DUIMP_HITL_REQUIRED` | proposed |
| `PRE_DUIMP_REPLAY_REJECTED` | proposed |
| `PRE_DUIMP_RUNTIME_DISABLED` | proposed |
| `PRE_DUIMP_INSTALLATION_MISSING` | proposed |
| `PRE_DUIMP_INSTALLATION_INACTIVE` | proposed |
| `PRE_DUIMP_INSTALLATION_INVALID` | proposed |
| `PRE_DUIMP_PILOT_GRANT_MISSING` | proposed |
| `PRE_DUIMP_PILOT_GRANT_DISABLED` | proposed |
| `PRE_DUIMP_ACTION_POLICY_DENIED` | proposed |
| `PRE_DUIMP_ACCESS_UNAVAILABLE` | proposed |
| `PRE_DUIMP_PILOT_ACCESS_DENIED` | proposed |
| `PRE_DUIMP_VALUE_SEPARATOR_SUSPECT` | proposed |
| `PRE_DUIMP_VALUE_DIVERGENT` | proposed |
| `PRE_DUIMP_VALUE_FORMAT_INVALID` | proposed |
| `PRE_DUIMP_VALUE_AMBIGUOUS_SEPARATOR` | proposed |
| `PRE_DUIMP_INCOTERM_UNKNOWN` | proposed |
| `PRE_DUIMP_INCOTERM_GROUP_MIXED` | proposed |
| `PRE_DUIMP_LPCO_PER_ITEM_EXCEEDED` | proposed |
| `PRE_DUIMP_LPCO_MODEL_DUPLICATED` | proposed |
| `PRE_DUIMP_UF_FORMAT_INVALID` | proposed |
| `PRE_DUIMP_UF_DIVERGENCE_STATE_SOURCE_REQUIRED` | proposed |
| `PRE_DUIMP_RULE_SOURCE_REQUIRED` | proposed |
| `PRE_DUIMP_RULE_INPUT_INCOMPLETE` | proposed |
| `PRE_DUIMP_DEADLINE_BEFORE_PUBLICATION` | proposed |
| `PRE_DUIMP_DATE_FORMAT_INVALID` | proposed |
| `PRE_DUIMP_ATTRIBUTE_LOCATION_OUTDATED` | proposed |
| `PRE_DUIMP_ATTRIBUTE_LOCATION_NOT_YET_EFFECTIVE` | proposed |
| `PRE_DUIMP_ATTRIBUTE_LPCO_MODEL_MISMATCH` | proposed |
| `PRE_DUIMP_RULE_DATE_REQUIRED` | proposed |
| `PRE_DUIMP_DECLARATION_MODE_NOT_ALLOWED` | proposed |
| `PRE_DUIMP_DECLARATION_MODE_UNKNOWN` | proposed |
| `ORACULO_INPUT_INVALID` | active |
| `ORACULO_SCOPE_DENIED` | active |
| `ORACULO_EXTERNAL_EFFECT_BLOCKED` | active |
| `ORACULO_VISIT_NOT_RESOLVED` | active |
| `ORACULO_CONTENT_INTEGRITY_MISMATCH` | active |
| `ORACULO_ARTIFACT_INTEGRITY_MISMATCH` | active |
| `ORACULO_INSPECTION_REJECTED` | active |
| `ORACULO_VALIDITY_EXPIRED` | active |
| `ORACULO_VALIDITY_NOT_STARTED` | active |
| `ORACULO_TEMPORAL_POLICY_UNRESOLVED` | active |
| `ORACULO_STATUS_REVOKED` | active |
| `ORACULO_STATUS_SUSPENDED` | active |
| `ORACULO_STATUS_UNKNOWN` | active |
| `ORACULO_STATUS_STALE` | active |
| `ORACULO_STATUS_CONFLICT` | active |
| `ORACULO_SOURCE_AUTHORITY_UNRESOLVED` | active |
| `ORACULO_HITL_REQUIRED` | active |
| `ORACULO_APPROVAL_CONTEXT_MISMATCH` | active |
| `ORACULO_APPROVAL_EXPIRED` | active |
| `ORACULO_APPROVAL_REJECTED` | active |
| `ORACULO_INTENT_PAYLOAD_CONFLICT` | active |
| `ORACULO_VISIT_REVISION_CONFLICT` | active |
| `ORACULO_VISIT_TRANSITION_DENIED` | active |
| `ORACULO_EVIDENCE_REQUIRED` | active |
| `ORACULO_SNAPSHOT_MISMATCH` | active |
| `ORACULO_COMMIT_OUTCOME_UNKNOWN` | active |
| `ORACULO_COMMIT_FAILED_NO_EFFECT` | active |
| `ORACULO_EXECUTION_AUTHORITY_LOST` | active |
| `ORACULO_VERIFICATION_NOT_SATISFIED` | active |
| `ORACULO_TEMPORAL_INCOHERENCE` | active |
<!-- reason-code-canon:end -->

## Alcance inicial do checker

Os arquivos-alvo são explicitamente declarados em
`REASON_CODE_CANON_TARGETS`:

- `packages/core/src/reasons/reasonCatalog.ts`;
- `docs/ops/reason-codes-catalog.md`;
- `apps/api/src/services/imob/control/imobReasonCodeCatalog.ts`;
- `apps/api/src/routes/imobCrmSchemas.ts`;
- `apps/api/src/types/chatVerticalHandoffV2Contract.ts`;
- `contracts/chat/vertical.reason_codes.v1.json`;
- `apps/api/src/services/runGovernanceMetadata.ts`;
- `scripts/tests/checkReasonCodeCanon.test.ts`.

O RC-0 não varre todo o runtime. Receipt Canon, ledger, execution evidence,
MCP DB, RBAC, notification e demais testes/fontes permanecem fora do scanner
global inicial. Ampliar esse alcance é dívida futura consciente, para evitar
um baseline ruidoso e impossível de revisar neste PR.

## Enforcement no portão de main

O checker nasce informativo: ele não está entre os required checks atuais.
Após o merge do RC-0, torná-lo required no ruleset
`main-protection-hard-gates` é decisão autenticada de Carlos Alberto Merlo.
Este PR não altera ruleset, branch protection ou workflow.

## Oráculo SC CI1 — histórico de propostas no commit d1f1024 (2026-09-23)

| Finding | Token proposto | Destino | Resultado candidato |
| --- | --- | --- | --- |
| RV01 | ORACULO_INPUT_INVALID | REQUEST_ERROR | Sem C5 |
| RV02 | ORACULO_SCOPE_DENIED | REQUEST_ERROR | Sem C5 |
| RV03 | ORACULO_EXTERNAL_EFFECT_BLOCKED | REQUEST_ERROR | Sem C5 |
| RV04 | ORACULO_VISIT_NOT_RESOLVED | REQUEST_ERROR | Sem C5 |
| RV05 | ORACULO_CONTENT_INTEGRITY_MISMATCH | C5 | DENIED |
| RV06 | ORACULO_ARTIFACT_INTEGRITY_MISMATCH | C5 | DENIED |
| RV07 | ORACULO_INSPECTION_REJECTED | C5 | DENIED |
| RV08 | ORACULO_VALIDITY_EXPIRED | C5 | DENIED |
| RV09 | ORACULO_VALIDITY_NOT_STARTED | C5 | DENIED |
| RV10 | ORACULO_TEMPORAL_POLICY_UNRESOLVED | C5 | REVIEW_REQUIRED |
| RV11 | ORACULO_STATUS_REVOKED | C5 | DENIED |
| RV12 | ORACULO_STATUS_SUSPENDED | C5 | DENIED |
| RV13 | ORACULO_STATUS_UNKNOWN | C5 | REVIEW_REQUIRED |
| RV14 | ORACULO_STATUS_STALE | C5 | REVIEW_REQUIRED |
| RV15 | ORACULO_STATUS_CONFLICT | C5 | REVIEW_REQUIRED |
| RV16 | ORACULO_SOURCE_AUTHORITY_UNRESOLVED | C5 | REVIEW_REQUIRED |
| RV17 | ORACULO_HITL_REQUIRED | C5 | REVIEW_REQUIRED |
| RV18 | ORACULO_APPROVAL_CONTEXT_MISMATCH | C5 | REVIEW_REQUIRED |
| RV19 | ORACULO_APPROVAL_EXPIRED | C5 | REVIEW_REQUIRED |
| RV20 | ORACULO_APPROVAL_REJECTED | C5 | DENIED |
| RV21 | ORACULO_INTENT_PAYLOAD_CONFLICT | REQUEST_ERROR | Sem C5 |
| RV22 | ORACULO_VISIT_REVISION_CONFLICT | C5 | CONFLICT |
| RV23 | ORACULO_VISIT_TRANSITION_DENIED | C5 | DENIED |
| RV24 | ORACULO_EVIDENCE_REQUIRED | C5 | DENIED |
| RV25 | ORACULO_SNAPSHOT_MISMATCH | C5 | REVIEW_REQUIRED |
| RV26 | ORACULO_COMMIT_OUTCOME_UNKNOWN | TRACKING | Sem C5 |
| RV27 | ORACULO_COMMIT_FAILED_NO_EFFECT | C5 | FAILED |
| RV28 | ORACULO_EXECUTION_AUTHORITY_LOST | REQUEST_ERROR | Sem C5 |
| FT03_NOT_VERIFIED_MAPPING_PENDING | ORACULO_VERIFICATION_NOT_SATISFIED | C5 | DENIED |
| FT03_TEMPORAL_MAPPING_PENDING | ORACULO_TEMPORAL_INCOHERENCE | C5 | REVIEW_REQUIRED |

No commit d1f1024, todos os tokens desta seção tinham status `proposed`. Owner: Carlos Alberto Merlo / Oráculo SC. Naquele commit não havia approver/evidenceRef de ativação preenchidos. A [matriz para ratificação](oraculo-negative-mapper-proposal.md) descreve escopo e limites. Naquela proposta, nenhuma entrada active foi alterada.

## Oráculo CI1 — candidato local de ativação para PR dedicado

A matriz foi ratificada na sessão; owner/approver: Carlos Alberto Merlo. A promoção local a active é restrita à simulação e está preparada para PR dedicado, ainda não publicado/mesclado. A fonte e os limites da aprovação estão em [registro da ratificação](oraculo-negative-ratification.md). A seção de propostas anterior descreve o estado histórico do commit d1f1024.
