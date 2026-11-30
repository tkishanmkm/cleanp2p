-- Dedicated observation-only revalidation for already-confirmed deposit sweeps.
-- This queue never changes sweep status, deposit credit state, or UTXO reservations.
BEGIN;

DO $dependencies$
BEGIN
  IF pg_catalog.to_regclass('public.sweep_operations') IS NULL
     OR pg_catalog.to_regclass('public.utxo_sweep_finality_proofs') IS NULL
     OR pg_catalog.to_regprocedure(
       'public.record_utxo_sweep_finality_proof(uuid,text,text,text,bigint,bigint,bigint,text,text)'
     ) IS NULL THEN
    RAISE EXCEPTION
      'Apply the sweep and UTXO finality-proof migrations before the confirmed-sweep monitor';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'sweep_operations'
      AND column_name = 'sweep_tx_hash'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'sweep_operations'
      AND column_name = 'status'
  ) THEN
    RAISE EXCEPTION 'Canonical sweep transaction identity columns are missing';
  END IF;

  -- Never seed an already-confirmed EVM/TRON sweep from its first later poll:
  -- its original inclusion baseline must be captured by the live worker before
  -- confirmation. Existing UTXO sweeps must have their persisted first proof.
  IF EXISTS (
    SELECT 1
    FROM public.sweep_operations AS s
    WHERE s.status = 'CONFIRMED'
      AND pg_catalog.upper(s.network) IN (
        'ERC20', 'ETH', 'ETHEREUM', 'BEP20', 'BSC', 'BINANCE', 'TRC20', 'TRON'
      )
  ) THEN
    RAISE EXCEPTION 'Existing confirmed EVM/TRON sweeps require verified original block baselines before enabling the monitor';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.sweep_operations AS s
    WHERE s.status = 'CONFIRMED'
      AND pg_catalog.upper(s.network) IN ('BTC', 'LTC')
      AND NOT EXISTS (
        SELECT 1
        FROM public.utxo_sweep_finality_proofs AS proof
        WHERE proof.sweep_id = s.id
          AND proof.network = pg_catalog.upper(s.network)
          AND proof.tx_hash = pg_catalog.lower(s.sweep_tx_hash)
      )
  ) THEN
    RAISE EXCEPTION 'Existing confirmed BTC/LTC sweeps require matching persisted two-source finality proofs';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.sweep_operations AS s
    WHERE s.status = 'CONFIRMED'
      AND pg_catalog.upper(s.network) NOT IN (
        'ERC20', 'ETH', 'ETHEREUM', 'BEP20', 'BSC', 'BINANCE',
        'TRC20', 'TRON', 'BTC', 'LTC'
      )
  ) THEN
    RAISE EXCEPTION 'Existing confirmed sweep uses a network unsupported by the finality monitor';
  END IF;
END;
$dependencies$;

