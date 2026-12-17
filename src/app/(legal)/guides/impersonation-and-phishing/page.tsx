import { ScamSafetyGuideTemplate } from '@/components/guides/ScamSafetyGuideTemplate';

export const metadata = {
  title: 'Impersonation, Phishing & Remote-Access Scams | WAYONES Guides',
  description: 'Stop fake Telegram/WhatsApp bots, spoofed WAYONES moderators, and AnyDesk/TeamViewer remote-access theft.',
};

export default function ImpersonationPhishingGuidePage() {
  return <ScamSafetyGuideTemplate slug="impersonation-and-phishing" />;
}
