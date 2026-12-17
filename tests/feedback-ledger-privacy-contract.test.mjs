import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const migration = read('supabase/migrations/20261216092000_feedback_ledger_private_reads.sql');
const ownProfile = read('src/app/profile/page.tsx');
const publicProfilePage = read('src/app/users/[username]/page.tsx');
const publicProfileApi = read('src/app/api/users/[username]/route.ts');
const tradeFeedbackApi = read('src/app/api/trade/feedback/route.ts');

test('feedback ledger removes anonymous direct reads and restricts authenticated reads to involved users', () => {
  assert.match(migration, /DROP POLICY IF EXISTS "Feedbacks are viewable by everyone" ON public\.feedbacks/);
  assert.match(migration, /REVOKE SELECT ON public\.feedbacks FROM anon/);
  assert.match(migration, /TO authenticated\s+USING\s*\([\s\S]*reviewer_id = auth\.uid\(\) OR reviewee_id = auth\.uid\(\)/);
  assert.match(migration, /REVOKE SELECT ON public\.feedback FROM anon/);
  assert.match(migration, /from_user = auth\.uid\(\) OR to_user = auth\.uid\(\)/);
});

test('signed-in own profile still reads feedback rows for the current user only', () => {
  assert.match(ownProfile, /reviewee_id\.eq\.\$\{userId\},reviewer_id\.eq\.\$\{userId\}/);
  assert.match(ownProfile, /to_user\.eq\.\$\{userId\},from_user\.eq\.\$\{userId\}/);
});

test('public profiles use server-only public projection and expose aggregates rather than raw ledger rows', () => {
  assert.match(publicProfilePage, /getSupabaseAdminClient\(\)/);
  assert.match(publicProfileApi, /supabaseAdmin/);
  assert.match(publicProfileApi, /positive_feedback_count/);
  assert.match(publicProfileApi, /negative_feedback_count/);
  assert.doesNotMatch(publicProfileApi, /comment:/);
  assert.doesNotMatch(publicProfileApi, /reviewer_id:/);
  assert.doesNotMatch(publicProfileApi, /reviewee_id:/);
});

test('trade feedback read adapter verifies participation before returning detailed feedback', () => {
  const participantCheck = tradeFeedbackApi.indexOf('user.id !== trade.buyer_id && user.id !== trade.seller_id');
  const feedbackQuery = tradeFeedbackApi.indexOf(".from('feedbacks')", participantCheck);
  assert.ok(participantCheck >= 0 && feedbackQuery > participantCheck);
  assert.match(tradeFeedbackApi, /user\.id !== trade\.buyer_id && user\.id !== trade\.seller_id/);
});
