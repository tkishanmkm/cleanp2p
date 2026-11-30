# WAYONES legacy withdrawal dispatch retirement — 2026-11-30

Project: tkishanmkm/cleanp2p
Supabase project: eaiwgfxoiwxepinvcykg

## Finding

The dormant public.trigger_withdrawal_worker() SECURITY DEFINER function performed pg_net HTTP dispatch to the old paxones.com application URL and placed a reusable Vault bearer in request headers. The expected withdrawal_worker_bearer secret was absent from Vault. There was no attached trigger, function-body caller, Cron caller, or event-trigger reference, and the function was not executable by anon, authenticated, or service_role.

## Change applied

Applied Supabase migration 20261130112911_retire_unused_legacy_withdrawal_http_dispatch. Its preflight rechecks all four caller classes and aborts if any caller appears. It drops only the unused function, without CASCADE.

## Verification

- Migration history records version 20261130112911.
- to_regprocedure('public.trigger_withdrawal_worker()') returns null.
- No worker, withdrawal, signing, broadcast, settlement, or refund operation was run.
- Existing withdrawal controls remain disabled; no financial worker Cron is active.
- Auth commit b53b6fd9e4ff54ae171e398cd4dfed976c4dac61 remains on GitHub main.

## Remaining wallet blockers

BTC/LTC withdrawal creation is still blocked by the production onchain_withdrawals asset/network constraint, which permits USDT on TRC20/ERC20/BEP20 and ETH on ERC20 only. The worker contains UTXO receipt/confirmation verification, but no BTC/LTC payout builder/signer or durable pre-broadcast UTXO intent lifecycle. Custody secrets, TRON API key, active hot-wallet configuration and production user/wallet fixtures are also missing. Keep financial operations disabled.
