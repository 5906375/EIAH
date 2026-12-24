# P3.2.1 — Homologação da descoberta semântica (executor isolado)

> **Escopo P3-D.8 · referência histórica de `4c304c1d`.** Nesta seleção, a homologação é offline.
> O executor de linha de comando e o replay da fase B descritos abaixo continuam fora da branch.
> Os comandos e as tarifas da proposta original não foram validados para uso operacional.
> Não forneça credenciais nem execute inferências reais nesta etapa.

## Verificação local da seleção

Na raiz do repositório com as dependências instaladas, execute os testes direcionados.

```sh
TSX_TSCONFIG_PATH=tsconfig.base.json node --import tsx --test apps/api/src/tests/p3d8-offline.test.ts
python3 -B -m unittest discover -s ops/runtime-validation/p26 -p test_p3d8_offline.py
```

A guarda atua sobre `net.Socket.prototype.connect` enquanto instalada no processo de teste.
O cálculo usa o catálogo local e não grava débitos. A validação de nomes trata um único
componente POSIX. A verificação de idade não renova a evidência nem comprova o isolamento.
Os diretórios `local/` da validação e das etapas P2 e P2.6 ficam fora do versionamento
para arquivos novos. A regra não apaga nem remove arquivos já rastreados.

## Proposta original preservada

Status: **proposta preparada; inferência real NÃO executada**. Classificação: INTERNAL.

Executor fora do runtime de validação (não altera `p2-preload.mjs`, `p2_env.py`, isolamento, firewall, systemd, volumes,
containers, bancos ou selos). Reutiliza a cadeia oficial da EIAH:

`readDiscoveryGovernanceConfig` → `interpretFrontDoorDiscovery` → `createFrontDoorDiscoveryInterpreter` (mesma composição
da rota `POST /api/front-door/discovery`) → `executeLlmStep` → `runCompletion` → `LLMRegistry` → adapter do provider.
`getAgentProfile` é consultado com cliente sintético somente leitura (sem banco). Fase B: o resultado estruturado passa pelo
engine real da EIAH (`replayDiscoveryHomologation`) para rota, recomendação, estados do catálogo e `shouldCreateRun`.

Arquivos:

- `apps/api/src/homologation/frontDoorDiscoveryHomologation.ts` — cenários, validação de configuração, orçamento, ledger.
- `apps/api/src/homologation/runFrontDoorDiscoveryHomologation.ts` — CLI (simulação padrão; real desabilitado).
- `apps/api/src/homologation/outboundGuard.ts` — guarda de saída do processo (simulação: nenhuma conexão).
- `apps/web/src/components/agents/frontDoorDiscoveryHomologationReplay.ts` + `ops/runtime-validation/p321/replay-discovery-engine.mts` — fase B.

## Modelo proposto para a primeira inferência

`openai:gpt-6-luna`, `reasoning_effort=none`, Chat Completions, `max_completion_tokens=350`, tentativa única.
`gpt-4.1`/`gpt-4.1-mini` estão **deprecated** (desligamento em 14/01/2027; substituto oficial `gpt-6-luna`) — fonte:
<https://developers.openai.com/api/docs/deprecations>, consultada em 2026-12-21.

