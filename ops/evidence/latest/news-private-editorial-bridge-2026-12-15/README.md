# Preparação do receptor editorial e transporte privado

Status: **parcial**. Escopo aprovado nesta conversa: código de integração no EIAH público e rascunhos exclusivamente no futuro repositório editorial privado. Esta evidência pública contém somente código, fixtures sintéticas e resultado de validação.

Baseline remota consultada: `297d63bf8bd4e8f9868f88875436f7d39cbfe306`. As instruções CLAUDE.md, CODEX.md, AGENTS.md e IA_EIAH.md foram consultadas; o recorte do roadmap, arquitetura e Evidence Index foi conferido para preservar o runtime e as frentes operacionais. O adaptador é externo à plataforma operacional e não promove a vertical Pré-DUIMP a operacional.

## Evidência executada

`validation.json` identifica as fontes por SHA-256, o comando e o ambiente. `tests.log` contém a saída real dos **11 testes aprovados**, executados em 15/12/2026 com Node v24.24.0 e SQLite em memória. A integração remota foi preparada posteriormente sem afirmar que esses testes representam CI ou produção.

Os testes cobrem autenticação, rascunho sem aprovação/cópia pública, reenvio/concorrência, preservação de edição revisada, deduplicação exata, no_update, rejeição de campos/links indevidos, rollback e limites. Os dois testes do dispatcher recusam repositório público e outro privado antes de abrir arquivos editoriais.

## Limites

Não foram executados gates integrais do monorepo, CI remoto, migration D1, deploy Cloudflare ou uma transferência agendada real. O template não está em .github/workflows do repositório público. Nenhum rascunho real ou Secret integra a proposta. Não há edição de API, Web, Core, Prisma, billing, autenticação administrativa, políticas ou workflows de release.

A criação do repositório privado, sua autorização ao conector e as configurações operacionais permanecem pendentes. O agendamento existente já recebeu a instrução de gerar JSON, declarando ausência de transferência até confirmação. Este documento não certifica a disponibilidade futura do conector na execução agendada.

Agentes envolvidos: um executor Codex; sem delegação.