CREATE TABLE IF NOT EXISTS public.confirmed_sweep_finality_monitor (
  sweep_id UUID PRIMARY KEY REFERENCES public.sweep_operations(id) ON DELETE RESTRICT,
  network TEXT NOT NULL CHECK (network IN (
    'ERC20', 'ETH', 'ETHEREUM', 'BEP20', 'BSC', 'BINANCE',
    'TRC20', 'TRON', 'BTC', 'LTC'
  )),
  tx_hash TEXT NOT NULL,
  baseline_block_hash TEXT,
  baseline_block_number BIGINT,
  baseline_execution_status TEXT,
  worker_id TEXT,
  lease_expires_at TIMESTAMPTZ,
  next_check_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  last_checked_at TIMESTAMPTZ,
  last_observation_status TEXT NOT NULL DEFAULT 'NOT_CHECKED'
    CHECK (last_observation_status IN ('NOT_CHECKED', 'CANONICAL', 'SUSPECTED_REORG', 'INCONCLUSIVE')),
  last_block_hash TEXT,
  last_block_number BIGINT,
  last_confirmations INTEGER,
  last_execution_status TEXT,
  last_reason_code TEXT,
  last_error TEXT,
  occurrence_count BIGINT NOT NULL DEFAULT 0 CHECK (occurrence_count >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CHECK (
    (network IN ('ERC20', 'ETH', 'ETHEREUM', 'BEP20', 'BSC', 'BINANCE') AND tx_hash ~ '^0x[0-9a-f]{64}$')
    OR (network IN ('TRC20', 'TRON', 'BTC', 'LTC') AND tx_hash ~ '^[0-9a-f]{64}$')
  ),
  CHECK (
    (baseline_block_hash IS NULL AND baseline_block_number IS NULL AND baseline_execution_status IS NULL)
    OR (baseline_block_hash IS NOT NULL AND baseline_block_number IS NOT NULL AND baseline_execution_status IS NOT NULL)
  ),
  CHECK (baseline_block_number IS NULL OR baseline_block_number >= 0),
  CHECK (last_block_number IS NULL OR last_block_number >= 0),
  CHECK (last_confirmations IS NULL OR last_confirmations >= 0),
  CHECK (lease_expires_at IS NULL OR worker_id IS NOT NULL),
  CHECK (
    baseline_block_hash IS NULL
    OR baseline_block_hash ~* '^(0x)?[0-9a-f]{64}$'
  ),
  CHECK (
    last_block_hash IS NULL
    OR last_block_hash ~* '^(0x)?[0-9a-f]{64}$'
  )
);

CREATE INDEX IF NOT EXISTS idx_confirmed_sweep_finality_monitor_due
  ON public.confirmed_sweep_finality_monitor (next_check_at, sweep_id);

CREATE INDEX IF NOT EXISTS idx_confirmed_sweep_finality_monitor_lease
  ON public.confirmed_sweep_finality_monitor (lease_expires_at)
  WHERE lease_expires_at IS NOT NULL;

ALTER TABLE public.confirmed_sweep_finality_monitor ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE public.confirmed_sweep_finality_monitor
  FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin;

CREATE TABLE IF NOT EXISTS public.confirmed_sweep_finality_incidents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sweep_id UUID NOT NULL REFERENCES public.sweep_operations(id) ON DELETE RESTRICT,
  network TEXT NOT NULL,
  tx_hash TEXT NOT NULL,
  incident_type TEXT NOT NULL CHECK (incident_type IN (
    'FINALITY_REGRESSION',
    'EXECUTION_STATUS_CHANGED',
    'TRANSACTION_IDENTITY_MISMATCH',
    'BLOCK_IDENTITY_MISMATCH',
    'SOURCE_CANONICALITY_MISMATCH'
  )),
  status TEXT NOT NULL DEFAULT 'OPEN'
    CHECK (status IN ('OPEN', 'ACKNOWLEDGED', 'RESOLVED')),
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  occurrence_count BIGINT NOT NULL DEFAULT 1 CHECK (occurrence_count >= 1),
  baseline_block_hash TEXT,
  baseline_block_number BIGINT,
  baseline_execution_status TEXT,
  observed_block_hash TEXT,
  observed_block_number BIGINT,
  observed_execution_status TEXT,
  observed_confirmations INTEGER,
  reason_code TEXT NOT NULL,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CHECK (pg_catalog.length(tx_hash) BETWEEN 64 AND 66),
  CHECK (baseline_block_number IS NULL OR baseline_block_number >= 0),
  CHECK (observed_block_number IS NULL OR observed_block_number >= 0),
  CHECK (observed_confirmations IS NULL OR observed_confirmations >= 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_confirmed_sweep_finality_open_incident
  ON public.confirmed_sweep_finality_incidents (sweep_id, incident_type)
  WHERE status = 'OPEN';

CREATE INDEX IF NOT EXISTS idx_confirmed_sweep_finality_incidents_open
  ON public.confirmed_sweep_finality_incidents (status, last_seen_at DESC);

ALTER TABLE public.confirmed_sweep_finality_incidents ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE public.confirmed_sweep_finality_incidents
  FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin;

CREATE OR REPLACE FUNCTION public.require_evm_tron_sweep_finality_baseline_before_confirmation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_network TEXT := pg_catalog.upper(pg_catalog.btrim(coalesce(NEW.network, '')));
  v_tx_hash TEXT := pg_catalog.lower(pg_catalog.btrim(coalesce(NEW.sweep_tx_hash, '')));
BEGIN
  IF NEW.status <> 'CONFIRMED'
     OR v_network NOT IN (
       'ERC20', 'ETH', 'ETHEREUM', 'BEP20', 'BSC', 'BINANCE', 'TRC20', 'TRON'
     ) THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.status IS NOT DISTINCT FROM NEW.status THEN
    RETURN NEW;
  END IF;

  IF v_tx_hash = '' OR NOT EXISTS (
    SELECT 1
    FROM public.confirmed_sweep_finality_monitor AS monitor
    WHERE monitor.sweep_id = NEW.id
      AND monitor.network = v_network
      AND monitor.tx_hash = v_tx_hash
      AND monitor.baseline_block_hash IS NOT NULL
      AND monitor.baseline_block_number IS NOT NULL
      AND monitor.baseline_execution_status = 'SUCCESS'
  ) THEN
    RAISE EXCEPTION 'EVM/TRON sweep cannot be confirmed without its original persisted canonical block baseline'
      USING ERRCODE = '55000';
  END IF;

  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_require_evm_tron_sweep_baseline
  ON public.sweep_operations;
CREATE TRIGGER trg_require_evm_tron_sweep_baseline
BEFORE INSERT OR UPDATE OF status ON public.sweep_operations
FOR EACH ROW
EXECUTE FUNCTION public.require_evm_tron_sweep_finality_baseline_before_confirmation();

REVOKE ALL ON FUNCTION public.require_evm_tron_sweep_finality_baseline_before_confirmation()
  FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin;
GRANT EXECUTE ON FUNCTION public.require_evm_tron_sweep_finality_baseline_before_confirmation()
  TO postgres;

CREATE OR REPLACE FUNCTION public.enqueue_confirmed_sweep_finality_monitor()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_network TEXT := pg_catalog.upper(pg_catalog.btrim(coalesce(NEW.network, '')));
  v_tx_hash TEXT := pg_catalog.lower(pg_catalog.btrim(coalesce(NEW.sweep_tx_hash, '')));
  v_baseline_hash TEXT;
  v_baseline_height BIGINT;
  v_baseline_status TEXT;
BEGIN
  IF NEW.status <> 'CONFIRMED' THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.status IS NOT DISTINCT FROM NEW.status THEN
      RETURN NEW;
    END IF;
  END IF;

  IF v_tx_hash = '' THEN
    RAISE EXCEPTION 'Confirmed sweep requires a deterministic transaction hash'
      USING ERRCODE = '23514';
  END IF;

  IF v_network NOT IN (
    'ERC20', 'ETH', 'ETHEREUM', 'BEP20', 'BSC', 'BINANCE',
    'TRC20', 'TRON', 'BTC', 'LTC'
  ) THEN
    RAISE EXCEPTION 'Confirmed sweep network is not supported by the finality monitor: %', v_network
      USING ERRCODE = '23514';
  END IF;

  -- UTXO sweeps already have a two-source proof before confirmation. Preserve
  -- that original block as the monitor baseline instead of trusting a later read.
  IF v_network IN ('BTC', 'LTC') THEN
    SELECT proof.block_hash, proof.block_height, 'CONFIRMED'
      INTO v_baseline_hash, v_baseline_height, v_baseline_status
    FROM public.utxo_sweep_finality_proofs AS proof
    WHERE proof.sweep_id = NEW.id
      AND proof.network = v_network
      AND proof.tx_hash = v_tx_hash;
  END IF;

  INSERT INTO public.confirmed_sweep_finality_monitor (
    sweep_id, network, tx_hash,
    baseline_block_hash, baseline_block_number, baseline_execution_status,
    next_check_at, updated_at
  ) VALUES (
    NEW.id, v_network, v_tx_hash,
    v_baseline_hash, v_baseline_height, v_baseline_status,
    pg_catalog.clock_timestamp(), pg_catalog.clock_timestamp()
  )
  ON CONFLICT (sweep_id) DO UPDATE
  SET network = EXCLUDED.network,
      tx_hash = EXCLUDED.tx_hash,
      baseline_block_hash = CASE
        WHEN public.confirmed_sweep_finality_monitor.tx_hash = EXCLUDED.tx_hash
          THEN coalesce(public.confirmed_sweep_finality_monitor.baseline_block_hash, EXCLUDED.baseline_block_hash)
        ELSE EXCLUDED.baseline_block_hash
      END,
      baseline_block_number = CASE
        WHEN public.confirmed_sweep_finality_monitor.tx_hash = EXCLUDED.tx_hash
          THEN coalesce(public.confirmed_sweep_finality_monitor.baseline_block_number, EXCLUDED.baseline_block_number)
        ELSE EXCLUDED.baseline_block_number
      END,
      baseline_execution_status = CASE
        WHEN public.confirmed_sweep_finality_monitor.tx_hash = EXCLUDED.tx_hash
          THEN coalesce(public.confirmed_sweep_finality_monitor.baseline_execution_status, EXCLUDED.baseline_execution_status)
        ELSE EXCLUDED.baseline_execution_status
      END,
      worker_id = NULL,
      lease_expires_at = NULL,
      next_check_at = pg_catalog.clock_timestamp(),
      updated_at = pg_catalog.clock_timestamp();

  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_enqueue_confirmed_sweep_finality_monitor
  ON public.sweep_operations;
CREATE TRIGGER trg_enqueue_confirmed_sweep_finality_monitor
AFTER INSERT OR UPDATE OF status ON public.sweep_operations
FOR EACH ROW
WHEN (NEW.status = 'CONFIRMED')
EXECUTE FUNCTION public.enqueue_confirmed_sweep_finality_monitor();

-- Seed already-confirmed sweeps. BTC/LTC use their original persisted finality proof.
INSERT INTO public.confirmed_sweep_finality_monitor (
  sweep_id, network, tx_hash,
  baseline_block_hash, baseline_block_number, baseline_execution_status
)
SELECT
  s.id,
  pg_catalog.upper(s.network),
  pg_catalog.lower(s.sweep_tx_hash),
  proof.block_hash,
  proof.block_height,
  CASE WHEN proof.sweep_id IS NOT NULL THEN 'CONFIRMED' ELSE NULL END
FROM public.sweep_operations AS s
LEFT JOIN public.utxo_sweep_finality_proofs AS proof
  ON proof.sweep_id = s.id
 AND proof.network = pg_catalog.upper(s.network)
 AND proof.tx_hash = pg_catalog.lower(s.sweep_tx_hash)
WHERE s.status = 'CONFIRMED'
  AND nullif(pg_catalog.btrim(coalesce(s.sweep_tx_hash, '')), '') IS NOT NULL
ON CONFLICT (sweep_id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.claim_confirmed_sweep_finality_check(
  p_worker_id TEXT,
  p_lease_seconds INTEGER DEFAULT 120
)
RETURNS TABLE (
  sweep_id UUID,
  network TEXT,
  tx_hash TEXT,
  baseline_block_hash TEXT,
  baseline_block_number BIGINT,
  baseline_execution_status TEXT,
  deposit_address TEXT,
  amount_swept NUMERIC
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_sweep_id UUID;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required to claim confirmed sweep observations'
      USING ERRCODE = '42501';
  END IF;

  IF p_worker_id IS NULL
     OR pg_catalog.btrim(p_worker_id) = ''
     OR pg_catalog.length(p_worker_id) > 128
     OR p_lease_seconds IS NULL
     OR p_lease_seconds < 30
     OR p_lease_seconds > 600 THEN
    RAISE EXCEPTION 'Invalid confirmed sweep monitor lease request'
      USING ERRCODE = '22023';
  END IF;

  SELECT q.sweep_id
    INTO v_sweep_id
  FROM public.confirmed_sweep_finality_monitor AS q
  JOIN public.sweep_operations AS s ON s.id = q.sweep_id
  WHERE s.status = 'CONFIRMED'
    AND pg_catalog.lower(s.sweep_tx_hash) = q.tx_hash
    AND q.next_check_at <= pg_catalog.clock_timestamp()
    AND (q.lease_expires_at IS NULL OR q.lease_expires_at <= pg_catalog.clock_timestamp())
  ORDER BY q.next_check_at ASC, q.sweep_id ASC
  LIMIT 1
  FOR UPDATE OF q SKIP LOCKED;

  IF v_sweep_id IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  WITH claimed AS (
    UPDATE public.confirmed_sweep_finality_monitor AS q
    SET worker_id = p_worker_id,
        lease_expires_at = pg_catalog.clock_timestamp()
          + pg_catalog.make_interval(secs => p_lease_seconds),
        updated_at = pg_catalog.clock_timestamp()
    WHERE q.sweep_id = v_sweep_id
      AND (q.lease_expires_at IS NULL OR q.lease_expires_at <= pg_catalog.clock_timestamp())
    RETURNING q.*
  )
  SELECT
    c.sweep_id,
    s.network,
    pg_catalog.lower(s.sweep_tx_hash),
    c.baseline_block_hash,
    c.baseline_block_number,
    c.baseline_execution_status,
    s.deposit_address,
    s.amount_swept
  FROM claimed AS c
  JOIN public.sweep_operations AS s ON s.id = c.sweep_id
  WHERE s.status = 'CONFIRMED'
    AND pg_catalog.lower(s.sweep_tx_hash) = c.tx_hash;
END;
$function$;

CREATE OR REPLACE FUNCTION public.record_confirmed_sweep_finality_observation(
  p_sweep_id UUID,
  p_worker_id TEXT,
  p_tx_hash TEXT,
  p_observation_status TEXT,
  p_block_hash TEXT DEFAULT NULL,
  p_block_number BIGINT DEFAULT NULL,
  p_confirmations INTEGER DEFAULT NULL,
  p_execution_status TEXT DEFAULT NULL,
  p_reason_code TEXT DEFAULT NULL,
  p_details JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_monitor public.confirmed_sweep_finality_monitor%ROWTYPE;
  v_sweep public.sweep_operations%ROWTYPE;
  v_network TEXT;
  v_status TEXT := pg_catalog.upper(pg_catalog.btrim(coalesce(p_observation_status, '')));
  v_execution TEXT := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_execution_status, ''))), '');
  v_block_hash TEXT := nullif(pg_catalog.lower(pg_catalog.btrim(coalesce(p_block_hash, ''))), '');
  v_reason TEXT := nullif(pg_catalog.left(pg_catalog.btrim(coalesce(p_reason_code, '')), 100), '');
  v_effective_status TEXT;
  v_incident_type TEXT;
  v_required_confirmations INTEGER;
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_rows INTEGER;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required to record confirmed sweep observations'
      USING ERRCODE = '42501';
  END IF;

  IF p_sweep_id IS NULL
     OR p_worker_id IS NULL
     OR pg_catalog.btrim(p_worker_id) = ''
     OR p_tx_hash IS NULL
     OR p_observation_status IS NULL
     OR v_status NOT IN ('CANONICAL', 'SUSPECTED_REORG', 'INCONCLUSIVE')
     OR p_details IS NULL
     OR pg_catalog.jsonb_typeof(p_details) IS DISTINCT FROM 'object'
     OR pg_catalog.length(p_details::text) > 4000
     OR (p_block_number IS NOT NULL AND p_block_number < 0)
     OR (p_confirmations IS NOT NULL AND p_confirmations < 0) THEN
    RAISE EXCEPTION 'Invalid confirmed sweep observation payload'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_monitor
  FROM public.confirmed_sweep_finality_monitor
  WHERE sweep_id = p_sweep_id
  FOR UPDATE;

  IF NOT FOUND
     OR v_monitor.worker_id IS DISTINCT FROM p_worker_id
     OR v_monitor.lease_expires_at IS NULL
     OR v_monitor.lease_expires_at <= v_now THEN
    RAISE EXCEPTION 'Active confirmed-sweep monitor lease is required'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_sweep
  FROM public.sweep_operations
  WHERE id = p_sweep_id
  FOR UPDATE;

  IF NOT FOUND
     OR v_sweep.status <> 'CONFIRMED'
     OR pg_catalog.lower(coalesce(v_sweep.sweep_tx_hash, '')) <> pg_catalog.lower(p_tx_hash)
     OR v_monitor.tx_hash <> pg_catalog.lower(p_tx_hash) THEN
    RAISE EXCEPTION 'Confirmed sweep state or transaction identity changed during observation'
      USING ERRCODE = '55000';
  END IF;

  v_network := pg_catalog.upper(pg_catalog.btrim(v_sweep.network));
  v_required_confirmations := CASE
    WHEN v_network IN ('BEP20', 'BSC', 'BINANCE') THEN 15
    WHEN v_network IN ('ERC20', 'ETH', 'ETHEREUM') THEN 12
    WHEN v_network IN ('BTC') THEN 6
    WHEN v_network IN ('LTC', 'TRC20', 'TRON') THEN 12
    ELSE NULL
  END;
  IF v_network IN ('TRC20', 'TRON') THEN
    v_required_confirmations := 19;
  END IF;

  IF v_required_confirmations IS NULL THEN
    RAISE EXCEPTION 'Unsupported confirmed sweep network'
      USING ERRCODE = '23514';
  END IF;

  IF v_status = 'CANONICAL' THEN
    IF v_block_hash IS NULL
       OR v_block_hash !~ '^(0x)?[0-9a-f]{64}$'
       OR p_block_number IS NULL
       OR p_confirmations IS NULL
       OR p_confirmations < v_required_confirmations
       OR v_execution IS NULL
       OR v_execution NOT IN ('SUCCESS', 'CONFIRMED') THEN
      RAISE EXCEPTION 'Canonical observation is missing valid finality evidence'
        USING ERRCODE = '23514';
    END IF;

    IF v_monitor.baseline_block_hash IS NOT NULL
       AND (
         pg_catalog.lower(v_monitor.baseline_block_hash) <> v_block_hash
         OR v_monitor.baseline_block_number IS DISTINCT FROM p_block_number
         OR (
           v_monitor.baseline_execution_status IS NOT NULL
           AND v_monitor.baseline_execution_status <> v_execution
         )
       ) THEN
      v_status := 'SUSPECTED_REORG';
      v_reason := 'CONFIRMED_FINALITY_BASELINE_CHANGED';
    END IF;
  END IF;

  v_effective_status := v_status;
  IF v_status = 'SUSPECTED_REORG' THEN
    v_incident_type := CASE
      WHEN coalesce(v_reason, '') LIKE '%EXECUTION%' THEN 'EXECUTION_STATUS_CHANGED'
      WHEN coalesce(v_reason, '') LIKE '%TX_HASH%' THEN 'TRANSACTION_IDENTITY_MISMATCH'
      WHEN coalesce(v_reason, '') LIKE '%SOURCE%' THEN 'SOURCE_CANONICALITY_MISMATCH'
      WHEN coalesce(v_reason, '') LIKE '%BLOCK%' THEN 'BLOCK_IDENTITY_MISMATCH'
      ELSE 'FINALITY_REGRESSION'
    END;
  END IF;

  UPDATE public.confirmed_sweep_finality_monitor
  SET baseline_block_hash = CASE
        WHEN v_status = 'CANONICAL' AND baseline_block_hash IS NULL THEN v_block_hash
        ELSE baseline_block_hash
      END,
      baseline_block_number = CASE
        WHEN v_status = 'CANONICAL' AND baseline_block_number IS NULL THEN p_block_number
        ELSE baseline_block_number
      END,
      baseline_execution_status = CASE
        WHEN v_status = 'CANONICAL' AND baseline_execution_status IS NULL THEN v_execution
        ELSE baseline_execution_status
      END,
      last_checked_at = v_now,
      last_observation_status = v_effective_status,
      last_block_hash = v_block_hash,
      last_block_number = p_block_number,
      last_confirmations = p_confirmations,
      last_execution_status = v_execution,
      last_reason_code = v_reason,
      last_error = CASE WHEN v_effective_status = 'INCONCLUSIVE'
        THEN pg_catalog.left(coalesce(p_details->>'error', v_reason, 'Observation inconclusive'), 1000)
        ELSE NULL END,
      occurrence_count = occurrence_count + 1,
      worker_id = NULL,
      lease_expires_at = NULL,
      next_check_at = v_now + CASE
        WHEN v_effective_status = 'CANONICAL' THEN INTERVAL '30 minutes'
        WHEN v_effective_status = 'SUSPECTED_REORG' THEN INTERVAL '5 minutes'
        ELSE INTERVAL '2 minutes'
      END,
      updated_at = v_now
  WHERE sweep_id = p_sweep_id
    AND worker_id = p_worker_id
    AND lease_expires_at > v_now;

  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN
    RAISE EXCEPTION 'Confirmed sweep monitor lease changed before observation commit'
      USING ERRCODE = '42501';
  END IF;

  IF v_effective_status = 'SUSPECTED_REORG' THEN
    INSERT INTO public.confirmed_sweep_finality_incidents (
      sweep_id, network, tx_hash, incident_type,
      baseline_block_hash, baseline_block_number, baseline_execution_status,
      observed_block_hash, observed_block_number, observed_execution_status,
      observed_confirmations, reason_code, details
    ) VALUES (
      p_sweep_id, v_network, pg_catalog.lower(p_tx_hash), v_incident_type,
      v_monitor.baseline_block_hash, v_monitor.baseline_block_number, v_monitor.baseline_execution_status,
      v_block_hash, p_block_number, v_execution,
      p_confirmations, coalesce(v_reason, 'FINALITY_REGRESSION'), p_details
    )
    ON CONFLICT (sweep_id, incident_type) WHERE status = 'OPEN'
    DO UPDATE SET
      last_seen_at = v_now,
      occurrence_count = public.confirmed_sweep_finality_incidents.occurrence_count + 1,
      observed_block_hash = EXCLUDED.observed_block_hash,
      observed_block_number = EXCLUDED.observed_block_number,
      observed_execution_status = EXCLUDED.observed_execution_status,
      observed_confirmations = EXCLUDED.observed_confirmations,
      reason_code = EXCLUDED.reason_code,
      details = EXCLUDED.details,
      updated_at = v_now;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'success', true,
    'sweep_id', p_sweep_id,
    'observation_status', v_effective_status,
    'incident_type', v_incident_type,
    'next_check_at', v_now + CASE
      WHEN v_effective_status = 'CANONICAL' THEN INTERVAL '30 minutes'
      WHEN v_effective_status = 'SUSPECTED_REORG' THEN INTERVAL '5 minutes'
      ELSE INTERVAL '2 minutes'
    END,
    'financial_state_changed', false
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.seed_sweep_finality_baseline_before_confirmation(
  p_sweep_id UUID,
  p_worker_id TEXT,
  p_tx_hash TEXT,
  p_block_hash TEXT,
  p_block_number BIGINT,
  p_confirmations INTEGER,
  p_execution_status TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_sweep public.sweep_operations%ROWTYPE;
  v_network TEXT;
  v_hash TEXT := pg_catalog.lower(pg_catalog.btrim(coalesce(p_tx_hash, '')));
  v_block_hash TEXT := pg_catalog.lower(pg_catalog.btrim(coalesce(p_block_hash, '')));
  v_execution TEXT := pg_catalog.upper(pg_catalog.btrim(coalesce(p_execution_status, '')));
  v_required_confirmations INTEGER;
  v_rows INTEGER;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required to seed confirmed sweep finality baseline'
      USING ERRCODE = '42501';
  END IF;

  IF p_sweep_id IS NULL
     OR p_worker_id IS NULL
     OR pg_catalog.btrim(p_worker_id) = ''
     OR p_tx_hash IS NULL
     OR p_block_hash IS NULL
     OR p_block_number IS NULL
     OR p_block_number < 0
     OR p_confirmations IS NULL
     OR p_confirmations < 0
     OR v_execution <> 'SUCCESS' THEN
    RAISE EXCEPTION 'Invalid pre-confirmation finality baseline'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_sweep
  FROM public.sweep_operations
  WHERE id = p_sweep_id
  FOR UPDATE;

  IF NOT FOUND
     OR v_sweep.worker_id IS DISTINCT FROM p_worker_id
     OR v_sweep.lease_expires_at IS NULL
     OR v_sweep.lease_expires_at <= pg_catalog.clock_timestamp()
     OR v_sweep.status NOT IN ('BROADCASTED', 'RECOVERY_REQUIRED')
     OR pg_catalog.lower(coalesce(v_sweep.sweep_tx_hash, '')) <> v_hash THEN
    RAISE EXCEPTION 'Active broadcast/recovery lease and exact sweep identity are required to seed finality baseline'
      USING ERRCODE = '42501';
  END IF;

  v_network := pg_catalog.upper(pg_catalog.btrim(v_sweep.network));
  v_required_confirmations := CASE
    WHEN v_network IN ('BEP20', 'BSC', 'BINANCE') THEN 15
    WHEN v_network IN ('ERC20', 'ETH', 'ETHEREUM') THEN 12
    WHEN v_network IN ('TRC20', 'TRON') THEN 19
    ELSE NULL
  END;

  IF v_required_confirmations IS NULL
     OR p_confirmations < v_required_confirmations
     OR v_block_hash !~ '^(0x)?[0-9a-f]{64}$'
     OR (
       v_network IN ('ERC20', 'ETH', 'ETHEREUM', 'BEP20', 'BSC', 'BINANCE')
       AND v_hash !~ '^0x[0-9a-f]{64}$'
     )
     OR (
       v_network IN ('TRC20', 'TRON')
       AND v_hash !~ '^[0-9a-f]{64}$'
     ) THEN
    RAISE EXCEPTION 'Pre-confirmation baseline does not meet the chain finality contract'
      USING ERRCODE = '23514';
  END IF;

  INSERT INTO public.confirmed_sweep_finality_monitor (
    sweep_id, network, tx_hash,
    baseline_block_hash, baseline_block_number, baseline_execution_status,
    next_check_at, updated_at
  ) VALUES (
    p_sweep_id, v_network, v_hash,
    v_block_hash, p_block_number, v_execution,
    pg_catalog.clock_timestamp(), pg_catalog.clock_timestamp()
  )
  ON CONFLICT (sweep_id) DO UPDATE
  SET baseline_block_hash = coalesce(
        public.confirmed_sweep_finality_monitor.baseline_block_hash,
        EXCLUDED.baseline_block_hash
      ),
      baseline_block_number = coalesce(
        public.confirmed_sweep_finality_monitor.baseline_block_number,
        EXCLUDED.baseline_block_number
      ),
      baseline_execution_status = coalesce(
        public.confirmed_sweep_finality_monitor.baseline_execution_status,
        EXCLUDED.baseline_execution_status
      ),
      next_check_at = pg_catalog.clock_timestamp(),
      updated_at = pg_catalog.clock_timestamp()
  WHERE public.confirmed_sweep_finality_monitor.tx_hash = EXCLUDED.tx_hash
    AND (
      public.confirmed_sweep_finality_monitor.baseline_block_hash IS NULL
      OR (
        pg_catalog.lower(public.confirmed_sweep_finality_monitor.baseline_block_hash) = EXCLUDED.baseline_block_hash
        AND public.confirmed_sweep_finality_monitor.baseline_block_number = EXCLUDED.baseline_block_number
        AND public.confirmed_sweep_finality_monitor.baseline_execution_status = EXCLUDED.baseline_execution_status
      )
    );

  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN
    RAISE EXCEPTION 'Existing confirmed sweep finality baseline conflicts with the verified broadcast receipt'
      USING ERRCODE = '23514';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'success', true,
    'sweep_id', p_sweep_id,
    'baseline_block_hash', v_block_hash,
    'baseline_block_number', p_block_number,
    'required_confirmations', v_required_confirmations
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.list_open_confirmed_sweep_finality_incidents(
  p_limit INTEGER DEFAULT 100
)
RETURNS TABLE (
  id UUID,
  sweep_id UUID,
  network TEXT,
  tx_hash TEXT,
  incident_type TEXT,
  status TEXT,
  first_seen_at TIMESTAMPTZ,
  last_seen_at TIMESTAMPTZ,
  occurrence_count BIGINT,
  baseline_block_hash TEXT,
  baseline_block_number BIGINT,
  baseline_execution_status TEXT,
  observed_block_hash TEXT,
  observed_block_number BIGINT,
  observed_execution_status TEXT,
  observed_confirmations INTEGER,
  reason_code TEXT,
  details JSONB
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required to read confirmed sweep finality incidents'
      USING ERRCODE = '42501';
  END IF;

  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 100 THEN
    RAISE EXCEPTION 'Incident list limit must be between 1 and 100'
      USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT
    incident.id,
    incident.sweep_id,
    incident.network,
    incident.tx_hash,
    incident.incident_type,
    incident.status,
    incident.first_seen_at,
    incident.last_seen_at,
    incident.occurrence_count,
    incident.baseline_block_hash,
    incident.baseline_block_number,
    incident.baseline_execution_status,
    incident.observed_block_hash,
    incident.observed_block_number,
    incident.observed_execution_status,
    incident.observed_confirmations,
    incident.reason_code,
    incident.details
  FROM public.confirmed_sweep_finality_incidents AS incident
  WHERE incident.status IN ('OPEN', 'ACKNOWLEDGED')
  ORDER BY incident.last_seen_at DESC, incident.id
  LIMIT p_limit;
END;
$function$;

REVOKE ALL ON FUNCTION public.seed_sweep_finality_baseline_before_confirmation(
  UUID, TEXT, TEXT, TEXT, BIGINT, INTEGER, TEXT
) FROM PUBLIC, anon, authenticated, supabase_auth_admin;
GRANT EXECUTE ON FUNCTION public.seed_sweep_finality_baseline_before_confirmation(
  UUID, TEXT, TEXT, TEXT, BIGINT, INTEGER, TEXT
) TO service_role, postgres;

REVOKE ALL ON FUNCTION public.list_open_confirmed_sweep_finality_incidents(INTEGER)
  FROM PUBLIC, anon, authenticated, supabase_auth_admin;
GRANT EXECUTE ON FUNCTION public.list_open_confirmed_sweep_finality_incidents(INTEGER)
  TO service_role, postgres;

REVOKE ALL ON FUNCTION public.enqueue_confirmed_sweep_finality_monitor()
  FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin;
GRANT EXECUTE ON FUNCTION public.enqueue_confirmed_sweep_finality_monitor() TO postgres;

REVOKE ALL ON FUNCTION public.claim_confirmed_sweep_finality_check(TEXT, INTEGER)
  FROM PUBLIC, anon, authenticated, supabase_auth_admin;
GRANT EXECUTE ON FUNCTION public.claim_confirmed_sweep_finality_check(TEXT, INTEGER)
  TO service_role, postgres;

REVOKE ALL ON FUNCTION public.record_confirmed_sweep_finality_observation(
  UUID, TEXT, TEXT, TEXT, TEXT, BIGINT, INTEGER, TEXT, TEXT, JSONB
) FROM PUBLIC, anon, authenticated, supabase_auth_admin;
GRANT EXECUTE ON FUNCTION public.record_confirmed_sweep_finality_observation(
  UUID, TEXT, TEXT, TEXT, TEXT, BIGINT, INTEGER, TEXT, TEXT, JSONB
) TO service_role, postgres;

COMMENT ON FUNCTION public.seed_sweep_finality_baseline_before_confirmation(
  UUID, TEXT, TEXT, TEXT, BIGINT, INTEGER, TEXT
) IS
  'Service-only, active-lease-gated first-write block baseline. Must be recorded before a EVM/TRON sweep transitions to CONFIRMED.';
COMMENT ON FUNCTION public.list_open_confirmed_sweep_finality_incidents(INTEGER) IS
  'Service-only read endpoint for open/acknowledged confirmed-sweep finality incidents; no resolution or financial mutation is exposed.';
COMMENT ON TABLE public.confirmed_sweep_finality_monitor IS
  'Observation-only leased queue for periodic canonicality checks of CONFIRMED sweeps. It never changes financial state or reservation state.';
COMMENT ON TABLE public.confirmed_sweep_finality_incidents IS
  'Append-like open incident ledger for suspected post-confirmation finality regressions. Only a separate operator workflow may acknowledge or resolve incidents.';
COMMENT ON FUNCTION public.claim_confirmed_sweep_finality_check(TEXT, INTEGER) IS
  'Service-only lease for observation of an already CONFIRMED sweep; separate from the rebroadcast/recovery queue.';
COMMENT ON FUNCTION public.record_confirmed_sweep_finality_observation(
  UUID, TEXT, TEXT, TEXT, TEXT, BIGINT, INTEGER, TEXT, TEXT, JSONB
) IS
  'Service-only observation writer. It cannot mutate sweep_operations, deposits, gas funding or UTXO reservations.';

NOTIFY pgrst, 'reload schema';
COMMIT;
