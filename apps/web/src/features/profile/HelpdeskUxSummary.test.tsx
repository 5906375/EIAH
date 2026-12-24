import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { HelpdeskSessionExport } from "@/lib/api";
import { HELPDESK_COVERAGE_UNAVAILABLE_TEXT } from "./helpdeskCoverage";
import { HelpdeskUxSummary } from "./HelpdeskUxSummary";

function sessionsFixture(overrides: Partial<HelpdeskSessionExport> = {}): HelpdeskSessionExport {
  return {
    workspaceId: "ws-1",
    generatedAt: "2026-11-20T10:00:00.000Z",
    totalSessions: 42,
    totalRunGroups: 7,
    summary: { clarification_overuse: 3, generic_fallback: 5 },
    groups: [],
    reportText: "relatório",
    ...overrides,
  };
}

test("as sessões renderizam com seus indicadores quando a cobertura contratual está indisponível", () => {
  const html = renderToStaticMarkup(React.createElement(HelpdeskUxSummary, { sessions: sessionsFixture() }));
  for (const [label, value] of [["Sessões", "42"], ["Runs agrupados", "7"], ["Clarificação em excesso", "3"], ["Fallback genérico", "5"]] as const) {
    assert.match(html, new RegExp(`${label}</p><p[^>]*>${value}</p>`), `${label} = ${value}`);
  }
});

test("a cobertura aparece como indisponível: aviso explícito, sem percentual, sem contagem e sem zero fictício", () => {
  const html = renderToStaticMarkup(React.createElement(HelpdeskUxSummary, { sessions: sessionsFixture({ summary: {} }) }));
  assert.match(html, /data-coverage-state="unavailable"/);
  assert.ok(html.includes(HELPDESK_COVERAGE_UNAVAILABLE_TEXT));
  assert.doesNotMatch(html, /\d+(?:[.,]\d+)?\s*%/, "nenhum percentual na leitura");
  const coverageCard = html.slice(html.indexOf("Cobertura contratual do tutor"));
  assert.doesNotMatch(coverageCard, />\s*\d+\s*</, "nenhum número no cartão de cobertura (nem 0)");
  assert.doesNotMatch(html, /source=tutor_contract_v1|fallback rate|cobertura líquida/i, "nenhum rótulo de métrica de cobertura");
});

test("indicadores de sessão ausentes no resumo caem em 0 só para sessões (dado real do endpoint de sessões), nunca para a cobertura", () => {
  const html = renderToStaticMarkup(React.createElement(HelpdeskUxSummary, { sessions: sessionsFixture({ summary: {} }) }));
  assert.match(html, /Clarificação em excesso<\/p><p[^>]*>0<\/p>/);
  assert.match(html, /Fallback genérico<\/p><p[^>]*>0<\/p>/);
});
