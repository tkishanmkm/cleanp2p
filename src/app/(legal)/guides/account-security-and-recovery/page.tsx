import { ScamSafetyGuideTemplate } from '@/components/guides/ScamSafetyGuideTemplate';

export const metadata = {
  title: 'Account Security, Sign-in Safety & Recovery | Wayones Guides',
  description: 'Protect your Wayones account, authentication methods and recovery options from impersonation, phishing and unauthorized access.',
};

export default function AccountSecurityAndRecoveryGuidePage() {
  return <ScamSafetyGuideTemplate slug="account-security-and-recovery" />;
}
