\set ON_ERROR_STOP on

-- Run as a PostgreSQL administrator against the postgres maintenance database.
CREATE ROLE localapp_platform LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE DATABASE localapp_platform OWNER localapp_platform;
REVOKE ALL ON DATABASE localapp_platform FROM PUBLIC;

CREATE ROLE localapp_apps_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE DATABASE localapp_apps OWNER localapp_apps_owner;
REVOKE ALL ON DATABASE localapp_apps FROM PUBLIC;

\connect localapp_apps
REVOKE ALL ON SCHEMA public FROM PUBLIC;

\connect localapp_platform
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO localapp_platform;
