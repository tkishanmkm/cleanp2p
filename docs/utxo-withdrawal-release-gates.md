# BTC/LTC UTXO withdrawal release gates

## Implemented in this step

- BTC and LTC are recognized as withdrawal pairs with 8-decimal satoshi precision and chain-specific address parsing.
- The signing implementation is deliberately limited to native-SegWit P2WPKH hot-wallet inputs. The configured WIF must derive exactly the configured hot-wallet address.
- UTXO inputs must have at least two independently computed confirmations and be present at two providers with exactly matching values. Both providers must return byte-identical parent transactions; each selected output is checked against the txid, vout, satoshi value and hot-wallet script.
- The worker reserves the exact selected outpoints in the existing shared `utxo_reservations` table before signing. Conflicting or stale reservations fail closed.
- The raw signed transaction and input/output/fee manifest are persisted through `persist_signed_utxo_withdrawal` before broadcast. Recovery rebroadcasts only the exact immutable stored bytes.
- The worker verifies the transaction hash, payout, change address, fee accounting, reservation ownership and durable payload hashes before broadcast/recording.
- BTC/LTC request creation has an application feature flag, and the database has a separate `platform_settings.utxo_withdrawals_enabled` control. The database default is `false`.

## Provider interfaces

BTC uses the mempool.space and Blockstream REST APIs. Litecoin uses LitecoinSpace and BlockCypher. All configured API roots must use HTTPS and exact allowlisted hostnames. Provider 429s, stale/unconfirmed data, conflicting UTXOs, malformed parent transactions, mismatched scripts/values, or unavailable fee data reject signing without selecting alternate inputs.

The public provider contracts are documented at:
- Mempool.space: https://mempool.space/docs/api/rest
- LitecoinSpace: https://litecoinspace.org/docs/api/rest
- BlockCypher: https://www.blockcypher.com/dev/

These public endpoints are best-effort services and may rate-limit traffic. If they become unreliable, configure approved equivalent providers or keep UTXO withdrawals disabled; do not bypass quorum.

## Still required before enablement

1. Configure BTC/LTC hot-wallet WIFs and addresses in the server runtime; verify the public address matches the WIF. Keep keys out of Git, browser variables and Supabase SQL.
2. Confirm production provider availability and rate limits for both networks, including a fee-rate source, using read-only health checks.
3. Execute deterministic signing, same-input retry, lost-RPC-response, reservation conflict, exact-byte rebroadcast, low-fee, dust-change and reorg/finality tests in a schema-faithful disposable database and test-chain environment.
4. Independently verify BTC/LTC UTXO reservation, durable-manifest, settlement/refund and receipt-proof migration source provenance.
5. Have an operator explicitly enable both the app flag `ENABLE_UTXO_WITHDRAWALS=true` and database control `platform_settings.utxo_withdrawals_enabled=true` only after the above gates pass.

The production global withdrawal kill switch remains authoritative. This implementation step does not enable any production withdrawal, wallet credit, UTXO reservation, or chain broadcast.
