"use client";

/**
 * Admin "Reviews" and "Blacklist" tabs for /marketplace/admin.
 *
 * Reviews: hide / unhide hunter reviews; held reviews show why they are held.
 * Blacklist: promote PENDING_REVIEW → ACTIVE (hard block), DISPUTED, or CLEARED.
 * Payment-dispute wording (e.g. M-Pesa Till 9597373) is highlighted so it is
 * read before a decision.
 */
import React, { useCallback, useEffect, useState } from "react";
import { api, apiErrorDetail, card, Pill, primaryButton, quietButton, type ApiErrorDetail } from "@/components/ui-kit";
import { BLACKLIST_REASON_LABELS, type BlacklistReason } from "@/lib/marketplace/trust";

interface ReviewRow {
  id: string;
  scoutName: string;
  scoutAgency: string;
  reviewerName: string;
  contactRef: string;
  phoneRef: string;
  rating: number;
  comment: string;
  paymentDisputeWording: boolean;
  verifiedMatch: boolean;
  status: "APPROVED" | "HIDDEN";
  holdReason: string;
  createdAt: string;
}

interface BlacklistRow {
  id: string;
  phone: string;
  phoneRef: string;
  reason: BlacklistReason;
  notes: string;
  incidentRef: string;
  status: "PENDING_REVIEW" | "ACTIVE" | "DISPUTED" | "CLEARED";
  reporterName: string;
  reporterAgency: string;
  createdAt: string;
  resolvedAt: string | null;
}

const HOLD_LABELS: Record<string, string> = {
  reviewer_blacklisted: "Reviewer is on the client blacklist",
  unmatched_reference: "Reference did not match an enquiry",
  payment_dispute: "Mentions a payment dispute (check the M-Pesa record)",
  repeat_low_star: "Repeated low rating from this phone",
  admin_hidden: "Hidden by admin",
};

function fmt(value: string | Date | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString("en-KE", { dateStyle: "medium", timeStyle: "short" });
}

