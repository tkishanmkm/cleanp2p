# WAYONES — PublicAML Current API Contract & Fail-Closed KYT Architecture

**Document Date:** 2026-12-18  
**Verified OpenAPI Spec Source:** `https://intelapi.publicaml.org/openapi.json` (`OpenAPI 3.1.0`, `PublicAML Intelligence API v1.0.0`) & `https://publicaml.org/api/`  
**Release Flag:** `PRODUCTION_FUNDS_CAPABILITIES.onchainScreening = false` (`ONCHAIN_SCREENING_RELEASE_DISABLED` in production)  
**Unsupported Chain Policy:** Litecoin (`LTC`) returns `null` -> fail-closed `SCREENING_UNAVAILABLE` (`KYT_PROVIDER_UNSUPPORTED_NETWORK`).

---

## 1. Purpose Separation: PublicAML (KYT) vs Didit (KYC)

- **Didit** performs **identity KYC/AML** (document OCR, face/liveness, person PEP/sanctions). It does **not** score blockchain UTXOs, ERC20/BEP20/TRC20 transfers, smart contract hops, or stablecoin issuer-freeze blacklists.
- **PublicAML** performs **on-chain wallet and transaction KYT** screening. Neither provider substitutes for the other.

---

## 2. Verified Live Endpoint Contract (`intelapi.publicaml.org`)

> Note: `docs.publicaml.org` resolves to `NXDOMAIN`; authoritative machine-readable schema is served at `https://intelapi.publicaml.org/openapi.json`.

### 2.1 Primary Address & Cluster Screening — `POST /v2/enrich`

- **Auth / Quota Model:**
  - Works with no API key on the free anonymous IP bucket (**100 units/hour** on standard bucket; **1 unit per address**, up to **100 addresses/request**).
  - Adding an optional free `X-API-Key` increases standard quota (documented **2,000 units/hour** in verified OpenAPI spec; exact live key tier subject to provider grant).
- **Supported Chains in PublicAML Schema:** `bitcoin` (`BTC`), `ethereum` (`ETH`), `bsc` (`BSC`), `tron` (`TRON`). **Litecoin (`LTC`) is NOT supported.**
- **Request Schema:**
  ```json
  {
    "addresses": [{ "wallet_address": "...", "chain": "TRON" }],
    "include": ["risk", "axes"]
  }
  ```
- **Response Contract Rules Enforced in `src/lib/compliance/onchain-kyt-screening.ts`:**
  - Absent or unindexed addresses appear in `not_found` — WAYONES explicitly rejects any request containing `not_found` entries (`KYT_ADDRESS_NOT_FOUND_IN_PROVIDER_GRAPH`), never treating absence as clean (`score = 0`).
  - Inspects `risk.score` (MAX composition, 0–100), `risk.level`, `risk.scored`, `axes.legal_status.category`, `axes.asset_control`, and `risk.breakdown.frozen_direct` (Tether/issuer freezes).
  - Warnings / `partial: true` / `degraded: true` escalate clean scores to `MANUAL_REVIEW` (`outcome: 'REVIEW'`, reason `KYT_PROVIDER_WARNING_PRESENT`).

### 2.2 Transaction-Level Screening — `POST /v1/tx-enrich`

- **Endpoint Status (Verified Live 2026-12-18):**
  - OpenAPI and HTTP responses emit **`Deprecation: true`** with a `Link` header and **no scheduled `Sunset` date**. It remains live on the heavy bucket (**20 units/hour** anonymous, `tx_hash` + `chain` + optional `block_number` + `focus_address` + `include: ['economics','risk','participants','transfers']`).
  - Live read-only check documented in `docs/security/PUBLICAML-PRODUCTION-VERIFICATION-2026-12-18.md` confirmed HTTP 200 on `/v2/enrich` (`req_079eda0f`) and `/v1/tx-enrich` (`req_ccbf3762`, which emitted a partial warning and was rejected fail-closed), whereas `/v1/address-transactions` timed out after 25s.
