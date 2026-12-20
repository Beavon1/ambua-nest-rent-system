"use client";

import React, { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Loader2, PenLine } from "lucide-react";
import { SignatureVaultPanel } from "./SignatureVaultPanel";
import { ESignWorkspace } from "./ESignWorkspace";

/**
 * Settings → Signatures console: the agency vault, every landlord's vault, the
 * agreements register and the Stage-3 landlord sign-off on approved receipts.
 */

interface PaymentRow {
  id: string;
  tenantName?: string;
  plotName?: string;
  amount: number;
  mpesaCode: string;
  approvalStatus: string;
  approvedAt?: string;
  landlordSignedAt?: string;
  paymentDate: string;
  tenantId: string;
}

const cardClass =
  "rounded-xl border border-slate-200 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]";

export function SignatureConsole({
  actorRole,
  onToast,
}: {
  actorRole: string;
  onToast?: (type: "success" | "error" | "info", text: string) => void;
}) {
  const isOwner = actorRole === "agency_owner";
  const [landlordNames, setLandlordNames] = useState<string[]>([]);
  const [selectedLandlord, setSelectedLandlord] = useState("");
  const [payments, setPayments] = useState<PaymentRow[]>([]);
  const [busy, setBusy] = useState("");
  const [loadingPayments, setLoadingPayments] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadLandlords = useCallback(async () => {
    try {
      const res = await fetch("/api/signatures", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as { landlordNames?: string[] };
      const names = data.landlordNames ?? [];
      setLandlordNames(names);
      setSelectedLandlord((prev) => prev || names[0] || "");
    } catch {
      // Non-fatal: the vault panels load on their own.
    }
  }, []);

  const loadPayments = useCallback(async () => {
    setLoadingPayments(true);
    try {
      const res = await fetch("/api/payments", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as { payments?: PaymentRow[] };
      setPayments((data.payments ?? []).slice(0, 12));
    } finally {
      setLoadingPayments(false);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadLandlords();
      void loadPayments();
    }, 0);
    return () => clearTimeout(timer);
  }, [loadLandlords, loadPayments]);

  const signAsLandlord = async (paymentId: string) => {
    setBusy(paymentId);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/payments/${encodeURIComponent(paymentId)}/landlord-sign`, {
        method: "POST",
      });
      const data = (await res.json()) as { error?: string; signedAt?: string };
      if (!res.ok) throw new Error(data.error || "Failed to record the landlord sign-off");
      setNotice("Landlord signature added to the approved receipt.");
      onToast?.("success", "Landlord signature added to the receipt.");
      await loadPayments();
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to record the landlord sign-off";
      setError(message);
      onToast?.("error", message);
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="space-y-4">
      <SignatureVaultPanel
        mode="agency"
        canEdit={isOwner}
        onToast={onToast}
        defaultTitle="Authorized Managing Agent"
      />

      <div className="space-y-2">
        <div className={`${cardClass} flex flex-wrap items-center gap-2`}>
          <label className="text-[10px] font-bold uppercase tracking-wide text-slate-500">
            Landlord signature
          </label>
          <select
            value={selectedLandlord}
            onChange={(event) => setSelectedLandlord(event.target.value)}
            className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-[12px] outline-none focus:border-emerald-500"
          >
            <option value="">Choose a landlord…</option>
            {landlordNames.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
          <span className="text-[10px] text-slate-500">
            Landlords can also save this themselves in the landlord portal.
          </span>
        </div>
        {selectedLandlord && (
          <SignatureVaultPanel
            key={selectedLandlord}
            mode="landlord"
            landlordName={selectedLandlord}
            landlordOptions={landlordNames}
            canEdit={isOwner}
            defaultTitle="Landlord"
            defaultEntityName={selectedLandlord.toUpperCase()}
            onToast={onToast}
          />
        )}
      </div>

      <ESignWorkspace onToast={onToast} />

      {/* Stage-3 landlord sign-off on approved receipts */}
      <section className={cardClass}>
        <div className="mb-2 flex items-center gap-2">
          <PenLine className="h-4 w-4 text-emerald-700" />
          <div>
            <h2 className="text-sm font-extrabold text-slate-900">Landlord receipt sign-off</h2>
            <p className="text-[11px] text-slate-500">
              Adds the landlord&apos;s own signature and stamp to an approved receipt once they have
              saved one.
            </p>
          </div>
        </div>

        {error && (
          <p className="mb-2 flex items-center gap-1.5 rounded-lg bg-rose-50 px-2.5 py-2 text-[11px] font-semibold text-rose-800">
            <AlertTriangle className="h-3.5 w-3.5" /> {error}
          </p>
        )}
        {notice && (
          <p className="mb-2 flex items-center gap-1.5 rounded-lg bg-emerald-50 px-2.5 py-2 text-[11px] font-semibold text-emerald-800">
            <CheckCircle2 className="h-3.5 w-3.5" /> {notice}
          </p>
        )}

        {loadingPayments ? (
          <p className="flex items-center gap-2 text-[11px] text-slate-500">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading receipts…
          </p>
        ) : payments.length === 0 ? (
          <p className="text-[11px] text-slate-500">No receipts yet.</p>
        ) : (
          <ul className="space-y-1.5">
            {payments.map((payment) => (
              <li
                key={payment.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 px-2.5 py-1.5 text-[11px]"
              >
                <span className="text-slate-700">
                  <strong className="font-numeric">{payment.mpesaCode || payment.id.slice(0, 10)}</strong>{" "}
                  · {payment.tenantName ?? "Tenant"} · KES{" "}
                  {Math.round(Number(payment.amount) || 0).toLocaleString("en-KE")}
                  {payment.approvalStatus === "approved" ? (
                    <span className="ml-1 rounded bg-emerald-100 px-1.5 py-0.5 text-[9px] font-bold text-emerald-800">
                      approved
                    </span>
                  ) : (
                    <span className="ml-1 rounded bg-amber-100 px-1.5 py-0.5 text-[9px] font-bold text-amber-900">
                      provisional
                    </span>
                  )}
                </span>
                {payment.landlordSignedAt ? (
                  <span className="text-[10px] font-bold text-emerald-700">Landlord signed</span>
                ) : (
                  <button
                    type="button"
                    onClick={() => void signAsLandlord(payment.id)}
                    disabled={payment.approvalStatus !== "approved" || busy === payment.id}
                    className="rounded-lg border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-800 disabled:opacity-40"
                  >
                    {busy === payment.id ? "Signing…" : "Landlord sign-off"}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
