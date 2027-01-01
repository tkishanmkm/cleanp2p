import Link from 'next/link';
import { ArrowLeft, ArrowRight, CheckCircle2, AlertTriangle, Clock, MessageSquare, Shield, Wallet } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { LocalizedText } from '@/components/i18n/localized-text';
import { CoreGuideSafetyFooter } from '@/components/guides/CoreGuideSafetyFooter';

export const metadata = {
  title: 'Your First Trade | Trading Guide',
  description: 'Step-by-step walkthrough for completing your first buy or sell trade safely on Wayones P2P.',
};

export default function FirstTradeGuidePage() {
  return (
    <div className="max-w-4xl mx-auto py-8 px-4 sm:px-6">
      <div className="mb-8">
        <Link href="/guides" className="inline-flex items-center text-sm font-medium text-emerald-600 hover:text-emerald-500 dark:text-emerald-400 gap-1.5 transition-colors">
          <ArrowLeft className="h-4 w-4" /> {<LocalizedText value={" Back to Guides & Safety Hub\r\n        "} />}</Link>
      </div>

      <div className="border-b border-slate-200 dark:border-[#1e2640] pb-8 mb-8">
        <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full text-xs font-semibold bg-blue-100 text-blue-800 dark:bg-blue-950/60 dark:text-blue-300 mb-4">
          <Wallet className="h-3.5 w-3.5" /> {<LocalizedText value={" Guide 02 • Practical Walkthrough\r\n        "} />}</div>
        <h1 className="text-3xl sm:text-4xl font-black tracking-tight text-slate-900 dark:text-white">
          {<LocalizedText value={"\r\n          Your First Trade on Wayones\r\n        "} />}</h1>
        <p className="mt-3 text-lg text-slate-600 dark:text-slate-300 leading-relaxed">
          {<LocalizedText value={"\r\n          Master the complete process of buying or selling cryptocurrency with local fiat payment methods in a few simple, protected steps.\r\n        "} />}</p>
      </div>

      <div className="space-y-10 text-slate-700 dark:text-slate-300 leading-relaxed">
        {/* Step 1 */}
        <div className="p-6 rounded-2xl border border-slate-200 dark:border-[#1e2640] bg-white dark:bg-[#0f1423] space-y-3">
          <div className="flex items-center gap-3">
            <span className="flex items-center justify-center h-8 w-8 rounded-full bg-emerald-600 text-white font-bold text-sm">1</span>
            <h2 className="text-xl font-bold text-slate-900 dark:text-white">{<LocalizedText value={"Find the Right Offer"} />}</h2>
          </div>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            {<LocalizedText value={"\r\n            Navigate to the "} />}<strong>{<LocalizedText value={"Buy Crypto"} />}</strong> {<LocalizedText value={" or "} />}<strong>{<LocalizedText value={"Sell Crypto"} />}</strong> {<LocalizedText value={" marketplace. Use the filters to select your target crypto (e.g. USDT, BTC), fiat currency (e.g. INR, USD, EUR), and preferred payment method (e.g. Bank Transfer, UPI, IMPS, Revolut).\r\n          "} />}</p>
          <ul className="list-disc list-inside text-sm space-y-1 text-slate-600 dark:text-slate-400 pl-2">
            <li>{<LocalizedText value={"Review the trader's "} />}<strong>{<LocalizedText value={"completed trades count"} />}</strong> {<LocalizedText value="and" after=" " />}<strong>{<LocalizedText value={"positive feedback %"} />}</strong>.</li>
            <li>{<LocalizedText value={"Check their "} />}<strong>{<LocalizedText value={"average payment or release time"} />}</strong>.</li>
            <li>{<LocalizedText value={"Ensure your trade amount fits within their minimum and maximum limit brackets."} />}</li>
          </ul>
        </div>

        {/* Step 2 */}
        <div className="p-6 rounded-2xl border border-slate-200 dark:border-[#1e2640] bg-white dark:bg-[#0f1423] space-y-3">
          <div className="flex items-center gap-3">
            <span className="flex items-center justify-center h-8 w-8 rounded-full bg-emerald-600 text-white font-bold text-sm">2</span>
            <h2 className="text-xl font-bold text-slate-900 dark:text-white">{<LocalizedText value={"Initiate the Trade & Review Terms"} />}</h2>
          </div>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            {<LocalizedText value={"\r\n            Enter the fiat amount you want to pay or crypto amount you want to receive. Carefully read the seller's "} />}<strong>{<LocalizedText value={"Trade Terms"} />}</strong> {<LocalizedText value={" and payment instructions. Once you click "} />}<em>{<LocalizedText value={"Initiate Trade"} />}</em>{<LocalizedText value={", the seller's cryptocurrency is automatically frozen in "} />}<strong>{<LocalizedText value={"Escrow"} />}</strong>.
          </p>
          <div className="p-3 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900/50 rounded-xl text-amber-900 dark:text-amber-200 text-xs flex items-center gap-2">
            <Clock className="h-4 w-4 shrink-0 text-amber-600" />
            <span>{<LocalizedText value={"Pay attention to the "} />}<strong>{<LocalizedText value={"Payment Window timer"} />}</strong> {<LocalizedText value={" (usually 15–30 minutes). You must transfer payment and mark 'Paid' before this timer expires."} />}</span>
          </div>
        </div>

        {/* Step 3 */}
        <div className="p-6 rounded-2xl border border-slate-200 dark:border-[#1e2640] bg-white dark:bg-[#0f1423] space-y-3">
          <div className="flex items-center gap-3">
            <span className="flex items-center justify-center h-8 w-8 rounded-full bg-emerald-600 text-white font-bold text-sm">3</span>
            <h2 className="text-xl font-bold text-slate-900 dark:text-white">{<LocalizedText value={"Chat and Transfer Payment"} />}</h2>
          </div>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            {<LocalizedText value={"\r\n            Open the real-time chat in the trade room. Say hello and confirm the seller is ready. Send the exact fiat amount to the payment account details shown on the screen.\r\n          "} />}</p>
          <div className="p-4 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/50 rounded-xl text-rose-900 dark:text-rose-200 text-xs flex items-start gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-rose-600" />
            <span><strong>{<LocalizedText value={"CRITICAL PAYMENT RULE:"} />}</strong> {<LocalizedText value={" Do NOT mention words like \"crypto\", \"Bitcoin\", \"USDT\", or \"Wayones\" in the bank transfer remarks or reference. Use only your name or the Trade ID number to avoid bank flags."} />}</span>
          </div>
        </div>

        {/* Step 4 */}
        <div className="p-6 rounded-2xl border border-slate-200 dark:border-[#1e2640] bg-white dark:bg-[#0f1423] space-y-3">
          <div className="flex items-center gap-3">
            <span className="flex items-center justify-center h-8 w-8 rounded-full bg-emerald-600 text-white font-bold text-sm">4</span>
            <h2 className="text-xl font-bold text-slate-900 dark:text-white">{<LocalizedText value={"Mark as Paid & Provide Proof"} />}</h2>
          </div>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            {<LocalizedText value={"\r\n            After your transfer is successful, click the green "} />}<strong>{<LocalizedText value={"\"I have paid\""} />}</strong> {<LocalizedText value={" button. This locks the trade into escrow protection permanently so the seller cannot cancel it. In the trade chat, you may upload your payment transfer receipt or transaction screenshot.\r\n          "} />}</p>
        </div>

        {/* Step 5 */}
        <div className="p-6 rounded-2xl border border-slate-200 dark:border-[#1e2640] bg-white dark:bg-[#0f1423] space-y-3">
          <div className="flex items-center gap-3">
            <span className="flex items-center justify-center h-8 w-8 rounded-full bg-emerald-600 text-white font-bold text-sm">5</span>
            <h2 className="text-xl font-bold text-slate-900 dark:text-white">{<LocalizedText value={"Receive Crypto & Leave Feedback"} />}</h2>
          </div>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            {<LocalizedText value={"\r\n            The seller checks their actual bank account or wallet application. Once they verify the funds, they click "} />}<strong>{<LocalizedText value={"\"Release Crypto\""} />}</strong>{<LocalizedText value={". The cryptocurrency is instantly credited to your Wayones wallet balance. Leave a friendly positive rating to build community trust!\r\n          "} />}</p>
        </div>

        <div className="pt-6 border-t border-slate-200 dark:border-[#1e2640] flex justify-between items-center">
          <Link href="/guides/welcome" className="text-sm text-slate-500 hover:text-slate-800 dark:hover:text-slate-200">
            {<LocalizedText value={"\r\n            ← Guide 01: Welcome\r\n          "} />}</Link>
          <Link href="/guides/safety">
            <Button className="bg-emerald-600 hover:bg-emerald-700 text-white font-semibold">
              {<LocalizedText value={"\r\n              Read Next: Trade Safety →\r\n            "} />}</Button>
          </Link>
        </div>

        <CoreGuideSafetyFooter />
      </div>
    </div>
  );
}
