import test from "node:test";
import assert from "node:assert/strict";
import type { SourceSnapshotRefV1 } from "@eiah/contracts";
import {
  PRE_DUIMP_CONFERENCE_REASON_CODES as R,
  PreDuimpConferenceError,
  buildRegulatoryEvaluation,
  conferIncotermGroups,
  conferLpcoPerItem,
  conferDeadlineAgainstPublication,
  conferUfScope,
  parseCalendarDate,
  conferValueAgainstGuide,
  parseAmount,
} from "./preDuimpConferences";

const ref = (factId: string, raw: string) => ({ factId, raw });
const snapshot = (authorityClass: SourceSnapshotRefV1["authorityClass"], sourceRole: SourceSnapshotRefV1["sourceRole"] = "REGULATORY_CORPUS"): SourceSnapshotRefV1 => ({
  schemaVersion: "source-snapshot-ref.v1", snapshotId: "snap-1", sourceId: "source-a", sourceRole, authorityClass,
  capturedAt: "2026-12-15T10:00:00.000Z", contentHash: `sha256:${"a".repeat(64)}`, locator: "synthetic-fixture",
});

test("amounts parse exactly, with Brazilian and plain formats, never through floating point", () => {
  for (const [raw, expected] of [["1.234,56", 12345600n], ["1234,56", 12345600n], ["1234.56", 12345600n], ["123456", 1234560000n], ["R$ 10,5", 105000n], ["1.234.567", 12345670000n], ["0,07", 700n]] as const) {
    assert.deepEqual(parseAmount(raw), { ok: true, units: expected }, raw);
  }
  const units = (raw: string) => { const parsed = parseAmount(raw); assert.equal(parsed.ok, true); return (parsed as { units: bigint }).units; };
  assert.equal(units("0,1") + units("0,2"), units("0,3"));
});

test("ambiguous or malformed amounts are refused instead of guessed", () => {
  assert.deepEqual(parseAmount("1.234"), { ok: false, reason: "AMBIGUOUS_SEPARATOR" });
  assert.deepEqual(parseAmount("1,234"), { ok: false, reason: "AMBIGUOUS_SEPARATOR" });
  for (const raw of ["", "abc", "-5", "1..2", "12.34.5", "1,2,3", "1.234,56,7", "12,34567"]) assert.equal(parseAmount(raw).ok, false, raw);
  assert.deepEqual(parseAmount("  "), { ok: false, reason: "EMPTY" });
});

test("value conference: equal formats agree; a separator suspect and any other objective gap both block", () => {
  assert.equal(conferValueAgainstGuide(ref("f1", "1.234,56"), ref("f2", "1234,56")).status, "EQUAL");
  const sep = conferValueAgainstGuide(ref("f1", "1.234,56"), ref("f2", "123456"));
  assert.equal(sep.status, "SEPARATOR_SUSPECT");
  assert.equal(sep.inconsistencies[0]?.severity, "BLOCK");
  assert.equal(sep.inconsistencies[0]?.reasonCode, R.VALUE_SEPARATOR_SUSPECT);
  assert.deepEqual(sep.inconsistencies[0]?.factIds, ["f1", "f2"]);
  const dif = conferValueAgainstGuide(ref("f1", "1.234,56"), ref("f2", "1.234,57"));
  assert.equal(dif.status, "DIFFERENT");
  assert.equal(dif.inconsistencies[0]?.severity, "BLOCK");
  assert.equal(dif.inconsistencies[0]?.reasonCode, R.VALUE_DIVERGENT);
  assert.equal(dif.inconsistencies[0]?.kind, "VALUE_CONFLICT");
});