export function ReviewsModeration({ onChanged }: { onChanged?: () => void }) {
  const [status, setStatus] = useState<"HIDDEN" | "APPROVED" | "all">("HIDDEN");
  const [rows, setRows] = useState<ReviewRow[] | null>(null);
  const [error, setError] = useState<ApiErrorDetail | null>(null);
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    try {
      const data = await api<{ reviews: ReviewRow[] }>(`/api/marketplace/admin/reviews?status=${status}`);
      setRows(data.reviews);
      setError(null);
    } catch (err) {
      setError(apiErrorDetail(err));
    }
  }, [status]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- load when the filter changes
    void load();
  }, [load]);

  const toggle = async (row: ReviewRow) => {
    const next = row.status === "APPROVED" ? "HIDDEN" : "APPROVED";
    setBusy(row.id);
    setNotice("");
    try {
      const result = await api<{ rating: { ratingAvg: number; reviewCount: number } }>(`/api/marketplace/admin/reviews/${row.id}`, {
        method: "PATCH",
        body: JSON.stringify({ status: next }),
      });
      setNotice(`${row.scoutName} now ${result.rating.ratingAvg.toFixed(1)}★ from ${result.rating.reviewCount} review${result.rating.reviewCount === 1 ? "" : "s"}.`);
      await load();
      onChanged?.();
    } catch (err) {
      setError(apiErrorDetail(err));
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        {(["HIDDEN", "APPROVED", "all"] as const).map((key) => (
          <button key={key} type="button" onClick={() => setStatus(key)} className={`rounded-full px-3 py-1.5 text-xs font-bold ${status === key ? "bg-forest text-white" : "border border-hairline-strong bg-white text-slate-700"}`}>
            {key === "HIDDEN" ? "Held / hidden" : key === "APPROVED" ? "Published" : "All"}
          </button>
        ))}
      </div>
      {notice ? <p role="status" className="rounded-xl bg-emerald-50 p-3 text-sm font-semibold text-emerald-800">{notice}</p> : null}
      {error ? <p className="rounded-xl bg-rose-50 p-3 text-sm font-semibold text-rose-700">{error.message}</p> : null}
      {rows === null && !error ? <p className="text-sm text-slate-500">Loading reviews…</p> : null}
      {rows && !rows.length ? <p className={`${card} text-sm text-slate-500`}>No reviews in this view.</p> : null}
      {(rows ?? []).map((row) => (
        <div key={row.id} className={`${card} space-y-2`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-extrabold text-slate-900">
              {row.scoutName} <span className="font-normal text-slate-500">· {row.scoutAgency}</span>
            </p>
            <Pill tone={row.status === "APPROVED" ? "good" : "warn"}>{row.status === "APPROVED" ? "Published" : "Hidden"}</Pill>
          </div>
          <p className="text-xs text-slate-600">
            <span className="font-bold">{row.rating}★</span> by {row.reviewerName} · ref {row.contactRef} · phone #{row.phoneRef} · {fmt(row.createdAt)}
            {row.verifiedMatch ? " · matched enquiry" : " · no enquiry match"}
          </p>
          {row.comment ? <p className="whitespace-pre-line rounded-lg bg-slate-50 p-2 text-sm text-slate-800">{row.comment}</p> : null}
          {row.paymentDisputeWording ? (
            <p className="rounded-lg bg-amber-50 p-2 text-xs font-semibold text-amber-900">Payment-dispute wording. Check the M-Pesa record (Till 9597373) before publishing.</p>
          ) : null}
          {row.holdReason ? <p className="text-xs font-semibold text-rose-700">Held: {HOLD_LABELS[row.holdReason] ?? row.holdReason}</p> : null}
          <div>
            <button type="button" disabled={busy === row.id} onClick={() => void toggle(row)} className={row.status === "APPROVED" ? quietButton : primaryButton}>
              {busy === row.id ? "Saving…" : row.status === "APPROVED" ? "Hide review" : "Publish review"}
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

const BLACKLIST_FILTERS = ["PENDING_REVIEW", "ACTIVE", "DISPUTED", "CLEARED", "all"] as const;

export function BlacklistQueue() {
  const [filter, setFilter] = useState<(typeof BLACKLIST_FILTERS)[number]>("PENDING_REVIEW");
  const [rows, setRows] = useState<BlacklistRow[] | null>(null);
  const [error, setError] = useState<ApiErrorDetail | null>(null);
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    try {
      const data = await api<{ flags: BlacklistRow[] }>(`/api/marketplace/admin/blacklist?status=${filter}`);
      setRows(data.flags);
      setError(null);
    } catch (err) {
      setError(apiErrorDetail(err));
    }
  }, [filter]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- load when the filter changes
    void load();
  }, [load]);

  const act = async (row: BlacklistRow, action: "activate" | "dispute" | "clear") => {
    const labels = {
      activate: "Activate this client flag? An active flag blocks this client from bookings and house-request unlocks.",
      dispute: "Mark as disputed? The warning stays visible but is contested.",
      clear: "Clear this flag? It will be removed from warnings and blocks.",
    } as const;
    if (!window.confirm(labels[action])) return;
    const note = action === "clear" || action === "activate" ? window.prompt("Note for the audit trail (optional):") ?? "" : "";
    setBusy(row.id);
    setNotice("");
    try {
      await api(`/api/marketplace/admin/blacklist/${row.id}`, { method: "PATCH", body: JSON.stringify({ action, note }) });
      setNotice(`Flag ${row.id} updated.`);
      await load();
    } catch (err) {
      setError(apiErrorDetail(err));
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="space-y-3">
      <p className="text-xs text-slate-600">
        Scout flags start as <b>Pending review</b> (amber warning, no block). Only you can promote a flag to <b>Active</b> (hard block), mark it <b>Disputed</b>, or <b>Clear</b> it.
      </p>
      <div className="flex flex-wrap gap-2">
        {BLACKLIST_FILTERS.map((key) => (
          <button key={key} type="button" onClick={() => setFilter(key)} className={`rounded-full px-3 py-1.5 text-xs font-bold ${filter === key ? "bg-forest text-white" : "border border-hairline-strong bg-white text-slate-700"}`}>
            {key === "all" ? "All" : key === "PENDING_REVIEW" ? "Pending review" : key === "ACTIVE" ? "Active" : key === "DISPUTED" ? "Disputed" : "Cleared"}
          </button>
        ))}
      </div>
      {notice ? <p role="status" className="rounded-xl bg-emerald-50 p-3 text-sm font-semibold text-emerald-800">{notice}</p> : null}
      {error ? <p className="rounded-xl bg-rose-50 p-3 text-sm font-semibold text-rose-700">{error.message}</p> : null}
      {rows === null && !error ? <p className="text-sm text-slate-500">Loading flags…</p> : null}
      {rows && !rows.length ? <p className={`${card} text-sm text-slate-500`}>No flags in this view.</p> : null}
      {(rows ?? []).map((row) => (
        <div key={row.id} className={`${card} space-y-2`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-numeric text-sm font-extrabold text-slate-900">{row.phone}</p>
            <Pill tone={row.status === "ACTIVE" ? "bad" : row.status === "PENDING_REVIEW" || row.status === "DISPUTED" ? "warn" : "good"}>
              {row.status === "PENDING_REVIEW" ? "Pending review" : row.status === "ACTIVE" ? "Active" : row.status === "DISPUTED" ? "Disputed" : "Cleared"}
            </Pill>
          </div>
          <p className="text-xs text-slate-600">
            {BLACKLIST_REASON_LABELS[row.reason] ?? row.reason} · incident {row.incidentRef || "—"} · reported by {row.reporterName || "scout"}{row.reporterAgency ? ` (${row.reporterAgency})` : ""} · {fmt(row.createdAt)}
          </p>
          {row.notes ? (
            <p className={`whitespace-pre-line rounded-lg p-2 text-sm ${/till|9597373|mpesa|m-pesa|dispute|refund|paid/i.test(row.notes) ? "bg-amber-50 text-amber-900" : "bg-slate-50 text-slate-800"}`}>
              {row.notes}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {row.status === "PENDING_REVIEW" || row.status === "DISPUTED" ? (
              <button type="button" disabled={busy === row.id} onClick={() => void act(row, "activate")} className={primaryButton}>Activate (block)</button>
            ) : null}
            {row.status === "PENDING_REVIEW" || row.status === "ACTIVE" ? (
              <button type="button" disabled={busy === row.id} onClick={() => void act(row, "dispute")} className={quietButton}>Mark disputed</button>
            ) : null}
            {row.status !== "CLEARED" ? (
              <button type="button" disabled={busy === row.id} onClick={() => void act(row, "clear")} className={quietButton}>Clear</button>
            ) : null}
          </div>
        </div>
      ))}
    </div>
  );
}
