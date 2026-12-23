import { useMigratedAccessStore } from "./accessPersistence";
import crypto from "node:crypto";
import { prismaGlobal } from "@repo/db";
import { runIdempotentDdl } from "./idempotentDdl";
import { observeWorkspaceBootstrapShadow, type WorkspaceBootstrapEntryPoint } from "./workspaceBootstrapShadow";

const DEFAULT_WORKSPACE_ROLE_LABELS = ["Founder", "Admin", "Gestor", "Desenvolvedor", "Corretor", "Assistente"] as const;
// ADR-011 §2.7: todo convite (link para criar a senha) vale 72 horas e uma única vez.
export const DEFAULT_INVITATION_EXPIRY_HOURS = 72;
const IMOB_STAGE_PERMISSION_PREFIX = "imob.stage.";
const IMOB_STAGE_WILDCARD_PERMISSION = `${IMOB_STAGE_PERMISSION_PREFIX}*`;

export const IMOB_STAGE_PERMISSION_OPTIONS = [
  { key: "new", label: "Novo" },
  { key: "collecting", label: "Coleta" },
  { key: "pending_data", label: "Dados pendentes" },
  { key: "ready_for_review", label: "Pronto para revisão" },
  { key: "qualified", label: "Qualificado" },
] as const;

export type WorkspaceRoleOption = {
  key: string;
  label: string;
  defaultPermissions: string[];
};

export type WorkspaceMembershipView = {
  userId: string;
  email: string;
  fullName: string;
  roleKey: string;
  roleLabel: string;
  permissions: string[];
  status: string;
  isCurrentUser: boolean;
  createdAt: string;
};

export type WorkspaceInvitationView = {
  id: string;
  email: string;
  fullName: string;
  roleKey: string;
  roleLabel: string;
  permissions: string[];
  status: string;
  expiresAt: string;
  createdAt: string;
};

let workspaceResponsibilityStoreInitPromise: Promise<void> | null = null;

function titleCaseLabel(value: string) {
  return value
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((token) => token.charAt(0).toUpperCase() + token.slice(1).toLowerCase())
    .join(" ");
}

export function normalizeWorkspaceRoleKey(value: string) {
  const normalized = value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return normalized || "funcao";
}

function normalizeWorkspaceRoleLabels(labels?: Array<string | { label: string; permissions?: string[] | null }> | null) {
  const unique = new Map<string, WorkspaceRoleOption>();
  for (const defaultLabel of DEFAULT_WORKSPACE_ROLE_LABELS) {
    const key = normalizeWorkspaceRoleKey(defaultLabel);
    unique.set(key, { key, label: defaultLabel, defaultPermissions: sanitizePermissionsForRole(key) });
  }
  for (const raw of labels ?? []) {
    const sourceLabel = typeof raw === "string" ? raw : raw?.label;
    if (typeof sourceLabel !== "string") continue;
    const trimmed = sourceLabel.trim();
    if (!trimmed) continue;
    const label = titleCaseLabel(trimmed);
    const key = normalizeWorkspaceRoleKey(label);
    const defaultPermissions = sanitizePermissionsForRole(key, typeof raw === "string" ? undefined : raw.permissions);
    unique.set(key, { key, label, defaultPermissions });
  }
  return [...unique.values()];
}

function normalizeImobStageKey(value: string) {
  return normalizeWorkspaceRoleKey(value);
}

export function buildImobStagePermission(stageKey: string) {
  return `${IMOB_STAGE_PERMISSION_PREFIX}${normalizeImobStageKey(stageKey)}`;
}

function listNormalizedStagePermissions(values?: string[] | null) {
  const unique = new Set<string>();
  for (const value of values ?? []) {
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (!trimmed) continue;
    if (trimmed === IMOB_STAGE_WILDCARD_PERMISSION) {
      unique.add(IMOB_STAGE_WILDCARD_PERMISSION);
      continue;
    }
    const normalized = trimmed.startsWith(IMOB_STAGE_PERMISSION_PREFIX)
      ? buildImobStagePermission(trimmed.slice(IMOB_STAGE_PERMISSION_PREFIX.length))
      : null;
    if (normalized) unique.add(normalized);
  }
  return [...unique];
}

export function listPermittedImobStagesFromPermissions(permissions?: string[] | null) {
  return listNormalizedStagePermissions(permissions)
    .filter((permission) => permission !== IMOB_STAGE_WILDCARD_PERMISSION)
    .map((permission) => permission.slice(IMOB_STAGE_PERMISSION_PREFIX.length));
}

export function hasWorkspacePermission(permissions: string[] | null | undefined, permission: string) {
  return safeArray(permissions).includes(permission.trim());
}

export function canWorkspaceOperateImobStage(permissions: string[] | null | undefined, stage: string | null | undefined) {
  const normalizedPermissions = safeArray(permissions);
  if (normalizedPermissions.includes(IMOB_STAGE_WILDCARD_PERMISSION)) return true;
  const normalizedStage = typeof stage === "string" ? normalizeImobStageKey(stage) : "";
  if (!normalizedStage) return true;
  return normalizedPermissions.includes(buildImobStagePermission(normalizedStage));
}

function uniqueNormalizedPermissions(values?: string[] | null) {
  const unique = new Set<string>();
  for (const value of values ?? []) {
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (!trimmed) continue;
    unique.add(trimmed);
  }
  return [...unique];
}

/**
 * Ativar produtos/verticais no workspace (Marketplace e chat). Por padrão só
 * o Founder e quem criou o tenant ou o workspace; os demais só quando a
 * permissão é concedida (convite ou função com a permissão).
 */
export const PRODUCT_ACTIVATION_PERMISSION = "products.activate";

/** Permissões que podem ser concedidas a qualquer função, além das padrão dela. */
const GRANTABLE_PERMISSIONS = new Set([PRODUCT_ACTIVATION_PERMISSION]);

function grantedExtraPermissions(requestedPermissions?: string[] | null) {
  return (requestedPermissions ?? []).filter((permission) => typeof permission === "string" && GRANTABLE_PERMISSIONS.has(permission.trim()));
}

/** Só o vínculo `active` concede autoridade operacional; o papel gravado de um vínculo revogado/inativo é apenas histórico. */
export function isActiveMembershipStatus(status: unknown) {
  return String(status ?? "").trim().toLowerCase() === "active";
}

export function canActivateProducts(profile: { selectedRoleKey?: string | null; permissions?: string[] | null; membershipStatus?: string | null } | null | undefined) {
  if (!profile) return false;
  // Quem informa o status do vínculo (todo perfil lido do banco) e não está ativo nunca ativa, nem pelo papel Founder.
  if (profile.membershipStatus !== undefined && !isActiveMembershipStatus(profile.membershipStatus)) return false;
  if (profile.selectedRoleKey && normalizeWorkspaceRoleKey(profile.selectedRoleKey) === "founder") return true;
  return hasWorkspacePermission(profile.permissions, PRODUCT_ACTIVATION_PERMISSION);
}

