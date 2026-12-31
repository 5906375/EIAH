import { readFileSync } from "node:fs";
import { compileFunction } from "node:vm";
import ts from "typescript";
import * as policy from "../../services/runExecutionAuthority";
export * as catalog from "../../../../../packages/core/src/security/adminScopes";
export { policy };

// Evaluate the repository source with explicit imports per case. No module cache
// patching or process.env mutation. This is a unit seam, not a security sandbox.
type Subject = "middlewares/requireScope" | "middlewares/requireRunDecision"
  | "services/runDecisionAuthority" | "services/runApprovalStore";
export function isolated<T>(subject: Subject, deps: Record<string, unknown>, env = {}) {
  const source = readFileSync(new URL("../../" + subject + ".ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true,
  } });
  const result = {};
  const resolve = (id: string) => {
    if (!Object.hasOwn(deps, id)) throw new Error("Unexpected dependency " + id);
    return deps[id];
  };
  compileFunction(outputText, ["exports", "require", "process"], { filename: subject + ".ts" })(
    result, resolve, { env },
  );
  return result as T;
}

export const actor = { tenantId: "t1", workspaceId: "w1", userId: "u1" };
export const auth = { ...actor, tokenId: "token-1" };
export function pending() {
  const prompt = "review";
  const agent = "guardian";
  const metadata = { requiresConfirmation: true };
  const executionAuthority = {
    ...policy.resolveRunApprovalRequirement({ metadata }),
    bindingFingerprint: policy.buildRunExecutionBinding({ ...actor, agent, prompt, metadata }),
  };
  return {
    ...actor, id: "r1", agent, status: "awaiting_approval", approvalStatus: "pending",
    request: { prompt, metadata: { ...metadata, executionAuthority } },
    createdAt: new Date(), updatedAt: new Date(), approvedAt: null, approvedBy: null,
  };
}

export async function invoke(fn: (...args: never[]) => unknown, req: object) {
  let status = 0;
  let next = 0;
  let code = "";
  const res = {
    status(n: number) { status = n; return this; },
    json(body: { error: { code: string } }) { code = body.error.code; },
  };
  await fn(req as never, res as never, (() => { next++; }) as never);
  return { status, next, code };
}
