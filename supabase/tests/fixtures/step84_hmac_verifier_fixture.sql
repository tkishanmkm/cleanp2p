CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
CREATE SCHEMA IF NOT EXISTS auth;
CREATE SCHEMA IF NOT EXISTS internal;
CREATE SCHEMA IF NOT EXISTS vault;
DO $roles$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
END; $roles$;
CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT current_setting('request.jwt.claim.role', true) $$;
CREATE TABLE vault.secrets(id uuid PRIMARY KEY, name text NOT NULL UNIQUE);
CREATE TABLE vault.decrypted_secrets(id uuid PRIMARY KEY, decrypted_secret text NOT NULL);
CREATE TABLE internal.deposit_confirmation_worker_auth(singleton boolean PRIMARY KEY CHECK(singleton), token_hash bytea NOT NULL, vault_secret_id uuid NOT NULL, is_active boolean NOT NULL DEFAULT true);
CREATE TABLE internal.deposit_confirmation_worker_requests(request_id uuid PRIMARY KEY, requested_at timestamptz NOT NULL, consumed_at timestamptz NOT NULL DEFAULT clock_timestamp());
INSERT INTO vault.secrets(id,name) VALUES ('00000000-0000-0000-0000-000000000084','wayones_deposit_confirmation_worker_token');
INSERT INTO vault.decrypted_secrets(id,decrypted_secret) VALUES ('00000000-0000-0000-0000-000000000084','step83-local-fixture-key-32-bytes-minimum');
INSERT INTO internal.deposit_confirmation_worker_auth(singleton,token_hash,vault_secret_id,is_active)
VALUES (true, extensions.digest(convert_to('step83-local-fixture-key-32-bytes-minimum','UTF8'),'sha256'), '00000000-0000-0000-0000-000000000084', true);