test("value conference never picks a winner and flags unreadable or ambiguous input for review", () => {
  const ambiguous = conferValueAgainstGuide(ref("f1", "1.234"), ref("f2", "1234"));
  assert.equal(ambiguous.status, "INVALID");
  assert.equal(ambiguous.inconsistencies[0]?.reasonCode, R.VALUE_AMBIGUOUS_SEPARATOR);
  const garbage = conferValueAgainstGuide(ref("f1", "mil"), ref("f2", "1000"));
  assert.equal(garbage.inconsistencies[0]?.kind, "INVALID_FORMAT");
  assert.equal(garbage.inconsistencies[0]?.reasonCode, R.VALUE_FORMAT_INVALID);
  const result = conferValueAgainstGuide(ref("f1", "1,00"), ref("f2", "100"));
  assert.deepEqual(Object.keys(result).sort(), ["differenceFormatted", "differenceUnits", "inconsistencies", "status"]);
  assert.equal(Object.keys(result).some((key) => /correct|winner|right/i.test(key)), false);
});

test("same digits with a shifted decimal position is a separator suspect, not a plain difference (factor 10 included)", () => {
  for (const [a, b] of [["1.234,56", "12.345,6"], ["1.234,56", "123456"], ["0,5", "5"], ["R$ 10,00", "1000"]] as const) {
    const result = conferValueAgainstGuide(ref("f1", a), ref("f2", b));
    assert.equal(result.status, "SEPARATOR_SUSPECT", `${a} × ${b}`);
    assert.equal(result.inconsistencies[0]?.severity, "BLOCK");
    assert.equal(result.inconsistencies[0]?.reasonCode, R.VALUE_SEPARATOR_SUSPECT);
  }
  assert.equal(conferValueAgainstGuide(ref("f1", "1.234,56"), ref("f2", "1.234,65")).status, "DIFFERENT");
});

test("a divergence reports the absolute gap as evidence without choosing a side", () => {
  const forward = conferValueAgainstGuide(ref("f1", "1.234,56"), ref("f2", "1.234,57"));
  const backward = conferValueAgainstGuide(ref("f1", "1.234,57"), ref("f2", "1.234,56"));
  assert.equal(forward.status, "DIFFERENT");
  assert.equal("differenceFormatted" in forward && forward.differenceFormatted, "0,01");
  assert.equal("differenceFormatted" in backward && backward.differenceFormatted, "0,01");
  const large = conferValueAgainstGuide(ref("f1", "10.000,00"), ref("f2", "9.500,50"));
  assert.equal("differenceFormatted" in large && large.differenceFormatted, "499,50");
  assert.equal("differenceUnits" in conferValueAgainstGuide(ref("f1", "10,00"), ref("f2", "10,00")), false);
  assert.equal("differenceUnits" in conferValueAgainstGuide(ref("f1", "mil"), ref("f2", "10,00")), false);
});

test("incoterm conference: same group is compliant, mixed groups block, unknown codes are never silently accepted", () => {
  const same = conferIncotermGroups([{ itemId: "1", factId: "i1", incoterm: "fob" }, { itemId: "2", factId: "i2", incoterm: " CFR " }]);
  assert.equal(same.findings[0]?.outcome, "COMPLIANT");
  assert.equal(same.inconsistencies.length, 0);
  const mixed = conferIncotermGroups([{ itemId: "1", factId: "i1", incoterm: "FOB" }, { itemId: "2", factId: "i2", incoterm: "CIF" }]);
  assert.equal(mixed.findings[0]?.outcome, "NON_COMPLIANT");
  assert.equal(mixed.inconsistencies[0]?.severity, "BLOCK");
  assert.deepEqual(mixed.inconsistencies[0]?.factIds, ["i1", "i2"]);
  const unknown = conferIncotermGroups([{ itemId: "1", factId: "i1", incoterm: "FOB" }, { itemId: "2", factId: "i2", incoterm: "XYZ" }]);
  assert.equal(unknown.findings[0]?.outcome, "UNKNOWN");
  assert.equal(unknown.inconsistencies[0]?.reasonCode, R.INCOTERM_UNKNOWN);
  assert.equal(conferIncotermGroups([]).findings[0]?.outcome, "UNKNOWN");
});

