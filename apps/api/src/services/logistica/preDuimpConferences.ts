import {
  regulatoryRuleEvaluationV1Schema,
  sourceInconsistencyV1Schema,
  type RegulatoryRuleEvaluationV1,
  type SourceInconsistencyV1,
  type SourceSnapshotRefV1,
} from "@eiah/contracts";

/**
 * PRE-DUIMP deterministic conferences (shadow, read-only, no I/O, no AI, no clock).
 *
 * A conference only reports what the supplied data shows. It never decides which value is
 * correct, never grants readiness and never concludes a legal outcome by itself: a rule finding
 * becomes a RegulatoryRuleEvaluationV1 only through `buildRegulatoryEvaluation`, which fails
 * closed unless the caller supplies an immutable PRIMARY source snapshot.
 */
export const PRE_DUIMP_CONFERENCE_METHOD_VERSION = "pre-duimp.conferences.v1" as const;

export const PRE_DUIMP_CONFERENCE_REASON_CODES = {
  VALUE_SEPARATOR_SUSPECT: "PRE_DUIMP_VALUE_SEPARATOR_SUSPECT",
  VALUE_DIVERGENT: "PRE_DUIMP_VALUE_DIVERGENT",
  VALUE_FORMAT_INVALID: "PRE_DUIMP_VALUE_FORMAT_INVALID",
  VALUE_AMBIGUOUS_SEPARATOR: "PRE_DUIMP_VALUE_AMBIGUOUS_SEPARATOR",
  INCOTERM_UNKNOWN: "PRE_DUIMP_INCOTERM_UNKNOWN",
  INCOTERM_GROUP_MIXED: "PRE_DUIMP_INCOTERM_GROUP_MIXED",
  LPCO_PER_ITEM_EXCEEDED: "PRE_DUIMP_LPCO_PER_ITEM_EXCEEDED",
  LPCO_MODEL_DUPLICATED: "PRE_DUIMP_LPCO_MODEL_DUPLICATED",
  UF_FORMAT_INVALID: "PRE_DUIMP_UF_FORMAT_INVALID",
  UF_DIVERGENCE_STATE_SOURCE_REQUIRED: "PRE_DUIMP_UF_DIVERGENCE_STATE_SOURCE_REQUIRED",
  DEADLINE_BEFORE_PUBLICATION: "PRE_DUIMP_DEADLINE_BEFORE_PUBLICATION",
  DATE_FORMAT_INVALID: "PRE_DUIMP_DATE_FORMAT_INVALID",
  RULE_SOURCE_REQUIRED: "PRE_DUIMP_RULE_SOURCE_REQUIRED",
  RULE_INPUT_INCOMPLETE: "PRE_DUIMP_RULE_INPUT_INCOMPLETE",
} as const;
export type PreDuimpConferenceReasonCode =
  (typeof PRE_DUIMP_CONFERENCE_REASON_CODES)[keyof typeof PRE_DUIMP_CONFERENCE_REASON_CODES];

const R = PRE_DUIMP_CONFERENCE_REASON_CODES;
const FACT_KEY_PREFIX = "log.pre_duimp.";

/** A declared datum that already exists as a fact of the case. The factId is what links evidence. */
export type ConferenceFactRef = { readonly factId: string; readonly raw: string };

export type RuleFinding = {
  readonly ruleId: string;
  /** "candidate-*" until the rule text is confirmed against the primary source. */
  readonly ruleVersion: string;
  readonly outcome: RegulatoryRuleEvaluationV1["outcome"];
  readonly reasonCodes: readonly string[];
  readonly inputFactIds: readonly string[];
};

export type ConferenceResult = {
  readonly inconsistencies: readonly SourceInconsistencyV1[];
  readonly findings: readonly RuleFinding[];
};

export class PreDuimpConferenceError extends Error {
  constructor(readonly reasonCode: PreDuimpConferenceReasonCode, message: string) {
    super(message);
    this.name = "PreDuimpConferenceError";
  }
}

const unique = (values: readonly string[]) => [...new Set(values)];

export function inconsistency(input: {
  id: string;
  factKey: string;
  factIds: readonly string[];
  kind: SourceInconsistencyV1["kind"];
  severity: SourceInconsistencyV1["severity"];
  reasonCode: string;
}): SourceInconsistencyV1 {
  return sourceInconsistencyV1Schema.parse({
    schemaVersion: "source-inconsistency.v1",
    inconsistencyId: input.id,
    factKey: FACT_KEY_PREFIX + input.factKey,
    factIds: unique(input.factIds),
    kind: input.kind,
    severity: input.severity,
    status: "OPEN",
    reasonCode: input.reasonCode,
  });
}

