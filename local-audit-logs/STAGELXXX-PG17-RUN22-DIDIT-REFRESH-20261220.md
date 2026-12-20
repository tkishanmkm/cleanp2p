# Stage LXXX — PG17 run-22 follow-up and Didit live audit

Date: 2026-12-20

## PostgreSQL 17 matrix

- Run 22: `50570661383`, commit `e63f66f8c629395517d71211b1417ab1df0851ac`.
- 34 tests executed: 31 pass, 3 fail, 0 skipped.
- Follow-up fixes: P2P denial savepoints; `supabase_auth_admin` fixture role; withdrawal queue fixture layout aligned to the exact two-space `WITH candidates AS` anchor while leaving production SQL preflight unchanged.
- Local checks: P2P 16/16; maintenance 6/6; full typecheck pass; `npm run test:production-hardening` pass (87.68s); changed PG17 syntax pass; diff check pass.
- Run 23 must verify all three changes on PostgreSQL 17. No hosted pass is claimed yet.

## Didit live status (read-only)

- Gogoanim live app `fe1fdfcb-38fb-4e8b-8798-db32206225dc`, sandbox `5d675ab7-e5b0-4023-bdf5-1ec27c98f399`.
- Published KYC workflow `5558747f-8c69-4ade-8313-79de853de022`; USD 0.65/session, white-label disabled; OCR, liveness, face match, AML, IP analysis. AML, adverse media and ongoing monitoring enabled; automatic AML case creation disabled.
- `response_attributes=null`, workflow not editable: Didit returns all feature data unless a minimal allowlist is configured. Keep production KYC disabled until minimized.
- Website, terms, privacy, redirect metadata blank; no compliance profile; live webhook disabled, zero deliveries; transactions product enabled but transaction rules count is zero; exact PEP/sanctions coverage not independently verified.
- USD 10 monthly credit remains; zero live sessions in last 30 days; no auto-refill/payment method. No session created or billing consumed by this audit.

No Didit settings, production database changes, deployments, secrets, webhooks, profile changes, cron changes, or financial actions were performed. Mainnet remains NOT READY.