test("incoterm conference: C+F and C+I belong to their groups and a lone mixed pair is still blocked", () => {
  assert.equal(conferIncotermGroups([{ itemId: "1", factId: "i1", incoterm: "C+F" }, { itemId: "2", factId: "i2", incoterm: "EXW" }]).findings[0]?.outcome, "COMPLIANT");
  assert.equal(conferIncotermGroups([{ itemId: "1", factId: "i1", incoterm: "C+I" }, { itemId: "2", factId: "i2", incoterm: "FCA" }]).findings[0]?.outcome, "NON_COMPLIANT");
});

test("lpco conference: up to three of different models pass; a fourth or a repeated model blocks", () => {
  const lpco = (number: string, model: string) => ({ number, model });
  assert.equal(conferLpcoPerItem([{ itemId: "1", factId: "i1", lpcos: [lpco("1", "A"), lpco("2", "B"), lpco("3", "C")] }]).findings[0]?.outcome, "COMPLIANT");
  const four = conferLpcoPerItem([{ itemId: "1", factId: "i1", lpcos: [lpco("1", "A"), lpco("2", "B"), lpco("3", "C"), lpco("4", "D")] }]);
  assert.equal(four.findings[0]?.outcome, "NON_COMPLIANT");
  assert.equal(four.inconsistencies[0]?.reasonCode, R.LPCO_PER_ITEM_EXCEEDED);
  const dup = conferLpcoPerItem([{ itemId: "1", factId: "i1", lpcos: [lpco("1", "a"), lpco("2", " A ")] }]);
  assert.equal(dup.inconsistencies[0]?.reasonCode, R.LPCO_MODEL_DUPLICATED);
  assert.equal(conferLpcoPerItem([]).findings[0]?.outcome, "UNKNOWN");
});

test("uf conference: divergence needs the state source, never an inferred rule; invalid codes and absent data are explicit", () => {
  assert.equal(conferUfScope(ref("u1", "sc"), ref("u2", "SC")).status, "SAME");
  const divergent = conferUfScope(ref("u1", "SC"), ref("u2", "DF"));
  assert.equal(divergent.status, "DIVERGENT");
  assert.equal(divergent.inconsistencies[0]?.kind, "SOURCE_SCOPE_MISMATCH");
  assert.equal(divergent.inconsistencies[0]?.reasonCode, R.UF_DIVERGENCE_STATE_SOURCE_REQUIRED);
  const invalid = conferUfScope(ref("u1", "XX"), ref("u2", "DF"));
  assert.equal(invalid.status, "INVALID");
  assert.deepEqual(invalid.inconsistencies[0]?.factIds, ["u1"]);
  assert.equal(conferUfScope(undefined, ref("u2", "DF")).status, "NOT_ASSESSED");
});

test("a conclusive evaluation requires a PRIMARY regulatory snapshot; advisory or secondary material cannot close it", () => {
  const finding = conferIncotermGroups([{ itemId: "1", factId: "i1", incoterm: "FOB" }]).findings[0]!;
  const common = { evaluatedAt: "2026-12-15T10:00:00.000Z", jurisdiction: "BR-RFB" };
  for (const refs of [[], [snapshot("ADVISORY")], [snapshot("SECONDARY")], [snapshot("PRIMARY", "CASE_INPUT")]]) {
    assert.throws(() => buildRegulatoryEvaluation(finding, { ...common, legalSourceRefs: refs }), (error: unknown) =>
      error instanceof PreDuimpConferenceError && error.reasonCode === R.RULE_SOURCE_REQUIRED);
  }
  const evaluation = buildRegulatoryEvaluation(finding, { ...common, legalSourceRefs: [snapshot("PRIMARY")] });
  assert.equal(evaluation.outcome, "COMPLIANT");
  assert.equal(evaluation.ruleVersion, "candidate-1");
});

