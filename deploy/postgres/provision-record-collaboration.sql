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
    SELECT nspname FROM pg_namespace
    WHERE nspname ~ '^app_[a-z0-9_]{1,48}$'
      AND pg_get_userbyid(nspowner) = nspname || '_owner'
  LOOP
    EXECUTE format('CREATE TABLE IF NOT EXISTS %I._localapp_record_revisions (
      app_owner text NOT NULL, app_name text NOT NULL, resource text NOT NULL, record_id text NOT NULL,
      revision bigint NOT NULL DEFAULT 0, updated_by text, updated_at text NOT NULL,
      PRIMARY KEY (app_owner,app_name,resource,record_id))', app_schema);
    EXECUTE format('CREATE TABLE IF NOT EXISTS %I._localapp_operation_log (
      id text PRIMARY KEY, app_owner text NOT NULL, app_name text NOT NULL, resource text NOT NULL, record_id text NOT NULL,
      actor_id text, operation_id text NOT NULL, operation_kind text, base_revision bigint NOT NULL,
      next_revision bigint NOT NULL, payload_json text NOT NULL, created_at text NOT NULL)', app_schema);
    EXECUTE format('ALTER TABLE %I._localapp_record_revisions OWNER TO %I', app_schema, app_schema || '_owner');
    EXECUTE format('ALTER TABLE %I._localapp_operation_log OWNER TO %I', app_schema, app_schema || '_owner');
  END LOOP;
END $$;

-- The runtime role can execute this function, but only the server can sign
-- a request for this action, record, and database transaction.
CREATE OR REPLACE FUNCTION localapp_identity.record_collaboration(payload text, proof text)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog
AS $$
DECLARE
  secret bytea;
  claims jsonb;
  app_schema text;
  current_revision bigint;
BEGIN
  SELECT signing_key INTO secret FROM localapp_identity.signing_keys WHERE role_name=session_user;
  IF secret IS NULL OR proof IS NULL OR payload IS NULL OR
     proof <> encode(localapp_crypto.hmac(convert_to('record-collaboration:' || payload,'UTF8'),secret,'sha256'),'hex') THEN
    RAISE EXCEPTION 'Invalid record collaboration signature' USING ERRCODE='42501';
  END IF;
  claims := payload::jsonb;
  IF claims->>'role' IS DISTINCT FROM session_user::text OR
     claims->>'transaction' IS DISTINCT FROM pg_current_xact_id_if_assigned()::text OR
     COALESCE((claims->>'expires')::bigint,0) < extract(epoch FROM statement_timestamp()) OR
     session_user::text !~ '^app_[a-z0-9_]{1,48}_run$' THEN
    RAISE EXCEPTION 'Invalid record collaboration transaction' USING ERRCODE='42501';
  END IF;
  app_schema := left(session_user::text,-4);

  PERFORM pg_advisory_xact_lock(hashtextextended(jsonb_build_array(
    'record-collaboration',app_schema,claims->>'owner',claims->>'app',
    claims->>'resource',claims->>'recordId')::text,0));
  EXECUTE format('SELECT revision FROM %I._localapp_record_revisions
    WHERE app_owner=$1 AND app_name=$2 AND resource=$3 AND record_id=$4',app_schema)
    INTO current_revision USING claims->>'owner',claims->>'app',claims->>'resource',claims->>'recordId';
  current_revision := COALESCE(current_revision,0);
  IF claims->>'action' = 'read' THEN RETURN current_revision; END IF;
  IF claims->>'action' IS DISTINCT FROM 'commit' OR
     (claims->>'baseRevision')::bigint IS DISTINCT FROM current_revision THEN
    RAISE EXCEPTION 'Invalid record collaboration revision' USING ERRCODE='42501';
  END IF;
  EXECUTE format('INSERT INTO %I._localapp_record_revisions
    (app_owner,app_name,resource,record_id,revision,updated_by,updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7)
    ON CONFLICT (app_owner,app_name,resource,record_id) DO UPDATE
    SET revision=excluded.revision,updated_by=excluded.updated_by,updated_at=excluded.updated_at',app_schema)
    USING claims->>'owner',claims->>'app',claims->>'resource',claims->>'recordId',
      current_revision+1,claims->>'actor',claims->>'now';
  EXECUTE format('INSERT INTO %I._localapp_operation_log
    (id,app_owner,app_name,resource,record_id,actor_id,operation_id,operation_kind,base_revision,next_revision,payload_json,created_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',app_schema)
    USING claims->>'id',claims->>'owner',claims->>'app',claims->>'resource',claims->>'recordId',claims->>'actor',
      claims->>'operationId',claims->>'operationKind',current_revision,current_revision+1,claims->>'payload',claims->>'now';
  RETURN current_revision+1;
END $$;
REVOKE ALL ON FUNCTION localapp_identity.record_collaboration(text,text) FROM PUBLIC;
DO $$
DECLARE
  runtime name;
BEGIN
  FOR runtime IN SELECT role_name FROM localapp_identity.signing_keys LOOP
    IF runtime::text ~ '^app_[a-z0-9_]{1,48}_run$' THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION localapp_identity.record_collaboration(text,text) TO %I',runtime);
    END IF;
  END LOOP;
END $$;
COMMIT;
