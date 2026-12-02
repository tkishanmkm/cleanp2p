'use client';

import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from '@/components/ui/input';
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { User, CryptoCurrency } from "@/lib/types";
import { useToast } from '@/hooks/use-toast';
import { Loader2, Fuel, AlertCircle, ShieldCheck } from 'lucide-react';
import { usePrices } from '@/context/price-context';
import { useWallet } from '@/context/wallet-context';
import { FIXED_WITHDRAWAL_FEES_USD, SUPPORTED_CRYPTOS } from '@/lib/constants';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import { useAuth } from '@/components/providers/auth-provider';
import { getCachedGasFees, type NetworkGasFee } from '@/lib/gas-oracle';
import { supabase } from '@/lib/supabase/client';
import { isTier2User } from '@/lib/kyc';
import { useI18n } from '@/context/i18n-context';
import { parseStrictDecimalAmount } from '@/lib/financial-amount-validation';
import { LocalizedText } from '@/components/i18n/localized-text';

const createWithdrawSchema = (t: (key: string) => string) => z.object({
  address: z.string().min(1, t('withdrawDialog.schemaAddressRequired')),
  amount: z.string().refine((value) => parseStrictDecimalAmount(value, { maxDecimals: 18, maxIntegerDigits: 18 }) !== null, t('withdrawDialog.schemaAmountPositive')),
  chain: z.string().min(1, t('withdrawDialog.schemaNetworkRequired')),
  totpCode: z.string().optional(),
});

type WithdrawFormValues = z.infer<ReturnType<typeof createWithdrawSchema>>;

// The deployed custody withdrawal RPC currently supports only USDT on these networks.
// Do not expose an asset/network combination until its complete payout and settlement
// path has been deployed and verified against the live schema.
const ENABLED_WITHDRAWAL_NETWORKS: Record<string, string[]> = {};

interface WithdrawDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  asset: CryptoCurrency | null;
  userWallets?: User['wallets'] | undefined;
}