test("an inconclusive evaluation keeps its reasonCode and accepts any source reference, never inventing conformity", () => {
  const finding = conferIncotermGroups([]).findings[0]!;
  const evaluation = buildRegulatoryEvaluation(finding, { evaluatedAt: "2026-12-15T10:00:00.000Z", jurisdiction: "BR-RFB", legalSourceRefs: [snapshot("ADVISORY")] });
  assert.equal(evaluation.outcome, "UNKNOWN");
  assert.deepEqual(evaluation.reasonCodes, [R.RULE_INPUT_INCOMPLETE]);
  assert.throws(() => buildRegulatoryEvaluation(finding, { evaluatedAt: "2026-12-15T10:00:00.000Z", jurisdiction: "BR-RFB", legalSourceRefs: [] }), PreDuimpConferenceError);
});

test("consulta 46 case: deadline 05/01/2026 for a notice published 04/12/2026 goes to review and is never corrected", () => {
  const result = conferDeadlineAgainstPublication(ref("pub", "04/12/2026"), ref("due", "05/01/2026"));
  assert.equal(result.status, "BEFORE_PUBLICATION");
  assert.equal(result.declaredDeadline, "05/01/2026");
  assert.equal(result.inconsistencies[0]?.severity, "REVIEW");
  assert.equal(result.inconsistencies[0]?.kind, "VALUE_CONFLICT");
  assert.equal(result.inconsistencies[0]?.reasonCode, R.DEADLINE_BEFORE_PUBLICATION);
  assert.deepEqual(result.inconsistencies[0]?.factIds, ["pub", "due"]);
  assert.equal("daysBeforePublication" in result && result.daysBeforePublication, 333);
  assert.deepEqual("yearTypoHypothesis" in result && result.yearTypoHypothesis, { label: "HYPOTHESIS_NOT_A_FACT", candidateDeadline: "2027-01-05" });
});

test("deadline on or after publication is consistent; a distant past date gets no year hypothesis", () => {
  assert.equal(conferDeadlineAgainstPublication(ref("p", "2026-12-04"), ref("d", "2026-12-04")).status, "CONSISTENT");
  assert.equal(conferDeadlineAgainstPublication(ref("p", "04/12/2026"), ref("d", "12/01/2027")).inconsistencies.length, 0);
  const old = conferDeadlineAgainstPublication(ref("p", "04/12/2026"), ref("d", "05/01/2020"));
  assert.equal(old.status, "BEFORE_PUBLICATION");
  assert.equal("yearTypoHypothesis" in old, false);
});

test("dates are strict: impossible, two-digit-year and mixed-format dates are refused for review", () => {
  for (const bad of ["31/02/2026", "05/01/26", "2026/12/04", "4/12/2026", "", "amanhã"]) {
    assert.equal(parseCalendarDate(bad).ok, false, bad);
    const result = conferDeadlineAgainstPublication(ref("p", "04/12/2026"), ref("d", bad));
    assert.equal(result.status, "INVALID", bad);
    assert.equal(result.inconsistencies[0]?.reasonCode, R.DATE_FORMAT_INVALID);
  }
  assert.equal(parseCalendarDate("29/02/2028").ok, true);
  assert.equal(parseCalendarDate("29/02/2026").ok, false);
});

test("conferences are pure: inputs are not mutated and repeated calls give the same result", () => {
  const items = [{ itemId: "1", factId: "i1", incoterm: "FOB" }, { itemId: "2", factId: "i2", incoterm: "CIF" }];
  const before = structuredClone(items);
  assert.deepEqual(conferIncotermGroups(items), conferIncotermGroups(items));
  assert.deepEqual(items, before);
  assert.deepEqual(conferValueAgainstGuide(ref("a", "10,00"), ref("b", "1000")), conferValueAgainstGuide(ref("a", "10,00"), ref("b", "1000")));
});
