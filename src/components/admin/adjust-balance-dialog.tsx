'use client';

import { useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import * as z from 'zod';
import { useAuth } from '@/components/providers/auth-provider';
import { useToast } from '@/hooks/use-toast';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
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
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Loader2 } from 'lucide-react';
import { Textarea } from '@/components/ui/textarea';
import { CryptoCurrency } from '@/lib/types';
import { SUPPORTED_CRYPTOS } from '@/lib/constants';
import { adjustUserWalletBalance } from '@/lib/admin';
import { LocalizedText } from '@/components/i18n/localized-text';
import { useI18n } from '@/context/i18n-context';

const adjustBalanceSchema = z.object({
  crypto: z.string().min(1, 'Please select a cryptocurrency.'),
  action: z.enum(['add', 'subtract'], { message: 'Please select an action.' }),
  amount: z.coerce.number().positive('Amount must be a positive number.'),
  reason: z.string().min(10, 'A reason is required (min 10 characters).').max(100, 'Reason cannot exceed 100 characters.'),
});

type AdjustBalanceFormValues = z.infer<typeof adjustBalanceSchema>;

interface AdjustBalanceDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  userId: string;
  userDisplayName: string;
}

export function AdjustBalanceDialog({ open, onOpenChange, userId, userDisplayName }: AdjustBalanceDialogProps) {
  const { user: adminUser } = useAuth();
  const { toast } = useToast();
  const { t } = useI18n();
  const [isLoading, setIsLoading] = useState(false);
  const adjustmentRequestRef = useRef<{ fingerprint: string; requestId: string } | null>(null);

  const form = useForm<AdjustBalanceFormValues>({
    resolver: zodResolver(adjustBalanceSchema),
  });

  async function onSubmit(values: AdjustBalanceFormValues) {
    if (!adminUser) return;
    setIsLoading(true);

    try {
      const fingerprint = JSON.stringify({
        userId,
        asset: values.crypto,
        action: values.action,
        amount: values.amount,
        reason: values.reason.trim(),
      });
      if (adjustmentRequestRef.current?.fingerprint !== fingerprint) {
        if (typeof globalThis.crypto?.randomUUID !== 'function') {
          throw new Error('This browser cannot create a safe adjustment request ID. Please update the browser and retry.');
        }
        adjustmentRequestRef.current = {
          fingerprint,
          requestId: globalThis.crypto.randomUUID(),
        };
      }

      await adjustUserWalletBalance(
        null,
        adminUser.uid,
        userId,
        userDisplayName,
        values.crypto as CryptoCurrency,
        values.action as 'add' | 'subtract',
        values.amount,
        values.reason,
        adjustmentRequestRef.current.requestId,
      );
      adjustmentRequestRef.current = null;
      toast({
        title: t('adminNotifications.balanceAdjusted'),
        description: `Successfully adjusted ${userDisplayName}'s ${values.crypto} balance.`,
      });
      onOpenChange(false);
      form.reset();
    } catch (error: any) {
      console.error('Balance adjustment failed:', error);
      toast({ variant: 'destructive', title: t('adminNotifications.balanceAdjustmentFailed'), description: error.message });
    } finally {
      setIsLoading(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(isOpen) => {
        if (!isOpen) form.reset();
        onOpenChange(isOpen);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{<LocalizedText value={"Adjust Wallet Balance for "} />}{userDisplayName}</DialogTitle>
          <DialogDescription>
            {<LocalizedText value={"\r\n            Manually add or subtract from a user's available balance. This action will be logged.\r\n          "} />}</DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
            <FormField
              control={form.control}
              name="crypto"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{<LocalizedText value={"Cryptocurrency"} />}</FormLabel>
                  <Select onValueChange={field.onChange} defaultValue={field.value}>
                    <FormControl>
                      <SelectTrigger>
                        <SelectValue placeholder="Select asset" />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {SUPPORTED_CRYPTOS.map((c) => (
                        <SelectItem key={c.name} value={c.name}>
                          {c.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="action"
              render={({ field }) => (
                <FormItem className="space-y-3">
                  <FormLabel>{<LocalizedText value={"Action"} />}</FormLabel>
                  <FormControl>
                    <RadioGroup onValueChange={field.onChange} defaultValue={field.value} className="flex gap-4">
                      <FormItem className="flex items-center space-x-3 space-y-0">
                        <FormControl>
                          <RadioGroupItem value="add" />
                        </FormControl>
                        <FormLabel className="font-normal">{<LocalizedText value={"Add Balance"} />}</FormLabel>
                      </FormItem>
                      <FormItem className="flex items-center space-x-3 space-y-0">
                        <FormControl>
                          <RadioGroupItem value="subtract" />
                        </FormControl>
                        <FormLabel className="font-normal">{<LocalizedText value={"Subtract Balance"} />}</FormLabel>
                      </FormItem>
                    </RadioGroup>
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="amount"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{<LocalizedText value={"Amount"} />}</FormLabel>
                  <FormControl>
                    <Input type="number" step="any" placeholder="0.00000000" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="reason"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{<LocalizedText value={"Reason for Adjustment"} />}</FormLabel>
                  <FormControl>
                    <Textarea placeholder="e.g., Manual correction for trade T-12345XYZ" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <Button type="submit" className="w-full" disabled={isLoading}>
              {isLoading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {<LocalizedText value={"\r\n              Confirm Adjustment\r\n            "} />}</Button>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}