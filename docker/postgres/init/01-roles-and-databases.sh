#!/bin/sh
# Runs once, the first time the Postgres container starts with an empty volume.
#
# - brewops      : owner of the schema; runs migrations and seeds (POSTGRES_USER).
# - brewops_app  : what the API connects as. NOT the table owner and NOT a superuser,
#                  so PostgreSQL Row-Level Security applies to every query it makes.
# - brewops_test : separate database for integration tests.
set -e

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<-EOSQL
  DO \$\$
  BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'brewops_app') THEN
      CREATE ROLE brewops_app LOGIN PASSWORD '${APP_DB_PASSWORD}' NOSUPERUSER NOBYPASSRLS;
    ELSE
      ALTER ROLE brewops_app LOGIN PASSWORD '${APP_DB_PASSWORD}';
    END IF;
  END
  \$\$;

  CREATE DATABASE brewops_test OWNER $POSTGRES_USER;
EOSQL
