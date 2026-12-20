import { PG17_BIN_DIR, pg17Binary } from "./pg17-runtime.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';

const PG_BIN = PG17_BIN_DIR;
const HAS_PG17 = existsSync(pg17Binary("initdb")) && existsSync(pg17Binary("pg_isready"));
const IS_ADMINISTRATOR = process.platform === 'win32' && (() => {
  try {
    const groups = execFileSync('whoami.exe', ['/groups', '/fo', 'csv'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    return groups.split(/\r?\n/).some((line) => /S-1-5-32-544/i.test(line) && !/deny only/i.test(line) && /Enabled group/i.test(line));
  } catch {
    return false;
  }
})();
const SKIP_REASON = !HAS_PG17
  ? 'PostgreSQL 17 local binaries are unavailable.'
  : IS_ADMINISTRATOR
    ? 'Run under a standard non-admin Windows identity.'
    : false;

test('disposable PG17 KYC minimisation rehearsal: atomic fingerprint upsert, null raw doc numbers, duplicate block & out-of-order protection', { skip: SKIP_REASON }, async () => {
  const clusterDir = mkdtempSync(join(tmpdir(), 'wayones-kyc-min-pg17-'));
  const port = 59800 + (process.pid % 400);
  const host = '127.0.0.1';
  let pgProc = null;
  const pool = new pg.Pool({ host, port, user: 'postgres', database: 'postgres' });

  const u1 = '11111111-1111-4111-8111-111111111111';
  const u2 = '22222222-2222-4222-8222-222222222222';
  const s1 = 's1-didit-session';
  const s2 = 's2-didit-session';
  const fp1 = 'a'.repeat(64);
  const digest1 = 'b'.repeat(64);
  const digest2 = 'c'.repeat(64);
  const digest3 = 'd'.repeat(64);
  const lease1 = '33333333-3333-4333-8333-333333333333';
  const lease2 = '44444444-4444-4444-8444-444444444444';
  const lease3 = '55555555-5555-4555-8555-555555555555';

  try {
    execFileSync(pg17Binary("initdb"), ['-D', clusterDir, '-U', 'postgres', '-A', 'trust', '--encoding=UTF8', '--locale=C'], { stdio: 'ignore' });
    pgProc = spawn(pg17Binary("postgres"), ['-D', clusterDir, '-p', String(port), '-h', host, ...(process.platform === 'win32' ? [] : ['-k', clusterDir])], { stdio: ['ignore', 'ignore', 'ignore'] });

    for (let i = 0; i < 40; i++) {
      try {
        execFileSync(pg17Binary("pg_isready"), ['-h', host, '-p', String(port)], { stdio: 'ignore' });
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 150));
      }
    }

    await pool.query(`
      CREATE ROLE anon NOLOGIN;
      CREATE ROLE authenticated NOLOGIN;
      CREATE ROLE service_role NOLOGIN;
      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE TABLE auth.users (id uuid PRIMARY KEY);
      CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
        SELECT COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), current_user);
      $$;

      CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
        SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
      $$;

      CREATE TYPE public.kyc_status_enum AS ENUM ('NOT_STARTED', 'PENDING_REVIEW', 'APPROVED', 'DECLINED', 'RESUBMIT_REQUIRED', 'SUPPORT_REQUIRED', 'EXPIRED', 'ABANDONED');

      CREATE TABLE public.profiles (
        id uuid PRIMARY KEY REFERENCES auth.users(id),
        kyc_status text DEFAULT 'not_started',
        is_banned boolean DEFAULT false,
        status text DEFAULT 'active',
        is_suspended boolean DEFAULT false,
        is_kyc_locked boolean DEFAULT false,
        is_verified boolean DEFAULT false,
        id_verified boolean DEFAULT false,
        kyc_retry_count integer DEFAULT 0,
        kyc_attempts integer DEFAULT 0,
        kyc_last_attempt_at timestamptz,
        kyc_approved_at timestamptz,
        suspension_reason text,
        full_name text,
        date_of_birth date,
        dob date,
        id_document_number text,
        country text,
        is_country_locked boolean DEFAULT false,
        address text,
        address_street text,
        is_address_locked boolean DEFAULT false,
        didit_session_id text,
        kyc_vendor_session_id text,
        updated_at timestamptz DEFAULT now()
      );

      CREATE TABLE public.kyc_verifications (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL REFERENCES auth.users(id),
        session_id text NOT NULL,
        status public.kyc_status_enum NOT NULL,
        decision jsonb DEFAULT '{}'::jsonb,
        vendor_data jsonb DEFAULT '{}'::jsonb,
        updated_at timestamptz DEFAULT now()
      );
      ALTER TABLE public.kyc_verifications ENABLE ROW LEVEL SECURITY;
      CREATE POLICY "Service role full access to kyc_verifications"
        ON public.kyc_verifications FOR ALL TO service_role
        USING (auth.role() = 'service_role') WITH CHECK (auth.role() = 'service_role');
      CREATE POLICY "Users can view own kyc verifications"
        ON public.kyc_verifications FOR SELECT TO authenticated
        USING (auth.uid() = user_id);
      GRANT ALL ON public.kyc_verifications TO anon, authenticated, service_role;

      CREATE TABLE public.kyc_webhook_events (
        id bigserial PRIMARY KEY,
        session_id text NOT NULL,
        event_key text NOT NULL,
        payload_digest text NOT NULL,
        status text NOT NULL,
        lease_token uuid,
        lease_expires_at timestamptz,
        processed_at timestamptz,
        updated_at timestamptz DEFAULT now(),
        CONSTRAINT kyc_webhook_events_session_event_key UNIQUE (session_id, event_key)
      );
    `);

    const fpTableSql = readFileSync('supabase/migrations/20261101150402_create_private_kyc_identity_fingerprints.sql', 'utf8');
    const denySql = `
      CREATE POLICY deny_anon_authenticated_access
        ON public.kyc_identity_fingerprints FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);
    `;
    const minSql = readFileSync('supabase/migrations/20261217100000_kyc_identity_fingerprint_minimisation.sql', 'utf8');
    await pool.query(fpTableSql);
    await pool.query(denySql);

    // Seed pre-migration legacy plaintext doc number to verify migration clears it cleanly
    await pool.query(`INSERT INTO auth.users (id) VALUES ('${u1}'), ('${u2}');`);
    await pool.query(`
      INSERT INTO public.profiles (id, didit_session_id, kyc_status, id_document_number)
      VALUES
        ('${u1}', '${s1}', 'in_review', 'LEGACY-RAW-DOC-123'),
        ('${u2}', '${s2}', 'in_review', NULL);
      INSERT INTO public.kyc_verifications (user_id, session_id, status) VALUES
        ('${u1}', '${s1}', 'PENDING_REVIEW'),
        ('${u2}', '${s2}', 'PENDING_REVIEW');
      INSERT INTO public.kyc_webhook_events (session_id, event_key, payload_digest, status, lease_token, lease_expires_at) VALUES
        ('${s1}', 'evt-1', '${digest1}', 'PROCESSING', '${lease1}', now() + interval '30 seconds'),
        ('${s1}', 'evt-late', '${digest2}', 'PROCESSING', '${lease2}', now() + interval '30 seconds'),
        ('${s2}', 'evt-2', '${digest3}', 'PROCESSING', '${lease3}', now() + interval '30 seconds');
    `);

    await pool.query(minSql);
    const declarationsSql = readFileSync(
      'supabase/migrations/20261220151000_kyc_regulatory_declarations_and_access.sql',
      'utf8',
    );
    await pool.query(declarationsSql);

    const kycAcl = await pool.query("SELECT has_table_privilege('anon','public.kyc_verifications','SELECT') AS anon_select, has_table_privilege('authenticated','public.kyc_verifications','SELECT') AS authenticated_select, has_table_privilege('service_role','public.kyc_verifications','SELECT') AS service_select, has_table_privilege('service_role','public.kyc_verifications','INSERT') AS service_insert, has_table_privilege('service_role','public.kyc_verifications','UPDATE') AS service_update, has_table_privilege('service_role','public.kyc_verifications','DELETE') AS service_delete");
    assert.deepEqual(kycAcl.rows[0], {
      anon_select: false,
      authenticated_select: false,
      service_select: true,
      service_insert: false,
      service_update: false,
      service_delete: false,
    });

    const declarationClient = await pool.connect();
    try {
      await declarationClient.query('BEGIN');
      await declarationClient.query("SET LOCAL request.jwt.claim.role = 'service_role'; SET LOCAL ROLE service_role;");
      const insertedDeclaration = await declarationClient.query("INSERT INTO public.kyc_regulatory_declarations (user_id,declaration_version,non_us_resident,not_politically_exposed_person) VALUES ($1,'wayones-kyc-2026-12-20.v1',true,true) RETURNING id,user_id,non_us_resident,not_politically_exposed_person", [u1]);
      assert.equal(insertedDeclaration.rowCount, 1);
      assert.equal(insertedDeclaration.rows[0].user_id, u1);
      await declarationClient.query('COMMIT');
    } catch (error) {
      await declarationClient.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      declarationClient.release();
    }

    const browserClient = await pool.connect();
    try {
      await browserClient.query('BEGIN');
      await browserClient.query("SET LOCAL request.jwt.claim.role = 'authenticated'; SET LOCAL ROLE authenticated;");
      await assert.rejects(
        browserClient.query('SELECT * FROM public.kyc_regulatory_declarations'),
        (error) => error?.code === '42501',
      );
      await browserClient.query('ROLLBACK');
    } catch (error) {
      await browserClient.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      browserClient.release();
    }

    const declarationAfter = await pool.query('SELECT count(*)::integer AS count FROM public.kyc_regulatory_declarations WHERE user_id=$1 AND non_us_resident AND not_politically_exposed_person', [u1]);
    assert.equal(declarationAfter.rows[0].count, 1);

    const cleared = await pool.query(`SELECT id_document_number FROM public.profiles WHERE id = $1`, [u1]);
    assert.equal(cleared.rows[0].id_document_number, null);

    // Unauthorized authenticated role must be rejected
    await assert.rejects(
      async () => {
        const c = await pool.connect();
        try {
          await c.query('BEGIN');
          await c.query(`SET LOCAL request.jwt.claim.role = 'authenticated'; SET LOCAL ROLE authenticated;`);
          await c.query(`
            SELECT public.apply_didit_webhook_state(
              '${u1}', '${s1}', 'evt-1', '${digest1}', '${lease1}',
              '{"kyc_status":"approved"}'::jsonb,
              'APPROVED'::public.kyc_status_enum,
              '{}'::jsonb,
              '{}'::jsonb
            );
          `);
          await c.query('COMMIT');
        } catch (e) {
          await c.query('ROLLBACK').catch(() => {});
          throw e;
        } finally {
          c.release();
        }
      },
      (err) => err?.code === '42501',
    );

    // Apply approval as service_role -> inserts fingerprint hash, strips it from vendor_data, leaves profile raw PII NULL
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL request.jwt.claim.role = 'service_role'; SET LOCAL ROLE service_role;`);
      await client.query(`
        SELECT public.apply_didit_webhook_state(
          '${u1}', '${s1}', 'evt-1', '${digest1}', '${lease1}',
          '{"kyc_status":"approved","is_verified":true,"id_verified":true,"full_name":"Asha Sharma","date_of_birth":"1995-05-12","country":"IN"}'::jsonb,
          'APPROVED'::public.kyc_status_enum,
          '{"status":"approved"}'::jsonb,
          '{"event_key":"evt-1","document_fingerprint_hash":"${fp1}"}'::jsonb
        );
      `);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }

    const profAfter = await pool.query(`SELECT kyc_status, is_verified, id_document_number, address_street FROM public.profiles WHERE id = $1`, [u1]);
    assert.equal(profAfter.rows[0].kyc_status, 'approved');
    assert.equal(profAfter.rows[0].is_verified, true);
    assert.equal(profAfter.rows[0].id_document_number, null);
    assert.equal(profAfter.rows[0].address_street, null);

    const fpAfter = await pool.query(`SELECT user_id, id_document_number_hash FROM public.kyc_identity_fingerprints`);
    assert.equal(fpAfter.rows.length, 1);
    assert.equal(fpAfter.rows[0].user_id, u1);
    assert.equal(fpAfter.rows[0].id_document_number_hash, fp1);

    const verAfter = await pool.query(`SELECT vendor_data FROM public.kyc_verifications WHERE user_id = $1`, [u1]);
    assert.equal(verAfter.rows[0].vendor_data.document_fingerprint_hash, undefined);
    assert.equal(verAfter.rows[0].vendor_data.event_key, 'evt-1');

    // Out-of-order delayed downgrade attempt (PENDING_REVIEW after APPROVED) must ignore cleanly without downgrading
    const lateClient = await pool.connect();
    let lateRes;
    try {
      await lateClient.query('BEGIN');
      await lateClient.query(`SET LOCAL request.jwt.claim.role = 'service_role'; SET LOCAL ROLE service_role;`);
      lateRes = await lateClient.query(`
        SELECT public.apply_didit_webhook_state(
          '${u1}', '${s1}', 'evt-late', '${digest2}', '${lease2}',
          '{"kyc_status":"in_review","is_verified":false,"id_verified":false}'::jsonb,
          'PENDING_REVIEW'::public.kyc_status_enum,
          '{}'::jsonb,
          '{"event_key":"evt-late"}'::jsonb
        ) AS res;
      `);
      await lateClient.query('COMMIT');
    } catch (e) {
      await lateClient.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      lateClient.release();
    }
    assert.equal(lateRes.rows[0].res.ignored, 'already_approved');
    const stillApproved = await pool.query(`SELECT is_verified, kyc_status FROM public.profiles WHERE id = $1`, [u1]);
    assert.equal(stillApproved.rows[0].is_verified, true);
    assert.equal(stillApproved.rows[0].kyc_status, 'approved');

    // Unique index prevents duplicate fingerprint reuse across second user
    const dupClient = await pool.connect();
    try {
      await dupClient.query('BEGIN');
      await dupClient.query(`SET LOCAL request.jwt.claim.role = 'service_role'; SET LOCAL ROLE service_role;`);
      await assert.rejects(
        dupClient.query(`
          SELECT public.apply_didit_webhook_state(
            '${u2}', '${s2}', 'evt-2', '${digest3}', '${lease3}',
            '{"kyc_status":"approved","is_verified":true,"id_verified":true}'::jsonb,
            'APPROVED'::public.kyc_status_enum,
            '{}'::jsonb,
            '{"event_key":"evt-2","document_fingerprint_hash":"${fp1}"}'::jsonb
          );
        `),
        (err) => err?.code === '23505',
      );
      await dupClient.query('ROLLBACK');
    } finally {
      dupClient.release();
    }
  } finally {
    await pool.end().catch(() => {});
    try {
      execFileSync(pg17Binary("pg_ctl"), ['-D', clusterDir, 'stop', '-m', 'immediate'], { stdio: 'ignore' });
    } catch {}
    try { pgProc?.kill('SIGTERM'); } catch {}
    try {
      rmSync(clusterDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
    } catch {}
  }
});
