-- Canonical mainnet asset_networks registry aligned with withdrawalService,
-- withdrawal-validation, providers.ts, tron.ts, and depositIngestion.ts.
BEGIN;

CREATE TABLE IF NOT EXISTS public.asset_networks (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    asset_code text NOT NULL REFERENCES public.assets(code) ON DELETE RESTRICT,
    network_code text NOT NULL,
    display_name text NOT NULL,
    chain_id integer,
    token_contract text,
    token_decimals integer NOT NULL CHECK (token_decimals >= 0 AND token_decimals <= 18),
    min_deposit numeric(36, 18) NOT NULL DEFAULT 0.0001 CHECK (min_deposit >= 0),
    min_withdrawal numeric(36, 18) NOT NULL DEFAULT 0.0001 CHECK (min_withdrawal > 0),
    network_fee numeric(36, 18) NOT NULL DEFAULT 0.0 CHECK (network_fee >= 0),
    required_confirmations integer NOT NULL CHECK (required_confirmations >= 1),
    native_gas_asset text NOT NULL,
    address_format text NOT NULL,
    memo_tag_required boolean NOT NULL DEFAULT false,
    is_enabled boolean NOT NULL DEFAULT true,
    is_deposit_enabled boolean NOT NULL DEFAULT false,
    is_withdrawal_enabled boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (asset_code, network_code)
);

ALTER TABLE public.asset_networks ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.asset_networks FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.asset_networks TO authenticated, service_role;
GRANT INSERT, UPDATE, DELETE ON TABLE public.asset_networks TO service_role;

DROP POLICY IF EXISTS "Asset networks readable by authenticated" ON public.asset_networks;
CREATE POLICY "Asset networks readable by authenticated"
ON public.asset_networks
FOR SELECT
TO authenticated
USING (true);

DROP POLICY IF EXISTS "Asset networks manageable by service_role" ON public.asset_networks;
CREATE POLICY "Asset networks manageable by service_role"
ON public.asset_networks
FOR ALL
TO service_role
USING (true)
WITH CHECK (true);

-- Ensure canonical six supported asset/network pairs exist with exact official token contracts.
INSERT INTO public.assets (code, name, decimals, is_enabled)
VALUES
    ('BTC', 'Bitcoin', 8, true),
    ('ETH', 'Ethereum', 18, true),
    ('LTC', 'Litecoin', 8, true),
    ('USDT', 'Tether USD', 6, true)
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.asset_networks (
    asset_code,
    network_code,
    display_name,
    chain_id,
    token_contract,
    token_decimals,
    min_deposit,
    min_withdrawal,
    network_fee,
    required_confirmations,
    native_gas_asset,
    address_format,
    memo_tag_required,
    is_enabled,
    is_deposit_enabled,
    is_withdrawal_enabled
)
VALUES
    ('BTC', 'BTC', 'Bitcoin Mainnet (SegWit)', NULL, NULL, 8, 0.0002, 0.0005, 0.0001, 2, 'BTC', 'P2WPKH', false, true, false, false),
    ('LTC', 'LTC', 'Litecoin Mainnet (SegWit)', NULL, NULL, 8, 0.02, 0.05, 0.001, 6, 'LTC', 'P2WPKH', false, true, false, false),
    ('ETH', 'ERC20', 'Ethereum Mainnet', 1, NULL, 18, 0.005, 0.01, 0.002, 12, 'ETH', 'EIP55', false, true, false, false),
    ('USDT', 'ERC20', 'Tether USD (Ethereum ERC20)', 1, '0xdAC17F958D2ee523a2206206994597C13D831ec7', 6, 20.0, 50.0, 5.0, 12, 'ETH', 'EIP55', false, true, false, false),
    ('USDT', 'BEP20', 'Tether USD (BNB Smart Chain BEP20)', 56, '0x55d398326f99059fF775485246999027B3197955', 18, 5.0, 10.0, 1.0, 15, 'BNB', 'EIP55', false, true, false, false),
    ('USDT', 'TRC20', 'Tether USD (TRON TRC20)', NULL, 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', 6, 5.0, 10.0, 1.5, 19, 'TRX', 'BASE58CHECK', false, true, false, false)
ON CONFLICT (asset_code, network_code) DO UPDATE
SET
    display_name = EXCLUDED.display_name,
    chain_id = EXCLUDED.chain_id,
    token_contract = EXCLUDED.token_contract,
    token_decimals = EXCLUDED.token_decimals,
    min_deposit = EXCLUDED.min_deposit,
    min_withdrawal = EXCLUDED.min_withdrawal,
    network_fee = EXCLUDED.network_fee,
    required_confirmations = EXCLUDED.required_confirmations,
    native_gas_asset = EXCLUDED.native_gas_asset,
    address_format = EXCLUDED.address_format,
    memo_tag_required = EXCLUDED.memo_tag_required,
    is_enabled = EXCLUDED.is_enabled,
    updated_at = now();

COMMIT;
