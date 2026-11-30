import { bankTransfers, onlineWallets, mobileMoney, cashPayments, giftCardPaymentMethods } from '@/lib/payment-methods';

function uniquePaymentMethods(values: string[]): string[] {
  return Array.from(new Map(values.map((name) => [name.trim().toLocaleLowerCase('en-US'), name.trim()])).values());
}

export const AD_PAYMENT_METHOD_GROUPS = Object.freeze({
  bank: uniquePaymentMethods([
    ...bankTransfers.filter((name) => name !== 'and all major international and local banks...'),
    'IMPS', 'NEFT / RTGS', 'SEPA (EU) bank transfer', 'SEPA Instant', 'Wire Transfer',
    'Faster Payments (UK)', 'Interac e-Transfer (Canada)', 'ACH Transfer (USA)', 'Direct Deposit', 'UPI',
  ]),
  wallets: uniquePaymentMethods([
    ...onlineWallets,
    'Google Pay (GPay)', 'Wise (TransferWise)', 'AdvCash',
  ]),
  mobile: uniquePaymentMethods([
    ...mobileMoney, 'PayTM', 'EcoCash', 'TrueMoney',
  ]),
  cash: uniquePaymentMethods([
    ...cashPayments, 'Cash in Person', 'Cash Deposit to Bank', 'Postal Order',
  ]),
  giftcards: uniquePaymentMethods([
    ...giftCardPaymentMethods, 'Apple / iTunes Gift Card', 'Steam Wallet Gift Card',
    'PlayStation Network Card', 'Xbox Live Gift Card', 'Razer Gold',
    'Vanilla / Visa / Mastercard Prepaid',
  ]),
});

const catalogNames: string[] = Object.values(AD_PAYMENT_METHOD_GROUPS).flat();
const supportedByKey = new Map(catalogNames.map((name) => [name.trim().toLocaleLowerCase('en-US'), name.trim()]));
export const SUPPORTED_AD_PAYMENT_METHODS = Object.freeze(Array.from(new Set(supportedByKey.values())));
export function normalizeAdPaymentMethods(value: unknown): string[] | null {
  let values: unknown[] | null = null;
  if (Array.isArray(value)) {
    values = value;
  } else if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.startsWith('[')) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (!Array.isArray(parsed)) return null;
        values = parsed;
      } catch {
        return null;
      }
    } else {
      values = [value];
    }
  }
  if (!values || values.length < 1 || values.length > 5) return null;
  const result: string[] = [];
  const seen = new Set<string>();
  for (const item of values) {
    if (typeof item !== 'string') return null;
    const key = item.trim().toLocaleLowerCase('en-US');
    const canonical = supportedByKey.get(key);
    if (!canonical) return null;
    if (!seen.has(key)) { seen.add(key); result.push(canonical); }
  }
  return result.length >= 1 && result.length <= 5 ? result : null;
}
