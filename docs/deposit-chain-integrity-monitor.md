# Deposit chain integrity monitor

The worker checks block identities persisted for already-credited deposits. It is scheduled every five minutes by `src/worker.ts`.

## Provider quorum requirements

A result is conclusive only when at least two distinct HTTPS provider origins return the same block hash at the persisted height. A single provider mismatch, provider disagreement, an unavailable endpoint, a wrong-chain response, or an invalid response is recorded as inconclusive and retried. It must not create a reorganisation alert.

Ethereum and BNB Smart Chain use the distinct provider origins already configured in `SUPPORTED_EVM_CHAINS`:
- Ethereum: `ETH_RPC_URL`, `EVM_RPC_URL`, plus the existing public fallback endpoints.
- BNB Smart Chain: `BSC_RPC_URL`, plus the existing public fallback endpoints.

Configure independent secondary HTTPS endpoints for the other supported chains:
- Bitcoin: `BTC_MEMPOOL_BACKUP_API`; the primary is `BTC_MEMPOOL_API` or the built-in Mempool endpoint.
- Litecoin: `LTC_MEMPOOL_BACKUP_API`; the primary is `LTC_MEMPOOL_API` or the built-in LitecoinSpace endpoint. The current compatible public backup is `https://ccnodes.net/explorer/v1`. The adapter calls CCNodes' `/litecoin/block/height/{height}` JSON route and validates both the returned height and 64-character block ID; Esplora-style providers continue to use the plain-text `/block-height/{height}` route. CCNodes permits anonymous API access but rate-limits it per IP.
- TRON: `TRON_BACKUP_RPC_URL`; the primary is `TRON_RPC_URL` or TronGrid. Both must expose `/walletsolidity/getblockbynum`. A keyless public backup endpoint validated in a read-only smoke test is `https://tron-solidity-rpc.publicnode.com`. The worker sends `TRON-PRO-API-KEY` only when the primary origin is exactly `https://api.trongrid.io`; it never forwards that key to the backup or to a different configured primary provider. Public shared RPCs are best-effort and do not provide a production SLA.

Backup endpoints must be independent origins, point to the same production mainnet, and expose the same block-height lookup contract. Do not configure two URLs from the same host merely to satisfy the quorum check.

## Litecoin provider smoke test — 2026-12-10

A read-only live comparison at block height `3222342` returned HTTP 200 from both LitecoinSpace (`/api/block-height/3222342`) and CCNodes (`/explorer/v1/litecoin/block/height/3222342`). Both responses contained a valid 64-character block hash and the hashes matched. Hash values were intentionally not printed. This validates the endpoint mapping and one-height provider agreement only; it does not prove sustained availability, rate-limit capacity, full worker operation, or production readiness.

## TRON provider smoke test — 2026-12-10

A read-only comparison queried TronGrid and PublicNode's Solidity HTTP endpoint. Their current solidified heights differed slightly, so the lower common height (`88740913`) was requested from both providers. Both returned HTTP 200, the requested block height, and valid 64-character block IDs; the block IDs matched. Hash values were intentionally not printed. This validates the read-only endpoint path and one common solidified block only, not sustained availability, rate-limit capacity, or production readiness.

## Outcomes and actions

- **MATCH:** two providers agree with the stored hash. The next check is scheduled in one hour.
- **MISMATCH:** at least two providers agree on the same different hash. A durable integrity event and a deduplicated critical system alert are written; manual review is required.
- **INCONCLUSIVE:** there is no two-provider quorum. The check is retried after five minutes and no integrity event or reorganisation alert is created.

The database functions only claim and complete integrity-check leases, record integrity evidence, and raise alerts. They do not modify customer deposit status, wallet balances, ledger rows, transfers, withdrawals, or chain transactions.

The monitor remains dormant until its database migration and the prerequisite deposit block-identity migrations are deployed in order. Do not treat the monitor as operational solely because its application code has been pushed.
