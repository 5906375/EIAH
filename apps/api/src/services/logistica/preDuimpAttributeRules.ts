import type { SourceInconsistencyV1, SourceSnapshotRefV1 } from "@eiah/contracts";
import { inconsistency, parseCalendarDate, type ConferenceFactRef, type ConferenceResult, type RuleFinding } from "./preDuimpConferences";

/**
 * Versioned, date-aware PRE-DUIMP rules about WHERE an attribute is informed (shadow, read-only, pure).
 * Each version carries its own effective date and the immutable PRIMARY snapshot it was read from, so a
 * conference always answers "which rule applied on that date", never "what is true today".
 */
export const PRE_DUIMP_ATTRIBUTE_REASON_CODES = {
  LOCATION_OUTDATED: "PRE_DUIMP_ATTRIBUTE_LOCATION_OUTDATED",
  LOCATION_NOT_YET_EFFECTIVE: "PRE_DUIMP_ATTRIBUTE_LOCATION_NOT_YET_EFFECTIVE",
  LPCO_MODEL_MISMATCH: "PRE_DUIMP_ATTRIBUTE_LPCO_MODEL_MISMATCH",
  RULE_DATE_REQUIRED: "PRE_DUIMP_RULE_DATE_REQUIRED",
} as const;
const A = PRE_DUIMP_ATTRIBUTE_REASON_CODES;

export type AttributeLocation = "CATALOG" | "LPCO";
export type AttributeConditional = { readonly attribute: string; readonly dependsOn: string };

/** Immutable capture of the official page text (whitespace-normalized main text, read 2026-12-15). */
export const SISCOMEX_COMUNICADO_IMPORTACAO_112_2026: SourceSnapshotRefV1 = {
  schemaVersion: "source-snapshot-ref.v1",
  snapshotId: "siscomex.comunicado.importacao.112.2026.capture-20261215",
  sourceId: "siscomex.comunicado.importacao.112.2026",
  sourceRole: "REGULATORY_CORPUS",
  authorityClass: "PRIMARY",
  capturedAt: "2026-12-15T12:00:00.000Z",
  sourceVersion: "published 2026-12-09T12:15",
  contentHash: "sha256:17021a1928213e26e61a9a86a381827009d057893bfe0a5204f4da238e3664c2",
  locator: "https://www.gov.br/siscomex/pt-br/noticias/noticias-siscomex-importacao/Comunicados/importacao-no-2026-112",
};

export type AttributeLocationRuleVersion = {
  readonly ruleId: "pre_duimp.catalog.att_18060_location";
  readonly ruleVersion: string;
  readonly attributeCode: "ATT_18060";
  readonly effectiveFrom: string;
  /** Exclusive end; absent while the version is the latest known. */
  readonly effectiveUntil?: string;
  readonly locationDuring: AttributeLocation;
  /** LPCO models where the attribute is informed once it lives in the LPCO. */
  readonly lpcoModels: readonly string[];
  readonly conditionals: readonly AttributeConditional[];
  readonly source: SourceSnapshotRefV1;
};

export const ATT_18060_RULE_ID = "pre_duimp.catalog.att_18060_location" as const;
const BEFORE_CONDITIONALS: readonly AttributeConditional[] = [
  { attribute: "ATT_9795", dependsOn: "ATT_8822" },
  { attribute: "ATT_10176", dependsOn: "ATT_9374" },
];

export const ATT_18060_RULE_VERSIONS: readonly AttributeLocationRuleVersion[] = [
  {
    ruleId: ATT_18060_RULE_ID, ruleVersion: "baseline-catalog", attributeCode: "ATT_18060",
    effectiveFrom: "1900-01-01", effectiveUntil: "2026-12-14", locationDuring: "CATALOG",
    lpcoModels: [], conditionals: BEFORE_CONDITIONALS, source: SISCOMEX_COMUNICADO_IMPORTACAO_112_2026,
  },
  {
    ruleId: ATT_18060_RULE_ID, ruleVersion: "comunicado-112-2026", attributeCode: "ATT_18060",
    effectiveFrom: "2026-12-14", locationDuring: "LPCO",
    lpcoModels: ["I00108", "I00109"], conditionals: [], source: SISCOMEX_COMUNICADO_IMPORTACAO_112_2026,
  },
];

