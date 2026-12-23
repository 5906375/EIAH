import test from "node:test";
import assert from "node:assert/strict";
import {
  DECLARATION_MODE_RULE_VERSION,
  PRE_DUIMP_DECLARATION_MODE_REASON_CODES as D,
  SISCOMEX_COMUNICADO_IMPORTACAO_113_2026,
  conferDeclarationMode,
} from "./preDuimpDeclarationModeRules";
import { buildRegulatoryEvaluation } from "./preDuimpConferences";

const check = (mode: string, date: string) => conferDeclarationMode({ modeFact: { factId: "mode", raw: mode }, applicationDate: { factId: "date", raw: date } });

test("DI and DSI cannot be registered from 11/12/2026: blocking, with the contract reason code", () => {
  for (const [mode, date] of [["DI", "11/12/2026"], ["dsi", "2026-12-15"], [" DI ", "01/01/2027"]] as const) {
    const result = check(mode, date);
    assert.equal(result.findings[0]?.outcome, "NON_COMPLIANT", `${mode} ${date}`);
    assert.equal(result.inconsistencies[0]?.severity, "BLOCK");
    assert.equal(result.inconsistencies[0]?.reasonCode, D.MODE_NOT_ALLOWED);
    assert.deepEqual(result.inconsistencies[0]?.factIds, ["mode", "date"]);
    assert.equal(result.findings[0]?.ruleVersion, DECLARATION_MODE_RULE_VERSION);
  }
});

test("before 11/12/2026 this source says nothing against DI or DSI, so the rule does not apply", () => {
  for (const date of ["10/12/2026", "2026-12-10", "01/06/2026"]) {
    const result = check("DI", date);
    assert.equal(result.findings[0]?.outcome, "NOT_APPLICABLE", date);
    assert.equal(result.inconsistencies.length, 0);
  }
});

test("DUIMP is compliant with this rule at any date", () => {
  for (const date of ["10/12/2026", "11/12/2026", "2027-01-08"]) assert.equal(check("duimp", date).findings[0]?.outcome, "COMPLIANT");
});

test("modes the source does not cover (LI, anything else) stay unknown for review, never guessed", () => {
  for (const mode of ["LI", "DUE", "", "declaração"]) {
    const result = check(mode, "15/12/2026");
    assert.equal(result.findings[0]?.outcome, "UNKNOWN", mode);
    assert.equal(result.inconsistencies[0]?.reasonCode, D.MODE_UNKNOWN);
    assert.equal(result.inconsistencies[0]?.severity, "REVIEW");
  }
});

test("an unreadable date is never read as today: it is unknown for review", () => {
  for (const date of ["11/12/26", "31/02/2026", "ontem", ""]) {
    const result = check("DI", date);
    assert.equal(result.findings[0]?.outcome, "UNKNOWN", date);
    assert.equal(result.inconsistencies[0]?.reasonCode, D.RULE_DATE_REQUIRED);
  }
});

test("the blocking result becomes a contract evaluation only with the PRIMARY snapshot", () => {
  assert.equal(SISCOMEX_COMUNICADO_IMPORTACAO_113_2026.authorityClass, "PRIMARY");
  assert.match(SISCOMEX_COMUNICADO_IMPORTACAO_113_2026.contentHash, /^sha256:[a-f0-9]{64}$/);
  const finding = check("DI", "15/12/2026").findings[0]!;
  const evaluation = buildRegulatoryEvaluation(finding, { evaluatedAt: "2026-12-15T12:00:00.000Z", jurisdiction: "BR-SISCOMEX", legalSourceRefs: [SISCOMEX_COMUNICADO_IMPORTACAO_113_2026] });
  assert.equal(evaluation.outcome, "NON_COMPLIANT");
  assert.deepEqual(evaluation.reasonCodes, [D.MODE_NOT_ALLOWED]);
  assert.throws(() => buildRegulatoryEvaluation(finding, { evaluatedAt: "2026-12-15T12:00:00.000Z", jurisdiction: "BR-SISCOMEX", legalSourceRefs: [] }));
});

test("evaluating is pure and does not mutate its input", () => {
  const input = { modeFact: { factId: "m", raw: "DI" }, applicationDate: { factId: "d", raw: "15/12/2026" } };
  const before = structuredClone(input);
  assert.deepEqual(conferDeclarationMode(input), conferDeclarationMode(input));
  assert.deepEqual(input, before);
});