export function WithdrawDialog({ open, onOpenChange, asset, userWallets }: WithdrawDialogProps) {
  const { t } = useI18n();
  const withdrawSchema = useMemo(() => createWithdrawSchema(t), [t]);
  const { user, profile } = useAuth();
  const { toast } = useToast();
  const { requestWithdrawal, refreshBalances, balances } = useWallet();
  const [isLoading, setIsLoading] = useState(false);
  // Reuse the key if the same internal transfer is retried after a timeout.
  const internalTransferAttemptRef = useRef<{ fingerprint: string; key: string } | null>(null);
  const [isGasLoading, setIsGasLoading] = useState(false);
  const [gasFeeData, setGasFeeData] = useState<NetworkGasFee | null>(null);
  const [is2faEnabledState, setIs2faEnabledState] = useState(false);
  const { prices } = usePrices();

  const is2faActive = useMemo(() => {
    return Boolean(is2faEnabledState || profile?.is_2fa_enabled || profile?.is_mfa_enabled);
  }, [is2faEnabledState, profile]);

  const isTier2 = useMemo(() => {
    return isTier2User(profile);
  }, [profile]);

  // Check 2FA state from database on open
  useEffect(() => {
    if (open && (user?.uid || user?.id)) {
      const uid = user.uid || user.id;
      const check2FA = async () => {
        try {
          const { data } = await supabase
            .from('profiles')
            .select('is_2fa_enabled, is_mfa_enabled, two_factor_enabled')
            .or(`id.eq.${uid},user_id.eq.${uid}`)
            .maybeSingle();
          if (data) {
            setIs2faEnabledState(
              Boolean(
                data.is_2fa_enabled === true ||
                data.is_2fa_enabled === 'true' ||
                data.is_mfa_enabled === true ||
                data.is_mfa_enabled === 'true' ||
                data.two_factor_enabled === true ||
                data.two_factor_enabled === 'true'
              )
            );
          }
        } catch (e) {
          console.warn('WithdrawDialog 2FA check error:', e);
        }
      };
      check2FA();
    }
  }, [open, user]);

  const availableChains = useMemo(() => {
    if (!asset) return [];
    const configuredChains = SUPPORTED_CRYPTOS.find(c => c.name === asset)?.chains || [];
    const enabledChains = ENABLED_WITHDRAWAL_NETWORKS[asset] || [];
    return configuredChains.filter((chain) => enabledChains.includes(chain));
  }, [asset]);
  const withdrawalAssetUnavailable = Boolean(asset && availableChains.length === 0);

  const form = useForm<WithdrawFormValues>({
    resolver: zodResolver(withdrawSchema),
    defaultValues: {
      address: '',
      amount: '',
      chain: '',
      totpCode: '',
    },
  });

  const watchedAmount = form.watch('amount');
  const watchedChain = form.watch('chain');

  const numericWatchedAmount = useMemo(() => {
    return parseStrictDecimalAmount(watchedAmount, {
      maxDecimals: 18,
      maxIntegerDigits: 18,
    })?.value ?? 0;
  }, [watchedAmount]);

  // Fetch dynamic live gas fees whenever asset or network changes
  const fetchGasEstimate = useCallback(async (cryptoCode: string, networkCode: string) => {
    if (!cryptoCode || !networkCode) return;
    setIsGasLoading(true);
    try {
      // 1. Try fetching via API route
      const res = await fetch(`/api/internal/gas-oracle?crypto=${encodeURIComponent(cryptoCode)}&network=${encodeURIComponent(networkCode)}`);
      if (res.ok) {
        const data = await res.json();
        if (data?.gasFees) {
          setGasFeeData(data.gasFees);
          return;
        }
      }
      // 2. Fallback to client-side cached gas oracle function
      const fallbackFee = await getCachedGasFees(cryptoCode, networkCode);
      if (fallbackFee) {
        setGasFeeData(fallbackFee);
      }
    } catch (err) {
      console.error('Failed to load dynamic gas fee estimate:', err);
    } finally {
      setIsGasLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) {
      const defaultChain = availableChains.length === 1 ? availableChains[0] : "";
      form.reset({
        address: '',
        amount: '',
        chain: defaultChain,
      });
      setGasFeeData(null);
      if (asset && defaultChain) {
        fetchGasEstimate(asset, defaultChain);
      }
    }
  }, [open, availableChains, asset, form, fetchGasEstimate]);

  useEffect(() => {
    if (asset && watchedChain) {
      fetchGasEstimate(asset, watchedChain);
    }
  }, [asset, watchedChain, fetchGasEstimate]);

  const availableBalance = useMemo(() => {
    if (!asset) return 0;
    if (balances && balances[asset]) {
      return balances[asset].available || 0;
    }
    if (userWallets && userWallets[asset]) {
      return userWallets[asset]?.balance || 0;
    }
    return 0;
  }, [asset, balances, userWallets]);

  // Compute estimated network gas fee
  const { feeInCrypto, feeInUsd } = useMemo(() => {
    if (!asset || !watchedChain) return { feeInCrypto: 0, feeInUsd: 0 };

    // Prefer live gas oracle estimate
    if (gasFeeData?.estimated_fee_usd) {
      const usdFee = Number(gasFeeData.estimated_fee_usd) || 0;
      const assetPrice = Number(prices[asset] || (asset === 'USDT' ? 1.0 : 0));
      const cryptoFee = assetPrice > 0 ? usdFee / assetPrice : (Number(gasFeeData.estimated_fee_native) || 0);
      return { feeInCrypto: Number(cryptoFee.toFixed(6)), feeInUsd: Number(usdFee.toFixed(2)) };
    }

    // Fallback to static lookup
    const key = `${asset}-${watchedChain}`;
    const usdFee = Number(FIXED_WITHDRAWAL_FEES_USD[key] || FIXED_WITHDRAWAL_FEES_USD[asset] || 0);
    const price = Number(prices[asset] || 0);
    const cryptoFee = price > 0 ? usdFee / price : 0;
    return { feeInCrypto: cryptoFee, feeInUsd: usdFee };
  }, [asset, watchedChain, gasFeeData, prices]);

  const totalDeducted = useMemo(() => {
    return Number(numericWatchedAmount || 0) + Number(feeInCrypto || 0);
  }, [numericWatchedAmount, feeInCrypto]);

  const isInsufficientBalance = useMemo(() => {
    if (!numericWatchedAmount || numericWatchedAmount <= 0) return false;
    return totalDeducted > availableBalance;
  }, [numericWatchedAmount, totalDeducted, availableBalance]);

  // Set maximum withdrawable amount (Balance - Estimated Gas Fee)
  const handleSetMaxAmount = () => {
    const maxAmount = Math.max(0, availableBalance - feeInCrypto);
    form.setValue('amount', maxAmount.toFixed(18));
  };

  async function onSubmit(values: WithdrawFormValues) {
    if (!user || !asset) return;
    if (withdrawalAssetUnavailable || !availableChains.includes(values.chain)) {
      toast({
        variant: 'destructive',
        title: t('withdrawDialog.withdrawalFailed'),
        description: t('withdrawDialog.withdrawalAssetUnavailable'),
      });
      return;
    }

    const targetAddress = values.address.trim();
    const parsedWithdrawAmount = parseStrictDecimalAmount(values.amount, { maxDecimals: 18, maxIntegerDigits: 18 });
    if (!parsedWithdrawAmount) return;
    const withdrawAmt = parsedWithdrawAmount.value;

    setIsLoading(true);
    try {
      // If 2FA is active, validate that TOTP code is provided
      if (is2faActive) {
        const cleanTotp = (values.totpCode || '').trim();
        if (!/^\d{6}$/.test(cleanTotp)) {
          form.setError('totpCode', {
            message: t('withdrawDialog.invalidOtp'),
          });
          setIsLoading(false);
          return;
        }
      }

      // Resolve internal recipients through the authenticated server endpoint.
      // Client-side RLS only exposes the signed-in user's own address rows.
      const internalRecipientResponse = await fetch('/api/wallet/resolve-deposit-recipient', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ address: targetAddress }),
      });

      let internalRecipientId: string | null = null;
      if (internalRecipientResponse.status === 404) {
        internalRecipientId = null;
      } else if (internalRecipientResponse.ok) {
        const internalRecipientPayload = await internalRecipientResponse.json();
        const candidateId = internalRecipientPayload?.recipient?.id;
        if (typeof candidateId !== 'string' || !candidateId) {
          throw new Error('Internal recipient ownership could not be verified.');
        }
        internalRecipientId = candidateId;
      } else {
        // Never continue to an on-chain withdrawal when internal ownership
        // lookup failed or reported ambiguous registry ownership.
        const lookupPayload = await internalRecipientResponse.json().catch(() => null);
        throw new Error(
          lookupPayload?.error || 'Destination ownership could not be verified. Please retry.'
        );
      }

      if (internalRecipientId && internalRecipientId !== (user.uid || user.id)) {
        // Internal transfer detected! Execute instantly via internal transfer API
        const transferFingerprint = JSON.stringify([targetAddress, asset, withdrawAmt]);
        const previousAttempt = internalTransferAttemptRef.current;
        const internalTransferKey =
          previousAttempt?.fingerprint === transferFingerprint
            ? previousAttempt.key
            : globalThis.crypto.randomUUID();
        internalTransferAttemptRef.current = {
          fingerprint: transferFingerprint,
          key: internalTransferKey,
        };
        const transferRes = await fetch('/api/wallet/transfer', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-idempotency-key': internalTransferKey,
          },
          body: JSON.stringify({
            recipientInput: targetAddress,
            asset,
            amount: values.amount,
            totpCode: values.totpCode?.trim() || '',
            idempotencyKey: internalTransferKey,
          }),
        });

        const transferData = await transferRes.json();
        if (!transferRes.ok || transferData.error) {
          throw new Error(transferData.error || t('withdrawDialog.failedToProcessWithdrawal'));
        }
        // Clear only after the server confirms success; keep the key after timeouts/errors.
        internalTransferAttemptRef.current = null;

        if (transferData.idempotentReplay || transferData.idempotent_replay) {
          toast({
            title: t('withdrawDialog.internalTransferAlreadyCompleted'),
            description: t('withdrawDialog.internalTransferPreviouslyCompleted').replace('{id}', String(transferData.transferId)),
          });
        } else {
          toast({
            title: t('withdrawDialog.internalTransferCompleted'),
            description: t('withdrawDialog.internalTransferDescription').replace('{username}', String(transferData.recipientUsername)).replace('{fee}', String(transferData.fee)).replace('{asset}', String(asset)),
          });
        }

        await refreshBalances();
        onOpenChange(false);
        return;
      }

      // Standard on-chain withdrawals require at least $5 USD equivalent. Internal transfers above are handled separately.
      const liveAssetPrice = Number(prices[asset] || (asset === 'USDT' ? 1 : 0));
      if (!Number.isFinite(liveAssetPrice) || liveAssetPrice <= 0 || withdrawAmt * liveAssetPrice < 5) {
        toast({
          title: t('withdrawDialog.minimumWithdrawalNotMet'),
          description: liveAssetPrice > 0
            ? t('withdrawDialog.minimumOnchainWithdrawal')
            : t('withdrawDialog.liveUsdUnavailable'),
          variant: 'destructive',
        });
        setIsLoading(false);
        return;
      }

      // Standard On-chain withdrawal
      const totalRequired = withdrawAmt + Number(feeInCrypto || 0);
      if (totalRequired > availableBalance) {
        form.setError("amount", {
          message: t('withdrawDialog.insufficientBalance').replace('{deducted}', (withdrawAmt + feeInCrypto).toFixed(6)).replace('{available}', availableBalance.toFixed(6)).replace('{asset}', String(asset)),
        });
        setIsLoading(false);
        return;
      }

      await requestWithdrawal(
        asset,
        values.chain,
        targetAddress,
        values.amount,
        feeInCrypto,
        values.totpCode?.trim()
      );

      toast({
        title: t('withdrawDialog.withdrawalRequested'),
        description: t('withdrawDialog.withdrawalRequestedDescription').replace('{amount}', String(withdrawAmt)).replace('{asset}', String(asset)),
      });
      await refreshBalances();
      onOpenChange(false);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : t('withdrawDialog.failedToProcessWithdrawal');
      if (
        message.toLowerCase().includes('totp') ||
        message.toLowerCase().includes('2fa') ||
        message.toLowerCase().includes('authenticator') ||
        message.toLowerCase().includes('two_factor')
      ) {
        setIs2faEnabledState(true);
      }
      toast({
        variant: 'destructive',
        title: t('withdrawDialog.withdrawalFailed'),
        description: message,
      });
    } finally {
      setIsLoading(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[440px]">
        <DialogHeader>
          <DialogTitle className="text-xl font-bold">{t('withdrawDialog.title').replace('{asset}', String(asset || ''))}</DialogTitle>
        </DialogHeader>
        {withdrawalAssetUnavailable && (
          <div role="status" className="flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-300">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{t('withdrawDialog.withdrawalAssetUnavailable')}</span>
          </div>
        )}
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4 pt-2">
            <FormField
              control={form.control}
              name="chain"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('withdrawDialog.network')}</FormLabel>
                  <Select onValueChange={field.onChange} value={field.value || ''} disabled={withdrawalAssetUnavailable}>
                    <FormControl>
                      <SelectTrigger>
                        <SelectValue placeholder={t('withdrawDialog.selectNetworkPlaceholder')} />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {availableChains.map((c) => (
                        <SelectItem key={c} value={c}>
                          {c}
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
              name="address"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('withdrawDialog.destinationAddress')}</FormLabel>
                  <FormControl>
                    <Input
                      disabled={withdrawalAssetUnavailable}
                      placeholder={t('withdrawDialog.enterAddressPlaceholder').replace('{network}', String(watchedChain || asset || ''))}
                      {...field}
                      value={field.value || ''}
                    />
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
                  <FormLabel>{t('common.amount')}</FormLabel>
                  <div className="relative">
                    <FormControl>
                      <Input
                        disabled={withdrawalAssetUnavailable}
                        type="text"
                        inputMode="decimal"
                        placeholder={t('withdrawDialog.amountPlaceholder')}
                        {...field}
                        value={field.value === undefined ? '' : field.value}
                        onChange={(e) => field.onChange(e.target.value)}
                      />
                    </FormControl>
                    <Button
                      type="button"
                      disabled={withdrawalAssetUnavailable}
                      variant="ghost"
                      size="sm"
                      className="absolute right-1 top-1/2 -translate-y-1/2 text-xs font-semibold text-primary hover:text-primary/80"
                      onClick={handleSetMaxAmount}
                    >
                      {t('withdrawDialog.max')}
                    </Button>
                  </div>
                  <div className="flex justify-between items-center text-xs text-muted-foreground pt-1">
                    <span>{t('withdrawDialog.available')}: {Number(availableBalance || 0) === 0 ? '0' : Number(availableBalance || 0).toFixed(8)} {asset}</span>
                    {asset && prices[asset] ? (
                      <span>≈ ${(Number(availableBalance || 0) * (prices[asset] || 0)).toFixed(2)} {<LocalizedText value={" USD"} />}</span>
                    ) : null}
                  </div>
                  <FormMessage />
                </FormItem>
              )}
            />

            {/* Dynamic Live Gas Oracle & Fee Breakdown */}
            <div className="p-3 bg-muted/60 border border-border/50 rounded-lg text-xs space-y-2">
              <div className="flex justify-between items-center text-muted-foreground">
                <span className="flex items-center gap-1.5 font-medium">
                  <Fuel className="h-3.5 w-3.5 text-primary" />
                  {t('withdrawDialog.estimatedNetworkGasFee')}:
                </span>
                <span className="font-mono flex items-center gap-1">
                  {isGasLoading ? (
                    <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />
                  ) : (
                    <>
                      <span>{feeInCrypto > 0 ? Number(feeInCrypto).toFixed(6) : '0.00'} {asset}</span>
                      {feeInUsd > 0 && (
                        <span className="text-[10px] text-muted-foreground">(${Number(feeInUsd).toFixed(2)})</span>
                      )}
                    </>
                  )}
                </span>
              </div>

              {gasFeeData?.sat_per_vbyte && (
                <div className="flex justify-between text-[11px] text-muted-foreground/80 pl-5">
                  <span>{t('withdrawDialog.mempoolRate')}:</span>
                  <span>{gasFeeData.sat_per_vbyte} {<LocalizedText value={" sat/vB"} />}</span>
                </div>
              )}

              {gasFeeData?.base_fee_gwei && (
                <div className="flex justify-between text-[11px] text-muted-foreground/80 pl-5">
                  <span>{t('withdrawDialog.evmGasPrice')}:</span>
                  <span>{(Number(gasFeeData.base_fee_gwei) + Number(gasFeeData.priority_fee_gwei || 0)).toFixed(1)} {<LocalizedText value={" Gwei"} />}</span>
                </div>
              )}

              <div className="border-t border-border/40 pt-2 flex justify-between items-center font-medium">
                <span>{t('withdrawDialog.totalBalanceDeducted')}:</span>
                <span className="font-mono text-foreground font-semibold">
                  {totalDeducted > 0 ? Number(totalDeducted).toFixed(6) : '0.00'} {asset}
                </span>
              </div>

              <div className="flex justify-between items-center text-muted-foreground">
                <span>{t('withdrawDialog.youWillReceive')}:</span>
                <span className="font-mono font-semibold text-emerald-600 dark:text-emerald-400">
                  {Math.max(0, numericWatchedAmount).toFixed(6)} {asset}
                </span>
              </div>
            </div>

            {isInsufficientBalance && (
              <div className="flex items-start gap-2 p-2.5 bg-destructive/10 border border-destructive/20 text-destructive rounded-md text-xs">
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                <span>
                  {t('withdrawDialog.insufficientBalance').replace('{deducted}', Number(totalDeducted).toFixed(6)).replace('{available}', Number(availableBalance).toFixed(6)).replace('{asset}', String(asset))}
                </span>
              </div>
            )}

            {is2faActive && (
              <FormField
                control={form.control}
                name="totpCode"
                render={({ field }) => (
                  <FormItem className="rounded-lg border border-amber-500/20 bg-amber-500/5 p-3 space-y-1.5">
                    <FormLabel className="flex items-center gap-1.5 text-xs font-semibold text-amber-700 dark:text-amber-400">
                      <ShieldCheck className="h-4 w-4" />
                      {t('withdrawDialog.twoFactorAuth')}
                    </FormLabel>
                    <FormControl>
                      <Input
                        id="withdraw-totp-input"
                        type="text"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        maxLength={6}
                        placeholder={t('withdrawDialog.otpPlaceholder')}
                        className="font-mono text-center tracking-widest bg-background"
                        {...field}
                        value={field.value || ''}
                        onChange={(e) => field.onChange(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      />
                    </FormControl>
                    <FormMessage className="text-[11px]" />
                  </FormItem>
                )}
              />
            )}

            {!isTier2 && (
              <div className="flex flex-col gap-1.5 p-3 bg-amber-500/10 border border-amber-500/20 text-amber-700 dark:text-amber-400 rounded-md text-xs font-semibold">
                <div className="flex items-center gap-1.5">
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>{t('withdrawDialog.kycRequired')}</span>
                </div>
                <a href="/settings" className="text-blue-600 dark:text-blue-400 underline text-xs">
                  {t('withdrawDialog.completeKycTier2')}
                </a>
              </div>
            )}

            <Button
              id="confirm-withdrawal-button"
              type="submit"
              disabled={
                withdrawalAssetUnavailable ||
                isLoading ||
                !isTier2 ||
                isInsufficientBalance ||
                !numericWatchedAmount ||
                numericWatchedAmount <= 0 ||
                !watchedChain ||
                (is2faActive && !/^\d{6}$/.test(form.watch('totpCode') || ''))
              }
              className="w-full"
            >
              {isLoading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {t('withdrawDialog.confirmWithdrawal')}
            </Button>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

export default WithdrawDialog;
