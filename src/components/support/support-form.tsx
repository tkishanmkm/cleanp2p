'use client';

import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import * as z from 'zod';
import { Button } from '@/components/ui/button';
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useAuth } from '@/components/providers/auth-provider';
import { useEffect, useState } from 'react';
import { createSupportTicket } from '@/lib/support';
import { Loader2 } from 'lucide-react';
import { useI18n } from '@/context/i18n-context';
import { useMemo } from 'react';

export function SupportForm() {
  const { toast } = useToast();
  const { user, profile } = useAuth();
  const { t } = useI18n();
  const supportFormSchema = useMemo(() => z.object({
    email: z.string().email(t('supportPage.validEmail')),
    username: z.string().optional(),
    message: z.string().min(20, t('supportPage.messageMin')).max(1000, t('supportPage.messageMax')),
  }), [t]);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const form = useForm<z.infer<typeof supportFormSchema>>({
    resolver: zodResolver(supportFormSchema),
    defaultValues: {
      email: user?.email || '',
      username: profile?.username || '',
      message: '',
    },
  });

  useEffect(() => {
    if (user?.email) {
      form.setValue('email', user.email);
    }
    if (profile?.username) {
      form.setValue('username', profile.username);
    }
  }, [user, profile, form]);

  async function onSubmit(values: z.infer<typeof supportFormSchema>) {
    setIsSubmitting(true);
    try {
      await createSupportTicket(null, {
        email: values.email,
        userId: values.username || user?.uid || 'anonymous',
        message: values.message,
      });
      toast({
        title: t('supportPage.submitSuccess'),
        description: t('supportPage.supportRequestDescription'),
      });
      form.reset({
        email: user?.email || '',
        username: profile?.username || '',
        message: '',
      });
    } catch (error: any) {
      toast({
        variant: 'destructive',
        title: t('supportPage.submitFailed'),
        description: error?.message || t('supportPage.submitFailed'),
      });
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('supportPage.customerSupport')}</CardTitle>
        <CardDescription>
          {t('supportPage.supportDescription')}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-6">
            <FormField
              control={form.control}
              name="email"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('supportPage.emailLabel')}</FormLabel>
                  <FormControl>
                    <Input placeholder={t('supportPage.emailPlaceholder')} {...field} />
                  </FormControl>
                  <FormDescription>{t('supportPage.emailDescription')}</FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="username"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('supportPage.usernameLabel')}</FormLabel>
                  <FormControl>
                    <Input placeholder={t('supportPage.usernamePlaceholder')} {...field} disabled={!!profile?.username} />
                  </FormControl>
                  <FormDescription>{t('supportPage.usernameDescription')}</FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="message"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('supportPage.message')}</FormLabel>
                  <FormControl>
                    <Textarea
                      placeholder={t('supportPage.messagePlaceholder')}
                      className="min-h-[150px]"
                      {...field}
                    />
                  </FormControl>
                  <FormDescription>{t('supportPage.messageDescription')}</FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
            <Button type="submit" disabled={isSubmitting}>
              {isSubmitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {t('supportPage.submitTicket')}
            </Button>
          </form>
        </Form>
      </CardContent>
    </Card>
  );
}
