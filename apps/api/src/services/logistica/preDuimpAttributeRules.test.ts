import test from "node:test";
import assert from "node:assert/strict";
import {
  ATT_18060_RULE_VERSIONS,
  PRE_DUIMP_ATTRIBUTE_REASON_CODES as A,
  SISCOMEX_COMUNICADO_IMPORTACAO_112_2026,
  conditionalsOn,
  conferAttributeLocation,
  selectAttributeRuleVersion,
} from "./preDuimpAttributeRules";
import { buildRegulatoryEvaluation } from "./preDuimpConferences";

const attr = { factId: "att", raw: "ATT_18060" };
const on = (date: string, extra: Partial<Parameters<typeof conferAttributeLocation>[0]> = {}) =>
  conferAttributeLocation({ attributeFact: attr, applicationDate: { factId: "date", raw: date }, declaredLocation: "LPCO", lpcoModel: "I00108", ...extra });

test("the active version follows the date: catalog until 13/12/2026, LPCO from 14/12/2026", () => {
  assert.equal(selectAttributeRuleVersion("13/12/2026")?.ruleVersion, "baseline-catalog");
  assert.equal(selectAttributeRuleVersion("2026-12-14")?.ruleVersion, "comunicado-112-2026");
  assert.equal(selectAttributeRuleVersion("15/12/2026")?.locationDuring, "LPCO");
  assert.equal(selectAttributeRuleVersion("31/02/2026"), undefined);
  assert.equal(selectAttributeRuleVersion("amanhã"), undefined);
});

test("versions never overlap and the source is an immutable PRIMARY snapshot with a content hash", () => {
  const [first, second] = ATT_18060_RULE_VERSIONS;
  assert.equal(first?.effectiveUntil, second?.effectiveFrom);
  assert.equal(SISCOMEX_COMUNICADO_IMPORTACAO_112_2026.authorityClass, "PRIMARY");
  assert.match(SISCOMEX_COMUNICADO_IMPORTACAO_112_2026.contentHash, /^sha256:[a-f0-9]{64}$/);
});

test("from 14/12 the attribute belongs in the LPCO models I00108 and I00109 (TA I1079 and I1080)", () => {
  for (const model of ["I00108", "i00109"]) {
    const result = on("14/12/2026", { lpcoModel: model });
    assert.equal(result.findings[0]?.outcome, "COMPLIANT");
    assert.equal(result.ruleVersion, "comunicado-112-2026");
    assert.equal(result.inconsistencies.length, 0);
  }
  const wrong = on("14/12/2026", { lpcoModel: "I00999" });
  assert.equal(wrong.inconsistencies[0]?.reasonCode, A.LPCO_MODEL_MISMATCH);
  assert.equal(on("14/12/2026", { lpcoModel: undefined }).inconsistencies[0]?.reasonCode, A.LPCO_MODEL_MISMATCH);
});

test("informing it in the catalog on or after 14/12 needs review, except for products already registered", () => {
  const outdated = on("15/12/2026", { declaredLocation: "CATALOG" });
  assert.equal(outdated.findings[0]?.outcome, "NON_COMPLIANT");
  assert.equal(outdated.inconsistencies[0]?.reasonCode, A.LOCATION_OUTDATED);
  assert.equal(outdated.inconsistencies[0]?.severity, "REVIEW");
  const preserved = on("15/12/2026", { declaredLocation: "CATALOG", productAlreadyRegistered: true });
  assert.equal(preserved.findings[0]?.outcome, "NOT_APPLICABLE");
  assert.equal(preserved.inconsistencies.length, 0);
});

test("before 14/12 the catalog is where it lives, and using the LPCO early is flagged as not yet effective", () => {
  assert.equal(on("13/12/2026", { declaredLocation: "CATALOG" }).findings[0]?.outcome, "COMPLIANT");
  const early = on("13/12/2026");
  assert.equal(early.inconsistencies[0]?.reasonCode, A.LOCATION_NOT_YET_EFFECTIVE);
  assert.equal(early.ruleVersion, "baseline-catalog");
});

test("the two conditional links are declared before 14/12 and removed from 14/12", () => {
  assert.deepEqual(conditionalsOn("13/12/2026")?.map((c) => `${c.attribute}<-${c.dependsOn}`), ["ATT_9795<-ATT_8822", "ATT_10176<-ATT_9374"]);
  assert.deepEqual(conditionalsOn("14/12/2026"), []);
  assert.equal(conditionalsOn("sem data"), undefined);
});

test("an unreadable date is never resolved to the latest rule: it stays unknown for human review", () => {
  const result = on("14/12/26");
  assert.equal(result.findings[0]?.outcome, "UNKNOWN");
  assert.equal(result.findings[0]?.ruleVersion, "unresolved");
  assert.equal(result.inconsistencies[0]?.reasonCode, A.RULE_DATE_REQUIRED);
  assert.equal(result.ruleVersion, undefined);
});

test("a conclusive result turns into a contract evaluation using the PRIMARY snapshot, and not without it", () => {
  const finding = on("15/12/2026", { declaredLocation: "CATALOG" }).findings[0]!;
  const evaluation = buildRegulatoryEvaluation(finding, { evaluatedAt: "2026-12-15T12:00:00.000Z", jurisdiction: "BR-SISCOMEX", legalSourceRefs: [SISCOMEX_COMUNICADO_IMPORTACAO_112_2026] });
  assert.equal(evaluation.ruleVersion, "comunicado-112-2026");
  assert.equal(evaluation.outcome, "NON_COMPLIANT");
  assert.deepEqual(evaluation.reasonCodes, [A.LOCATION_OUTDATED]);
  assert.throws(() => buildRegulatoryEvaluation(finding, { evaluatedAt: "2026-12-15T12:00:00.000Z", jurisdiction: "BR-SISCOMEX", legalSourceRefs: [] }));
});

test("evaluating is pure: same input, same output, and the input object is untouched", () => {
  const input = { attributeFact: attr, applicationDate: { factId: "date", raw: "15/12/2026" }, declaredLocation: "CATALOG" as const };
  const before = structuredClone(input);
  assert.deepEqual(conferAttributeLocation(input), conferAttributeLocation(input));
  assert.deepEqual(input, before);
});
