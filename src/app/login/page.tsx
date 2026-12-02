import { AuthForm } from '@/components/auth/auth-form';
import { ModeToggle } from '@/components/mode-toggle';
import { LanguageSwitcher } from '@/components/i18n/language-switcher';

export const metadata = {
  title: 'Login',
  description: 'Sign in to your Wayones account.',
};

export default function LoginPage() {
  return (
    <div className="relative min-h-screen bg-slate-50 dark:bg-[#07090e] text-slate-900 dark:text-slate-100 flex items-center justify-center p-4 transition-colors">
      <div className="absolute top-4 right-4 z-10">
        <LanguageSwitcher compact />
        <ModeToggle />
      </div>
      <AuthForm mode="login" />
    </div>
  );
}

