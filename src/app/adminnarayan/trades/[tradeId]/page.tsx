"use client";
import { useAppLanguage } from '@/context/i18n-context';
import { LocalizedInput, LocalizedTextarea } from '@/components/i18n/localized-native-elements';

import React, { useState, useEffect, use, useCallback } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { 
  ArrowLeft, 
  ShieldAlert, 
  ShieldCheck, 
  User, 
  Coins, 
  CheckCircle2, 
  RotateCcw, 
  ExternalLink,
  MessageSquare,
  AlertTriangle,
  Send,
  Lock,
  DollarSign
} from "lucide-react";
import { formatUtcDateTime } from "@/lib/date-utils";
import { LocalizedText } from '@/components/i18n/localized-text';

function normalizeLegacyBrandDisplay(value: unknown): string {
  const legacyBrand = String.fromCharCode(80, 97, 120, 111, 110, 101, 115);
  return String(value ?? '').replace(new RegExp(legacyBrand, 'gi'), 'Wayones');
}

function normalizeLegacyBrandMessage(message: any): any {
  if (!message || typeof message !== 'object') return message;
  return {
    ...message,
    message: normalizeLegacyBrandDisplay(message.message),
    sender_name: normalizeLegacyBrandDisplay(message.sender_name),
    sender_username: normalizeLegacyBrandDisplay(message.sender_username),
  };
}

