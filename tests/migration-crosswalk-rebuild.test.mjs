import assert from "node:assert/strict";
import test from "node:test";
import { buildCrosswalk, parseCsv } from "../scripts/rebuild-migration-crosswalk.mjs";

test("CSV parser handles quoted commas and escaped quotes", () => {
  const rows = parseCsv('status,filename,note\nexact,"a,b.sql","says ""ok"""\n');
  assert.deepEqual(rows, [{ status: "exact", filename: "a,b.sql", note: 'says "ok"' }]);
});

test("exact production versions take priority and stale aliases are discarded", () => {
  const result = buildCrosswalk({
    sourceFiles: [
      { name: "20261220053225_deny_exportable_custody_vault_secret_reads.sql", bytes: 1200 },
      { name: "20261220060000_new_local_migration.sql", bytes: 900 }
    ],
    appliedMigrations: [
      { version: "20261220053225", name: "deny_exportable_custody_vault_secret_reads" }
    ],
    priorRows: [
      { status: "mcp_timestamp_name_match", local_version: "20261220053225", production_version: "20261220053225", recovered_source: "" },
      { status: "mcp_timestamp_name_match", local_version: "20261219999999", production_version: "20261220053225", recovered_source: "" }
    ]
  });
  assert.equal(result.counts.exact_version_match, 1);
  assert.equal(result.counts.local_only_requires_classification, 1);
  assert.equal(result.production_only_count, 0);
});

test("preserves validated semantic/name aliases only while both sides exist", () => {
  const result = buildCrosswalk({
    sourceFiles: [
      { name: "20261218130000_kyt_evidence.sql", bytes: 100 },
      { name: "20261219211000_aal2_helper.sql", bytes: 100 },
      { name: "20261220000000_unmatched.sql", bytes: 100 }
    ],
    appliedMigrations: [
      { version: "20261218121716", name: "kyt_evidence_audit_and_signer_intent_binding" },
      { version: "20261218122210", name: "use_aal2_session_helper_in_rls" },
      { version: "20261220100000", name: "production_only_change" }
    ],
    priorRows: [
      { status: "verified_semantic_effect_match", local_version: "20261218130000", production_version: "20261218121716", recovered_source: "body digest + live trigger postflight" },
      { status: "mcp_timestamp_name_match", local_version: "20261219211000", production_version: "20261218122210", recovered_source: "" },
      { status: "mcp_timestamp_name_match", local_version: "20261219170000", production_version: "20261220100000", recovered_source: "" }
    ]
  });
  assert.equal(result.counts.verified_semantic_effect_match, 1);
  assert.equal(result.counts.mcp_timestamp_name_match, 1);
  assert.equal(result.counts.local_only_requires_classification, 1);
  assert.equal(result.counts.production_only_unmapped, 1);
});

test("classifies zero-byte placeholders and pre-bootstrap baselines without guessing", () => {
  const result = buildCrosswalk({
    sourceFiles: [
      { name: "20260901000000_baseline.sql", bytes: 100 },
      { name: "20261118000000_placeholder.sql", bytes: 0 },
      { name: "20261220000000_pending.sql", bytes: 500 }
    ],
    appliedMigrations: [{ version: "20261011152650", name: "wallet_rpc_execute_restrictions" }],
    priorRows: []
  });
  assert.equal(result.counts.pre_bootstrap_baseline, 1);
  assert.equal(result.counts.zero_byte_placeholder, 1);
  assert.equal(result.counts.local_only_requires_classification, 1);
});

test("records recovered production-only SQL separately without mapping it to a local migration", () => {
  const result = buildCrosswalk({
    sourceFiles: [
      { name: "20261220000000_local_pending.sql", bytes: 500 }
    ],
    appliedMigrations: [
      { version: "20261218120848", name: "restore_account_deletion_grace_period_no_cron" },
      { version: "20261218121435", name: "profile_wallet_identity_guard_current_schema" }
    ],
    priorRows: [
      {
        status: "production_only_unmapped_source_recovered",
        production_version: "20261218120848",
        recovered_source: "supabase/recovered-production-migrations/20261218120848_restore_account_deletion_grace_period_no_cron.sql"
      }
    ]
  });

  assert.equal(result.counts.production_only_unmapped_source_recovered, 1);
  assert.equal(result.counts.production_only_unmapped, 1);
  assert.equal(result.production_only_count, 2);
  const recovered = result.rows.find((row) => row.production_version === "20261218120848");
  assert.equal(recovered.local_version, "");
  assert.equal(recovered.recovered_source, "supabase/recovered-production-migrations/20261218120848_restore_account_deletion_grace_period_no_cron.sql");
});
