import { ScamSafetyGuideTemplate } from '@/components/guides/ScamSafetyGuideTemplate';

export const metadata = {
  title: 'Bank Freezes, Reversals & Money-Mule Warnings | WAYONES Guides',
  description: 'Distinguish bank recall holds, cybercrime investigations, payment disputes, and money-mule liability in P2P trading.',
};

export default function PaymentReversalsMuleGuidePage() {
  return <ScamSafetyGuideTemplate slug="payment-reversals-and-mule-risk" />;
}
