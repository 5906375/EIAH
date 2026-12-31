import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { auth, catalog, isolated, invoke } from "./support/runAuthzFixture";

const routes = [
  ["/runs", "runsExecute", ""],
  ["/runs/:id/cancel", "runsExecute", ""],
  ["/runs/:id/conversation/finalize", "runsExecute", ""],
  ["/runs/:id/feedback", "runsWrite", ""],
  ["/runs/:id/approve", "runsApprove", "approve"],
  ["/runs/:id/recommendations/adopt", "runsApprove", "adopt"],
  ["/runs/:id/recommendations/reject", "runsApprove", "reject"],
  ["/runs/:id/replay", "runsApprove", "replay"],
] as const;
const source = ts.createSourceFile("runs.ts",
  readFileSync(new URL("../routes/runs.ts", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);
const calls = source.statements.flatMap(s =>
  ts.isExpressionStatement(s) && ts.isCallExpression(s.expression) ? [s.expression] : []);
const posts = calls.filter(c => c.expression.getText() === "runsRouter.post");
const matches = (c: ts.CallExpression, path: string) => {
  const arg = c.arguments[0];
  return !!arg && ts.isStringLiteral(arg) && arg.text === path;
};

test("tenant guard precedes all eight mutations and bundle retains reports.view", () => {
  const guard = calls.find(c => c.expression.getText() === "runsRouter.use" &&
    c.arguments[0]?.getText() === "enforceTenant");
  assert.ok(guard);
  assert.equal(posts.length, routes.length);
  assert.ok(posts.every(c => guard.end <= c.getStart()));
  const bundle = calls.find(c => c.expression.getText() === "runsRouter.get" && matches(c, "/runs/:id/bundle"));
  assert.equal(bundle?.arguments[1]?.getText(), 'requireScope("reports.view")');
});

for (const [path, key, operation] of routes) {
  test("POST " + path + " uses the canonical guards before its handler", () => {
    const found = posts.filter(c => matches(c, path));
    assert.equal(found.length, 1);
    const args = found[0]!.arguments;
    assert.deepEqual(Array.from(args).slice(1, -1).map(a => a.getText()), [
      "requireScope(ADMIN_SCOPES." + key + ")",
      ...(operation ? ['requireRunDecision("' + operation + '")'] : []),
    ]);
    const handler = args[args.length - 1]!;
    assert.ok(ts.isArrowFunction(handler));
    const body = handler.getText();
    if (operation === "approve") {
      assert.match(body, /takeRunDecision\(req\)/);
      assert.match(body, /createRunApprovalStore\(/);
      assert.match(body, /await approveRun\(store,/);
      assert.doesNotMatch(body, /prisma\.run\.update|\bpublishRun\(/);
    } else if (operation) assert.match(body, /hasCurrentRunDecision\(/);
    const scopes = catalog.ADMIN_SCOPE_CATALOG.filter(c =>
      c.routes.some(r => r === "POST /api" + path)).map(c => c.scope);
    assert.deepEqual(scopes, [catalog.ADMIN_SCOPES[key]]);
  });
}

for (const scope of ["runs.write", "runs.execute", "runs.approve"]) {
  test(scope + " passes the exact identity to RBAC and denies unrelated grants", async () => {
    const mod = isolated<typeof import("../middlewares/requireScope")>("middlewares/requireScope", {});
    const seen: unknown[] = [];
    let grant = "runs:write";
    Object.defineProperty(mod.requireScopeDeps, "checkScopePermission", { value: async (arg: { scope: string }) => {
      seen.push(arg);
      return { allowed: arg.scope === grant, reasonCode: "DENIED" };
    } });
    const guard = mod.requireScope(scope);
    assert.deepEqual(await invoke(guard, {}), { status: 401, next: 0, code: "UNAUTHORIZED" });
    assert.equal(seen.length, 0);
    for (const candidate of ["runs:write", "actions.admin", "runs.write", "runs.execute", "runs.approve"]) {
      grant = candidate;
      assert.deepEqual(await invoke(guard, { authContext: auth }), grant === scope
        ? { status: 0, next: 1, code: "" } : { status: 403, next: 0, code: "DENIED" });
      assert.deepEqual(seen.pop(), { ...auth, scope });
    }
  });
}
