"use client";
import { useAppLanguage } from '@/context/i18n-context';
import { LocalizedInput, LocalizedTextarea } from '@/components/i18n/localized-native-elements';

import React, { useState, useEffect, use, useRef, useCallback } from "react";
import { useParams, useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import {
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  AlertTriangle,
  Scale,
  RefreshCw,
  Send,
  Lock,
  ArrowLeft,
  CheckCircle2,
  XCircle,
  ExternalLink,
  DollarSign,
  Clock,
  MessageSquare,
  Users,
} from "lucide-react";
import Link from "next/link";
import Image from "next/image";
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
    sender_username: normalizeLegacyBrandDisplay(message.sender_username),
  };
}

export default function AdminDisputeModeratorPage({
  params,
}: {
  params?: Promise<{ tradeId: string }>;
}) {
  const appLocaleForFormatting = useAppLanguage();
  const router = useRouter();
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
  const [hasJoined, setHasJoined] = useState(false);
  const [newMessage, setNewMessage] = useState("");
  const [loading, setLoading] = useState(true);
  const [isJoining, setIsJoining] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [confirmJoinModal, setConfirmJoinModal] = useState(false);
  const [resolveModal, setResolveModal] = useState<{
    isOpen: boolean;
    action: "release" | "refund";
    title: string;
    description: string;
  } | null>(null);
  const [resolutionReason, setResolutionReason] = useState("");
  const [isResolving, setIsResolving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; message: string } | null>(null);
  const [isSupportAdmin, setIsSupportAdmin] = useState(false);
  const [supportEmergencyActive, setSupportEmergencyActive] = useState(false);
  const [recommendationBuyerPercent, setRecommendationBuyerPercent] = useState("50");
  const [recommendationReason, setRecommendationReason] = useState("");
  const [isSubmittingRecommendation, setIsSubmittingRecommendation] = useState(false);

  const scrollRef = useRef<HTMLDivElement>(null);

  const fetchTradeAndChat = useCallback(async () => {
    if (!tradeId) return;

    try {
      const res = await fetch(`/api/admin/trades/${encodeURIComponent(tradeId)}`, { cache: "no-store" });
      const data = await res.json();
      if (data.success && data.trade) {
        setTrade(data.trade);
        const normalizedMessages = (data.messages || []).map(normalizeLegacyBrandMessage);
        setMessages(normalizedMessages);
        if (data.hasModeratorJoined) {
          setHasJoined(true);
        } else {
          const alreadyJoined = normalizedMessages.some(
            (m: any) =>
              m.message === "Wayones Moderator joined the trade chat." ||
              (typeof m.message === "string" && m.message.includes("Wayones Moderator joined"))
          );
          if (alreadyJoined) setHasJoined(true);
        }
      }
    } catch (err) {
      console.warn("Failed to fetch admin trade dispute chat:", err);
    } finally {
      setLoading(false);
    }
  }, [tradeId]);

  useEffect(() => {
    fetchTradeAndChat();

    // Subscribe to realtime messages on trade_messages and trade_chat_messages
    const channel1 = supabase
      .channel(`admin-trade-msg-${tradeId}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "trade_messages",
          filter: `trade_id=eq.${tradeId}`,
        },
        (payload) => {
          if (payload.new) {
            const normalizedMessage = normalizeLegacyBrandMessage(payload.new);
            setMessages((prev) => {
              if (prev.some((m) => m.id === normalizedMessage.id)) return prev;
              return [...prev, normalizedMessage];
            });
            if (normalizedMessage.message?.includes("Wayones Moderator joined")) {
              setHasJoined(true);
            }
          }
        }
      )
      .subscribe();

    const channel2 = supabase
      .channel(`admin-trade-chat-msg-${tradeId}`)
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
            if (normalizedMessage.message?.includes("Wayones Moderator joined")) {
              setHasJoined(true);
            }
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel1);
      supabase.removeChannel(channel2);
    };
  }, [tradeId, fetchTradeAndChat, supabase]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages]);

  useEffect(() => {
    let active = true;
    fetch("/api/admin/support-admins/status", { cache: "no-store" })
      .then(async (response) => {
        const result = await response.json().catch(() => null);
        if (active && response.ok && result?.success === true && result.isSupportAdmin === true) {
          setIsSupportAdmin(true);
          setSupportEmergencyActive(result.emergencyActive === true);
        }
      })
      .catch(() => undefined);
    return () => { active = false; };
  }, []);

  // Execute Moderator Join
  const executeJoin = async () => {
    if (isSupportAdmin && !supportEmergencyActive) {
      setFeedback({ type: "error", message: "Activate an audited Support Admin emergency session with verified 2FA before joining the trade chat." });
      return;
    }
    setIsJoining(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/admin/trades/${encodeURIComponent(tradeId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "join" }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || "Failed to join trade chat.");
      }

      setHasJoined(true);
      setConfirmJoinModal(false);
      setFeedback({
        type: "success",
        message: data.alreadyJoined
          ? "Moderator already active in this dispute room."
          : "Wayones Moderator joined the trade chat successfully.",
      });
      await fetchTradeAndChat();
    } catch (err: any) {
      setFeedback({ type: "error", message: `Join error: ${err.message}` });
    } finally {
      setIsJoining(false);
    }
  };

  // Send Moderator Message
  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newMessage.trim() || isSending) return;
    if (isSupportAdmin && !supportEmergencyActive) {
      setFeedback({ type: "error", message: "Activate an audited Support Admin emergency session with verified 2FA before sending trade-chat guidance." });
      return;
    }

    const messageText = newMessage.trim();
    setIsSending(true);
    setFeedback(null);

    try {
      const res = await fetch(`/api/admin/trades/${encodeURIComponent(tradeId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "message", message: messageText }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || "Failed to send moderator message.");
      }

      setNewMessage("");
      await fetchTradeAndChat();
    } catch (err: any) {
      setFeedback({ type: "error", message: `Message error: ${err.message}` });
    } finally {
      setIsSending(false);
    }
  };

  // Support Admins submit private recommendations only; they never settle escrow.
  const handleSubmitDisputeRecommendation = async () => {
    const disputeId = typeof trade?.dispute?.id === "string" ? trade.dispute.id : "";
    const buyerPercent = Number(recommendationBuyerPercent);
    const reason = recommendationReason.trim();
    if (!disputeId || !Number.isFinite(buyerPercent) || buyerPercent < 0 || buyerPercent > 100 ||
        Math.abs(buyerPercent * 100 - Math.round(buyerPercent * 100)) > 1e-7 || reason.length < 10 || reason.length > 2000) {
      setFeedback({ type: "error", message: "Enter a buyer percentage from 0 to 100 (up to 2 decimals) and a reason between 10 and 2000 characters." });
      return;
    }
    setIsSubmittingRecommendation(true);
    setFeedback(null);
    try {
      const response = await fetch("/api/admin/support-admins/dispute-recommendation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ disputeId, buyerPercent, reason }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || result?.success !== true) {
        throw new Error(result?.error || "Private recommendation could not be submitted.");
      }
      setRecommendationReason("");
      setFeedback({
        type: "success",
        message: "Private recommendation sent to Superadmin for review. No buyer or seller notification was sent.",
      });
    } catch (error: any) {
      setFeedback({ type: "error", message: error?.message || "Private recommendation could not be submitted." });
    } finally {
      setIsSubmittingRecommendation(false);
    }
  };

  // Execute Dispute Resolution
  const handleResolveDispute = async () => {
    if (!resolveModal) return;
    if (!resolutionReason.trim()) {
      setFeedback({ type: "error", message: "Please provide a clear resolution reason for audit logging." });
      return;
    }

    setIsResolving(true);
    setFeedback(null);

    try {
      const disputeId = typeof trade?.dispute?.id === "string" ? trade.dispute.id : "";
      const internalTradeId = typeof trade?.id === "string" ? trade.id : "";
      if (!disputeId || !internalTradeId) {
        throw new Error("The open dispute could not be verified. Refresh the trade before resolving it.");
      }

      const res = await fetch("/api/admin/disputes/resolve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          disputeId,
          tradeId: internalTradeId,
          resolution: resolveModal.action === "release" ? "RELEASE" : "CANCEL",
          reason: resolutionReason.trim(),
        }),
      });

      const data = await res.json();
      if (!res.ok || data.success !== true || data.settlementSucceeded !== true || data.audit_logged !== true) {
        throw new Error(data.error || "Atomic dispute settlement and audit were not confirmed.");
      }

      setFeedback({
        type: "success",
        message: `Dispute successfully resolved: ${resolveModal.action === "release" ? "Escrow released to buyer" : "Escrow refunded to seller"}.`,
      });
      setResolveModal(null);
      setResolutionReason("");
      await fetchTradeAndChat();
    } catch (err: any) {
      setFeedback({ type: "error", message: `Resolution error: ${err.message}` });
    } finally {
      setIsResolving(false);
    }
  };

  const buyerName = trade?.buyer?.username || trade?.buyer?.full_name || trade?.buyer_id || "Buyer";
  const sellerName = trade?.seller?.username || trade?.seller?.full_name || trade?.seller_id || "Seller";
  const cryptoAsset = (trade?.crypto || trade?.crypto_currency || "USDT").toUpperCase();
  const cryptoAmount = trade?.amount || trade?.crypto_amount || 0;
  const fiatAmount = trade?.fiat_amount || 0;
  const fiatCurrency = (trade?.fiat_currency || "USD").toUpperCase();

  return (
    <div className="p-4 sm:p-6 max-w-6xl mx-auto space-y-6">
      {/* Top Navigation & Actions Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-800 pb-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Link
              href="/adminnarayan/disputes"
              className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-white px-2 py-1 rounded bg-slate-900 border border-slate-800 transition-colors"
            >
              <ArrowLeft className="w-3.5 h-3.5" /> {<LocalizedText value={" Back to Disputes\r\n            "} />}</Link>
            <span className="text-xs px-2 py-0.5 rounded-full font-mono font-bold bg-amber-500/20 text-amber-300 border border-amber-500/40">
              {<LocalizedText value={"\r\n              DISPUTE ROOM\r\n            "} />}</span>
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-white flex items-center gap-2">
            <Scale className="w-6 h-6 text-amber-400" />
            {<LocalizedText value={"\r\n            Trade Moderation &amp; Dispute Chat\r\n          "} />}</h1>
          <p className="text-xs text-slate-400 font-mono">
            {<LocalizedText value={"\r\n            Trade Reference: "} />}<span className="text-amber-300 font-semibold">{tradeId}</span>
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={fetchTradeAndChat}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-slate-300 text-xs font-medium rounded-lg border border-slate-800 transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin text-amber-400" : ""}`} />
            {<LocalizedText value={"\r\n            Sync\r\n          "} />}</button>

          {/* Support Admins may join and guide the trade chat only in an audited emergency session. */}
          {/* JOIN BUTTON OR ACTIVE BADGE - NEVER ANY LEAVE BUTTON */}
          {hasJoined ? (
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-emerald-950/70 border border-emerald-700/80 text-emerald-300 shadow-sm">
              <ShieldCheck className="w-4 h-4 text-emerald-400" />
              {<LocalizedText value={"\r\n              Wayones MODERATOR ACTIVE\r\n            "} />}</span>
          ) : (
            <button
              onClick={() => setConfirmJoinModal(true)}
              disabled={isJoining || (isSupportAdmin && !supportEmergencyActive)}
              className="inline-flex items-center gap-1.5 px-4 py-2 bg-purple-600 hover:bg-purple-500 text-white text-xs font-semibold rounded-lg shadow-md transition-all animate-pulse"
            >
              <ShieldAlert className="w-4 h-4" />
              {isSupportAdmin && !supportEmergencyActive ? "EMERGENCY SESSION REQUIRED" : "JOIN TRADE CHAT"}
            </button>
          )}
        </div>
      </div>

      {isSupportAdmin && (
        <div className="rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2 text-xs text-slate-300">
          {supportEmergencyActive
            ? "Support Admin emergency session is active. You may join and send guidance in the trade chat. Award recommendations remain private and require Superadmin approval; you cannot finalize or settle an award."
            : "Support Admin view is read-only until you activate an audited emergency session with verified 2FA. After activation, you may join and send guidance; only Superadmin can approve or execute an award."}
        </div>
      )}

      {/* Global Alert / Feedback Banner */}
      {feedback && (
        <div
          className={`p-4 rounded-lg border flex items-start justify-between gap-3 text-xs animate-in fade-in duration-150 ${
            feedback.type === "success"
              ? "bg-emerald-950/70 border-emerald-800 text-emerald-200"
              : "bg-rose-950/70 border-rose-800 text-rose-200"
          }`}
        >
          <div className="flex items-center gap-2">
            {feedback.type === "success" ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            ) : (
              <XCircle className="w-4 h-4 text-rose-400 shrink-0" />
            )}
            <span>{feedback.message}</span>
          </div>
          <button
            onClick={() => setFeedback(null)}
            className="text-slate-400 hover:text-white font-mono text-[10px]"
          >
            {<LocalizedText value={"\r\n            Dismiss\r\n          "} />}</button>
        </div>
      )}

      {/* Trade & Dispute Intelligence Bar */}
      {trade && (
        <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
          <div className="p-3.5 rounded-xl bg-slate-900 border border-slate-800 space-y-1">
            <p className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider">{<LocalizedText value={"Dispute Claim"} />}</p>
            <p className="text-xs font-bold text-white leading-snug">
              {trade.dispute?.reason || trade.dispute?.explanation || "Disputed by counterparty"}
            </p>
            <p className="text-[10px] text-slate-500 font-mono">
              {<LocalizedText value="Status:" after=" " />}<span className="text-amber-400 uppercase font-bold">{trade.dispute?.status || "open"}</span>
            </p>
          </div>

          <div className="p-3.5 rounded-xl bg-slate-900 border border-slate-800 space-y-1">
            <p className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider">{<LocalizedText value={"Escrow Locked"} />}</p>
            <p className="text-sm font-bold font-mono text-emerald-400">
              {cryptoAmount} {cryptoAsset}
            </p>
            <p className="text-[10px] text-slate-400 font-mono">
              {<LocalizedText value={"\r\n              Fiat: $"} />}{Number(fiatAmount).toLocaleString(appLocaleForFormatting)} {fiatCurrency}
            </p>
          </div>

          <div className="p-3.5 rounded-xl bg-slate-900 border border-slate-800 space-y-1">
            <p className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider">{<LocalizedText value={"Counterparties"} />}</p>
            <div className="text-xs space-y-0.5">
              <div className="flex items-center justify-between">
                <span className="text-slate-400">{<LocalizedText value={"Buyer:"} />}</span>
                <span className="font-semibold text-blue-400">@{buyerName}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-400">{<LocalizedText value={"Seller:"} />}</span>
                <span className="font-semibold text-emerald-400">@{sellerName}</span>
              </div>
            </div>
          </div>

          <div className="p-3.5 rounded-xl bg-slate-900 border border-slate-800 flex flex-col justify-between gap-2">
            <p className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider">{<LocalizedText value={"Moderation Actions"} />}</p>
            {isSupportAdmin ? (
              supportEmergencyActive && trade.dispute?.id ? (
                <div className="space-y-2">
                  <p className="text-[10px] text-slate-400">{<LocalizedText value={"Private recommendation only — Superadmin makes the final decision and settlement."} />}</p>
                  <label className="block text-[10px] text-slate-300">{<LocalizedText value={"Suggested buyer share (%)"} />}</label>
                  <input
                    type="number"
                    min="0"
                    max="100"
                    step="0.01"
                    value={recommendationBuyerPercent}
                    onChange={(event) => setRecommendationBuyerPercent(event.target.value)}
                    className="w-full rounded-lg bg-slate-950 border border-slate-700 px-2 py-1.5 text-xs text-white"
                  />
                  <p className="text-[10px] text-slate-400">{<LocalizedText value={"Suggested seller share: "} />}{Number.isFinite(Number(recommendationBuyerPercent)) ? (100 - Number(recommendationBuyerPercent)).toFixed(2) : "—"}%</p>
                  <LocalizedTextarea
                    rows={3}
                    value={recommendationReason}
                    onChange={(event) => setRecommendationReason(event.target.value)}
                    placeholder="Private evidence-based recommendation for Superadmin (10–2000 characters)"
                    className="w-full rounded-lg bg-slate-950 border border-slate-700 px-2 py-1.5 text-xs text-white"
                  />
                  <button
                    type="button"
                    onClick={handleSubmitDisputeRecommendation}
                    disabled={isSubmittingRecommendation || recommendationReason.trim().length < 10}
                    className="w-full px-2 py-2 bg-purple-600 hover:bg-purple-500 disabled:opacity-50 text-white text-[11px] font-bold rounded-lg"
                  >
                    {isSubmittingRecommendation ? "Submitting…" : "Submit Private Recommendation"}
                  </button>
                </div>
              ) : (
                <p className="text-[11px] text-slate-400">
                  {<LocalizedText value={"\r\n                  View-only mode. Activate an audited Support Admin emergency session with verified 2FA to submit a private recommendation.\r\n                "} />}</p>
              )
            ) : trade.status === "completed" || trade.status === "released" || trade.status === "cancelled" ? (
              <span className="text-xs text-slate-400 font-mono font-semibold">
                {<LocalizedText value={"\r\n                Trade Terminal: "} />}<strong className="uppercase text-white">{trade.status}</strong>
              </span>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                <button
                  onClick={() =>
                    setResolveModal({
                      isOpen: true,
                      action: "release",
                      title: "Award Escrow to Buyer",
                      description: `This will trigger the canonical release_trade_escrow RPC, releasing ${cryptoAmount} ${cryptoAsset} from escrow to Buyer @${buyerName}.`,
                    })
                  }
                  className="px-2 py-1.5 bg-blue-600/90 hover:bg-blue-500 text-white text-[11px] font-bold rounded-lg transition-colors text-center"
                >
                  {<LocalizedText value={"Award Buyer"} />}</button>
                <button
                  onClick={() =>
                    setResolveModal({
                      isOpen: true,
                      action: "refund",
                      title: "Award Escrow to Seller (Refund)",
                      description: `This will trigger the canonical cancel_p2p_trade RPC, refunding ${cryptoAmount} ${cryptoAsset} from escrow back to Seller @${sellerName}.`,
                    })
                  }
                  className="px-2 py-1.5 bg-rose-600/90 hover:bg-rose-500 text-white text-[11px] font-bold rounded-lg transition-colors text-center"
                >
                  {<LocalizedText value={"Award Seller"} />}</button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Moderator Chat Box */}
      <div className="rounded-2xl border border-slate-800 bg-slate-950 flex flex-col h-[560px] overflow-hidden shadow-2xl">
        {/* Chat Room Header */}
        <div className="px-4 py-3 bg-slate-900/90 border-b border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <MessageSquare className="w-4 h-4 text-amber-400" />
            <span className="text-xs font-bold text-white uppercase tracking-wider">
              {<LocalizedText value={"\r\n              Live Trade Communication Stream\r\n            "} />}</span>
          </div>
          <span className="text-[11px] font-mono text-slate-400">
            {<LocalizedText value={"\r\n            Total Messages: "} />}{messages.length}
          </span>
        </div>

        {/* Message Scroll View */}
        <div ref={scrollRef} className="flex-1 overflow-y-auto p-4 space-y-3 bg-slate-950/60">
          {messages.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center p-6 text-slate-500 text-xs">
              <MessageSquare className="w-8 h-8 text-slate-600 mb-2" />
              <p>{<LocalizedText value={"No messages recorded in this trade chat yet."} />}</p>
              <p className="text-[11px] text-slate-600">
                {<LocalizedText value={"\r\n                Join the chat or post instructions to communicate with buyer and seller.\r\n              "} />}</p>
            </div>
          ) : (
            messages.map((m: any, idx: number) => {
              const text = normalizeLegacyBrandDisplay(m.message || "");
              const isJoinMessage =
                text === "Wayones Moderator joined the trade chat." ||
                text.includes("Wayones Moderator joined");
              const isSystem =
                m.is_system_message ||
                m.sender_id === "00000000-0000-0000-0000-000000000000" ||
                m.sender_username === "Wayones System" ||
                isJoinMessage ||
                text.startsWith("[SYSTEM]") ||
                text.includes("Wayones ESCROW");

              const isModeratorMsg =
                !isJoinMessage &&
                (m.is_moderator ||
                  m.sender_username === "Wayones Moderator" ||
                  text.startsWith("Wayones Moderator\n"));

              const isBuyer = m.sender_id === trade?.buyer_id;
              const isSeller = m.sender_id === trade?.seller_id;

              // System Join or Status Bubble
              if (isSystem) {
                return (
                  <div
                    key={m.id || idx}
                    className={`p-3.5 rounded-xl border max-w-xl mx-auto my-2 text-center text-xs space-y-1 shadow-sm ${
                      isJoinMessage
                        ? "bg-purple-950/60 border-purple-700/80 text-purple-200"
                        : "bg-amber-950/40 border-amber-800/60 text-amber-200"
                    }`}
                  >
                    <div className="flex items-center justify-center gap-1.5 font-bold uppercase tracking-wider text-[10px]">
                      <ShieldCheck className="w-3.5 h-3.5 text-purple-400" />
                      <span>{isJoinMessage ? "Wayones MODERATION EVENT" : "Wayones SYSTEM NOTICE"}</span>
                    </div>
                    <p className="font-semibold text-white whitespace-pre-wrap">{text}</p>
                    <p className="text-[10px] text-slate-400 font-mono pt-1">
                      {m.created_at ? new Date(m.created_at).toLocaleTimeString(appLocaleForFormatting) : ""}
                    </p>
                  </div>
                );
              }

              // Moderator Message Bubble
              if (isModeratorMsg) {
                return (
                  <div key={m.id || idx} className="flex justify-end my-1.5">
                    <div className="max-w-lg p-3.5 rounded-2xl bg-amber-950/40 border border-amber-600/60 text-amber-100 rounded-br-xs shadow-md space-y-1">
                      <div className="flex items-center justify-between gap-3 border-b border-amber-700/40 pb-1">
                        <span className="text-[11px] font-bold text-amber-300 flex items-center gap-1.5">
                          <ShieldAlert className="w-3.5 h-3.5 text-amber-400" />
                          {<LocalizedText value={"Wayones Moderator"} />}</span>
                        <span className="text-[10px] font-mono text-amber-400/80">
                          {m.created_at ? new Date(m.created_at).toLocaleTimeString(appLocaleForFormatting) : ""}
                        </span>
                      </div>
                      <p className="text-xs whitespace-pre-wrap leading-relaxed text-white pt-1">
                        {text.replace(/^Wayones Moderator\n+/, "")}
                      </p>
                    </div>
                  </div>
                );
              }

              // Normal Counterparty Message (Buyer or Seller)
              return (
                <div
                  key={m.id || idx}
                  className={`flex my-1.5 ${isBuyer ? "justify-start" : "justify-start"}`}
                >
                  <div
                    className={`max-w-lg p-3.5 rounded-2xl border rounded-bl-xs shadow-sm space-y-1 ${
                      isBuyer
                        ? "bg-slate-900 border-blue-900/60 text-slate-200"
                        : "bg-slate-900 border-emerald-900/60 text-slate-200"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-3 border-b border-slate-800 pb-1">
                      <span className={`text-[11px] font-bold ${isBuyer ? "text-blue-400" : "text-emerald-400"}`}>
                        {isBuyer ? `Buyer (@${buyerName})` : isSeller ? `Seller (@${sellerName})` : `User (@${m.sender_username || "Trader"})`}
                      </span>
                      <span className="text-[10px] font-mono text-slate-500">
                        {m.created_at ? new Date(m.created_at).toLocaleTimeString(appLocaleForFormatting) : ""}
                      </span>
                    </div>
                    <p className="text-xs whitespace-pre-wrap leading-relaxed text-slate-100 pt-1">
                      {text}
                    </p>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Support Admin chat is writable only during an audited emergency session. */}
        <div className="p-3 bg-slate-900/90 border-t border-slate-800">
          <form onSubmit={handleSendMessage} className="flex gap-2 items-center">
            <LocalizedInput
              type="text"
              value={newMessage}
              maxLength={1000}
              onChange={(e) => setNewMessage(e.target.value)}
              placeholder="Type message to buyer and seller as Wayones Moderator..."
              disabled={isSending || (isSupportAdmin && !supportEmergencyActive)}
              className="flex-1 px-4 py-2.5 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-amber-500"
            />
            <button
              type="submit"
              disabled={isSending || !newMessage.trim() || (isSupportAdmin && !supportEmergencyActive)}
              className="px-5 py-2.5 bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold rounded-xl flex items-center gap-1.5 transition-colors disabled:opacity-50"
            >
              {isSending ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
              {<LocalizedText value={"\r\n              Send\r\n            "} />}</button>
          </form>
          <div className="flex justify-between items-center px-1 pt-1.5 text-[10px] text-slate-500">
            <span>{<LocalizedText value={"Posted as "} />}<strong className="text-amber-400">{<LocalizedText value={"Wayones Moderator"} />}</strong></span>
            <span>{<LocalizedText value={"Visible to Buyer, Seller &amp; Audit Trail"} />}</span>
          </div>
        </div>
      </div>

      {/* CONFIRMATION MODAL: MODERATOR JOIN */}
      {confirmJoinModal && (!isSupportAdmin || supportEmergencyActive) && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in duration-150">
          <div className="w-full max-w-md bg-slate-900 border border-purple-800/80 rounded-2xl shadow-2xl p-6 space-y-4">
            <div className="flex items-start gap-3">
              <div className="p-3 rounded-xl bg-purple-500/20 text-purple-400">
                <ShieldAlert className="w-6 h-6" />
              </div>
              <div>
                <h3 className="text-base font-bold text-white">{<LocalizedText value={"Join P2P Dispute Chat"} />}</h3>
                <p className="text-xs text-slate-400">{<LocalizedText value={"Trade Ref: "} />}{tradeId}</p>
              </div>
            </div>

            <div className="p-3.5 bg-slate-950 rounded-xl border border-slate-800 text-xs text-slate-300 leading-relaxed space-y-2">
              <p>
                {<LocalizedText value={"\r\n                Joining this trade will broadcast an official system message to both buyer ("} />}<strong className="text-blue-400">@{buyerName}</strong>{<LocalizedText value={") and seller ("} />}<strong className="text-emerald-400">@{sellerName}</strong>):
              </p>
              <p className="p-2.5 rounded bg-purple-950/40 border border-purple-800/60 font-semibold text-purple-200 text-center">
                {<LocalizedText value={"\r\n                &ldquo;Wayones Moderator joined the trade chat.&rdquo;\r\n              "} />}</p>
              <p className="text-[11px] text-slate-400">
                {<LocalizedText value={"\r\n                Your presence will be logged in the admin audit history.\r\n              "} />}</p>
            </div>

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setConfirmJoinModal(false)}
                disabled={isJoining}
                className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-lg text-xs font-semibold"
              >
                {<LocalizedText value={"Cancel"} />}</button>
              <button
                type="button"
                onClick={executeJoin}
                disabled={isJoining}
                className="px-5 py-2 bg-purple-600 hover:bg-purple-500 text-white rounded-lg text-xs font-semibold shadow-lg flex items-center gap-2"
              >
                {isJoining ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <ShieldCheck className="w-3.5 h-3.5" />}
                {<LocalizedText value={"\r\n                Confirm &amp; Join\r\n              "} />}</button>
            </div>
          </div>
        </div>
      )}

      {/* CONFIRMATION MODAL: DISPUTE SETTLEMENT */}
      {!isSupportAdmin && resolveModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in duration-150">
          <div className="w-full max-w-lg bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl p-6 space-y-4">
            <div className="flex items-start gap-3">
              <div
                className={`p-3 rounded-xl ${
                  resolveModal.action === "release"
                    ? "bg-blue-500/20 text-blue-400"
                    : "bg-rose-500/20 text-rose-400"
                }`}
              >
                <Scale className="w-6 h-6" />
              </div>
              <div>
                <h3 className="text-base font-bold text-white">{resolveModal.title}</h3>
                <p className="text-xs text-slate-400">{<LocalizedText value={"Trade: "} />}{tradeId}</p>
              </div>
            </div>

            <div className="p-3.5 bg-slate-950 rounded-xl border border-slate-800 text-xs text-slate-300 leading-relaxed">
              {resolveModal.description}
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-300">
                {<LocalizedText value={"\r\n                Resolution Reason / Audit Justification (Required):\r\n              "} />}</label>
              <LocalizedTextarea
                rows={3}
                value={resolutionReason}
                onChange={(e) => setResolutionReason(e.target.value)}
                placeholder="e.g. Buyer provided validated bank transfer receipt and seller confirmed cleared funds."
                className="w-full p-3 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-amber-500 resize-none"
              />
            </div>

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setResolveModal(null)}
                disabled={isResolving}
                className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-lg text-xs font-semibold"
              >
                {<LocalizedText value={"Cancel"} />}</button>
              <button
                type="button"
                onClick={handleResolveDispute}
                disabled={isResolving || !resolutionReason.trim()}
                className={`px-5 py-2 text-white rounded-lg text-xs font-semibold shadow-lg flex items-center gap-2 ${
                  resolveModal.action === "release"
                    ? "bg-blue-600 hover:bg-blue-500"
                    : "bg-rose-600 hover:bg-rose-500"
                }`}
              >
                {isResolving ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" /> {<LocalizedText value={" Executing Settlement...\r\n                  "} />}</>
                ) : (
                  <>{<LocalizedText value={"Execute Resolution"} />}</>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
