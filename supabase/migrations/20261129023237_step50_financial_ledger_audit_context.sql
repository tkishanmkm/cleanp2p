-- Step50: standard actor, reason, reference and immutable idempotency context
-- for active financial ledger writers; also correct withdrawal-reservation deltas
-- consumed by the Step49 per-wallet reconciliation RPC.
BEGIN;

CREATE OR REPLACE FUNCTION public.attach_ledger_audit_context(
  p_metadata jsonb,
  p_actor_type text,
  p_actor_id text,
  p_reason_code text,
  p_reason text,
  p_reference_type text,
  p_reference_id text,
  p_idempotency_key text
)
RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $function$
BEGIN
  IF p_actor_type IS NULL
     OR p_actor_type NOT IN ('user', 'admin', 'system', 'blockchain_provider')
     OR nullif(pg_catalog.btrim(coalesce(p_actor_id, '')), '') IS NULL
     OR pg_catalog.length(p_actor_id) > 180
     OR p_reason_code IS NULL
     OR p_reason_code !~ '^[a-z][a-z0-9_]{1,63}$'
     OR nullif(pg_catalog.btrim(coalesce(p_reason, '')), '') IS NULL
     OR pg_catalog.length(p_reason) > 1000
     OR p_reference_type IS NULL
     OR p_reference_type !~ '^[a-z][a-z0-9_]{1,63}$'
     OR nullif(pg_catalog.btrim(coalesce(p_reference_id, '')), '') IS NULL
     OR pg_catalog.length(p_reference_id) > 180
     OR p_idempotency_key IS NULL
     OR p_idempotency_key !~ '^[A-Za-z0-9._:-]{8,180}$' THEN
    RAISE EXCEPTION 'Financial ledger audit context is incomplete or invalid'
      USING ERRCODE = '22023';
  END IF;

  RETURN coalesce(p_metadata, '{}'::jsonb) || pg_catalog.jsonb_build_object(
    'actor_type', p_actor_type,
    'actor_id', p_actor_id,
    'reason_code', p_reason_code,
    'reason', p_reason,
    'reference_type', p_reference_type,
    'reference_id', p_reference_id,
    'idempotency_key', p_idempotency_key
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.attach_ledger_audit_context(jsonb,text,text,text,text,text,text,text)
  FROM PUBLIC, anon, authenticated, supabase_auth_admin;
GRANT EXECUTE ON FUNCTION public.attach_ledger_audit_context(jsonb,text,text,text,text,text,text,text)
  TO service_role, postgres;

CREATE TEMP TABLE pg_temp._step50_rpc_patches (
  signature text NOT NULL,
  old_text text NOT NULL,
  new_text text NOT NULL,
  expected_count integer NOT NULL DEFAULT 1
) ON COMMIT DROP;

-- Shared platform-ledger helper: add stable system audit context and compare it
-- on an idempotent replay, not only the numeric/reference columns.
INSERT INTO pg_temp._step50_rpc_patches VALUES
(
 'public.record_platform_ledger_entry(text,text,numeric,text,uuid,text,text,text,text,text,jsonb)',
 $old$    v_existing RECORD;
    v_new_id UUID;$old$,
 $new$    v_existing RECORD;
    v_new_id UUID;
    v_metadata JSONB;$new$, 1
),
(
 'public.record_platform_ledger_entry(text,text,numeric,text,uuid,text,text,text,text,text,jsonb)',
 $old$    -- Concurrency-safe atomic insertion loop:
    LOOP$old$,
 $new$    v_metadata := public.attach_ledger_audit_context(
        COALESCE(p_metadata, '{}'::JSONB),
        'system',
        'system:record_platform_ledger_entry',
        pg_catalog.lower(p_entry_type),
        p_entry_type,
        p_ref_table,
        p_ref_id,
        p_idempotency_key
    );

    -- Concurrency-safe atomic insertion loop:
    LOOP$new$, 1
),
(
 'public.record_platform_ledger_entry(text,text,numeric,text,uuid,text,text,text,text,text,jsonb)',
 $old$            COALESCE(p_metadata, '{}'::JSONB)$old$,
 $new$            v_metadata$new$, 1
),
(
 'public.record_platform_ledger_entry(text,text,numeric,text,uuid,text,text,text,text,text,jsonb)',
 $old$               OR v_existing.tx_hash IS DISTINCT FROM p_tx_hash
            THEN$old$,
 $new$               OR v_existing.tx_hash IS DISTINCT FROM p_tx_hash
               OR v_existing.metadata->>'actor_type' IS DISTINCT FROM v_metadata->>'actor_type'
               OR v_existing.metadata->>'actor_id' IS DISTINCT FROM v_metadata->>'actor_id'
               OR v_existing.metadata->>'reason_code' IS DISTINCT FROM v_metadata->>'reason_code'
               OR v_existing.metadata->>'reference_type' IS DISTINCT FROM v_metadata->>'reference_type'
               OR v_existing.metadata->>'reference_id' IS DISTINCT FROM v_metadata->>'reference_id'
               OR v_existing.metadata->>'idempotency_key' IS DISTINCT FROM v_metadata->>'idempotency_key'
            THEN$new$, 1
);

-- Confirmed deposit credit: actor is the named chain/provider, not a fabricated
-- customer or operator; the deposit record is the audit reference.
INSERT INTO pg_temp._step50_rpc_patches VALUES
(
 'public.process_deposit_atomic(text,text,text,numeric,text,integer,bigint,text,text,integer,text)',
 $old$        metadata,
        created_at,
        asset,
        chain,
        status
    )
    VALUES ($old$,
 $new$        metadata,
        created_at,
        asset,
        chain,
        status,
        idempotency_key
    )
    VALUES ($new$, 1
),
(
 'public.process_deposit_atomic(text,text,text,numeric,text,integer,bigint,text,text,integer,text)',
 $old$        jsonb_build_object(
            'network', v_network,
            'address', v_address,
            'from_address', NULLIF(v_from_address, ''),
            'contract_address', v_contract,
            'confirmations', v_effective_confirmations,
            'required_confirmations', v_required_confirmations,
            'block_number', p_block_number,
            'output_index', p_output_index,
            'provider', p_provider
        ),
        NOW(),
        v_asset,
        v_network,
        'completed'
    )
    RETURNING id INTO v_ledger_id;$old$,
 $new$        public.attach_ledger_audit_context(
            jsonb_build_object(
                'network', v_network,
                'address', v_address,
                'from_address', NULLIF(v_from_address, ''),
                'contract_address', v_contract,
                'confirmations', v_effective_confirmations,
                'required_confirmations', v_required_confirmations,
                'block_number', p_block_number,
                'output_index', p_output_index,
                'provider', p_provider
            ),
            'system',
            'deposit_ingest_service',
            'onchain_deposit_credited',
            'Deposit ingestion service credited a confirmed on-chain deposit',
            'deposits',
            v_deposit_id::text,
            'deposit_credit:' || v_deposit_id::text
        ),
        NOW(),
        v_asset,
        v_network,
        'completed',
        'deposit_credit:' || v_deposit_id::text
    )
    RETURNING id INTO v_ledger_id;$new$, 1
);

