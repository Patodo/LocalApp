\set ON_ERROR_STOP on
BEGIN;
DO $$
DECLARE
  app_schema name;
BEGIN
  IF current_database() <> 'localapp_apps' THEN
    RAISE EXCEPTION 'Run this script in localapp_apps';
  END IF;
  GRANT CONNECT ON DATABASE localapp_apps TO localapp_platform;
  FOR app_schema IN
    SELECT nspname FROM pg_namespace
    WHERE nspname ~ '^app_[a-z0-9_]{1,48}$'
      AND pg_get_userbyid(nspowner) = nspname || '_owner'
  LOOP
    EXECUTE format('CREATE TABLE IF NOT EXISTS %I._localapp_crdt_documents
      (resource text NOT NULL, document_id text NOT NULL, snapshot bytea NOT NULL,
       updated_by text, updated_at text NOT NULL, PRIMARY KEY(resource,document_id))', app_schema);
    EXECUTE format('ALTER TABLE %I._localapp_crdt_documents OWNER TO %I', app_schema, app_schema || '_owner');
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO localapp_platform', app_schema);
    EXECUTE format('GRANT SELECT,INSERT,UPDATE ON %I._localapp_crdt_documents TO localapp_platform', app_schema);
  END LOOP;
END $$;
COMMIT;
