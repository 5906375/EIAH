import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  ADMIN_SCOPE_CATALOG,
  ADMIN_SCOPES,
  COMMERCIAL_AUTHORITY_SCOPE_CATALOG,
  COMMERCIAL_AUTHORITY_SCOPES,
  FINANCIAL_AUTHORITY_SCOPE_CATALOG,
  FINANCIAL_AUTHORITY_SCOPES,
  isAdminScope,
  isCommercialAuthorityScope,
  isFinancialAuthorityScope,
  isReservedAuthorityScopeName,
} from "./adminScopes.js";

const documentation = readFileSync(
  new URL("../../../../docs/ops/authorization-scopes-catalog.md", import.meta.url),
  "utf8",
);

test("keeps the ratified administrative scope names canonical and unique", () => {
  const scopes = Object.values(ADMIN_SCOPES);

  assert.deepEqual(scopes, ["actions.admin", "tools.admin", "runs.write", "runs.execute", "runs.approve"]);
  assert.equal(new Set(scopes).size, scopes.length);
  assert.equal(isAdminScope("actions.admin"), true);
  assert.equal(isAdminScope("tools.admin"), true);
  for (const scope of ["runs.write", "runs.execute", "runs.approve"]) {
    assert.equal(isAdminScope(scope), true);
  }
  assert.equal(isAdminScope("runs:write"), false);
  assert.equal(isAdminScope("governance:calibrate"), false);
});

test("requires ratification metadata on every administrative scope", () => {
  for (const definition of ADMIN_SCOPE_CATALOG) {
    assert.equal(definition.status, "ratified");
    assert.equal(definition.approver, "Carlos Alberto Merlo");
    const runs = definition.scope.startsWith("runs.");
    assert.equal(definition.ratifiedAt, runs ? null : "2026-07-28");
    assert.equal(definition.decisionRef, runs ? "AUTHZ-RUNS" : "AUTHZ-SCOPE-0/2026-07-28");
    assert.ok(definition.routes.length > 0);
  }
});

test("keeps the documentation synchronized with the canonical source", () => {
  assert.match(
    documentation,
    /`packages\/core\/src\/security\/adminScopes\.ts`/,
  );

  for (const definition of ADMIN_SCOPE_CATALOG) {
    assert.match(documentation, new RegExp(`\\\`${definition.scope}\\\``));
    for (const route of definition.routes) {
      assert.ok(
        documentation.includes(`\`${route}\``),
        `missing documented route: ${route}`,
      );
    }
  }
});

test("adopts marketplace.subscribe as a distinct commercial scope with no default grant and no claimed formal ratification", () => {
  assert.deepEqual(Object.values(COMMERCIAL_AUTHORITY_SCOPES), ["marketplace.subscribe"]);
  assert.equal(isCommercialAuthorityScope("marketplace.subscribe"), true);
  assert.equal(isAdminScope("marketplace.subscribe"), false);
  assert.equal(isCommercialAuthorityScope("actions.admin"), false);
  assert.deepEqual(Object.values(ADMIN_SCOPES), ["actions.admin", "tools.admin", "runs.write", "runs.execute", "runs.approve"]);

  for (const definition of COMMERCIAL_AUTHORITY_SCOPE_CATALOG) {
    assert.equal(definition.status, "adopted_pending_formal_ratification");
    assert.equal(definition.formalRatification, "pending");
    assert.equal(definition.defaultGrant, "none");
    assert.equal(definition.productDecisionBy, "Carlos Alberto Merlo");
    assert.equal(definition.decisionRef, "AUTHZ-SCOPE-1/2026-10-12");
    assert.equal("ratifiedAt" in definition, false, "nenhuma data de ratificação formal é afirmada");
    assert.equal("approver" in definition, false);
    assert.ok(definition.routes.length > 0);
    assert.match(documentation, new RegExp(`\\\`${definition.scope}\\\``));
    for (const route of definition.routes) {
      assert.ok(documentation.includes(`\`${route}\``), `missing documented route: ${route}`);
    }
  }
});

test("reserves every canonical scope name against Marketplace item names", () => {
  for (const name of ["actions.admin", "tools.admin", "runs.write", "runs.execute", "runs.approve", " RUNS.APPROVE ", "marketplace.subscribe", "  Marketplace.Subscribe  ", "ACTIONS.ADMIN"]) {
    assert.equal(isReservedAuthorityScopeName(name), true, name);
  }
  for (const name of ["mkt", "marketplace", "marketplace.subscribe.extra", "", "   ", null, undefined, 42]) {
    assert.equal(isReservedAuthorityScopeName(name), false, String(name));
  }
});

test("proposes the financial scopes as distinct, never-granted, NOT ratified, and reserves their names", () => {
  assert.deepEqual(Object.values(FINANCIAL_AUTHORITY_SCOPES), ["billing.limits.manage", "billing.ledger.adjust"]);
  for (const scope of Object.values(FINANCIAL_AUTHORITY_SCOPES)) {
    assert.equal(isFinancialAuthorityScope(scope), true);
    assert.equal(isAdminScope(scope), false);
    assert.equal(isCommercialAuthorityScope(scope), false);
    assert.equal(isReservedAuthorityScopeName(scope), true, scope);
    assert.equal(isReservedAuthorityScopeName(`  ${scope.toUpperCase()}  `), true, scope);
  }
  assert.equal(isFinancialAuthorityScope("actions.admin"), false);
  assert.equal(isFinancialAuthorityScope("billing.admin"), false);
  assert.equal(isReservedAuthorityScopeName("billing"), false);

  assert.equal(FINANCIAL_AUTHORITY_SCOPE_CATALOG.length, 2);
  for (const definition of FINANCIAL_AUTHORITY_SCOPE_CATALOG) {
    assert.equal(definition.status, "proposed_pending_ratification");
    assert.equal(definition.formalRatification, "pending");
    assert.equal(definition.defaultGrant, "none");
    assert.equal(definition.decisionRef, "AUTHZ-FIN-1/proposta");
    assert.equal("ratifiedAt" in definition, false, "nenhuma data de ratificação formal é afirmada");
    assert.equal("approver" in definition, false);
    assert.ok(definition.routes.length > 0);
    assert.match(documentation, new RegExp(`\\\`${definition.scope}\\\``));
    for (const route of definition.routes) {
      assert.ok(documentation.includes(`\`${route}\``), `missing documented route: ${route}`);
    }
  }
});
