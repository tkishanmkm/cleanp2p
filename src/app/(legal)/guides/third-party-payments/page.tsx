import { ScamSafetyGuideTemplate } from '@/components/guides/ScamSafetyGuideTemplate';

export const metadata = {
  title: 'Third-Party Payments & Payer-Name Mismatches | WAYONES Guides',
  description: 'Why third-party bank transfers violate P2P safety rules and expose accounts to chargebacks and bank freeze liens.',
};

export default function ThirdPartyPaymentsGuidePage() {
  return <ScamSafetyGuideTemplate slug="third-party-payments" />;
}