/**
 * ADR-011 §2.7: ninguém dá o que não tem. Quem não pode ativar produtos não concede nem retira
 * products.activate: para essa pessoa, a permissão fica como estava antes (`previous`).
 */
export function governProductActivationGrant(params: {
  actorCanActivate: boolean;
  requested: string[];
  previous?: string[] | null;
}) {
  if (params.actorCanActivate) return params.requested;
  const withoutGrant = params.requested.filter((permission) => permission !== PRODUCT_ACTIVATION_PERMISSION);
  return hasWorkspacePermission(params.previous, PRODUCT_ACTIVATION_PERMISSION)
    ? [...withoutGrant, PRODUCT_ACTIVATION_PERMISSION]
    : withoutGrant;
}

export const PRODUCT_ACTIVATION_GRANT_DENIED = {
  code: "PRODUCT_ACTIVATION_GRANT_FORBIDDEN",
  message: "Só quem pode ativar produtos pode conceder a permissão de ativar produtos (products.activate).",
} as const;

function defaultPermissionsForRole(roleKey: string) {
  const normalized = normalizeWorkspaceRoleKey(roleKey);
  if (normalized === "founder") {
    return [
      "workspace.manage_members",
      "workspace.manage_roles",
      "imob.chat.use",
      "imob.case.review",
      IMOB_STAGE_WILDCARD_PERMISSION,
      PRODUCT_ACTIVATION_PERMISSION,
    ];
  }
  if (["gestor", "admin", "founder", "desenvolvedor", "developer"].includes(normalized)) {
    return [
      "workspace.manage_members",
      "workspace.manage_roles",
      "imob.chat.use",
      "imob.case.review",
      IMOB_STAGE_WILDCARD_PERMISSION,
    ];
  }
  if (normalized === "corretor") {
    return ["imob.chat.use", IMOB_STAGE_WILDCARD_PERMISSION];
  }
  if (normalized === "assistente") {
    return ["imob.chat.use"];
  }
  return ["imob.chat.use"];
}

function sanitizePermissionsForRole(roleKey: string, requestedPermissions?: string[] | null) {
  const normalized = normalizeWorkspaceRoleKey(roleKey);
  const basePermissions = defaultPermissionsForRole(normalized);
  const extra = grantedExtraPermissions(requestedPermissions);
  if (["gestor", "admin", "founder", "desenvolvedor", "developer", "corretor"].includes(normalized)) {
    return uniqueNormalizedPermissions([...basePermissions, ...extra]);
  }
  if (normalized === "assistente") {
    return uniqueNormalizedPermissions([
      ...basePermissions,
      ...extra,
      ...listNormalizedStagePermissions(requestedPermissions),
    ]);
  }
  const directPermissions = uniqueNormalizedPermissions((requestedPermissions ?? []).filter(
    (permission) => !permission.startsWith(IMOB_STAGE_PERMISSION_PREFIX)
  ));
  return uniqueNormalizedPermissions([
    ...(directPermissions.length > 0 ? directPermissions : basePermissions),
    ...listNormalizedStagePermissions(requestedPermissions),
  ]);
}

function safeArray(value: unknown): string[] {
  if (Array.isArray(value)) return uniqueNormalizedPermissions(value.map((item) => String(item)));
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value) as unknown;
      return Array.isArray(parsed) ? uniqueNormalizedPermissions(parsed.map((item) => String(item))) : [];
    } catch {
      return [];
    }
  }
  return [];
}

async function ensureLegacyAssignmentStore(prisma: any) {
  await runIdempotentDdl(prisma, `
    CREATE TABLE IF NOT EXISTS eiah_workspace_role_assignments (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      role_key TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (user_id, workspace_id)
    );
  `);
}