-- Internal transfer: both legs identify the sender as the initiating actor;
-- each ledger event has its own stable event key, distinct from the request key.
INSERT INTO pg_temp._step50_rpc_patches VALUES
(
 'public.execute_internal_transfer(uuid,text,text,numeric,text)',
 $old$        metadata,
        created_at
    ) VALUES ($old$,
 $new$        metadata,
        created_at,
        idempotency_key
    ) VALUES ($new$, 2
),
(
 'public.execute_internal_transfer(uuid,text,text,numeric,text)',
 $old$        jsonb_build_object(
            'transfer_id', v_transfer_id,
            'public_id', v_public_id,
            'recipient_id', v_recipient_id,
            'recipient_username', v_recipient_name,
            'recipient_amount', v_recipient_amount,
            'fee_amount', v_fee_amount,
            'fee_rate', v_fee_rate,
            'total_deduction', v_total_deduction,
            'direction', 'SENT',
            'idempotency_key', v_clean_idempotency
        ),
        NOW()
    );$old$,
 $new$        public.attach_ledger_audit_context(
            jsonb_build_object(
                'transfer_id', v_transfer_id,
                'public_id', v_public_id,
                'recipient_id', v_recipient_id,
                'recipient_username', v_recipient_name,
                'recipient_amount', v_recipient_amount,
                'fee_amount', v_fee_amount,
                'fee_rate', v_fee_rate,
                'total_deduction', v_total_deduction,
                'direction', 'SENT',
                'request_idempotency_key', v_clean_idempotency
            ),
            'user', p_sender_id::text, 'internal_transfer_sent',
            'Internal transfer sent by account owner',
            'transfers', v_transfer_id::text, 'transfer_sent:' || v_transfer_id::text
        ),
        NOW(),
        'transfer_sent:' || v_transfer_id::text
    );$new$, 1
),
(
 'public.execute_internal_transfer(uuid,text,text,numeric,text)',
 $old$        jsonb_build_object(
            'transfer_id', v_transfer_id,
            'public_id', v_public_id,
            'sender_id', p_sender_id,
            'sender_username', v_sender_name,
            'recipient_amount', v_recipient_amount,
            'fee_amount', v_fee_amount,
            'fee_rate', v_fee_rate,
            'total_deduction', v_total_deduction,
            'direction', 'RECEIVED',
            'idempotency_key', v_clean_idempotency
        ),
        NOW()
    );$old$,
 $new$        public.attach_ledger_audit_context(
            jsonb_build_object(
                'transfer_id', v_transfer_id,
                'public_id', v_public_id,
                'sender_id', p_sender_id,
                'sender_username', v_sender_name,
                'recipient_amount', v_recipient_amount,
                'fee_amount', v_fee_amount,
                'fee_rate', v_fee_rate,
                'total_deduction', v_total_deduction,
                'direction', 'RECEIVED',
                'request_idempotency_key', v_clean_idempotency
            ),
            'user', p_sender_id::text, 'internal_transfer_received',
            'Internal transfer received by designated recipient',
            'transfers', v_transfer_id::text, 'transfer_received:' || v_transfer_id::text
        ),
        NOW(),
        'transfer_received:' || v_transfer_id::text
    );$new$, 1
),
(
 'public.execute_internal_transfer(uuid,text,text,numeric,text)',
 $old$        jsonb_build_object(
                'transfer_id', v_transfer_id,
                'public_id', v_public_id,
                'sender_id', p_sender_id,
                'recipient_id', v_recipient_id,
                'recipient_amount', v_recipient_amount,
                'fee_amount', v_fee_amount,
                'fee_rate', v_fee_rate,
                'total_deduction', v_total_deduction,
                'asset', v_asset_clean,
                'original_idempotency_key', v_clean_idempotency
            ),$old$,
 $new$        public.attach_ledger_audit_context(
                jsonb_build_object(
                    'transfer_id', v_transfer_id,
                    'public_id', v_public_id,
                    'sender_id', p_sender_id,
                    'recipient_id', v_recipient_id,
                    'recipient_amount', v_recipient_amount,
                    'fee_amount', v_fee_amount,
                    'fee_rate', v_fee_rate,
                    'total_deduction', v_total_deduction,
                    'asset', v_asset_clean,
                    'original_idempotency_key', v_clean_idempotency
                ),
                'user', p_sender_id::text, 'internal_transfer_fee_collected',
                'Internal transfer fee collected',
                'transfers', v_transfer_id::text, 'fee_transfer_' || v_transfer_id::text
            ),$new$, 1
);

