BEGIN;

DO $preflight$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.deposit_addresses d
    LEFT JOIN auth.users u ON u.id=d.user_id
    LEFT JOIN public.profiles p ON p.id=d.user_id
    WHERE d.is_active IS TRUE
      AND u.id IS NULL
      AND p.id IS NULL
      AND EXISTS (
        SELECT 1 FROM public.onchain_deposits od
        WHERE lower(coalesce(od.address,''))=lower(d.address)
      )
  ) THEN
    RAISE EXCEPTION 'Cannot quarantine active orphan deposit addresses referenced by on-chain deposit rows';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.deposit_addresses d
    LEFT JOIN auth.users u ON u.id=d.user_id
    LEFT JOIN public.profiles p ON p.id=d.user_id
    WHERE d.is_active IS TRUE
      AND u.id IS NULL
      AND p.id IS NULL
      AND EXISTS (
        SELECT 1 FROM public.deposits legacy
        WHERE lower(coalesce(legacy.to_address,''))=lower(d.address)
      )
  ) THEN
    RAISE EXCEPTION 'Cannot quarantine active orphan deposit addresses referenced by legacy deposit rows';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.deposit_addresses d
    LEFT JOIN auth.users u ON u.id=d.user_id
    LEFT JOIN public.profiles p ON p.id=d.user_id
    WHERE d.is_active IS TRUE
      AND u.id IS NULL
      AND p.id IS NULL
      AND EXISTS (
        SELECT 1 FROM public.sweep_operations s
        WHERE lower(coalesce(s.deposit_address,''))=lower(d.address)
      )
  ) THEN
    RAISE EXCEPTION 'Cannot quarantine active orphan deposit addresses referenced by sweep operations';
  END IF;
END;
$preflight$;

UPDATE public.deposit_addresses AS d
SET is_active = FALSE,
    status = 'orphaned',
    updated_at = pg_catalog.clock_timestamp()
WHERE d.is_active IS TRUE
  AND NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id=d.user_id)
  AND NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id=d.user_id)
  AND NOT EXISTS (
    SELECT 1 FROM public.onchain_deposits od
    WHERE lower(coalesce(od.address,''))=lower(d.address)
  )
  AND NOT EXISTS (
    SELECT 1 FROM public.deposits legacy
    WHERE lower(coalesce(legacy.to_address,''))=lower(d.address)
  )
  AND NOT EXISTS (
    SELECT 1 FROM public.sweep_operations s
    WHERE lower(coalesce(s.deposit_address,''))=lower(d.address)
  );

COMMIT;
