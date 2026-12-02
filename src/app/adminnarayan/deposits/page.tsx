"use client";
import { LocalizedButton, LocalizedInput } from '@/components/i18n/localized-native-elements';

import React, { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { 
  ArrowDownToLine, 
  Search, 
  Coins, 
  ExternalLink, 
  RefreshCw,
  Clock,
  CheckCircle2,
  AlertCircle
} from "lucide-react";
import { formatUtcDateTime } from "@/lib/date-utils";
import { LocalizedText } from '@/components/i18n/localized-text';
import { useI18n } from '@/context/i18n-context';

export default function AdminDepositsPage() {
  const supabase = createClient();
  const { t } = useI18n();
  const [deposits, setDeposits] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");

  // Adjust Balance Modal
  const [showAdjustModal, setShowAdjustModal] = useState(false);
  const [userSearchQuery, setUserSearchQuery] = useState("");
  const [userSearchResults, setUserSearchResults] = useState<any[]>([]);
  const [searchingUsers, setSearchingUsers] = useState(false);
  const [targetUserId, setTargetUserId] = useState("");
  const [targetUserInfo, setTargetUserInfo] = useState<any>(null);
  const [currency, setCurrency] = useState("BTC");
  const [action, setAction] = useState<"add" | "subtract">("add");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [adminEmail, setAdminEmail] = useState("");
  const [actionLoading, setActionLoading] = useState(false);

  const searchUsers = useCallback(async (query: string) => {
    if (!query.trim()) {
      setUserSearchResults([]);
      return;
    }
    setSearchingUsers(true);
    try {
      const res = await fetch(`/api/admin/users?q=${encodeURIComponent(query.trim())}`);
      const data = await res.json();
      if (data.success && data.users) {
        setUserSearchResults(data.users.slice(0, 5));
      }
    } catch (err) {
      console.warn("User search error:", err);
    } finally {
      setSearchingUsers(false);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      if (userSearchQuery) searchUsers(userSearchQuery);
    }, 300);
    return () => clearTimeout(timer);
  }, [userSearchQuery, searchUsers]);

  function selectUserForAdjustment(u: any) {
    setTargetUserId(u.id);
    setTargetUserInfo(u);
    setUserSearchQuery("");
    setUserSearchResults([]);
  }

  const fetchAdminSession = useCallback(async () => {
    const { data: { session } } = await supabase.auth.getSession();
    if (session?.user?.email) {
      setAdminEmail(session.user.email);
    }
  }, [supabase]);

  const fetchDeposits = useCallback(async () => {
    setLoading(true);

    let fetchedData: any[] | null = null;

    // 1. Attempt join with profiles
    const { data: joinedData, error: joinError } = await supabase
      .from("deposits")
      .select("*, profiles:profiles!deposits_user_id_fkey(id, email, username, full_name)")
      .order("created_at", { ascending: false });

    if (!joinError && joinedData) {
      fetchedData = joinedData;
    } else {
      // 2. Fallback: select deposits directly and load corresponding profiles
      const { data: directData } = await supabase
        .from("deposits")
        .select("*")
        .order("created_at", { ascending: false });

      if (directData) {
        fetchedData = directData;
        const userIds = Array.from(new Set(directData.map((d: any) => d.user_id).filter(Boolean)));
        if (userIds.length > 0) {
          const { data: profs } = await supabase
            .from("profiles")
            .select("id, email, username, full_name")
            .in("id", userIds);

          const profMap = new Map((profs || []).map((p: any) => [p.id, p]));
          fetchedData.forEach((d: any) => {
            d.profiles = profMap.get(d.user_id) || null;
          });
        }
      }
    }

    if (fetchedData) {
      const normalized = fetchedData.map((d: any) => ({
        ...d,
        currency: d.currency || d.asset_code || "BTC",
        profiles: d.profiles || {
          id: d.user_id,
          email: d.user_email || "unknown@user.com",
          full_name: "Customer",
          username: d.user_id ? String(d.user_id).slice(0, 8) : "N/A",
        },
      }));
      setDeposits(normalized);
    }
    setLoading(false);
  }, [supabase]);

  useEffect(() => {
    fetchDeposits();
    fetchAdminSession();
  }, [fetchDeposits, fetchAdminSession]);

  async function handleAdjustBalance(e: React.FormEvent) {
    e.preventDefault();
    if (!targetUserId) return alert(t("adminNotifications.depositTargetUserRequired"));
    const numAmount = parseFloat(amount);
    if (isNaN(numAmount) || numAmount <= 0) return alert(t("adminNotifications.depositPositiveAmountRequired"));

    setActionLoading(true);
    try {
      const res = await fetch("/api/admin/adjust-balance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: targetUserId,
          currency,
          action,
          amount: numAmount,
          reason: reason.trim() || `Manual deposit reconciliation by ${adminEmail}`,
          adminEmail,
        }),
      });

      const data = await res.json();
      if (!data.success) {
        throw new Error(data.error || t("adminNotifications.balanceAdjustmentFailed"));
      }

      alert(t("adminNotifications.depositBalanceAdjusted").replace("{currency}", currency).replace("{balance}", String(data.new_balance ?? "Updated")));
      setShowAdjustModal(false);
      setAmount("");
      setReason("");
      fetchDeposits();
    } catch (err: any) {
      alert(t("adminNotifications.depositBalanceAdjustmentFailed").replace("{error}", err.message));
    } finally {
      setActionLoading(false);
    }
  }

  function openAdjustModalForDeposit(d: any) {
    setTargetUserId(d.user_id);
    setTargetUserInfo(d.profiles);
    setCurrency(d.currency || "BTC");
    setAction("add");
    setAmount("");
    setReason(`Reconciliation for deposit ${d.id.slice(0, 8)}...`);
    setShowAdjustModal(true);
  }

  // Powerful partial search filter across:
  // User's full name, Username, Email address, User ID (UUID and custom user ID), Deposit ID, Currency, Amount
  const filteredDeposits = deposits.filter((d) => {
    const q = searchQuery.toLowerCase().trim();
    if (!q) return true;

    const fullName = d.profiles?.full_name?.toLowerCase() || "";
    const email = d.profiles?.email?.toLowerCase() || "";
    const username = d.profiles?.username?.toLowerCase() || "";
    const userId = (d.user_id || "").toLowerCase();
    const depositId = (d.id || "").toLowerCase();
    const curr = (d.currency || "").toLowerCase();
    const amt = String(d.amount || "");
    const status = (d.status || "").toLowerCase();

    return (
      fullName.includes(q) ||
      email.includes(q) ||
      username.includes(q) ||
      userId.includes(q) ||
      depositId.includes(q) ||
      curr.includes(q) ||
      amt.includes(q) ||
      status.includes(q)
    );
  });

  return (
    <div className="p-6 space-y-6 max-w-7xl mx-auto text-slate-100">
      {/* Header */}
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white flex items-center gap-2">
            <ArrowDownToLine className="w-6 h-6 text-emerald-500" />
            {<LocalizedText value={"\r\n            User Deposits & Ledger Reconciliation\r\n          "} />}</h1>
          <p className="text-xs text-slate-400 mt-1">
            {<LocalizedText value={"\r\n            Search across user identities, verify blockchain deposits, and credit or adjust user balances on demand.\r\n          "} />}</p>
        </div>

        <div className="flex items-center gap-3 w-full md:w-auto">
          {/* Powerful Search Bar */}
          <div className="relative flex-1 md:w-96">
            <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <LocalizedInput
              type="text"
              placeholder="Search by name, email, custom ID, UUID, deposit ID, amount..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-9 pr-3 py-2 bg-slate-900 border border-slate-800 rounded-lg text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
          </div>

          <button
            onClick={() => {
              setTargetUserId("");
              setTargetUserInfo(null);
              setCurrency("BTC");
              setShowAdjustModal(true);
            }}
            className="bg-blue-600 hover:bg-blue-500 text-white px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 shadow-sm transition-colors whitespace-nowrap"
          >
            <Coins className="w-4 h-4" />
            {<LocalizedText value={"\r\n            Adjust Balance\r\n          "} />}</button>

          <LocalizedButton
            onClick={() => fetchDeposits()}
            className="p-2 bg-slate-900 border border-slate-800 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
            title="Refresh"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
          </LocalizedButton>
        </div>
      </div>

      {/* Deposits Table */}
      <div className="overflow-x-auto border border-slate-800 rounded-xl bg-slate-900/90 shadow-md">
        <table className="w-full text-left text-sm text-slate-300">
          <thead className="bg-slate-950 text-slate-400 uppercase text-xs border-b border-slate-800 font-semibold">
            <tr>
              <th className="p-3.5">{<LocalizedText value={"Deposit ID"} />}</th>
              <th className="p-3.5">{<LocalizedText value={"User Details"} />}</th>
              <th className="p-3.5">{<LocalizedText value={"Currency"} />}</th>
              <th className="p-3.5">{<LocalizedText value={"Amount"} />}</th>
              <th className="p-3.5">{<LocalizedText value={"Status"} />}</th>
              <th className="p-3.5">{<LocalizedText value={"Date (UTC)"} />}</th>
              <th className="p-3.5 text-right">{<LocalizedText value={"Actions"} />}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/80">
            {loading ? (
              <tr>
                <td colSpan={7} className="p-8 text-center text-slate-400">
                  <div className="flex justify-center items-center gap-2">
                    <RefreshCw className="w-4 h-4 animate-spin text-emerald-500" />
                    {<LocalizedText value={"\r\n                    Loading deposit records...\r\n                  "} />}</div>
                </td>
              </tr>
            ) : filteredDeposits.length === 0 ? (
              <tr>
                <td colSpan={7} className="p-8 text-center text-slate-500">
                  {<LocalizedText value={"\r\n                  No deposits found matching \""} />}{searchQuery}".
                </td>
              </tr>
            ) : (
              filteredDeposits.map((d) => (
                <tr key={d.id} className="hover:bg-slate-800/40 transition-colors">
                  {/* Deposit ID */}
                  <td className="p-3.5 font-mono text-xs text-slate-400">
                    <span title={d.id}>{d.id.slice(0, 10)}...</span>
                  </td>

                  {/* User Details with direct link to profile */}
                  <td className="p-3.5">
                    <Link 
                      href={`/adminnarayan/users/${d.user_id}`}
                      className="font-semibold text-white hover:text-blue-400 transition-colors flex items-center gap-1.5"
                    >
                      {d.profiles?.full_name || "User"}
                      <ExternalLink className="w-3 h-3 text-slate-500" />
                    </Link>
                    <p className="text-xs text-slate-400 font-mono">{d.profiles?.email}</p>
                    <p className="text-[11px] text-slate-500 font-mono">
                      @{d.profiles?.username || "user"}
                    </p>
                  </td>

                  {/* Currency */}
                  <td className="p-3.5 font-bold uppercase text-white">
                    {d.currency}
                  </td>

                  {/* Amount */}
                  <td className="p-3.5 font-mono font-bold text-emerald-400">
                    {d.amount}
                  </td>

                  {/* Status */}
                  <td className="p-3.5">
                    <span
                      className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold ${
                        d.status === "completed" || d.status === "credited" || d.status === "confirmed"
                          ? "bg-emerald-950 text-emerald-300 border border-emerald-800"
                          : d.status === "refunded_below_minimum"
                          ? "bg-slate-800 text-slate-300 border border-slate-700"
                          : "bg-amber-950 text-amber-300 border border-amber-800"
                      }`}
                    >
                      {d.status === "completed" || d.status === "credited" ? (
                        <CheckCircle2 className="w-3 h-3 text-emerald-400" />
                      ) : (
                        <Clock className="w-3 h-3 text-amber-400" />
                      )}
                      {d.status === "refunded_below_minimum"
                        ? "Refunded (Below Min)"
                        : d.status === "credited" || d.status === "completed"
                        ? "Completed"
                        : d.status}
                    </span>
                  </td>

                  {/* Date */}
                  <td className="p-3.5 text-xs text-slate-400 whitespace-nowrap">
                    {formatUtcDateTime(d.created_at)}
                  </td>

                  {/* Actions */}
                  <td className="p-3.5 text-right whitespace-nowrap space-x-2">
                    <LocalizedButton
                      onClick={() => openAdjustModalForDeposit(d)}
                      className="inline-flex items-center gap-1 bg-blue-600 hover:bg-blue-500 text-white font-semibold text-xs px-2.5 py-1.5 rounded-lg shadow-sm transition-colors"
                      title="Adjust this user's balance"
                    >
                      <Coins className="w-3 h-3" />
                      {<LocalizedText value={"\r\n                      Adjust Balance\r\n                    "} />}</LocalizedButton>
                    <Link
                      href={`/adminnarayan/users/${d.user_id}`}
                      className="inline-flex items-center gap-1 bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white text-xs px-2.5 py-1.5 rounded-lg border border-slate-700 transition-colors"
                    >
                      {<LocalizedText value={"\r\n                      Inspect User\r\n                    "} />}</Link>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Adjust Balance Modal */}
      {showAdjustModal && (
        <div className="fixed inset-0 bg-black/75 flex items-center justify-center p-4 z-50 backdrop-blur-sm">
          <div className="bg-slate-900 border border-slate-800 text-white p-6 rounded-2xl max-w-md w-full space-y-4 shadow-2xl">
            <div className="flex justify-between items-start border-b border-slate-800 pb-3">
              <div>
                <h2 className="text-lg font-bold flex items-center gap-2">
                  <Coins className="w-5 h-5 text-blue-400" />
                  {<LocalizedText value={"\r\n                  Adjust User Balance\r\n                "} />}</h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  {<LocalizedText value={"\r\n                  Execute atomic ledger credit/debit with real-time balance update.\r\n                "} />}</p>
              </div>
              <button onClick={() => setShowAdjustModal(false)} className="text-slate-400 hover:text-white text-sm">
                ✕
              </button>
            </div>

            <form onSubmit={handleAdjustBalance} className="space-y-4">
              {/* Target User Selector / Search */}
              <div>
                <label className="text-xs font-semibold text-slate-300">{<LocalizedText value={"Target User"} />}</label>
                {targetUserInfo ? (
                  <div className="mt-1 p-3 bg-slate-950 border border-blue-500/40 rounded-lg space-y-2">
                    <div className="flex justify-between items-start">
                      <div>
                        <p className="text-sm font-bold text-white">{targetUserInfo.full_name || "User Account"}</p>
                        <p className="text-xs text-slate-300">{targetUserInfo.email}</p>
                        <p className="text-xs text-slate-400 font-mono">
                          {<LocalizedText value={"\r\n                          Username: "} />}<span className="text-blue-400">@{targetUserInfo.username || "None"}</span> {<LocalizedText value={" | UUID: "} />}{targetUserInfo.id}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setTargetUserId("");
                          setTargetUserInfo(null);
                        }}
                        className="text-xs text-slate-400 hover:text-rose-400 underline"
                      >
                        {<LocalizedText value={"Change"} />}</button>
                    </div>

                    {/* Current Balances Display */}
                    {targetUserInfo.wallets && targetUserInfo.wallets.length > 0 && (
                      <div className="pt-2 border-t border-slate-800/80">
                        <p className="text-[11px] font-semibold text-slate-400 mb-1">{<LocalizedText value={"Current Wallet Balances:"} />}</p>
                        <div className="grid grid-cols-2 gap-1.5 text-xs font-mono">
                          {targetUserInfo.wallets.map((w: any) => (
                            <div key={w.id || w.currency} className="bg-slate-900 px-2 py-1 rounded border border-slate-800 flex justify-between">
                              <span className="text-slate-400 font-semibold">{w.currency}:</span>
                              <span className="text-emerald-400 font-bold">{parseFloat(w.balance || "0").toFixed(6)}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="space-y-2 mt-1">
                    <div className="relative">
                      <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                      <LocalizedInput
                        type="text"
                        value={userSearchQuery}
                        onChange={(e) => setUserSearchQuery(e.target.value)}
                        placeholder="Search user by email, name, custom ID, UUID, trade ID..."
                        className="w-full pl-9 pr-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                      />
                    </div>

                    {searchingUsers && (
                      <p className="text-xs text-slate-400 animate-pulse">{<LocalizedText value={"Searching users..."} />}</p>
                    )}

                    {userSearchResults.length > 0 && (
                      <div className="border border-slate-800 rounded-lg bg-slate-950 overflow-hidden divide-y divide-slate-800/60 max-h-48 overflow-y-auto">
                        {userSearchResults.map((u) => (
                          <div
                            key={u.id}
                            onClick={() => selectUserForAdjustment(u)}
                            className="p-2 hover:bg-slate-900 cursor-pointer flex justify-between items-center text-xs"
                          >
                            <div>
                              <p className="font-semibold text-white">{u.full_name || u.email}</p>
                              <p className="text-slate-400 font-mono text-[11px]">{u.email} • @{u.username || u.id.slice(0, 8)}</p>
                            </div>
                            <span className="text-blue-400 font-semibold text-[11px] bg-blue-950/60 px-2 py-0.5 rounded border border-blue-800">
                              {<LocalizedText value={"\r\n                              Select\r\n                            "} />}</span>
                          </div>
                        ))}
                      </div>
                    )}

                    <div>
                      <p className="text-[11px] text-slate-500">{<LocalizedText value={"Or enter UUID directly:"} />}</p>
                      <LocalizedInput
                        type="text"
                        value={targetUserId}
                        onChange={(e) => setTargetUserId(e.target.value)}
                        placeholder="e.g. c91f50ad-aa6a-46ca-961f-91ffd54e6ea7"
                        className="w-full p-2 bg-slate-950 border border-slate-800 rounded-lg mt-1 font-mono text-xs text-white focus:ring-2 focus:ring-blue-500"
                      />
                    </div>
                  </div>
                )}
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-300">{<LocalizedText value={"Cryptocurrency"} />}</label>
                <select
                  value={currency}
                  onChange={(e) => setCurrency(e.target.value)}
                  className="w-full p-2.5 bg-slate-950 border border-slate-800 rounded-lg mt-1 text-sm text-white focus:ring-2 focus:ring-blue-500"
                >
                  <option value="BTC">{<LocalizedText value={"BTC — Bitcoin"} />}</option>
                  <option value="ETH">{<LocalizedText value={"ETH — Ethereum"} />}</option>
                  <option value="USDT">{<LocalizedText value={"USDT — Tether"} />}</option>
                  <option value="LTC">{<LocalizedText value={"LTC — Litecoin"} />}</option>
                  <option value="TRX">{<LocalizedText value={"TRX — Tron"} />}</option>
                </select>
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-300">{<LocalizedText value={"Adjustment Action"} />}</label>
                <div className="grid grid-cols-2 gap-2 mt-1">
                  <button
                    type="button"
                    onClick={() => setAction("add")}
                    className={`py-2 px-3 rounded-lg text-xs font-bold border transition-colors ${
                      action === "add"
                        ? "bg-emerald-600 text-white border-emerald-500 shadow-md"
                        : "bg-slate-950 text-slate-400 border-slate-800 hover:text-white"
                    }`}
                  >
                    {<LocalizedText value={"\r\n                    + Add Funds (Credit)\r\n                  "} />}</button>
                  <button
                    type="button"
                    onClick={() => setAction("subtract")}
                    className={`py-2 px-3 rounded-lg text-xs font-bold border transition-colors ${
                      action === "subtract"
                        ? "bg-rose-600 text-white border-rose-500 shadow-md"
                        : "bg-slate-950 text-slate-400 border-slate-800 hover:text-white"
                    }`}
                  >
                    {<LocalizedText value={"\r\n                    - Subtract Funds (Debit)\r\n                  "} />}</button>
                </div>
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-300">{<LocalizedText value={"Crypto Amount"} />}</label>
                <LocalizedInput
                  type="number"
                  step="any"
                  min="0.00000001"
                  required
                  placeholder="0.00"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  className="w-full p-2.5 bg-slate-950 border border-slate-800 rounded-lg mt-1 font-mono text-sm text-white focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-300">{<LocalizedText value={"Audit Reason / Reconciliation Note"} />}</label>
                <LocalizedInput
                  type="text"
                  required
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Enter explicit reason for audit log..."
                  className="w-full p-2.5 bg-slate-950 border border-slate-800 rounded-lg mt-1 text-sm text-white focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <div className="flex justify-end space-x-2 pt-2 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowAdjustModal(false)}
                  className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-lg text-xs"
                >
                  {<LocalizedText value={"Cancel"} />}</button>
                <button
                  type="submit"
                  disabled={actionLoading}
                  className="px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white rounded-lg text-xs font-semibold shadow-md transition-colors disabled:opacity-50"
                >
                  {actionLoading ? "Applying..." : "Apply Balance Adjustment"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
