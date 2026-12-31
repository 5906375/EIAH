# SWARM-07 · Confirmação humana na Web

Aprovar, adotar, rejeitar e reexecutar usam as rotas originais. O cliente preserva a prova explícita e o provedor instalado por setRunDecisionProofProvider. Na ausência deles, usa a janela interativa configurada. Sem autorizador disponível, nenhuma decisão é enviada. Feedback e cancelamento mantêm seus contratos.

## Configuração e fronteiras de confiança

- O build Web deve apontar VITE_RUN_DECISION_AUTHORIZER_URL para uma única página HTTPS em origem dedicada e confiável, sem parâmetros, fragmentos ou credenciais. Não usar uma origem com conteúdo de terceiros ou redirecionamento aberto. A página deve poder se comunicar com window.opener. A Web requer contexto seguro.
- A API continua usando EIAH_RUN_DECISION_PUBLIC_KEY_PEM e EIAH_RUN_DECISION_AUDIENCE. A chave privada pertence exclusivamente ao emissor interativo. Nunca enviá-la para a Web ou para a API de Runs.
- GET /runs/:id/decision-context exige runs.approve, sessão direta, membro ativo e permissão individual. Devolve identificadores, revisão e audiência sem token de acesso nem chave. Esses dados são informações de vinculação, nunca prova de identidade.
- O emissor deve autenticar a pessoa de forma independente, conferir a sessão e a Run em fonte confiável, apresentar a operação, a revisão e o conteúdo exato e exigir consentimento explícito. Recusar divergências. Não assinar automaticamente mensagens recebidas da Web.

## Mensagens

Usar postMessage com origem explícita nos dois sentidos. O emissor deve validar a origem autorizada da Web e a identidade de window.opener. A Web confere a janela, origem, identificador aleatório da interação e sessão atual.

1. O emissor envia `{type:"eiah.decision.ready.v1"}` após instalar o receptor.
2. A Web responde `{type:"eiah.decision.request.v1",id,binding,operation,body}`. O campo body é uma string JSON com os bytes do POST. As operações são approve, adopt, reject e replay.
3. Após confirmar, o emissor produz a prova conforme apps/api/src/services/runDecisionAuthority.ts. A entrada Ed25519 é o JSON UTF-8 de `["EIAH/run-human-decision/v1",audience,tenantId,workspaceId,userId,tokenId,scope,operation,runId,revision,sha256Hex(body),nonce,issued,expires]`. Nonce aleatório com 16 bytes em hexadecimal minúsculo. Instantes em milissegundos e validade máxima de 120 segundos.
4. Devolver `{type:"eiah.decision.proof.v1",id,proof}` com `v1.nonce.issued.expires.signatureBase64url`, ou `{type:"eiah.decision.cancel.v1",id}`. A janela principal encerra a interação. Não registrar ou persistir a prova.
5. A API continua soberana sobre a autorização, assinatura, escopo, revisão e consumo único. Em falha de resposta, consultar o histórico antes de repetir.

## Limite de aceite

Os testes usam chaves efêmeras e dublês. A homologação requer emissor independente configurado, prova das quatro operações com usuário autorizado e negativas por revogação, sessão trocada, expiração e reutilização. Este código não instala o emissor, não concede permissões e não ativa o piloto.
