# Brand Kit de Marketing v1 — derivado do produto EIAH

> Status: **parcial** — extração do design system real é **evidenciada** (todo token cita `arquivo:linha`); as peças finais de campanha permanecem **proposta** até produção e aprovação do CEO.
> Fonte: extração de código realizada em 2026-07-02, sessão de execução do comando `/eiah-brand-marketing`.
> Regra: nenhuma cor, fonte, elemento visual ou claim de funcionalidade neste documento existe sem citação `arquivo:linha` no repositório real.

---

## 1) Paleta de campanha = paleta do produto

Fonte primária de tokens formais: `apps/web/tailwind.config.ts:7-18`. Fonte de cores recorrentes hardcoded (não centralizadas em tema): grep `#[0-9a-fA-F]{6}` em `apps/web/src/**/*.{ts,tsx,css}`.

| Papel na campanha | Cor | Hex | Fonte |
| --- | --- | --- | --- |
| Fundo dominante das peças (chrome escuro) | `background` | `#020617` | `apps/web/tailwind.config.ts:8` |
| Fundo alternativo de painel/input (uso recorrente, não tokenizado) | — | `#0a1527` | `apps/web/src/pages/app/billing/index.tsx:800,819,834,841,861,949` (41 ocorrências no grep global) |
| Superfície translúcida (cards escuros) | `surface` | `rgba(15,23,42,0.65)` | `apps/web/tailwind.config.ts:10` |
| Superfície translúcida forte | `surface-strong` | `rgba(8,14,26,0.85)` | `apps/web/tailwind.config.ts:11` |
| **Cor de acento / CTA primário** | `accent` | `#38bdf8` (ciano) | `apps/web/tailwind.config.ts:12` |
| Acento forte (hover/active) | `accent-strong` | `#0ea5e9` | `apps/web/tailwind.config.ts:13` |
| Texto principal | `foreground` | `#e2e8f0` | `apps/web/tailwind.config.ts:9` |
| Texto secundário/muted | `muted-foreground` | `#94a3b8` | `apps/web/tailwind.config.ts:15` |
| Borda padrão | `border` | `rgba(148,163,184,0.18)` | `apps/web/tailwind.config.ts:16` |
| **Selo de governança "aprovado/comprovado"** (reservado) | — | `#10b981` (emerald-500, classe Tailwind) | `apps/api`-adjacent UI: `apps/web/src/components/runs/GovernancePanel.tsx:19-20` (`allowed` → `bg-emerald-500/20 text-emerald-200`), `apps/web/src/components/runs/RunViewer.tsx:240` (`success` → `bg-emerald-500/20`) |
| Selo de governança "observado/pendente" | — | `#f59e0b` (amber-500) | `apps/web/src/components/runs/GovernancePanel.tsx:21` (`observed`), `apps/web/src/components/runs/RunViewer.tsx:238-239` (`pending`/`running`) |
| Selo de governança "bloqueado" | — | `#f43f5e` (rose-500) | `apps/web/src/components/runs/GovernancePanel.tsx:22` (`blocked`), `apps/web/src/components/runs/RunViewer.tsx:242` (`blocked` → amarelo em RunViewer, rosa em GovernancePanel — ver nota de inconsistência §6) |
| Selo de governança "erro" | — | `#ef4444` (red-500) | `apps/web/src/components/runs/GovernancePanel.tsx:23`, `apps/web/src/components/runs/RunViewer.tsx:241` |
| Vertical IMOB (produto-herói) | — | `#5DCAA5` (verde-água) | `apps/web/src/features/workbench/vertical-chat/VerticalSelectorBar.tsx:5` |
| Vertical LEGAL ("em breve", preview) | — | `#7F77DD` (roxo, usado apenas em estado `preview`/desabilitado) | `apps/web/src/features/workbench/vertical-chat/VerticalSelectorBar.tsx:6,14-16` |

