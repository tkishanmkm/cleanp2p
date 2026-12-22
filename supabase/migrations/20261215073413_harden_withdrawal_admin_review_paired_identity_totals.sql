-- Forward-only paired withdrawal identity and total-deduction guard.
-- Candidate hardening for the deployed service-only approval/rejection RPCs.
-- MUST be rehearsed against a schema-matched disposable PostgreSQL database
-- before deployment. This migration intentionally fails on function/schema drift.
BEGIN;

DO $migration$
DECLARE
  v_approve_oid regprocedure := to_regprocedure('public.approve_withdrawal(uuid,uuid)');
  v_reject_oid regprocedure := to_regprocedure('public.reject_withdrawal_pending_approval(uuid,uuid,text)');
  v_definition text;
  v_original text;
  v_anchor text;
  v_replacement text;
  v_guard text := $guard$
  -- Compare both mirror destination fields to the canonical payout destination.
  -- Do not lowercase crypto addresses: network address case rules differ.
  IF nullif(pg_catalog.btrim(coalesce(v_onchain.to_address, '')), '') IS NULL
     OR nullif(pg_catalog.btrim(coalesce(v_legacy.destination_address, '')), '') IS NULL
     OR nullif(pg_catalog.btrim(coalesce(v_legacy.to_address, '')), '') IS NULL
     OR pg_catalog.btrim(v_legacy.destination_address)
          IS DISTINCT FROM pg_catalog.btrim(v_onchain.to_address)
     OR pg_catalog.btrim(v_legacy.to_address)
          IS DISTINCT FROM pg_catalog.btrim(v_onchain.to_address)
     OR v_legacy.user_id IS DISTINCT FROM v_onchain.user_id
     OR v_legacy.amount IS NULL
     OR v_onchain.amount IS NULL
     OR v_legacy.amount <= 0
     OR v_onchain.amount <= 0
     OR v_legacy.amount IS DISTINCT FROM v_onchain.amount
     OR pg_catalog.upper(pg_catalog.btrim(coalesce(
          nullif(v_legacy.asset_symbol, ''),
          nullif(v_legacy.asset_code, ''),
          nullif(v_legacy.token_symbol, ''),
          nullif(v_legacy.asset, ''),
          ''
        ))) IS DISTINCT FROM pg_catalog.upper(pg_catalog.btrim(coalesce(v_onchain.asset_symbol, '')))
     OR pg_catalog.upper(pg_catalog.btrim(coalesce(
          nullif(v_legacy.network_code, ''),
          nullif(v_legacy.network, ''),
          nullif(v_legacy.chain, ''),
          ''
        ))) IS DISTINCT FROM pg_catalog.upper(pg_catalog.btrim(coalesce(v_onchain.network, '')))
     OR coalesce(v_legacy.network_fee, 0) < 0
     OR coalesce((v_onchain.metadata->>'fee')::numeric, v_onchain.fee, 0) < 0
     OR coalesce(v_legacy.network_fee, 0)
          IS DISTINCT FROM coalesce((v_onchain.metadata->>'fee')::numeric, v_onchain.fee, 0)
     OR v_legacy.total_deducted IS NULL
     OR v_legacy.total_deducted <= 0
     OR v_legacy.total_deducted IS DISTINCT FROM (
          v_legacy.amount + coalesce(v_legacy.network_fee, 0)
        )
     OR v_legacy.total_deducted IS DISTINCT FROM (
          v_onchain.amount + coalesce((v_onchain.metadata->>'fee')::numeric, v_onchain.fee, 0)
        )
     OR (
          coalesce(v_onchain.metadata, '{}'::jsonb) ? 'total_deducted'
          AND (v_onchain.metadata->>'total_deducted')::numeric IS DISTINCT FROM (
            v_onchain.amount + coalesce((v_onchain.metadata->>'fee')::numeric, v_onchain.fee, 0)
          )
        )
     OR nullif(pg_catalog.btrim(coalesce(v_legacy.tx_hash, '')), '') IS NOT NULL
     OR nullif(pg_catalog.btrim(coalesce(v_legacy.txid, '')), '') IS NOT NULL
     OR nullif(pg_catalog.btrim(coalesce(v_onchain.tx_hash, '')), '') IS NOT NULL THEN
    RAISE EXCEPTION 'Canonical and mirror withdrawal identity/destination/total mismatch; reconciliation is required'
      USING ERRCODE = 'P0001',
            DETAIL = 'WITHDRAWAL_ADMIN_PAIR_MISMATCH';
  END IF;
  -- WAYONES_WITHDRAWAL_ADMIN_PAIR_IDENTITY_TOTALS_V1
