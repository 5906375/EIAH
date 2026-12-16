# Ajuste ao repositório editorial efetivamente criado

Status: **parcial**. A API do GitHub confirmou o repositório editorial EIAH-NEWS como privado e vazio antes da inicialização. O nome difere da proposta inicial; o dispatcher e o template foram ajustados ao destino real. A chave e o envio não foram configurados.

`tests.log` e `validation.json` registram a execução real de 12 testes locais com SQLite em memória. O teste adicional mostra que o repositório privado autorizado ultrapassa a verificação de destino e chega à validação do arquivo. Repositório público e outro privado continuam recusados. Não é uma transferência de rede.

O workflow exige também NEWS_TRANSPORT_ENABLED=true; o valor não é configurado nesta preparação. Preservam-se os logs e identidades históricos de 15/12/2026. Os novos hashes identificam as fontes desta revisão, sem atribuir os resultados antigos ao novo conteúdo.

Não houve migration de produção, deploy Cloudflare, configuração de Secrets, envio de e-mail ou recebimento real de rascunho no News. A disponibilidade do conector na execução agendada continua pendente de teste. Código público e transporte privado serão propostos em PRs separados, sem merge operacional nesta etapa.

Agentes envolvidos: um Codex, sem delegação.
