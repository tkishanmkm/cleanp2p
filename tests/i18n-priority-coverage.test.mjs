import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const locales = ['ar', 'fr', 'hi', 'ko', 'pt-BR', 'ru', 'es', 'vi', 'zh-CN', 'zh-TW'];
const english = JSON.parse(readFileSync(join(root, 'src/locales/en.json'), 'utf8'));
const criticalHomeKeys = [
  'heroSubtitle', 'howItWorksSubtitle', 'step1Title', 'step1Desc',
  'step2Title', 'step2Desc', 'step3Title', 'step3Desc',
  'step4Title', 'step4Desc', 'securitySubtitle',
];

test('critical homepage onboarding and security copy is translated in every supported locale', () => {
  const failures = [];
  for (const locale of locales) {
    const translated = JSON.parse(readFileSync(join(root, `src/locales/${locale}.json`), 'utf8'));
    for (const key of criticalHomeKeys) {
      const value = translated.home?.[key];
      if (typeof value !== 'string' || !value.trim() || value === english.home[key]) {
        failures.push(`${locale}: home.${key}`);
      }
    }
  }
  assert.deepEqual(failures, [], `Missing or English-fallback translations:\n${failures.join('\n')}`);
});

test('all supported locales contain the same top-level translation namespaces as English', () => {
  const expected = Object.keys(english).sort();
  for (const locale of locales) {
    const translated = JSON.parse(readFileSync(join(root, `src/locales/${locale}.json`), 'utf8'));
    assert.deepEqual(Object.keys(translated).sort(), expected, `${locale} namespace structure differs from English`);
  }
});

test('marketplace ad-management labels are translated or valid shared French cognates', () => {
  const keys = ['type', 'status', 'actions', 'info'];
  const validShared = new Set(['fr:type', 'fr:actions']);
  const failures = [];
  for (const locale of locales) {
    const translated = JSON.parse(readFileSync(join(root, `src/locales/${locale}.json`), 'utf8'));
    for (const key of keys) {
      const value = translated.manageAds?.[key];
      if (typeof value !== 'string' || !value.trim() || (value === english.manageAds[key] && !validShared.has(`${locale}:${key}`))) {
        failures.push(`${locale}: manageAds.${key}`);
      }
    }
  }
  assert.deepEqual(failures, [], `Missing or English-fallback ad-management labels:\n${failures.join('\n')}`);
});

test('trade chat presence indicators are localized in every supported language', () => {
  for (const locale of locales) {
    const translated = JSON.parse(readFileSync(join(root, `src/locales/${locale}.json`), 'utf8'));
    for (const key of ['presenceOnline', 'presenceOffline']) {
      assert.ok(typeof translated.tradeChat?.[key] === 'string' && translated.tradeChat[key].trim(), `${locale}: tradeChat.${key} is missing`);
    }
  }
  const portuguese = JSON.parse(readFileSync(join(root, 'src/locales/pt-BR.json'), 'utf8'));
  assert.notEqual(portuguese.tradeChat.presenceOnline, english.tradeChat.presenceOnline);
  assert.notEqual(portuguese.tradeChat.presenceOffline, english.tradeChat.presenceOffline);
});

test('deposit transaction confirmation prompts and toast messages are translated in every supported locale', () => {
  const keys = ['txIdInvalid', 'submittedTitle', 'submittedDescription', 'submissionFailedTitle', 'addressCopiedTitle'];
  const failures = [];
  for (const locale of locales) {
    const translated = JSON.parse(readFileSync(join(root, `src/locales/${locale}.json`), 'utf8'));
    for (const key of keys) {
      const value = translated.depositConfirmation?.[key];
      if (typeof value !== 'string' || !value.trim() || value === english.depositConfirmation?.[key]) {
        failures.push(`${locale}: depositConfirmation.${key}`);
      }
    }
  }
  assert.deepEqual(failures, [], `Missing deposit-confirmation translations:\n${failures.join('\n')}`);
});


test('wallet deposit address copy notifications are translated in every supported locale', () => {
  const keys = ['addressCopiedTitle', 'addressCopiedDescription'];
  const failures = [];
  for (const locale of locales) {
    const translated = JSON.parse(readFileSync(join(root, 'src/locales/' + locale + '.json'), 'utf8'));
    for (const key of keys) {
      const value = translated.walletNotifications?.[key];
      if (typeof value !== 'string' || !value.trim() || value === english.walletNotifications?.[key]) failures.push(locale + ': walletNotifications.' + key);
    }
  }
  assert.deepEqual(failures, [], 'Missing wallet notification translations:\n' + failures.join('\n'));
});


test('KYC verification errors are translated in every supported locale', () => {
  const keys = ['maxAttemptsError', 'startSessionFailed', 'sessionUrlMissing', 'unexpectedVerificationError', 'statusFetchFailed'];
  const failures = [];
  for (const locale of locales) {
    const translated = JSON.parse(readFileSync(join(root, 'src/locales/' + locale + '.json'), 'utf8'));
    for (const key of keys) { const value = translated.kyc?.[key]; if (typeof value !== 'string' || !value.trim() || value === english.kyc?.[key]) failures.push(locale + ': kyc.' + key); }
  }
  assert.deepEqual(failures, [], 'Missing KYC error translations:\n' + failures.join('\n'));
});


