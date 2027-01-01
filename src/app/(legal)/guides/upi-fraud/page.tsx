import { ScamSafetyGuideTemplate } from '@/components/guides/ScamSafetyGuideTemplate';

export const metadata = {
  title: 'UPI QR-Code, Collect Request & PIN Fraud (India Safety) | WAYONES Guides',
  description: 'Why UPI PINs only authorize payments, never receipts — essential India UPI safety guide.',
};

export default function UpiFraudGuidePage() {
  return <ScamSafetyGuideTemplate slug="upi-fraud" />;
}
