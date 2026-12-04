SET request.jwt.claim.role = 'service_role';
WITH signed AS (
  SELECT
    EXTRACT(epoch FROM pg_catalog.clock_timestamp())::BIGINT::TEXT AS ts,
    '00000000-0000-0000-0000-000000000851'::UUID AS rid,
    'step83-local-fixture-key-32-bytes-minimum'::TEXT AS signing_key
)
SELECT public.verify_deposit_confirmation_worker_signature(
  ts,
  rid,
  'deposit_confirmation',
  pg_catalog.encode(
    extensions.hmac(
      pg_catalog.convert_to(ts || '.' || rid::TEXT || '.deposit_confirmation', 'UTF8'),
      pg_catalog.convert_to(signing_key, 'UTF8'),
      'sha256'
    ),
    'hex'
  )
) AS accepted
FROM signed;
