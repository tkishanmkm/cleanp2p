import { ScamSafetyGuideTemplate } from '@/components/guides/ScamSafetyGuideTemplate';

export const metadata = {
  title: 'Fake Payment Proof & Spoofed SMS | WAYONES Guides',
  description: 'Protect yourself from altered payment screenshots, spoofed bank SMS notifications, and recycled UTR numbers in P2P trades.',
};

export default function FakePaymentProofGuidePage() {
  return <ScamSafetyGuideTemplate slug="fake-payment-proof" />;
}
