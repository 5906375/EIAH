import React from "react";
import type { HelpdeskSessionExport } from "@/lib/api";
import { HELPDESK_COVERAGE_UNAVAILABLE_TEXT } from "./helpdeskCoverage";

const TILE = "rounded-xl border border-white/10 bg-[#0a1527] p-4 text-xs text-muted-foreground";
const TILE_LABEL = "text-[10px] uppercase tracking-[0.3em] text-accent/80";

/**
 * Resumo do painel "Histórico UX do Chat Launcher": os indicadores das SESSÕES (dados reais de `GET /helpdesk/sessions`) e o cartão de
 * cobertura contratual. A cobertura não tem endpoint nem definição de métricas implementados; por isso o cartão é sempre o aviso de
 * indisponibilidade — nenhum percentual, contagem ou zero é exibido — e ele não depende de nenhuma consulta que possa falhar.
 */
export function HelpdeskUxSummary({ sessions }: { sessions: HelpdeskSessionExport }) {
  return (
    <>
      <div className="grid gap-3 md:grid-cols-4">
        <div className={TILE}>
          <p className={TILE_LABEL}>Sessões</p>
          <p className="mt-2 text-lg font-semibold text-foreground">{sessions.totalSessions}</p>
        </div>
        <div className={TILE}>
          <p className={TILE_LABEL}>Runs agrupados</p>
          <p className="mt-2 text-lg font-semibold text-foreground">{sessions.totalRunGroups}</p>
        </div>
        <div className={TILE}>
          <p className={TILE_LABEL}>Clarificação em excesso</p>
          <p className="mt-2 text-lg font-semibold text-foreground">{sessions.summary.clarification_overuse ?? 0}</p>
        </div>
        <div className={TILE}>
          <p className={TILE_LABEL}>Fallback genérico</p>
          <p className="mt-2 text-lg font-semibold text-foreground">{sessions.summary.generic_fallback ?? 0}</p>
        </div>
      </div>
      <div role="status" data-coverage-state="unavailable" className={TILE}>
        <p className={TILE_LABEL}>Cobertura contratual do tutor</p>
        <p className="mt-2">{HELPDESK_COVERAGE_UNAVAILABLE_TEXT}</p>
      </div>
    </>
  );
}