/* ------------------------------------------------------------------ amounts */

/** Fixed-point amount, 4 decimal places, exact (no floating point anywhere). */
const AMOUNT_SCALE = 4;
export type ParsedAmount =
  | { readonly ok: true; readonly units: bigint }
  | { readonly ok: false; readonly reason: "EMPTY" | "INVALID_FORMAT" | "AMBIGUOUS_SEPARATOR" };

const toUnits = (integerPart: string, fraction: string) =>
  BigInt(integerPart + fraction.padEnd(AMOUNT_SCALE, "0"));

/**
 * Parses a Brazilian or plain amount without guessing. "1.234" and "1,234" (one separator followed
 * by exactly three digits) are ambiguous between a thousands group and a decimal and are refused,
 * because guessing wrong is exactly the failure this conference exists to catch.
 */
export function parseAmount(raw: string): ParsedAmount {
  const text = raw.replace(/ /g, " ").replace(/^\s*(?:R\$|US\$|\$)\s*/i, "").replace(/\s+/g, "");
  if (text === "") return { ok: false, reason: "EMPTY" };
  if (/^\d+$/.test(text)) return { ok: true, units: toUnits(text, "") };
  if (!/^\d[\d.,]*\d$/.test(text)) return { ok: false, reason: "INVALID_FORMAT" };
  const lastDot = text.lastIndexOf(".");
  const lastComma = text.lastIndexOf(",");
  const decimalAt = Math.max(lastDot, lastComma);
  if (lastDot >= 0 && lastComma >= 0) {
    const thousands = lastDot > lastComma ? "," : ".";
    const integerPart = text.slice(0, decimalAt);
    const fraction = text.slice(decimalAt + 1);
    const grouped = new RegExp(`^\\d{1,3}(?:\\${thousands}\\d{3})*$`);
    if (!grouped.test(integerPart) || !/^\d{1,4}$/.test(fraction)) return { ok: false, reason: "INVALID_FORMAT" };
    return { ok: true, units: toUnits(integerPart.split(thousands).join(""), fraction) };
  }
  const separator = lastDot >= 0 ? "." : ",";
  const parts = text.split(separator);
  if (parts.length > 2) {
    const grouped = new RegExp(`^\\d{1,3}(?:\\${separator}\\d{3})+$`);
    return grouped.test(text) ? { ok: true, units: toUnits(parts.join(""), "") } : { ok: false, reason: "INVALID_FORMAT" };
  }
  const [integerPart, fraction] = parts as [string, string];
  if (fraction.length === 3 && integerPart.length <= 3) return { ok: false, reason: "AMBIGUOUS_SEPARATOR" };
  if (fraction.length > AMOUNT_SCALE) return { ok: false, reason: "INVALID_FORMAT" };
  return { ok: true, units: toUnits(integerPart, fraction) };
}

export type ValueConferenceStatus = "EQUAL" | "SEPARATOR_SUSPECT" | "DIFFERENT" | "INVALID";

/** Digits of a declared amount, ignoring separators, currency marks and leading zeros. */
const significantDigits = (raw: string) => raw.replace(/\D/g, "").replace(/^0+(?=\d)/, "");

/** Formats fixed-point units as "1.234,56" for display and evidence (never used for comparison). */
export function formatAmountUnits(units: bigint): string {
  const cents = (units + 50n) / 100n;
  const digits = cents.toString().padStart(3, "0");
  return `${digits.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, ".")},${digits.slice(-2)}`;
}

