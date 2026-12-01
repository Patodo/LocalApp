\set ON_ERROR_STOP on

-- Run as a PostgreSQL administrator against localapp_apps.
-- app_schema is a stable identifier derived from the immutable LocalApp app ID.
-- Provisioning never grants the runtime role membership in the schema owner role.
BEGIN;
SELECT current_database() = 'localapp_apps'
       AND :'app_schema' ~ '^app_[a-z0-9_]{1,48}$' AS valid_target
\gset
\if :valid_target
\else
  DO $$ BEGIN RAISE EXCEPTION 'Expected localapp_apps and a valid app schema identifier'; END $$;
\endif

SELECT :'app_schema' || '_owner' AS owner_role,
       :'app_schema' || '_run' AS runtime_role
\gset

CREATE ROLE :"owner_role" NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE :"runtime_role" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE SCHEMA :"app_schema" AUTHORIZATION :"owner_role";
REVOKE ALL ON SCHEMA :"app_schema" FROM PUBLIC;
GRANT CONNECT ON DATABASE localapp_apps TO :"runtime_role";
GRANT USAGE ON SCHEMA :"app_schema" TO :"runtime_role";
ALTER ROLE :"runtime_role" IN DATABASE localapp_apps SET search_path TO pg_catalog, :"app_schema";

-- Grant table and sequence access explicitly after each migration. This avoids
-- exposing tables that store permission rules or have yet to receive an RLS policy.
ALTER DEFAULT PRIVILEGES FOR ROLE :"owner_role" REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
-- Imports load their own table definitions. A new application passes
-- -v initialize_platform_tables=true after provision-app-template.sql.
\if :{?initialize_platform_tables}
  \if :initialize_platform_tables
    SELECT localapp_app_template.initialize_app_tables(:'app_schema'::name);
  \endif
\endif
COMMIT;
