import { createHash, createPublicKey, verify } from "node:crypto";
import type { Application } from "express";
import { installRunDecisionVerifier } from "../middlewares/requireRunDecision";
import { evaluateRunApproval, readExecutionAuthority } from "./runExecutionAuthority";

const hash = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

// Only a dedicated, trusted interactive authorizer may attest a direct human decision.
// No default key, issuer discovery, clock extension or grant from role names.
// Header: v1.<32 lowercase hex nonce>.<issuedAtMs>.<expiresAtMs>.<Ed25519 base64url>
// Signature input is the exact UTF-8 JSON array below, using the parsed JSON body.
// Issuer must verify the human and present the exact operation, Run revision and payload.
export function configureRunDecisionAuthority(app: Application) {
  const pem = process.env.EIAH_RUN_DECISION_PUBLIC_KEY_PEM?.trim();
  const audience = process.env.EIAH_RUN_DECISION_AUDIENCE?.trim();
  if (!pem || !audience || !/^-----BEGIN PUBLIC KEY-----[A-Za-z0-9+/=\r\n]+-----END PUBLIC KEY-----$/.test(pem)) return;
  let key;
  try {
    key = createPublicKey(pem);
  } catch {
    return;
  }
  if (key.asymmetricKeyType !== "ed25519") return;
  const publicKey = key;

  installRunDecisionVerifier(app, async (req, binding, membership) => {
    const db = req.prisma;
    const header = req.get("X-EIAH-Run-Decision");
    if (!db || !header || header.length > 180) return null;
    const fields = /^v1\.([a-f0-9]{32})\.(\d{13})\.(\d{13})\.([A-Za-z0-9_-]{86})$/.exec(header);
    if (!fields) return null;
    const nonce = fields[1]!;
    const issued = Number(fields[2]);
    const expiresAtMs = Number(fields[3]);
    const now = Date.now();
    if (issued > now || expiresAtMs <= now || expiresAtMs - issued > 120_000) return null;
    const { tenantId, workspaceId, tokenId, userId, operation, scope, runId } = binding;
    const run = await db.run.findFirst({
      where: { id: runId, tenantId, workspaceId },
      select: {
        id: true, tenantId: true, workspaceId: true, userId: true, agent: true,
        status: true, approvalStatus: true, request: true, createdAt: true,
        approvedAt: true, updatedAt: true,
      },
    });
    if (!run) return null;
    const revision = run.updatedAt.toISOString();
    const bodyHash = hash(JSON.stringify(req.body ?? null));
    const material = JSON.stringify([
      "EIAH/run-human-decision/v1", audience, tenantId, workspaceId, userId, tokenId,
      scope, operation, runId, revision, bodyHash, nonce, issued, expiresAtMs,
    ]);
    if (!verify(null, Buffer.from(material, "utf8"), publicKey, Buffer.from(fields[4]!, "base64url"))) return null;

    // Explicit permission of the user's custom role in this tenant, in addition
    // to active workspace membership and the HTTP scope policy. No auto-grant.
    const grant = await db.tenantMembership.findFirst({
      where: { tenantId, userId, customRole: { is: {
        tenantId, permissions: { some: { permission: scope } },
      } } },
      select: { id: true },
    });
    if (!grant) return null;
    if (operation === "approve") {
      const authority = readExecutionAuthority(run.request);
      if (!authority || !["user_confirmation", "privileged"].includes(authority.level)) return null;
      const decision = evaluateRunApproval({
        run, actor: { tenantId, workspaceId, userId, permissions: membership.permissions }, now: new Date(),
      });
      // Recovery needs a fresh proof over the new revision; never reuse the original proof.
      if (!decision.allowed) return null;
      if (decision.transition === "republish_approved" &&
          (!authority.approval || authority.approval.bindingFingerprint !== authority.bindingFingerprint)) return null;
    }
    if (operation === "replay" && (run.approvalStatus !== "not_required" ||
        run.status === "awaiting_approval" || readExecutionAuthority(run.request))) return null;
    if (Date.now() >= expiresAtMs) return null;

    // Reserve exactly once across workers using the existing PK. This record means
    // proof consumed, NOT operation committed. A failed handler needs a fresh proof.
    try {
      await db.guardrailAuditLedger.create({
        data: {
          id: "run-decision-" + hash(JSON.stringify([audience, nonce])),
          tenantId, workspaceId, runId, eventType: "runs.human_proof.consumed",
          severity: "info", message: "Single-use human authorization consumed",
          metadata: { userId, operation, scope, revision, grantId: grant.id, proofHash: hash(material) },
        },
      });
    } catch (error) {
      if ((error as { code?: string })?.code === "P2002") return null;
      throw error;
    }
    return { ...binding, humanAuthenticated: true, individuallyAuthorized: true, expiresAtMs, revision };
  });
}
