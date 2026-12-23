-- INTERNAL: Access persistence; additive definitions extracted from existing runtime stores.
-- No users, credentials, memberships or seed data are inserted.
CREATE TABLE legacy_auth_credentials (
user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
email TEXT UNIQUE NOT NULL,
password_hash TEXT NOT NULL,
created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE eiah_user_profiles (
user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
phone TEXT,
cep TEXT,
role TEXT,
website TEXT,
city TEXT,
country TEXT,
created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE eiah_workspace_role_assignments (
user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
role_key TEXT NOT NULL,
created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
PRIMARY KEY (user_id, workspace_id)
);

CREATE TABLE eiah_workspace_roles (
tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
role_key TEXT NOT NULL,
label TEXT NOT NULL,
default_permissions JSONB NOT NULL DEFAULT '[]'::jsonb,
created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
PRIMARY KEY (tenant_id, workspace_id, role_key)
);

CREATE INDEX eiah_workspace_roles_lookup_idx
ON eiah_workspace_roles (tenant_id, workspace_id, updated_at DESC);

CREATE TABLE eiah_workspace_memberships (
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

CREATE INDEX eiah_workspace_memberships_lookup_idx
ON eiah_workspace_memberships (tenant_id, workspace_id, status, updated_at DESC);

CREATE TABLE eiah_workspace_invitations (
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

CREATE INDEX eiah_workspace_invitations_lookup_idx
ON eiah_workspace_invitations (tenant_id, workspace_id, status, updated_at DESC);
