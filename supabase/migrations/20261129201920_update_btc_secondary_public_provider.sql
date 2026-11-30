BEGIN;

DO $update_btc_secondary$
DECLARE
  v_secret_id UUID;
BEGIN
  SELECT id INTO v_secret_id
  FROM vault.secrets
  WHERE name = 'wayones_btc_secondary_api';

  IF v_secret_id IS NULL THEN
    RAISE EXCEPTION 'Expected Bitcoin secondary Vault secret is missing';
  END IF;

  PERFORM vault.update_secret(
    v_secret_id,
    'https://api.blockcypher.com/v1/btc/main',
    'wayones_btc_secondary_api',
    'Independent Bitcoin mainnet read-only API endpoint; verified against mempool.space by matching tip height and hash.',
    NULL
  );
END;
$update_btc_secondary$;

COMMIT;
