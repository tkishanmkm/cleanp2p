-- Minimal disposable schema for Step 82 lease-fenced deposit credit rehearsal.
-- Run only in a new local PostgreSQL database; never against production/staging.
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;

CREATE SCHEMA auth;
CREATE OR REPLACE FUNCTION auth.role()
RETURNS text
LANGUAGE sql
STABLE
AS $$
  SELECT current_setting('request.jwt.claim.role', true);
$$;

CREATE TABLE public.user_deposit_addresses (
  user_id uuid NOT NULL,
  network text NOT NULL,
  address text NOT NULL
);

CREATE TABLE public.wallets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  chain text NOT NULL,
  address text NOT NULL,
  funding_status text
);

CREATE TABLE public.wallet_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  asset_symbol text NOT NULL,
  balance numeric NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (user_id, asset_symbol)
);

CREATE TABLE public.deposits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  chain text NOT NULL,
  token_symbol text NOT NULL,
  tx_hash text NOT NULL,
  amount numeric NOT NULL,
  from_address text,
  to_address text NOT NULL,
  status text NOT NULL,
  block_number bigint,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  asset text NOT NULL,
  output_index integer NOT NULL DEFAULT 0,
  block_hash text
);

CREATE TABLE public.onchain_deposits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  tx_hash text NOT NULL,
  network text NOT NULL,
  address text NOT NULL,
  amount numeric NOT NULL,
  asset_symbol text NOT NULL,
  confirmations integer NOT NULL DEFAULT 0,
  required_confirmations integer NOT NULL DEFAULT 12,
  status text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  to_address text,
  asset text,
  asset_code text,
  network_code text,
  output_index integer NOT NULL DEFAULT 0,
  confirmation_worker_id text,
  confirmation_lease_expires_at timestamptz,
  block_number bigint,
  block_hash text
);

CREATE TABLE public.ledger_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  crypto text NOT NULL,
  amount numeric NOT NULL,
  type text NOT NULL,
  reference_id text NOT NULL,
  balance_after numeric NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  asset text NOT NULL,
  chain text NOT NULL,
  status text NOT NULL
);