**Papel de cada cor nas peças:**
- **Fundo dominante**: `#020617` com o gradiente radial `hero-grid` (`apps/web/tailwind.config.ts:26-29`) como textura de fundo — três manchas radiais em ciano (`rgba(56,189,248,0.15)`), azul (`rgba(14,165,233,0.18)`) e rosa (`rgba(244,114,182,0.12)`).
- **CTA/acento**: `#38bdf8` (accent) em todos os botões primários e links de ação — consistente em `ImobApprovalContextCard.tsx:120` (`bg-accent/15 text-accent`), `CostBadge.tsx:57-58`, `ImobDashboardHero.tsx:153`.
- **Selo de governança "com comprovante" / "você aprova"**: reservar **exclusivamente** `#10b981` (emerald-500) — é a mesma cor que o produto usa para `allowed`/`success` em `GovernancePanel.tsx:19` e `RunViewer.tsx:240`. Não usar emerald para nenhum outro propósito decorativo nas peças, para preservar a semântica 1:1 dentro/fora do produto.

## 2) Tipografia de campanha = a do produto

Fonte: `apps/web/src/styles.css:1` (import Google Fonts) + `apps/web/tailwind.config.ts:19-22`.

| Papel | Fonte | Pesos carregados | Fonte no código |
| --- | --- | --- | --- |
| Corpo de texto (`font-sans`) | **Space Grotesk** | 400, 500, 600, 700 | `apps/web/src/styles.css:1`; `apps/web/tailwind.config.ts:20` |
| Títulos/display (`font-display`) | **Unbounded** | 600 | `apps/web/src/styles.css:1`; `apps/web/tailwind.config.ts:21` |

**Fallback web-safe para peças** (plataformas sem carregamento de fonte customizada, ex.: preview nativo de LinkedIn/Instagram ao gerar carrossel PDF):
- Space Grotesk → fallback `system-ui, -apple-system, "Segoe UI", sans-serif` (já é o fallback declarado em `tailwind.config.ts:20`).
- Unbounded → fallback `cursive` está declarado no código (`tailwind.config.ts:21`), mas na prática **não é uma boa aproximação visual** para título de campanha; recomenda-se usar `"Poppins", "Montserrat", sans-serif` como fallback de produção para peças estáticas (nota de designer, não extraído do código — ver §6).

## 3) Elemento visual proprietário "traço de trilha"

**Nota de honestidade obrigatória**: não existe no código um componente literal de "linha de trilha" conectando ação → comprovante. A busca por `timeline|connector|trilha|border-l-2|border-dashed` em `apps/web/src/features/imob/**` e `apps/web/src/components/runs/**` encontrou apenas:

1. **Sistema de pontos de estado** (o candidato real mais próximo): `apps/web/src/features/imob/ThreadPanel.tsx:270-288` — cada etapa é um "bullet" colorido dentro de um chip:
   - `done` → bullet `bg-emerald-300`, chip `border-emerald-300/40 bg-emerald-500/10 text-emerald-200` (linha 273,278)
   - `current` → bullet `bg-accent`, chip `border-accent/40 bg-accent/10 text-accent` (linha 275,278)
   - `pending` → bullet `bg-white/30`, chip `border-white/10 bg-black/20 text-muted-foreground` (linha 276,278)
2. **Glow-dot de acento**: `apps/web/src/components/billing/CostBadge.tsx:58` — `<span className="h-2 w-2 rounded-full bg-accent shadow-[0_0_12px_rgba(56,189,248,0.8)]" />`.
3. **Barra de progresso não estilizada**: `apps/web/src/components/runs/RunViewer.tsx:3559` (`<div class="timeline-progress"><span style="width:${progress}%">`) existe no HTML export do relatório de run, mas **não tem nenhuma regra CSS associada** (verificado: nenhum `.timeline-progress { ... }` no arquivo) — é um elemento presente no markup mas sem estilo funcional hoje. **Não usar como fonte** por não ser um elemento visual real e testado.

