'use client';

import React from 'react';
import { useWallet } from '@/context/wallet-context';
import type { CryptoCurrency } from '@/lib/types';
import { LocalizedText } from '@/components/i18n/localized-text';

interface WalletBalanceCardProps {
  assetSymbol?: string;
  onOpenDeposit: () => void;
  onOpenWithdraw: () => void;
}

export function WalletBalanceCard({
  assetSymbol = 'USDT',
  onOpenDeposit,
  onOpenWithdraw,
}: WalletBalanceCardProps) {
  const { balances, isLoading } = useWallet();
  const symbol = (assetSymbol.toUpperCase() as CryptoCurrency) || 'USDT';
  const assetData = balances[symbol] || { available: 0, inEscrow: 0, inWithdrawal: 0, total: 0, fiatValue: 0 };

  return (
    <div className="w-full rounded-xl bg-gray-900 p-6 text-white border border-gray-800 shadow-lg">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <span className="text-xs font-semibold uppercase tracking-wider text-gray-400">
            {<LocalizedText value={"\r\n            Spendable "} />}{symbol} {<LocalizedText value={" Balance\r\n          "} />}</span>
          <div className="text-3xl font-extrabold tracking-tight text-white mt-1">
            {isLoading ? (
              <span className="animate-pulse text-gray-600">0.0000</span>
            ) : (
              `${assetData.available.toFixed(4)} ${symbol}`
            )}
          </div>
          {assetData.inEscrow > 0 && (
            <div className="text-xs text-amber-400 mt-1.5 font-medium flex items-center gap-1.5">
              <span>{<LocalizedText value={"🔒 In Active P2P Escrow: "} />}{assetData.inEscrow.toFixed(4)} {symbol} {<LocalizedText value={" (Not spendable)"} />}</span>
            </div>
          )}
        </div>

        <div className="flex items-center gap-3">
          <button
            onClick={onOpenDeposit}
            className="rounded-lg bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white shadow hover:bg-emerald-500 transition-all focus:outline-none focus:ring-2 focus:ring-emerald-500/50 cursor-pointer"
          >
            {<LocalizedText value={"\r\n            Deposit\r\n          "} />}</button>
          <button
            onClick={onOpenWithdraw}
            className="rounded-lg bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white shadow hover:bg-blue-500 transition-all focus:outline-none focus:ring-2 focus:ring-blue-500/50 cursor-pointer"
          >
            {<LocalizedText value={"\r\n            Withdraw\r\n          "} />}</button>
        </div>
      </div>
    </div>
  );
}

export default WalletBalanceCard;