-- P2P escrow initiation: the authenticated/trusted caller is the actor.
INSERT INTO pg_temp._step50_rpc_patches VALUES
(
 'public.initiate_trade_with_escrow(text,numeric,numeric,text,numeric,text,text,text,uuid)',
 $old$        metadata,
        status
    ) VALUES ($old$,
 $new$        metadata,
        status,
        idempotency_key
    ) VALUES ($new$, 1
),
(
 'public.initiate_trade_with_escrow(text,numeric,numeric,text,numeric,text,text,text,uuid)',
 $old$        jsonb_build_object(
            'action', 'escrow_lock',
            'trade_id', v_trade_id,
            'escrow_fee', v_escrow_fee,
            'crypto_amount', v_crypto_amount,
            'total_escrow', v_total_escrow
        ),
        'completed'
    );$old$,
 $new$        public.attach_ledger_audit_context(
            jsonb_build_object(
                'action', 'escrow_lock',
                'trade_id', v_trade_id,
                'escrow_fee', v_escrow_fee,
                'crypto_amount', v_crypto_amount,
                'total_escrow', v_total_escrow,
                'request_idempotency_key', v_clean_idempotency
            ),
            CASE WHEN v_is_caller_admin THEN 'admin' ELSE 'user' END,
            v_effective_caller::text,
            'p2p_trade_escrow_locked',
            'P2P trade initiated and escrow locked',
            'trades', v_trade_id::text,
            'trade_escrow_lock:' || v_trade_id::text
        ),
        'completed',
        'trade_escrow_lock:' || v_trade_id::text
    );$new$, 1
);

