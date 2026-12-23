/**
 * Cobertura contratual do tutor (painel "Histórico UX do Chat Launcher").
 *
 * Estado: INDISPONÍVEL por decisão. `GET /helpdesk/contract-coverage` não existe na API e as métricas (`contractEvents`, `unknownSource`,
 * cobertura líquida) não têm definição nem produtor (nenhum campo marca "evento resolvido por contrato"); o tipo
 * `HelpdeskContractCoverageResponse` em `lib/api.ts` é um rascunho, não um contrato confirmado. Por isso o painel não consulta nem exibe
 * números de cobertura: mostra o aviso abaixo, sem percentuais e sem zero fictício, e as sessões renderizam independentemente.
 * Quando o contrato for implementado (decisão de produto: fontes, métricas e estados), este módulo é o ponto de entrada da mudança.
 */
export const HELPDESK_COVERAGE_UNAVAILABLE_TEXT =
  "Cobertura contratual indisponível: o serviço de cobertura ainda não foi implantado. As sessões acima não são afetadas.";
