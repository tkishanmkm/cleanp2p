import { readFileSync, readdirSync, statSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, resolve, basename, sep } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const migrationsDir = resolve(repoRoot, "supabase/migrations");

function parseCsv(input) {
  input = input.replace(/^\uFEFF/, "");
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (quoted) {
      if (ch === '"') {
        if (input[i + 1] === '"') { field += '"'; i += 1; }
        else quoted = false;
      } else field += ch;
      continue;
    }
    if (ch === '"' && field.length === 0) quoted = true;
    else if (ch === ",") { row.push(field); field = ""; }
    else if (ch === "\n") {
      row.push(field.replace(/\r$/, ""));
      if (row.some((value) => value.length > 0)) rows.push(row);
      row = []; field = "";
    } else field += ch;
  }
  row.push(field.replace(/\r$/, ""));
  if (row.some((value) => value.length > 0)) rows.push(row);
  if (rows.length === 0) return [];
  const headers = rows.shift();
  return rows.map((values) => Object.fromEntries(headers.map((header, i) => [header, values[i] ?? ""])));
}

function csvCell(value) {
  const text = String(value ?? "");
  return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

function buildCrosswalk({ sourceFiles, appliedMigrations, priorRows }) {
  const localByVersion = new Map();
  const productionByVersion = new Map();
  const priorAliases = new Map();
  const recoveredProductionSources = new Map();
  const mappedProduction = new Map();

  for (const file of sourceFiles) {
    const match = basename(file.name).match(/^(\d{14})_(.+)\.sql$/);
    if (!match) throw new Error("Invalid migration filename: " + file.name);
    if (localByVersion.has(match[1])) throw new Error("Duplicate local migration prefix: " + match[1]);
    localByVersion.set(match[1], { version: match[1], filename: file.name, name: match[2], bytes: file.bytes });
  }

  for (const migration of appliedMigrations) {
    if (!/^\d{14}$/.test(migration.version) || typeof migration.name !== "string" || !migration.name.trim()) {
      throw new Error("Invalid production migration ledger entry.");
    }
    if (productionByVersion.has(migration.version)) throw new Error("Duplicate production migration version: " + migration.version);
    productionByVersion.set(migration.version, migration);
  }

  for (const prior of priorRows) {
    if (prior.status === "production_only_unmapped_source_recovered") {
      if (!prior.production_version || !prior.recovered_source || !productionByVersion.has(prior.production_version)) continue;
      if (recoveredProductionSources.has(prior.production_version)) {
        throw new Error("Duplicate recovered production source record: " + prior.production_version);
      }
      recoveredProductionSources.set(prior.production_version, prior);
      continue;
    }
    if (!["mcp_timestamp_name_match", "verified_semantic_effect_match"].includes(prior.status)) continue;
    if (!prior.local_version || !prior.production_version) continue;
    if (!localByVersion.has(prior.local_version) || !productionByVersion.has(prior.production_version)) continue;
    if (priorAliases.has(prior.local_version)) throw new Error("Duplicate prior alias mapping: " + prior.local_version);
    priorAliases.set(prior.local_version, prior);
  }

  const earliestProductionVersion = [...productionByVersion.keys()].sort()[0];
  const rows = [];
  for (const local of [...localByVersion.values()].sort((a, b) => a.version.localeCompare(b.version))) {
    const exact = productionByVersion.get(local.version);
    if (exact) {
      mappedProduction.set(exact.version, local.version);
      rows.push({
        status: "exact_version_match",
        local_version: local.version,
        local_filename: local.filename,
        local_bytes: local.bytes,
        production_version: exact.version,
        production_name: exact.name,
        recovered_source: ""
      });
      continue;
    }

    const prior = priorAliases.get(local.version);
    if (prior) {
      if (mappedProduction.has(prior.production_version)) {
        throw new Error("Production migration mapped more than once: " + prior.production_version);
      }
      const production = productionByVersion.get(prior.production_version);
      mappedProduction.set(production.version, local.version);
      rows.push({
        status: prior.status,
        local_version: local.version,
        local_filename: local.filename,
        local_bytes: local.bytes,
        production_version: production.version,
        production_name: production.name,
        recovered_source: prior.recovered_source ?? ""
      });
      continue;
    }

    if (local.bytes === 0) {
      rows.push({
        status: "zero_byte_placeholder",
        local_version: local.version,
        local_filename: local.filename,
        local_bytes: 0,
        production_version: "",
        production_name: "",
        recovered_source: ""
      });
      continue;
    }

    if (local.version < earliestProductionVersion) {
      rows.push({
        status: "pre_bootstrap_baseline",
        local_version: local.version,
        local_filename: local.filename,
        local_bytes: local.bytes,
        production_version: "",
        production_name: "",
        recovered_source: ""
      });
      continue;
    }

    rows.push({
      status: "local_only_requires_classification",
      local_version: local.version,
      local_filename: local.filename,
      local_bytes: local.bytes,
      production_version: "",
      production_name: "",
      recovered_source: ""
    });
  }

  for (const production of [...productionByVersion.values()].sort((a, b) => a.version.localeCompare(b.version))) {
    if (mappedProduction.has(production.version)) continue;
    const recovered = recoveredProductionSources.get(production.version);
    rows.push({
      status: recovered ? "production_only_unmapped_source_recovered" : "production_only_unmapped",
      local_version: "",
      local_filename: "",
      local_bytes: "",
      production_version: production.version,
      production_name: production.name,
      recovered_source: recovered?.recovered_source ?? ""
    });
  }

  const mappedVersions = rows.filter((row) => row.production_version).map((row) => row.production_version);
  if (new Set(mappedVersions).size !== mappedVersions.length) {
    throw new Error("A production migration was mapped to multiple local files.");
  }

  const counts = Object.fromEntries(
    [...new Set(rows.map((row) => row.status))].sort().map((status) => [status, rows.filter((row) => row.status === status).length])
  );
  const localCount = [...localByVersion.values()].length;
  const productionCount = [...productionByVersion.values()].length;
  const localRows = rows.filter((row) => row.local_version).length;
  const productionOnly = rows.filter((row) =>
    row.status === "production_only_unmapped" || row.status === "production_only_unmapped_source_recovered"
  ).length;
  const productionOnlyRecovered = rows.filter((row) =>
    row.status === "production_only_unmapped_source_recovered"
  ).length;
  if (localRows !== localCount || rows.length !== localCount + productionOnly) {
    throw new Error("Crosswalk row-count invariant failed.");
  }
  if (mappedProduction.size + productionOnly !== productionCount) {
    throw new Error("Production mapping coverage invariant failed.");
  }

  return {
    rows,
    counts,
    local_count: localCount,
    production_count: productionCount,
    mapped_production_count: mappedProduction.size,
    production_only_count: productionOnly,
    production_only_recovered_count: productionOnlyRecovered,
    earliest_production_version: earliestProductionVersion
  };
}

function main() {
  const [manifestArg, priorCsvArg, outputArg, recoveredCsvArg] = process.argv.slice(2);
  if (!manifestArg || !priorCsvArg || !outputArg) {
    console.error("Usage: node scripts/rebuild-migration-crosswalk.mjs <production-ledger.json> <prior-crosswalk.csv> <output-crosswalk.csv> [recovered-source-crosswalk.csv]");
    process.exit(2);
  }

  const manifest = JSON.parse(readFileSync(resolve(process.cwd(), manifestArg), "utf8"));
  if (!manifest || !Array.isArray(manifest.migrations)) throw new Error("Ledger manifest must contain a migrations array.");
  const priorRows = [
    ...parseCsv(readFileSync(resolve(process.cwd(), priorCsvArg), "utf8")),
    ...(recoveredCsvArg
      ? parseCsv(readFileSync(resolve(process.cwd(), recoveredCsvArg), "utf8"))
          .filter((row) => row.status === "production_only_unmapped_source_recovered")
      : [])
  ];
  for (const recovered of priorRows.filter((row) => row.status === "production_only_unmapped_source_recovered")) {
    const archivedPath = resolve(repoRoot, recovered.recovered_source);
    if (!archivedPath.startsWith(repoRoot + sep) || !existsSync(archivedPath) || !statSync(archivedPath).isFile()) {
      throw new Error("Recovered production migration source is missing or outside the repository: " + recovered.recovered_source);
    }
  }
  const sourceFiles = readdirSync(migrationsDir)
    .filter((name) => name.endsWith(".sql"))
    .map((name) => ({ name, bytes: statSync(resolve(migrationsDir, name)).size }));

  const result = buildCrosswalk({
    sourceFiles,
    appliedMigrations: manifest.migrations,
    priorRows
  });

  const headers = ["status", "local_version", "local_filename", "local_bytes", "production_version", "production_name", "recovered_source"];
  const csv = [
    headers.join(","),
    ...result.rows.map((row) => headers.map((header) => csvCell(row[header])).join(","))
  ].join("\n") + "\n";

  const outputPath = resolve(process.cwd(), outputArg);
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, csv, "utf8");

  const { rows: _rows, ...summary } = result;
  console.log(JSON.stringify({
    ...summary,
    output: outputPath,
    snapshot_retrieved_at: manifest.retrieved_at ?? null,
    note: "Version/name crosswalk only. A filename or normalized-name match is not semantic proof. Local-only records remain unclassified."
  }, null, 2));
}

export { buildCrosswalk, parseCsv };

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