test('admin and support notifications are translated in every supported locale', () => {
  const keys = ['ticketFetchFailed','ticketUpdated','ticketStatusSet','ticketClosed','ticketReplyClosed','ticketUpdateFailed','ticketReplyFailed','supportAdminsLoadFailed','supportAdminUpdateFailed','supportAdminUpdated','adminLoggedOut','adminLogoutSuccess','adminLogoutFailed','adminLogoutError'];
  const failures = [];
  for (const locale of locales) {
    const translated = JSON.parse(readFileSync(join(root, 'src/locales/' + locale + '.json'), 'utf8'));
    for (const key of keys) {
      const value = translated.adminNotifications?.[key];
      if (typeof value !== 'string' || !value.trim() || value === english.adminNotifications?.[key]) failures.push(locale + ': adminNotifications.' + key);
    }
  }
  assert.deepEqual(failures, [], 'Missing admin notification translations:\n' + failures.join('\n'));
});


test('admin wallet and ledger notifications are translated in every supported locale', () => {
  const keys = ['withdrawalsFetchFailed','withdrawalApproved','withdrawalApprovedDescription','withdrawalApprovalFailed','withdrawalDeclined','withdrawalDeclinedDescription','withdrawalDeclineFailed','copiedToClipboard','escrowFetchFailed','transfersFetchFailed'];
  const failures = [];
  for (const locale of locales) {
    const translated = JSON.parse(readFileSync(join(root, 'src/locales/' + locale + '.json'), 'utf8'));
    for (const key of keys) {
      const value = translated.adminNotifications?.[key];
      if (typeof value !== 'string' || !value.trim() || value === english.adminNotifications?.[key]) failures.push(locale + ': adminNotifications.' + key);
    }
  }
  assert.deepEqual(failures, [], 'Missing admin wallet/ledger translations:\n' + failures.join('\n'));
});


test('admin user-management notifications are translated in every supported locale', () => {
  const keys = ['balanceAdjusted','balanceAdjustmentFailed','confirmSuspendUser','confirmReactivateUser','suspensionUpdateFailed','confirmRoleChange','roleUpdateFailed','makeAdmin','makeUser','suspend','reactivate'];
  const failures = [];
  for (const locale of locales) {
    const translated = JSON.parse(readFileSync(join(root, 'src/locales/' + locale + '.json'), 'utf8'));
    for (const key of keys) {
      const value = translated.adminNotifications?.[key];
      if (typeof value !== 'string' || !value.trim() || value === english.adminNotifications?.[key]) failures.push(locale + ': adminNotifications.' + key);
    }
  }
  assert.deepEqual(failures, [], 'Missing admin user-management translations:\n' + failures.join('\n'));
});


test('emergency freeze controls use translated safety messages in every locale', () => {
  const keys = ['emergencyFreezeReasonRequired','emergencyFreezeError','emergencyFreezeApplied','emergencyFreezeLiftConfirm','emergencyUnfreezeError','emergencyFreezeLifted','liftEmergencyFreeze','applyEmergencyFreeze','freezing','confirmEmergencyFreeze'];
  const failures = [];
  for (const locale of locales) {
    const translated = JSON.parse(readFileSync(join(root, 'src/locales/' + locale + '.json'), 'utf8'));
    for (const key of keys) {
      const value = translated.uiText?.[key];
      if (typeof value !== 'string' || !value.trim()) failures.push(locale + ': uiText.' + key);
    }
  }
  assert.deepEqual(failures, [], 'Missing emergency-freeze translations:\n' + failures.join('\n'));
});



test('admin deposit and wallet operations are translated in every locale', () => {
  const keys = ['depositTargetUserRequired','depositPositiveAmountRequired','depositBalanceAdjusted','depositBalanceAdjustmentFailed','walletMetricsUnavailable','walletMetricsUnavailableDescription','walletMetricsRefreshed','walletMetricsRefreshedDescription','withdrawalRejectionReasonPrompt','queuedWithdrawalRejectFailed','queuedWithdrawalRejected','queuedWithdrawalRefundFailed','sidebarLoggedOut','sidebarLogoutSuccess','sidebarLogoutFailed','sidebarLogoutError'];
  const failures = [];
  for (const locale of locales) {
    const translated = JSON.parse(readFileSync(join(root, 'src/locales/' + locale + '.json'), 'utf8'));
    for (const key of keys) {
      const value = translated.adminNotifications?.[key];
      if (typeof value !== 'string' || !value.trim()) failures.push(locale + ': adminNotifications.' + key);
    }
  }
  assert.deepEqual(failures, [], 'Missing admin wallet/deposit translations:\n' + failures.join('\n'));
});


test('data-driven admin dispute statuses are translated in every supported locale', () => {
  const keys = ['statusOpen','statusResolved','recommendationPending','recommendationApproved','recommendationRejected','recommendationApprovedPendingSettlement'];
  const failures = [];
  for (const locale of locales) {
    const translated = JSON.parse(readFileSync(join(root, 'src/locales/' + locale + '.json'), 'utf8'));
    for (const key of keys) {
      const value = translated.adminDisputes?.[key];
      if (typeof value !== 'string' || !value.trim() || value === english.adminDisputes?.[key]) failures.push(locale + ': adminDisputes.' + key);
    }
  }
  assert.deepEqual(failures, [], 'Missing admin dispute status translations:\n' + failures.join('\n'));
});
