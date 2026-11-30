import { describe, expect, test } from 'bun:test';
import { normalizeAdPaymentMethods, SUPPORTED_AD_PAYMENT_METHODS } from '../src/lib/payment-method-catalog';

describe('supported ad payment methods', () => {
  test('accepts and canonicalizes methods from the displayed catalogue', () => {
    expect(normalizeAdPaymentMethods(['upi', 'PayPal'])).toEqual(['UPI', 'PayPal']);
    expect(normalizeAdPaymentMethods('Bank Transfer')).toEqual(['Bank Transfer']);
    expect(SUPPORTED_AD_PAYMENT_METHODS.length).toBeGreaterThan(50);
  });

  test('accepts legacy JSON-encoded arrays without crashing edit forms', () => {
    expect(normalizeAdPaymentMethods('["UPI","PayPal"]')).toEqual(['UPI', 'PayPal']);
    expect(normalizeAdPaymentMethods('["UPI","unsupported"]')).toBeNull();
    expect(normalizeAdPaymentMethods('["UPI"')).toBeNull();
  });

  test('rejects arbitrary custom methods and unsupported input', () => {
    expect(normalizeAdPaymentMethods(['My Private Payment App'])).toBeNull();
    expect(normalizeAdPaymentMethods(['UPI', 'not-in-catalogue'])).toBeNull();
    expect(normalizeAdPaymentMethods([])).toBeNull();
    expect(normalizeAdPaymentMethods(['UPI', 'PayPal', 'Cash in Person', 'M-Pesa', 'Paytm', 'Zelle'])).toBeNull();
    expect(normalizeAdPaymentMethods([null])).toBeNull();
  });

  test('deduplicates methods case-insensitively', () => {
    expect(normalizeAdPaymentMethods(['upi', 'UPI', 'PayPal'])).toEqual(['UPI', 'PayPal']);
  });
});