**Especificação do "traço de trilha" para peças de marketing** (extrapolação declarada, não cópia 1:1, composta a partir dos itens 1 e 2 acima):
- Linha fina de 2px, cor `#38bdf8` (accent) a 40% de opacidade, com glow `0 0 12px rgba(56,189,248,0.8)` replicando o glow real do `CostBadge.tsx:58`.
- Nós ao longo da linha: círculos de 8px preenchidos com `#10b981` (etapa concluída/comprovada) ou `#38bdf8` (etapa atual), replicando a semântica de cor de `ThreadPanel.tsx:271-278`.
- Terminação final do traço: nó maior (14px) em `#10b981` com o mesmo glow, representando o "comprovante" — reforça visualmente a semântica "ação → comprovante".
- **Este elemento é uma composição de marketing sobre tokens reais, não um componente já existente no produto.** Se o objetivo for 100% fidelidade a algo já renderizado no produto, usar em vez disso o padrão de chips-com-bullet de `ThreadPanel.tsx` diretamente nos screenshots (que são reais).

## 4) Moldura padrão de screenshot

Fonte dos valores de raio/sombra/borda: `apps/web/src/features/workbench/WorkbenchPanelCard.tsx:34` (cards claros usados dentro do Workbench IMOB, a superfície-herói da campanha):
```
rounded-[20px] border shadow-[0_12px_30px_rgba(15,23,42,0.045),inset_0_1px_0_rgba(255,255,255,0.88)]
border-slate-200/90 bg-white/96
```
E para o chrome escuro ao redor (shell do Workbench): `apps/web/src/features/workbench/VerticalWorkbenchShell.tsx:80` —
```
rounded-[22px] border border-accent/24 bg-surface/80
shadow-[0_0_0_1px_rgba(56,189,248,0.16),0_22px_56px_-34px_rgba(56,189,248,0.34)]
```

**Especificação da moldura de screenshot nas peças:**
- Raio externo: 22–28px (replicar `VerticalWorkbenchShell.tsx:80`, que varia `rounded-[22px]` → `sm:rounded-[24px]` → `xl:rounded-[28px]`).
- Borda: 1px `rgba(56,189,248,0.24)` (accent a 24%).
- Sombra: dupla camada — anel de 1px em ciano translúcido + sombra difusa larga (`0 22px 56px -34px rgba(56,189,248,0.34)`).
- Cards internos claros (quando a superfície capturada for o Workbench IMOB): raio 20px, fundo branco 96%, sombra interna `inset 0 1px 0 rgba(255,255,255,0.88)` — replicar exatamente `WorkbenchPanelCard.tsx:34`.
- **Badge "ambiente de demonstração"**: posição fixa no canto superior direito da moldura, pill com `border-white/20 bg-white/10` (mesmo padrão de badges já usados em `ImobDashboardHero.tsx:100` para o botão "↗ Chat"), texto em `text-[9px] uppercase tracking-[0.18em]`.

## 5) Do/Don't visual (6 pares)

| ✅ Do | ❌ Don't |
| --- | --- |
| Usar `#020617` + gradiente `hero-grid` (`tailwind.config.ts:26-29`) como fundo de peças de produto | Usar preto puro (`#000000`) ou gradientes genéricos de "tech" não extraídos do código |
| Usar `#38bdf8` (accent) como única cor de CTA | Introduzir uma segunda cor de CTA (ex.: laranja, roxo vibrante) não presente no tema |
| Reservar `#10b981` (emerald) exclusivamente para selos de "aprovado/comprovado/com evidência" | Usar verde genérico de "sucesso de marketing" (ex.: para desconto, oferta) — quebra a semântica de governança |
| Mostrar screenshots reais do Workbench IMOB, CRM, Command Center, Approvals (superfícies localizadas no §7 do relatório) | Mostrar mockups genéricos de "dashboard de IA" que não existem no produto |
| Usar tipografia Space Grotesk (corpo) + Unbounded (títulos), conforme `styles.css:1` | Usar fontes genéricas de "startup de IA" (Inter, Sora) sem relação com o produto real |
| Todo dado numérico/nome em screenshot é sintético, com badge "ambiente de demonstração" visível | Mostrar qualquer dado que pareça um lead, CPF, telefone ou nome real sem o badge — ver `apps/api/src/services/imob/intake/imobContractPiiMasker.ts` como referência do rigor de PII já exigido no produto |