const isoMs = (iso: string) => Date.parse(`${iso}T00:00:00Z`);

/** Picks the version active on a date. Returns undefined for an invalid date; never falls back to "latest". */
export function selectAttributeRuleVersion(applicationDate: string, versions: readonly AttributeLocationRuleVersion[] = ATT_18060_RULE_VERSIONS) {
  const parsed = parseCalendarDate(applicationDate);
  if (!parsed.ok) return undefined;
  return versions.find((version) => parsed.utcMs >= isoMs(version.effectiveFrom)
    && (version.effectiveUntil === undefined || parsed.utcMs < isoMs(version.effectiveUntil)));
}

export type AttributeLocationInput = {
  readonly attributeFact: ConferenceFactRef;
  /** Where the operation informs the attribute. */
  readonly declaredLocation: AttributeLocation;
  /** Date the operation is being prepared or applied (DD/MM/YYYY or YYYY-MM-DD). */
  readonly applicationDate: ConferenceFactRef;
  readonly lpcoModel?: string;
  /** Products already in the Catalog stay valid after the change (Comunicado 112). */
  readonly productAlreadyRegistered?: boolean;
};

export function conferAttributeLocation(input: AttributeLocationInput): ConferenceResult & { readonly ruleVersion?: string } {
  const factIds = [input.attributeFact.factId, input.applicationDate.factId];
  const inputFactIds = factIds;
  const unknown = (reasonCode: string): ConferenceResult => ({
    inconsistencies: [inconsistency({ id: `conf.att18060.date.${input.applicationDate.factId}`, factKey: "attribute.location", factIds: [input.applicationDate.factId], kind: "INVALID_FORMAT", severity: "REVIEW", reasonCode })],
    findings: [{ ruleId: ATT_18060_RULE_ID, ruleVersion: "unresolved", outcome: "UNKNOWN", reasonCodes: [reasonCode], inputFactIds }],
  });
  const version = selectAttributeRuleVersion(input.applicationDate.raw);
  if (!version) return unknown(A.RULE_DATE_REQUIRED);

  const finding = (outcome: RuleFinding["outcome"], reasonCodes: string[]): RuleFinding =>
    ({ ruleId: ATT_18060_RULE_ID, ruleVersion: version.ruleVersion, outcome, reasonCodes, inputFactIds });
  const flag = (suffix: string, reasonCode: string): SourceInconsistencyV1 =>
    inconsistency({ id: `conf.att18060.${suffix}.${input.attributeFact.factId}`, factKey: "attribute.location", factIds, kind: "VALUE_CONFLICT", severity: "REVIEW", reasonCode });
  const done = (inconsistencies: SourceInconsistencyV1[], f: RuleFinding) => ({ inconsistencies, findings: [f], ruleVersion: version.ruleVersion });

  if (input.declaredLocation === version.locationDuring) {
    if (version.locationDuring === "LPCO" && !(input.lpcoModel && version.lpcoModels.includes(input.lpcoModel.trim().toUpperCase()))) {
      return done([flag("model", A.LPCO_MODEL_MISMATCH)], finding("NON_COMPLIANT", [A.LPCO_MODEL_MISMATCH]));
    }
    return done([], finding("COMPLIANT", []));
  }
  if (input.declaredLocation === "CATALOG" && version.locationDuring === "LPCO") {
    if (input.productAlreadyRegistered) return done([], finding("NOT_APPLICABLE", []));
    return done([flag("outdated", A.LOCATION_OUTDATED)], finding("NON_COMPLIANT", [A.LOCATION_OUTDATED]));
  }
  return done([flag("early", A.LOCATION_NOT_YET_EFFECTIVE)], finding("NON_COMPLIANT", [A.LOCATION_NOT_YET_EFFECTIVE]));
}

/** Conditional dependencies the rule version declares for the date (the Comunicado removed two of them). */
export function conditionalsOn(applicationDate: string): readonly AttributeConditional[] | undefined {
  return selectAttributeRuleVersion(applicationDate)?.conditionals;
}
