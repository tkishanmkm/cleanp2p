import { readFileSync } from "node:fs";
import { describe, expect, test } from "bun:test";

describe("wallet index sequence privilege migration", () => {
  const sql = readFileSync("supabase/migrations/20261130130000_restrict_wallet_index_sequence_privileges.sql", "utf8");

  test("revokes direct sequence access from public API roles", () => {
    expect(sql).toMatch(/REVOKE\s+ALL\s+ON\s+SEQUENCE\s+public\.user_wallet_index_seq\s+FROM\s+PUBLIC,\s*anon,\s*authenticated/i);
  });

  test("retains trusted service-role sequence usage", () => {
    expect(sql).toMatch(/GRANT\s+USAGE\s+ON\s+SEQUENCE\s+public\.user_wallet_index_seq\s+TO\s+service_role/i);
  });
});
