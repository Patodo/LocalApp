\set ON_ERROR_STOP on
-- Run once as a database administrator against localapp_apps.
BEGIN;
CREATE SCHEMA localapp_crypto;
REVOKE ALL ON SCHEMA localapp_crypto FROM PUBLIC;
CREATE EXTENSION pgcrypto WITH SCHEMA localapp_crypto;
CREATE SCHEMA localapp_identity;
REVOKE ALL ON SCHEMA localapp_identity FROM PUBLIC;

CREATE TABLE localapp_identity.signing_keys (
  role_name name PRIMARY KEY,
  signing_key bytea NOT NULL CHECK (octet_length(signing_key) >= 32)
);
REVOKE ALL ON TABLE localapp_identity.signing_keys FROM PUBLIC;

CREATE FUNCTION localapp_identity.user_id() RETURNS text
LANGUAGE plpgsql SECURITY DEFINER STABLE
SET search_path = pg_catalog
AS $function$
DECLARE
  signed_context text := current_setting('localapp.identity', true);
  signature text := current_setting('localapp.identity_signature', true);
  secret bytea;
  claims jsonb;
BEGIN
  IF signed_context IS NULL OR signature IS NULL THEN RETURN NULL; END IF;
  SELECT signing_key INTO secret FROM localapp_identity.signing_keys WHERE role_name = session_user;
  IF secret IS NULL OR signature <> encode(
    localapp_crypto.hmac(convert_to(signed_context, 'UTF8'), secret, 'sha256'), 'hex'
  ) THEN RETURN NULL; END IF;

  claims := signed_context::jsonb;
  IF claims->>'role' IS DISTINCT FROM session_user::text
     OR claims->>'transaction' IS DISTINCT FROM pg_current_xact_id_if_assigned()::text
     OR COALESCE((claims->>'expires')::bigint, 0) < extract(epoch FROM statement_timestamp()) THEN
    RETURN NULL;
  END IF;
  RETURN claims->>'user';
END
$function$;
REVOKE ALL ON FUNCTION localapp_identity.user_id() FROM PUBLIC;
COMMIT;
