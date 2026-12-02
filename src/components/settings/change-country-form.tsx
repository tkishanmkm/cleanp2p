'use client';

import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import * as z from 'zod';
import type { User } from '@/lib/types';
import { useToast } from '@/hooks/use-toast';
import { countries } from '@/lib/countries';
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Loader2 } from 'lucide-react';
import { useEffect } from 'react';
import { FlagIcon } from '../ui/flag-icon';
import { supabase } from '@/lib/supabase/client';
import { useAuth } from '@/components/providers/auth-provider';
import { LocalizedText } from '@/components/i18n/localized-text';

const countrySchema = z.object({
  country: z.string().min(1, 'Please select a country.'),
});

export function ChangeCountryForm({ user: userData }: { user: User }) {
  const { user } = useAuth();
  const { toast } = useToast();

  const form = useForm<z.infer<typeof countrySchema>>({
    resolver: zodResolver(countrySchema),
    defaultValues: {
      country: userData?.country || '',
    },
  });

  useEffect(() => {
    if (userData?.country) {
      form.setValue('country', userData.country);
    }
  }, [userData, form]);

  const { isSubmitting } = form.formState;

  const handleCountryChange = async (values: z.infer<typeof countrySchema>) => {
    if (!user) return;

    try {
      const { error } = await supabase
        .from('profiles')
        .update({ country: values.country })
        .eq('id', user.uid);

      if (error) throw error;

      toast({
        title: 'Country Updated',
        description: 'Your country has been saved.',
      });
    } catch (error: any) {
      toast({
        variant: 'destructive',
        title: 'Update Failed',
        description: error.message || 'Could not update your country.',
      });
    }
  };

  return (
    <Card>
      <Form {...form}>
        <form onSubmit={form.handleSubmit(handleCountryChange)}>
          <CardHeader>
            <CardTitle>{<LocalizedText value={"Country of Residence"} />}</CardTitle>
            <CardDescription>
              {<LocalizedText value={"\r\n              Set your country. This helps tailor your experience and is shown to other traders.\r\n            "} />}</CardDescription>
          </CardHeader>
          <CardContent>
            <FormField
              control={form.control}
              name="country"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{<LocalizedText value={"Country"} />}</FormLabel>
                  <Select onValueChange={field.onChange} value={field.value}>
                    <FormControl>
                      <SelectTrigger>
                        <SelectValue placeholder="Select your country" />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {countries.map((c) => (
                        <SelectItem key={c.code} value={c.code}>
                          <div className="flex items-center gap-2">
                            <FlagIcon countryCode={c.code} />
                            {c.name}
                          </div>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />
          </CardContent>
          <CardFooter className="border-t px-6 py-4">
            <Button type="submit" disabled={isSubmitting}>
              {isSubmitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {<LocalizedText value={"\r\n              Save Country\r\n            "} />}</Button>
          </CardFooter>
        </form>
      </Form>
    </Card>
  );
}
