# Wayones

Wayones is a peer-to-peer digital-asset marketplace with trade escrow workflows, account security controls, and a localized web application.

## Application

- Next.js application in `src/app`
- Supabase-backed authentication and application data
- P2P advertisement and trade workflows
- Background processing entry point: `src/worker.ts`

## Local development

    npm install
    npm run dev

## Code quality

    npm run typecheck

## Environment configuration

See [docs/environment-configuration.md](docs/environment-configuration.md) for the environment-variable inventory, secret ownership, safe-generation rules, and Windows PowerShell audit command.

## Database changes

Review the ordered Supabase migration history and the deployment runbook in [docs/deposit-migration-deployment-runbook.md](docs/deposit-migration-deployment-runbook.md) before applying any migration. Production migrations and financial operations require a separately approved deployment window.

## Release and deployment

- `main` is the single release and deployment branch for this repository.
- Render service `wayones` is configured to auto-deploy commits from `main`.
- Historical audit/fix branches are not deployment targets; do not treat them as unreleased work without comparing them to `main`.
