/** Access stores can be provisioned by migrations without granting runtime DDL privileges. */
const ACCESS_STORES = new Set([
  "legacy_auth_credentials", "eiah_user_profiles", "eiah_workspace_roles",
  "eiah_workspace_memberships", "eiah_workspace_invitations", "eiah_workspace_role_assignments",
]);

export function resolveAccessPersistenceMode(value = process.env.EIAH_ACCESS_PERSISTENCE_MODE): "legacy" | "migrated" {
  if (value === undefined || value === "legacy") return "legacy";
  if (value === "migrated") return "migrated";
  throw Object.assign(new Error("Invalid Access persistence mode"), { code: "ACCESS_PERSISTENCE_MODE_INVALID" });
}

type StoreReader = {
  $queryRaw: (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Array<{ name: string; present: boolean }>>;
};

export async function useMigratedAccessStore(
  prisma: StoreReader,
  relations: readonly string[],
  mode = resolveAccessPersistenceMode(),
): Promise<boolean> {
  if (mode === "legacy") return false;
  if (mode !== "migrated" || relations.length === 0 || relations.some(name => !ACCESS_STORES.has(name))) {
    throw Object.assign(new Error("Invalid Access store contract"), { code: "ACCESS_STORE_CONTRACT_INVALID" });
  }
  const rows = await prisma.$queryRaw`
    SELECT name, to_regclass('public.' || name) IS NOT NULL AS present
    FROM unnest(${[...relations]}::text[]) AS required(name)
  `;
  if (relations.some(name => !rows.some(row => row.name === name && row.present))) {
    throw Object.assign(new Error("Access store migration is required"), { code: "ACCESS_STORE_MIGRATION_REQUIRED" });
  }
  return true;
}
