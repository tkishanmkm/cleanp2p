-- Enforce the application's complete-evidence KYT policy at the database boundary.
-- Also bind the independently verified inclusion block to the leased pending deposit
-- before its status transition can invoke the financial credit trigger.
BEGIN;

CREATE OR REPLACE FUNCTION public.bind_pending_deposit_block_identity(
  p_deposit_id UUID,
  p_lease_token TEXT,
  p_tx_hash TEXT,
  p_network_code TEXT,
  p_output_index INTEGER,
  p_block_number BIGINT,
  p_block_hash TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_deposit public.onchain_deposits%ROWTYPE;
  v_network TEXT := pg_catalog.upper(pg_catalog.btrim(COALESCE(p_network_code, '')));
  v_block_hash TEXT;
  v_existing_hash TEXT;
  v_rows INTEGER;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role'
     AND COALESCE(pg_catalog.current_setting('role', true), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Service role required to bind a verified deposit block.'
      USING ERRCODE = '42501';
  END IF;

  IF p_deposit_id IS NULL
     OR NULLIF(pg_catalog.btrim(COALESCE(p_lease_token, '')), '') IS NULL
     OR NULLIF(pg_catalog.btrim(COALESCE(p_tx_hash, '')), '') IS NULL
     OR p_output_index IS NULL OR p_output_index < 0
     OR p_block_number IS NULL OR p_block_number <= 0
     OR v_network NOT IN ('BTC', 'LTC', 'ETH', 'ERC20', 'BEP20', 'TRC20', 'TRON')
     OR p_block_hash IS NULL THEN
    RAISE EXCEPTION 'Invalid verified deposit block identity payload.'
      USING ERRCODE = '22023';
  END IF;

  v_block_hash := pg_catalog.lower(
    pg_catalog.regexp_replace(pg_catalog.btrim(p_block_hash), '^0x', '', 'i')
  );
  IF v_block_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Verified deposit block hash must be a canonical 32-byte hash.'
      USING ERRCODE = '22023';
  END IF;

  SELECT *
    INTO v_deposit
    FROM public.onchain_deposits
   WHERE id = p_deposit_id
   FOR UPDATE;

  IF NOT FOUND
     OR v_deposit.status <> 'PENDING'
     OR v_deposit.confirmation_worker_id IS DISTINCT FROM p_lease_token
     OR v_deposit.confirmation_lease_expires_at IS NULL
     OR v_deposit.confirmation_lease_expires_at <= pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'Active pending-deposit confirmation lease is required.'
      USING ERRCODE = '42501';
  END IF;

  IF pg_catalog.lower(pg_catalog.btrim(v_deposit.tx_hash)) <>
       pg_catalog.lower(pg_catalog.btrim(p_tx_hash))
     OR pg_catalog.upper(pg_catalog.btrim(v_deposit.network)) <> v_network
     OR v_deposit.output_index <> p_output_index
     OR (v_deposit.block_number IS NOT NULL AND v_deposit.block_number <> p_block_number) THEN
    RAISE EXCEPTION 'Verified block identity does not match the leased pending deposit.'
      USING ERRCODE = '23514';
  END IF;

  IF v_deposit.block_hash IS NOT NULL THEN
    v_existing_hash := pg_catalog.lower(
      pg_catalog.regexp_replace(pg_catalog.btrim(v_deposit.block_hash), '^0x', '', 'i')
    );
    IF v_existing_hash <> v_block_hash THEN
      RAISE EXCEPTION 'DEPOSIT_BLOCK_IDENTITY_CONFLICT: a different block hash is already bound.'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  UPDATE public.onchain_deposits
     SET block_number = p_block_number,
         block_hash = p_block_hash,
         updated_at = pg_catalog.clock_timestamp()
   WHERE id = p_deposit_id
     AND status = 'PENDING'
     AND confirmation_worker_id = p_lease_token
     AND confirmation_lease_expires_at > pg_catalog.clock_timestamp()
     AND (block_number IS NULL OR block_number = p_block_number)
     AND (
       block_hash IS NULL
       OR pg_catalog.lower(pg_catalog.regexp_replace(pg_catalog.btrim(block_hash), '^0x', '', 'i')) = v_block_hash
     );

  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN
    RAISE EXCEPTION 'Could not bind verified block identity to the active pending-deposit lease.'
      USING ERRCODE = '40001';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'success', true,
    'deposit_id', p_deposit_id,
    'network_code', v_network,
    'block_number', p_block_number,
    'block_hash', p_block_hash
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.bind_pending_deposit_block_identity(UUID, TEXT, TEXT, TEXT, INTEGER, BIGINT, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bind_pending_deposit_block_identity(UUID, TEXT, TEXT, TEXT, INTEGER, BIGINT, TEXT)
  TO service_role;

CREATE OR REPLACE FUNCTION public.bind_tron_gas_funding_wallet_identity(
  p_sweep_id UUID,
  p_worker_id TEXT,
  p_deposit_address TEXT,
  p_funding_wallet_address TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_sweep public.sweep_operations%ROWTYPE;
  v_gas public.gas_funding_operations%ROWTYPE;
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_existing_wallet TEXT;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role'
     AND COALESCE(pg_catalog.current_setting('role', true), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Service role required to bind the TRON gas-funding wallet.'
      USING ERRCODE = '42501';
  END IF;

  IF p_sweep_id IS NULL
     OR NULLIF(pg_catalog.btrim(COALESCE(p_worker_id, '')), '') IS NULL
     OR NULLIF(pg_catalog.btrim(COALESCE(p_deposit_address, '')), '') IS NULL
     OR NULLIF(pg_catalog.btrim(COALESCE(p_funding_wallet_address, '')), '') IS NULL
     OR pg_catalog.length(pg_catalog.btrim(p_funding_wallet_address)) > 128 THEN
    RAISE EXCEPTION 'Invalid TRON gas-funding wallet binding request.'
      USING ERRCODE = '22023';
  END IF;

  SELECT *
    INTO v_sweep
    FROM public.sweep_operations
   WHERE id = p_sweep_id
   FOR UPDATE;

  IF NOT FOUND
     OR v_sweep.worker_id IS DISTINCT FROM p_worker_id
     OR v_sweep.lease_expires_at IS NULL
     OR v_sweep.lease_expires_at <= v_now
     OR pg_catalog.upper(v_sweep.status) <> 'GAS_FUNDING'
     OR pg_catalog.upper(v_sweep.network) NOT IN ('TRC20', 'TRON', 'TRX')
     OR pg_catalog.btrim(v_sweep.deposit_address) <> pg_catalog.btrim(p_deposit_address) THEN
    RAISE EXCEPTION 'Active TRON gas-funding sweep lease and exact deposit address are required.'
      USING ERRCODE = '42501';
  END IF;

  SELECT *
    INTO v_gas
    FROM public.gas_funding_operations
   WHERE sweep_id = p_sweep_id
   FOR UPDATE;

  IF NOT FOUND
     OR v_gas.worker_id IS DISTINCT FROM p_worker_id
     OR v_gas.status <> 'PENDING'
     OR pg_catalog.upper(v_gas.network) <> 'TRC20'
     OR pg_catalog.btrim(v_gas.deposit_address) <> pg_catalog.btrim(p_deposit_address)
     OR v_gas.amount_allocated <= 0 THEN
    RAISE EXCEPTION 'Pending TRON gas-funding operation does not match the active sweep lease.'
      USING ERRCODE = '23514';
  END IF;

  v_existing_wallet := NULLIF(pg_catalog.btrim(COALESCE(v_gas.funding_wallet_address, '')), '');
  IF v_existing_wallet IS NOT NULL
     AND v_existing_wallet IS DISTINCT FROM pg_catalog.btrim(p_funding_wallet_address) THEN
    RAISE EXCEPTION 'TRON gas-funding wallet identity is already bound to a different address.'
      USING ERRCODE = '23514';
  END IF;

  UPDATE public.gas_funding_operations
     SET funding_wallet_address = pg_catalog.btrim(p_funding_wallet_address),
         updated_at = v_now
   WHERE id = v_gas.id
     AND sweep_id = p_sweep_id
     AND worker_id = p_worker_id
     AND status = 'PENDING'
     AND (funding_wallet_address IS NULL
          OR pg_catalog.btrim(funding_wallet_address) = pg_catalog.btrim(p_funding_wallet_address));

  IF NOT FOUND THEN
    RAISE EXCEPTION 'TRON gas-funding wallet identity could not be bound under the active lease.'
      USING ERRCODE = '40001';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'success', true,
    'sweep_id', p_sweep_id,
    'network', 'TRC20',
    'funding_wallet_address', pg_catalog.btrim(p_funding_wallet_address)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.bind_tron_gas_funding_wallet_identity(UUID, TEXT, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bind_tron_gas_funding_wallet_identity(UUID, TEXT, TEXT, TEXT)
  TO service_role;

CREATE OR REPLACE FUNCTION public.claim_gas_funding_operation(
    p_sweep_id UUID,
    p_deposit_address TEXT,
    p_network TEXT,
    p_amount_allocated NUMERIC,
    p_worker_id TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $claim_gas_funding_operation$
DECLARE
    v_sweep public.sweep_operations%ROWTYPE;
    v_gas public.gas_funding_operations%ROWTYPE;
    v_network TEXT;
    v_sweep_network TEXT;
BEGIN
    IF auth.role() IS DISTINCT FROM 'service_role'
       AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
        RAISE EXCEPTION 'Service role required for custodial gas funding'
            USING ERRCODE = '42501';
    END IF;

    IF p_sweep_id IS NULL
       OR p_worker_id IS NULL OR pg_catalog.btrim(p_worker_id) = ''
       OR p_deposit_address IS NULL OR pg_catalog.btrim(p_deposit_address) = ''
       OR p_network IS NULL OR pg_catalog.btrim(p_network) = ''
       OR p_amount_allocated IS NULL OR p_amount_allocated <= 0
       OR p_amount_allocated >= 1000000000000000000 THEN
        RAISE EXCEPTION 'Invalid custodial gas-funding claim payload'
            USING ERRCODE = '22023';
    END IF;

    v_network := CASE upper(pg_catalog.btrim(p_network))
        WHEN 'TRON' THEN 'TRC20'
        WHEN 'ETH' THEN 'ERC20'
        WHEN 'ETHEREUM' THEN 'ERC20'
        WHEN 'BSC' THEN 'BEP20'
        WHEN 'BINANCE' THEN 'BEP20'
        ELSE upper(pg_catalog.btrim(p_network))
    END;

    IF v_network NOT IN ('ERC20', 'BEP20', 'TRC20') THEN
        RAISE EXCEPTION 'Unsupported custodial gas-funding network %', v_network
            USING ERRCODE = '22023';
    END IF;

    SELECT *
      INTO v_sweep
    FROM public.sweep_operations
    WHERE id = p_sweep_id
    FOR UPDATE;

    IF NOT FOUND
       OR v_sweep.worker_id IS DISTINCT FROM p_worker_id
       OR v_sweep.lease_expires_at IS NULL
       OR v_sweep.lease_expires_at <= pg_catalog.clock_timestamp() THEN
        RAISE EXCEPTION 'Gas-funding worker does not own a live sweep lease'
            USING ERRCODE = '42501';
    END IF;

    IF upper(coalesce(v_sweep.status, '')) NOT IN ('GAS_FUNDING', 'GAS_FUNDED') THEN
        RAISE EXCEPTION 'Sweep is not in GAS_FUNDING or GAS_FUNDED recovery state'
            USING ERRCODE = '55000';
    END IF;

    v_sweep_network := CASE upper(pg_catalog.btrim(v_sweep.network))
        WHEN 'TRON' THEN 'TRC20'
        WHEN 'ETH' THEN 'ERC20'
        WHEN 'ETHEREUM' THEN 'ERC20'
        WHEN 'BSC' THEN 'BEP20'
        WHEN 'BINANCE' THEN 'BEP20'
        ELSE upper(pg_catalog.btrim(v_sweep.network))
    END;

    IF v_sweep_network IS DISTINCT FROM v_network
       OR v_sweep.deposit_address IS DISTINCT FROM p_deposit_address THEN
        RAISE EXCEPTION 'Gas-funding request does not match the claimed sweep destination/network'
            USING ERRCODE = '42501';
    END IF;

    SELECT *
      INTO v_gas
    FROM public.gas_funding_operations
    WHERE sweep_id = p_sweep_id
    FOR UPDATE;

    IF FOUND THEN
        IF v_gas.deposit_address IS DISTINCT FROM p_deposit_address
           OR upper(v_gas.network) IS DISTINCT FROM v_network THEN
            RAISE EXCEPTION 'Existing gas-funding operation does not match this sweep'
                USING ERRCODE = '23514';
        END IF;

        IF v_gas.status = 'CONFIRMED' THEN
            IF nullif(pg_catalog.btrim(coalesce(v_gas.tx_hash, '')), '') IS NULL THEN
                RAISE EXCEPTION 'Confirmed gas-funding operation has no transaction hash; reconciliation required';
            END IF;
            UPDATE public.gas_funding_operations
            SET worker_id = p_worker_id,
                updated_at = pg_catalog.clock_timestamp()
            WHERE id = v_gas.id
            RETURNING * INTO v_gas;
            RETURN pg_catalog.jsonb_build_object(
                'success', true,
                'already_funded', true,
                'status', v_gas.status,
                'tx_hash', v_gas.tx_hash,
                'signed_tx_hex', v_gas.signed_tx_hex,
                'nonce', v_gas.nonce,
                'amount_allocated', v_gas.amount_allocated
            );
        END IF;

        -- A RECOVERY_REQUIRED claim with no reserved nonce and no signed
        -- transaction identity is provably pre-signing. Retry the policy and
        -- solvency checks under the new worker lease. Never recycle an allocated
        -- nonce or any operation that has a tx hash or signed bytes.
        IF upper(coalesce(v_gas.status, '')) = 'RECOVERY_REQUIRED'
           AND nullif(pg_catalog.btrim(coalesce(v_gas.signed_tx_hex, '')), '') IS NULL
           AND nullif(pg_catalog.btrim(coalesce(v_gas.tx_hash, '')), '') IS NULL THEN
            IF v_gas.nonce IS NULL AND v_gas.funding_wallet_address IS NULL THEN
                -- Failure before nonce reservation: a new policy/solvency check
                -- may safely retry with a recalculated funding amount.
                UPDATE public.gas_funding_operations
                SET status = 'PENDING',
                    amount_allocated = p_amount_allocated,
                    worker_id = p_worker_id,
                    error_message = NULL,
                    updated_at = pg_catalog.clock_timestamp()
                WHERE id = v_gas.id
                RETURNING * INTO v_gas;
            ELSIF v_network = 'TRC20'
                  AND v_gas.nonce IS NULL
                  AND nullif(pg_catalog.btrim(coalesce(v_gas.funding_wallet_address, '')), '') IS NOT NULL THEN
                -- TRON has no EVM nonce. The previously bound funding wallet
                -- and amount are immutable, but with no signed bytes/hash the
                -- persist-before-broadcast invariant permits safe re-signing.
                IF v_gas.amount_allocated IS DISTINCT FROM p_amount_allocated THEN
                    RAISE EXCEPTION 'TRON gas-funding amount is immutable after wallet binding'
                        USING ERRCODE = '23514';
                END IF;
                UPDATE public.gas_funding_operations
                SET status = 'PENDING',
                    worker_id = p_worker_id,
                    error_message = NULL,
                    updated_at = pg_catalog.clock_timestamp()
                WHERE id = v_gas.id
                  AND nonce IS NULL
                  AND funding_wallet_address IS NOT NULL
                  AND amount_allocated = p_amount_allocated
                  AND nullif(pg_catalog.btrim(coalesce(signed_tx_hex, '')), '') IS NULL
                  AND nullif(pg_catalog.btrim(coalesce(tx_hash, '')), '') IS NULL
                RETURNING * INTO v_gas;
            ELSIF v_gas.nonce IS NOT NULL
                  AND nullif(pg_catalog.btrim(coalesce(v_gas.funding_wallet_address, '')), '') IS NOT NULL THEN
                -- An EVM nonce was reserved, but no signed bytes/hash were persisted.
                -- Re-sign using this exact nonce and immutable amount.
                IF v_gas.amount_allocated IS DISTINCT FROM p_amount_allocated THEN
                    RAISE EXCEPTION 'Gas-funding amount is immutable after nonce allocation'
                        USING ERRCODE = '23514';
                END IF;
                UPDATE public.gas_funding_operations
                SET status = 'PENDING',
                    worker_id = p_worker_id,
                    error_message = NULL,
                    updated_at = pg_catalog.clock_timestamp()
                WHERE id = v_gas.id
                RETURNING * INTO v_gas;
            ELSE
                RAISE EXCEPTION 'Gas-funding recovery row has an inconsistent nonce/wallet reservation; manual reconciliation is required'
                    USING ERRCODE = '23514';
            END IF;
        END IF;

        IF v_gas.status IN ('READY_TO_BROADCAST', 'BROADCASTED', 'RECOVERY_REQUIRED') THEN
            IF nullif(pg_catalog.btrim(coalesce(v_gas.tx_hash, '')), '') IS NULL
               OR nullif(pg_catalog.btrim(coalesce(v_gas.signed_tx_hex, '')), '') IS NULL THEN
                RAISE EXCEPTION 'Persisted gas-funding transaction is incomplete; reconciliation required before another funding attempt';
            END IF;
            UPDATE public.gas_funding_operations
            SET worker_id = p_worker_id,
                updated_at = pg_catalog.clock_timestamp()
            WHERE id = v_gas.id
            RETURNING * INTO v_gas;
            RETURN pg_catalog.jsonb_build_object(
                'success', true,
                'already_funded', false,
                'needs_reconciliation', true,
                'status', v_gas.status,
                'tx_hash', v_gas.tx_hash,
                'signed_tx_hex', v_gas.signed_tx_hex,
                'nonce', v_gas.nonce,
                'amount_allocated', v_gas.amount_allocated
            );
        END IF;

        IF v_gas.status <> 'PENDING' THEN
            RAISE EXCEPTION 'Gas-funding operation is in non-retryable state %', v_gas.status
                USING ERRCODE = '55000';
        END IF;

        -- Once a nonce exists, the transfer value is part of the reservation
        -- and cannot be changed between crash recovery and signing.
        IF (
             v_gas.nonce IS NOT NULL
             OR (v_network = 'TRC20' AND nullif(pg_catalog.btrim(coalesce(v_gas.funding_wallet_address, '')), '') IS NOT NULL)
           )
           AND v_gas.amount_allocated IS DISTINCT FROM p_amount_allocated THEN
            RAISE EXCEPTION 'Gas-funding amount is immutable after nonce allocation or TRON wallet binding'
                USING ERRCODE = '23514';
        END IF;

        UPDATE public.gas_funding_operations
        SET amount_allocated = CASE
                WHEN nonce IS NULL
                 AND NOT (v_network = 'TRC20' AND nullif(pg_catalog.btrim(coalesce(funding_wallet_address, '')), '') IS NOT NULL)
                THEN p_amount_allocated
                ELSE amount_allocated
            END,
            worker_id = p_worker_id,
            updated_at = pg_catalog.clock_timestamp()
        WHERE id = v_gas.id
        RETURNING * INTO v_gas;
    ELSE
        INSERT INTO public.gas_funding_operations (
            sweep_id, deposit_address, network, amount_allocated,
            status, worker_id, created_at, updated_at
        )
        VALUES (
            p_sweep_id, p_deposit_address, v_network, p_amount_allocated,
            'PENDING', p_worker_id, pg_catalog.clock_timestamp(), pg_catalog.clock_timestamp()
        )
        RETURNING * INTO v_gas;
    END IF;

    RETURN pg_catalog.jsonb_build_object(
        'success', true,
        'already_funded', false,
        'status', v_gas.status,
        'tx_hash', v_gas.tx_hash,
        'signed_tx_hex', v_gas.signed_tx_hex,
        'nonce', v_gas.nonce,
        'amount_allocated', v_gas.amount_allocated
    );
END;
$claim_gas_funding_operation$;

REVOKE ALL ON FUNCTION public.claim_gas_funding_operation(UUID, TEXT, TEXT, NUMERIC, TEXT)
    FROM PUBLIC, anon, authenticated, supabase_auth_admin;
GRANT EXECUTE ON FUNCTION public.claim_gas_funding_operation(UUID, TEXT, TEXT, NUMERIC, TEXT)
    TO service_role, postgres;

CREATE OR REPLACE FUNCTION public.guard_custody_signer_operation_requires_fresh_approved_kyt()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_kyt_valid BOOLEAN := FALSE;
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
  -- Litecoin remains blocked until full transaction-level commercial KYT exists.
  IF pg_catalog.upper(COALESCE(NEW.network_code, '')) = 'LTC'
     OR pg_catalog.upper(COALESCE(NEW.asset_code, '')) = 'LTC' THEN
    RAISE EXCEPTION 'LTC_CUSTODY_SIGNING_DISABLED'
      USING ERRCODE = 'P0001';
  END IF;

  IF NEW.expires_at IS NULL OR NEW.expires_at <= v_now THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_INTENT_EXPIRED'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT EXISTS (
    SELECT 1
      FROM public.onchain_kyt_screenings AS s
     WHERE s.id = NEW.kyt_screening_id
       AND s.provider_name = 'publicaml'
       AND s.decision = 'APPROVED'
       AND s.canonical_outcome = 'APPROVED'
       AND s.partial_evidence IS FALSE
       AND s.deprecated_endpoint_detected IS FALSE
       AND COALESCE(pg_catalog.cardinality(s.warnings), 0) = 0
       AND pg_catalog.lower(pg_catalog.btrim(COALESCE(s.raw_response_sha256, ''))) ~ '^[0-9a-f]{64}$'
       AND NULLIF(pg_catalog.btrim(COALESCE(s.screening_reference, '')), '') IS NOT NULL
       AND NULLIF(pg_catalog.btrim(COALESCE(s.policy_version, '')), '') IS NOT NULL
       AND NULLIF(pg_catalog.btrim(COALESCE(s.provider_contract_version, '')), '') IS NOT NULL
       AND s.evaluated_at >= v_now - INTERVAL '15 minutes'
       AND s.evaluated_at <= v_now + INTERVAL '2 minutes'
       AND s.expires_at IS NOT NULL
       AND s.expires_at > v_now
       AND (
         pg_catalog.upper(COALESCE(s.network_code, '')) = pg_catalog.upper(NEW.network_code)
         OR (pg_catalog.upper(NEW.network_code) = 'ERC20' AND pg_catalog.upper(COALESCE(s.network_code, '')) = 'ETH')
         OR (pg_catalog.upper(NEW.network_code) = 'BEP20' AND pg_catalog.upper(COALESCE(s.network_code, '')) IN ('BSC', 'BNB'))
         OR (pg_catalog.upper(NEW.network_code) = 'TRC20' AND pg_catalog.upper(COALESCE(s.network_code, '')) = 'TRON')
       )
       AND (
         (
           NEW.operation_type = 'WITHDRAWAL'
           AND s.operation_type = 'withdrawal'
           AND s.direction = 'withdrawal'
           AND s.operation_id::text = NEW.operation_id
           AND s.user_id = NEW.user_id
           AND pg_catalog.upper(s.asset_code) = pg_catalog.upper(NEW.asset_code)
           AND s.token_contract IS NOT DISTINCT FROM NEW.token_contract
           AND (
             (pg_catalog.upper(NEW.network_code) IN ('ERC20', 'BEP20')
              AND EXISTS (
                SELECT 1 FROM pg_catalog.unnest(COALESCE(s.counterparty_addresses, ARRAY[]::TEXT[])) AS cp(addr)
                 WHERE pg_catalog.lower(pg_catalog.btrim(cp.addr)) = pg_catalog.lower(pg_catalog.btrim(NEW.destination_address))
              ))
             OR
             (pg_catalog.upper(NEW.network_code) NOT IN ('ERC20', 'BEP20')
              AND EXISTS (
                SELECT 1 FROM pg_catalog.unnest(COALESCE(s.counterparty_addresses, ARRAY[]::TEXT[])) AS cp(addr)
                 WHERE pg_catalog.btrim(cp.addr) = pg_catalog.btrim(NEW.destination_address)
              ))
           )
         )
         OR
         (
           NEW.operation_type <> 'WITHDRAWAL'
           AND s.operation_type = 'deposit'
           AND s.direction = 'deposit'
           AND (NEW.user_id IS NULL OR s.user_id = NEW.user_id)
           AND s.transaction_decision = 'allow'
           AND NULLIF(pg_catalog.btrim(COALESCE(s.transaction_screening_reference, '')), '') IS NOT NULL
           AND s.transaction_risk_score IS NOT NULL
           AND s.transaction_risk_level IS NOT NULL
           AND s.transaction_block_number IS NOT NULL
           AND s.block_hash IS NOT NULL
           AND pg_catalog.lower(pg_catalog.regexp_replace(pg_catalog.btrim(s.block_hash), '^0x', '', 'i')) ~ '^[0-9a-f]{64}$'
           AND (
             (NEW.operation_type = 'SWEEP'
              AND pg_catalog.upper(s.asset_code) = pg_catalog.upper(NEW.asset_code)
              AND s.token_contract IS NOT DISTINCT FROM NEW.token_contract)
             OR NEW.operation_type IN ('GAS_FUNDING', 'RESOURCE_DELEGATION', 'RESOURCE_UNDELEGATION')
           )
           AND EXISTS (
             SELECT 1
               FROM public.sweep_operations AS so
              WHERE so.id::text = pg_catalog.regexp_replace(NEW.operation_id, '^[^-]+-', '')
                AND so.deposit_id::text = s.operation_id
                AND (
                  pg_catalog.upper(so.network) = pg_catalog.upper(NEW.network_code)
                  OR (pg_catalog.upper(NEW.network_code) = 'ERC20' AND pg_catalog.upper(so.network) = 'ETH')
                  OR (pg_catalog.upper(NEW.network_code) = 'BEP20' AND pg_catalog.upper(so.network) IN ('BSC', 'BNB'))
                  OR (pg_catalog.upper(NEW.network_code) = 'TRC20' AND pg_catalog.upper(so.network) IN ('TRON', 'TRX'))
                )
                AND pg_catalog.upper(so.asset_symbol) = pg_catalog.upper(s.asset_code)
                AND so.worker_id IS NOT NULL
                AND so.lease_expires_at IS NOT NULL
                AND so.lease_expires_at > v_now
                AND (
                  (
                    NEW.operation_type <> 'RESOURCE_UNDELEGATION'
                    AND pg_catalog.upper(so.status) IN ('CLAIMED', 'GAS_FUNDING', 'GAS_FUNDED')
                  )
                  OR (
                    NEW.operation_type = 'RESOURCE_UNDELEGATION'
                    AND pg_catalog.upper(so.status) IN ('READY_TO_BROADCAST', 'BROADCASTED', 'RECOVERY_REQUIRED')
                  )
                )
                AND (
                  CASE
                    WHEN pg_catalog.upper(NEW.network_code) IN ('ERC20', 'BEP20')
                    THEN pg_catalog.lower(pg_catalog.btrim(so.deposit_address))
                    ELSE pg_catalog.btrim(so.deposit_address)
                  END
                ) = (
                  CASE
                    WHEN pg_catalog.upper(NEW.network_code) IN ('ERC20', 'BEP20')
                    THEN pg_catalog.lower(pg_catalog.btrim(s.transaction_focus_address))
                    ELSE pg_catalog.btrim(s.transaction_focus_address)
                  END
                )
                AND (
                  (
                    NEW.operation_type = 'SWEEP'
                    AND pg_catalog.upper(s.asset_code) = pg_catalog.upper(NEW.asset_code)
                    AND s.token_contract IS NOT DISTINCT FROM NEW.token_contract
                    AND (
                      CASE
                        WHEN pg_catalog.upper(NEW.network_code) IN ('ERC20', 'BEP20')
                        THEN pg_catalog.lower(pg_catalog.btrim(NEW.source_address))
                        ELSE pg_catalog.btrim(NEW.source_address)
                      END
                    ) = (
                      CASE
                        WHEN pg_catalog.upper(NEW.network_code) IN ('ERC20', 'BEP20')
                        THEN pg_catalog.lower(pg_catalog.btrim(so.deposit_address))
                        ELSE pg_catalog.btrim(so.deposit_address)
                      END
                    )
                  )
                  OR
                  (
                    NEW.operation_type = 'GAS_FUNDING'
                    AND NEW.token_contract IS NULL
                    AND pg_catalog.upper(NEW.asset_code) = CASE
                      WHEN pg_catalog.upper(NEW.network_code) = 'BEP20' THEN 'BNB'
                      WHEN pg_catalog.upper(NEW.network_code) = 'TRC20' THEN 'TRX'
                      ELSE 'ETH'
                    END
                    AND NEW.amount_base_units ~ '^[0-9]+$'
                    AND EXISTS (
                      SELECT 1
                        FROM public.gas_funding_operations AS gas
                       WHERE gas.sweep_id = so.id
                         AND gas.status = 'PENDING'
                         AND gas.worker_id = so.worker_id
                         AND gas.amount_allocated > 0
                         AND (
                           CASE
                             WHEN pg_catalog.upper(NEW.network_code) = 'ERC20' AND pg_catalog.upper(gas.network) = 'ETH' THEN TRUE
                             WHEN pg_catalog.upper(NEW.network_code) = 'BEP20' AND pg_catalog.upper(gas.network) IN ('BSC', 'BNB', 'BEP20') THEN TRUE
                             WHEN pg_catalog.upper(NEW.network_code) = 'TRC20' AND pg_catalog.upper(gas.network) IN ('TRON', 'TRX', 'TRC20') THEN TRUE
                             ELSE pg_catalog.upper(gas.network) = pg_catalog.upper(NEW.network_code)
                           END
                         )
                         AND (
                           CASE
                             WHEN pg_catalog.upper(NEW.network_code) IN ('ERC20', 'BEP20')
                             THEN pg_catalog.lower(pg_catalog.btrim(gas.deposit_address))
                             ELSE pg_catalog.btrim(gas.deposit_address)
                           END
                         ) = (
                           CASE
                             WHEN pg_catalog.upper(NEW.network_code) IN ('ERC20', 'BEP20')
                             THEN pg_catalog.lower(pg_catalog.btrim(NEW.destination_address))
                             ELSE pg_catalog.btrim(NEW.destination_address)
                           END
                         )
                         AND (
                           CASE
                             WHEN pg_catalog.upper(NEW.network_code) IN ('ERC20', 'BEP20')
                             THEN pg_catalog.lower(pg_catalog.btrim(COALESCE(gas.funding_wallet_address, '')))
                             ELSE pg_catalog.btrim(COALESCE(gas.funding_wallet_address, ''))
                           END
                         ) = (
                           CASE
                             WHEN pg_catalog.upper(NEW.network_code) IN ('ERC20', 'BEP20')
                             THEN pg_catalog.lower(pg_catalog.btrim(NEW.source_address))
                             ELSE pg_catalog.btrim(NEW.source_address)
                           END
                         )
                         AND NEW.amount_base_units::numeric =
                           gas.amount_allocated * CASE
                             WHEN pg_catalog.upper(NEW.network_code) = 'TRC20' THEN 1000000::numeric
                             ELSE 1000000000000000000::numeric
                           END
                    )
                  )
                  OR
                  (
                    NEW.operation_type = 'RESOURCE_DELEGATION'
                    AND pg_catalog.upper(NEW.network_code) = 'TRC20'
                    AND pg_catalog.upper(NEW.asset_code) = 'TRX'
                    AND NEW.token_contract IS NULL
                    AND NEW.amount_base_units ~ '^[0-9]+$'
                    AND EXISTS (
                      SELECT 1
                        FROM public.resource_delegation_operations AS resource
                       WHERE resource.sweep_id = so.id
                         AND resource.status = 'PENDING'
                         AND resource.pool_address = NEW.source_address
                         AND resource.receiver_address = NEW.destination_address
                         AND resource.delegated_amount_sun::numeric = NEW.amount_base_units::numeric
                    )
                  )
                  OR
                  (
                    NEW.operation_type = 'RESOURCE_UNDELEGATION'
                    AND pg_catalog.upper(NEW.network_code) = 'TRC20'
                    AND pg_catalog.upper(NEW.asset_code) = 'TRX'
                    AND NEW.token_contract IS NULL
                    AND NEW.amount_base_units ~ '^[0-9]+$'
                    AND EXISTS (
                      SELECT 1
                        FROM public.resource_delegation_operations AS resource
                       WHERE resource.sweep_id = so.id
                         AND resource.status = 'DELEGATED'
                         AND resource.pool_address = NEW.source_address
                         AND resource.receiver_address = NEW.destination_address
                         AND resource.delegated_amount_sun::numeric = NEW.amount_base_units::numeric
                    )
                  )
                )
           )
         )
       )
  ) INTO v_kyt_valid;

  IF NOT v_kyt_valid THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_KYT_GATE_FAILED'
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.guard_onchain_deposit_credit_requires_kyt()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_needs_kyt BOOLEAN := FALSE;
  v_has_approval BOOLEAN := FALSE;
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_deposit_block_hash TEXT;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_needs_kyt := pg_catalog.upper(pg_catalog.btrim(COALESCE(NEW.status, ''))) IN ('CONFIRMED', 'CREDITED');
  ELSE
    v_needs_kyt :=
      pg_catalog.upper(pg_catalog.btrim(COALESCE(OLD.status, ''))) NOT IN ('CONFIRMED', 'CREDITED')
      AND pg_catalog.upper(pg_catalog.btrim(COALESCE(NEW.status, ''))) IN ('CONFIRMED', 'CREDITED');
  END IF;

  IF NOT v_needs_kyt THEN
    RETURN NEW;
  END IF;

  v_deposit_block_hash := pg_catalog.lower(
    pg_catalog.regexp_replace(pg_catalog.btrim(COALESCE(NEW.block_hash, '')), '^0x', '', 'i')
  );
  IF v_deposit_block_hash !~ '^[0-9a-f]{64}$'
     OR NEW.block_number IS NULL
     OR NEW.block_number <= 0 THEN
    RAISE EXCEPTION 'ONCHAIN_KYT_APPROVAL_REQUIRED: verified canonical block identity is missing.'
      USING ERRCODE = '23514';
  END IF;

  SELECT EXISTS (
    SELECT 1
      FROM public.onchain_kyt_screenings AS screening
     WHERE screening.operation_type = 'deposit'
       AND screening.operation_id = NEW.id
       AND screening.user_id = NEW.user_id
       AND pg_catalog.upper(screening.network_code) = pg_catalog.upper(NEW.network)
       AND pg_catalog.upper(screening.asset_code) = pg_catalog.upper(NEW.asset_symbol)
       AND pg_catalog.lower(screening.tx_hash) = pg_catalog.lower(NEW.tx_hash)
       AND screening.provider_name = 'publicaml'
       AND screening.decision = 'APPROVED'
       AND screening.canonical_outcome = 'APPROVED'
       AND screening.partial_evidence IS FALSE
       AND screening.deprecated_endpoint_detected IS FALSE
       AND COALESCE(pg_catalog.cardinality(screening.warnings), 0) = 0
       AND pg_catalog.lower(pg_catalog.btrim(COALESCE(screening.raw_response_sha256, ''))) ~ '^[0-9a-f]{64}$'
       AND NULLIF(pg_catalog.btrim(COALESCE(screening.screening_reference, '')), '') IS NOT NULL
       AND NULLIF(pg_catalog.btrim(COALESCE(screening.policy_version, '')), '') IS NOT NULL
       AND NULLIF(pg_catalog.btrim(COALESCE(screening.provider_contract_version, '')), '') IS NOT NULL
       AND screening.block_hash IS NOT NULL
       AND pg_catalog.lower(
         pg_catalog.regexp_replace(pg_catalog.btrim(screening.block_hash), '^0x', '', 'i')
       ) = v_deposit_block_hash
       AND pg_catalog.btrim(COALESCE(screening.transaction_screening_reference, '')) <> ''
       AND screening.transaction_risk_score IS NOT NULL
       AND screening.transaction_risk_level IS NOT NULL
       AND screening.transaction_decision = 'allow'
       AND screening.transaction_block_number = NEW.block_number
       AND pg_catalog.lower(COALESCE(screening.transaction_focus_address, '')) =
           pg_catalog.lower(COALESCE(NEW.to_address, NEW.address, ''))
       AND screening.evaluated_at >= v_now - INTERVAL '15 minutes'
       AND screening.evaluated_at <= v_now + INTERVAL '2 minutes'
       AND screening.expires_at IS NOT NULL
       AND screening.expires_at > v_now
       AND EXISTS (
         SELECT 1
           FROM public.deposits AS credited_deposit
          WHERE credited_deposit.user_id = NEW.user_id
            AND pg_catalog.lower(credited_deposit.tx_hash) = pg_catalog.lower(NEW.tx_hash)
            AND pg_catalog.upper(credited_deposit.chain) = pg_catalog.upper(NEW.network)
            AND pg_catalog.upper(credited_deposit.token_symbol) = pg_catalog.upper(NEW.asset_symbol)
            AND pg_catalog.upper(COALESCE(credited_deposit.asset, '')) = pg_catalog.upper(NEW.asset_symbol)
            AND credited_deposit.amount = NEW.amount
            AND (
              CASE
                WHEN pg_catalog.upper(NEW.network) IN ('ETH', 'ERC20', 'BEP20')
                THEN pg_catalog.lower(pg_catalog.btrim(credited_deposit.to_address))
                ELSE pg_catalog.btrim(credited_deposit.to_address)
              END
            ) = (
              CASE
                WHEN pg_catalog.upper(NEW.network) IN ('ETH', 'ERC20', 'BEP20')
                THEN pg_catalog.lower(pg_catalog.btrim(COALESCE(NEW.to_address, NEW.address)))
                ELSE pg_catalog.btrim(COALESCE(NEW.to_address, NEW.address))
              END
            )
            AND credited_deposit.output_index = NEW.output_index
            AND credited_deposit.block_number = NEW.block_number
            AND (
              pg_catalog.upper(NEW.network) IN ('BTC', 'LTC')
              OR EXISTS (
                SELECT 1
                  FROM pg_catalog.unnest(screening.counterparty_addresses) AS source(address)
                 WHERE pg_catalog.lower(pg_catalog.btrim(source.address)) =
                       pg_catalog.lower(pg_catalog.btrim(credited_deposit.from_address))
              )
            )
       )
  )
  INTO v_has_approval;

  IF NOT v_has_approval THEN
    RAISE EXCEPTION 'ONCHAIN_KYT_APPROVAL_REQUIRED: complete recent matching PublicAML address and transaction approvals with exact block identity are required.'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.bind_pending_deposit_block_identity(UUID, TEXT, TEXT, TEXT, INTEGER, BIGINT, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bind_pending_deposit_block_identity(UUID, TEXT, TEXT, TEXT, INTEGER, BIGINT, TEXT)
  TO service_role;

COMMIT;