/** Declared calculated value × value on the guide. Reports divergence; never says which one is right. */
export function conferValueAgainstGuide(calculated: ConferenceFactRef, guide: ConferenceFactRef) {
  const factIds = [calculated.factId, guide.factId];
  const id = `conf.value.${calculated.factId}.${guide.factId}`;
  const a = parseAmount(calculated.raw);
  const b = parseAmount(guide.raw);
  if (!a.ok || !b.ok) {
    const ambiguous = (!a.ok && a.reason === "AMBIGUOUS_SEPARATOR") || (!b.ok && b.reason === "AMBIGUOUS_SEPARATOR");
    return {
      status: "INVALID" as ValueConferenceStatus,
      inconsistencies: [inconsistency({
        id, factKey: "value.guide_vs_calculated", factIds, kind: "INVALID_FORMAT", severity: "REVIEW",
        reasonCode: ambiguous ? R.VALUE_AMBIGUOUS_SEPARATOR : R.VALUE_FORMAT_INVALID,
      })],
    };
  }
  if (a.units === b.units) return { status: "EQUAL" as ValueConferenceStatus, inconsistencies: [] as SourceInconsistencyV1[] };
  // Same digits with a different decimal position (factor 10, 100, 1000...) is a lost or shifted separator.
  const sepSuspect = significantDigits(calculated.raw) === significantDigits(guide.raw)
    || a.units * 100n === b.units || b.units * 100n === a.units;
  const differenceUnits = a.units > b.units ? a.units - b.units : b.units - a.units;
  return {
    status: (sepSuspect ? "SEPARATOR_SUSPECT" : "DIFFERENT") as ValueConferenceStatus,
    /** Absolute gap in fixed-point units (4 decimals); evidence only, it does not say which side is right. */
    differenceUnits,
    differenceFormatted: formatAmountUnits(differenceUnits),
    inconsistencies: [inconsistency({
      id, factKey: "value.guide_vs_calculated", factIds, kind: "VALUE_CONFLICT",
      // Any objective divergence blocks until the tax owner confirms the value (same as the cockpit).
      severity: "BLOCK",
      reasonCode: sepSuspect ? R.VALUE_SEPARATOR_SUSPECT : R.VALUE_DIVERGENT,
    })],
  };
}

/* ----------------------------------------------------------------- incoterm */

/** Candidate rule: all items of one DUIMP in the same Incoterm group (to confirm against the primary source). */
export const INCOTERM_GROUPS = {
  1: ["EXW", "FAS", "FCA", "FOB", "OCV", "C+F", "CFR", "CPT"],
  2: ["C+I", "DAT", "CIF", "CIP", "DAP"],
} as const;
const INCOTERM_GROUP_BY_CODE = new Map<string, 1 | 2>([
  ...INCOTERM_GROUPS[1].map((code) => [code, 1 as const] as const),
  ...INCOTERM_GROUPS[2].map((code) => [code, 2 as const] as const),
]);
export const INCOTERM_RULE_ID = "pre_duimp.incoterm.same_group" as const;
export const CANDIDATE_RULE_VERSION = "candidate-1" as const;

export type IncotermItem = { readonly itemId: string; readonly factId: string; readonly incoterm: string };

export function conferIncotermGroups(items: readonly IncotermItem[]): ConferenceResult {
  const found: SourceInconsistencyV1[] = [];
  const inputFactIds = unique(items.map((item) => item.factId));
  const known = new Map<string, 1 | 2>();
  for (const item of items) {
    const group = INCOTERM_GROUP_BY_CODE.get(item.incoterm.trim().toUpperCase().replace(/\s+/g, ""));
    if (group) known.set(item.factId, group);
    else found.push(inconsistency({
      id: `conf.incoterm.unknown.${item.factId}`, factKey: "incoterm", factIds: [item.factId],
      kind: "INVALID_FORMAT", severity: "REVIEW", reasonCode: R.INCOTERM_UNKNOWN,
    }));
  }
  const groups = new Set(known.values());
  if (groups.size > 1) found.push(inconsistency({
    id: "conf.incoterm.group_mixed", factKey: "incoterm", factIds: [...known.keys()],
    kind: "VALUE_CONFLICT", severity: "BLOCK", reasonCode: R.INCOTERM_GROUP_MIXED,
  }));
  const outcome: RuleFinding["outcome"] = groups.size > 1 ? "NON_COMPLIANT"
    : items.length === 0 || found.length > 0 ? "UNKNOWN" : "COMPLIANT";
  const reasonCodes: PreDuimpConferenceReasonCode[] = outcome === "NON_COMPLIANT" ? [R.INCOTERM_GROUP_MIXED]
    : outcome === "UNKNOWN" ? [items.length === 0 ? R.RULE_INPUT_INCOMPLETE : R.INCOTERM_UNKNOWN] : [];
  return { inconsistencies: found, findings: [{ ruleId: INCOTERM_RULE_ID, ruleVersion: CANDIDATE_RULE_VERSION, outcome, reasonCodes, inputFactIds }] };
}

/* --------------------------------------------------------------------- LPCO */

/** Candidate rule: at most 3 LPCO per item, each of a different model. */
export const LPCO_RULE_ID = "pre_duimp.lpco.max_three_distinct_models" as const;
export const LPCO_MAX_PER_ITEM = 3;
export type LpcoItem = {
  readonly itemId: string;
  readonly factId: string;
  readonly lpcos: readonly { readonly number: string; readonly model: string }[];
};