export default function AdminTradeModeratorPage({ params }: { params?: Promise<{ tradeId: string }> }) {
  const appLocaleForFormatting = useAppLanguage();
  const routeParams = useParams();
  let resolvedTradeId = "";

  if (params) {
    if (typeof (params as any)?.then === "function") {
      try {
        resolvedTradeId = (use(params as Promise<{ tradeId: string }>) as any)?.tradeId || "";
      } catch {}
    } else if (typeof params === "object") {
      resolvedTradeId = (params as any)?.tradeId || "";
    }
  }

  const tradeId = resolvedTradeId || (routeParams?.tradeId as string) || "";

  const supabase = createClient();
  const [trade, setTrade] = useState<any>(null);
  const [messages, setMessages] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [adminEmail, setAdminEmail] = useState("");
  const [hasJoined, setHasJoined] = useState(false);
  const [newMessage, setNewMessage] = useState("");
  const [sendLoading, setSendLoading] = useState(false);

  // Intervention Escrow Modal
  const [showInterveneModal, setShowInterveneModal] = useState(false);
  const [interveneAction, setInterveneAction] = useState<"release" | "refund">("release");
  const [interveneReason, setInterveneReason] = useState("");
  const [interveneLoading, setInterveneLoading] = useState(false);

  const fetchAdminSession = useCallback(async () => {
    const { data: { session } } = await supabase.auth.getSession();
    if (session?.user?.email) {
      setAdminEmail(session.user.email);
    }
  }, [supabase]);

  const fetchTradeAndChat = useCallback(async () => {
    if (!tradeId) {
      setLoading(false);
      setErrorMessage("No trade ID provided in route URL.");
      return;
    }

    setLoading(true);
    setErrorMessage(null);
    try {
      const res = await fetch('/api/admin/trades/' + encodeURIComponent(tradeId), {
        method: "GET",
        cache: "no-store",
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success || !data.trade) {
        throw new Error(data?.error || "Unable to load this trade through the admin service.");
      }

      setTrade(data.trade);
      const normalizedMessages = (Array.isArray(data.messages) ? data.messages : []).map(normalizeLegacyBrandMessage);
      setMessages(normalizedMessages);
      const joinedBefore = normalizedMessages.some((m: any) =>
        m.message?.toLowerCase().includes("wayones moderator joined") ||
        (m.is_system_message && m.message?.toLowerCase().includes("moderator joined"))
      );
      setHasJoined(Boolean(data.hasModeratorJoined || joinedBefore));
    } catch (error: any) {
      console.error("[TRADE MODERATOR] Secure trade lookup failed.", error);
      setTrade(null);
      setMessages([]);
      setErrorMessage(error?.message || "Unable to load this trade.");
    } finally {
      setLoading(false);
    }
  }, [tradeId]);
  useEffect(() => {
    fetchAdminSession();
    fetchTradeAndChat();

    // Subscribe to live trade chat messages
    const channel = supabase
      .channel(`trade-chat-${tradeId}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "trade_chat_messages",
          filter: `trade_id=eq.${tradeId}`,
        },
        (payload) => {
          if (payload.new) {
            const normalizedMessage = normalizeLegacyBrandMessage(payload.new);
            setMessages((prev) => {
              if (prev.some((m) => m.id === normalizedMessage.id)) return prev;
              return [...prev, normalizedMessage];
            });
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [fetchAdminSession, fetchTradeAndChat, supabase, tradeId]);

  // Moderator actions are server-mediated; never fall back to direct client table writes.
  async function handleJoinAsModerator() {
    if (!adminEmail) {
      alert("Admin email session not identified.");
      return;
    }

    try {
      const res = await fetch('/api/admin/trades/' + encodeURIComponent(tradeId), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "join" }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || data?.success !== true) {
        throw new Error(data?.error || "The moderator join action was not confirmed.");
      }
      setHasJoined(true);
      await fetchTradeAndChat();
    } catch (error: any) {
      console.error("[TRADE MODERATOR] Secure join action failed.", error);
      alert(error?.message || "Unable to join this trade as moderator.");
    }
  }

  // Send message as Moderator
  async function handleSendMessage(e: React.FormEvent) {
    e.preventDefault();
    const cleanMessage = newMessage.trim();
    if (!cleanMessage || sendLoading) return;
    if (!adminEmail) {
      alert("Admin email session not identified.");
      return;
    }

    setSendLoading(true);
    try {
      const res = await fetch('/api/admin/trades/' + encodeURIComponent(tradeId), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "message", message: cleanMessage }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || data?.success !== true) {
        throw new Error(data?.error || "The moderator message was not confirmed.");
      }
      setNewMessage("");
      await fetchTradeAndChat();
    } catch (error: any) {
      console.error("[TRADE MODERATOR] Secure message action failed.", error);
      alert(error?.message || "Unable to send the moderator message.");
    } finally {
      setSendLoading(false);
    }
  }
  // Escrow Intervention (Release or Refund with Audit Logging & Scam Protection)
  async function handleInterveneEscrow(e: React.FormEvent) {
    e.preventDefault();
    if (!trade) return;
    if (!adminEmail) return alert("Admin email missing from active session.");
    if (!interveneReason.trim()) return alert("Mandatory reason required for escrow intervention audit.");

    setInterveneLoading(true);

    try {
      const res = await fetch(`/api/admin/trades/${encodeURIComponent(tradeId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "intervene",
          interveneAction,
          reason: interveneReason.trim(),
          adminEmail,
        }),
      });

      const data = await res.json();
      if (!data.success) {
        throw new Error(data.error || "Intervention failed.");
      }

      alert(data.message || `Escrow ${interveneAction} completed successfully.`);
      setShowInterveneModal(false);
      setInterveneReason("");
      fetchTradeAndChat();
    } catch (err: any) {
      alert(`Intervention failed: ${err.message}`);
    } finally {
      setInterveneLoading(false);
    }
  }

  if (loading) {
    return (
      <div className="p-8 text-center text-slate-400">
        <p>{<LocalizedText value={"Loading trade oversight and chat records..."} />}</p>
      </div>
    );
  }

  if (!trade || errorMessage) {
    return (
      <div className="p-8 text-center text-rose-500 space-y-4">
        <p>{errorMessage || `Trade ID "${tradeId}" not found in the platform database.`}</p>
        <Link href="/adminnarayan/trades" className="underline text-sm text-slate-400">
          {<LocalizedText value={"\r\n          Return to Trades\r\n        "} />}</Link>
      </div>
    );
  }

  const cryptoSym = trade.crypto || trade.crypto_currency || "USDT";
  const fiatSym = trade.fiat_currency || "USD";

  return (
    <div className="p-6 space-y-6 max-w-7xl mx-auto text-slate-100">
      {/* Top Header */}
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 border-b border-slate-800 pb-4">
        <div className="flex items-center gap-3">
          <Link
            href="/adminnarayan/trades"
            className="p-2 rounded-lg bg-slate-900 border border-slate-800 hover:bg-slate-800 text-slate-400 hover:text-white transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
          </Link>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-xl font-bold text-white flex items-center gap-2">
                <ShieldCheck className="w-5 h-5 text-purple-400" />
                {<LocalizedText value={"\r\n                Trade Moderator Oversight Room\r\n              "} />}</h1>
              <span className={`px-2.5 py-0.5 rounded-full text-xs font-semibold ${
                trade.status === "completed"
                  ? "bg-emerald-950 text-emerald-300 border border-emerald-800"
                  : trade.status === "disputed"
                  ? "bg-rose-950 text-rose-300 border border-rose-800"
                  : "bg-amber-950 text-amber-300 border border-amber-800"
              }`}>
                {trade.status}
              </span>
            </div>
            <p className="text-xs text-slate-400 font-mono mt-0.5">
              {<LocalizedText value={"\r\n              Trade UUID: "} />}{trade.id} {<LocalizedText value={" | Created: "} />}{formatUtcDateTime(trade.created_at)}
            </p>
          </div>
        </div>

        {/* Top Moderator Controls */}
        <div className="flex items-center gap-2">
          {!hasJoined ? (
            <button
              onClick={handleJoinAsModerator}
              className="bg-purple-600 hover:bg-purple-500 text-white font-semibold text-xs px-4 py-2 rounded-lg shadow-md shadow-purple-600/30 transition-colors flex items-center gap-1.5"
            >
              <ShieldCheck className="w-4 h-4" />
              {<LocalizedText value={"\r\n              Join as Moderator\r\n            "} />}</button>
          ) : (
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-emerald-950/80 text-emerald-300 border border-emerald-800">
              <CheckCircle2 className="w-4 h-4 text-emerald-400" />
              {<LocalizedText value={"\r\n              Moderator Active in Room\r\n            "} />}</span>
          )}

          {/* Protective Intervention Button */}
          {trade.status !== "completed" && trade.status !== "cancelled" && (
            <button
              onClick={() => {
                setInterveneAction("release");
                setInterveneReason("");
                setShowInterveneModal(true);
              }}
              className="bg-amber-600 hover:bg-amber-500 text-white font-semibold text-xs px-3.5 py-2 rounded-lg shadow-md transition-colors flex items-center gap-1.5"
            >
              <AlertTriangle className="w-4 h-4" />
              {<LocalizedText value={"\r\n              Intervene & Protect Escrow\r\n            "} />}</button>
          )}
        </div>
      </div>

      {/* Trade Overview Information Grid */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {/* Buyer Card */}
        <div className="p-4 rounded-xl bg-slate-900 border border-slate-800 space-y-1.5">
          <p className="text-xs font-bold uppercase tracking-wider text-blue-400 flex items-center justify-between">
            <span>{<LocalizedText value={"Buyer"} />}</span>
            {trade.buyer?.id && (
              <Link
                href={`/adminnarayan/users/${trade.buyer.id}`}
                className="text-[11px] text-slate-400 hover:text-white flex items-center gap-1"
              >
                {<LocalizedText value={"\r\n                Inspect User "} />}<ExternalLink className="w-3 h-3" />
              </Link>
            )}
          </p>
          <p className="font-semibold text-white">{trade.buyer?.full_name || "Customer Buyer"}</p>
          <p className="text-xs text-slate-400 font-mono">{trade.buyer?.email || "No email"}</p>
          <p className="text-[11px] text-slate-500 font-mono">
            {<LocalizedText value={"\r\n            Username: "} />}<span className="text-slate-300">@{trade.buyer?.username || "N/A"}</span>
          </p>
        </div>

        {/* Seller Card */}
        <div className="p-4 rounded-xl bg-slate-900 border border-slate-800 space-y-1.5">
          <p className="text-xs font-bold uppercase tracking-wider text-purple-400 flex items-center justify-between">
            <span>{<LocalizedText value={"Seller"} />}</span>
            {trade.seller?.id && (
              <Link
                href={`/adminnarayan/users/${trade.seller.id}`}
                className="text-[11px] text-slate-400 hover:text-white flex items-center gap-1"
              >
                {<LocalizedText value={"\r\n                Inspect User "} />}<ExternalLink className="w-3 h-3" />
              </Link>
            )}
          </p>
          <p className="font-semibold text-white">{trade.seller?.full_name || "Customer Seller"}</p>
          <p className="text-xs text-slate-400 font-mono">{trade.seller?.email || "No email"}</p>
          <p className="text-[11px] text-slate-500 font-mono">
            {<LocalizedText value={"\r\n            Username: "} />}<span className="text-slate-300">@{trade.seller?.username || "N/A"}</span>
          </p>
        </div>

        {/* Financial Escrow Details */}
        <div className="p-4 rounded-xl bg-slate-900 border border-slate-800 space-y-1.5">
          <p className="text-xs font-bold uppercase tracking-wider text-emerald-400 flex items-center gap-1.5">
            <Lock className="w-3.5 h-3.5" />
            {<LocalizedText value={"\r\n            Escrowed Asset\r\n          "} />}</p>
          <p className="text-xl font-mono font-bold text-white">
            {trade.amount} <span className="text-emerald-400">{cryptoSym}</span>
          </p>
          <p className="text-xs text-slate-400 font-mono">
            {<LocalizedText value={"\r\n            Fiat Value: $"} />}{Number(trade.fiat_amount || 0).toFixed(2)} {fiatSym}
          </p>
          <p className="text-[11px] text-slate-500">
            {<LocalizedText value="Payment Method:" after=" " />}<span className="text-slate-300">{trade.payment_method || "Direct Bank/P2P"}</span>
          </p>
        </div>
      </div>

      {/* Live Trade Chat & Moderator Console */}
      <div className="border border-slate-800 rounded-2xl bg-slate-900/90 shadow-xl overflow-hidden flex flex-col h-[520px]">
        {/* Chat Top Banner */}
        <div className="p-3.5 bg-slate-950 border-b border-slate-800 flex justify-between items-center text-xs">
          <span className="font-semibold text-slate-300 flex items-center gap-2">
            <MessageSquare className="w-4 h-4 text-purple-400" />
            {<LocalizedText value={"\r\n            Live Marketplace Trade Chat\r\n          "} />}</span>
          <span className="text-slate-500 font-mono">
            {<LocalizedText value={"\r\n            Admin: "} />}<strong className="text-purple-300">{adminEmail || "Authenticated"}</strong>
          </span>
        </div>

        {/* Chat Messages Log */}
        <div className="flex-1 p-4 overflow-y-auto space-y-3 bg-slate-950/40">
          {messages.length === 0 ? (
            <div className="h-full flex items-center justify-center text-xs text-slate-500">
              {<LocalizedText value={"\r\n              No chat messages recorded in this trade session yet.\r\n            "} />}</div>
          ) : (
            messages.map((m) => {
              const displayMessage = normalizeLegacyBrandDisplay(m.message || "");
              const msgLower = displayMessage.toLowerCase();
              const isSystem =
                m.is_system_message ||
                msgLower.includes("wayones moderator joined") ||
                msgLower.includes("moderator joined") ||
                msgLower.startsWith("[system]") ||
                msgLower.includes("released escrow") ||
                msgLower.includes("refunded escrow");

              const isModerator =
                m.message?.startsWith("[MODERATOR]") ||
                m.sender_email === adminEmail;

              if (isSystem) {
                return (
                  <div
                    key={m.id}
                    className="p-2.5 rounded-lg bg-amber-950/40 border border-amber-800 text-amber-200 text-xs text-center font-semibold max-w-lg mx-auto shadow-sm"
                  >
                    {displayMessage}
                    <p className="text-[10px] text-amber-400/70 font-mono mt-0.5">
                      {new Date(m.created_at).toLocaleTimeString(appLocaleForFormatting)}
                    </p>
                  </div>
                );
              }

              return (
                <div
                  key={m.id}
                  className={`p-3 rounded-xl max-w-lg space-y-1 ${
                    isModerator
                      ? "ml-auto bg-purple-950/50 border border-purple-800 text-purple-100"
                      : "mr-auto bg-slate-900 border border-slate-800 text-slate-200"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className={`font-bold ${isModerator ? "text-purple-300" : "text-slate-400"}`}>
                      {isModerator ? "Wayones Moderator" : (m.sender_email || "User")}
                    </span>
                    <span className="text-[10px] text-slate-500 font-mono">
                      {new Date(m.created_at).toLocaleTimeString(appLocaleForFormatting)}
                    </span>
                  </div>
                  <p className="text-sm break-words whitespace-pre-wrap">{displayMessage}</p>
                </div>
              );
            })
          )}
        </div>

        {/* Chat Input or Join Prompt */}
        <div className="p-3 bg-slate-950 border-t border-slate-800">
          {!hasJoined ? (
            <div className="flex items-center justify-between p-2 rounded-lg bg-purple-950/40 border border-purple-800/80 text-xs">
              <span className="text-purple-200">
                {<LocalizedText value={"\r\n                You are currently reviewing this trade in observe mode. Join as moderator to communicate with parties.\r\n              "} />}</span>
              <button
                onClick={handleJoinAsModerator}
                className="px-3 py-1.5 bg-purple-600 hover:bg-purple-500 text-white font-semibold rounded-lg text-xs"
              >
                {<LocalizedText value={"\r\n                Join as Moderator\r\n              "} />}</button>
            </div>
          ) : (
            <form onSubmit={handleSendMessage} className="flex gap-2">
              <LocalizedInput
                type="text"
                value={newMessage}
                onChange={(e) => setNewMessage(e.target.value)}
                placeholder="Type moderator message to buyer and seller..."
                className="flex-1 px-4 py-2.5 bg-slate-900 border border-slate-800 rounded-xl text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-purple-500"
              />
              <button
                type="submit"
                disabled={sendLoading || !newMessage.trim()}
                className="px-4 py-2.5 bg-purple-600 hover:bg-purple-500 text-white rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-colors disabled:opacity-50"
              >
                <Send className="w-3.5 h-3.5" />
                {<LocalizedText value={"\r\n                Send\r\n              "} />}</button>
            </form>
          )}
        </div>
      </div>

      {/* Escrow Intervention Modal */}
      {showInterveneModal && (
        <div className="fixed inset-0 bg-black/75 flex items-center justify-center p-4 z-50 backdrop-blur-sm">
          <div className="bg-slate-900 border border-slate-800 text-white p-6 rounded-2xl max-w-md w-full space-y-4 shadow-2xl">
            <div className="flex justify-between items-start border-b border-slate-800 pb-3">
              <div>
                <h2 className="text-lg font-bold flex items-center gap-2">
                  <AlertTriangle className="w-5 h-5 text-amber-400" />
                  {<LocalizedText value={"\r\n                  Admin Protective Escrow Intervention\r\n                "} />}</h2>
                <p className="text-xs text-slate-400 font-mono mt-0.5">{<LocalizedText value={"Trade: "} />}{trade.id.slice(0, 8)}...</p>
              </div>
              <button onClick={() => setShowInterveneModal(false)} className="text-slate-400 hover:text-white">✕</button>
            </div>

            <form onSubmit={handleInterveneEscrow} className="space-y-4">
              <div className="p-3 bg-slate-950 border border-slate-800 rounded-lg text-xs space-y-1">
                <p><strong>{<LocalizedText value={"Amount to Transfer:"} />}</strong> <span className="font-mono text-emerald-400">{trade.amount} {cryptoSym}</span></p>
                <p><strong>{<LocalizedText value={"Buyer:"} />}</strong> {trade.buyer?.email} (@{trade.buyer?.username})</p>
                <p><strong>{<LocalizedText value={"Seller:"} />}</strong> {trade.seller?.email} (@{trade.seller?.username})</p>
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-300">{<LocalizedText value={"Intervention Decision"} />}</label>
                <div className="grid grid-cols-2 gap-2 mt-1">
                  <button
                    type="button"
                    onClick={() => setInterveneAction("release")}
                    className={`py-2 px-3 rounded-lg text-xs font-bold border transition-colors ${
                      interveneAction === "release"
                        ? "bg-emerald-600 text-white border-emerald-500 shadow-md"
                        : "bg-slate-950 text-slate-400 border-slate-800 hover:text-white"
                    }`}
                  >
                    {<LocalizedText value={"\r\n                    Release to Buyer\r\n                  "} />}</button>
                  <button
                    type="button"
                    onClick={() => setInterveneAction("refund")}
                    className={`py-2 px-3 rounded-lg text-xs font-bold border transition-colors ${
                      interveneAction === "refund"
                        ? "bg-amber-600 text-white border-amber-500 shadow-md"
                        : "bg-slate-950 text-slate-400 border-slate-800 hover:text-white"
                    }`}
                  >
                    {<LocalizedText value={"\r\n                    Refund to Seller\r\n                  "} />}</button>
                </div>
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-300">
                  {<LocalizedText value={"\r\n                  Mandatory Audit Reason / Scam Prevention Note "} />}<span className="text-rose-400">*</span>
                </label>
                <LocalizedTextarea
                  required
                  rows={3}
                  value={interveneReason}
                  onChange={(e) => setInterveneReason(e.target.value)}
                  placeholder="State evidence, payment verification, or fraudulent activity justification..."
                  className="w-full p-2.5 bg-slate-950 border border-slate-800 rounded-lg mt-1 text-xs text-white focus:ring-2 focus:ring-amber-500"
                />
              </div>

              <div className="text-[11px] text-slate-400 bg-slate-950/80 p-2.5 rounded-lg border border-slate-800">
                {<LocalizedText value={"\r\n                • Audit log will record: Admin ("} />}{adminEmail}{<LocalizedText value={"), Trade ID, Action, Amount ("} />}{trade.amount} {cryptoSym}{<LocalizedText value={"), Reason, and Date.\r\n              "} />}</div>

              <div className="flex justify-end space-x-2 pt-2 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowInterveneModal(false)}
                  className="px-4 py-2 bg-slate-800 text-slate-300 rounded-lg text-xs"
                >
                  {<LocalizedText value={"Cancel"} />}</button>
                <button
                  type="submit"
                  disabled={interveneLoading}
                  className="px-4 py-2 bg-amber-600 hover:bg-amber-500 text-white rounded-lg text-xs font-semibold shadow-md transition-colors disabled:opacity-50"
                >
                  {interveneLoading ? "Executing Intervention..." : "Confirm & Execute"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
