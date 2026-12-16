# Entrada editorial EIAH News — piloto de transporte

Código e documentação de integração autorizados para o repositório público EIAH. **Nenhum rascunho editorial real, credencial, exportação de conversa ou dado de produção acompanha este diretório.**

## Comportamento

O radar existente prepara o briefing no ChatGPT e um JSON editorial. O transporte proposto escreve o JSON exclusivamente no repositório **privado** `5906375/EIAH-NEWS`. Um workflow por evento de push (sem cron) o envia ao receptor Cloudflare. O receptor só cria rascunhos privados no D1 existente; revisão, aprovação e publicação continuam no painel autenticado.

Estado: preparação. O repositório privado já foi criado e verificado por API em 16/12/2026. Deploy, Secrets e teste integrado continuam pendentes. Nenhuma nova coleta/agendamento é criada. O agendamento Pré-DUIMP foi ajustado separadamente para gerar JSON e declarar ausência de transporte enquanto não houver conector/recibo.

## Separação de superfícies

| Superfície | Conteúdo |
| --- | --- |
| EIAH público, `ops/news-bridge/` | Código genérico, testes sintéticos e documentação |
| EIAH-NEWS privado, `exports/preduimp/AAAA-MM-DD.json` | Somente rascunho editorial de fontes públicas, ainda sem aprovação |
| Secrets do GitHub e Cloudflare | Chave de importação; nunca em arquivo Git ou prompt |
| News D1 e painel | Rascunho privado, trilha de criação e aprovação humana |
| News público | Somente revisão explicitamente aprovada e publicada pelo responsável |

O template permanece em `ops/news-bridge/templates/`, fora de `.github/workflows/`: não ativa transporte no repositório público. O job e `dispatch.mjs` bloqueiam repositórios públicos e qualquer repositório diferente de `5906375/EIAH-NEWS`, antes da leitura de arquivos editoriais. O código do Worker não tem cron, pesquisa, login, leitura de edições, método de aprovação ou método de publicação.

## Contrato de recebimento

`POST /ingest`, com `Content-Type: application/json`, `X-EIAH-Radar: preduimp` e `Authorization: Bearer <chave>`. Secret `NEWS_IMPORT_KEYS` do Worker: JSON mapeando `preduimp` para uma chave aleatória hexadecimal de 32 bytes. Ela não é a senha administrativa.

Objeto JSON v1, somente estes campos:

- `schema_version`: 1;
- `radar_id`: `preduimp`;
- `external_id`: `preduimp:AAAA-MM-DD` da execução em America/Sao_Paulo;
- `generated_at`: horário ISO8601 real com fuso;
- `public_sources_only`: true;
- `status`: `draft` ou `no_update`;
- `content`: null para no_update, ou edição abaixo.

Edição: `date` DD/MM/AAAA da execução, `vertical` Logística & Comex, `title` até 240 caracteres, `summary` até 2000, `articles` de 1 a 12 e `texts`. Artigo: `date`, `status`, `title`, `body` até 6000, `impact`, `source` e `url` HTTPS pública. Campos restantes do artigo limitados a 2000 caracteres. Canal em texts: Grupos, LinkedIn, Instagram, TikTok / Reels ou YouTube, cada um até 15000 caracteres. Somente incluir os canais preparados. O documento total é limitado a 100000 caracteres após normalização; requisição limitada a 150000 bytes.

No_update registra um recibo sem inventar edição. Recebimentos novos usam HTTP 201; reenvios idempotentes, HTTP 200. O mesmo identificador com conteúdo diferente retorna 409 e exige revisão. Não sobrescrever silenciosamente o JSON do mesmo dia. Os recibos não autorizam publicação.

Deduplicação exata por radar e conjunto de campos dos artigos, sem depender da ordem; não é deduplicação semântica ou entre radares. Se hoje a rotina disser no_update e uma nova execução no mesmo dia trouxer matéria, o mesmo external_id terá conflito: tratar manualmente, sem substituir a decisão anterior automaticamente.

## Instalação proposta após aprovação operacional

1. Confirmar `5906375/EIAH-NEWS` com visibilidade **Private**, branch main e README; o repositório já foi criado, e o conector desta sessão possui acesso confirmado. Confirmar também o acesso na execução agendada. Não converter o EIAH público em privado.
2. Aplicar `migration.sql` no D1 editorial existente. Ela adiciona apenas `news_import_receipts` e `news_import_limits`. `schema-base-test.sql` é fixture para testes; não é migration de produção.
3. Criar Worker separado para o receptor; copiar `receiver.mjs`, vincular `NEWS_DB` ao banco editorial e configurar Secret `NEWS_IMPORT_KEYS`. Conferir o schema editorial implantado antes da aplicação. Não substituir o Worker do site nem o login.
4. No repositório privado, copiar `receiver.mjs`, `send-draft.mjs` e `dispatch.mjs` para `bridge/` e o template para `.github/workflows/news-draft.yml`. Preservar a identidade da revisão de código instalada. Manter NEWS_TRANSPORT_ENABLED desativada até a configuração e o teste controlado. Configurar variável NEWS_IMPORT_URL com endpoint HTTPS real terminado em /ingest e Secret NEWS_IMPORT_KEY com a chave do radar. Confirmar ausência de credenciais em logs.
5. Confirmar a visibilidade privada pelo GitHub, configurar a variável NEWS_TRANSPORT_ENABLED=true e executar uma transferência controlada de rascunho. Verificar recibo, D1 e painel. Não publicar o teste. Confirmar que o conector também está disponível na execução agendada do ChatGPT.
6. Somente após esses passos, configurar no prompt existente o repositório/branch/caminho reais e a gravação pelo conector. Um commit Git não é prova de recebimento: consultar resultado do workflow e recibo positivo.

A CLI genérica `send-draft.mjs arquivo.json` usa NEWS_IMPORT_URL e NEWS_IMPORT_KEY do ambiente. Não colocar chaves em argumentos ou URLs. Os Secrets do transporte não são fornecidos ao modelo. Sem conector ou execução disponível, o radar deve entregar o JSON no chat e declarar transferência não executada, sem refazer pesquisa ou afirmar sucesso.

## Limites de evidência e segurança

`public_sources_only=true` é declaração do produtor, não detector de dados pessoais. A validação bloqueia alguns links privados, mas não prova que o texto deriva apenas de fontes públicas. Não enviar relatório completo, mensagens/resumos de grupos, anexos internos ou contatos. Revisão humana continua obrigatória.

O binding D1 tem acesso técnico ao banco. A limitação a rascunhos é implementada pelo receptor, não por papel SQL. O componente é um adaptador editorial externo, sem acesso ao runtime operacional, tenants, workspace, billing, transmission de DUIMP ou arquitetura cognitiva. Não altera o estado operacional da vertical Pré-DUIMP. Não há API de IA, envio de e-mail ou recuperação de senha neste componente.

Node 24 para testes locais com SQLite embutido e para a CLI. Sem dependências de pacote. Não foram executados gates integrais do monorepo, CI remoto, Cloudflare ou provedores reais nesta preparação.

```text
node --test ops/news-bridge/bridge.test.mjs ops/news-bridge/dispatch.test.mjs
```
