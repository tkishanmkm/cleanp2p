/**
 * Retired legacy scheduler.
 *
 * The only supported background daemon is src/worker.ts, which resolves
 * feature flags once and requires separate approvals for every financial
 * capability. This legacy entrypoint intentionally registers no timers and
 * imports no financial workers, so accidentally starting it cannot ingest,
 * sweep, expire escrow, dispatch withdrawals, or settle balances.
 */

import 'dotenv/config';

console.warn(
  '[Worker Scheduler] RETIRED: no jobs registered. Start only the canonical src/worker.ts daemon with its explicit feature and financial approval gates.',
);

export {};
