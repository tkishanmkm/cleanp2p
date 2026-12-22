import { readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve, basename } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");
const migrationsDir = resolve(repoRoot, "supabase/migrations");

function validVersion(value) {
  return typeof value === "string" && /^\d{14}$/.test(value);
}

export function reconcileMigrationLedgers(sourceFiles, appliedMigrations) {
  const sourceByVersion = new Map();
  const appliedByVersion = new Map();
  const invalidSourceFiles = [];
  const duplicateSourceVersions = [];
  const invalidAppliedEntries = [];
  const duplicateAppliedVersions = [];

  for (const file of sourceFiles) {
    if (typeof file !== "string" || !file.endsWith(".sql")) continue;
    const match = basename(file).match(/^(\d{14})_(.+)\.sql$/);
    if (!match) {
      invalidSourceFiles.push(file);
      continue;
    }
    const version = match[1];
    const name = match[2];
    if (sourceByVersion.has(version)) {
      duplicateSourceVersions.push({ version, first: sourceByVersion.get(version).file, duplicate: file });
      continue;
    }
    sourceByVersion.set(version, { version, name, file });
  }

  for (const row of appliedMigrations) {
    if (!row || !validVersion(row.version) || typeof row.name !== "string" || !row.name.trim()) {
      invalidAppliedEntries.push(row ?? null);
      continue;
    }
    if (appliedByVersion.has(row.version)) {
      duplicateAppliedVersions.push({ version: row.version, first: appliedByVersion.get(row.version).name, duplicate: row.name });
      continue;
    }
    appliedByVersion.set(row.version, { version: row.version, name: row.name });
  }

  const sourceVersions = [...sourceByVersion.keys()].sort();
  const appliedVersions = [...appliedByVersion.keys()].sort();
  const latestAppliedVersion = appliedVersions.at(-1) ?? null;

  const sourceNotApplied = sourceVersions
    .filter((version) => !appliedByVersion.has(version))
    .map((version) => sourceByVersion.get(version));
  const interleavedSourceNotApplied = latestAppliedVersion
    ? sourceNotApplied.filter((row) => row.version <= latestAppliedVersion)
    : [];
  const sourceAfterLatestApplied = latestAppliedVersion
    ? sourceNotApplied.filter((row) => row.version > latestAppliedVersion)
    : sourceNotApplied;

  const appliedMissingFromSource = appliedVersions
    .filter((version) => !sourceByVersion.has(version))
    .map((version) => appliedByVersion.get(version));

  const nameMismatches = appliedVersions
    .filter((version) => sourceByVersion.has(version)
      && sourceByVersion.get(version).name !== appliedByVersion.get(version).name)
    .map((version) => ({
      version,
      source_name: sourceByVersion.get(version).name,
      database_name: appliedByVersion.get(version).name,
      source_file: sourceByVersion.get(version).file
    }));

  const blockers = [
    ...invalidSourceFiles.map((file) => ({ type: "invalid_source_filename", file })),
    ...duplicateSourceVersions.map((row) => ({ type: "duplicate_source_version", ...row })),
    ...invalidAppliedEntries.map((entry) => ({ type: "invalid_applied_entry", entry })),
    ...duplicateAppliedVersions.map((row) => ({ type: "duplicate_applied_version", ...row })),
    ...appliedMissingFromSource.map((row) => ({ type: "applied_missing_from_source", ...row })),
    ...nameMismatches.map((row) => ({ type: "migration_name_mismatch", ...row })),
    ...interleavedSourceNotApplied.map((row) => ({ type: "interleaved_source_not_applied", ...row }))
  ];

  return {
    source_count: sourceByVersion.size,
    applied_count: appliedByVersion.size,
    matched_count: sourceVersions.filter((version) => appliedByVersion.has(version)).length,
    latest_applied_version: latestAppliedVersion,
    invalid_source_files: invalidSourceFiles,
    duplicate_source_versions: duplicateSourceVersions,
    invalid_applied_entries: invalidAppliedEntries,
    duplicate_applied_versions: duplicateAppliedVersions,
    source_not_applied: sourceNotApplied,
    interleaved_source_not_applied: interleavedSourceNotApplied,
    source_after_latest_applied: sourceAfterLatestApplied,
    applied_missing_from_source: appliedMissingFromSource,
    name_mismatches: nameMismatches,
    blockers,
    release_gate: blockers.length === 0 ? "NO_LEDGER_DRIFT_DETECTED" : "BLOCKED_REQUIRES_MANUAL_RECONCILIATION"
  };
}

