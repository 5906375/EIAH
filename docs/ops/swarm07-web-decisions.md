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

## Emissor próprio opcional

O Perfil em Membros informa o vínculo ativo e a permissão individual runs.approve da função da organização. A lista de funções do workspace não pode conceder essa permissão. A API mantém a política HTTP, a verificação do solicitante ou gestor conforme a Run e a recusa de delegação.

O processo apps/api/decision-issuer/server.mjs fica separado dos processos Web e API. Não há inicialização automática. A origem dedicada precisa de TLS com host preservado, limitação de requisições, sem registro de corpos e sem conteúdo adicional. O processo escuta somente em 127.0.0.1:8791. Usar uma instância por fluxo, pois cada desafio vive em memória por até 90 segundos. A prova de decisão vale 30 segundos. Perda do processo ou falha de leitura exige nova confirmação.

- DECISION_WEB_ORIGIN e DECISION_ORIGIN são origens HTTPS distintas sem barra final. VITE_RUN_DECISION_AUTHORIZER_URL aponta para a raiz da segunda.
- DECISION_PRIVATE_KEY_FILE é um arquivo protegido Ed25519 exclusivo do emissor. A chave pública correspondente e a audiência devem coincidir com as da API.
- DECISION_READONLY_URL requer papel dedicado de leitura restrito às colunas consultadas em server.mjs. Nunca conceder acesso ao valor do token, escrita ou propriedade das tabelas.
- No modo anterior, sem EIAH_PASSKEY_MODE, DECISION_CREDENTIALS_FILE contém um array JSON com tenantId, workspaceId, userId, id (credential ID base64url), handle (user handle base64url) e publicKey (PEM SPKI P-256). Provisionamento individual prévio verificado por administrador no RP exato da origem dedicada. Uma credencial por vínculo, sem compartilhamento. Proteger a integridade do arquivo. Para revogar, retirar o grant, remover a entrada e reiniciar o emissor. Nenhuma chave é cadastrada pela janela de decisão.
- A janela exibe o conteúdo e exige clique e WebAuthn com verificação pessoal. Suporte restrito a ES256 sem extensões e desafio único. Não há monitoramento persistente do contador do autenticador. O servidor reconfere sessão, vínculo, grant e revisão na emissão. A API valida novamente a prova ao consumir.

## Perfil → Segurança (opcional, desativado por padrão)

Requer revisão e instalação separada de apps/api/decision-issuer/passkeys.sql em PostgreSQL. Sem DDL no bootstrap. Configurar EIAH_PASSKEY_MODE=profile tanto na API quanto no emissor e DECISION_ORIGIN idêntica, HTTPS e sem barra final. Remover DECISION_CREDENTIALS_FILE no emissor gerenciado. Reservar essa origem inteira ao emissor. Servir também /manage e /manage.js. O Perfil não altera grants. Rejeitar origens não confiáveis e limitar tentativas no proxy. Redigir corpos das requisições em toda a infraestrutura.

Usar papéis distintos sem propriedade das tabelas, com USAGE no esquema decision_keys e somente os privilégios necessários.

- Emissor somente leitura nas colunas ref, tenant_id, workspace_id, user_id, rp, credential_id, handle, public_key e revoked_at de credentials, além das leituras da sessão e autorização.
- API com SELECT e INSERT em credentials, UPDATE apenas em revoked_at, SELECT e UPDATE(used_at) em invites e DML em requests. Nenhuma permissão para emitir convites. Restringir alterações de revogação a transições de NULL para data. Não permitir remoção de registros de credenciais.
- Operação administrativa separada com INSERT em invites, SELECT de identificadores e estado de credentials, UPDATE(revoked_at) somente para recuperação. Auditar acesso. Remover desafios expirados e convites vencidos conforme retenção administrativa.

Após confirmar a identidade por canal independente, o operador usa um terminal privado sem gravação com DECISION_OPERATOR_URL e executa `node apps/api/decision-issuer/operator.mjs invite TENANT WORKSPACE USER`. Entregar o código apenas ao titular por canal protegido. Validade de dez minutos. Somente o resumo SHA-256 fica no banco. Uma sessão da Web sozinha não pode emitir o código. Não inserir segredos em URL, logs, issues ou conversas.

O titular com vínculo ativo e runs.approve usa Perfil → Segurança. A janela dedicada solicita criação e em seguida prova de posse com verificação de usuário. A API confere ambas, consome o convite e grava apenas material público em uma operação atômica. Desafios duram dois minutos e pertencem à sessão. A primeira confirmação pode deixar uma chave no dispositivo se a segunda falhar. Nesse caso consultar o vínculo antes de repetir.

Há uma chave ativa por usuário, organização e workspace. Revogar exige nova confirmação com a própria chave e vínculo ativo, inclusive após perda de runs.approve. Se o dispositivo for perdido, verificar a identidade e usar `node apps/api/decision-issuer/operator.mjs lost TENANT WORKSPACE USER REF` com a referência completa consultada pelo operador. Encerrar sessões comprometidas separadamente. O recadastro exige novo convite emitido após a revogação. A revogação não apaga a chave do dispositivo.

No modo gerenciado o cabeçalho é v2.ref.nonce.issued.expires.signatureBase64url. A mensagem assinada troca o primeiro campo por EIAH/run-human-decision/v2 e insere ref antes da audiência. A API recusa v1 nesse modo e bloqueia a linha ativa durante o consumo da prova. Revogar impede consumir provas ainda pendentes após a revogação. Operações já autorizadas não são desfeitas. Não reativar credenciais antigas ao trocar de modo. Suspender decisões e rotacionar o par do emissor em uma reversão.

## Limite de aceite

Os testes usam credenciais efêmeras e simulação do navegador e dos leitores. A homologação ainda requer provisionamento confiável, revisão de segurança, verificação de permissões no PostgreSQL e ensaio HTTPS em navegador com chave real nas quatro operações. Sem concessão automática, deploy ou ativação.
