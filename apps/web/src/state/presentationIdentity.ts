/** Presentation only, in memory. Never grants access or derives a name from an email. */
export type PresentationIdentityV1 = {
  version: "eiah.user-presentation.v1";
  userId: string;
  tenantId: string;
  workspaceId: string;
  fullName?: string;
  organizationName?: string;
  workspaceName?: string;
};

type IdentityScope = { userId?: string | null; tenantId: string; workspaceId: string };
type SessionScope = IdentityScope & { token?: string; presentationIdentity?: PresentationIdentityV1 };

export function samePresentationScope(a: IdentityScope | null | undefined, b: IdentityScope) {
  return Boolean(a?.userId && a.userId === b.userId && a.tenantId === b.tenantId && a.workspaceId === b.workspaceId);
}

/** Projects an already obtained server context; performs no request or persistence. */
export function presentationIdentityFromContext(
  context: IdentityScope & { branding?: { brandName?: string; workspaceLabel?: string } },
  previous?: PresentationIdentityV1,
): PresentationIdentityV1 | undefined {
  if (!context.userId || !context.tenantId || !context.workspaceId) return undefined;
  return {
    version: "eiah.user-presentation.v1", userId: context.userId,
    tenantId: context.tenantId, workspaceId: context.workspaceId,
    ...(samePresentationScope(previous, context) ? { fullName: previous?.fullName } : {}),
    organizationName: context.branding?.brandName, workspaceName: context.branding?.workspaceLabel,
  };
}

/** Reuses a profile read requested elsewhere. Late responses cannot rename a different session. */
export function presentationIdentityFromProfile(
  initial: SessionScope,
  profile: { fullName?: string; tenant: { id: string; name: string }; workspace: { id: string; name: string } },
  current: SessionScope,
): PresentationIdentityV1 | undefined {
  if (!initial.token || initial.token !== current.token || !samePresentationScope(initial, current)) return undefined;
  if (current.presentationIdentity?.version !== "eiah.user-presentation.v1" || !samePresentationScope(current.presentationIdentity, current)) return undefined;
  if (profile.tenant.id !== current.tenantId || profile.workspace.id !== current.workspaceId || !current.userId) return undefined;
  return { version: "eiah.user-presentation.v1", userId: current.userId, tenantId: current.tenantId,
    workspaceId: current.workspaceId, fullName: profile.fullName,
    organizationName: profile.tenant.name, workspaceName: profile.workspace.name };
}
