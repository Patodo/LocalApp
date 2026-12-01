#!/usr/bin/env bash
set -euo pipefail

# Uses the standard libpq connection environment or a configured PGSERVICE.
# The caller should send stdout to a private file and only keep it on success.
if [[ $# != 1 || ! $1 =~ ^app_[a-z0-9_]{1,48}$ ]]; then
  echo "Usage: dump-app-schema.sh app_SCHEMA > application.dump" >&2
  exit 2
fi

# pg_dump uses one consistent snapshot. The role must be able to read every
# row, including tables protected by RLS. The application runtime role is not
# suitable. Preserve ownership and privileges for same-cluster recovery.
exec pg_dump --no-password --dbname=localapp_apps --schema="$1" --strict-names --format=custom