export function conferLpcoPerItem(items: readonly LpcoItem[]): ConferenceResult {
  const found: SourceInconsistencyV1[] = [];
  const reasonCodes: PreDuimpConferenceReasonCode[] = [];
  for (const item of items) {
    if (item.lpcos.length > LPCO_MAX_PER_ITEM) {
      found.push(inconsistency({
        id: `conf.lpco.exceeded.${item.factId}`, factKey: "item.lpco", factIds: [item.factId],
        kind: "VALUE_CONFLICT", severity: "BLOCK", reasonCode: R.LPCO_PER_ITEM_EXCEEDED,
      }));
      reasonCodes.push(R.LPCO_PER_ITEM_EXCEEDED);
    }
    const models = item.lpcos.map((lpco) => lpco.model.trim().toUpperCase());
    if (new Set(models).size !== models.length) {
      found.push(inconsistency({
        id: `conf.lpco.model_duplicated.${item.factId}`, factKey: "item.lpco", factIds: [item.factId],
        kind: "VALUE_CONFLICT", severity: "BLOCK", reasonCode: R.LPCO_MODEL_DUPLICATED,
      }));
      reasonCodes.push(R.LPCO_MODEL_DUPLICATED);
    }
  }
  const outcome: RuleFinding["outcome"] = items.length === 0 ? "UNKNOWN" : found.length > 0 ? "NON_COMPLIANT" : "COMPLIANT";
  return {
    inconsistencies: found,
    findings: [{
      ruleId: LPCO_RULE_ID, ruleVersion: CANDIDATE_RULE_VERSION, outcome,
      reasonCodes: outcome === "UNKNOWN" ? [R.RULE_INPUT_INCOMPLETE] : unique(reasonCodes) as PreDuimpConferenceReasonCode[],
      inputFactIds: unique(items.map((item) => item.factId)),
    }],
  };
}

/* ----------------------------------------------------------------------- UF */

const UF_CODES = new Set("AC AL AP AM BA CE DF ES GO MA MT MS MG PA PB PR PE PI RJ RN RS RO RR SC SP SE TO".split(" "));

/**
 * Clearing UF × recipient UF. A divergence is never resolved by inferring the rule from the port UF:
 * it is a scope mismatch that needs the state source and a human. Both missing is "not assessed".
 */
export function conferUfScope(clearing: ConferenceFactRef | undefined, recipient: ConferenceFactRef | undefined) {
  if (!clearing || !recipient) return { status: "NOT_ASSESSED" as const, inconsistencies: [] as SourceInconsistencyV1[] };
  const factIds = [clearing.factId, recipient.factId];
  const a = clearing.raw.trim().toUpperCase();
  const b = recipient.raw.trim().toUpperCase();
  const invalid = [{ ref: clearing, code: a }, { ref: recipient, code: b }]
    .filter((entry) => !UF_CODES.has(entry.code)).map((entry) => entry.ref.factId);
  if (invalid.length > 0) return {
    status: "INVALID" as const,
    inconsistencies: [inconsistency({ id: `conf.uf.invalid.${invalid.join(".")}`, factKey: "uf", factIds: invalid, kind: "INVALID_FORMAT", severity: "REVIEW", reasonCode: R.UF_FORMAT_INVALID })],
  };
  if (a === b) return { status: "SAME" as const, inconsistencies: [] as SourceInconsistencyV1[] };
  return {
    status: "DIVERGENT" as const,
    inconsistencies: [inconsistency({ id: `conf.uf.divergent.${clearing.factId}.${recipient.factId}`, factKey: "uf", factIds, kind: "SOURCE_SCOPE_MISMATCH", severity: "REVIEW", reasonCode: R.UF_DIVERGENCE_STATE_SOURCE_REQUIRED })],
  };
}

/* ----------------------------------------------------------------- dates */

const DAY_MS = 86_400_000;

/** Strict calendar date: DD/MM/YYYY or YYYY-MM-DD only. Ambiguous or impossible dates are refused. */
export function parseCalendarDate(raw: string): { ok: true; year: number; month: number; day: number; utcMs: number } | { ok: false } {
  const text = raw.trim();
  const br = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text);
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  const [year, month, day] = br ? [Number(br[3]), Number(br[2]), Number(br[1])]
    : iso ? [Number(iso[1]), Number(iso[2]), Number(iso[3])] : [0, 0, 0];
  if (!year) return { ok: false };
  const utcMs = Date.UTC(year, month - 1, day);
  const check = new Date(utcMs);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return { ok: false };
  return { ok: true, year, month, day, utcMs };
}