-- P2P escrow release: user/admin actor is the actual authenticated caller.
INSERT INTO pg_temp._step50_rpc_patches VALUES
(
 'public.release_trade_escrow(uuid,uuid)',
 $old$        metadata,
        status
    ) VALUES ($old$,
 $new$        metadata,
        status,
        idempotency_key
    ) VALUES ($new$, 2
),
(
 'public.release_trade_escrow(uuid,uuid)',
 $old$        jsonb_build_object(
            'action', 'escrow_release_seller',
            'trade_id', p_trade_id,
            'released_escrow', v_total_escrow
        ),
        'completed'
    );$old$,
 $new$        public.attach_ledger_audit_context(
            jsonb_build_object(
                'action', 'escrow_release_seller',
                'trade_id', p_trade_id,
                'released_escrow', v_total_escrow
            ),
            CASE WHEN v_is_admin THEN 'admin' ELSE 'user' END,
            v_effective_caller::text,
            'p2p_trade_escrow_released',
            'P2P escrow released to seller',
            'trades', p_trade_id::text, 'trade_release_seller:' || p_trade_id::text
        ),
        'completed',
        'trade_release_seller:' || p_trade_id::text
    );$new$, 1
),
(
 'public.release_trade_escrow(uuid,uuid)',
 $old$        jsonb_build_object(
            'action', 'escrow_release_buyer',
            'trade_id', p_trade_id,
            'credited_amount', v_trade.crypto_amount
        ),
        'completed'
    );$old$,
 $new$        public.attach_ledger_audit_context(
            jsonb_build_object(
                'action', 'escrow_release_buyer',
                'trade_id', p_trade_id,
                'credited_amount', v_trade.crypto_amount
            ),
            CASE WHEN v_is_admin THEN 'admin' ELSE 'user' END,
            v_effective_caller::text,
            'p2p_trade_escrow_released',
            'P2P escrow released to buyer',
            'trades', p_trade_id::text, 'trade_release_buyer:' || p_trade_id::text
        ),
        'completed',
        'trade_release_buyer:' || p_trade_id::text
    );$new$, 1
);

