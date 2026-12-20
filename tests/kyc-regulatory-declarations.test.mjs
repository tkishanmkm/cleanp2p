import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const migration = readFileSync(
  new URL(
    "../supabase/migrations/20261220151000_kyc_regulatory_declarations_and_access.sql",
    import.meta.url,
  ),
  "utf8",
);
const api = readFileSync(
  new URL("../src/app/api/kyc/initiate/route.ts", import.meta.url),
  "utf8",
);
const settings = readFileSync(
  new URL("../src/app/settings/page.tsx", import.meta.url),
  "utf8",
);
const rehearsal = readFileSync(
  new URL("./rehearsal-kyc-fingerprint-minimisation.pg17.mjs", import.meta.url),
  "utf8",
);

test("KYC declarations are persisted as private immutable server records", () => {
  assert.match(migration, /CREATE TABLE public\.kyc_regulatory_declarations/);
  assert.match(migration, /REFERENCES auth\.users\(id\) ON DELETE RESTRICT/);
  assert.match(migration, /non_us_resident boolean NOT NULL CHECK \(non_us_resident IS TRUE\)/);
  assert.match(migration, /not_politically_exposed_person boolean NOT NULL CHECK \(not_politically_exposed_person IS TRUE\)/);
  assert.match(migration, /ENABLE ROW LEVEL SECURITY/);
  assert.match(migration, /FORCE ROW LEVEL SECURITY/);
  assert.match(migration, /GRANT SELECT, INSERT ON TABLE public\.kyc_regulatory_declarations TO service_role/);
  assert.match(migration, /reject_kyc_regulatory_declaration_mutation/);
  assert.match(migration, /BEFORE UPDATE OR DELETE/);
  assert.match(migration, /BEFORE TRUNCATE/);
});

test("browser clients cannot read KYC audit/vendor records", () => {
  assert.match(migration, /DROP POLICY IF EXISTS "Users can view own kyc verifications"/);
  assert.match(migration, /REVOKE ALL ON TABLE public\.kyc_verifications\s+FROM PUBLIC, anon, authenticated, service_role/);
  assert.match(migration, /GRANT SELECT ON TABLE public\.kyc_verifications TO service_role/);
  assert.match(migration, /kyc_verifications_service_read_only/);
  assert.match(migration, /KYC_DECLARATION_POSTFLIGHT_FAILED/);
});

test("KYC endpoint accepts only declaration booleans and an authenticated user reference", () => {
  assert.match(api, /new Set\(\['userId', 'nonUsResident', 'notPoliticallyExposed'\]\)/);
  assert.match(api, /body\.nonUsResident !== true/);
  assert.match(api, /body\.notPoliticallyExposed !== true/);
  assert.match(api, /An administrator cannot submit regulatory declarations on behalf of another person/);
  assert.match(api, /kyc_regulatory_declarations/);
  assert.match(api, /wayones-kyc-2026-12-20\.v1/);
  assert.match(api, /diditReadiness\.ready/);
  assert.doesNotMatch(api, /allowedBodyKeys = new Set\(\[[^\]]*'address'/);
});

test("KYC UI requires the two statements and collects no local document/address fields", () => {
  assert.match(settings, /declaredNonUsResident/);
  assert.match(settings, /declaredNotPep/);
  assert.match(settings, /id="declaration-non-us-resident"/);
  assert.match(settings, /id="declaration-not-pep"/);
  assert.match(settings, /I confirm that I am not a resident of the United States/);
  assert.match(settings, /close associate of a PEP/);
  assert.match(settings, /disabled=\{submittingKyc \|\| !declaredNonUsResident \|\| !declaredNotPep\}/);
  assert.match(settings, /nonUsResident: declaredNonUsResident/);
  assert.match(settings, /notPoliticallyExposed: declaredNotPep/);
  assert.match(settings, /secure hosted verification page/);
  assert.doesNotMatch(settings, /id="input-kyc-docnum"/);
  assert.doesNotMatch(settings, /id="input-kyc-street"/);
  assert.doesNotMatch(settings, /id="input-kyc-city"/);
});

test("PG17 rehearsal verifies browser denial, service-role attestation, and KYC record ACLs", () => {
  assert.match(rehearsal, /kyc_regulatory_declarations/);
  assert.match(rehearsal, /authenticated_select: false/);
  assert.match(rehearsal, /service_insert: false/);
  assert.match(rehearsal, /non_us_resident AND not_politically_exposed_person/);
});
