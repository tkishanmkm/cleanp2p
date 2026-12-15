import test from "node:test";
import assert from "node:assert/strict";
import { reconcileMigrationLedgers } from "../scripts/reconcile-migration-ledger.mjs";

test("classifies interleaved, future, missing and renamed migrations", () => {
  const result = reconcileMigrationLedgers([
    "20260101000000_first.sql",
    "20260102000000_interleaved.sql",
    "20260103000000_renamed_source.sql",
    "20260106000000_future.sql"
  ], [
    { version: "20260101000000", name: "first" },
    { version: "20260103000000", name: "renamed_database" },
    { version: "20260105000000", name: "missing_from_source" }
  ]);

  assert.equal(result.source_count, 4);
  assert.equal(result.applied_count, 3);
  assert.equal(result.matched_count, 2);
  assert.equal(result.interleaved_source_not_applied.length, 1);
  assert.equal(result.interleaved_source_not_applied[0].version, "20260102000000");
  assert.equal(result.source_after_latest_applied.length, 1);
  assert.equal(result.source_after_latest_applied[0].version, "20260106000000");
  assert.equal(result.applied_missing_from_source[0].version, "20260105000000");
  assert.equal(result.name_mismatches[0].version, "20260103000000");
  assert.equal(result.release_gate, "BLOCKED_REQUIRES_MANUAL_RECONCILIATION");
});

test("rejects invalid filenames and duplicate source/database versions", () => {
  const result = reconcileMigrationLedgers([
    "not-a-migration.sql",
    "20260101000000_first.sql",
    "20260101000000_duplicate.sql"
  ], [
    { version: "not-a-version", name: "bad" },
    { version: "20260101000000", name: "first" },
    { version: "20260101000000", name: "duplicate" }
  ]);

  assert.equal(result.invalid_source_files.length, 1);
  assert.equal(result.duplicate_source_versions.length, 1);
  assert.equal(result.invalid_applied_entries.length, 1);
  assert.equal(result.duplicate_applied_versions.length, 1);
  assert.equal(result.blockers.length, 4);
});

test("reports a clean ledger when every applied migration matches", () => {
  const result = reconcileMigrationLedgers([
    "20260101000000_first.sql",
    "20260102000000_second.sql"
  ], [
    { version: "20260101000000", name: "first" },
    { version: "20260102000000", name: "second" }
  ]);

  assert.equal(result.blockers.length, 0);
  assert.equal(result.release_gate, "NO_LEDGER_DRIFT_DETECTED");
  assert.equal(result.source_after_latest_applied.length, 0);
});
