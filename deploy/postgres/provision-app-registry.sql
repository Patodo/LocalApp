\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
  IF current_database() <> 'localapp_apps' THEN RAISE EXCEPTION 'Run this script in localapp_apps'; END IF;
END $$;
CREATE SCHEMA IF NOT EXISTS localapp_app_registry;
REVOKE ALL ON SCHEMA localapp_app_registry FROM PUBLIC;
GRANT USAGE ON SCHEMA localapp_app_registry TO localapp_platform;
CREATE TABLE IF NOT EXISTS localapp_app_registry.applications (
  owner_id text NOT NULL, app_name text NOT NULL, schema_name name NOT NULL UNIQUE,
  key_fingerprint text NOT NULL, PRIMARY KEY(owner_id,app_name)
);
REVOKE ALL ON localapp_app_registry.applications FROM PUBLIC;
GRANT SELECT ON localapp_app_registry.applications TO localapp_platform;

CREATE OR REPLACE FUNCTION localapp_app_registry.provision_application(
  app_owner text, application text, password_verifier text, identity_key text
) RETURNS name LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  target name;
  owner_role name;
  runtime_role name;
  fingerprint text;
  recorded localapp_app_registry.applications%ROWTYPE;
BEGIN
  IF app_owner IS NULL OR app_owner !~ '^[A-Za-z0-9_-]{1,80}$' OR
     application IS NULL OR application !~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$' OR
     identity_key IS NULL OR identity_key !~ '^[a-f0-9]{64}$' OR
     password_verifier IS NULL OR password_verifier !~ '^SCRAM-SHA-256\$4096:[A-Za-z0-9+/]{22}==\$[A-Za-z0-9+/]{43}=:[A-Za-z0-9+/]{43}=$' THEN
    RAISE EXCEPTION 'Invalid application provisioning input';
  END IF;
  target := 'app_' || left(encode(sha256(convert_to(app_owner||'/'||application,'UTF8')),'hex'),32);
  owner_role := target || '_owner';
  runtime_role := target || '_run';
  fingerprint := encode(sha256(decode(identity_key,'hex')),'hex');
  PERFORM pg_advisory_xact_lock(hashtextextended('app-provision:'||target,0));
  SELECT * INTO recorded FROM localapp_app_registry.applications
    WHERE owner_id=app_owner AND app_name=application;
  IF FOUND THEN
    IF recorded.schema_name <> target OR recorded.key_fingerprint <> fingerprint THEN
      RAISE EXCEPTION 'Application provisioning key does not match';
    END IF;
    RETURN target;
  END IF;

  EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS',owner_role);
  EXECUTE format('CREATE ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L',
    runtime_role,password_verifier);
  EXECUTE format('CREATE SCHEMA %I AUTHORIZATION %I',target,owner_role);
  EXECUTE format('REVOKE ALL ON SCHEMA %I FROM PUBLIC',target);
  EXECUTE format('GRANT CONNECT ON DATABASE localapp_apps TO %I',runtime_role);
  EXECUTE format('GRANT USAGE ON SCHEMA %I TO %I',target,runtime_role);
  EXECUTE format('ALTER ROLE %I IN DATABASE localapp_apps SET search_path TO pg_catalog,%I',runtime_role,target);
  EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC',owner_role);
  PERFORM localapp_app_template.initialize_app_tables(target);
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='localapp_app_backup') THEN
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO localapp_app_backup',target);
    EXECUTE format('GRANT SELECT ON ALL TABLES IN SCHEMA %I TO localapp_app_backup',target);
    EXECUTE format('GRANT SELECT ON ALL SEQUENCES IN SCHEMA %I TO localapp_app_backup',target);
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA %I GRANT SELECT ON TABLES TO localapp_app_backup',owner_role,target);
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA %I GRANT SELECT ON SEQUENCES TO localapp_app_backup',owner_role,target);
  END IF;
  EXECUTE format('GRANT USAGE ON SCHEMA localapp_identity TO %I',runtime_role);
  EXECUTE format('GRANT EXECUTE ON FUNCTION localapp_identity.user_id() TO %I',runtime_role);
  EXECUTE format('GRANT EXECUTE ON FUNCTION localapp_identity.record_collaboration(text,text) TO %I',runtime_role);
  INSERT INTO localapp_identity.signing_keys(role_name,signing_key) VALUES (runtime_role,decode(identity_key,'hex'));
  INSERT INTO localapp_app_registry.applications(owner_id,app_name,schema_name,key_fingerprint)
    VALUES (app_owner,application,target,fingerprint);
  RETURN target;
END $$;
REVOKE ALL ON FUNCTION localapp_app_registry.provision_application(text,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION localapp_app_registry.provision_application(text,text,text,text) TO localapp_platform;
COMMIT;
