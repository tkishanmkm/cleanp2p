# WAYONES — Didit-only environment and console setup

This is the operator handoff for the Didit-only WAYONES integration. Keep the emergency stop enabled until each check is complete. Never send API keys or webhook signing secrets in chat.

## 1. Publish the correct workflow

Didit application ID: 81119e4a-6634-4ad9-af2e-02cda01559aa

Candidate KYC + AML workflow stable ID: 237880ce-0fd1-4313-8d1c-0e5fb6e499fa

The candidate inspected in Didit was draft version 1. It includes ID verification/OCR, liveness, face match, AML and IP analysis. The 18+ restriction with DECLINE action was configured on the draft. Publish this workflow in Didit after reviewing its country coverage, rules and compliance requirements.

Do not use the existing published Compliance workflow (deed9061-5893-4ca3-8851-c7d0d20643f4) as a substitute: it lacks liveness and AML. The source expects the five result arrays from the KYC + AML workflow.

## 2. Configure the application domain and callback

Add wayones.onrender.com to the Didit application's allowed domains when enabling its callback allowlist.

The WAYONES browser callback is:
https://wayones.onrender.com/dashboard/kyc/callback

The callback is separate from the server webhook destination.

## 3. Update the Didit webhook destination

The existing destination currently points to the old Paxones host and has no successful delivery evidence. Change the destination URL to:

https://wayones.onrender.com/api/webhooks/didit

Subscribe to both status.updated and data.updated.

Copy the destination signing secret directly into Render as DIDIT_WEBHOOK_SECRET. Do not paste it into ChatGPT or commit it to Git. The existing destination was not modified by this code task.

## 4. Configure Render environment

Keep WAYONES_DISABLE_DIDIT_KYC=true during setup. Set values directly in Render; do not put secrets in Git.

| Variable | Value / instruction |
|---|---|
| WAYONES_DISABLE_DIDIT_KYC | true until setup and checks complete |
| DIDIT_ENVIRONMENT | live |
| DIDIT_API_URL | https://verification.didit.me/v3 |
| DIDIT_API_KEY | Server-side API key for this exact Didit application |
| DIDIT_APPLICATION_ID | 81119e4a-6634-4ad9-af2e-02cda01559aa |
| DIDIT_WORKFLOW_ID | 237880ce-0fd1-4313-8d1c-0e5fb6e499fa, after publication |
| DIDIT_WEBHOOK_SECRET | Signing secret from the WAYONES webhook destination |
| DIDIT_WEBHOOK_PREVIOUS_SECRET | Normally unset; only set during controlled key rotation |
| NEXT_PUBLIC_SITE_URL | https://wayones.onrender.com |

The connected Didit application currently has no API keys. Create a server-side API key for this exact application with the permissions needed to create verification sessions and read:sessions for GET /v3/session/{session_id}/decision/. Keep the key server-side. Do not reuse an unrelated application key.

## 5. Verify readiness safely

1. Confirm the KYC + AML workflow displays Published and uses the stable workflow ID above.
2. Confirm the Didit app allowlist accepts wayones.onrender.com.
3. Confirm the webhook destination URL, event subscriptions and signing-secret mapping.
4. Check the authenticated /api/kyc/provider-readiness endpoint. It reports only local environment configuration. It does not attest workflow publication, Didit availability or billing credit.
5. Verify signature delivery in Didit's documented sandbox flow before live identity checks. Sandbox testing is free; completed live checks may be charged. The connected Didit account showed $0.00 balance when inspected.
6. Only after setup and sandbox verification should the operator consider setting WAYONES_DISABLE_DIDIT_KYC=false. Keep financial fund flows independently disabled until the separate custody and financial release gates pass.

## 6. Security boundary

The integration stores the Didit session ID and user binding; documents and biometrics are collected in Didit's hosted flow. The signed Didit webhook is the only route that can change KYC state. A top-level Approved without all five required feature result arrays approved remains In Review.

Never share Didit API keys, webhook secrets, wallet private keys or mnemonic values in Git, logs, tickets or ChatGPT.