$guard$;
  v_approve_owner_before text;
  v_approve_definer_before boolean;
  v_approve_config_before text[];
  v_approve_acl_before aclitem[];
  v_reject_owner_before text;
  v_reject_definer_before boolean;
  v_reject_config_before text[];
  v_reject_acl_before aclitem[];
  v_owner_after text;
  v_definer_after boolean;
  v_config_after text[];
  v_acl_after aclitem[];
  v_occurrences integer;
BEGIN
  v_guard := pg_catalog.replace(v_guard, E'\r\n', E'\n');
  IF v_approve_oid IS NULL OR v_reject_oid IS NULL THEN
    RAISE EXCEPTION 'Expected service-only withdrawal approval/rejection RPCs are missing.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='withdrawals'
      AND column_name='destination_address'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='withdrawals'
      AND column_name='to_address'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='withdrawals'
      AND column_name='total_deducted'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='onchain_withdrawals'
      AND column_name='to_address'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='onchain_withdrawals'
      AND column_name='metadata' AND data_type='jsonb'
  ) THEN
    RAISE EXCEPTION 'Paired withdrawal identity/total columns are missing or incompatible.';
  END IF;

  -- Guard every field dereferenced by the inserted consistency predicate.
  IF EXISTS (
    SELECT 1
    FROM (VALUES
      ('withdrawals','destination_address','text'),
      ('withdrawals','to_address','varchar'),
      ('withdrawals','total_deducted','numeric'),
      ('withdrawals','user_id','uuid'),
      ('withdrawals','amount','numeric'),
      ('withdrawals','network_fee','numeric'),
      ('withdrawals','asset_symbol','text'),
      ('withdrawals','asset_code','text'),
      ('withdrawals','token_symbol','varchar'),
      ('withdrawals','asset','text'),
      ('withdrawals','network_code','text'),
      ('withdrawals','network','text'),
      ('withdrawals','chain','varchar'),
      ('withdrawals','tx_hash','varchar'),
      ('withdrawals','txid','text'),
      ('onchain_withdrawals','to_address','varchar'),
      ('onchain_withdrawals','metadata','jsonb'),
      ('onchain_withdrawals','user_id','uuid'),
      ('onchain_withdrawals','amount','numeric'),
      ('onchain_withdrawals','asset_symbol','varchar'),
      ('onchain_withdrawals','network','varchar'),
      ('onchain_withdrawals','fee','numeric'),
      ('onchain_withdrawals','tx_hash','varchar')
    ) AS required(table_name,column_name,expected_udt)
    LEFT JOIN information_schema.columns c
      ON c.table_schema='public'
     AND c.table_name=required.table_name
     AND c.column_name=required.column_name
    WHERE c.column_name IS NULL
       OR c.udt_name IS DISTINCT FROM required.expected_udt
  ) THEN
    RAISE EXCEPTION 'Withdrawal paired-identity guard references missing or incompatible columns.';
  END IF;
  -- Verify the exact currently deployed owner/security/search_path/execute contract.
  SELECT pg_catalog.pg_get_userbyid(p.proowner), p.prosecdef, p.proconfig, p.proacl
    INTO v_approve_owner_before, v_approve_definer_before, v_approve_config_before, v_approve_acl_before
  FROM pg_catalog.pg_proc p
  WHERE p.oid=v_approve_oid;

  IF v_approve_owner_before IS DISTINCT FROM 'postgres'
     OR v_approve_definer_before IS DISTINCT FROM TRUE
     OR NOT (coalesce(v_approve_config_before, ARRAY[]::text[]) @> ARRAY['search_path=""']::text[])
     OR NOT pg_catalog.has_function_privilege('service_role', v_approve_oid, 'EXECUTE')
     OR pg_catalog.has_function_privilege('anon', v_approve_oid, 'EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated', v_approve_oid, 'EXECUTE')
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.aclexplode(coalesce(v_approve_acl_before, pg_catalog.acldefault(
         'f', (SELECT proowner FROM pg_catalog.pg_proc WHERE oid=v_approve_oid)
       ))) a
       WHERE a.grantee=0 AND a.privilege_type='EXECUTE'
     ) THEN
    RAISE EXCEPTION 'approve_withdrawal owner/SECURITY DEFINER/search_path/execute grants differ from the reviewed service-only contract.';
  END IF;

  SELECT pg_catalog.pg_get_userbyid(p.proowner), p.prosecdef, p.proconfig, p.proacl
    INTO v_reject_owner_before, v_reject_definer_before, v_reject_config_before, v_reject_acl_before
  FROM pg_catalog.pg_proc p
  WHERE p.oid=v_reject_oid;

  IF v_reject_owner_before IS DISTINCT FROM 'postgres'
     OR v_reject_definer_before IS DISTINCT FROM TRUE
     OR NOT (coalesce(v_reject_config_before, ARRAY[]::text[]) @> ARRAY['search_path=""']::text[])
     OR NOT pg_catalog.has_function_privilege('service_role', v_reject_oid, 'EXECUTE')
     OR pg_catalog.has_function_privilege('anon', v_reject_oid, 'EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated', v_reject_oid, 'EXECUTE')
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.aclexplode(coalesce(v_reject_acl_before, pg_catalog.acldefault(
         'f', (SELECT proowner FROM pg_catalog.pg_proc WHERE oid=v_reject_oid)
       ))) a
       WHERE a.grantee=0 AND a.privilege_type='EXECUTE'
     ) THEN
    RAISE EXCEPTION 'reject_withdrawal_pending_approval owner/SECURITY DEFINER/search_path/execute grants differ from the reviewed service-only contract.';
  END IF;

  -- Approval: insert the guard immediately after both locked rows are found,
  -- before the queued replay return or any financial state mutation.
  SELECT pg_catalog.pg_get_functiondef(v_approve_oid) INTO v_definition;
  -- PostgreSQL renders function source using the host OS line ending.
  -- Normalize CRLF to LF so reviewed source anchors remain portable.
  v_definition := pg_catalog.replace(v_definition, E'\r\n', E'\n');
  v_original := v_definition;
  IF pg_catalog.strpos(v_definition, 'WAYONES_WITHDRAWAL_ADMIN_PAIR_IDENTITY_TOTALS_V1') > 0 THEN
    RAISE EXCEPTION 'approve_withdrawal already has this pair guard; migration history requires reconciliation.';
  END IF;

  v_anchor := $approve_anchor$
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Canonical on-chain withdrawal not found';
  END IF;
