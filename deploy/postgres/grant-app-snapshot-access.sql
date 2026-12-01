\set ON_ERROR_STOP on
BEGIN;
DO $$
DECLARE
  item record;
BEGIN
  IF current_database() <> 'localapp_apps' THEN RAISE EXCEPTION 'Run this script in localapp_apps'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='localapp_app_backup') THEN
    CREATE ROLE localapp_app_backup LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION BYPASSRLS;
  END IF;
  GRANT CONNECT ON DATABASE localapp_apps TO localapp_app_backup;
  FOR item IN
    SELECT nspname AS schema_name,pg_get_userbyid(nspowner) AS owner_role
    FROM pg_namespace WHERE nspname ~ '^app_[a-z0-9_]{1,48}$' AND pg_get_userbyid(nspowner)=nspname||'_owner'
  LOOP
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO localapp_app_backup',item.schema_name);
    EXECUTE format('GRANT SELECT ON ALL TABLES IN SCHEMA %I TO localapp_app_backup',item.schema_name);
    EXECUTE format('GRANT SELECT ON ALL SEQUENCES IN SCHEMA %I TO localapp_app_backup',item.schema_name);
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA %I GRANT SELECT ON TABLES TO localapp_app_backup',item.owner_role,item.schema_name);
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA %I GRANT SELECT ON SEQUENCES TO localapp_app_backup',item.owner_role,item.schema_name);
  END LOOP;
END $$;
COMMIT;
