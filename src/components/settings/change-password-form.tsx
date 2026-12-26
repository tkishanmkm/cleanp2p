'use client';

import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import * as z from 'zod';
import { useToast } from '@/hooks/use-toast';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { Loader2 } from 'lucide-react';
import { supabase } from '@/lib/supabase/client';
import { useAuth } from '@/components/providers/auth-provider';
import { LocalizedText } from '@/components/i18n/localized-text';
import { assertPasswordNotCompromised } from '@/lib/security/password-breach-client';

const passwordSchema = z
  .object({
    currentPassword: z.string().min(1, 'Current password is required.'),
    newPassword: z.string().min(8, 'New password must be at least 8 characters.'),
  })
  .refine((data) => data.currentPassword !== data.newPassword, {
    message: 'New password must be different from the current password.',
    path: ['newPassword'],
  });

export function ChangePasswordForm() {
  const { user } = useAuth();
  const { toast } = useToast();

  const form = useForm<z.infer<typeof passwordSchema>>({
    resolver: zodResolver(passwordSchema),
    defaultValues: {
      currentPassword: '',
      newPassword: '',
    },
  });

  const { isSubmitting } = form.formState;

  const handlePasswordChange = async (values: z.infer<typeof passwordSchema>) => {
    if (!user || !user.email) {
      toast({ variant: 'destructive', title: 'Error', description: 'User not authenticated properly.' });
      return;
    }

    try {
      await assertPasswordNotCompromised(values.newPassword);

      // Re-authenticate by signing in with current password to verify
      const { error: signInError } = await supabase.auth.signInWithPassword({
        email: user.email,
        password: values.currentPassword,
      });

      if (signInError) {
        form.setError('currentPassword', { type: 'manual', message: 'Incorrect current password.' });
        toast({
          variant: 'destructive',
          title: 'Failed to Change Password',
          description: 'The current password you entered is incorrect.',
        });
        return;
      }

      // Update password
      const { error: updateError } = await supabase.auth.updateUser({
        password: values.newPassword,
      });

      if (updateError) throw updateError;

      toast({
        title: 'Password Changed',
        description: 'Your password has been successfully updated.',
      });
      form.reset({ currentPassword: '', newPassword: '' });
    } catch (error: any) {
      console.error(error);
      toast({
        variant: 'destructive',
        title: 'Failed to Change Password',
        description: error.message || 'An error occurred while updating password.',
      });
    }
  };

  return (
    <Card>
      <Form {...form}>
        <form onSubmit={form.handleSubmit(handlePasswordChange)}>
          <CardHeader>
            <CardTitle>{<LocalizedText value={"Change Password"} />}</CardTitle>
            <CardDescription>{<LocalizedText value={"Update your account password. Choose a strong, unique password."} />}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <FormField
              control={form.control}
              name="currentPassword"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{<LocalizedText value={"Current Password"} />}</FormLabel>
                  <FormControl>
                    <Input type="password" placeholder="••••••••" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="newPassword"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{<LocalizedText value={"New Password"} />}</FormLabel>
                  <FormControl>
                    <Input type="password" placeholder="A strong new password" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </CardContent>
          <CardFooter className="border-t px-6 py-4">
            <Button type="submit" disabled={isSubmitting}>
              {isSubmitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {<LocalizedText value={"\r\n              Update Password\r\n            "} />}</Button>
          </CardFooter>
        </form>
      </Form>
    </Card>
  );
}
