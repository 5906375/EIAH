import type { FrontDoorDiscoveryInterpretation } from "@eiah/contracts";
import { HOMOLOGATION_SCENARIOS } from "./frontDoorDiscoveryHomologation";

/**
 * Interpretações SIMULADAS (fixture do modo simulação). Servem só para provar o encadeamento offline (governança, schema,
 * ledger, composição no engine). NUNCA são evidência de inferência real nem de qualidade semântica de qualquer modelo.
 */
const base: FrontDoorDiscoveryInterpretation = {
  intent: "solution_discovery",
  segment: "undeclared",
  profession: null,
  activity: null,
  objectives: [],
  needs: [],
  constraints: [],
  urgency: null,
  needsClarification: false,
  confidence: 0.9,
};

const byId: Record<string, Partial<FrontDoorDiscoveryInterpretation>> = {
  "S1-advogado": { segment: "legal", profession: "advogado", objectives: ["productivity", "process_automation", "regulatory_monitoring"] },
  "S2-faturamento": { segment: "legal", profession: "advogado", objectives: ["billing_finance"] },
  "S3-corretor": { segment: "real_estate", profession: "corretor de imóveis", objectives: ["real_estate_operations", "sales_growth"] },
  "S4-importador": { segment: "logistics_comex", profession: "importador", objectives: ["import_export_compliance"] },
  "S5-dentista": { segment: "health", profession: "dentista", objectives: ["process_automation", "client_service"] },
  "S6-empresario": { segment: "undeclared", profession: "empresário", objectives: ["cost_reduction"] },
  "S7-apicultor": { segment: "other", profession: "apicultor", objectives: ["productivity", "sales_growth"] },
  "S8-ambigua": { intent: "needs_clarification", needsClarification: true, confidence: 0.3 },
  "S9-multiplos": { objectives: ["document_work", "regulatory_monitoring", "client_service"] },
};

export const SIMULATED_INTERPRETATIONS: Record<string, FrontDoorDiscoveryInterpretation> = Object.fromEntries(
  HOMOLOGATION_SCENARIOS.map((scenario) => [scenario.input, { ...base, ...byId[scenario.id] }]),
);
