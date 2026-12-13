import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const locales = ["en","ar","fr","hi","ko","pt-BR","ru","es","vi","zh-CN","zh-TW"];
const required = [
  "kycAlreadyApproved",
  "kycAttemptsExhausted",
  "kycSubmissionsUnavailable",
  "kycFreeSelfHostedNotice",
  "kycContactSupport",
  "freeKycAvailability",
  "identityKycProviderNotice",
];

test("KYC disabled-state safety notices exist in every supported locale", () => {
  for (const locale of locales) {
    const dictionary = JSON.parse(readFileSync(new URL(`../src/locales/${locale}.json`, import.meta.url), "utf8"));
    for (const key of required) {
      assert.equal(typeof dictionary.uiText?.[key], "string", `${locale} is missing uiText.${key}`);
      assert.ok(dictionary.uiText[key].trim().length > 0, `${locale} has empty uiText.${key}`);
    }
  }
});

test("KYC notices accurately state that self-hosted checks are not production validated", () => {
  const en = JSON.parse(readFileSync(new URL("../src/locales/en.json", import.meta.url), "utf8"));
  assert.match(en.uiText.kycFreeSelfHostedNotice, /not passed production validation/i);
  assert.match(en.uiText.identityKycProviderNotice, /not yet validated for production approvals/i);
  assert.match(en.uiText.kycSubmissionsUnavailable, /temporarily unavailable/i);
});
