import { pg17Binary } from "./pg17-runtime.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";

const HAS_PG17 = existsSync(pg17Binary("initdb")) && existsSync(pg17Binary("pg_isready"));
const IS_ADMINISTRATOR = process.platform === "win32" && (() => {
  try {
    const groups = execFileSync("whoami.exe", ["/groups", "/fo", "csv"], {
      encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true
    });
    return groups.split(/\r?\n/).some((line) =>
      /S-1-5-32-544/i.test(line) && !/deny only/i.test(line) && /Enabled group/i.test(line)
    );
  } catch { return false; }
})();
const SKIP_REASON = !HAS_PG17
  ? "PostgreSQL 17 local binaries are unavailable."
  : IS_ADMINISTRATOR
    ? "Run under a standard non-admin Windows identity."
    : false;
const MIGRATION = "supabase/migrations/20261220120556_revoke_browser_maintain_financial_table_privileges.sql";

test("disposable PostgreSQL 17: remove browser MAINTAIN and anonymous transfer reads while retaining customer/service access", {
  skip: SKIP_REASON
}, async () => {
  const clusterDir = mkdtempSync(join(tmpdir(), "wayones-financial-maintain-revoke-pg17-"));
  const port = 59600 + (process.pid % 300);
  const host = "127.0.0.1";
  let pgProc = null;
  let startupError = "";
  const pool = new pg.Pool({ host, port, user: "postgres", database: "postgres", max: 4 });
  const migration = readFileSync(MIGRATION, "utf8");
  const buyer = "11111111-1111-4111-8111-111111111111";
  const seller = "22222222-2222-4222-8222-222222222222";

  try {
    execFileSync(pg17Binary("initdb"), [
      "-D", clusterDir, "-U", "postgres", "-A", "trust", "--encoding=UTF8", "--locale=C"
    ], { stdio: "ignore" });
    pgProc = spawn(pg17Binary("postgres"), [
      "-D", clusterDir, "-p", String(port), "-h", host,
      ...(process.platform === "win32" ? [] : ["-k", clusterDir])
    ], { stdio: ["ignore", "ignore", "pipe"] });
    pgProc.stderr?.setEncoding("utf8");
    pgProc.stderr?.on("data", (chunk) => { startupError += chunk; });

    let ready = false;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      if (pgProc.exitCode !== null) break;
      try {
        execFileSync(pg17Binary("pg_isready"), ["-h", host, "-p", String(port), "-U", "postgres"], {
          stdio: "ignore"
        });
        ready = true;
        break;
      } catch { await new Promise((resolve) => setTimeout(resolve, 250)); }
    }
    assert.ok(ready, "Disposable PG17 did not start: " + startupError);

    await pool.query([
      "CREATE ROLE anon NOLOGIN;",
      "CREATE ROLE authenticated NOLOGIN;",
      "CREATE ROLE service_role NOLOGIN BYPASSRLS;",
      "CREATE SCHEMA auth;",
      "GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;",
      "CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $fn$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $fn$;",
      "GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated, service_role;",
      "CREATE TABLE public.ads (id integer PRIMARY KEY, user_id uuid NOT NULL, active boolean NOT NULL, is_active boolean NOT NULL, is_deleted boolean NOT NULL, status text NOT NULL);",
      "CREATE TABLE public.p2p_ads (id integer PRIMARY KEY, user_id uuid NOT NULL, active boolean NOT NULL, is_active boolean NOT NULL, is_deleted boolean NOT NULL, status text NOT NULL);",
      "CREATE TABLE public.transfers (id integer PRIMARY KEY, sender_id uuid NOT NULL, recipient_id uuid NOT NULL, amount numeric NOT NULL);",
      "ALTER TABLE public.ads ENABLE ROW LEVEL SECURITY;",
      "ALTER TABLE public.p2p_ads ENABLE ROW LEVEL SECURITY;",
      "ALTER TABLE public.transfers ENABLE ROW LEVEL SECURITY;",
      "CREATE POLICY ads_public_active_read ON public.ads FOR SELECT TO anon USING (active AND is_active AND NOT is_deleted AND status='active');",
      "CREATE POLICY ads_authenticated_read ON public.ads FOR SELECT TO authenticated USING (user_id=auth.uid() OR (active AND is_active AND NOT is_deleted AND status='active'));",
      "CREATE POLICY p2p_ads_public_active_read ON public.p2p_ads FOR SELECT TO anon USING (active AND is_active AND NOT is_deleted AND status='ACTIVE');",
      "CREATE POLICY p2p_ads_authenticated_read ON public.p2p_ads FOR SELECT TO authenticated USING (user_id=auth.uid() OR (active AND is_active AND NOT is_deleted AND status='ACTIVE'));",
      "CREATE POLICY \"Users can view their sent and received transfers\" ON public.transfers FOR SELECT TO authenticated USING (auth.uid()=sender_id OR auth.uid()=recipient_id);",
      "CREATE POLICY transfer_service_role_all ON public.transfers FOR ALL TO service_role USING (true) WITH CHECK (true);",
      "GRANT SELECT ON public.ads, public.p2p_ads TO anon, authenticated, service_role;",
      "GRANT SELECT ON public.transfers TO PUBLIC, anon, authenticated, service_role;",
      "GRANT INSERT, UPDATE ON public.transfers TO service_role;",
      "GRANT MAINTAIN ON TABLE public.ads, public.p2p_ads, public.transfers TO PUBLIC, anon, authenticated, service_role;"
    ].join("\n"));

    await pool.query("INSERT INTO public.ads VALUES (1,$1,true,true,false,'active')", [seller]);
    await pool.query("INSERT INTO public.p2p_ads VALUES (1,$1,true,true,false,'ACTIVE')", [seller]);
    await pool.query("INSERT INTO public.transfers VALUES (1,$1,$2,12.5)", [seller, buyer]);

    const before = await pool.query(
      "SELECT has_table_privilege('anon','public.ads','MAINTAIN') AS anon_ads_maintain, " +
      "has_table_privilege('authenticated','public.ads','MAINTAIN') AS auth_ads_maintain, " +
      "has_table_privilege('anon','public.p2p_ads','MAINTAIN') AS anon_p2p_maintain, " +
      "has_table_privilege('authenticated','public.transfers','MAINTAIN') AS auth_transfers_maintain, " +
      "has_table_privilege('anon','public.transfers','SELECT') AS anon_transfers_select, " +
      "has_table_privilege('authenticated','public.transfers','SELECT') AS auth_transfers_select, " +
      "has_table_privilege('service_role','public.transfers','MAINTAIN') AS service_transfers_maintain"
    );
    assert.equal(before.rows[0].anon_ads_maintain, true);
    assert.equal(before.rows[0].auth_ads_maintain, true);
    assert.equal(before.rows[0].anon_p2p_maintain, true);
    assert.equal(before.rows[0].auth_transfers_maintain, true);
    assert.equal(before.rows[0].anon_transfers_select, true);
    assert.equal(before.rows[0].auth_transfers_select, true);
    assert.equal(before.rows[0].service_transfers_maintain, true);

    await pool.query(migration);
    await pool.query(migration);

    const after = await pool.query(
      "SELECT has_table_privilege('anon','public.ads','MAINTAIN') AS anon_ads_maintain, " +
      "has_table_privilege('authenticated','public.ads','MAINTAIN') AS auth_ads_maintain, " +
      "has_table_privilege('anon','public.p2p_ads','MAINTAIN') AS anon_p2p_maintain, " +
      "has_table_privilege('authenticated','public.p2p_ads','MAINTAIN') AS auth_p2p_maintain, " +
      "has_table_privilege('anon','public.transfers','MAINTAIN') AS anon_transfers_maintain, " +
      "has_table_privilege('authenticated','public.transfers','MAINTAIN') AS auth_transfers_maintain, " +
      "has_table_privilege('anon','public.transfers','SELECT') AS anon_transfers_select, " +
      "has_table_privilege('authenticated','public.transfers','SELECT') AS auth_transfers_select, " +
      "has_table_privilege('service_role','public.transfers','MAINTAIN') AS service_transfers_maintain, " +
      "has_table_privilege('service_role','public.transfers','SELECT') AS service_transfers_select, " +
      "has_table_privilege('service_role','public.transfers','INSERT') AS service_transfers_insert, " +
      "has_table_privilege('service_role','public.transfers','UPDATE') AS service_transfers_update, " +
      "has_table_privilege('anon','public.ads','SELECT') AS anon_ads_select, " +
      "has_table_privilege('authenticated','public.ads','SELECT') AS auth_ads_select, " +
      "has_table_privilege('anon','public.p2p_ads','SELECT') AS anon_p2p_select, " +
      "has_table_privilege('authenticated','public.p2p_ads','SELECT') AS auth_p2p_select"
    );
    const privileges = after.rows[0];
    for (const key of [
      "anon_ads_maintain", "auth_ads_maintain", "anon_p2p_maintain",
      "auth_p2p_maintain", "anon_transfers_maintain", "auth_transfers_maintain",
      "anon_transfers_select"
    ]) assert.equal(privileges[key], false, key + " must be revoked");
    for (const key of [
      "auth_transfers_select", "service_transfers_maintain", "service_transfers_select",
      "service_transfers_insert", "service_transfers_update",
      "anon_ads_select", "auth_ads_select", "anon_p2p_select", "auth_p2p_select"
    ]) assert.equal(privileges[key], true, key + " must be preserved");

    const anonClient = await pool.connect();
    try {
      await anonClient.query("SET ROLE anon");
      assert.equal((await anonClient.query("SELECT count(*)::integer AS n FROM public.ads")).rows[0].n, 1);
      assert.equal((await anonClient.query("SELECT count(*)::integer AS n FROM public.p2p_ads")).rows[0].n, 1);
      await assert.rejects(
        anonClient.query("SELECT * FROM public.transfers"),
        (error) => error.code === "42501"
      );
    } finally {
      await anonClient.query("RESET ROLE").catch(() => {});
      anonClient.release();
    }

    const authClient = await pool.connect();
    try {
      await authClient.query("SET ROLE authenticated");
      await authClient.query("SELECT set_config('request.jwt.claim.sub',$1,false)", [buyer]);
      const visible = await authClient.query("SELECT id, amount FROM public.transfers");
      assert.deepEqual(visible.rows, [{ id: 1, amount: "12.5" }]);
    } finally {
      await authClient.query("RESET ROLE").catch(() => {});
      authClient.release();
    }

    const serviceClient = await pool.connect();
    try {
      await serviceClient.query("SET ROLE service_role");
      await serviceClient.query("INSERT INTO public.transfers VALUES (2,$1,$2,7.5)", [seller, buyer]);
      await serviceClient.query("UPDATE public.transfers SET amount=8 WHERE id=2");
      assert.equal((await serviceClient.query("SELECT count(*)::integer AS n FROM public.transfers")).rows[0].n, 2);
    } finally {
      await serviceClient.query("RESET ROLE").catch(() => {});
      serviceClient.release();
    }

    console.log("PASS: browser MAINTAIN and anonymous transfer SELECT are removed; public ads, authenticated participant reads, service writes and service maintenance are preserved; migration is idempotent.");
  } finally {
    await pool.end().catch(() => {});
    if (pgProc && !pgProc.killed) {
      pgProc.kill("SIGTERM");
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    rmSync(clusterDir, { recursive: true, force: true });
  }
});
