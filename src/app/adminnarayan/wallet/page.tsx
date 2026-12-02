"use client";

import React, { useState, useEffect } from "react";
import { createClient } from "@/lib/supabase/client";
import { LocalizedText } from '@/components/i18n/localized-text';
import { useI18n } from '@/context/i18n-context';

export default function AdminMainWalletPage() {
  const supabase = createClient();
  const { t } = useI18n();
  const [wallets, setWallets] = useState<any[]>([]);
  const [queuedWithdrawals, setQueuedWithdrawals] = useState<any[]>([]);
  const [adminEmail, setAdminEmail] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetchMainWallets();
    fetchQueuedWithdrawals();
    fetchAdminEmail();
  }, []);

  async function fetchAdminEmail() {
    const { data: { session } } = await supabase.auth.getSession();
    if (session?.user?.email) setAdminEmail(session.user.email);
  }

  async function fetchMainWallets() {
    let { data } = await supabase.from("admin_main_wallets").select("*");
    if (!data || data.length === 0) {
      const { data: platformWallets } = await supabase
        .from("platform_wallets")
        .select("asset_code, network_code, public_address, role");
      if (platformWallets && platformWallets.length > 0) {
        data = platformWallets.map((pw: any) => ({
          currency: pw.asset_code,
          balance: "0.00000000",
          address: pw.public_address,
        }));
      }
    }
    setWallets(data || []);
  }

  async function fetchQueuedWithdrawals() {
    setLoading(true);
    let items: any[] = [];
    const { data, error } = await supabase
      .from("withdrawals")
      .select("*")
      .eq("status", "queued")
      .order("created_at", { ascending: true });

    if (!error && data) {
      items = data;
      const userIds = Array.from(new Set(data.map((w: any) => w.user_id).filter(Boolean)));
      if (userIds.length > 0) {
        const { data: profs } = await supabase
          .from("profiles")
          .select("id, email, username")
          .in("id", userIds);

        const profMap = new Map((profs || []).map((p: any) => [p.id, p]));
        items.forEach((qw: any) => {
          qw.profiles = profMap.get(qw.user_id) || null;
        });
      }
    }

    const normalized = items.map((qw) => ({
      ...qw,
      currency: qw.currency || qw.asset_code || "USDT",
      address: qw.address || qw.destination_address || "—",
      profiles: qw.profiles || {
        email: "user@example.com",
        username: qw.user_id ? String(qw.user_id).slice(0, 8) : "UNKNOWN",
      },
    }));

    setQueuedWithdrawals(normalized);
    setLoading(false);
  }

  async function handleReject(withdrawalId: string) {
    const reason = prompt(t("adminNotifications.withdrawalRejectionReasonPrompt"));
    if (!reason) return;

    try {
      const res = await fetch("/api/admin/withdrawals/review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          withdrawalId,
          action: "REJECT",
          rejectionReason: reason,
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(t("adminNotifications.queuedWithdrawalRejectFailed").replace("{error}", String(data.error || "Request failed")));
      } else {
        alert(t("adminNotifications.queuedWithdrawalRejected"));
        fetchQueuedWithdrawals();
        fetchMainWallets();
      }
    } catch (err: any) {
      alert(t("adminNotifications.queuedWithdrawalRefundFailed").replace("{error}", String(err.message || "Network error")));
    }
  }

  return (
    <div className="p-6 space-y-8">
      <div className="flex justify-between items-center">
        <h1 className="text-2xl font-bold">{<LocalizedText value={"Platform Main Wallet & Queued Withdrawals"} />}</h1>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        {wallets.map((w) => (
          <div key={w.currency} className="border p-4 rounded-xl bg-white dark:bg-gray-800 shadow-sm">
            <p className="text-xs font-semibold text-gray-500 uppercase">{w.currency} {<LocalizedText value={" Main Balance"} />}</p>
            <p className="text-2xl font-bold mt-1">{w.balance}</p>
          </div>
        ))}
      </div>

      <div className="space-y-4">
        <h2 className="text-lg font-bold">{<LocalizedText value={"Pending Withdrawal Queue"} />}</h2>
        {loading ? (
          <p className="text-sm text-gray-500">{<LocalizedText value={"Loading pending withdrawals..."} />}</p>
        ) : (
          <div className="overflow-x-auto border rounded-lg">
            <table className="w-full text-left text-sm">
              <thead className="bg-gray-100 dark:bg-gray-800">
                <tr>
                  <th className="p-3">{<LocalizedText value={"User"} />}</th>
                  <th className="p-3">{<LocalizedText value={"Currency"} />}</th>
                  <th className="p-3">{<LocalizedText value={"Amount"} />}</th>
                  <th className="p-3">{<LocalizedText value={"Address"} />}</th>
                  <th className="p-3">{<LocalizedText value={"Action"} />}</th>
                </tr>
              </thead>
              <tbody>
                {queuedWithdrawals.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="p-6 text-center text-gray-500">
                      {<LocalizedText value={"\r\n                      No pending queued withdrawals found.\r\n                    "} />}</td>
                  </tr>
                ) : (
                  queuedWithdrawals.map((qw) => (
                    <tr key={qw.id} className="border-t">
                      <td className="p-3 font-mono">@{qw.profiles?.username}</td>
                      <td className="p-3 uppercase">{qw.currency}</td>
                      <td className="p-3">{qw.amount}</td>
                      <td className="p-3 font-mono text-xs">{qw.address}</td>
                      <td className="p-3">
                        <button
                          onClick={() => handleReject(qw.id)}
                          className="bg-red-600 hover:bg-red-700 text-white text-xs px-3 py-1 rounded font-medium transition-colors"
                        >
                          {<LocalizedText value={"\r\n                          Reject & Refund\r\n                        "} />}</button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
