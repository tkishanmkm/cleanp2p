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
    const groups = execFileSync('whoami.exe', ['/groups', '/fo', 'csv'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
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

const MIGRATION = 'supabase/migrations/20261217080216_database_p2p_production_release_interlocks.sql';

test('disposable PG17 production P2P interlocks block direct trade inserts and active ad publication until DBA release', { skip: SKIP_REASON }, async () => {
  const clusterDir = mkdtempSync(join(tmpdir(), 'wayones-p2p-release-gate-pg17-'));
  const port = 59400 + (process.pid % 400);
  const host = '127.0.0.1';
  let pgProc = null;
  let startupError = '';
  const pool = new pg.Pool({ host, port, user: 'postgres', database: 'postgres' });

  try {
    execFileSync(pg17Binary("initdb"), [
      '-D', clusterDir, '-U', 'postgres', '-A', 'trust', '--encoding=UTF8', '--locale=C',
    ], { stdio: 'ignore' });

    pgProc = spawn(pg17Binary("postgres"), ['-D', clusterDir, '-p', String(port), '-h', host, ...(process.platform === 'win32' ? [] : ['-k', clusterDir])], {
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    pgProc.stderr?.setEncoding('utf8');
    pgProc.stderr?.on('data', (chunk) => { startupError += chunk; });

    let ready = false;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      if (pgProc.exitCode !== null) break;
      try {
        execFileSync(pg17Binary("pg_isready"), ['-h', host, '-p', String(port), '-U', 'postgres'], {
          stdio: 'ignore',
        });
        ready = true;
        break;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
    assert.ok(ready, 'Disposable PG17 did not start: ' + startupError);

    await pool.query([
      'CREATE ROLE anon NOLOGIN;',
      'CREATE ROLE authenticated NOLOGIN;',
      'CREATE ROLE service_role NOLOGIN;',
      'CREATE TABLE public.system_settings (key text PRIMARY KEY, value jsonb NOT NULL);',
      'INSERT INTO public.system_settings (key, value) VALUES',
      "('prevent_new_trades', 'true'::jsonb),",
      "('prevent_new_ads', 'true'::jsonb),",
      "('emergency_mode', 'false'::jsonb),",
      "('maintenance_mode', 'false'::jsonb);",
      'CREATE TABLE public.platform_settings (id integer PRIMARY KEY, global_kill_switch_active boolean NOT NULL);',
      'INSERT INTO public.platform_settings (id, global_kill_switch_active) VALUES (1, false);',
      'CREATE TABLE public.trades (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), buyer_id text NOT NULL, seller_id text NOT NULL, status text NOT NULL DEFAULT \'pending\');',
      'CREATE TABLE public.ads (id text PRIMARY KEY, active boolean DEFAULT false, is_active boolean DEFAULT false, status text DEFAULT \'paused\');',
      'CREATE TABLE public.p2p_ads (id text PRIMARY KEY, active boolean DEFAULT false, is_active boolean DEFAULT false, status text DEFAULT \'PAUSED\');',
      "INSERT INTO public.trades (id, buyer_id, seller_id, status) VALUES ('00000000-0000-4000-8000-000000000001', 'buyer-existing', 'seller-existing', 'pending');",
      "INSERT INTO public.ads (id, active, is_active, status) VALUES ('existing-ad', true, true, 'active');",
      "INSERT INTO public.p2p_ads (id, active, is_active, status) VALUES ('existing-p2p-ad', true, true, 'ACTIVE');",
    ].join('\n'));

    const migration = readFileSync(MIGRATION, 'utf8');
    await pool.query(migration);

    const gate = await pool.query(
      'SELECT new_p2p_trades_enabled, p2p_advertisements_enabled FROM private.production_p2p_release_gate WHERE id IS TRUE',
    );
    assert.deepEqual(gate.rows[0], {
      new_p2p_trades_enabled: false,
      p2p_advertisements_enabled: false,
    });

    const acl = await pool.query(
      "SELECT has_schema_privilege('authenticated', 'private', 'USAGE') AS schema_access, " +
      "has_table_privilege('authenticated', 'private.production_p2p_release_gate', 'SELECT') AS gate_read, " +
      "has_function_privilege('authenticated', 'private.assert_p2p_production_release(text)', 'EXECUTE') AS gate_execute",
    );
    assert.deepEqual(acl.rows[0], { schema_access: false, gate_read: false, gate_execute: false });

    // Existing-trade operations and deactivation remain available during prelaunch lockdown.
    await pool.query(
      "UPDATE public.trades SET status = 'completed' WHERE id = '00000000-0000-4000-8000-000000000001'",
    );
    await pool.query("UPDATE public.ads SET active = false, is_active = false, status = 'paused' WHERE id = 'existing-ad'");
    await pool.query("UPDATE public.p2p_ads SET active = false, is_active = false, status = 'PAUSED' WHERE id = 'existing-p2p-ad'");

    // New trades are blocked at the database boundary, not just at the API.
    await assert.rejects(
      () => pool.query("INSERT INTO public.trades (buyer_id, seller_id) VALUES ('buyer-new', 'seller-new')"),
      (error) => String(error.detail || error.message).includes('PRODUCTION_P2P_TRADE_RELEASE_DISABLED'),
    );

    // Both advertisement stores reject active publication and re-publication.
    await assert.rejects(
      () => pool.query("INSERT INTO public.ads (id, active, is_active, status) VALUES ('blocked-ad', true, true, 'active')"),
      (error) => String(error.detail || error.message).includes('PRODUCTION_P2P_ADS_RELEASE_DISABLED'),
    );
    await assert.rejects(
      () => pool.query("INSERT INTO public.p2p_ads (id, active, is_active, status) VALUES ('blocked-p2p-ad', true, true, 'ACTIVE')"),
      (error) => String(error.detail || error.message).includes('PRODUCTION_P2P_ADS_RELEASE_DISABLED'),
    );
    await assert.rejects(
      () => pool.query("UPDATE public.ads SET active = true, is_active = true, status = 'active' WHERE id = 'existing-ad'"),
      (error) => String(error.detail || error.message).includes('PRODUCTION_P2P_ADS_RELEASE_DISABLED'),
    );

    // Inactive drafts can still be created while publication remains disabled.
    await pool.query("INSERT INTO public.ads (id, active, is_active, status) VALUES ('draft-ad', false, false, 'paused')");
    await pool.query("INSERT INTO public.p2p_ads (id, active, is_active, status) VALUES ('draft-p2p-ad', false, false, 'PAUSED')");

    // The private release bits alone are insufficient: the canonical platform controls are second gates.
    await pool.query(
      'UPDATE private.production_p2p_release_gate SET new_p2p_trades_enabled = true, p2p_advertisements_enabled = true WHERE id IS TRUE',
    );
    await pool.query("UPDATE public.system_settings SET value = 'false'::jsonb WHERE key IN ('prevent_new_trades', 'prevent_new_ads')");
    await pool.query("UPDATE public.platform_settings SET global_kill_switch_active = false WHERE id = 1");

    await pool.query("INSERT INTO public.trades (buyer_id, seller_id) VALUES ('buyer-released', 'seller-released')");
    await pool.query("INSERT INTO public.ads (id, active, is_active, status) VALUES ('released-ad', true, true, 'active')");
    await pool.query("INSERT INTO public.p2p_ads (id, active, is_active, status) VALUES ('released-p2p-ad', true, true, 'ACTIVE')");

    await pool.query("UPDATE public.system_settings SET value = 'true'::jsonb WHERE key = 'prevent_new_trades'");
    await assert.rejects(
      () => pool.query("INSERT INTO public.trades (buyer_id, seller_id) VALUES ('buyer-platform-paused', 'seller-platform-paused')"),
      (error) => String(error.detail || error.message).includes('PLATFORM_TRADING_DISABLED'),
    );

    await pool.query("UPDATE public.system_settings SET value = 'false'::jsonb WHERE key = 'prevent_new_trades'");
    await pool.query("UPDATE public.system_settings SET value = 'true'::jsonb WHERE key = 'prevent_new_ads'");
    await assert.rejects(
      () => pool.query("INSERT INTO public.p2p_ads (id, active, is_active, status) VALUES ('platform-paused-ad', true, true, 'ACTIVE')"),
      (error) => String(error.detail || error.message).includes('PLATFORM_AD_CREATION_DISABLED'),
    );

    await pool.query("UPDATE public.system_settings SET value = 'false'::jsonb WHERE key = 'prevent_new_ads'");
    await pool.query("UPDATE public.platform_settings SET global_kill_switch_active = true WHERE id = 1");
    await assert.rejects(
      () => pool.query("INSERT INTO public.trades (buyer_id, seller_id) VALUES ('buyer-kill-switch', 'seller-kill-switch')"),
      (error) => String(error.detail || error.message).includes('PLATFORM_GLOBAL_RELEASE_BLOCKED'),
    );

    // Replaying the migration resets the private release bits to false.
    await pool.query(migration);
    const replayed = await pool.query(
      'SELECT new_p2p_trades_enabled, p2p_advertisements_enabled FROM private.production_p2p_release_gate WHERE id IS TRUE',
    );
    assert.deepEqual(replayed.rows[0], {
      new_p2p_trades_enabled: false,
      p2p_advertisements_enabled: false,
    });
    await assert.rejects(
      () => pool.query("INSERT INTO public.trades (buyer_id, seller_id) VALUES ('buyer-after-replay', 'seller-after-replay')"),
      (error) => String(error.detail || error.message).includes('PRODUCTION_P2P_TRADE_RELEASE_DISABLED'),
    );
  } finally {
    await pool.end().catch(() => undefined);
    if (pgProc && pgProc.exitCode === null) {
      pgProc.kill('SIGTERM');
      await new Promise((resolve) => setTimeout(resolve, 700));
    }
    rmSync(clusterDir, { recursive: true, force: true });
  }
});
