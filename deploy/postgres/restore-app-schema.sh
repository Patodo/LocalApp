#!/usr/bin/env bash
set -euo pipefail

# Reads a server-generated archive from stdin. The caller must verify its
# provenance and application's current version, and take the app offline.
# Configure the libpq connection through the environment or a service entry.
if [[ $# != 1 || ! $1 =~ ^app_[a-z0-9_]{1,48}$ ]]; then
  echo "Usage: restore-app-schema.sh app_SCHEMA < application.dump" >&2
  exit 2
fi

exec pg_restore --no-password --dbname=localapp_apps --schema="$1" --strict-names \
  --clean --if-exists --exit-on-error --single-transaction
