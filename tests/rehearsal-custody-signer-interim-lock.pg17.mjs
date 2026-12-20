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
const MIGRATION = "supabase/migrations/20261220121500_revoke_direct_custody_signer_table_writes.sql";

test("disposable PG17: interim custody operations state is read-only to service_role until durable RPCs exist", {
  skip: SKIP_REASON
}, async () => {
  const clusterDir = mkdtempSync(join(tmpdir(), "wayones-custody-interim-lock-pg17-"));
  const port = 59700 + (process.pid % 200);
  const host = "127.0.0.1";
  let pgProc = null;
  let startupError = "";
  const pool = new pg.Pool({ host, port, user: "postgres", database: "postgres", max: 4 });
  const migration = readFileSync(MIGRATION, "utf8");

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
      "GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;",
      "CREATE TABLE public.custody_signer_operations (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), request_id text, operation_id text, idempotency_key text NOT NULL UNIQUE, status text DEFAULT 'SIGNED' NOT NULL CHECK (status = ANY (ARRAY['SIGNED'::text,'BROADCASTED'::text,'CONFIRMED'::text,'REJECTED'::text,'FAILED'::text])));",
      "ALTER TABLE public.custody_signer_operations ENABLE ROW LEVEL SECURITY;",
      "ALTER TABLE public.custody_signer_operations FORCE ROW LEVEL SECURITY;",
      "CREATE POLICY custody_signer_operations_service_only ON public.custody_signer_operations FOR ALL TO service_role USING (true) WITH CHECK (true);",
      "GRANT SELECT, INSERT, UPDATE ON public.custody_signer_operations TO service_role;"
    ].join("\n"));

    const before = await pool.query(
      "SELECT has_table_privilege('service_role','public.custody_signer_operations','SELECT') AS can_select, " +
      "has_table_privilege('service_role','public.custody_signer_operations','INSERT') AS can_insert, " +
      "has_table_privilege('service_role','public.custody_signer_operations','UPDATE') AS can_update"
    );
    assert.deepEqual(before.rows[0], { can_select: true, can_insert: true, can_update: true });

    await pool.query(migration);
    await pool.query(migration);

    const after = await pool.query(
      "SELECT has_table_privilege('service_role','public.custody_signer_operations','SELECT') AS can_select, " +
      "has_table_privilege('service_role','public.custody_signer_operations','INSERT') AS can_insert, " +
      "has_table_privilege('service_role','public.custody_signer_operations','UPDATE') AS can_update, " +
      "has_table_privilege('service_role','public.custody_signer_operations','DELETE') AS can_delete, " +
      "has_table_privilege('service_role','public.custody_signer_operations','TRUNCATE') AS can_truncate"
    );
    assert.deepEqual(after.rows[0], {
      can_select: true, can_insert: false, can_update: false, can_delete: false, can_truncate: false
    });

    const serviceClient = await pool.connect();
    try {
      await serviceClient.query("SET ROLE service_role");
      assert.equal((await serviceClient.query("SELECT count(*)::integer AS n FROM public.custody_signer_operations")).rows[0].n, 0);
      await assert.rejects(
        serviceClient.query("INSERT INTO public.custody_signer_operations(idempotency_key) VALUES ('forged-signed-operation')"),
        (error) => error.code === "42501"
      );
      await assert.rejects(
        serviceClient.query("UPDATE public.custody_signer_operations SET status='FAILED'"),
        (error) => error.code === "42501"
      );
    } finally {
      await serviceClient.query("RESET ROLE").catch(() => {});
      serviceClient.release();
    }

    const authenticatedClient = await pool.connect();
    try {
      await authenticatedClient.query("SET ROLE authenticated");
      await assert.rejects(
        authenticatedClient.query("SELECT * FROM public.custody_signer_operations"),
        (error) => error.code === "42501"
      );
      await assert.rejects(
        authenticatedClient.query("INSERT INTO public.custody_signer_operations(idempotency_key) VALUES ('browser-forge')"),
        (error) => error.code === "42501"
      );
    } finally {
      await authenticatedClient.query("RESET ROLE").catch(() => {});
      authenticatedClient.release();
    }

    console.log("PASS: service_role retains read-only diagnostics; all direct custody operation writes are denied; durable signer RPC schema is required before writes can return.");
  } finally {
    await pool.end().catch(() => {});
    if (pgProc && !pgProc.killed) {
      pgProc.kill("SIGTERM");
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    rmSync(clusterDir, { recursive: true, force: true });
  }
});