const isoDate = (year: number, month: number, day: number) =>
  `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;

export type DeadlineConferenceStatus = "CONSISTENT" | "BEFORE_PUBLICATION" | "INVALID";

/**
 * Publication date × declared deadline of an official notice or public consultation.
 * A deadline before its own publication is a source-data inconsistency: the declared field is kept
 * as is (never corrected) and goes to human review. A next-year reading is offered only as a
 * labelled hypothesis, never as a value.
 */
export function conferDeadlineAgainstPublication(publication: ConferenceFactRef, deadline: ConferenceFactRef) {
  const factIds = [publication.factId, deadline.factId];
  const id = `conf.deadline.${publication.factId}.${deadline.factId}`;
  const published = parseCalendarDate(publication.raw);
  const due = parseCalendarDate(deadline.raw);
  const declaredDeadline = deadline.raw;
  if (!published.ok || !due.ok) {
    return {
      status: "INVALID" as DeadlineConferenceStatus,
      declaredDeadline,
      inconsistencies: [inconsistency({
        id, factKey: "deadline.vs_publication", factIds, kind: "INVALID_FORMAT", severity: "REVIEW", reasonCode: R.DATE_FORMAT_INVALID,
      })],
    };
  }
  if (due.utcMs >= published.utcMs) {
    return { status: "CONSISTENT" as DeadlineConferenceStatus, declaredDeadline, inconsistencies: [] as SourceInconsistencyV1[] };
  }
  const nextYear = parseCalendarDate(isoDate(due.year + 1, due.month, due.day));
  const plausible = nextYear.ok && nextYear.utcMs >= published.utcMs && nextYear.utcMs - published.utcMs <= 366 * DAY_MS;
  return {
    status: "BEFORE_PUBLICATION" as DeadlineConferenceStatus,
    declaredDeadline,
    daysBeforePublication: Math.round((published.utcMs - due.utcMs) / DAY_MS),
    ...(plausible ? { yearTypoHypothesis: { label: "HYPOTHESIS_NOT_A_FACT" as const, candidateDeadline: isoDate(due.year + 1, due.month, due.day) } } : {}),
    inconsistencies: [inconsistency({
      id, factKey: "deadline.vs_publication", factIds, kind: "VALUE_CONFLICT", severity: "REVIEW", reasonCode: R.DEADLINE_BEFORE_PUBLICATION,
    })],
  };
}

/* ------------------------------------------------------- source authority */

/**
 * Turns a deterministic finding into the contract evaluation. Fails closed:
 * COMPLIANT / NON_COMPLIANT require at least one PRIMARY regulatory snapshot (ADVISORY or SECONDARY
 * material can never close a conclusion); UNKNOWN only needs some source reference by contract.
 */
export function buildRegulatoryEvaluation(
  finding: RuleFinding,
  input: { readonly legalSourceRefs: readonly SourceSnapshotRefV1[]; readonly evaluatedAt: string; readonly jurisdiction: string },
): RegulatoryRuleEvaluationV1 {
  const conclusive = finding.outcome === "COMPLIANT" || finding.outcome === "NON_COMPLIANT";
  const hasPrimary = input.legalSourceRefs.some((ref) => ref.authorityClass === "PRIMARY" && ref.sourceRole === "REGULATORY_CORPUS");
  if (input.legalSourceRefs.length === 0 || (conclusive && !hasPrimary)) {
    throw new PreDuimpConferenceError(R.RULE_SOURCE_REQUIRED, `rule ${finding.ruleId} requires a PRIMARY regulatory source snapshot`);
  }
  return regulatoryRuleEvaluationV1Schema.parse({
    schemaVersion: "regulatory-rule-evaluation.v1",
    evaluationId: `eval.${finding.ruleId}.${finding.ruleVersion}.${finding.inputFactIds.join(".") || "none"}`,
    ruleId: finding.ruleId,
    ruleVersion: finding.ruleVersion,
    jurisdiction: input.jurisdiction,
    legalSourceRefs: input.legalSourceRefs,
    inputFactIds: [...finding.inputFactIds],
    outcome: finding.outcome,
    reasonCodes: [...finding.reasonCodes],
    evaluatedAt: input.evaluatedAt,
  });
}
