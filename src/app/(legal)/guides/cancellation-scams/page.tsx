import { ScamSafetyGuideTemplate } from '@/components/guides/ScamSafetyGuideTemplate';

export const metadata = {
  title: 'Cancellation After Payment & Mutual-Cancel Scams | WAYONES Guides',
  description: 'Never cancel an order after sending payment or succumb to pressured mutual cancellation tricks.',
};

export default function CancellationScamsGuidePage() {
  return <ScamSafetyGuideTemplate slug="cancellation-scams" />;
}