-- P2P cancellation refund: preserve the supplied reason and actual caller.
INSERT INTO pg_temp._step50_rpc_patches VALUES
(
 'public.cancel_p2p_trade(uuid,uuid,text)',
 $old$        metadata,
        status
    ) VALUES ($old$,
 $new$        metadata,
        status,
        idempotency_key
    ) VALUES ($new$, 1
),
(
 'public.cancel_p2p_trade(uuid,uuid,text)',
 $old$        jsonb_build_object(
            'action', 'escrow_cancel_refund',
            'trade_id', p_trade_id,
            'refunded_escrow', v_total_escrow,
            'reason', p_reason
        ),
        'completed'
    );$old$,
 $new$        public.attach_ledger_audit_context(
            jsonb_build_object(
                'action', 'escrow_cancel_refund',
                'trade_id', p_trade_id,
                'refunded_escrow', v_total_escrow
            ),
            CASE WHEN v_is_admin THEN 'admin' ELSE 'user' END,
            v_effective_caller::text,
            'p2p_trade_escrow_refunded',
            coalesce(nullif(pg_catalog.btrim(p_reason), ''), 'Trade escrow cancellation refund'),
            'trades', p_trade_id::text, 'trade_cancel_refund:' || p_trade_id::text
        ),
        'completed',
        'trade_cancel_refund:' || p_trade_id::text
    );$new$, 1
);

-- Explicit single-trade expiry route: the actor is the system worker or the
-- authenticated administrator that invoked the expiry endpoint.
INSERT INTO pg_temp._step50_rpc_patches VALUES
(
 'public.expire_p2p_trade(uuid)',
 $old$        metadata,
        status
    )
    VALUES ($old$,
 $new$        metadata,
        status,
        idempotency_key
    )
    VALUES ($new$, 1
),
(
 'public.expire_p2p_trade(uuid)',
 $old$        jsonb_build_object(
            'action', 'escrow_expire_refund',
            'trade_id', p_trade_id,
            'refunded_escrow', v_total_escrow
        ),
        'completed'
    );$old$,
 $new$        public.attach_ledger_audit_context(
            jsonb_build_object(
                'action', 'escrow_expire_refund',
                'trade_id', p_trade_id,
                'refunded_escrow', v_total_escrow
            ),
            CASE WHEN v_is_service_role THEN 'system' ELSE 'admin' END,
            coalesce(v_auth_uid::text, 'system:expire_p2p_trade'),
            'p2p_trade_expired',
            'Payment window expired; escrow returned to seller',
            'trades', p_trade_id::text, 'trade_expire:' || p_trade_id::text
        ),
        'completed',
        'trade_expire:' || p_trade_id::text
    );$new$, 1
);

-- Withdrawal reservation: request_withdrawal is called only by the idempotent
-- server wrapper. Its positive gross amount is a reservation event; the exact
-- available-balance delta is the negative metadata.available_delta value.
INSERT INTO pg_temp._step50_rpc_patches VALUES
(
 'public.request_withdrawal(uuid,text,text,numeric,numeric,text,numeric)',
 $old$      'in_withdrawal_after', v_in_withdrawal,
      'network', v_network
    ),$old$,
 $new$      'in_withdrawal_after', v_in_withdrawal,
      'network', v_network
    ) || pg_catalog.jsonb_build_object(
      'actor_type', 'user',
      'actor_id', p_user_id::text,
      'reason_code', 'user_withdrawal_requested',
      'reason', 'Customer requested an on-chain withdrawal',
      'reference_type', 'onchain_withdrawals',
      'reference_id', v_withdrawal_id::text,
      'idempotency_key', 'wreserve_' || v_withdrawal_id::text
    ),$new$, 1
);

