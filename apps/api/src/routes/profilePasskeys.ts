import { Router } from "express";
import { createHash, randomBytes } from "node:crypto";
import type { TenantAwareRequest } from "../middlewares/enforceTenant";
import { readActiveWorkspaceMembership } from "../services/workspaceResponsibility";
import { fresh, settings, verifyCeremony } from "../services/profilePasskeys";

export const passkeys = Router();
type Active = { ref: string; handle: string; credential_id: string; cose_key: string; created_at: Date };
type Challenge = { handle: string; challenge: string; registration: string; target: string | null };

passkeys.use((_req, res, next) => { res.set("Cache-Control", "no-store"); next(); });
for (const action of ["status", "register", "revoke", "finish"] as const) {
  passkeys.post("/" + action, async (request: TenantAwareRequest, res) => {
    const auth = request.authContext, db = request.prisma;
    const deny = () => res.status(403).json({ error: { code:"PASSKEY_REFUSED" } });
    if (!request.is("application/json") || !auth?.userId || !auth.tenantId || !auth.workspaceId ||
        !auth.tokenId || request.delegationPolicy || !db) return deny();
    const user = auth.userId, tenant = auth.tenantId, workspace = auth.workspaceId, session = auth.tokenId;
    try {
      const { origin, rp } = settings();
      const member = await readActiveWorkspaceMembership({ prisma: db, tenantId:tenant, workspaceId:workspace, userId:user });
      if (!member) return deny();
      const grant = await db.tenantMembership.findFirst({
        where: { tenantId:tenant, userId:user, customRole:{ is:{
          tenantId:tenant, permissions:{ some:{ permission:"runs.approve" } },
        } } }, select:{ id:true },
      });
      const [active] = await db.$queryRaw<Active[]>`
        SELECT ref,handle,credential_id,cose_key,created_at FROM decision_keys.credentials
        WHERE tenant_id=${tenant} AND workspace_id=${workspace} AND user_id=${user}
          AND rp=${rp} AND revoked_at IS NULL`;
      if (action === "status") return res.json({ origin, canRegister:!!grant,
        active:active ? { ref:active.ref, createdAt:active.created_at } : null });
      if (action !== "finish") {
        if (action === "register" ? !!active || !grant : !active || active.ref !== request.body?.ref) return deny();
        if (!active) {
          const code = request.body?.code;
          if (typeof code !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(code)) return deny();
          const digest = createHash("sha256").update(code).digest("hex");
          const invites = await db.$queryRaw<Array<{ valid:boolean }>>`
            SELECT true AS valid FROM decision_keys.invites i
            WHERE digest=${digest} AND tenant_id=${tenant} AND workspace_id=${workspace}
              AND user_id=${user} AND used_at IS NULL AND expires_at>clock_timestamp()
              AND NOT EXISTS (SELECT 1 FROM decision_keys.credentials c WHERE c.tenant_id=i.tenant_id
                AND c.workspace_id=i.workspace_id AND c.user_id=i.user_id
                AND (c.revoked_at IS NULL OR c.revoked_at>=i.issued_at))`;
          if (invites.length !== 1) return deny();
        }
        const id = fresh(), challenge = fresh(), registration = fresh(), handle = active?.handle ?? fresh();
        await db.$executeRaw`
          INSERT INTO decision_keys.requests
            (id,tenant_id,workspace_id,user_id,session_id,origin,handle,challenge,registration,target,expires_at)
          VALUES (${id},${tenant},${workspace},${user},${session},${origin},${handle},${challenge},${registration},
            ${active?.ref ?? null},clock_timestamp()+interval '2 minutes')
          ON CONFLICT (tenant_id,workspace_id,user_id,session_id) DO UPDATE SET
            id=EXCLUDED.id,origin=EXCLUDED.origin,handle=EXCLUDED.handle,challenge=EXCLUDED.challenge,
            registration=EXCLUDED.registration,target=EXCLUDED.target,expires_at=EXCLUDED.expires_at`;
        return res.json({ id, action, origin, tenant, workspace, user, handle, challenge, registration,
          credentialId:active?.credential_id ?? null });
      }
      const { id, assertion, registration, code } = request.body ?? {};
      if (typeof id !== "string" || id.length !== 43) return deny();
      // Consume before verification. Failures and competing submissions require a fresh ceremony.
      const [pending] = await db.$queryRaw<Challenge[]>`
        DELETE FROM decision_keys.requests WHERE id=${id} AND tenant_id=${tenant} AND workspace_id=${workspace}
          AND user_id=${user} AND session_id=${session} AND origin=${origin} AND expires_at>clock_timestamp()
        RETURNING challenge,registration,handle,target`;
      if (!pending || pending.target !== (active?.ref ?? null)) return deny();
      const verified = await verifyCeremony({ origin, rp, registrationChallenge:pending.registration,
        handle:pending.handle, challenge:pending.challenge, credentialId:active?.credential_id ?? null,
        coseKey:active?.cose_key ?? null }, assertion, registration);
      if (active) {
        // A member can remove their own key even after loss of runs.approve.
        const count = await db.$executeRaw`
          UPDATE decision_keys.credentials SET revoked_at=clock_timestamp()
          WHERE ref=${active.ref} AND tenant_id=${tenant} AND workspace_id=${workspace}
            AND user_id=${user} AND revoked_at IS NULL`;
        if (count !== 1) return deny();
      } else {
        if (!grant || typeof code !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(code)) return deny();
        const digest = createHash("sha256").update(code).digest("hex");
        const ref = randomBytes(16).toString("hex");
        const count = await db.$executeRaw`
          WITH consumed AS (
            UPDATE decision_keys.invites i SET used_at=clock_timestamp()
            WHERE digest=${digest} AND tenant_id=${tenant} AND workspace_id=${workspace}
              AND user_id=${user} AND used_at IS NULL AND expires_at>clock_timestamp()
              AND NOT EXISTS (SELECT 1 FROM decision_keys.credentials c WHERE c.tenant_id=i.tenant_id
                AND c.workspace_id=i.workspace_id AND c.user_id=i.user_id
                AND (c.revoked_at IS NULL OR c.revoked_at>=i.issued_at))
            RETURNING tenant_id,workspace_id,user_id
          )
          INSERT INTO decision_keys.credentials (ref,tenant_id,workspace_id,user_id,rp,credential_id,handle,public_key,cose_key)
          SELECT ${ref},tenant_id,workspace_id,user_id,${rp},${verified.id},${pending.handle},${verified.pem},${verified.encoded}
          FROM consumed`;
        if (count !== 1) return deny();
      }
      return res.json({ ok:true });
    } catch {
      return deny();
    }
  });
}
