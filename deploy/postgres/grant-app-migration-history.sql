\set ON_ERROR_STOP on
BEGIN;
DO $$
DECLARE
  app_schema name;
BEGIN
  IF current_database() <> 'localapp_apps' THEN
    RAISE EXCEPTION 'Run this script in localapp_apps';
  END IF;
  FOR app_schema IN
    SELECT n.nspname FROM pg_namespace n JOIN pg_class c ON c.relnamespace=n.oid
    WHERE n.nspname ~ '^app_[a-z0-9_]{1,48}$'
      AND pg_get_userbyid(n.nspowner)=n.nspname || '_owner'
      AND c.relkind='r' AND c.relname='_localapp_applied_migrations'
  LOOP
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO localapp_platform',app_schema);
    EXECUTE format('GRANT SELECT ON %I._localapp_applied_migrations TO localapp_platform',app_schema);
  END LOOP;
END $$;
COMMIT;
