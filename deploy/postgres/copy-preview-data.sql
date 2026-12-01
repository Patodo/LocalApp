\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='localapp_preview_copy') THEN
    CREATE ROLE localapp_preview_copy NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION BYPASSRLS;
  END IF;
END $$;
GRANT localapp_app_backup TO localapp_preview_copy WITH INHERIT TRUE, SET FALSE;
GRANT SET ON PARAMETER session_replication_role TO localapp_preview_copy;
GRANT USAGE ON SCHEMA localapp_app_registry TO localapp_preview_copy;
GRANT SELECT ON localapp_app_registry.applications, localapp_app_registry.previews TO localapp_preview_copy;
DROP FUNCTION IF EXISTS localapp_app_registry.copy_preview_data(text,text,text);
CREATE OR REPLACE FUNCTION localapp_app_registry.copy_preview_data(
  source name, preview_owner text, application text
) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog SET session_replication_role=replica AS $$
DECLARE
  target name;
  relation record;
  sequences record;
  source_columns jsonb;
  target_columns jsonb;
  columns text;
  next_value bigint;
  copied integer := 0;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('localapp-preview:'||preview_owner,0));
  SELECT a.schema_name INTO target
  FROM localapp_app_registry.applications a JOIN localapp_app_registry.previews p USING (schema_name)
  WHERE a.owner_id=preview_owner AND a.app_name=application AND p.expires_at>statement_timestamp();
  IF source IS NULL OR source::text !~ '^app_[a-z0-9_]{1,48}$'
    OR target IS NULL OR source=target OR NOT EXISTS (
      SELECT 1 FROM pg_namespace n WHERE n.nspname=source
      AND pg_get_userbyid(n.nspowner)=source||'_owner'
    ) OR EXISTS (
      SELECT 1 FROM localapp_app_registry.previews WHERE schema_name=source
    ) THEN
    RAISE EXCEPTION 'Expected a production application and its active preview';
  END IF;

  FOR relation IN
    SELECT c.relname, c.oid, (c.relnamespace=to_regnamespace(target::text)) AS is_target
    FROM pg_class c WHERE c.relnamespace IN (to_regnamespace(source::text),to_regnamespace(target::text))
      AND c.relkind IN ('r','p') AND left(c.relname,1)<>'_'
    ORDER BY c.relname,is_target
  LOOP
    IF EXISTS (SELECT 1 FROM pg_inherits WHERE inhrelid=relation.oid OR inhparent=relation.oid) THEN
      RAISE EXCEPTION 'Preview copy does not support partitioned or inherited tables';
    END IF;
    IF relation.is_target THEN
      EXECUTE format('LOCK TABLE ONLY %I.%I IN ACCESS EXCLUSIVE MODE',target,relation.relname);
    ELSE
      EXECUTE format('LOCK TABLE ONLY %I.%I IN ACCESS SHARE MODE',source,relation.relname);
    END IF;
  END LOOP;

  FOR relation IN
    SELECT prod.relname,prod.oid AS source_oid,test.oid AS target_oid
    FROM (SELECT oid,relname FROM pg_class WHERE relnamespace=to_regnamespace(source::text)
      AND relkind IN ('r','p') AND left(relname,1)<>'_') prod
    FULL JOIN (SELECT oid,relname FROM pg_class WHERE relnamespace=to_regnamespace(target::text)
      AND relkind IN ('r','p') AND left(relname,1)<>'_') test USING (relname)
    ORDER BY coalesce(prod.relname,test.relname)
  LOOP
    IF relation.source_oid IS NULL OR relation.target_oid IS NULL THEN
      RAISE EXCEPTION 'Preview and production have different application tables';
    END IF;
    SELECT jsonb_agg(jsonb_build_array(attname,atttypid,atttypmod,attgenerated) ORDER BY attname)
      INTO source_columns FROM pg_attribute WHERE attrelid=relation.source_oid AND attnum>0 AND NOT attisdropped;
    SELECT jsonb_agg(jsonb_build_array(attname,atttypid,atttypmod,attgenerated) ORDER BY attname),
      string_agg(format('%I',attname),',' ORDER BY attname) FILTER (WHERE attgenerated='')
      INTO target_columns,columns FROM pg_attribute WHERE attrelid=relation.target_oid AND attnum>0 AND NOT attisdropped;
    IF columns IS NULL OR source_columns IS DISTINCT FROM target_columns THEN
      RAISE EXCEPTION 'Preview table structure differs from production';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid=relation.target_oid AND tgenabled IN ('A','R')) THEN
      RAISE EXCEPTION 'Preview table includes a trigger configured to run during data copy';
    END IF;
    EXECUTE format('DELETE FROM %I.%I',target,relation.relname);
    EXECUTE format('INSERT INTO %I.%I (%s) OVERRIDING SYSTEM VALUE SELECT %s FROM %I.%I',
      target,relation.relname,columns,columns,source,relation.relname);
    FOR sequences IN
      SELECT pg_get_serial_sequence(format('%I.%I',source,relation.relname),a.attname) AS source_sequence,
        pg_get_serial_sequence(format('%I.%I',target,relation.relname),a.attname) AS target_sequence
      FROM pg_attribute a WHERE a.attrelid=relation.target_oid AND a.attnum>0 AND NOT a.attisdropped
    LOOP
      IF sequences.source_sequence IS NULL AND sequences.target_sequence IS NULL THEN CONTINUE; END IF;
      IF sequences.source_sequence IS NULL OR sequences.target_sequence IS NULL THEN
        RAISE EXCEPTION 'Preview and production ID sequences differ';
      END IF;
      EXECUTE format('SELECT s.last_value + CASE WHEN s.is_called THEN q.seqincrement ELSE 0 END
        FROM %s s CROSS JOIN pg_sequence q WHERE q.seqrelid=$1::regclass',sequences.source_sequence::regclass)
        INTO STRICT next_value USING sequences.source_sequence;
      EXECUTE format('ALTER SEQUENCE %s RESTART WITH %s',sequences.target_sequence::regclass,next_value);
    END LOOP;
    copied := copied + 1;
  END LOOP;
  RETURN copied;
END $$;
REVOKE ALL ON FUNCTION localapp_app_registry.copy_preview_data(name,text,text) FROM PUBLIC;
ALTER FUNCTION localapp_app_registry.copy_preview_data(name,text,text) OWNER TO localapp_preview_copy;
GRANT EXECUTE ON FUNCTION localapp_app_registry.copy_preview_data(name,text,text) TO localapp_platform;
COMMIT;
