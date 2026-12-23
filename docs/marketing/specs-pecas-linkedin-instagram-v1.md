# Specs de Peças — LinkedIn + Instagram v1 (campanha de lançamento, 8 semanas)

> Status: **parcial** — as specs abaixo são **evidenciadas** quanto a: superfícies reais localizadas (arquivo/rota), tokens de cor/tipografia (ver `brand-kit-derivado-do-produto-v1.md`) e cálculo de contraste AA com hex reais. As **peças finais** (artes produzidas) são **proposta** até execução por designer e aprovação do CEO.
> Depende de: `docs/marketing/brand-kit-derivado-do-produto-v1.md` (paleta, tipografia, moldura, traço de trilha, Do/Don't).
> Calendário: F1 Plataforma S1–S2 | F2 IMOB página-a-página S3–S5 | F3 Prova/webinars S6–S7 | F4 Oferta Pioneiro S8.

---

## Superfícies-herói confirmadas no código (usadas como fonte das peças)

| Superfície | Rota real | Componente/arquivo |
| --- | --- | --- |
| Chat Agent Launcher (EIAH, front door) | `/app/chat` | `apps/web/src/App.tsx:300`; `apps/web/src/components/agents/ChatAgentLauncher.tsx` |
| Chat IMOB / Workbench (CRM/intake) | `/app/imob/chat` | `apps/web/src/App.tsx:357`; `apps/web/src/pages/app/imob/chat.tsx`; `apps/web/src/features/imob/ImobWorkbenchShell.tsx` |
| Command Center IMOB | `/app/imob/dashboard#command-center` (tab `casos`) | `apps/web/src/App.tsx:345`; `apps/web/src/features/imob/ImobCommandCenter.tsx` |
| Funil + Equipe | `/app/imob/dashboard?tab=funil#equipe` | `apps/web/src/pages/app/imob/dashboard.tsx:443-445,997`; `apps/web/src/features/imob/funnel/ImobFunnelTeamSection.tsx:56` |
| Approvals contextuais (fluxo de aprovação humana) | dentro de `/app/imob/dashboard` (seção Equipe) | `apps/web/src/features/imob/ImobApprovalContextCard.tsx` |
| Trilha/comprovante de execução (mais próximo de "RunArchive" na UI) | `/app/runs` | `apps/web/src/App.tsx:298`; `apps/web/src/components/runs/RunViewer.tsx` |
| Login/onboarding (EIAH Access) | `/access` | `apps/web/src/App.tsx:425`; `apps/web/src/pages/access.tsx` |

**Sem superfície própria confirmada** (não usar em nenhuma peça):
- Não existe uma página dedicada de "RunArchive" separada de `/app/runs` — o produto arquiva runs via `apps/api/src/services/runArchiveService.ts`, mas a UI de navegação é a mesma de `/app/runs` (`RunViewer.tsx`). Peças que mencionem "trilha auditável" devem screenshotar `/app/runs`, não um "RunArchive" visualmente distinto.
- LEGAL não tem nenhuma superfície operacional própria — apenas o estado `preview` do seletor de vertical (`VerticalSelectorBar.tsx:14-16`, borda tracejada, texto "Em breve"). Nenhuma peça pode mostrar tela de produto LEGAL.

---

## D1 — Templates-mestre (5, reutilizados a campanha toda)

Todos os templates herdam: fundo `#020617` + `hero-grid` (`apps/web/tailwind.config.ts:8,26-29`), tipografia Space Grotesk/Unbounded (`apps/web/src/styles.css:1`), CTA em `#38bdf8`, selo de governança reservado a `#10b981` — ver `brand-kit-derivado-do-produto-v1.md §1-2`.

### 1. POST-HERO
- Dimensões: LinkedIn 1200×1200 | Instagram feed 1080×1080.
- Grid: margem externa 64px (LI) / 60px (IG); logo (quando existir — ver lista de encomenda) no canto superior esquerdo, 220px de largura máx.
- Headline: área central-superior, máx. 60 caracteres, `font-display` (Unbounded 600), `#e2e8f0`.
- Área de screenshot: opcional neste template — quando presente, usa a moldura padrão (`brand-kit-derivado-do-produto-v1.md §4`).
- Selo de governança: canto inferior direito, pill `#10b981` com texto escuro (`#020617` — ver justificativa de contraste em D3).
- Badge demo: canto superior direito da moldura de screenshot, quando houver screenshot.

### 2. CARROSSEL (5–7 cards)
- Dimensões: LinkedIn como documento PDF 1080×1080 por card | Instagram 1080×1350 por card.
- Grid: margem 56px; numeração de card no canto inferior esquerdo (`## / 07` estilo, `text-[10px] uppercase tracking-[0.2em]` replicando `ImobCommandCenter.tsx:71`).
- Card de capa: título grande (`font-display`), sem screenshot.
- Cards internos: 1 conceito por card, headline curta + 1 screenshot opcional em moldura reduzida (60% da largura do card).
- Último card: sempre CTA (`#38bdf8`) + handle/@ da empresa.

### 3. SCREENSHOT-TOUR
- Dimensões: LinkedIn 1200×1200 | Instagram 1080×1350.
- Moldura de produto: replicar `apps/web/src/features/workbench/VerticalWorkbenchShell.tsx:80` (raio 22-28px, borda accent 24%, sombra dupla ciano) — ver `brand-kit-derivado-do-produto-v1.md §4`.
- Headline curta: faixa superior, 44px de altura, fundo `#0a1527` (cor recorrente de painel — `apps/web/src/pages/app/billing/index.tsx:800`), texto `#e2e8f0`.
- Badge "ambiente de demonstração": obrigatório em **toda** peça deste template, canto superior direito da moldura.

### 4. QUOTE/PROVA
- Dimensões: 1080×1080 (ambos os canais).
- Fundo: `#020617` sólido (sem `hero-grid`, para não competir com o texto da citação).
- Citação: `font-sans` 500, `#e2e8f0`, aspas estilizadas em `#38bdf8`.
- Fonte da prova (nome/cargo ou dado): `text-[10px] uppercase tracking-[0.2em] text-muted-foreground` (`#94a3b8`), sempre com atribuição real — nunca citação inventada.

### 5. CAPA DE VÍDEO/WEBINAR
- Dimensões: LinkedIn 1200×628 | Instagram Reels 1080×1920.
- Selo "AO VIVO"/"WEBINAR": pill `#38bdf8` translúcido (`bg-accent/15 text-accent`, replicando `ImobApprovalContextCard.tsx:120`).
- Botão play central: círculo 88px, borda `rgba(56,189,248,0.4)`, ícone play em `#e2e8f0` (glifo simples, sem biblioteca de ícones disponível — ver lista de encomenda no brand kit).

---

## D2 — As 14 peças da campanha

Cada peça especifica: template · canal · semana · headline (PT-BR) · subline · superfície real · instrução de screenshot · CTA.

**S1 — P01 — Manifesto de lançamento**
- Template: POST-HERO · Canal: LinkedIn + Instagram · Semana: S1
- Headline: "Todo agente que age por você deveria provar o que fez."
- Subline: "Apresentamos o EIAH: agentes que executam, mas nunca sem comprovante."
- Superfície: nenhuma (peça conceitual, sem screenshot).
- CTA: "Conheça o EIAH → link na bio / comentários"

**S1 — P02 — "Chatbot vs Agente governado"**
- Template: CARROSSEL 6 cards · Canal: LinkedIn + Instagram · Semana: S1
- Headline capa: "Chatbot responde. Agente governado prova."
- Cards 2-5 (conceituais, sem screenshot, usar apenas tipografia/ícone): sem `tenantId`/`workspaceId` → bloqueia (fail-closed real, `apps/api/src/middlewares/requireScope.ts`); toda ação crítica gera receipt (`apps/api/src/routes/governance.ts:432`); aprovação humana quando a policy exigir (`ImobApprovalContextCard.tsx`); reason code explícito em toda negação.
- Card 6: CTA.
- Superfície: conceitual, sem screenshot real nesta peça.

**S2 — P03 — "Cada ação tem comprovante"**
- Template: SCREENSHOT-TOUR · Canal: LinkedIn + Instagram · Semana: S2
- Headline: "Toda ação crítica vira comprovante rastreável."
- Superfície REAL: `/app/runs` — `apps/web/src/components/runs/RunViewer.tsx` (painel de trilha/timeline e status de execução; badges `success`/`blocked`/`error` já existentes, linhas 238-242).
- Instrução de screenshot: rota `/app/runs`, estado de um run concluído com status `success` (badge emerald), dados de tenant/workspace sintéticos, badge "ambiente de demonstração" no canto superior direito da moldura.
- CTA: "Veja como funciona → agende uma demo"

**S2 — P04 — Bastidor do fundador**
- Template: POST-HERO · Canal: LinkedIn + Instagram · Semana: S2
- Headline: "Por que construí o EIAH assim."
- Subline: foto do fundador + elemento "traço de trilha" (composição de marketing, ver brand kit §3) como elemento gráfico de fundo.
- Superfície: nenhuma (foto real do fundador, não screenshot de produto).
- CTA: "Acompanhe a jornada"

**S3 — P05 — Chat IMOB qualificando lead (BANT)**
- Template: SCREENSHOT-TOUR · Canal: LinkedIn + Instagram · Semana: S3
- Headline: "Qualificação de lead, sem perder o fio da conversa."
- Superfície REAL: `/app/imob/chat` — `apps/web/src/pages/app/imob/chat.tsx`, shell `apps/web/src/features/imob/ImobWorkbenchShell.tsx` (header "Document Intake / IMOB v2.1", linha 23).
- Instrução de screenshot: rota `/app/imob/chat`, conversa sintética com um lead fictício respondendo perguntas de qualificação, badge demo visível, sem PII real (usar placeholders `[Nome]`/`[Telefone]` conforme padrão de `imobContractPiiMasker.ts`).
- CTA: "Teste o Chat IMOB"

**S3 — P06 — "Nenhum lead se perde" (CRM/intake)**
- Template: SCREENSHOT-TOUR · Canal: LinkedIn + Instagram · Semana: S3
- Headline: "Nenhum lead se perde entre uma conversa e outra."
- Superfície REAL: painel de threads/histórico — `apps/web/src/features/imob/ThreadPanel.tsx` (lista de conversas com timeline de estado por bullet, linhas 260-291).
- Instrução de screenshot: rota `/app/imob/chat` com painel de threads aberto, 3-4 conversas sintéticas em estados diferentes (done/current/pending, cores conforme `ThreadPanel.tsx:271-278`), badge demo.
- CTA: "Veja o CRM IMOB em ação"

**S4 — P07 — Funil + Equipe: visão de pipeline**
- Template: SCREENSHOT-TOUR · Canal: LinkedIn + Instagram · Semana: S4
- Headline: "Funil e equipe, na mesma tela."
- Superfície REAL: `/app/imob/dashboard?tab=funil#equipe` — `apps/web/src/features/imob/funnel/ImobFunnelTeamSection.tsx` (ranking de corretores, telemetria operacional, linhas 77-131).
- Instrução de screenshot: rota `/app/imob/dashboard?tab=funil`, dados sintéticos de ranking/telemetria, badge demo.
- CTA: "Veja o funil completo"

**S4 — P08 — Command Center: a visão do dono**
- Template: SCREENSHOT-TOUR · Canal: LinkedIn + Instagram · Semana: S4
- Headline: "A visão que todo dono de imobiliária queria ter."
- Superfície REAL: `/app/imob/dashboard#command-center` — `apps/web/src/features/imob/ImobCommandCenter.tsx` (KPIs de bloqueios/aprovações/custo, linhas 68-90) + `apps/web/src/features/imob/ImobDashboardHero.tsx` (KPI strip, linhas 106-127).
- Instrução de screenshot: rota `/app/imob/dashboard`, hero + Command Center visíveis, KPIs sintéticos, badge demo.
- CTA: "Conheça o Command Center"

**S5 — P09 — "A IA prepara, você aprova" (approvals)**
- Template: SCREENSHOT-TOUR · Canal: LinkedIn + Instagram · Semana: S5
- Headline: "A IA prepara. Você aprova."
- Superfície REAL: `apps/web/src/features/imob/ImobApprovalContextCard.tsx` (cards de approval com urgência, botões Aprovar/Delegar/Escalar, linhas 46-136), dentro de `/app/imob/dashboard?tab=funil#equipe`.
- Instrução de screenshot: seção "Approvals contextuais" com 2-4 cards sintéticos, badge demo, botões visíveis sem interação real.
- CTA: "Veja como a aprovação humana funciona"

**S5 — P10 — Privacidade/LGPD by design**
- Template: CARROSSEL 5 cards (infográfico) · Canal: LinkedIn + Instagram · Semana: S5
- Headline capa: "Privacidade não é feature. É arquitetura."
- Cards conceituais citando mecanismos reais (sem screenshot de dado real): mascaramento de PII por regex em 7 padrões — e-mail, RG, CNH, CNPJ, CPF, telefone (`apps/api/src/services/imob/intake/imobContractPiiMasker.ts:11-54`); isolamento de workspace com bloqueio `403 WORKSPACE_SCOPE_MISMATCH` (`apps/api/src/routes/imobCrmRouter.ts`); bloqueio fail-closed sem entitlement (`apps/api/src/services/imob/imobAccessGate.ts`).
- CTA: "Fale com nosso time sobre segurança"

**S6 — P11 — Convite Webinar 1 (demo ao vivo)**
- Template: CAPA DE VÍDEO/WEBINAR · Canal: LinkedIn + Instagram Reels · Semana: S6
- Headline: "Webinar: como aprovar em segundos o que a IA já preparou."
- Superfície: nenhuma (peça de convite, sem screenshot de produto — pode usar 1 frame borrado do Command Center como fundo textural, sem dados legíveis).
- CTA: "Inscreva-se → link na bio"

**S7 — P12 — Comparativo de categoria**
- Template: CARROSSEL 7 cards · Canal: LinkedIn + Instagram · Semana: S7
- Headline capa: "Chat de IA genérico vs. plataforma agentic governada."
- Cards comparativos (conceituais, sem screenshot): eixo por eixo — auditabilidade, aprovação humana, isolamento multi-tenant, reason codes explícitos, versionamento de contrato — todos ancorados em mecanismos já citados nas peças P03/P09/P10.
- CTA: "Peça uma comparação com seu stack atual"

**S7 — P13 — Teaser LEGAL "em breve" (lista de espera)**
- Template: POST-HERO · Canal: LinkedIn + Instagram · Semana: S7
- Headline: "LEGAL está chegando ao EIAH."
- Subline: copy explicitamente futura — "em construção", "lista de espera" — **zero screenshot de LEGAL** (a superfície não existe além do estado `preview` do seletor de vertical, `VerticalSelectorBar.tsx:14-16`).
- Elemento visual permitido: a pill "Em breve" do próprio seletor real (`VerticalSelectorBar.tsx:80-84`, cor `#7F77DD` tracejada) pode ser reproduzida como elemento gráfico — é o único artefato visual real de LEGAL hoje.
- CTA: "Entre na lista de espera"

**S8 — P14 — Oferta Programa Pioneiro**
- Template: POST-HERO + variação Stories · Canal: LinkedIn + Instagram Stories · Semana: S8
- Headline: "Programa Pioneiro: condições especiais para as primeiras imobiliárias."
- Superfície: opcional — pode reaproveitar screenshot já produzido de P08 (Command Center) como prova social visual.
- CTA: "Garanta sua vaga no Programa Pioneiro"

**Regra dura aplicada**: todas as peças P05–P09 usam superfícies confirmadas em código real (tabela do topo). Nenhuma substituição foi necessária — as 5 superfícies pedidas (chat IMOB, CRM/intake, funil+equipe, command center, approvals) existem e foram localizadas. Ver §"Peças que precisaram de substituição" no relatório final.

---

## D3 — Adaptações por canal

**LinkedIn**
- Carrossel exportado como PDF/documento nativo do LinkedIn.
- Headline na imagem: ≤ 60 caracteres.
- Texto do post: 900–1200 caracteres, 3 hashtags (sugestão: `#PropTech`, `#IAResponsavel`, `#AgenticAI` — validar com time de marketing antes de publicar).

**Instagram**
- Feed: 1080×1350 preferencial (proporção 4:5, maior espaço vertical que 1080×1080).
- Stories/Reels: 1080×1920, zona seguro de 250px no topo e rodapé (fora dessa zona: nenhum texto ou CTA, por causa de UI nativa do app sobrepondo).
- Legenda: ≤ 500 caracteres, CTA na primeira linha (antes do "ver mais").

**Contraste mínimo AA — calculado com os hex reais** (fórmula WCAG 2.1, relative luminance):

| Combinação | Contraste calculado | Resultado AA (texto normal ≥ 4.5:1 / UI ≥ 3:1) |
| --- | --- | --- |
| `#e2e8f0` (foreground) sobre `#020617` (background) | 16.36:1 | ✅ Passa (texto normal e grande) |
| `#38bdf8` (accent) sobre `#020617` (background) | 9.42:1 | ✅ Passa (texto normal e grande) |
| `#94a3b8` (muted-foreground) sobre `#020617` | 7.87:1 | ✅ Passa |
| Texto branco `#ffffff` sobre selo emerald `#10b981` | 2.54:1 | ❌ **Falha** — não usar texto branco em selo de governança |
| Texto escuro `#020617` sobre selo emerald `#10b981` | 7.95:1 | ✅ Passa — **usar sempre texto escuro sobre o selo verde** |
| Texto branco sobre verde IMOB `#5DCAA5` | 2.01:1 | ❌ **Falha** |
| Texto escuro `#020617` sobre verde IMOB `#5DCAA5` | 10.05:1 | ✅ Passa — **usar texto escuro sobre pills/selos IMOB** |

**Regra derivada para todas as peças**: qualquer selo, pill ou badge com fundo sólido `#10b981` ou `#5DCAA5` deve usar texto **escuro** (`#020617`), nunca branco — o produto real evita esse problema usando o padrão `bg-emerald-500/20 text-emerald-200` (fundo translúcido + texto claro, não fundo sólido — ver `GovernancePanel.tsx:19`), que é a abordagem recomendada para replicar nas peças também, em vez de fundo sólido.

---

Fontes usadas nesta sessão (além das já citadas em `brand-kit-derivado-do-produto-v1.md`): `apps/web/src/App.tsx` (rotas); `apps/web/src/pages/app/imob/dashboard.tsx`; `apps/api/src/services/imob/intake/imobContractPiiMasker.ts`; `apps/api/src/routes/imobCrmRouter.ts`; `apps/api/src/services/imob/imobAccessGate.ts`; `apps/api/src/middlewares/requireScope.ts`; `apps/api/src/routes/governance.ts`.