function markdownReport(manifest, result) {
  const tick = String.fromCharCode(96);
  const lines = [
    "# WAYONES production migration-ledger reconciliation",
    "",
    "- Snapshot date: " + (manifest.captured_at ?? "unspecified"),
    "- Project ref: " + (manifest.project_ref ?? "unspecified"),
    "- Method: read-only comparison of the Supabase migration ledger with local SQL filenames.",
    "- No migration was applied, repaired, skipped, or deleted by this audit.",
    "",
    "## Summary",
    "",
    "- Local SQL migrations: **" + result.source_count + "**",
    "- Production recorded migrations: **" + result.applied_count + "**",
    "- Matching version prefixes: **" + result.matched_count + "**",
    "- Latest production version: **" + (result.latest_applied_version ?? "none") + "**",
    "- Source migrations not recorded in production: **" + result.source_not_applied.length + "**",
    "- Source-only versions at or before the latest production version: **" + result.interleaved_source_not_applied.length + "**",
    "- Source-only versions after the latest production version: **" + result.source_after_latest_applied.length + "**",
    "- Production versions missing from source: **" + result.applied_missing_from_source.length + "**",
    "- Version/name mismatches: **" + result.name_mismatches.length + "**",
    "- Duplicate/invalid records: **" + (result.invalid_source_files.length + result.duplicate_source_versions.length + result.invalid_applied_entries.length + result.duplicate_applied_versions.length) + "**",
    "",
    "## Release gate: " + result.release_gate,
    "",
    "Source-only migrations before or at the latest applied production version need an explicit disposition. They may reflect branch history, migration renames, or unapplied schema changes; this comparison does not infer which. Do not replay them in bulk.",
    ""
  ];

  const appendRows = (heading, rows, render) => {
    lines.push("## " + heading, "");
    if (!rows.length) lines.push("- None", "");
    else {
      for (const row of rows) lines.push("- " + render(row));
      lines.push("");
    }
  };

  appendRows("Interleaved source-only migrations requiring disposition", result.interleaved_source_not_applied,
    (row) => tick + row.version + tick + " — " + tick + row.file + tick);
  appendRows("Source migrations newer than production", result.source_after_latest_applied,
    (row) => tick + row.version + tick + " — " + tick + row.file + tick);
  appendRows("Production versions missing from this source tree", result.applied_missing_from_source,
    (row) => tick + row.version + tick + " — database name " + tick + row.name + tick);
  appendRows("Migration version/name mismatches", result.name_mismatches,
    (row) => tick + row.version + tick + ": source " + tick + row.source_name + tick + ", database " + tick + row.database_name + tick);
  appendRows("Invalid and duplicate records", result.blockers.filter((row) =>
    ["invalid_source_filename", "duplicate_source_version", "invalid_applied_entry", "duplicate_applied_version"].includes(row.type)),
    (row) => tick + row.type + tick + ": " + JSON.stringify(row));

  lines.push("## Required next action", "",
    "Manually classify every interleaved source-only version against migration history and actual schema state, then prepare a reviewed forward-only reconciliation plan. A clean filename comparison is not proof that the database schema matches the source.",
    "");
  return lines.join("\n");
}

function main() {
  const args = process.argv.slice(2);
  const manifestArg = args[0];
  if (!manifestArg) {
    console.error("Usage: node scripts/reconcile-migration-ledger.mjs <applied-ledger.json> [--report <report.md>]");
    process.exit(2);
  }

  let reportPath = null;
  for (let i = 1; i < args.length; i += 1) {
    if (args[i] === "--report") {
      reportPath = args[i + 1];
      if (!reportPath) {
        console.error("MIGRATION_RECONCILIATION_ERROR: --report requires a path.");
        process.exit(2);
      }
      i += 1;
    } else {
      console.error("MIGRATION_RECONCILIATION_ERROR: unknown argument '" + args[i] + "'.");
      process.exit(2);
    }
  }

  let manifest;
  try {
    manifest = JSON.parse(readFileSync(resolve(process.cwd(), manifestArg), "utf8"));
  } catch (error) {
    console.error("MIGRATION_RECONCILIATION_ERROR: cannot read ledger manifest: " + error.message);
    process.exit(2);
  }

  if (!manifest || !Array.isArray(manifest.migrations)) {
    console.error("MIGRATION_RECONCILIATION_ERROR: manifest must contain a migrations array.");
    process.exit(2);
  }

  let sourceFiles;
  try {
    sourceFiles = readdirSync(migrationsDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(".sql"))
      .map((entry) => entry.name);
  } catch (error) {
    console.error("MIGRATION_RECONCILIATION_ERROR: cannot read source migrations: " + error.message);
    process.exit(2);
  }

  const result = reconcileMigrationLedgers(sourceFiles, manifest.migrations);
  const markdown = markdownReport(manifest, result);
  console.log(JSON.stringify(result, null, 2));
  if (reportPath) {
    const absoluteReportPath = resolve(process.cwd(), reportPath);
    mkdirSync(dirname(absoluteReportPath), { recursive: true });
    writeFileSync(absoluteReportPath, markdown, "utf8");
    console.log("\nMigration reconciliation report: " + absoluteReportPath);
  } else {
    console.log("\n" + markdown);
  }
  if (result.blockers.length > 0) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