-- Withdrawal completion and verified-revert refund are system settlement events.
INSERT INTO pg_temp._step50_rpc_patches VALUES
(
 'public.complete_onchain_withdrawal(uuid,text,numeric,text)',
 $old$      'actual_gas_amount', coalesce(p_actual_gas_amount, 0),
      'gas_asset', v_gas_asset
    ),$old$,
 $new$      'actual_gas_amount', coalesce(p_actual_gas_amount, 0),
      'gas_asset', v_gas_asset,
      'actor_type', 'system',
      'actor_id', 'withdrawal_confirmation_worker',
      'reason_code', 'withdrawal_confirmed_onchain',
      'reason', 'On-chain withdrawal reached confirmed completion',
      'reference_type', 'onchain_withdrawals',
      'reference_id', p_withdrawal_id::text,
      'idempotency_key', 'wcomplete_' || p_withdrawal_id::text
    ),$new$, 1
),
(
 'public.process_failed_withdrawal(uuid,text,numeric,text,boolean)',
 $old$      'actual_gas_amount', coalesce(p_actual_gas_amount, 0),
      'gas_asset', v_gas_asset
    ),$old$,
 $new$      'actual_gas_amount', coalesce(p_actual_gas_amount, 0),
      'gas_asset', v_gas_asset,
      'actor_type', 'system',
      'actor_id', 'withdrawal_recovery_worker',
      'reason_code', 'withdrawal_failure_refund',
      'reason', v_reason,
      'reference_type', 'onchain_withdrawals',
      'reference_id', p_withdrawal_id::text,
      'idempotency_key', 'wrefund_' || p_withdrawal_id::text
    ),$new$, 1
);

-- Administrator rejection: actor, explicit reason, withdrawal reference and
-- ledger idempotency key are also written to admin_audit_logs.
INSERT INTO pg_temp._step50_rpc_patches VALUES
(
 'public.reject_withdrawal_pending_approval(uuid,uuid,text)',
 $old$      'reason', v_reason,
      'admin_id', p_admin_id
    ),$old$,
 $new$      'reason', v_reason,
      'admin_id', p_admin_id,
      'actor_type', 'admin',
      'actor_id', p_admin_id::text,
      'reason_code', 'admin_withdrawal_rejected',
      'reference_type', 'onchain_withdrawals',
      'reference_id', p_withdrawal_id::text,
      'idempotency_key', 'wreject_' || p_withdrawal_id::text
    ),$new$, 1
),
(
 'public.admin_adjust_wallet_asset_balance(uuid,uuid,text,text,numeric,text,text)',
 $old$    pg_catalog.jsonb_build_object(
      'event', 'admin_wallet_balance_adjustment',
      'actor_type', 'admin',
      'admin_id', p_admin_id,
      'reason', v_reason,
      'action', v_action,
      'asset', v_asset,
      'amount', p_amount,
      'old_balance', v_current_balance,
      'new_balance', v_new_balance,
      'idempotency_key', p_idempotency_key
    ),$old$,
 $new$    pg_catalog.jsonb_build_object(
      'event', 'admin_wallet_balance_adjustment',
      'actor_type', 'admin',
      'admin_id', p_admin_id,
      'reason', v_reason,
      'action', v_action,
      'asset', v_asset,
      'amount', p_amount,
      'old_balance', v_current_balance,
      'new_balance', v_new_balance,
      'idempotency_key', p_idempotency_key,
      'actor_id', p_admin_id::text,
      'reason_code', 'admin_wallet_balance_adjustment',
      'reference_type', 'wallet_assets',
      'reference_id', v_reference
    ),$new$, 1
);

DO $apply_step50_rpc_patches$
DECLARE
  v_signature text;
  v_definition text;
  v_before text;
  v_patch record;
  v_count integer;
BEGIN
  FOR v_signature IN
    SELECT DISTINCT signature FROM pg_temp._step50_rpc_patches ORDER BY signature
  LOOP
    v_definition := pg_catalog.replace(
      pg_catalog.pg_get_functiondef(pg_catalog.to_regprocedure(v_signature)),
      chr(13),
      ''
    );

    FOR v_patch IN
      SELECT old_text,new_text,expected_count
      FROM pg_temp._step50_rpc_patches
      WHERE signature = v_signature
      ORDER BY ctid
    LOOP
      v_count := (
        pg_catalog.length(v_definition)
        - pg_catalog.length(pg_catalog.replace(v_definition, v_patch.old_text, ''))
      ) / pg_catalog.length(v_patch.old_text);

      IF v_count <> v_patch.expected_count THEN
        RAISE EXCEPTION
          'Step50 migration aborted: expected % occurrence(s) of target snippet in %, found %',
          v_patch.expected_count,v_signature,v_count;
      END IF;

      v_before := v_definition;
      v_definition := pg_catalog.replace(v_definition, v_patch.old_text, v_patch.new_text);
      IF v_definition IS NOT DISTINCT FROM v_before THEN
        RAISE EXCEPTION 'Step50 migration patch made no change in %',v_signature;
      END IF;
    END LOOP;

    EXECUTE v_definition;
  END LOOP;
