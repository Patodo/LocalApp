#!/usr/bin/env bash
# Import a SQLite snapshot tree organized as <owner>/<app>/app.db.
# Configure a PostgreSQL administrator connection through the standard PG*
# variables. Store logs in a private directory because PostgreSQL errors can
# contain source values.
set -euo pipefail
umask 077

source_root=${1:?snapshot root required}
log_dir=${2:?private log directory required}
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
mkdir -p -- "$log_dir"

shopt -s nullglob
databases=("$source_root"/*/*/app.db)
if (( ${#databases[@]} == 0 )); then
  echo "No application snapshots found" >&2
  exit 1
fi

failures=0
for database in "${databases[@]}"; do
  app=${database#"$source_root"/}
  app=${app%/app.db}
  schema=$(python3 -c 'import hashlib,sys; print("app_" + hashlib.sha256(sys.argv[1].encode()).hexdigest()[:32])' "$app")
  log="$log_dir/$schema.log"
  # The converter rolls back every application on error. Reuse the schema
  # only if an earlier failed attempt left it empty and owned by its role.
  if {
    state=$(psql -XAt -v ON_ERROR_STOP=1 -d localapp_apps -v "app_schema=$schema" <<'SQL'
SELECT COALESCE((
  SELECT CASE
    WHEN pg_get_userbyid(nspowner) = nspname || '_owner'
      AND NOT EXISTS (SELECT FROM pg_class WHERE relnamespace = pg_namespace.oid)
      AND NOT EXISTS (SELECT FROM pg_proc WHERE pronamespace = pg_namespace.oid)
    THEN 'empty'
    ELSE 'occupied'
  END
  FROM pg_namespace WHERE nspname = :'app_schema'
), 'absent');
SQL
    ) &&
      case "$state" in
        absent) psql -X -v ON_ERROR_STOP=1 -d localapp_apps -v "app_schema=$schema" -f "$script_dir/provision-app.sql" ;;
        empty) true ;;
        *) echo "Destination schema already contains objects or has a different owner"; false ;;
      esac &&
      {
        printf 'SET ROLE "%s_owner";\n' "$schema"
        python3 "$script_dir/import-sqlite.py" "$database" "$schema"
      } | psql -X -v ON_ERROR_STOP=1 -d localapp_apps
  } >"$log" 2>&1; then
    printf '%s\t%s\n' "$app" "$schema"
  else
    echo "Import failed for $app; see $log" >&2
    failures=$((failures + 1))
  fi
done
((failures == 0))
