\set ON_ERROR_STOP on
BEGIN;
CREATE TABLE IF NOT EXISTS localapp_app_registry.previews (
  schema_name name PRIMARY KEY REFERENCES localapp_app_registry.applications(schema_name),
  expires_at timestamptz NOT NULL
);
REVOKE ALL ON localapp_app_registry.previews FROM PUBLIC;
GRANT SELECT ON localapp_app_registry.previews TO localapp_platform;

CREATE OR REPLACE FUNCTION localapp_app_registry.provision_preview(
  app_owner text, application text, password_verifier text, identity_key text
) RETURNS name LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE target name;
BEGIN
  IF app_owner !~ '^preview[a-f0-9]{32}$' THEN
    RAISE EXCEPTION 'Invalid preview owner';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('localapp-preview:'||app_owner,0));
  IF EXISTS (SELECT 1 FROM localapp_app_registry.applications WHERE owner_id=app_owner AND app_name=application) THEN
    RAISE EXCEPTION 'Preview identity already exists';
  END IF;
  target := localapp_app_registry.provision_application(app_owner,application,password_verifier,identity_key);
  INSERT INTO localapp_app_registry.previews VALUES (target,statement_timestamp()+interval '1 hour');
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='localapp_preview_copy') THEN
    EXECUTE format('GRANT %I TO localapp_preview_copy WITH INHERIT TRUE, SET FALSE',target||'_owner');
  END IF;
  RETURN target;
END $$;

CREATE OR REPLACE FUNCTION localapp_app_registry.dispose_preview(app_owner text, application text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE target name;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('localapp-preview:'||app_owner,0));
  SELECT p.schema_name INTO target FROM localapp_app_registry.previews p
  JOIN localapp_app_registry.applications a USING (schema_name)
  WHERE a.owner_id=app_owner AND a.app_name=application;
  IF NOT FOUND THEN RETURN; END IF;

  DELETE FROM localapp_identity.signing_keys WHERE role_name=target||'_run';
  DELETE FROM localapp_app_registry.previews WHERE schema_name=target;
  DELETE FROM localapp_app_registry.applications WHERE schema_name=target;
  EXECUTE format('DROP OWNED BY %I, %I',target||'_run',target||'_owner');
  EXECUTE format('DROP ROLE %I, %I',target||'_run',target||'_owner');
END $$;

DROP FUNCTION IF EXISTS localapp_app_registry.dispose_expired_previews();
CREATE OR REPLACE FUNCTION localapp_app_registry.expired_previews()
RETURNS TABLE (owner_id text, app_name text)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT a.owner_id, a.app_name FROM localapp_app_registry.previews p
  JOIN localapp_app_registry.applications a USING (schema_name)
  WHERE p.expires_at <= statement_timestamp()
  ORDER BY p.expires_at, p.schema_name
  LIMIT 100
$$;

REVOKE ALL ON FUNCTION localapp_app_registry.provision_preview(text,text,text,text), localapp_app_registry.dispose_preview(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION localapp_app_registry.provision_preview(text,text,text,text), localapp_app_registry.dispose_preview(text,text) TO localapp_platform;
REVOKE ALL ON FUNCTION localapp_app_registry.expired_previews() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION localapp_app_registry.expired_previews() TO localapp_platform;
COMMIT;
