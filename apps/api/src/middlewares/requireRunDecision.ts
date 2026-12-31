import type { Application, NextFunction, Response } from "express";
import { ADMIN_SCOPES } from "@eiah/core";
import type { TenantAwareRequest } from "./enforceTenant";
import { readActiveWorkspaceMembership } from "../services/workspaceResponsibility";

type Operation = "approve" | "adopt" | "reject" | "replay";
type Binding = Readonly<{
  tokenId: string;
  userId: string;
  tenantId: string;
  workspaceId: string;
  runId: string;
  operation: Operation;
  scope: typeof ADMIN_SCOPES.runsApprove;
}>;

// Server-side trust boundary. Resolve current, operation-specific human authorization
// against the authenticated request and its exact payload. Never echo client assertions.
// A bearer userId, generic role, delegation or workspace policy cannot supply this proof.
export type RunDecisionVerifier = (
  request: TenantAwareRequest,
  binding: Binding,
  membership: { permissions: readonly string[] },
) => Promise<(Binding & {
  humanAuthenticated: true;
  individuallyAuthorized: true;
  expiresAtMs: number;
  revision: string;
}) | null>;

const accepted = new WeakMap<TenantAwareRequest, { revision: string; expiresAtMs: number }>();

export function takeRunDecision(req: TenantAwareRequest) {
  const proof = accepted.get(req);
  accepted.delete(req);
  return proof && proof.expiresAtMs > Date.now() ? proof : null;
}

export function hasCurrentRunDecision(req: TenantAwareRequest, updatedAt: Date): boolean {
  return takeRunDecision(req)?.revision === updatedAt.toISOString();
}

const verifiers = new WeakMap<Application, RunDecisionVerifier>();

// Only trusted application composition may install a verifier. No default grant.
export function installRunDecisionVerifier(app: Application, verifier: RunDecisionVerifier) {
  if (verifiers.has(app)) throw new Error("RUN_DECISION_VERIFIER_ALREADY_INSTALLED");
  verifiers.set(app, verifier);
}

export function requireRunDecision(operation: Operation) {
  return async (req: TenantAwareRequest, res: Response, next: NextFunction) => {
    const deny = (status: number, code: string) => {
      req.logger?.warn({ event: "runs.decision.denied", operation, code }, "request.forbidden");
      return res.status(status).json({ ok: false, error: { code } });
    };
    const auth = req.authContext;
    if (!auth) return deny(401, "UNAUTHORIZED");
    const { tenantId, workspaceId, tokenId, userId } = auth;
    const runId = req.params.id;
    if (!userId?.trim() || !tokenId?.trim() || !tenantId?.trim() || !workspaceId?.trim() ||
        typeof runId !== "string" || !runId.trim() || req.delegationPolicy) {
      return deny(403, "RUN_DIRECT_HUMAN_REQUIRED");
    }
    const verify = verifiers.get(req.app);
    if (!verify || !req.prisma) return deny(503, "RUN_DECISION_VERIFIER_UNAVAILABLE");
    const scope = ADMIN_SCOPES.runsApprove;
    const binding: Binding = Object.freeze({ tenantId, workspaceId, tokenId, userId, runId, operation, scope });
    try {
      const member = await readActiveWorkspaceMembership({ prisma: req.prisma, tenantId, workspaceId, userId });
      if (!member) return deny(403, "RUN_ACTIVE_MEMBERSHIP_REQUIRED");
      const proof = await verify(req, binding, member);
      if (!proof || proof.humanAuthenticated !== true || proof.individuallyAuthorized !== true ||
          proof.userId !== userId || proof.tokenId !== tokenId || proof.tenantId !== tenantId ||
          proof.workspaceId !== workspaceId || proof.runId !== runId || proof.operation !== operation ||
          proof.scope !== scope || !Number.isFinite(proof.expiresAtMs) || proof.expiresAtMs <= Date.now()) {
        return deny(403, "RUN_HUMAN_DECISION_DENIED");
      }
      accepted.set(req, { revision: proof.revision, expiresAtMs: proof.expiresAtMs });
    } catch {
      return deny(503, "RUN_DECISION_VERIFIER_UNAVAILABLE");
    }
    return next();
  };
}
