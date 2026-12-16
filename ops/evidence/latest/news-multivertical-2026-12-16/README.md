# News — ampliação multivertical, 16/12/2026

Classificação: código genérico e evidência sintética PUBLIC, no escopo da conexão editorial autorizada pelo proprietário. Status operacional: parcial. Executor: Codex, sem subagentes.

Baseline: componente do piloto na revisão 5218de9dc77afa74d31f71a06c3a8022d2ed678a. Receptor e contrato preservados. Ampliação delimitada a dispatcher, template, testes e documentação, sem Core/API/Web/Prisma, migrations de produção ou mudança na aprovação humana.

Execução real local: node --test ops/news-bridge/bridge.test.mjs ops/news-bridge/dispatch.test.mjs. Código de saída 0, 18 testes aprovados. Ver tests.log e validation.json com hashes das fontes. SQLite descartável e transporte simulado, sem pesquisa, dados pessoais, chaves reais ou requisição externa.

Os testes cobrem o legado de autenticação, rollback, idempotência, preservação de versão humana, limites e dedupe, mais quatro criações privadas isoladas, escopo ausente/incompatível, lote de quatro pastas, bloqueio de lote inconsistente antes do primeiro envio, push de código sem replay e caminho manual não autorizado.

Não comprova execução agendada, configuração de Secrets, deploy dessa revisão, transporte real das outras três verticais ou CI integral. O piloto real permanece evidência privada distinta. A transferência do workflow ampliado depende de configuração correspondente da chave de Actions nas quatro entradas do receptor. As agendas e a decisão humana são preservadas.

Recuperação de código: restaurar dispatcher/template à revisão anterior; isso não desfaz recibos ou rascunhos já criados. Nenhuma alteração de dados é necessária nesta ampliação.
