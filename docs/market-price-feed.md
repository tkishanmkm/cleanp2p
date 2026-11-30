# WAYONES market-price reference feed

## Deployment

The Supabase Edge Function `market-price-runner` is invoked by the `wayones-market-price-update` pg_cron job every five minutes, offset from the 15-minute wallet reconciliation run.

The Edge Function is not a public data endpoint. It requires the private `x-wayones-cron-token` header and validates it with `public.validate_wallet_cron_token`. Its gateway JWT check is disabled only because this private service-to-service token is the function's authentication mechanism.

## Source validation

- Binance public spot ticker and CoinGecko public simple-price API must agree within 2% for BTC, ETH and LTC.
- Every CoinGecko crypto quote must include a last-updated timestamp no older than 15 minutes; the USDT/USD observation must also remain between $0.995 and $1.005.
- USD FX rates come from ExchangeRate-API Open Access, with Frankfurter as the fallback. FX observations older than 48 hours are rejected.
- CoinGecko crypto observations must be no older than 15 minutes. All 27 fiat currencies offered in the create-ad form must be present in the validated FX response. If any required source is missing, stale or inconsistent, the update fails and existing quotes remain unchanged.
- The complete BTC/ETH/LTC/USDT by fiat matrix is upserted in one PostgREST statement so database failure cannot leave a partial refresh. The worker does not touch balances, wallet ledgers, deposits, withdrawals, escrow, or broadcasts.

## Cost and attribution

The feed uses public market-data endpoints without adding paid API keys or services. CoinGecko's public API is rate-limited; the schedule makes one request per five minutes, below the documented 30-requests-per-minute free public limit. CoinGecko source attribution should be visible wherever these quotes are presented to users. ExchangeRate-API Open Access refreshes daily and requires attribution under its published terms; Frankfurter provides the fallback daily ECB reference feed.

## Monitoring

Inspect `cron.job_run_details` for `wayones-market-price-update`. A successful run writes the complete quote matrix with one shared UTC `updated_at` timestamp. A failed run returns a safe error code and leaves the last known quote matrix unchanged.