- **What `/v1/tx-enrich` Requires & WAYONES Verifies:**
  - Requires lower-case `chain` (`bitcoin|ethereum|bsc|tron`), `tx_hash`, independently verified `block_number`, and `focus_address`.
  - Rejects `found !== true`, hash mismatch, chain mismatch, echoed block mismatch, `warnings.length > 0`, `txs_truncated === true`, `partial === true`, `degraded === true`, missing `transfers` or `participants`, focus transfer mismatch, **partial UTXO / unscreened inbound sender** (`KYT_TRANSACTION_PARTIAL_UTXO_SET`), missing/null `tx_risk_score`, or non-allow decisions.

---

## 3. Fail-Closed Canonical Outcomes (`KytScreeningEvaluation`)

| Canonical `outcome` | Internal DB `decision` | Meaning & Gate Action |
|---|---|---|
| `APPROVED` | `APPROVED` | All requested senders, focus address, and (when applicable) exact tx hash + block + transfer set scored clean with zero warnings. Allowed past KYT gate only when chain confirmations & release gates also pass. |
| `REVIEW` | `MANUAL_REVIEW` | Elevated score (`>= 25` tx or `>= 50` addr), high/medium risk, or provider `warnings`/`partial` flag. Funds held for manual compliance review; never auto-credited or broadcast. |
| `BLOCKED` | `REJECTED` | Sanctions match (`OFAC`/`sanction`/`terrorist_financing`/`stolen_funds`), token issuer freeze (`Tether` blacklist), critical score (`>= 90`), or provider `block`/`deny`. |
| `UNAVAILABLE` | `SCREENING_UNAVAILABLE` | Release gate disabled, unsupported network (`LTC`), timeout, HTTP `429`/`5xx`, `not_found`, `scored: false`, `txs_truncated`, hash/block/transfer mismatch, or partial UTXO set. **Fails closed.** |

---

## 4. Operational Protection & Rate-Limit Stewardship

- **Bounded Timeouts & No Redirects:** `/v2/enrich` uses 8s timeout; `/v1/tx-enrich` uses 12s timeout; `cache: 'no-store'`, `redirect: 'error'`.
- **Single-Flight Coalescing & Freshness Cache (`screenOnchainOperation`):** Concurrent identical runtime screenings coalesce onto one upstream HTTP request; conclusive decisions (`APPROVED` / `REVIEW` / `BLOCKED`) cache in a bounded LRU map (`max 1000`, default TTL `300s`), whereas `UNAVAILABLE` outages never cache so recovery takes effect immediately.
- **HTTP `429 Retry-After` Honoring:** Surfaces `retryAfterSeconds` on rate-limited responses without aggressive retry storms against anonymous `100/hr` / `20/hr` buckets.

---

## 5. Free API Capabilities vs Production Gaps

**What the Free PublicAML API DOES Supply:**
- Address-level `/v2/enrich` risk scores, sanctions/legal status, and stablecoin issuer-freeze detection for `BTC`, `ETH`, `BSC`, and `TRON` up to 100 addresses/hour anonymous (or free API key quota).
- Current legacy `/v1/tx-enrich` transaction risk composition (`Deprecation: true`) at 20 units/hour anonymous.

**What the Free API DOES NOT Supply (Production Blockers):**
1. **No Commercial SLA or Guaranteed Uptime:** Anonymous free quota (20 tx/hr, 100 addr/hr) is insufficient for commercial exchange/P2P volume; requires provisioned `KYT_SCREENING_API_KEY` + documented commercial quota & SLA.
2. **Deprecated `/v1/tx-enrich` Endpoint:** Emits `Deprecation: true`; WAYONES must migrate or confirm non-deprecated transaction screening endpoint (`/v2/risk-path/txs` or commercial vendor endpoint) before live release.
3. **No Litecoin (`LTC`) Support:** `LTC` must remain disabled until an independent provider supports LTC transaction & address screening.
4. **Live Deposit Credit Gate Migration Unapplied on Production DB:** `onchain_kyt_screenings` and `20261217130000_publicaml_kyt_audit_and_deposit_credit_gate.sql` are not yet applied to production `eaiwgfxoiwxepinvcykg`.
