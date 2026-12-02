import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import typescript from 'typescript';
const read = (file) => readFileSync(file, 'utf8');
const flatten = (value, prefix = '') => { const result = new Map(); for (const [key, child] of Object.entries(value)) { const next = prefix ? `${prefix}.${key}` : key; if (child && typeof child === 'object' && !Array.isArray(child)) { for (const [nestedKey, nestedValue] of flatten(child, next)) result.set(nestedKey, nestedValue); } else result.set(next, child); } return result; };
const constants = read('src/lib/constants.ts');
const supported = [...constants.matchAll(/\{ code: '([^']+)'/g)].map((match) => match[1]);
const localeDir = 'src/locales';
const english = flatten(JSON.parse(read(path.join(localeDir, 'en.json'))));
const translations = Object.fromEntries(supported.map((code) => [code, flatten(JSON.parse(read(path.join(localeDir, `${code}.json`))))]));
const placeholders = (value) => [...String(value).matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((m) => m[1]).sort();
test('every selectable language has a complete locale file with exactly the English key set', () => { assert.equal(supported.length, 11); assert.equal(new Set(supported).size, supported.length); for (const code of supported) { const locale=translations[code]; assert.ok(locale, `Missing locale ${code}`); assert.deepEqual([...locale.keys()].sort(), [...english.keys()].sort(), `${code} has missing or extra keys`); for (const [key,value] of locale) { assert.notEqual(value,null,`${code}.${key} is null`); assert.notEqual(value,'',`${code}.${key} is empty`); if(typeof english.get(key)==='string'&&typeof value==='string') assert.deepEqual(placeholders(value),placeholders(english.get(key)),`${code}.${key} has mismatched placeholders`); } } });
test('partial locale files are not exposed as supported languages', () => { const files=readdirSync(localeDir).filter(f=>f.endsWith('.json')).map(f=>f.slice(0,-5)); for(const code of ['bho','en-IN']) { assert.ok(files.includes(code)); assert.ok(!supported.includes(code)); } });
test('provider, settings selector and server validation use the same language registry', () => { const provider=read('src/context/i18n-context.tsx'), settings=read('src/app/settings/page.tsx'), api=read('src/app/api/user/settings/route.ts'); assert.match(provider,/SUPPORTED_LANGUAGE_CODES\.includes/); assert.match(provider,/paxones-language/); assert.match(provider,/tradeflow-lang/); assert.match(provider,/addEventListener\('storage'/); assert.match(provider,/document\.documentElement\.lang = language/); assert.match(provider,/document\.documentElement\.dir = language === 'ar' \? 'rtl' : 'ltr'/); assert.match(settings,/const \{ language: activeAppLanguage, setLanguage: setAppLanguage, t \} = useI18n\(\)/); assert.match(settings,/setAppLanguage\(nextLanguage\)/); assert.match(settings,/settings\.platformLanguage/); assert.match(api,/new Set\(SUPPORTED_LANGUAGE_CODES\)/); });
test('both public and authenticated navigation expose the shared language provider', () => { for(const file of ['src/components/layout/header.tsx','src/components/dashboard/header.tsx']) { const source=read(file); assert.match(source,/useI18n\(/,`${file} must use shared context`); assert.match(source,/setLanguage\(/,`${file} must apply language choices through provider`); } });

const sourceFiles = [];
const walkUi = (directory) => { for (const entry of readdirSync(directory, { withFileTypes: true })) { const full = path.join(directory, entry.name); if (entry.isDirectory()) walkUi(full); else if (full.endsWith('.tsx')) sourceFiles.push(full); } };
walkUi('src/app');
walkUi('src/components');
const dictionaryText = new Set([...english.values()].filter((value) => typeof value === 'string').map((value) => value.replace(/\s+/g, ' ').trim()).filter((value) => value && /[A-Za-z]/.test(value)));
test('all visible static JSX text is connected to the active locale', () => {
  const remaining = [];
  const excluded = new Set(['code', 'pre', 'script', 'style', 'svg', 'textarea', 'noscript', 'template']);
  for (const file of sourceFiles) {
    const text = read(file);
    const parsed = typescript.createSourceFile(file, text, typescript.ScriptTarget.Latest, true, typescript.ScriptKind.TSX);
    const visit = (node, ancestors = []) => {
      if (typescript.isJsxText(node)) {
        const label = node.getText(parsed).replace(/\s+/g, ' ').trim();
        if (label && /[\p{L}]/u.test(label) && !ancestors.some((name) => excluded.has(name.toLowerCase()))) remaining.push(file + ': ' + label);
      }
      let next = ancestors;
      if (typescript.isJsxElement(node)) next = [...ancestors, node.openingElement.tagName.getText(parsed)];
      if (typescript.isJsxSelfClosingElement(node)) next = [...ancestors, node.tagName.getText(parsed)];
      typescript.forEachChild(node, (child) => visit(child, next));
    };
    visit(parsed);
  }
  assert.deepEqual(remaining, [], 'Every user-facing static JSX text block should use LocalizedText or an explicit translation key.');
});
test('shared text wrapper and provider support live translations and interpolation', () => {
  const component = read('src/components/i18n/localized-text.tsx');
  const provider = read('src/context/i18n-context.tsx');
  assert.match(component, /useI18n\(\)/);
  assert.match(component, /translateText\(value\)/);
  assert.match(provider, /translateText: \(text: string\) => string/);
  assert.match(provider, /values\?: Record<string, string \| number>/);
  assert.match(provider, /text\.replace/);
});

test('shared Button, Input and Textarea primitives translate button text and input labels', () => {
  const button = read('src/components/ui/button.tsx');
  const input = read('src/components/ui/input.tsx');
  const textarea = read('src/components/ui/textarea.tsx');
  for (const source of [button, input, textarea]) assert.match(source, /useOptionalI18n/);
  assert.match(button, /localizeChildren\(children, translateText\)/);
  for (const source of [input, textarea]) {
    assert.match(source, /translateText\(placeholder\)/);
    assert.match(source, /translateText\(title\)/);
    assert.match(source, /translateText\(ariaLabel\)/);
  }
});

test('standalone authentication and admin routes retain language access', () => {
  const floating = read('src/components/i18n/floating-language-switcher.tsx');
  const layout = read('src/app/layout.tsx');
  for (const path of ['/forgot-password', '/reset-password', '/auth/2fa', '/auth/auth-code-error', '/dashboard/banned', '/dashboard/kyc/callback', '/verify/done', '/adminnarayan/login', '/adminnarayan/login/challenge', '/unauthorized']) assert.ok(floating.includes("'" + path + "'"), path + ' should expose a language picker');
  assert.match(layout, /FloatingLanguageSwitcher/);
});

test('signed-in language preference remains consistent across app navigation', () => {
  const auth = read('src/components/providers/auth-provider.tsx');
  const provider = read('src/context/i18n-context.tsx');
  assert.match(auth, /export function useOptionalAuth\(\)/);
  assert.match(provider, /const authenticatedUserId = authContext\?\.user\?\.uid/);
  assert.match(provider, /p2p_preferences_' \+ authenticatedUserId/);
  assert.match(provider, /SUPPORTED_LANGUAGE_CODES\.includes\(preferences\.language\)/);
  assert.match(provider, /cloudPreferredLanguage/);
  assert.match(provider, /cloudLanguageUpdatedAt/);
  assert.match(provider, /supabase\.auth\.updateUser/);
  assert.match(provider, /preferred_language_updated_at/);
  assert.ok(provider.includes('remoteTime > (Number.isFinite(localTime) ? localTime : 0)'));
  const settings = read('src/app/settings/page.tsx');
  assert.ok(settings.includes('setSelectedLanguage(activeAppLanguage)'));
  assert.doesNotMatch(settings, /setAppLanguage(pref.language)/);
});


test('priority authentication, KYC, onboarding, and trade phrases are translated in every selectable locale', () => {
  const english = JSON.parse(read(path.join(localeDir, 'en.json')));
  const keys = Object.keys(english.uiText || {});
  assert.ok(keys.length >= 40, 'Expected a substantial priority-flow translation set');
  for (const code of supported) {
    const locale = JSON.parse(read(path.join(localeDir, code + '.json')));
    assert.deepEqual(Object.keys(locale.uiText || {}).sort(), keys.sort(), code + ' is missing priority-flow phrases');
    for (const key of keys) {
      assert.ok(typeof locale.uiText[key] === 'string' && locale.uiText[key].trim(), code + '.uiText.' + key + ' must be non-empty');
      if (code !== 'en' && !['kycVerification', 'bitcoinAssetName', 'ethereumAssetName', 'litecoinAssetName', 'userAgent', 'adminBadge', 'uuidLabel', 'btcBitcoin', 'ethEthereum', 'usdtTether', 'trxTron', 'crypto', 'dateUtc', 'transactionsLabel'].includes(key)) assert.notEqual(locale.uiText[key], english.uiText[key], code + '.uiText.' + key + ' is still English');
    }
  }
});


test('priority customer journeys have no untranslated LocalizedText literals', () => {
  const priorityFiles = [
    'src/app/login/page.tsx', 'src/app/signup/page.tsx', 'src/components/auth/auth-form.tsx',
    'src/app/forgot-password/page.tsx', 'src/app/reset-password/page.tsx', 'src/app/auth/2fa/page.tsx',
    'src/app/(full-page)/settings/identity/page.tsx', 'src/components/KYCVerifyButton.tsx', 'src/components/onboarding-form.tsx',
    'src/app/(dashboard)/buy/page.tsx', 'src/app/(dashboard)/sell/page.tsx', 'src/app/(dashboard)/ads/create/page.tsx',
    'src/app/(dashboard)/ads/edit/[adId]/page.tsx', 'src/app/trade/initiate/[adId]/page.tsx', 'src/components/TradeRoom.tsx',
    'src/components/trade/trade-chat.tsx', 'src/components/trade/trade-details.tsx', 'src/app/(dashboard)/wallets/page.tsx',
    'src/components/wallets/DepositQR.tsx', 'src/components/wallets/deposit-form.tsx', 'src/components/wallets/withdraw-dialog.tsx',
    'src/app/(dashboard)/support/page.tsx', 'src/components/support/support-form.tsx'
  ];
  const normalize = (value) => value.replace(/&amp;/g, '&').replace(/&apos;|&#39;/g, "'").replace(/&quot;|&ldquo;|&rdquo;/g, '"').replace(/&lsquo;|&rsquo;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();
  const dictionary = new Set([...english.values()].filter((value) => typeof value === 'string').map(normalize));
  const nonLinguistic = new Set(['BTC', 'ETH', 'USDT', 'LTC', 'USD', 'sat/vB', 'Gwei', 'Enter ?', 'Shift+Enter', 'User-Agent', '($10 USD)', '&rarr;', '"']);
  const missing = [];
  for (const file of priorityFiles) {
    const source = read(file);
    const parsed = typescript.createSourceFile(file, source, typescript.ScriptTarget.Latest, true, typescript.ScriptKind.TSX);
    const visit = (node) => {
      if (typescript.isJsxElement(node) || typescript.isJsxSelfClosingElement(node)) {
        const opening = typescript.isJsxElement(node) ? node.openingElement : node;
        if (opening.tagName.getText(parsed) === 'LocalizedText') {
          for (const attribute of opening.attributes.properties) {
            if (!typescript.isJsxAttribute(attribute) || attribute.name.getText(parsed) !== 'value' || !attribute.initializer) continue;
            const value = typescript.isStringLiteral(attribute.initializer) ? attribute.initializer.text : (typescript.isJsxExpression(attribute.initializer) && attribute.initializer.expression && typescript.isStringLiteral(attribute.initializer.expression) ? attribute.initializer.expression.text : null);
            if (value && /[A-Za-z]/.test(value)) { const normalized = normalize(value); if (!dictionary.has(normalized) && !nonLinguistic.has(normalized) && !normalized.startsWith('Enter')) missing.push(file + ': ' + normalized); }
          }
        }
      }
      typescript.forEachChild(node, visit);
    };
    visit(parsed);
  }
  assert.deepEqual(missing, [], 'Priority auth/KYC/marketplace/trade/wallet/support screens contain untranslated literal text.');
});

test('wallet history pagination is a fully translated interpolated message', () => {
  const source = read('src/app/(dashboard)/wallets/page.tsx');
  assert.match(source, /t\('walletPage\.historyPagination', \{ count:/);
  assert.doesNotMatch(source, /record\(s\) \? Page/);
  for (const code of supported) {
    const locale = JSON.parse(read(path.join(localeDir, code + '.json')));
    assert.ok(locale.walletPage.historyPagination.includes('{count}'), code + ' must retain the count placeholder');
    assert.ok(locale.walletPage.historyPagination.includes('{page}'), code + ' must retain the page placeholder');
    assert.ok(locale.walletPage.historyPagination.includes('{total}'), code + ' must retain the total placeholder');
  }
});


test('native alert and confirm dialogs translate exact and interpolated messages', () => {
  const provider = read('src/context/i18n-context.tsx');
  assert.match(provider, /englishTextTemplates/);
  assert.ok(provider.includes('matchTranslationTemplate(normalized, template)'));
  assert.ok(provider.includes('t(template.key, values)'));
  assert.ok(provider.includes('window.alert = localizedAlert'));
  assert.ok(provider.includes('window.confirm = localizedConfirm'));
  assert.ok(provider.includes('window.prompt = localizedPrompt'));
  assert.ok(provider.includes('window.alert === localizedAlert'));
  assert.ok(provider.includes('window.confirm === localizedConfirm'));
  assert.ok(provider.includes('window.prompt === localizedPrompt'));
  const keys = ['authenticationRequired', 'genericError', 'actionFailedError', 'confirmFiatReceived', 'cancelTradeConfirm', 'releaseEscrowConfirm', 'refundEscrowConfirm', 'emergencyFreezeLiftConfirm', 'releaseEscrowAuthenticatorPrompt', 'adminWithdrawalRejectionReasonPrompt'];
  for (const code of supported) {
    const locale = JSON.parse(read(path.join(localeDir, code + '.json')));
    for (const key of keys) assert.ok(typeof locale.uiText[key] === 'string' && locale.uiText[key].trim(), code + '.uiText.' + key + ' must exist');
    for (const [key, names] of [['genericError', ['error']], ['balanceAdjusted', ['currency', 'balance']], ['userStatusUpdated', ['status']], ['roleUpdated', ['role']]]) {
      const placeholders = [...locale.uiText[key].matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((m) => m[1]).sort();
      assert.deepEqual(placeholders, names.slice().sort(), code + '.uiText.' + key + ' must preserve its dynamic placeholders');
    }
  }
});


test('every literal t() key used by the source exists in the English dictionary', () => {
  const sourceFiles = [];
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(tsx|ts)$/.test(entry.name)) sourceFiles.push(full);
    }
  };
  walk('src/app');
  walk('src/components');
  const missing = [];
  for (const file of sourceFiles) {
    const source = read(file);
    const parsed = typescript.createSourceFile(file, source, typescript.ScriptTarget.Latest, true, typescript.ScriptKind.TSX);
    const visit = (node) => {
      if (typescript.isCallExpression(node)) {
        const isT = (typescript.isIdentifier(node.expression) && node.expression.text === 't') ||
          (typescript.isPropertyAccessExpression(node.expression) && node.expression.name.text === 't');
        const argument = node.arguments[0];
        if (isT && argument && (typescript.isStringLiteral(argument) || typescript.isNoSubstitutionTemplateLiteral(argument))) {
          if (!english.has(argument.text)) missing.push(file + ': ' + argument.text);
        }
      }
      typescript.forEachChild(node, visit);
    };
    visit(parsed);
  }
  assert.deepEqual(missing, [], 'All literal translation keys must resolve to an English dictionary entry.');
});

test('every static user-facing JSX attribute has a dictionary translation entry', () => {
  const sourceFiles = [];
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (full.endsWith('.tsx')) sourceFiles.push(full);
    }
  };
  walk('src/app');
  walk('src/components');
  const attributeNames = new Set(['placeholder', 'title', 'aria-label', 'aria-description']);
  const nonCopyValues = new Set(['you@example.com', 'your_handle', 'pax-rec-XXXX-XXXX-XXXX', 'XXXX-XXXX']);
  const normalized = (value) => String(value)
    .replace(/&amp;/g, '&').replace(/&quot;|&ldquo;|&rdquo;/g, '"')
    .replace(/&apos;|&#39;|&lsquo;|&rsquo;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();
  const dictionaryText = new Set([...english.values()].filter((value) => typeof value === 'string').map(normalized));
  const missing = [];
  for (const file of sourceFiles) {
    const source = read(file);
    const parsed = typescript.createSourceFile(file, source, typescript.ScriptTarget.Latest, true, typescript.ScriptKind.TSX);
    const visit = (node) => {
      if (typescript.isJsxElement(node) || typescript.isJsxSelfClosingElement(node)) {
        const opening = typescript.isJsxElement(node) ? node.openingElement : node;
        const tag = opening.tagName.getText(parsed);
        for (const attribute of opening.attributes.properties) {
          if (!typescript.isJsxAttribute(attribute) || !attribute.initializer || !typescript.isStringLiteral(attribute.initializer)) continue;
          const name = attribute.name.getText(parsed);
          const isPaymentSheetCopy = tag === 'PaymentMethodSheet' && ['title', 'description'].includes(name);
          const isLocalizedTextCopy = tag === 'LocalizedText' && name === 'value';
          if (!attributeNames.has(name) && !isPaymentSheetCopy && !isLocalizedTextCopy) continue;
          const value = normalized(attribute.initializer.text);
          if (!/[A-Za-z]{2,}/.test(value) || nonCopyValues.has(value) || /^https?:\/\//i.test(value) || /^[A-Z0-9_-]{5,}$/.test(value)) continue;
          if (!dictionaryText.has(value)) missing.push(file + ': ' + name + ' = ' + value);
        }
      }
      typescript.forEachChild(node, visit);
    };
    visit(parsed);
  }
  assert.deepEqual(missing, [], 'Static placeholders, titles, accessibility labels and LocalizedText values must exist in the dictionary.');
});

test('native fields, links, buttons, div labels and select placeholders use translation-aware wrappers', () => {
  const wrappers = read('src/components/i18n/localized-native-elements.tsx');
  const select = read('src/components/ui/select.tsx');
  const paymentSheet = read('src/components/p2p/create-ad-form.tsx');
  for (const name of ['LocalizedInput', 'LocalizedTextarea', 'LocalizedButton', 'LocalizedDiv', 'LocalizedLink']) {
    assert.ok(wrappers.includes(name), name + ' wrapper must exist');
  }
  assert.match(wrappers, /translateText/);
  assert.match(select, /placeholder=\{typeof placeholder === 'string' \? translateText\(placeholder\) : placeholder\}/);
  assert.match(paymentSheet, /LocalizedText value=\{String\(title\)\}/);
  assert.match(paymentSheet, /LocalizedText value=\{String\(description\)\}/);
});



test('selected language is mirrored to a validated cookie for server-rendered pages', () => {
  const provider = read('src/context/i18n-context.tsx');
  const adminDashboard = read('src/app/adminnarayan/dashboard/page.tsx');
  assert.match(provider, /persistLanguageCookie/);
  assert.match(provider, /document\.cookie\.split\(';'\)/);
  assert.match(provider, /SUPPORTED_LANGUAGE_CODES\.includes\(cookieLanguage\)/);
  assert.match(provider, /persistLanguageCookie\(lang\)/);
  assert.match(adminDashboard, /await cookies\(\)/);
  assert.match(adminDashboard, /SUPPORTED_LANGUAGE_CODES\.includes\(cookieLanguage\)/);
  assert.match(adminDashboard, /toLocaleString\(appLocale/);
});

test('client-side number and date formatting always receives the active UI locale', () => {
  const sourceFiles = [];
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(tsx|ts)$/.test(entry.name)) sourceFiles.push(full);
    }
  };
  walk('src/app');
  walk('src/components');
  const missingLocale = [];
  for (const file of sourceFiles) {
    const source = read(file);
    if (!/^\uFEFF?\s*['"]use client['"];?/.test(source)) continue;
    const parsed = typescript.createSourceFile(file, source, typescript.ScriptTarget.Latest, true,
      file.endsWith('.tsx') ? typescript.ScriptKind.TSX : typescript.ScriptKind.TS);
    const visit = (node) => {
      if (typescript.isCallExpression(node) && typescript.isPropertyAccessExpression(node.expression) &&
        ['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString'].includes(node.expression.name.text)) {
        const locale = node.arguments[0];
        if (!locale || (typescript.isIdentifier(locale) && locale.text === 'undefined') ||
          (typescript.isStringLiteral(locale) && ['en-US', 'default'].includes(locale.text))) {
          missingLocale.push(file + ':' + (parsed.getLineAndCharacterOfPosition(node.getStart(parsed)).line + 1));
        }
      }
      typescript.forEachChild(node, visit);
    };
    visit(parsed);
  }
  assert.deepEqual(missingLocale, [], 'Client-rendered dates and numbers must use the active application language.');
});

test('Arabic RTL stylesheet mirrors legacy physical layout utilities', () => {
  const stylesheet = read('src/app/globals.css');
  assert.match(stylesheet, /Arabic RTL mirroring for physical-direction/);
  for (const rule of [
    /\.ml-2\s*\{[^}]*margin-inline-start/s,
    /\.pl-3\s*\{[^}]*padding-inline-start/s,
    /\.left-3\s*\{[^}]*inset-inline-start/s,
    /\.text-left\s*\{[^}]*text-align:start/s,
    /\.rounded-l-xl\s*\{[^}]*border-start-start-radius/s,
    /\.space-x-2\s*\{[^}]*tw-space-x-reverse/s,
  ]) assert.match(stylesheet, rule);
});


test('native language selector changes are handled by the root language provider', () => {
  const provider = read('src/context/i18n-context.tsx');
  const selector = read('src/components/i18n/language-switcher.tsx');
  assert.ok(provider.includes('handleNativeLanguageChange'));
  assert.ok(provider.includes("document.addEventListener('change', handleNativeLanguageChange, true)"));
  assert.ok(provider.includes("dataset.languageSelectionReady = 'true'"));
  assert.ok(provider.includes('SUPPORTED_LANGUAGE_CODES.includes(target.value)'));
  assert.ok(selector.includes('data-language-select="true"'));
  assert.ok(selector.includes('defaultValue={language}'));
  assert.ok(selector.includes('aria-label={visibleName}'));
});


test('client component directives remain first in every source module', () => {
  const sourceFiles = [];
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (['.tsx', '.ts', '.jsx', '.js'].some((suffix) => full.endsWith(suffix))) sourceFiles.push(full);
    }
  };
  walk('src');
  const invalid = [];
  for (const file of sourceFiles) {
    const source = read(file);
    const parsed = typescript.createSourceFile(file, source, typescript.ScriptTarget.Latest, true, file.endsWith('.tsx') ? typescript.ScriptKind.TSX : typescript.ScriptKind.TS);
    const directiveIndex = parsed.statements.findIndex((node) => typescript.isExpressionStatement(node) && typescript.isStringLiteral(node.expression) && node.expression.text === 'use client');
    if (directiveIndex > 0) invalid.push(file);
  }
  assert.deepEqual(invalid, [], 'The use client directive must precede all imports and expressions.');
});
