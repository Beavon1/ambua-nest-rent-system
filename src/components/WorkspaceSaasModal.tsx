"use client";

import React, { useState } from "react";
import { X, Sparkles, Building2, CheckCircle2, AlertCircle } from "lucide-react";

interface WorkspaceSaasModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: (newAgencyId: string, agencyName: string) => Promise<void>;
}

export function WorkspaceSaasModal({
  open,
  onClose,
  onCreated,
}: WorkspaceSaasModalProps) {
  const [name, setName] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [ownerName, setOwnerName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [address, setAddress] = useState("");
  const [paybillNumber, setPaybillNumber] = useState("");
  const [defaultCommissionRate, setDefaultCommissionRate] = useState("5");
  const [firstPlotName, setFirstPlotName] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!name.trim() || !ownerName.trim()) {
      setError("Agency name and manager/owner name are required.");
      return;
    }

    setSaving(true);
    try {
      const res = await fetch("/api/workspaces", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          displayName: displayName.trim() || name.trim(),
          ownerName: ownerName.trim(),
          phone: phone.trim(),
          email: email.trim(),
          address: address.trim(),
          paybillNumber: paybillNumber.trim(),
          defaultCommissionRate: Number(defaultCommissionRate),
          firstPlotName: firstPlotName.trim(),
          firstLandlordName: ownerName.trim(),
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Could not create workspace.");
      await onCreated(json.workspace.id, json.workspace.name);
      setName("");
      setDisplayName("");
      setOwnerName("");
      setPhone("");
      setEmail("");
      setFirstPlotName("");
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to launch workspace");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/60 p-0 backdrop-blur-[2px] sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="max-h-[94vh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-white shadow-2xl sm:rounded-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-forest text-white">
              <Sparkles className="h-5 w-5 text-amber-300" />
            </div>
            <div>
              <h2 className="text-base font-extrabold text-slate-900">
                Launch White-Label Agency Workspace
              </h2>
              <p className="text-xs text-slate-500">
                30-Day Free Trial · Then KES 1,000/month Base Plan
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-2 text-slate-400 hover:bg-slate-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-6">
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3.5 text-xs text-emerald-950">
            <p className="font-bold">
              Multi-Tenant SaaS Onboarding — 30 Days Free!
            </p>
            <p className="mt-1 leading-relaxed text-emerald-900/90">
              Other real estate agencies & landlords get their own isolated
              workspace with custom logo, official stamp, plots, M-Pesa ledger,
              and receipts. Lower-tier plan (KES 1,000/mo) includes the{" "}
              <strong>&ldquo;Powered by Ambua Nest Realty&rdquo;</strong>{" "}
              signature.
            </p>
          </div>

          {error && (
            <div className="flex items-center gap-2 rounded-xl bg-red-50 p-3 text-xs font-semibold text-red-700">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Agency / Landlord Brand Name
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Rift Valley Homes Ltd"
                className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-xs font-semibold"
                required
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Display Tagline (Optional)
              </label>
              <input
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="e.g. Nakuru Property Managers"
                className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-xs"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Manager / Owner Full Name
              </label>
              <input
                type="text"
                value={ownerName}
                onChange={(e) => setOwnerName(e.target.value)}
                placeholder="e.g. John Kamau"
                className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-xs font-semibold"
                required
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Phone Number
              </label>
              <input
                type="text"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+254 7XX XXX XXX"
                className="font-numeric w-full rounded-xl border border-slate-300 px-3.5 py-2 text-xs"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                M-Pesa Paybill
              </label>
              <input
                type="text"
                value={paybillNumber}
                onChange={(e) => setPaybillNumber(e.target.value)}
                className="font-numeric w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Commission (%)
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                max="100"
                required
                value={defaultCommissionRate}
                onChange={(e) => setDefaultCommissionRate(e.target.value)}
                className="font-numeric w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Town / City
              </label>
              <input
                type="text"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              First Plot / Property Name (Optional)
            </label>
            <div className="relative">
              <Building2 className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={firstPlotName}
                onChange={(e) => setFirstPlotName(e.target.value)}
                placeholder="e.g. Kapsoya Court Apartments"
                className="w-full rounded-xl border border-slate-300 py-2 pr-3 pl-8 text-xs"
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-slate-100 pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-600"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-xl bg-forest px-5 py-2.5 text-xs font-bold text-white hover:bg-collected disabled:opacity-60"
            >
              <CheckCircle2 className="h-4 w-4" />
              {saving ? "Creating Workspace…" : "Start 30-Day Free Trial"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
