/** Existing sessionStorage history, scoped by identity. Unattributed originals are never changed. */
import { samePresentationScope, type PresentationIdentityV1 } from "../../state/presentationIdentity";
export type LauncherHistoryOwner = { userId: string; tenantId: string; workspaceId: string };
type HistoryMessage = { id: string; role: string; content: string };
type HistoryRecord = { messages: HistoryMessage[]; owner?: LauncherHistoryOwner };

/** Persisted user_id alone is not an authenticated identity; wait for the current server projection. */
export function launcherHistoryOwner(scope: { userId?: string; tenantId: string; workspaceId: string; authenticated: boolean; identity?: PresentationIdentityV1 }): LauncherHistoryOwner {
  const confirmed = scope.authenticated && scope.identity?.version === "eiah.user-presentation.v1" && samePresentationScope(scope.identity, scope);
  return { userId: confirmed ? scope.userId ?? "" : "", tenantId: scope.tenantId, workspaceId: scope.workspaceId };
}

export function launcherThreadKey(legacyKey: string, owner: LauncherHistoryOwner) {
  return `${legacyKey}:owner:${encodeURIComponent(JSON.stringify([owner.userId, owner.tenantId, owner.workspaceId]))}`;
}

function sameOwner(value: unknown, owner: LauncherHistoryOwner) {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return record.userId === owner.userId && record.tenantId === owner.tenantId && record.workspaceId === owner.workspaceId;
}

function parseOwned<T extends HistoryRecord>(raw: string, owner: LauncherHistoryOwner): T | null {
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object") return null;
    const record = value as Record<string, unknown>;
    if (!sameOwner(record.owner, owner) || !Array.isArray(record.messages)) return null;
    if (!record.messages.every((m: unknown) => m && typeof m === "object" &&
      typeof (m as HistoryMessage).id === "string" && typeof (m as HistoryMessage).content === "string" &&
      ["user", "assistant", "system"].includes((m as HistoryMessage).role))) return null;
    return value as T;
  } catch { return null; }
}

export function readLauncherThreadHistory<T extends HistoryRecord>(
  storage: Pick<Storage, "getItem">, key: string, legacyKey: string, owner: LauncherHistoryOwner,
): { snapshot: T | null; writable: boolean; source: "scoped" | "empty" | "unverified_scoped" | "storage_unavailable"; legacyPreserved: boolean } {
  if (!owner.userId) return { snapshot: null, writable: false, source: "empty", legacyPreserved: true };
  try {
    const raw = storage.getItem(key);
    const legacy = storage.getItem(legacyKey);
    if (raw !== null) {
      const snapshot = parseOwned<T>(raw, owner);
      return { snapshot, writable: Boolean(snapshot), source: snapshot ? "scoped" : "unverified_scoped", legacyPreserved: legacy !== null };
    }
    // The old shared namespace has no demonstrated chain of authorship. An owner label alone is not proof.
    // Any recovery requires a separate verified decision; do not parse, adopt, overwrite or remove the original.
    return { snapshot: null, writable: true, source: "empty", legacyPreserved: legacy !== null };
  } catch {
    return { snapshot: null, writable: false, source: "storage_unavailable", legacyPreserved: true };
  }
}

/** Pure merge is also safe under repeated React effects; never replaces an existing conversation. */
export function mergeLauncherReception<T>(messages: T[], reception: T | null): T[] {
  return messages.length || !reception ? messages : [reception];
}
