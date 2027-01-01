import { ScamSafetyGuideTemplate } from '@/components/guides/ScamSafetyGuideTemplate';

export const metadata = {
  title: 'Safe Payment Verification & Escrow Release Checklist | Wayones Guides',
  description: 'A practical buyer and seller checklist for confirming settled payments and resolving payment mismatches before escrow release.',
};

export default function SafePaymentAndReleaseChecklistGuidePage() {
  return <ScamSafetyGuideTemplate slug="safe-payment-and-release-checklist" />;
}
