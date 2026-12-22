export type P2PScamSignal =
  | 'OFF_PLATFORM_REDIRECT'
  | 'UPI_PIN_OR_QR_TRAP'
  | 'REMOTE_ACCESS_SCAM'
  | 'SUPPORT_OR_ESCROW_IMPERSONATION'
  | 'CANCEL_AFTER_PAYMENT_PRESSURE';

const MAX_P2P_FRAUD_SCAN_CHARS = 4096;

function containsAnyPhrase(text: string, phrases: readonly string[]): boolean {
  return phrases.some((phrase) => text.includes(phrase));
}

/**
 * Scans a bounded, punctuation-normalized message using literal phrase matching.
 * Capping before normalization keeps CPU and memory predictable for untrusted chat input.
 */
export function analyzeP2PMessageFraudSignals(text: string): P2PScamSignal[] {
  if (typeof text !== 'string' || text.length === 0) return [];

  const normalized = text
    .slice(0, MAX_P2P_FRAUD_SCAN_CHARS)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  if (!normalized) return [];

  const signals = new Set<P2PScamSignal>();

  if (containsAnyPhrase(normalized, [
    'telegram', 't me', 'whatsapp', 'wa me', 'signal app',
    'wechat', 'discord gg',
  ])) {
    signals.add('OFF_PLATFORM_REDIRECT');
  }

  if (
    containsAnyPhrase(normalized, [
      'enter your upi pin', 'enter upi pin', 'enter your pin',
      'upi pin to receive', 'upi pin receive', 'approve collect request',
      'approve the collect request',
    ]) ||
    ((normalized.includes('scan qr') || normalized.includes('scan this qr')) &&
      (normalized.includes('receive') || normalized.includes('get paid')))
  ) {
    signals.add('UPI_PIN_OR_QR_TRAP');
  }

  if (containsAnyPhrase(normalized, [
    'anydesk', 'teamviewer', 'quicksupport', 'rustdesk', 'ultraviewer',
    'screen share bank', 'screen share your bank', 'screen share upi',
    'screen share your upi', 'screen share app',
  ])) {
    signals.add('REMOTE_ACCESS_SCAM');
  }

  if (
    containsAnyPhrase(normalized, [
      'official escrow', 'official support', 'official wayones escrow',
      'official wayones support', 'escrow team bot', 'support team bot',
      'escrow team agent', 'support team agent', 'escrow team admin',
      'support team admin', 'escrow team moderator', 'support team moderator',
      'send your otp', 'send otp', 'share your otp', 'share otp',
      'enter your password', 'provide your password', 'requires your password',
      'share your seed', 'send your seed', 'private key', 'recovery code', '2fa',
    ])
  ) {
    signals.add('SUPPORT_OR_ESCROW_IMPERSONATION');
  }

  if (
    containsAnyPhrase(normalized, [
      'cancel order now', 'cancel the order now', 'cancel order first',
      'cancel the order first', 'cancel order after pay', 'cancel the order after pay',
      'mutual cancel', 'click cancel so i can release',
      'click cancel so i can refund',
    ])
  ) {
    signals.add('CANCEL_AFTER_PAYMENT_PRESSURE');
  }

  return Array.from(signals);
}