END;
$apply_step50_rpc_patches$;

-- Ensure every platform-fee row has a complete standard audit context.
CREATE OR REPLACE FUNCTION public.enforce_platform_ledger_audit_context()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  IF nullif(pg_catalog.btrim(coalesce(NEW.metadata->>'actor_type','')), '') IS NULL
     OR nullif(pg_catalog.btrim(coalesce(NEW.metadata->>'actor_id','')), '') IS NULL
     OR nullif(pg_catalog.btrim(coalesce(NEW.metadata->>'reason_code','')), '') IS NULL
     OR NEW.metadata->>'reference_type' IS DISTINCT FROM NEW.ref_table
     OR NEW.metadata->>'reference_id' IS DISTINCT FROM NEW.ref_id
     OR NEW.metadata->>'idempotency_key' IS DISTINCT FROM NEW.idempotency_key THEN
    RAISE EXCEPTION 'Platform ledger entry requires actor, reason, reference and idempotency audit metadata'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS enforce_platform_ledger_audit_context
  ON public.platform_ledger_entries;
CREATE TRIGGER enforce_platform_ledger_audit_context
BEFORE INSERT OR UPDATE ON public.platform_ledger_entries
FOR EACH ROW EXECUTE FUNCTION public.enforce_platform_ledger_audit_context();

REVOKE ALL ON FUNCTION public.enforce_platform_ledger_audit_context()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enforce_platform_ledger_audit_context()
  TO service_role, postgres;

-- Reconcile the real reservation-writer semantics: withdrawal_pending stores
-- positive gross amount while metadata.available_delta stores the negative
-- spendable-balance change. Never sum the positive gross amount as a credit.
DO $repair_wallet_ledger_reconciliation$
DECLARE
  v_definition text;
  v_old text := $old$
                    WHEN pg_catalog.lower(le.type) = 'withdrawal'
                     AND le.metadata->>'event' = 'withdrawal_completed'
                    THEN 0::numeric
                    ELSE le.amount
$old$;
  v_new text := $new$
                    WHEN pg_catalog.lower(le.type) = 'withdrawal'
                     AND le.metadata->>'event' = 'withdrawal_completed'
                    THEN 0::numeric
                    WHEN pg_catalog.lower(le.type) = 'withdrawal_pending'
                     AND le.metadata->>'event' = 'withdrawal_reserved'
                    THEN coalesce(
                      nullif(le.metadata->>'available_delta', '')::numeric,
                      -le.amount
                    )
                    ELSE le.amount
$new$;
BEGIN
  v_definition := pg_catalog.replace(
    pg_catalog.pg_get_functiondef(
      'public.get_wallet_ledger_reconciliation(text)'::regprocedure
    ),
    chr(13),
    ''
  );
  IF (
    pg_catalog.length(v_definition)
    - pg_catalog.length(pg_catalog.replace(v_definition,v_old,''))
  ) / pg_catalog.length(v_old) <> 1 THEN
    RAISE EXCEPTION 'Step50 reconciliation patch did not find exactly one withdrawal lifecycle CASE';
  END IF;
  v_definition := pg_catalog.replace(v_definition,v_old,v_new);
  EXECUTE v_definition;
END;
$repair_wallet_ledger_reconciliation$;

NOTIFY pgrst, 'reload schema';
COMMIT;
