import { AuthForm } from '@/components/auth/auth-form';
import { ModeToggle } from '@/components/mode-toggle';
import { LanguageSwitcher } from '@/components/i18n/language-switcher';

export const metadata = {
  title: 'Sign Up',
  description: 'Create a free account on Wayones.',
};

export default function SignupPage() {
  return (
    <div className="min-h-screen bg-slate-50 dark:bg-[#07090e] text-slate-900 dark:text-slate-100 flex flex-col p-4 transition-colors">
      <div className="flex w-full items-center justify-end gap-2 pb-2">
        <LanguageSwitcher compact />
        <ModeToggle />
      </div>
      <div className="flex flex-1 items-center justify-center">
        <AuthForm mode="signup" />
      </div>
    </div>
  );
}

