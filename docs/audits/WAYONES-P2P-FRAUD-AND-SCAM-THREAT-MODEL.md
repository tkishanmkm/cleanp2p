# WAYONES — P2P Fraud & Scam Threat Model

**Review Date:** 2026-12-17  
**Repository:** `tkishanmkm/cleanp2p` (`wayones/production-hardening-20261215`)  
**Policy Principle:** Neither an uploaded receipt screenshot, SMS notification, chat statement, nor `"I have paid"` click independently authorizes cryptocurrency release.

---

## 1. Threat Matrix Across All 27 P2P Attack Vectors

| # | Threat Vector | Primary Preventive Control | Detection / Escalation | UI & Policy Safeguard |
|---|---|---|---|---|
| 1 | **Fake payment screenshots** | Canonical receipt file SHA-256 hash uniqueness check + seller manual settled-balance verification | [payment-proof/route.ts](file:///c:/Users/theki/wayones-release-audit-20261215/src/app/api/trades/%5BtradeId%5D/payment-proof/route.ts) flags `duplicate_receipt_detected` | [P2PSafetyBanner.tsx](file:///c:/Users/theki/wayones-release-audit-20261215/src/components/p2p/P2PSafetyBanner.tsx) & `/guides/fake-payment-proof` |
| 2 | **Fake bank SMS messages** | Release disabled from automation unless explicit verified seller action (`RELEASE_ESCROW`); non-SMS bank app check emphasized | Moderator escalation on unpaid release disputes | Golden Warning #1 across trade room & guides |
| 3 | **Forged / reused UTR references** | `normalizeAndHashPaymentReference()` (uppercased alphanumeric SHA-256) indexed uniquely in `p2p_payment_reference_claims` | `record_p2p_payment_proof_claim()` sets `duplicate_reference_detected=true` + `escalate_money_mule=true` | Appears immediately in `/adminnarayan/p2p-risk` |
| 4 | **Third-party payments** | Server payer-name normalization compare vs trade counterparty verified KYC/legal name (`match` / `mismatch` / `unknown`) | Mismatch flags `escalate_money_mule=true`, never auto-releases crypto | Golden Warning #2 + `/guides/third-party-payments` |
| 5 | **Payer-name mismatch** | Payer-name gate in `/api/trades/[tradeId]/payment-proof` + moderator review | Logged in `p2p_payment_reference_claims` & admin dispute drawer | Seller prompted to withhold release & open dispute |
| 6 | **Triangle / MITM scams** | Strict KYC verified counterparty binding + no third-party remitter policy + duplicate UTR detection across simultaneous orders | Duplicate proof hash or name mismatch triggers mule escalation | `/guides/triangle-scams` |
| 7 | **Double-order / reused proof** | Global SHA-256 UTR & receipt hash collision tracking across orders (excluding same trade re-submission by same user) | Cross-trade reuse flagged atomically by Postgres trigger/RPC | Trade frozen under dispute escrow until resolved |
| 8 | **Payment after order expiry** | Server timestamp validation prior to mark-paid / expiry; disputes & moderator review preserve evidence | `mark_p2p_trade_paid` + `expire_p2p_trade` state guards | `/guides/cancellation-scams` & `/guides/first-trade` |
| 9 | **False "I have paid" status** | Seller release remains explicit manual decision after verifying own settled ledger | Seller-initiated dispute routes to moderator arbitration | Prompted prominently in `/trade/[id]` banner |
| 10 | **Cancellation after actual payment** | Paid states disallow buyer unilateral cancel in canonical DB RPCs; chat detector flags cancel pressure | `analyzeP2PMessageFraudSignals` blocks `CANCEL_AFTER_PAYMENT_PRESSURE` | Golden Warning #3 |
| 11 | **Fake mutual-agreement cancellation** | Server rejects `"mutual cancel"` pressure phrases in chat and prevents paid-state shortcut cancellation | `CANCEL_AFTER_PAYMENT_PRESSURE` triggers `MESSAGE_BLOCKED` warning | Golden Warning #4 |
| 12 | **Chargeback / disputed payment** | Mandatory verified identity + name match + non-redirectable refund policy | Admin risk escalation & KYC lock/hold | `/guides/payment-reversals-and-mule-risk` |
| 13 | **Bank account freeze / cyber lien** | Third-party remitter blocking + evidence preservation guide clarifying bank recall vs cybercrime lien | `escalate_money_mule` queues full-admin inspection | `/guides/payment-reversals-and-mule-risk` |
| 14 | **Money-mule activity** | Automated cross-order UTR/receipt reuse + mismatch flagging + admin `/adminnarayan/p2p-risk` escalation | `p2p_responsibility_events` (`money_mule_flag`) + restriction | User warning + compliance escalation |
| 15 | **Overpayment / refund scams** | Refund policy restricts returns to verified original payment path after compliance check | Fraud proof alerts + off-platform chat blocker | `/guides/overpayment-refund-scams` |
| 16 | **Split-payment manipulation** | Payer-name check & dispute workflow disallow undocumented split remittances from random third parties | Name mismatch triggers mule/review escalation | `/guides/overpayment-refund-scams` |
| 17 | **Fake escrow links** | `checkOffPlatformMessage` URL blocker + `SUPPORT_OR_ESCROW_IMPERSONATION` signal filter | `trade-chat.tsx` blocks external/impersonator links with official system alert | Golden Warning #5 |
| 18 | **Telegram / WhatsApp impersonation** | `OFF_PLATFORM_REDIRECT` + phone number regex blocking inside `trade-chat.tsx` & server policies | Auto-blocked before `trade_messages` insert + `MESSAGE_BLOCKED` notice | `/guides/impersonation-and-phishing` |
| 19 | **Fake admin / support impersonation** | Server-side system message table separation (`trade_system_events`) + chat impersonation filter | Cannot forge `is_moderator` / `system` author from customer session | Golden Warning #7 |
| 20 | **Phishing & remote-access apps** | `REMOTE_ACCESS_SCAM` regex detects `AnyDesk`, `TeamViewer`, `QuickSupport`, `RustDesk`, `UltraViewer` | Blocked in real time in trade chat with UPI/PIN warning | Golden Warning #6 |
| 21 | **UPI QR & collect-request fraud** | `UPI_PIN_OR_QR_TRAP` regex blocks PIN-to-receive / collect-request social engineering in chat | Immediate toast + blocked chat warning + dedicated `/guides/upi-fraud` | India UPI warning callouts in banner & guides |
| 22 | **Price manipulation & ad baiting** | Canonical market oracle price freshness check + margin bounds + duplicate price/limit blocking + offline pause (`record_ad_offline_open_attempt`) | Duplicate ads rejected HTTP `409`; repeated offline openings pause ads at 3 | [p2p-policy.ts](file:///c:/Users/theki/wayones-release-audit-20261215/src/lib/p2p-safety/p2p-policy.ts) |
| 23 | **Wash trading & self-trading** | Strict `SELF_TRADE_PROHIBITED` DB/API guard + unique counterparty tracking + max 3 trades/account | Blocks matching `buyer_id = seller_id` & caps velocity | `compute_user_p2p_30d_reputation` |
| 24 | **Fake / coordinated reviews** | Trade feedback gated to verified terminal participant orders (`feedback` route + RLS) | Feedback ledger private reads (`20261216092000`) | Reputation requires meaningful order sample |
| 25 | **Retaliatory appeals** | Submitting/filing an appeal NEVER auto-penalizes or triggers a cooldown; separated `raw_appeal_count` vs `upheld_complaint_count` | Admin review checks objective `p2p_responsibility_events` | `submit_p2p_appeal` + `/guides/evidence-and-appeals` |
| 26 | **Fake dispute evidence** | SHA-256 reference & receipt hash checks + unedited screen recording & bank PDF policy + immutable `admin_audit_logs` | Duplicate proof alerts in moderator UI | `/guides/evidence-and-appeals` |
| 27 | **Recovery & support workflow abuse** | Support admin strictly barred from P2P risk/escrow/custody mutations (`FULL_ADMIN_REQUIRED`), 2FA/CSRF session enforced, recovery codes hashed & throttled | Immutable `p2p_enforcement_audit_logs` + `admin_audit_logs` | `/api/admin/p2p/risk` |
