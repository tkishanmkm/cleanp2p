import { ScamSafetyGuideTemplate } from '@/components/guides/ScamSafetyGuideTemplate';

export const metadata = {
  title: 'Overpayment, Split-Payment & Refund Scams | WAYONES Guides',
  description: 'Protect against split payments and excess fiat overpayment refund-redirect schemes.',
};

export default function OverpaymentRefundGuidePage() {
  return <ScamSafetyGuideTemplate slug="overpayment-refund-scams" />;
}
