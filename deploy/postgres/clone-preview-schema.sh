#!/usr/bin/env bash
set -euo pipefail
umask 077

# Run with an administrator connection to localapp_apps. The dump is read
# from that same instance and restored after switching to the preview owner.
if [[ $# != 2 || ! $1 =~ ^app_[a-f0-9]{32}$ || ! $2 =~ ^app_[a-f0-9]{32}$ || $1 == "$2" ]]; then
  echo "Usage: clone-preview-schema.sh PRODUCTION_SCHEMA PREVIEW_SCHEMA" >&2
  exit 2
fi
source_schema=$1
preview_schema=$2
psql_args=(-Xq --no-password -v ON_ERROR_STOP=1 --dbname=localapp_apps)

approved=$(psql "${psql_args[@]}" -At -v source="$source_schema" -v preview="$preview_schema" <<'SQL'
SELECT EXISTS (
  SELECT 1 FROM pg_namespace n WHERE n.nspname=:'source'
    AND pg_get_userbyid(n.nspowner)=:'source'||'_owner'
    AND NOT EXISTS (SELECT 1 FROM localapp_app_registry.previews WHERE schema_name=n.nspname)
) AND EXISTS (
  SELECT 1 FROM localapp_app_registry.previews
  WHERE schema_name=:'preview' AND expires_at>statement_timestamp()
);
SQL
)
[[ $approved == t ]] || { echo "Source or preview schema is invalid" >&2; exit 1; }

# pg_dump emits an unquoted CREATE SCHEMA for these validated identifiers.
# Remove that declaration because the preview's new schema is created by the
# administrator before the remainder is run as the preview schema owner.
{
  cat <<'SQL'
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';
SELECT pg_advisory_xact_lock(hashtextextended('localapp-preview:'||a.owner_id,0))
FROM localapp_app_registry.previews p JOIN localapp_app_registry.applications a USING (schema_name)
WHERE p.schema_name=:'preview' AND p.expires_at>statement_timestamp()
\gset
SQL
  # With an empty result \gset aborts before touching anything.
  printf 'DROP SCHEMA "%s" CASCADE;\n' "$preview_schema"
  printf 'CREATE SCHEMA "%s" AUTHORIZATION "%s_owner";\n' "$preview_schema" "$preview_schema"
  printf 'GRANT USAGE ON SCHEMA localapp_identity TO "%s_owner";\n' "$preview_schema"
  printf 'GRANT EXECUTE ON FUNCTION localapp_identity.user_id() TO "%s_owner";\n' "$preview_schema"
  printf 'SET LOCAL ROLE "%s_owner";\n' "$preview_schema"
  pg_dump --no-password --dbname=localapp_apps --schema="$source_schema" --strict-names --schema-only --no-owner |
    awk -v source="$source_schema" -v target="$preview_schema" '
      $0 == "CREATE SCHEMA " source ";" { removed++; next }
      { gsub(source, target); print }
      END { if (removed != 1) exit 1 }
    '
  printf 'GRANT USAGE ON SCHEMA "%s" TO "%s_run";\n' "$preview_schema" "$preview_schema"
  printf 'COMMIT;\n'
} | psql "${psql_args[@]}" -v preview="$preview_schema"
