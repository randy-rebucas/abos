#!/bin/sh
# Runs once, when the data volume is first created.
# abos_owner (superuser here) owns the schema and runs migrations.
# abos_app is what the API and worker connect as: no superuser, no BYPASSRLS.
set -e
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<SQL
CREATE ROLE abos_app LOGIN PASSWORD '${ABOS_APP_PASSWORD}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
CREATE DATABASE abos_test OWNER abos_owner;
GRANT CONNECT ON DATABASE abos TO abos_app;
GRANT CONNECT ON DATABASE abos_test TO abos_app;
SQL