export async function ensureWorkspaceResponsibilityStore(prisma: any = prismaGlobal) {
  if (!workspaceResponsibilityStoreInitPromise) {
    workspaceResponsibilityStoreInitPromise = (async () => {
      if (await useMigratedAccessStore(prisma, [
        "eiah_workspace_roles", "eiah_workspace_memberships",
        "eiah_workspace_invitations", "eiah_workspace_role_assignments",
      ])) return;
      await runIdempotentDdl(prisma, `
        CREATE TABLE IF NOT EXISTS eiah_workspace_roles (
          tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
          workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
          role_key TEXT NOT NULL,
          label TEXT NOT NULL,
          default_permissions JSONB NOT NULL DEFAULT '[]'::jsonb,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (tenant_id, workspace_id, role_key)
        );
      `);
      await runIdempotentDdl(prisma, `
        ALTER TABLE eiah_workspace_roles
        ADD COLUMN IF NOT EXISTS default_permissions JSONB NOT NULL DEFAULT '[]'::jsonb;
      `);
      await runIdempotentDdl(prisma, `
        CREATE INDEX IF NOT EXISTS eiah_workspace_roles_lookup_idx
        ON eiah_workspace_roles (tenant_id, workspace_id, updated_at DESC);
      `);
      await runIdempotentDdl(prisma, `
        CREATE TABLE IF NOT EXISTS eiah_workspace_memberships (
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
          workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
          role_key TEXT NOT NULL,
          permissions JSONB NOT NULL DEFAULT '[]'::jsonb,
          status TEXT NOT NULL DEFAULT 'active',
          invited_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (user_id, workspace_id)
        );
      `);
      await runIdempotentDdl(prisma, `
        CREATE INDEX IF NOT EXISTS eiah_workspace_memberships_lookup_idx
        ON eiah_workspace_memberships (tenant_id, workspace_id, status, updated_at DESC);
      `);
      await runIdempotentDdl(prisma, `
        CREATE TABLE IF NOT EXISTS eiah_workspace_invitations (
          id TEXT PRIMARY KEY,
          tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
          workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
          email TEXT NOT NULL,
          full_name TEXT,
          role_key TEXT NOT NULL,
          permissions JSONB NOT NULL DEFAULT '[]'::jsonb,
          status TEXT NOT NULL DEFAULT 'pending',
          token TEXT NOT NULL UNIQUE,
          expires_at TIMESTAMPTZ NOT NULL,
          invited_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
          accepted_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
          accepted_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);
      await runIdempotentDdl(prisma, `
        CREATE INDEX IF NOT EXISTS eiah_workspace_invitations_lookup_idx
        ON eiah_workspace_invitations (tenant_id, workspace_id, status, updated_at DESC);
      `);
      await ensureLegacyAssignmentStore(prisma);
    })()
      .then(() => undefined)
      .catch((error) => {
        // Falha não fica guardada: a próxima chamada tenta de novo em vez de falhar para sempre.
        workspaceResponsibilityStoreInitPromise = null;
        throw error;
      });
  }
  return workspaceResponsibilityStoreInitPromise;
}

async function ensureWorkspaceRoleCatalog(params: {
  prisma?: any;
  tenantId: string;
  workspaceId: string;
  roleLabels?: Array<string | { label: string; permissions?: string[] | null }> | null;
}) {
  const prisma = params.prisma ?? prismaGlobal;
  await ensureWorkspaceResponsibilityStore(prisma);
  const existingRows = await prisma.$queryRaw<Array<{ role_key: string; label: string; default_permissions: unknown }>>`
    SELECT role_key, label, default_permissions
    FROM eiah_workspace_roles
    WHERE tenant_id = ${params.tenantId}
      AND workspace_id = ${params.workspaceId}
  `;
  if (params.roleLabels === undefined) {
    if (existingRows.length > 0) {
      return normalizeWorkspaceRoleLabels(existingRows.map((row: { label: string; default_permissions: unknown }) => ({
        label: row.label,
        permissions: safeArray(row.default_permissions),
      })));
    }
  }

  const normalizedOptions = normalizeWorkspaceRoleLabels(params.roleLabels);
  const existingKeys = new Set(existingRows.map((row: { role_key: string }) => row.role_key));

  for (const option of normalizedOptions) {
    await prisma.$executeRaw`
      INSERT INTO eiah_workspace_roles (
        tenant_id, workspace_id, role_key, label, default_permissions, created_at, updated_at
      )
      VALUES (
        ${params.tenantId},
        ${params.workspaceId},
        ${option.key},
        ${option.label},
        ${JSON.stringify(option.defaultPermissions)}::jsonb,
        NOW(),
        NOW()
      )
      ON CONFLICT (tenant_id, workspace_id, role_key)
      DO UPDATE SET
        label = EXCLUDED.label,
        default_permissions = EXCLUDED.default_permissions,
        updated_at = NOW()
    `;
  }

  for (const staleKey of existingKeys) {
    if (normalizedOptions.some((option) => option.key === staleKey)) continue;
    await prisma.$executeRaw`
      DELETE FROM eiah_workspace_roles
      WHERE tenant_id = ${params.tenantId}
        AND workspace_id = ${params.workspaceId}
        AND role_key = ${staleKey}
    `;
  }

  return normalizedOptions;
}

export async function listWorkspaceRoleOptions(params: {
  prisma?: any;
  tenantId: string;
  workspaceId: string;
}): Promise<WorkspaceRoleOption[]> {
  const prisma = params.prisma ?? prismaGlobal;
  await ensureWorkspaceRoleCatalog({ prisma, tenantId: params.tenantId, workspaceId: params.workspaceId });
  const rows = await prisma.$queryRaw<Array<{ role_key: string; label: string; default_permissions: unknown }>>`
    SELECT role_key, label, default_permissions
    FROM eiah_workspace_roles
    WHERE tenant_id = ${params.tenantId}
      AND workspace_id = ${params.workspaceId}
    ORDER BY created_at ASC, label ASC
  `;
  return normalizeWorkspaceRoleLabels(rows.map((row: { label: string; default_permissions: unknown }) => ({
    label: row.label,
    permissions: safeArray(row.default_permissions),
  })));
}

async function upsertWorkspaceMembership(params: {
  prisma?: any;
  tenantId: string;
  workspaceId: string;
  userId: string;
  roleKey: string;
  permissions?: string[] | null;
  invitedByUserId?: string | null;
  status?: string;
}) {
  const prisma = params.prisma ?? prismaGlobal;
  await ensureWorkspaceResponsibilityStore(prisma);
  const roleOptions = await listWorkspaceRoleOptions({ prisma, tenantId: params.tenantId, workspaceId: params.workspaceId });
  const normalizedRoleKey = normalizeWorkspaceRoleKey(params.roleKey);
  // Papel desconhecido é negado (WORKSPACE_ROLE_INVALID) antes de qualquer escrita; o vínculo existente, se houver, permanece como estava.
  const fallbackRole = roleOptions.find((item) => item.key === normalizedRoleKey);
  if (!fallbackRole) {
    throw Object.assign(new Error("Workspace role is invalid"), { code: "WORKSPACE_ROLE_INVALID", status: 400 });
  }
  const permissions = sanitizePermissionsForRole(fallbackRole.key, params.permissions?.length ? params.permissions : fallbackRole.defaultPermissions);

  await prisma.$executeRaw`
    INSERT INTO eiah_workspace_memberships (
      user_id, tenant_id, workspace_id, role_key, permissions, status, invited_by_user_id, created_at, updated_at
    )
    VALUES (
      ${params.userId},
      ${params.tenantId},
      ${params.workspaceId},
      ${fallbackRole.key},
      ${JSON.stringify(permissions)}::jsonb,
      ${params.status ?? "active"},
      ${params.invitedByUserId ?? null},
      NOW(),
      NOW()
    )
    ON CONFLICT (user_id, workspace_id)
    DO UPDATE SET
      role_key = EXCLUDED.role_key,
      permissions = EXCLUDED.permissions,
      status = EXCLUDED.status,
      invited_by_user_id = COALESCE(EXCLUDED.invited_by_user_id, eiah_workspace_memberships.invited_by_user_id),
      updated_at = NOW()
  `;

  return {
    roleKey: fallbackRole.key,
    roleLabel: fallbackRole.label,
    permissions,
  };
}

async function bootstrapWorkspaceMembership(params: {
  prisma?: any;
  tenantId: string;
  workspaceId: string;
  userId: string;
  entryPoint?: WorkspaceBootstrapEntryPoint;
}) {
  const prisma = params.prisma ?? prismaGlobal;
  await ensureWorkspaceResponsibilityStore(prisma);

  const [roleOptions, legacyAssignments, profileRows, membershipCountRows] = await Promise.all([
    listWorkspaceRoleOptions({ prisma, tenantId: params.tenantId, workspaceId: params.workspaceId }),
    prisma.$queryRaw<Array<{ role_key: string }>>`
      SELECT role_key
      FROM eiah_workspace_role_assignments
      WHERE user_id = ${params.userId}
        AND tenant_id = ${params.tenantId}
        AND workspace_id = ${params.workspaceId}
      LIMIT 1
    `.catch(() => []),
    prisma.$queryRaw<Array<{ role: string | null }>>`
      SELECT role
      FROM eiah_user_profiles
      WHERE user_id = ${params.userId}
      ORDER BY updated_at DESC NULLS LAST, created_at DESC NULLS LAST
      LIMIT 1
    `.catch(() => []),
    prisma.$queryRaw<Array<{ total: bigint | number }>>`
      SELECT COUNT(*)::bigint AS total
      FROM eiah_workspace_memberships
      WHERE tenant_id = ${params.tenantId}
        AND workspace_id = ${params.workspaceId}
    `,
  ]);

  const legacyRoleKey = legacyAssignments[0]?.role_key ? normalizeWorkspaceRoleKey(legacyAssignments[0].role_key) : null;
  const profileRoleKey = profileRows[0]?.role?.trim() ? normalizeWorkspaceRoleKey(profileRows[0].role!.trim()) : null;
  const workspaceHasMembers = Number(membershipCountRows[0]?.total ?? 0) > 0;
  const fallbackRoleKey =
    (!workspaceHasMembers && roleOptions.some((item) => item.key === "gestor") ? "gestor" : null) ??
    (legacyRoleKey && roleOptions.some((item) => item.key === legacyRoleKey) ? legacyRoleKey : null) ??
    (profileRoleKey && roleOptions.some((item) => item.key === profileRoleKey) ? profileRoleKey : null) ??
    (roleOptions.some((item) => item.key === "corretor") ? "corretor" : roleOptions[0]?.key ?? "corretor");

  const bootstrapped = await upsertWorkspaceMembership({
    prisma,
    tenantId: params.tenantId,
    workspaceId: params.workspaceId,
    userId: params.userId,
    roleKey: fallbackRoleKey,
    permissions: sanitizePermissionsForRole(fallbackRoleKey),
  });
  // G2.2: observação em modo sombra DEPOIS do efeito legado; nunca lança, nunca altera o retorno (desligada por padrão).
  await observeWorkspaceBootstrapShadow({
    input: {
      observation: "membership_bootstrap",
      entryPoint: params.entryPoint,
      tenantId: params.tenantId,
      workspaceId: params.workspaceId,
      userId: params.userId,
      roleKeys: roleOptions.map((item) => item.key),
      workspaceHasMembers,
      legacyRoleKey,
      profileRoleKey,
      assignedRoleKey: bootstrapped.roleKey,
      assignedPermissions: bootstrapped.permissions,
    },
  });
  return bootstrapped;
}

async function promoteSoleWorkspaceMemberIfNeeded(params: {
  prisma?: any;
  tenantId: string;
  workspaceId: string;
  userId: string;
  membership: { role_key?: string | null; permissions?: unknown; status?: string | null };
  entryPoint?: WorkspaceBootstrapEntryPoint;
}) {
  const prisma = params.prisma ?? prismaGlobal;
  const currentRoleKey = normalizeWorkspaceRoleKey(params.membership.role_key ?? "corretor");
  if (["founder", "admin", "gestor", "desenvolvedor", "developer"].includes(currentRoleKey)) {
    return params.membership;
  }
  // AUTHZ-4b: a promoção só vale para o ÚNICO membro ATIVO, e esse membro tem de ser o próprio ator com o vínculo `active` NO ESTADO
  // PERSISTIDO.
  // A promoção é UMA instrução condicional: trava os membros ativos (FOR UPDATE), exige que o único ativo seja o ator e NÃO toca em `status`.
  // Não cria vínculo, não reativa e não concede nada além do papel/permissões que o `upsert` já calculava para `founder`.
  // AUTHZ-4b (autoridade expressa): a promoção só reescreve vínculos que ainda têm SOMENTE as permissões padrão do papel (o que o bootstrap
  // grava). Qualquer permissão além do padrão (capacidade da Logística, products.activate, etapas do IMOB…) foi concedida de forma expressa:
  // leitura nunca a sobrescreve nem a troca por outro papel.
  const bootstrapDefaultPermissions = sanitizePermissionsForRole(currentRoleKey);
  if (safeArray(params.membership.permissions).some((permission) => !bootstrapDefaultPermissions.includes(permission))) {
    return params.membership;
  }
  const roleOptions = await listWorkspaceRoleOptions({ prisma, tenantId: params.tenantId, workspaceId: params.workspaceId });
  // Sem o papel founder no catálogo não há promoção: nunca recai em outro papel.
  const founderRole = roleOptions.find((item) => item.key === normalizeWorkspaceRoleKey("founder"));
  if (!founderRole) return params.membership;
  const requestedPermissions = sanitizePermissionsForRole("founder");
  const promotedPermissions = sanitizePermissionsForRole(founderRole.key, requestedPermissions.length ? requestedPermissions : founderRole.defaultPermissions);
  const updated = await prisma.$queryRaw<Array<{ role_key: string; permissions: unknown; status: string }>>`
    WITH active_members AS (
      SELECT user_id
      FROM eiah_workspace_memberships
      WHERE tenant_id = ${params.tenantId}
        AND workspace_id = ${params.workspaceId}
        AND status = 'active'
      ORDER BY user_id
      FOR UPDATE
    )
    UPDATE eiah_workspace_memberships AS m
    SET role_key = ${founderRole.key},
        permissions = ${JSON.stringify(promotedPermissions)}::jsonb,
        updated_at = NOW()
    WHERE m.tenant_id = ${params.tenantId}
      AND m.workspace_id = ${params.workspaceId}
      AND m.user_id = ${params.userId}
      AND m.status = 'active'
      AND m.permissions <@ ${JSON.stringify(bootstrapDefaultPermissions)}::jsonb
      AND (SELECT COUNT(*) FROM active_members) = 1
      AND EXISTS (SELECT 1 FROM active_members am WHERE am.user_id = m.user_id)
    RETURNING m.role_key, m.permissions, m.status
  `;
  if (updated.length === 0) {
    return params.membership;
  }
  const promoted = { roleKey: updated[0]!.role_key, permissions: safeArray(updated[0]!.permissions) };
  // G2.2: observação em modo sombra DEPOIS do efeito legado; nunca lança, nunca altera o retorno (desligada por padrão).
  await observeWorkspaceBootstrapShadow({
    input: {
      observation: "sole_member_promotion",
      entryPoint: params.entryPoint,
      tenantId: params.tenantId,
      workspaceId: params.workspaceId,
      userId: params.userId,
      previousRoleKey: currentRoleKey,
      promotedRoleKey: promoted.roleKey,
      promotedPermissions: promoted.permissions,
      activeMemberCount: 1,
    },
  });
  return {
    role_key: promoted.roleKey,
    permissions: promoted.permissions,
    status: updated[0]!.status,
  };
}

async function readCurrentMembership(params: {
  prisma?: any;
  tenantId: string;
  workspaceId: string;
  userId: string;
  entryPoint?: WorkspaceBootstrapEntryPoint;
}) {
  const prisma = params.prisma ?? prismaGlobal;
  await ensureWorkspaceResponsibilityStore(prisma);
  const rows = await prisma.$queryRaw<Array<{ role_key: string; permissions: unknown; status: string }>>`
    SELECT role_key, permissions, status
    FROM eiah_workspace_memberships
    WHERE user_id = ${params.userId}
      AND tenant_id = ${params.tenantId}
      AND workspace_id = ${params.workspaceId}
    LIMIT 1
  `;
  if (rows[0]) {
    // Vínculo não ativo: o papel gravado segue consultável (histórico), mas não concede permissão operacional alguma, não
    // promove (AUTHZ-4b), não faz bootstrap e não reativa; o registro persistido não é alterado.
    if (!isActiveMembershipStatus(rows[0].status)) {
      return { role_key: rows[0].role_key, permissions: [] as string[], status: rows[0].status };
    }
    return promoteSoleWorkspaceMemberIfNeeded({
      prisma,
      tenantId: params.tenantId,
      workspaceId: params.workspaceId,
      userId: params.userId,
      membership: rows[0],
      entryPoint: params.entryPoint,
    });
  }
  return bootstrapWorkspaceMembership(params);
}

export async function listWorkspaceMembers(params: {
  prisma?: any;
  tenantId: string;
  workspaceId: string;
  currentUserId?: string | null;
}): Promise<WorkspaceMembershipView[]> {
  const prisma = params.prisma ?? prismaGlobal;
  await ensureWorkspaceResponsibilityStore(prisma);
  const roleOptions = await listWorkspaceRoleOptions({ prisma, tenantId: params.tenantId, workspaceId: params.workspaceId });
  const rows = await prisma.$queryRaw<Array<{
    user_id: string;
    email: string;
    display_name: string | null;
    role_key: string;
    permissions: unknown;
    status: string;
    created_at: Date;
  }>>`
    SELECT
      membership.user_id,
      usr.email,
      usr.display_name,
      membership.role_key,
      membership.permissions,
      membership.status,
      membership.created_at
    FROM eiah_workspace_memberships AS membership
    JOIN users AS usr ON usr.id = membership.user_id
    WHERE membership.tenant_id = ${params.tenantId}
      AND membership.workspace_id = ${params.workspaceId}
    ORDER BY membership.created_at ASC, usr.email ASC
  `;
  return rows.map((row: {
    user_id: string;
    email: string;
    display_name: string | null;
    role_key: string;
    permissions: unknown;
    status: string;
    created_at: Date;
  }) => ({
    userId: row.user_id,
    email: row.email,
    fullName: row.display_name?.trim() || row.email,
    roleKey: row.role_key,
    roleLabel: roleOptions.find((item) => item.key === row.role_key)?.label ?? titleCaseLabel(row.role_key.replace(/_/g, " ")),
    permissions: safeArray(row.permissions),
    status: row.status,
    isCurrentUser: params.currentUserId === row.user_id,
    createdAt: row.created_at.toISOString(),
  }));
}

export async function listWorkspaceInvitations(params: {
  prisma?: any;
  tenantId: string;
  workspaceId: string;
}): Promise<WorkspaceInvitationView[]> {
  const prisma = params.prisma ?? prismaGlobal;
  await ensureWorkspaceResponsibilityStore(prisma);
  const roleOptions = await listWorkspaceRoleOptions({ prisma, tenantId: params.tenantId, workspaceId: params.workspaceId });
  // ADR-011 §2.7: o link (token) aparece uma única vez, na criação ou reemissão; a lista nunca o devolve.
  const rows = await prisma.$queryRaw<Array<{
    id: string;
    email: string;
    full_name: string | null;
    role_key: string;
    permissions: unknown;
    status: string;
    expires_at: Date;
    created_at: Date;
  }>>`
    SELECT id, email, full_name, role_key, permissions, status, expires_at, created_at
    FROM eiah_workspace_invitations
    WHERE tenant_id = ${params.tenantId}
      AND workspace_id = ${params.workspaceId}
    ORDER BY created_at DESC
  `;
  return rows.map((row: {
    id: string;
    email: string;
    full_name: string | null;
    role_key: string;
    permissions: unknown;
    status: string;
    expires_at: Date;
    created_at: Date;
  }) => ({
    id: row.id,
    email: row.email,
    fullName: row.full_name?.trim() || row.email,
    roleKey: row.role_key,
    roleLabel: roleOptions.find((item) => item.key === row.role_key)?.label ?? titleCaseLabel(row.role_key.replace(/_/g, " ")),
    permissions: safeArray(row.permissions),
    status: row.status,
    expiresAt: row.expires_at.toISOString(),
    createdAt: row.created_at.toISOString(),
  }));
}

export async function readWorkspaceManagementSummary(params: {
  prisma?: any;
  tenantId: string;
  workspaceId: string;
  userId: string;
}) {
  const prisma = params.prisma ?? prismaGlobal;
  await ensureWorkspaceResponsibilityStore(prisma);
  // PROFILE-RACE-001: `readCurrentMembership` pode GRAVAR (criar/promover o vínculo do ator). As leituras que refletem o vínculo
  // (lista de membros) só começam depois que seus efeitos terminam; antes, `members[]` saía obsoleto na mesma resposta.
  // Só ordena a leitura: não muda a criação de vínculo, a promoção nem as permissões.
  const [user, membershipRow] = await Promise.all([
    prisma.user.findUnique({
      where: { id: params.userId },
      select: { id: true, email: true, displayName: true },
    }),
    readCurrentMembership({ ...params, entryPoint: "management_summary" }),
  ]);
  const [roleOptions, members, invitations] = await Promise.all([
    listWorkspaceRoleOptions({ prisma, tenantId: params.tenantId, workspaceId: params.workspaceId }),
    listWorkspaceMembers({ prisma, tenantId: params.tenantId, workspaceId: params.workspaceId, currentUserId: params.userId }),
    listWorkspaceInvitations({ prisma, tenantId: params.tenantId, workspaceId: params.workspaceId }),
  ]);

  const membershipRowAny = membershipRow as Record<string, unknown> | null | undefined;
  const selectedRoleKey = (membershipRowAny?.role_key ?? membershipRowAny?.roleKey ?? null) as string | null;
  const selectedRoleLabel = roleOptions.find((item) => item.key === selectedRoleKey)?.label ?? null;
  const identityName = user?.displayName?.trim() || user?.email?.trim() || null;
  const responsibleLabel = identityName && selectedRoleLabel
    ? `${identityName} (${selectedRoleLabel})`
    : identityName || selectedRoleLabel || "Responsável não definido";
  const permissions = safeArray((membershipRow as { permissions?: unknown } | null)?.permissions);
  // O bootstrap (sem linha anterior) devolve o vínculo recém-criado, que nasce `active`; qualquer linha lida do banco traz o status.
  const membershipStatus = typeof membershipRowAny?.status === "string" ? (membershipRowAny.status as string) : "active";
  const canManageMembers = permissions.includes("workspace.manage_members") || permissions.includes("workspace.manage_roles");

  return {
    options: roleOptions,
    selectedRoleKey,
    selectedRoleLabel,
    responsibleLabel,
    identityName,
    permissions,
    canManageMembers,
    membershipStatus,
    membershipActive: isActiveMembershipStatus(membershipStatus),
    members,
    invitations,
  };
}

/**
 * AUTHZ-IMOB-HANDOFF-001 — permissões do usuário no workspace, SOMENTE se o vínculo estiver ATIVO. Estritamente leitura: sem DDL,
 * sem bootstrap, sem promoção a founder, sem reativação. Ausência de vínculo, status diferente de `active` (inclusive revogado) ou
 * erro de consulta ⇒ `null` (quem chama nega). É o caminho de leitura para decisões de handoff/registry; criar vínculo continua
 * restrito aos fluxos explícitos (`ensureWorkspaceMembershipForUser`, convites) e ao legado fora do handoff.
 */
export async function readActiveWorkspaceMembership(params: {
  prisma?: any;
  tenantId: string;
  workspaceId: string;
  userId: string;
}): Promise<{ roleKey: string; permissions: string[] } | null> {
  const prisma = params.prisma ?? prismaGlobal;
  try {
    const rows = await prisma.$queryRaw<Array<{ role_key: string | null; permissions: unknown; status: string | null }>>`
      SELECT role_key, permissions, status
      FROM eiah_workspace_memberships
      WHERE user_id = ${params.userId}
        AND tenant_id = ${params.tenantId}
        AND workspace_id = ${params.workspaceId}
      LIMIT 1
    `;
    const row = rows[0];
    if (!row || row.status !== "active") return null;
    return { roleKey: normalizeWorkspaceRoleKey(row.role_key ?? "corretor"), permissions: safeArray(row.permissions) };
  } catch {
    return null;
  }
}

export async function readActiveWorkspaceMembershipPermissions(params: {
  prisma?: any;
  tenantId: string;
  workspaceId: string;
  userId: string;
}): Promise<string[] | null> {
  return (await readActiveWorkspaceMembership(params))?.permissions ?? null;
}

export async function readWorkspaceResponsibleProfile(params: {
  prisma?: any;
  tenantId: string;
  workspaceId: string;
  userId: string;
}) {
  const summary = await readWorkspaceManagementSummary(params);
  return {
    options: summary.options,
    selectedRoleKey: summary.selectedRoleKey,
    selectedRoleLabel: summary.selectedRoleLabel,
    responsibleLabel: summary.responsibleLabel,
    identityName: summary.identityName,
    permissions: summary.permissions,
    canManageMembers: summary.canManageMembers,
    membershipStatus: summary.membershipStatus,
    membershipActive: summary.membershipActive,
  };
}

export const WORKSPACE_ROLES_MANAGE_PERMISSION = "workspace.manage_roles";

export const WORKSPACE_ROLES_DENIED = {
  code: "WORKSPACE_ROLES_FORBIDDEN",
  message: "Só quem gerencia as funções do workspace (Founder, Gestor, Admin ou Desenvolvedor) pode criar ou alterar funções.",
} as const;

async function readActorRoleAuthority(params: {
  prisma?: any;
  tenantId: string;
  workspaceId: string;
  userId: string;
}) {
  const membership = (await readCurrentMembership({ ...params, entryPoint: "actor_role_authority" })) as { role_key?: string; permissions?: unknown; status?: string } | null;
  const permissions = safeArray(membership?.permissions);
  return {
    canActivate: canActivateProducts({
      selectedRoleKey: membership?.role_key ?? null,
      permissions,
      membershipStatus: typeof membership?.status === "string" ? membership.status : "active",
    }),
    canManageRoles: hasWorkspacePermission(permissions, WORKSPACE_ROLES_MANAGE_PERMISSION),
  };
}

function sameRoleCatalog(left: WorkspaceRoleOption[], right: WorkspaceRoleOption[]) {
  const signature = (options: WorkspaceRoleOption[]) => options
    .map((option) => `${option.key}|${option.label}|${[...option.defaultPermissions].sort().join(",")}`)
    .sort()
    .join("\n");
  return signature(left) === signature(right);
}

/** Mantém, em cada função editada por quem não pode ativar, o products.activate como estava no catálogo. */
async function governRoleLabelsGrant(params: {
  prisma: any;
  tenantId: string;
  workspaceId: string;
  roleLabels: Array<string | { label: string; permissions?: string[] | null }>;
}) {
  const previous = new Map(
    (await listWorkspaceRoleOptions(params)).map((option) => [option.key, option.defaultPermissions]),
  );
  return params.roleLabels.flatMap((raw) => {
    const sourceLabel = typeof raw === "string" ? raw : raw?.label;
    if (typeof sourceLabel !== "string" || !sourceLabel.trim()) return [];
    const label = sourceLabel.trim();
    const key = normalizeWorkspaceRoleKey(titleCaseLabel(label));
    const requested = sanitizePermissionsForRole(key, typeof raw === "string" ? undefined : raw.permissions);
    return [{ label, permissions: governProductActivationGrant({ actorCanActivate: false, requested, previous: previous.get(key) }) }];
  });
}

export async function upsertWorkspaceRoleConfig(params: {
  prisma?: any;
  tenantId: string;
  workspaceId: string;
  userId: string;
  roleLabels?: Array<string | { label: string; permissions?: string[] | null }> | null;
  selectedRoleKey?: string | null;
}) {
  const prisma = params.prisma ?? prismaGlobal;
  const { canActivate: actorCanActivate, canManageRoles } = await readActorRoleAuthority({ ...params, prisma });
  let roleLabels = params.roleLabels;
  if (roleLabels && !canManageRoles) {
    // O perfil reenvia o catálogo em todo salvamento: sem mudança, segue sem gravar; com mudança, nega.
    const current = await listWorkspaceRoleOptions({ prisma, tenantId: params.tenantId, workspaceId: params.workspaceId });
    if (!sameRoleCatalog(normalizeWorkspaceRoleLabels(roleLabels), current)) {
      throw Object.assign(new Error(WORKSPACE_ROLES_DENIED.message), { code: WORKSPACE_ROLES_DENIED.code, status: 403 });
    }
    roleLabels = undefined;
  } else if (roleLabels && !actorCanActivate) {
    roleLabels = await governRoleLabelsGrant({ prisma, tenantId: params.tenantId, workspaceId: params.workspaceId, roleLabels });
  }
  const options = await ensureWorkspaceRoleCatalog({
    prisma,
    tenantId: params.tenantId,
    workspaceId: params.workspaceId,
    roleLabels,
  });
  const selectedRoleKey = params.selectedRoleKey ? normalizeWorkspaceRoleKey(params.selectedRoleKey) : null;
  if (selectedRoleKey && options.some((item) => item.key === selectedRoleKey)) {
    if (!canManageRoles) {
      throw Object.assign(new Error(WORKSPACE_ROLES_DENIED.message), { code: WORKSPACE_ROLES_DENIED.code, status: 403 });
    }
    // Founder ativa sempre: escolher essa função para si exige já poder ativar.
    if (selectedRoleKey === "founder" && !actorCanActivate) {
      throw Object.assign(new Error(PRODUCT_ACTIVATION_GRANT_DENIED.message), {
        code: PRODUCT_ACTIVATION_GRANT_DENIED.code,
        status: 403,
      });
    }
    const selectedRole = options.find((item) => item.key === selectedRoleKey) ?? null;
    const rolePermissions = sanitizePermissionsForRole(selectedRoleKey, selectedRole?.defaultPermissions)
      .filter((permission) => permission !== PRODUCT_ACTIVATION_PERMISSION);
    await upsertWorkspaceMembership({
      prisma,
      tenantId: params.tenantId,
      workspaceId: params.workspaceId,
      userId: params.userId,
      roleKey: selectedRoleKey,
      // Trocar a própria função não dá nem tira products.activate.
      permissions: actorCanActivate ? [...rolePermissions, PRODUCT_ACTIVATION_PERMISSION] : rolePermissions,
    });
  }
  return { options, selectedRoleKey };
}

export async function ensureWorkspaceMembershipForUser(params: {
  prisma?: any;
  tenantId: string;
  workspaceId: string;
  userId: string;
  roleKey?: string | null;
  permissions?: string[] | null;
  invitedByUserId?: string | null;
}) {
  return upsertWorkspaceMembership({
    prisma: params.prisma,
    tenantId: params.tenantId,
    workspaceId: params.workspaceId,
    userId: params.userId,
    roleKey: params.roleKey ?? "gestor",
    permissions: sanitizePermissionsForRole(params.roleKey ?? "gestor", params.permissions),
    invitedByUserId: params.invitedByUserId ?? null,
  });
}

export async function createWorkspaceInvitation(params: {
  prisma?: any;
  tenantId: string;
  workspaceId: string;
  invitedByUserId: string;
  email: string;
  fullName?: string | null;
  roleKey: string;
  permissions?: string[] | null;
  expiresInHours?: number;
}) {
  const prisma = params.prisma ?? prismaGlobal;
  await ensureWorkspaceResponsibilityStore(prisma);
  const manager = await readWorkspaceManagementSummary({
    prisma,
    tenantId: params.tenantId,
    workspaceId: params.workspaceId,
    userId: params.invitedByUserId,
  });
  if (!manager.canManageMembers) {
    throw Object.assign(new Error("Current user cannot manage workspace members"), {
      code: "WORKSPACE_MEMBERS_FORBIDDEN",
      status: 403,
    });
  }

  const normalizedEmail = params.email.trim().toLowerCase();
  const normalizedRoleKey = normalizeWorkspaceRoleKey(params.roleKey);
  const roleOptions = await listWorkspaceRoleOptions({ prisma, tenantId: params.tenantId, workspaceId: params.workspaceId });
  const roleLabel = roleOptions.find((item) => item.key === normalizedRoleKey)?.label;
  if (!roleLabel) {
    throw Object.assign(new Error("Workspace role is invalid"), {
      code: "WORKSPACE_ROLE_INVALID",
      status: 400,
    });
  }

  const token = `wsi_${crypto.randomBytes(18).toString("hex")}`;
  const invitationId = `wsi_${crypto.randomUUID()}`;
  const expiresAt = new Date(Date.now() + (params.expiresInHours ?? DEFAULT_INVITATION_EXPIRY_HOURS) * 60 * 60 * 1000);
  const permissions = sanitizePermissionsForRole(normalizedRoleKey, params.permissions?.length ? params.permissions : roleOptions.find((item) => item.key === normalizedRoleKey)?.defaultPermissions);
  if (hasWorkspacePermission(permissions, PRODUCT_ACTIVATION_PERMISSION) && !canActivateProducts(manager)) {
    throw Object.assign(new Error(PRODUCT_ACTIVATION_GRANT_DENIED.message), {
      code: PRODUCT_ACTIVATION_GRANT_DENIED.code,
      status: 403,
    });
  }

  // ADR-011 §2.7: um link novo para o mesmo e-mail invalida o anterior ainda pendente.
  await prisma.$executeRaw`
    UPDATE eiah_workspace_invitations
    SET status = 'revoked', updated_at = NOW()
    WHERE tenant_id = ${params.tenantId}
      AND workspace_id = ${params.workspaceId}
      AND email = ${normalizedEmail}
      AND status = 'pending'
  `;
  await prisma.$executeRaw`
    INSERT INTO eiah_workspace_invitations (
      id, tenant_id, workspace_id, email, full_name, role_key, permissions, status, token, expires_at, invited_by_user_id, created_at, updated_at
    )
    VALUES (
      ${invitationId},
      ${params.tenantId},
      ${params.workspaceId},
      ${normalizedEmail},
      ${params.fullName?.trim() || null},
      ${normalizedRoleKey},
      ${JSON.stringify(permissions)}::jsonb,
      'pending',
      ${token},
      ${expiresAt},
      ${params.invitedByUserId},
      NOW(),
      NOW()
    )
  `;

  return {
    id: invitationId,
    token,
    email: normalizedEmail,
    fullName: params.fullName?.trim() || normalizedEmail,
    roleKey: normalizedRoleKey,
    roleLabel,
    permissions,
    status: "pending",
    expiresAt: expiresAt.toISOString(),
  };
}

/**
 * Reemite o link de um convite pendente (ADR-011 §2.7): cria um convite novo com o mesmo e-mail,
 * função e permissões — pela regra atual de quem gerencia membros e de quem concede `products.activate` —
 * e o anterior deixa de valer. O link novo aparece só nesta resposta.
 */
export async function reissueWorkspaceInvitation(params: {
  prisma?: any;
  tenantId: string;
  workspaceId: string;
  actorUserId: string;
  invitationId: string;
}) {
  const prisma = params.prisma ?? prismaGlobal;
  await ensureWorkspaceResponsibilityStore(prisma);
  const rows = await prisma.$queryRaw<Array<{
    email: string;
    full_name: string | null;
    role_key: string;
    permissions: unknown;
    status: string;
  }>>`
    SELECT email, full_name, role_key, permissions, status
    FROM eiah_workspace_invitations
    WHERE id = ${params.invitationId} AND tenant_id = ${params.tenantId} AND workspace_id = ${params.workspaceId}
    LIMIT 1
  `;
  const row = rows[0];
  if (!row) {
    throw Object.assign(new Error("Workspace invitation not found"), { code: "WORKSPACE_INVITATION_NOT_FOUND", status: 404 });
  }
  if (row.status !== "pending") {
    throw Object.assign(new Error("Only pending invitations can be reissued"), { code: "WORKSPACE_INVITATION_NOT_PENDING", status: 409 });
  }
  return createWorkspaceInvitation({
    prisma,
    tenantId: params.tenantId,
    workspaceId: params.workspaceId,
    invitedByUserId: params.actorUserId,
    email: row.email,
    fullName: row.full_name,
    roleKey: row.role_key,
    permissions: safeArray(row.permissions),
  });
}

export async function readWorkspaceInvitationByToken(params: { prisma?: any; token: string }) {
  const prisma = params.prisma ?? prismaGlobal;
  await ensureWorkspaceResponsibilityStore(prisma);
  const rows = await prisma.$queryRaw<Array<{
    id: string;
    tenant_id: string;
    workspace_id: string;
    email: string;
    full_name: string | null;
    role_key: string;
    permissions: unknown;
    status: string;
    token: string;
    expires_at: Date;
    created_at: Date;
    tenant_name: string;
    workspace_name: string;
  }>>`
    SELECT
      invitation.id,
      invitation.tenant_id,
      invitation.workspace_id,
      invitation.email,
      invitation.full_name,
      invitation.role_key,
      invitation.permissions,
      invitation.status,
      invitation.token,
      invitation.expires_at,
      invitation.created_at,
      tenant.name AS tenant_name,
      workspace.name AS workspace_name
    FROM eiah_workspace_invitations AS invitation
    JOIN tenants AS tenant ON tenant.id = invitation.tenant_id
    JOIN workspaces AS workspace ON workspace.id = invitation.workspace_id
    WHERE invitation.token = ${params.token}
    LIMIT 1
  `;
  const row = rows[0] ?? null;
  if (!row) return null;
  const roleOptions = await listWorkspaceRoleOptions({ prisma, tenantId: row.tenant_id, workspaceId: row.workspace_id });
  return {
    id: row.id,
    tenantId: row.tenant_id,
    workspaceId: row.workspace_id,
    tenantName: row.tenant_name,
    workspaceName: row.workspace_name,
    email: row.email,
    fullName: row.full_name?.trim() || row.email,
    roleKey: row.role_key,
    roleLabel: roleOptions.find((item) => item.key === row.role_key)?.label ?? titleCaseLabel(row.role_key.replace(/_/g, " ")),
    permissions: safeArray(row.permissions),
    status: row.status,
    token: row.token,
    expiresAt: row.expires_at.toISOString(),
    createdAt: row.created_at.toISOString(),
    expired: row.expires_at.getTime() < Date.now(),
  };
}

export async function acceptWorkspaceInvitation(params: {
  prisma?: any;
  token: string;
  authenticatedUserId?: string | null;
  fullName?: string | null;
  email?: string | null;
  passwordHash?: string | null;
}) {
  const prisma = params.prisma ?? prismaGlobal;
  await ensureWorkspaceResponsibilityStore(prisma);
  const invitation = await readWorkspaceInvitationByToken({ prisma, token: params.token });
  if (!invitation) {
    throw Object.assign(new Error("Workspace invitation not found"), {
      code: "WORKSPACE_INVITATION_NOT_FOUND",
      status: 404,
    });
  }
  if (invitation.status !== "pending") {
    throw Object.assign(new Error("Workspace invitation already processed"), {
      code: "WORKSPACE_INVITATION_NOT_PENDING",
      status: 409,
    });
  }
  if (invitation.expired) {
    throw Object.assign(new Error("Workspace invitation expired"), {
      code: "WORKSPACE_INVITATION_EXPIRED",
      status: 410,
    });
  }

  return prisma.$transaction(async (tx: any) => {
    let user = null as null | { id: string; email: string; displayName: string | null; tenantId: string };
    if (params.authenticatedUserId) {
      user = await tx.user.findUnique({
        where: { id: params.authenticatedUserId },
        select: { id: true, email: true, displayName: true, tenantId: true },
      });
      if (!user) {
        throw Object.assign(new Error("Authenticated user not found"), {
          code: "USER_NOT_FOUND",
          status: 404,
        });
      }
      if (user.email.trim().toLowerCase() !== invitation.email.trim().toLowerCase()) {
        throw Object.assign(new Error("Invitation email does not match the authenticated user"), {
          code: "WORKSPACE_INVITATION_EMAIL_MISMATCH",
          status: 409,
        });
      }
      if (user.tenantId !== invitation.tenantId) {
        throw Object.assign(new Error("Invitation tenant does not match the authenticated user tenant"), {
          code: "WORKSPACE_INVITATION_TENANT_MISMATCH",
          status: 409,
        });
      }
    } else {
      const normalizedEmail = (params.email ?? invitation.email).trim().toLowerCase();
      if (normalizedEmail !== invitation.email.trim().toLowerCase()) {
        throw Object.assign(new Error("Invitation email does not match the submitted email"), {
          code: "WORKSPACE_INVITATION_EMAIL_MISMATCH",
          status: 409,
        });
      }

      user = await tx.user.findUnique({
        where: { email: normalizedEmail },
        select: { id: true, email: true, displayName: true, tenantId: true },
      });

      if (user) {
        throw Object.assign(new Error("User already exists for this email. Log in before accepting the invitation."), {
          code: "WORKSPACE_INVITATION_LOGIN_REQUIRED",
          status: 409,
        });
      }

      const fullName = params.fullName?.trim() || invitation.fullName || normalizedEmail;
      user = await tx.user.create({
        data: {
          tenantId: invitation.tenantId,
          email: normalizedEmail,
          displayName: fullName,
        },
        select: { id: true, email: true, displayName: true, tenantId: true },
      });
      const createdUser = user!;

      if (params.passwordHash) {
        await tx.$executeRaw`
          INSERT INTO legacy_auth_credentials (user_id, email, password_hash)
          VALUES (${createdUser.id}, ${normalizedEmail}, ${params.passwordHash})
          ON CONFLICT (user_id)
          DO UPDATE SET
            email = EXCLUDED.email,
            password_hash = EXCLUDED.password_hash,
            updated_at = NOW()
        `;
      }
    }

    if (!user) {
      throw Object.assign(new Error("Workspace invitation user could not be resolved"), {
        code: "WORKSPACE_INVITATION_USER_UNRESOLVED",
        status: 500,
      });
    }

    await upsertWorkspaceMembership({
      prisma: tx,
      tenantId: invitation.tenantId,
      workspaceId: invitation.workspaceId,
      userId: user.id,
      roleKey: invitation.roleKey,
      permissions: invitation.permissions,
      invitedByUserId: null,
      status: "active",
    });

    await tx.$executeRaw`
      UPDATE eiah_workspace_invitations
      SET status = 'accepted',
          accepted_by_user_id = ${user.id},
          accepted_at = NOW(),
          updated_at = NOW()
      WHERE id = ${invitation.id}
    `;

    const existingToken = await tx.apiToken.findFirst({
      where: {
        tenantId: invitation.tenantId,
        workspaceId: invitation.workspaceId,
        userId: user.id,
        revoked: false,
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      },
      orderBy: { createdAt: "desc" },
      select: { token: true },
    });
    const token = existingToken?.token ?? `tok_${crypto.randomBytes(24).toString("hex")}`;
    if (!existingToken) {
      await tx.apiToken.create({
        data: {
          token,
          tenantId: invitation.tenantId,
          workspaceId: invitation.workspaceId,
          userId: user.id,
          description: "Workspace invitation acceptance token",
        },
      });
    }

    return {
      token,
      tenantId: invitation.tenantId,
      workspaceId: invitation.workspaceId,
      userId: user.id,
      email: user.email,
      fullName: user.displayName?.trim() || user.email,
      roleKey: invitation.roleKey,
      roleLabel: invitation.roleLabel,
      responsibleLabel: `${user.displayName?.trim() || user.email} (${invitation.roleLabel})`,
    };
  });
}