$approve_anchor$;
  v_anchor := pg_catalog.replace(v_anchor, E'\r\n', E'\n');

  SELECT pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_anchor, ''))
    INTO v_occurrences;
  IF v_occurrences <> pg_catalog.length(v_anchor) THEN
    RAISE EXCEPTION 'approve_withdrawal canonical-row anchor drifted; no change applied.';
  END IF;

  v_replacement := v_anchor || v_guard;
  v_definition := pg_catalog.replace(v_definition, v_anchor, v_replacement);
  IF v_definition = v_original
     OR pg_catalog.strpos(v_definition, 'WAYONES_WITHDRAWAL_ADMIN_PAIR_IDENTITY_TOTALS_V1') = 0
     OR pg_catalog.strpos(v_definition, 'WITHDRAWAL_ADMIN_PAIR_MISMATCH') = 0 THEN
    RAISE EXCEPTION 'approve_withdrawal paired identity/total patch verification failed.';
  END IF;
  EXECUTE v_definition;

  SELECT pg_catalog.pg_get_userbyid(p.proowner), p.prosecdef, p.proconfig, p.proacl
    INTO v_owner_after, v_definer_after, v_config_after, v_acl_after
  FROM pg_catalog.pg_proc p
  WHERE p.oid=v_approve_oid;
  IF v_owner_after IS DISTINCT FROM v_approve_owner_before
     OR v_definer_after IS DISTINCT FROM v_approve_definer_before
     OR v_config_after IS DISTINCT FROM v_approve_config_before
     OR v_acl_after IS DISTINCT FROM v_approve_acl_before THEN
    RAISE EXCEPTION 'approve_withdrawal security owner/config/ACL changed unexpectedly; transaction aborted.';
  END IF;

  -- Rejection: the same guard executes before rejected replay, status checks,
  -- wallet refund, ledger insertion or audit writes.
  SELECT pg_catalog.pg_get_functiondef(v_reject_oid) INTO v_definition;
  v_definition := pg_catalog.replace(v_definition, E'\r\n', E'\n');
  v_original := v_definition;
  IF pg_catalog.strpos(v_definition, 'WAYONES_WITHDRAWAL_ADMIN_PAIR_IDENTITY_TOTALS_V1') > 0 THEN
    RAISE EXCEPTION 'reject_withdrawal_pending_approval already has this pair guard; migration history requires reconciliation.';
  END IF;

  v_anchor := $reject_anchor$
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Canonical on-chain withdrawal not found'
      USING ERRCODE = 'P0002';
  END IF;
