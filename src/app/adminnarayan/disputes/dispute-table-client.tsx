"use client";
import { LocalizedTextarea } from '@/components/i18n/localized-native-elements';

import React, { useState, useMemo, useEffect } from "react";
import { resolveDispute } from "./actions";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import {
  Scale,
  Search,
  MessageSquare,
  ShieldAlert,
  Clock,
  CheckCircle2,
  ExternalLink,
  DollarSign,
  Filter,
} from "lucide-react";
import Link from "next/link";
import { LocalizedText } from '@/components/i18n/localized-text';
import { useI18n, useAppLanguage } from "@/context/i18n-context";

export function DisputeTableClient({ initialDisputes, canResolveDisputes = false }: { initialDisputes: any[]; canResolveDisputes?: boolean }) {
  const appLocaleForFormatting = useAppLanguage();
  const { translateText } = useI18n();
  const [disputes, setDisputes] = useState<any[]>(initialDisputes);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "open" | "resolved">("all");
  const [selectedDispute, setSelectedDispute] = useState<any | null>(null);
  const [resolutionReason, setResolutionReason] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorFeedback, setErrorFeedback] = useState<string | null>(null);
  const [privateRecommendations, setPrivateRecommendations] = useState<any[]>([]);
  const [recommendationPercentDrafts, setRecommendationPercentDrafts] = useState<Record<string, string>>({});
  const [recommendationReviewNotes, setRecommendationReviewNotes] = useState<Record<string, string>>({});
  const [reviewingRecommendationId, setReviewingRecommendationId] = useState<string | null>(null);
  const [recommendationQueueError, setRecommendationQueueError] = useState<string | null>(null);
  const [settlementEnabled, setSettlementEnabled] = useState(false);

  useEffect(() => {
    let active = true;
    fetch("/api/admin/support-admins/dispute-recommendations", { cache: "no-store" })
      .then(async (response) => {
        const result = await response.json().catch(() => null);
        if (!response.ok || result?.success !== true) return;
        if (active) {
          setPrivateRecommendations(result.recommendations || []);
          setSettlementEnabled(result.settlementEnabled === true);
          setRecommendationPercentDrafts(Object.fromEntries((result.recommendations || []).map((item: any) => [item.id, String(item.buyer_percent)])));
        }
      })
      .catch(() => { if (active) setRecommendationQueueError("Private recommendation queue could not be loaded."); });
    return () => { active = false; };
  }, []);

  const handleReviewRecommendation = async (recommendation: any, decision: "approve" | "reject" | "settle") => {
    const buyerPercent = Number(recommendationPercentDrafts[recommendation.id] ?? recommendation.buyer_percent);
    const reviewNote = String(recommendationReviewNotes[recommendation.id] || "").trim();
    if (reviewNote.length < 10 || reviewNote.length > 2000 ||
        (decision === "approve" && (!Number.isFinite(buyerPercent) || buyerPercent < 0 || buyerPercent > 100 || Math.abs(buyerPercent * 100 - Math.round(buyerPercent * 100)) > 1e-7))) {
      setRecommendationQueueError("Add a review note (10–2000 characters) and a valid buyer share (0–100, up to 2 decimals).");
      return;
    }
    setReviewingRecommendationId(recommendation.id);
    setRecommendationQueueError(null);
    try {
      const response = await fetch("/api/admin/support-admins/dispute-recommendations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          recommendationId: recommendation.id,
          decision,
          buyerPercent: decision === "approve" ? buyerPercent : undefined,
          reviewNote,
        }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || result?.success !== true) throw new Error(result?.error || "Recommendation review failed.");
      setPrivateRecommendations((current) => current.map((item) =>
        item.id === recommendation.id ? { ...item, ...result.recommendation } : item
      ));
      setRecommendationReviewNotes((current) => ({ ...current, [recommendation.id]: "" }));
    } catch (error: any) {
      setRecommendationQueueError(error?.message || "Recommendation review failed.");
    } finally {
      setReviewingRecommendationId(null);
    }
  };

  const filteredDisputes = useMemo(() => {
    return disputes.filter((d) => {
      const matchesStatus =
        statusFilter === "all" ? true : (d.status || "").toLowerCase() === statusFilter;

      if (!matchesStatus) return false;

      if (!searchQuery.trim()) return true;

      const q = searchQuery.toLowerCase().trim();
      const tradeId = (d.trade_id || "").toLowerCase();
      const disputeId = (d.id || "").toLowerCase();
      const reason = (d.reason || "").toLowerCase();
      const openedBy = (d.opened_by || "").toLowerCase();
      const buyerId = (d.trade?.buyer_id || "").toLowerCase();
      const sellerId = (d.trade?.seller_id || "").toLowerCase();

      return (
        tradeId.includes(q) ||
        disputeId.includes(q) ||
        reason.includes(q) ||
        openedBy.includes(q) ||
        buyerId.includes(q) ||
        sellerId.includes(q)
      );
    });
  }, [disputes, searchQuery, statusFilter]);

  const handleResolve = async (winnerId: string) => {
    if (!selectedDispute) return;
    if (!resolutionReason.trim()) {
      setErrorFeedback("Please enter a resolution reason for audit logging.");
      return;
    }

    setIsSubmitting(true);
    setErrorFeedback(null);
    try {
      await resolveDispute({
        disputeId: selectedDispute.id,
        tradeId: selectedDispute.trade_id,
        winnerId,
        resolutionReason,
      });

      setDisputes((prev) =>
        prev.map((d) =>
          d.id === selectedDispute.id
            ? { ...d, status: "resolved", winner_id: winnerId, resolution_reason: resolutionReason }
            : d
        )
      );
      setSelectedDispute(null);
      setResolutionReason("");
    } catch (err: any) {
      setErrorFeedback(err.message || "Failed to resolve dispute.");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      {privateRecommendations.length > 0 && (
        <section className="rounded-xl border border-purple-900/60 bg-slate-950 p-4 space-y-3">
          <div>
            <h2 className="text-sm font-bold text-purple-200">{<LocalizedText value={"Private Support Admin Recommendations"} />}</h2>
            <p className="text-[11px] text-slate-400">{<LocalizedText value={"Superadmin-only review queue. Recommendations are not shown to buyers or sellers. Approval records the final split but does not move escrow."} />}</p>
          </div>
          {recommendationQueueError && <p className="text-xs text-rose-300">{recommendationQueueError}</p>}
          <div className="space-y-3">
            {privateRecommendations.map((item) => (
              <div key={item.id} className="rounded-lg border border-slate-800 bg-slate-900/70 p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs text-slate-200 font-semibold">{<LocalizedText value={"Trade "} />}{item.trade_id}</div>
                  <Badge variant={item.status === "pending" ? "destructive" : item.status === "approved_pending_settlement" ? "secondary" : "outline"}>{translateText(item.status.replace(/_/g, " ").replace(/\b\w/g, (letter: string) => letter.toUpperCase()))}</Badge>
                </div>
                <p className="text-[11px] text-slate-400">{<LocalizedText value={"Dispute: "} />}{item.dispute_id} {<LocalizedText value={" · Support Admin: "} />}{item.support_admin_id}</p>
                <p className="text-xs text-slate-200 whitespace-pre-wrap">{item.reason}</p>
                <div className="grid grid-cols-2 gap-2">
                  <label className="text-[10px] text-slate-400">{<LocalizedText value={"Final buyer share (%)\r\n                    "} />}<input
                      type="number" min="0" max="100" step="0.01"
                      value={recommendationPercentDrafts[item.id] ?? String(item.buyer_percent)}
                      onChange={(event) => setRecommendationPercentDrafts((current) => ({ ...current, [item.id]: event.target.value }))}
                      disabled={item.status !== "pending"}
                      className="mt-1 w-full rounded-md bg-slate-950 border border-slate-700 px-2 py-1.5 text-xs text-white disabled:opacity-60"
                    />
                  </label>
                  <div className="text-[10px] text-slate-400">{<LocalizedText value={"Final seller share (%)\r\n                    "} />}<div className="mt-1 rounded-md bg-slate-950 border border-slate-700 px-2 py-2 text-xs text-white">
                      {Number.isFinite(Number(recommendationPercentDrafts[item.id] ?? item.buyer_percent))
                        ? (100 - Number(recommendationPercentDrafts[item.id] ?? item.buyer_percent)).toFixed(2)
                        : "—"}
                    </div>
                  </div>
                </div>
                {item.status === "pending" ? (
                  <>
                    <LocalizedTextarea
                      rows={2}
                      value={recommendationReviewNotes[item.id] || ""}
                      onChange={(event) => setRecommendationReviewNotes((current) => ({ ...current, [item.id]: event.target.value }))}
                      placeholder="Superadmin review note (10–2000 characters)"
                      className="w-full rounded-md bg-slate-950 border border-slate-700 px-2 py-2 text-xs text-white"
                    />
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" disabled={reviewingRecommendationId === item.id} onClick={() => handleReviewRecommendation(item, "approve")}>
                        {reviewingRecommendationId === item.id ? "Saving…" : "Approve Final Split"}
                      </Button>
                      <Button size="sm" variant="destructive" disabled={reviewingRecommendationId === item.id} onClick={() => handleReviewRecommendation(item, "reject")}>
                        {<LocalizedText value={"\r\n                        Reject Recommendation\r\n                      "} />}</Button>
                    </div>
                  </>
                ) : item.status === "approved_pending_settlement" ? (
                  <>
                    <p className="text-[10px] text-amber-200">{<LocalizedText value={"Final split approved. Settlement remains gated until isolated accounting and concurrency tests pass."} />}</p>
                    <LocalizedTextarea
                      rows={2}
                      value={recommendationReviewNotes[item.id] || ""}
                      onChange={(event) => setRecommendationReviewNotes((current) => ({ ...current, [item.id]: event.target.value }))}
                      placeholder="Superadmin settlement reason (10–2000 characters)"
                      className="w-full rounded-md bg-slate-950 border border-slate-700 px-2 py-2 text-xs text-white"
                    />
                    <Button
                      size="sm"
                      disabled={!settlementEnabled || reviewingRecommendationId === item.id || (recommendationReviewNotes[item.id] || "").trim().length < 10}
                      onClick={() => handleReviewRecommendation(item, "settle")}
                    >
                      {reviewingRecommendationId === item.id ? "Settling…" : "Settle Approved Split"}
                    </Button>
                    {!settlementEnabled && <p className="text-[10px] text-slate-500">{<LocalizedText value={"Settlement disabled: verified isolated accounting tests are still required."} />}</p>}
                  </>
                ) : (
                  <p className="text-[10px] text-slate-400">{<LocalizedText value={"Reviewed by "} />}{item.reviewed_by || "Superadmin"} · {item.review_note || "No review note"}</p>
                )}
              </div>
            ))}
          </div>
        </section>
      )}
            {/* Controls: Search & Filter Tabs */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 p-1 rounded-xl bg-slate-900 border border-slate-800">
          <button
            onClick={() => setStatusFilter("all")}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
              statusFilter === "all" ? "bg-slate-800 text-white" : "text-slate-400 hover:text-slate-200"
            }`}
          >
            {<LocalizedText value={"\r\n            All Disputes ("} />}{disputes.length})
          </button>
          <button
            onClick={() => setStatusFilter("open")}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
              statusFilter === "open"
                ? "bg-rose-500/20 text-rose-300 border border-rose-500/40"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            {<LocalizedText value={"\r\n            Open &amp; Active ("} />}{disputes.filter((d) => (d.status || "").toLowerCase() === "open").length})
          </button>
          <button
            onClick={() => setStatusFilter("resolved")}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
              statusFilter === "resolved"
                ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/40"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            {<LocalizedText value={"\r\n            Resolved ("} />}{disputes.filter((d) => (d.status || "").toLowerCase() === "resolved").length})
          </button>
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={translateText("Search by trade ID, claim, user...")}
            className="w-full pl-9 pr-3 py-2 bg-slate-900 border border-slate-800 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-amber-500"
          />
        </div>
      </div>

      {/* Disputes Table */}
      <div className="border border-slate-800 rounded-xl overflow-hidden bg-slate-950">
        <Table>
          <TableHeader className="bg-slate-900/80 border-b border-slate-800">
            <TableRow>
              <TableHead className="text-slate-400 text-xs">{<LocalizedText value={"Dispute / Trade ID"} />}</TableHead>
              <TableHead className="text-slate-400 text-xs">{<LocalizedText value={"Claim / Initiator"} />}</TableHead>
              <TableHead className="text-slate-400 text-xs">{<LocalizedText value={"Escrow Amount"} />}</TableHead>
              <TableHead className="text-slate-400 text-xs">{<LocalizedText value={"Dispute Status"} />}</TableHead>
              <TableHead className="text-slate-400 text-xs text-right">{<LocalizedText value={"Moderator Actions"} />}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody className="divide-y divide-slate-800/60">
            {filteredDisputes.length === 0 ? (
              <TableRow>
                <TableCell colSpan={5} className="text-center py-10 text-slate-500 text-xs">
                  {<LocalizedText value={"\r\n                  No dispute records found matching your filters.\r\n                "} />}</TableCell>
              </TableRow>
            ) : (
              filteredDisputes.map((dispute) => {
                const isDisputeOpen = (dispute.status || "").toLowerCase() === "open";
                const tId = dispute.trade_id || dispute.trade?.id;

                return (
                  <TableRow key={dispute.id} className="hover:bg-slate-900/40 transition-colors">
                    <TableCell>
                      <div className="font-mono text-xs font-bold text-white">{dispute.id}</div>
                      <div className="text-[11px] text-amber-400 font-mono">
                        {<LocalizedText value={"\r\n                        Trade: "} />}{dispute.trade_id}
                      </div>
                    </TableCell>
                    <TableCell>
                      <div className="font-medium text-xs text-slate-200">{dispute.reason || "Unspecified claim"}</div>
                      <div className="text-[10px] text-slate-400 font-mono">
                        {<LocalizedText value={"\r\n                        By: "} />}{dispute.opened_by || "Trader"}
                      </div>
                    </TableCell>
                    <TableCell className="font-mono text-xs">
                      <span className="font-bold text-emerald-400">
                        {dispute.trade?.amount || dispute.trade?.crypto_amount || "0.00"} {dispute.trade?.crypto_currency || "USDT"}
                      </span>
                      {dispute.trade?.fiat_amount && (
                        <div className="text-[10px] text-slate-400">
                          (${Number(dispute.trade?.fiat_amount).toLocaleString(appLocaleForFormatting)} {dispute.trade?.fiat_currency || "USD"})
                        </div>
                      )}
                    </TableCell>
                    <TableCell>
                      <span
                        className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase border ${
                          isDisputeOpen
                            ? "bg-rose-500/20 text-rose-300 border-rose-500/40 animate-pulse"
                            : "bg-slate-800 text-slate-400 border-slate-700"
                        }`}
                      >
                        {translateText((dispute.status || "open").replace(/_/g, " ").replace(/\b\w/g, (letter: string) => letter.toUpperCase()))}
                      </span>
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex items-center justify-end gap-2">
                        {tId && (
                          <Link
                            href={`/adminnarayan/disputes/${tId}`}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-purple-300 hover:text-white rounded-lg border border-purple-900/60 text-xs font-semibold transition-colors"
                          >
                            <MessageSquare className="w-3.5 h-3.5" />
                            {<LocalizedText value={"\r\n                            Moderator Room\r\n                          "} />}</Link>
                        )}
                        {isDisputeOpen && canResolveDisputes ? (
                          <Button
                            size="sm"
                            onClick={() => setSelectedDispute(dispute)}
                            className="bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold h-8"
                          >
                            {<LocalizedText value={"\r\n                            Resolve Dispute\r\n                          "} />}</Button>
                        ) : isDisputeOpen ? (
                          <span className="text-[11px] text-slate-500 font-mono">{<LocalizedText value={"Superadmin decision required"} />}</span>
                        ) : (
                          <span className="text-[11px] text-slate-500 font-mono">{<LocalizedText value={"Resolved"} />}</span>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </div>

      {/* Resolution Dialog Modal */}
      {selectedDispute && (
        <Dialog open={!!selectedDispute} onOpenChange={() => setSelectedDispute(null)}>
          <DialogContent className="max-w-lg bg-slate-900 border border-slate-700 text-white">
            <DialogHeader>
              <DialogTitle className="text-lg font-bold flex items-center gap-2">
                <Scale className="w-5 h-5 text-amber-400" /> {<LocalizedText value={" Resolve Trade Dispute\r\n              "} />}</DialogTitle>
              <DialogDescription className="text-slate-400 text-xs">
                {<LocalizedText value={"\r\n                Decide outcome for Trade "} />}<span className="font-mono text-amber-300">{selectedDispute.trade_id}</span>.
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-4 py-2 text-xs">
              <div className="p-3 bg-slate-950 border border-slate-800 rounded-xl font-mono space-y-1 text-slate-300">
                <p><strong>{<LocalizedText value={"Buyer ID:"} />}</strong> {selectedDispute.trade?.buyer_id}</p>
                <p><strong>{<LocalizedText value={"Seller ID:"} />}</strong> {selectedDispute.trade?.seller_id}</p>
                <p><strong>{<LocalizedText value={"Escrow Amount:"} />}</strong> {selectedDispute.trade?.amount} {selectedDispute.trade?.crypto_currency}</p>
              </div>

              {errorFeedback && (
                <div className="p-2.5 rounded-lg bg-rose-950/60 border border-rose-800 text-rose-300 text-xs">
                  {errorFeedback}
                </div>
              )}

              <div className="space-y-1.5">
                <label className="font-semibold text-slate-300 block">{<LocalizedText value={"Resolution Reason / Audit Justification:"} />}</label>
                <Textarea
                  placeholder={translateText("Provide detailed justification (e.g. 'Buyer provided validated proof of bank transfer receipt').")}
                  value={resolutionReason}
                  onChange={(e) => setResolutionReason(e.target.value)}
                  className="bg-slate-950 border-slate-800 text-white text-xs focus:border-amber-500"
                />
              </div>
            </div>

            <DialogFooter className="flex-col sm:flex-row gap-2 pt-2">
              <Button
                variant="outline"
                disabled={isSubmitting}
                onClick={() => handleResolve(selectedDispute.trade?.buyer_id)}
                className="bg-blue-600/90 hover:bg-blue-500 text-white text-xs font-semibold"
              >
                {<LocalizedText value={"\r\n                Award Escrow to Buyer\r\n              "} />}</Button>
              <Button
                variant="destructive"
                disabled={isSubmitting}
                onClick={() => handleResolve(selectedDispute.trade?.seller_id)}
                className="bg-rose-600/90 hover:bg-rose-500 text-white text-xs font-semibold"
              >
                {<LocalizedText value={"\r\n                Award Escrow to Seller\r\n              "} />}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
