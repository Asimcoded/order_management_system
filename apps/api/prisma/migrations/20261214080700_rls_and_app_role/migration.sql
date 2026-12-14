-- Row-Level Security: the database's own guarantee that one café never sees another café's rows,
-- even if application code forgets a tenant filter (PROJECT_PLAN §6, TASKS P0-08).
--
-- The API connects as `brewops_app` (not the table owner, not a superuser), so these policies apply.
-- Every request sets, inside its transaction:
--   SET LOCAL app.tenant_id   = '<uuid>'   -- the café being served
--   SET LOCAL app.is_platform = 'on'       -- only for authenticated platform-admin requests
-- With neither set, tenant tables return no rows and reject writes.

-- 1. App role (infrastructure normally creates it with LOGIN + password; this only guarantees it exists)
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'brewops_app') THEN
    CREATE ROLE brewops_app NOLOGIN NOSUPERUSER NOBYPASSRLS;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO brewops_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO brewops_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO brewops_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO brewops_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO brewops_app;
DO $$
BEGIN
  -- Absent in Prisma's temporary shadow database
  IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
    REVOKE ALL ON TABLE "_prisma_migrations" FROM brewops_app;
  END IF;
END
$$;

-- 2. Helpers that read the per-transaction settings
CREATE OR REPLACE FUNCTION app_current_tenant() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid $$;

CREATE OR REPLACE FUNCTION app_is_platform() RETURNS boolean
  LANGUAGE sql STABLE
  AS $$ SELECT COALESCE(current_setting('app.is_platform', true), '') = 'on' $$;

-- 3. Policies. Rows with tenant_id NULL (platform users/roles) are only visible in platform mode,
--    because NULL = <anything> is never true.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['outlets', 'users', 'roles', 'user_roles', 'tax_classes', 'audit_logs']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I
         USING (app_is_platform() OR tenant_id = app_current_tenant())
         WITH CHECK (app_is_platform() OR tenant_id = app_current_tenant())',
      t
    );
  END LOOP;
END
$$;

-- 4. Uniqueness that Prisma can't express because NULLs are distinct in unique indexes
CREATE UNIQUE INDEX users_platform_email_key ON users (lower(email)) WHERE tenant_id IS NULL AND email IS NOT NULL;
CREATE UNIQUE INDEX roles_platform_name_key ON roles (name) WHERE tenant_id IS NULL;
CREATE UNIQUE INDEX user_roles_all_outlets_key ON user_roles (user_id, role_id) WHERE outlet_id IS NULL;
CREATE UNIQUE INDEX user_roles_outlet_key ON user_roles (user_id, role_id, outlet_id) WHERE outlet_id IS NOT NULL;

-- 5. Audit log is append-only for the app
REVOKE UPDATE, DELETE ON TABLE audit_logs FROM brewops_app;
