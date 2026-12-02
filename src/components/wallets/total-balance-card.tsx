'use client';
import { useAppLanguage } from '@/context/i18n-context';

import React from 'react';
import { LocalizedText } from '@/components/i18n/localized-text';

export function TotalBalanceCard({ totalUsdValue }: { totalUsdValue: number }) {
  const appLocaleForFormatting = useAppLanguage();
  return (
    <div className="p-6 bg-slate-900 text-white rounded-xl shadow-md border border-slate-800">
      <div className="flex items-center justify-between mb-2">
        <h2 className="text-sm font-medium text-slate-400 uppercase tracking-wider">
          {<LocalizedText value={"Total Available Value"} />}</h2>
        <span className="text-xs px-2 py-1 bg-green-500/10 text-green-400 rounded-full font-mono">
          {<LocalizedText value={"\r\n          Platform-Wide\r\n        "} />}</span>
      </div>
      
      <div className="text-3xl font-bold font-mono text-white mb-2">
        ${totalUsdValue.toLocaleString(appLocaleForFormatting, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
      </div>
      
      <p className="text-xs text-slate-400 leading-relaxed">
        {<LocalizedText value={"\r\n        This amount consolidates all spendable balances across every asset and network supported on the platform into a single unified USD value.\r\n      "} />}</p>
    </div>
  );
}

export default TotalBalanceCard;