Pares adicionais (estética genérica de IA):
- ✅ Do: usar iconografia derivada de glifos simples (setas `←`/`↗`, pontos `·`) como já usado em `VerticalWorkbenchShell.tsx:63,71` e `ImobDashboardHero.tsx:62` — ou encomendar um set de ícones consistente com essa linguagem minimalista.
- ❌ Don't: usar estética genérica de "robô"/"cérebro"/roxo neon de IA — **não existe nenhum asset desse tipo no produto** (busca em `apps/web/src/App.tsx`, `apps/web/public` — ver §6, diretório inexistente).

## 6) Nota de honestidade — o que este kit NÃO cobre

O que foi **procurado e confirmado ausente** no código:

- **Logo/wordmark em arquivo**: `apps/web/public/` **não existe como diretório** (confirmado via `find apps/web -maxdepth 1 -type d` → apenas `node_modules`, `src`, `dist`). Não há favicon, ícone ou logo em nenhum formato. `apps/web/index.html:1-12` não referencia nenhum link de ícone. A marca é hoje **apenas textual**: `apps/web/src/App.tsx:78` — `session.branding?.brandName?.trim() || "EIAH"` (fallback de texto puro, sem imagem).
- **Biblioteca de ícones**: nenhuma dependência de ícones (`lucide`, `heroicons`, `react-icons`) encontrada em `apps/web/package.json` ou `package.json` raiz. O produto usa glifos unicode inline (`←`, `↗`, `·`) — não há um sistema de ícones SVG a extrair.
- **Ilustrações próprias**: nenhum SVG/PNG ilustrativo encontrado; o único efeito visual "artístico" do produto é o gradiente `hero-grid` (`tailwind.config.ts:26-29`) e blurs radiais de cor sólida (ex.: `ChatAgentLauncher.tsx:1765-1766` — `bg-accent/20 blur-3xl`).
- **Modo claro/escuro duplo**: `apps/web/src/styles.css:9` fixa `color-scheme: dark` — o produto **não tem tema claro alternável**; os "cards claros" do Workbench IMOB (`WorkbenchPanelCard.tsx`) são superfícies claras **dentro** de um chrome escuro fixo, não um dark-mode toggle.
- **Fallback tipográfico de produção para "Unbounded"**: o fallback declarado no código (`cursive`) não é adequado para peças finais — decisão de fallback real (`Poppins`/`Montserrat`) é recomendação desta sessão, não extração de código.

**Lista de encomenda para designer** (itens que precisam ser criados do zero, pois não existem no produto):
1. Logo/wordmark EIAH em alta resolução (SVG + PNG), incluindo versão monograma para favicon/avatar de redes sociais.
2. Favicon e ícone de app (nenhum existe hoje).
3. Set de ícones consistente com a linguagem minimalista do produto (substituindo/complementando os glifos unicode atuais), caso as peças exijam ícones além de setas/pontos.
4. Fallback tipográfico de produção definitivo para títulos, caso "Unbounded" não seja licenciável/disponível na ferramenta de design.
5. Versão vetorial do "traço de trilha" (§3) como asset reutilizável (o produto só tem os tokens de cor/glow, não um SVG pronto).

---

Fontes usadas nesta sessão: `apps/web/tailwind.config.ts`; `apps/web/src/styles.css`; `apps/web/src/features/workbench/VerticalWorkbenchShell.tsx`; `apps/web/src/features/workbench/WorkbenchPanelCard.tsx`; `apps/web/src/features/workbench/vertical-chat/VerticalSelectorBar.tsx`; `apps/web/src/features/imob/ImobApprovalContextCard.tsx`; `apps/web/src/features/imob/ImobDashboardHero.tsx`; `apps/web/src/features/imob/funnel/ImobFunnelTeamSection.tsx`; `apps/web/src/features/imob/ImobCommandCenter.tsx`; `apps/web/src/features/imob/ThreadPanel.tsx`; `apps/web/src/components/runs/RunViewer.tsx`; `apps/web/src/components/runs/GovernancePanel.tsx`; `apps/web/src/components/billing/CostBadge.tsx`; `apps/web/src/components/agents/ChatAgentLauncher.tsx`; `apps/web/src/pages/access.tsx`; `apps/web/src/pages/app/billing/index.tsx`; `apps/web/src/App.tsx`; `apps/web/index.html`; `apps/web/package.json`; `package.json`.
