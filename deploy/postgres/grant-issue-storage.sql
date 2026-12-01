\set ON_ERROR_STOP on
BEGIN;
DO $$
DECLARE
  item record;
  identity_sequence regclass;
BEGIN
  IF current_database() <> 'localapp_apps' THEN
    RAISE EXCEPTION 'Run this script in localapp_apps';
  END IF;
  GRANT CONNECT ON DATABASE localapp_apps TO localapp_platform;
  FOR item IN
    SELECT n.nspname AS schema_name, c.relname AS table_name
    FROM pg_namespace n JOIN pg_class c ON c.relnamespace = n.oid
    WHERE n.nspname ~ '^app_[a-z0-9_]{1,48}$'
      AND pg_get_userbyid(n.nspowner) = n.nspname || '_owner'
      AND c.relname IN ('_issue_saved_views', '_issues', '_issue_comments', '_issue_mentions', '_issue_attachments', '_issue_events', '_issue_revisions', '_issue_label_links',
        '_issue_assignees', '_issue_subscriptions', '_issue_reactions', '_issue_dependencies', '_issue_sub_issues', '_issue_duplicates', '_issue_cross_references', '_issue_labels', '_issue_milestones') AND c.relkind = 'r'
  LOOP
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO localapp_platform', item.schema_name);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I.%I TO localapp_platform', item.schema_name, item.table_name);
    IF item.table_name IN ('_issue_saved_views', '_issues', '_issue_comments', '_issue_events', '_issue_revisions', '_issue_cross_references', '_issue_milestones') THEN
      identity_sequence := pg_get_serial_sequence(format('%I.%I', item.schema_name, item.table_name), 'id')::regclass;
      IF identity_sequence IS NULL THEN
        RAISE EXCEPTION 'Missing identity sequence for %.%', item.schema_name, item.table_name;
      END IF;
      EXECUTE format('GRANT USAGE ON SEQUENCE %s TO localapp_platform', identity_sequence);
    END IF;
  END LOOP;
END $$;
COMMIT;
