import Link from "next/link";
import { ForgotPasswordForm } from "@/components/auth/forgot-password-form";
import { Logo } from "@/components/logo";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { LocalizedText } from '@/components/i18n/localized-text';

export const metadata = {
  title: 'Recover Account',
  description: 'Reset your Wayones account password securely.',
};

export default function ForgotPasswordPage() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-secondary/50 p-4">
      <Card className="w-full max-w-md">
        <CardHeader className="text-center">
          <Link href="/" className="flex justify-center mb-4">
            <Logo />
          </Link>
          <CardTitle className="text-2xl">
            <h1>{<LocalizedText value={"Recover Account"} />}</h1>
          </CardTitle>
          <CardDescription>
            {<LocalizedText value={"\r\n            Follow the instructions below to recover your account.\r\n          "} />}</CardDescription>
        </CardHeader>
        <CardContent>
          <ForgotPasswordForm />
        </CardContent>
      </Card>
    </div>
  );
}