Preços oficiais (Standard, contexto curto, por 1M tokens; <https://developers.openai.com/api/docs/models/gpt-6-luna>):
entrada US$ 0,10; entrada em cache US$ 0,01; saída US$ 0,50. Raciocínio é cobrado como saída e fica limitado pelo
`max_completion_tokens` (com `none`, não há raciocínio).

## Orçamento da homologação

- Até 9 chamadas; 1 tentativa por cenário; sem retries (`retries: 1`).
- Teto por chamada US$ 0,01; teto global US$ 0,10 (configuração só pode reduzir).
- Quatro grandezas distintas (não se confundem):
  - **Estimativa conservadora** (pré-envio): bytes UTF-8 do texto efetivamente enviado (prompt de sistema + prompt do
    usuário após o mascaramento canônico) + 32 tokens de margem para o formato de 2 mensagens, mais o teto de saída
    (350). Vale sob hipóteses documentadas — H1: tokenizador BPE de nível de byte; H2: overhead ≤ 32 tokens (hipótese
    conservadora, sem garantia documentada para o modelo/formato). **Não** é limite matematicamente garantido.
  - **Limite financeiro configurado**: US$ 0,01 por chamada e US$ 0,10 no total (tetos da autorização), mais o limite
    de tokens por solicitação da finalidade.
  - **Garantia efetiva de consumo**: **não existe** offline; o consumo real só é conhecido após a resposta do provider.
    O controle efetivo é: orçamento previamente validado segundo a estimativa conservadora e as hipóteses documentadas;
    conferência do uso informado após cada chamada, interrompendo as seguintes se a estimativa for excedida; limite de
    gasto no projeto do provider (procedimento da credencial).
  - **Consumo observado pelo provider**: tokens informados na resposta × preços configurados, registrado no ledger;
    conferência final contra o painel de uso do provider (manual).
- Modo real: a bateria inteira precisa ter **orçamento previamente validado segundo estimativa conservadora e hipóteses
  documentadas** antes da primeira chamada (tokens por solicitação, custo por chamada, número de chamadas e custo total,
  somando o ledger anterior); sem essa validação, nada é enviado. Cada cenário também é conferido antes do envio.
- Limite de tokens por solicitação: **3.700 exclusivamente na homologação** (maior total estimado entre os 9 cenários =
  3.614). O **padrão de produção permanece 2.500**: com a estimativa atual, ele **bloqueia os cenários atuais** por
  orçamento (fail-closed) e deverá ser avaliado antes de qualquer ativação operacional da descoberta.
- A inferência real permanece **bloqueada** até autorização específica e atendimento das condições financeiras acima.
- Consumo efetivo: estimado por chamada a partir dos tokens informados pelo provider × preços configurados; registrado no
  ledger (JSONL, 0600, append-only). Conferência final contra o painel de uso do provider é manual.

## Procedimento seguro da credencial (manual, pelo proprietário)

1. Gerar no painel do provider uma chave **dedicada** a esta homologação, com limite de gasto no projeto (sugestão:
   US$ 1) e, se disponível, restrita ao modelo `gpt-6-luna`. Não reutilizar chaves de outros projetos/ambientes.
2. Criar diretório privado fora de qualquer repositório Git e o arquivo, sem colar a chave no terminal compartilhado,
   no chat, em logs ou em arquivos versionados:

   ```bash
   install -d -m 0700 "$HOME/.config/eiah-homologation"
   install -m 0600 /dev/null "$HOME/.config/eiah-homologation/openai.env"
   # editar com um editor local e gravar uma única linha: OPENAI_API_KEY=<valor>
   ```

3. O executor recusa: caminho relativo, link simbólico, dono diferente, modo ≠ 0600, diretório ≠ 0700, arquivo dentro de
   repositório Git, chave de outro provider, chave herdada do ambiente. Nunca imprime valor, fragmento, comprimento ou hash.
4. Após a homologação: revogar a chave no painel e remover o arquivo.

## Comando único (somente após autorização específica)

```bash
set -euo pipefail
umask 077
cd /home/jusall/projects/EIAH_RUNTIME_VALIDATION/apps/api
P=$(mktemp -d /tmp/eiah-p321-real.XXXXXX)
env -i HOME="$HOME" PATH="$PATH" \
  EIAH_HOMOLOGATION_MODE=real \
  EIAH_HOMOLOGATION_CONFIRM=EIAH_P321_I_AUTHORIZE_REAL_INFERENCE \
  EIAH_HOMOLOGATION_SECRET_FILE="$HOME/.config/eiah-homologation/openai.env" \
  EIAH_HOMOLOGATION_LEDGER="$HOME/.config/eiah-homologation/ledger.jsonl" \
  EIAH_DISCOVERY_LLM_ENABLED=true EIAH_DISCOVERY_LLM_MODEL=openai:gpt-6-luna EIAH_DISCOVERY_LLM_REASONING_EFFORT=none \
  EIAH_DISCOVERY_LLM_ALLOWED_PROVIDERS=openai \
  EIAH_DISCOVERY_LLM_PRICE_INPUT_PER_MTOK_USD=0.10 EIAH_DISCOVERY_LLM_PRICE_OUTPUT_PER_MTOK_USD=0.50 \
  EIAH_DISCOVERY_LLM_MAX_COST_USD_PER_REQUEST=0.01 EIAH_DISCOVERY_LLM_RATE_PER_MINUTE=9 \
  EIAH_DISCOVERY_LLM_MAX_TOKENS_PER_REQUEST=3700 EIAH_HOMOLOGATION_MAX_CALLS=1 \
  node --import tsx src/homologation/runFrontDoorDiscoveryHomologation.ts --out "$P/run" --scenario S1-advogado
cd ../..
TSX_TSCONFIG_PATH=apps/web/tsconfig.json node --import tsx ops/runtime-validation/p321/replay-discovery-engine.mts \
  "$P/run/HOMOLOGATION_RESULTS.json" "$P/run/ENGINE_REPLAY.json"
```

Saída de rede permitida no modo real: somente `api.openai.com:443`. Nenhum banco, nenhum dado de cliente.

Primeira homologação real: o executor exige `--scenario S1-advogado` (exatamente um cenário, conteúdo idêntico ao
canônico) e `EIAH_HOMOLOGATION_MAX_CALLS=1`; qualquer outra seleção é recusada antes do envio. Os demais cenários
dependem de autorização posterior.

## Critérios de aceite da primeira inferência real

Por cenário: `classification=semantic_real`; `completionId`, `requestId` e `modelUsed` presentes; tokens > 0; custo
efetivo estimado ≤ US$ 0,01; critérios do cenário aprovados; na fase B, `shouldCreateRun === false`, sem Economy,
estados exibidos iguais aos do catálogo. Qualidade da recomendação: revisão humana. Simulação nunca conta como homologação.

## Integração futura no runtime oficial (proposta, não aplicada)

Os bloqueios `P2_OPERATION_DISABLED` (fronteira HTTP) e `VALIDATION_OUTBOUND_TCP_DENIED` (guarda TCP) do `p2-preload.mjs`
permanecem. A integração exige, com autorização e novo selo: (1) liberar somente `POST /api/front-door/discovery`;
(2) liberar somente `api.openai.com:443` quando `EIAH_DISCOVERY_LLM_ENABLED=true`; (3) incluir no allowlist de
`validation_env.py` apenas as variáveis `EIAH_DISCOVERY_LLM_*` e a credencial do provider autorizado, lida de arquivo
privado; (4) selar `packages/contracts/dist`, `packages/core/dist` e o bundle candidato (o `dist-p2` vigente importa
`@eiah/contracts` e `@eiah/core` em runtime, fora do manifesto atual).

## P3.2.2 — Structured Outputs, observabilidade, governança e fallback (offline; segunda inferência NÃO executada)

Mapeamento normativo: "Princípio transversal de entrada semântica" (roadmap, §DoD P4/§4) sob o Front Door único
(ADR-010). "P3.2.x" é rótulo operacional desta frente; no roadmap, P3 = Economy hardening.

- **Saída estruturada obrigatória** na descoberta: `response_format` `json_schema` estrito (Chat Completions), projeção
  versionada `front_door_discovery.v1` do contrato canônico (`packages/contracts`). Padrão de texto seguro e proibição de
  objetivos duplicados permanecem só no Zod. Provider/modelo sem `json_schema_strict` é recusado antes do envio.
- **Diagnóstico sanitizado**: `empty`, `no_json`, `json_parse`, `structure`, `semantic`, além de `refusal` (recusa
  explícita) e `incomplete` (`finish_reason=length` ou `content_filter`); apenas códigos e caminhos permitidos.
- **Estimativa conservadora sob hipóteses documentadas** (H1/H2): o JSON Schema enviado (1.573 bytes) entra na
  estimativa. S1: 4.837 de entrada + 350 de saída = **5.187 tokens** (antes 3.614; pior caso ≈ US$ 0,000659).
  Com o **limite efetivo vigente de 3.700**, a segunda inferência é **bloqueada antes do envio**.
  **PROPOSTA PENDENTE DE AUTORIZAÇÃO:** `maxTokensPerRequest` 5.300 só para esta homologação. Limites efetivos não foram
  alterados; teto financeiro de US$ 0,01 por chamada preservado.
- **Autorização vinculada** (modo real): manifesto JSON privado criado manualmente pelo proprietário (0600, diretório
  0700, fora do Git), com `authorizationId`, `scenarioId` (S1), `provider`, `model`, `schemaVersion`, `maxCalls` (1),
  `maxAttempts` (1), `maxCostPerCallUsd`, `maxTotalCostUsd`, `maxTokensPerRequest`, `issuedAt` e `expiresAt`. O
  identificador vem do manifesto (é rastreabilidade, não autorização); identificador presente no ledger é recusado;
  limites acumulados (9 chamadas, US$ 0,10) somam todas as autorizações, inclusive a primeira inferência (preservada).
  Nenhum manifesto real foi gerado nesta etapa.
- **Ledger**: reserva `pending` antes do envio + `final` depois; pendente sem final = tentativa indeterminada (conta pelo
  pior caso) e bloqueia novos envios até reconciliação. Trava exclusiva do ledger envolve leitura, execução e registro.
- **Variáveis obrigatórias do modo real na implementação vigente**: `EIAH_HOMOLOGATION_MODE=real`,
  `EIAH_HOMOLOGATION_CONFIRM`, `EIAH_HOMOLOGATION_SECRET_FILE`, `EIAH_HOMOLOGATION_LEDGER`,
  `EIAH_HOMOLOGATION_AUTHORIZATION_FILE`, `EIAH_HOMOLOGATION_MAX_CALLS=1`, `EIAH_DISCOVERY_LLM_ENABLED=true`,
  `EIAH_DISCOVERY_LLM_MODEL`, `EIAH_DISCOVERY_LLM_ALLOWED_PROVIDERS`, preços e teto por solicitação, além de
  `--scenario S1-advogado`. `EIAH_HOMOLOGATION_AUTHORIZATION_ID` **não** é usada (o identificador está no manifesto).
  `EIAH_HOMOLOGATION_SIMULATED_FAULT` é proibida no modo real.
- **Fallback contextual e limitação funcional**: inventário da biblioteca proprietária (Help Dictionary, taxonomia pública,
  `eiahHelpKnowledge`, resolvers jurídico/IMOB/especialistas, `semantics.ts`) não encontrou reconhecedor confiável da
  profissão do usuário; `EIAH_CONVERSATION_LIBRARY_v1` existe apenas como proposta documental (não versionada). Sem
  interpretação válida, a EIAH não reconhece a profissão declarada em texto livre: oferece a escolha de área como opção
  e preserva contexto já confirmado (opção canônica ou perfil validado). Fundamento: roadmap — validadores
  determinísticos atuam "posteriormente ... sem substituir a interpretação semântica"; proibido "fallback silencioso que
  converta interpretação incerta".
- **Comando da segunda inferência**: o do item "Comando único", acrescido de
  `EIAH_HOMOLOGATION_AUTHORIZATION_FILE=<manifesto do proprietário>` e do `EIAH_DISCOVERY_LLM_MAX_TOKENS_PER_REQUEST`
  que o proprietário decidir — somente após autorização expressa.
