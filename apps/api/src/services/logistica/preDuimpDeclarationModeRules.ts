import type { SourceInconsistencyV1, SourceSnapshotRefV1 } from "@eiah/contracts";
import { inconsistency, parseCalendarDate, type ConferenceFactRef, type ConferenceResult, type RuleFinding } from "./preDuimpConferences";

/**
 * Which declaration modes can still be registered on a date (shadow, read-only, pure).
 * Source: Siscomex Comunicado Importação 113/2026, PRIMARY. It only restricts DI and DSI; anything else
 * (for example LI, whose guidance sits in a PDF that was not read) stays UNKNOWN instead of being guessed.
 */
export const PRE_DUIMP_DECLARATION_MODE_REASON_CODES = {
  MODE_NOT_ALLOWED: "PRE_DUIMP_DECLARATION_MODE_NOT_ALLOWED",
  MODE_UNKNOWN: "PRE_DUIMP_DECLARATION_MODE_UNKNOWN",
  RULE_DATE_REQUIRED: "PRE_DUIMP_RULE_DATE_REQUIRED",
} as const;
const D = PRE_DUIMP_DECLARATION_MODE_REASON_CODES;

/** Immutable capture of the official page text (whitespace-normalized main text, read 2026-12-15). */
export const SISCOMEX_COMUNICADO_IMPORTACAO_113_2026: SourceSnapshotRefV1 = {
  schemaVersion: "source-snapshot-ref.v1",
  snapshotId: "siscomex.comunicado.importacao.113.2026.capture-20261215",
  sourceId: "siscomex.comunicado.importacao.113.2026",
  sourceRole: "REGULATORY_CORPUS",
  authorityClass: "PRIMARY",
  capturedAt: "2026-12-15T12:00:00.000Z",
  sourceVersion: "published 2026-12-10T17:44",
  contentHash: "sha256:3c6a348a133e649eced79be12e52b8f58dd95bbd1d65b86551cc9eb43e0d77bb",
  locator: "https://www.gov.br/siscomex/pt-br/noticias/noticias-siscomex-importacao/Comunicados/importacao-no-2026-113",
};

export const DECLARATION_MODE_RULE_ID = "pre_duimp.declaration.di_dsi_registration_closed" as const;
export const DECLARATION_MODE_RULE_VERSION = "comunicado-113-2026" as const;
/** First day on which DI and DSI can no longer be registered. */
export const DI_DSI_CLOSED_FROM = "2026-12-11" as const;

const CLOSED_MODES = new Set(["DI", "DSI"]);

export type DeclarationModeInput = {
  readonly modeFact: ConferenceFactRef;
  readonly applicationDate: ConferenceFactRef;
};

export function conferDeclarationMode(input: DeclarationModeInput): ConferenceResult {
  const inputFactIds = [input.modeFact.factId, input.applicationDate.factId];
  const finding = (outcome: RuleFinding["outcome"], reasonCodes: string[]): RuleFinding =>
    ({ ruleId: DECLARATION_MODE_RULE_ID, ruleVersion: DECLARATION_MODE_RULE_VERSION, outcome, reasonCodes, inputFactIds });
  const flag = (suffix: string, factIds: string[], kind: SourceInconsistencyV1["kind"], severity: SourceInconsistencyV1["severity"], reasonCode: string) =>
    inconsistency({ id: `conf.declmode.${suffix}.${input.modeFact.factId}.${input.applicationDate.factId}`, factKey: "declaration.mode", factIds, kind, severity, reasonCode });

  const date = parseCalendarDate(input.applicationDate.raw);
  if (!date.ok) {
    return { inconsistencies: [flag("date", [input.applicationDate.factId], "INVALID_FORMAT", "REVIEW", D.RULE_DATE_REQUIRED)], findings: [finding("UNKNOWN", [D.RULE_DATE_REQUIRED])] };
  }
  const mode = input.modeFact.raw.trim().toUpperCase();
  if (mode === "DUIMP") return { inconsistencies: [], findings: [finding("COMPLIANT", [])] };
  if (!CLOSED_MODES.has(mode)) {
    return { inconsistencies: [flag("mode", [input.modeFact.factId], "INVALID_FORMAT", "REVIEW", D.MODE_UNKNOWN)], findings: [finding("UNKNOWN", [D.MODE_UNKNOWN])] };
  }
  if (date.utcMs < Date.parse(`${DI_DSI_CLOSED_FROM}T00:00:00Z`)) {
    return { inconsistencies: [], findings: [finding("NOT_APPLICABLE", [])] };
  }
  return {
    inconsistencies: [flag("closed", inputFactIds, "VALUE_CONFLICT", "BLOCK", D.MODE_NOT_ALLOWED)],
    findings: [finding("NON_COMPLIANT", [D.MODE_NOT_ALLOWED])],
  };
}