$reject_anchor$;
  v_anchor := pg_catalog.replace(v_anchor, E'\r\n', E'\n');

  SELECT pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_anchor, ''))
    INTO v_occurrences;
  IF v_occurrences <> pg_catalog.length(v_anchor) THEN
    RAISE EXCEPTION 'reject_withdrawal_pending_approval canonical-row anchor drifted; no change applied.';
  END IF;

  v_replacement := v_anchor || v_guard;
  v_definition := pg_catalog.replace(v_definition, v_anchor, v_replacement);
  IF v_definition = v_original
     OR pg_catalog.strpos(v_definition, 'WAYONES_WITHDRAWAL_ADMIN_PAIR_IDENTITY_TOTALS_V1') = 0
     OR pg_catalog.strpos(v_definition, 'WITHDRAWAL_ADMIN_PAIR_MISMATCH') = 0 THEN
    RAISE EXCEPTION 'reject_withdrawal_pending_approval paired identity/total patch verification failed.';
  END IF;
  EXECUTE v_definition;

  SELECT pg_catalog.pg_get_userbyid(p.proowner), p.prosecdef, p.proconfig, p.proacl
    INTO v_owner_after, v_definer_after, v_config_after, v_acl_after
  FROM pg_catalog.pg_proc p
  WHERE p.oid=v_reject_oid;
  IF v_owner_after IS DISTINCT FROM v_reject_owner_before
     OR v_definer_after IS DISTINCT FROM v_reject_definer_before
     OR v_config_after IS DISTINCT FROM v_reject_config_before
     OR v_acl_after IS DISTINCT FROM v_reject_acl_before THEN
    RAISE EXCEPTION 'reject_withdrawal_pending_approval security owner/config/ACL changed unexpectedly; transaction aborted.';
  END IF;

  IF pg_catalog.strpos(pg_catalog.pg_get_functiondef(v_approve_oid), 'WAYONES_WITHDRAWAL_ADMIN_PAIR_IDENTITY_TOTALS_V1') = 0
     OR pg_catalog.strpos(pg_catalog.pg_get_functiondef(v_reject_oid), 'WAYONES_WITHDRAWAL_ADMIN_PAIR_IDENTITY_TOTALS_V1') = 0 THEN
    RAISE EXCEPTION 'Postflight is missing the paired identity/total marker on one or both RPCs.';
  END IF;
END;
$migration$;

COMMIT;
