"use client";

import React, { useEffect, useState } from "react";
import {
  FileEdit,
  Sparkles,
  Copy,
  Check,
  Printer,
  Send,
  Mail,
  Save,
  Trash2,
  Building2,
  CheckCircle2,
  Clock,
} from "lucide-react";
import type {
  Agency,
  ManagementLetterItem,
  PlotSummary,
} from "@/lib/types";
import { buildManagementRequestLetter } from "@/lib/management-letter";
import { commissionLabel, type PlotTerms } from "@/lib/plot-terms";

/** Empty while the plot pays a flat fee. */
const rateText = (terms: PlotTerms) => (terms.commissionType === "flat" ? "" : String(terms.commissionRate));
import {
  buildWhatsAppLink,
  formatShortDate,
  getTodayISO,
} from "@/lib/format";
import { BrandLogo } from "./BrandLogo";
import { OfficialStamp } from "./OfficialStamp";
import { ComplianceFooter } from "./ComplianceFooter";
import { agencyLogoSrc, brandInitials } from "@/lib/brand-mark";
import { AgentSignature } from "./AgentSignature";

interface ManagementLetterSectionProps {
  agency: Agency;
  plots: PlotSummary[];
  letters: ManagementLetterItem[];
  onRefresh: () => Promise<void>;
  onToast: (type: "success" | "error" | "info", text: string) => void;
}

export function ManagementLetterSection({
  agency,
  plots,
  letters,
  onRefresh,
  onToast,
}: ManagementLetterSectionProps) {
  const firstPlot = plots[0];

  const makeInitialLetter = (plot?: PlotSummary) =>
    buildManagementRequestLetter({
      agencyName: agency.name,
      agencyDisplayName: agency.displayName,
      agencyPhone: agency.phone,
      agencySecondaryPhone: agency.secondaryPhone,
      agencyEmail: agency.email,
      agencyAddress: agency.address,
      paybillNumber: agency.paybillNumber,
      landlordName: plot?.landlordName || "Benedict Nyatangi",
      landlordPhone: plot?.landlordPhone || "+254 722 810 430",
      propertyName: plot?.name || "New Rental Property",
      propertyLocation: plot?.location || "Eldoret, Kenya",
      unitCount: plot?.totalUnits || 12,
      terms: plot?.terms ?? agency.terms,
    });

  const initialDraft = makeInitialLetter(firstPlot);

  const [editingLetterId, setEditingLetterId] = useState<string | null>(null);
  const [selectedPlotId, setSelectedPlotId] = useState<string>(
    firstPlot?.id ?? "__custom__"
  );
  const [landlordName, setLandlordName] = useState(
    firstPlot?.landlordName || "Benedict Nyatangi"
  );
  const [landlordPhone, setLandlordPhone] = useState(
    firstPlot?.landlordPhone || "+254 722 810 430"
  );
  const [landlordEmail, setLandlordEmail] = useState("");
  const [propertyName, setPropertyName] = useState(
    firstPlot?.name || "New Rental Property"
  );
  const [propertyLocation, setPropertyLocation] = useState(
    firstPlot?.location || "Eldoret, Kenya"
  );
  const [unitCount, setUnitCount] = useState(
    String(firstPlot?.totalUnits || 12)
  );
  const [commissionRate, setCommissionRate] = useState(
    rateText(firstPlot?.terms ?? agency.terms)
  );
  const [customTerms, setCustomTerms] = useState("");
  const [letterSubject, setLetterSubject] = useState(initialDraft.subject);
  const [letterBody, setLetterBody] = useState(initialDraft.body);

  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const [printPreviewOpen, setPrintPreviewOpen] = useState(false);

  useEffect(() => {
    const cleanup = () => document.body.classList.remove("printing-document");
    window.addEventListener("afterprint", cleanup);
    return () => {
      cleanup();
      window.removeEventListener("afterprint", cleanup);
    };
  }, []);

  /** The plot's own terms, with the percentage typed here when there is one. */
  const termsFor = (plotId: string, rate: string): PlotTerms => {
    const base = plots.find((p) => p.id === plotId)?.terms ?? agency.terms;
    return rate.trim() === ""
      ? base
      : { ...base, commissionType: "percent", commissionRate: Number(rate), commissionFlat: 0 };
  };
  const regenerateLetter = (overrides?: {
    lName?: string;
    lPhone?: string;
    lEmail?: string;
    pName?: string;
    pLoc?: string;
    units?: number;
    rate?: string;
    plotId?: string;
    terms?: string;
  }) => {
    const next = buildManagementRequestLetter({
      agencyName: agency.name,
      agencyDisplayName: agency.displayName,
      agencyPhone: agency.phone,
      agencySecondaryPhone: agency.secondaryPhone,
      agencyEmail: agency.email,
      agencyAddress: agency.address,
      paybillNumber: agency.paybillNumber,
      landlordName: overrides?.lName ?? landlordName,
      landlordPhone: overrides?.lPhone ?? landlordPhone,
      landlordEmail: overrides?.lEmail ?? landlordEmail,
      propertyName: overrides?.pName ?? propertyName,
      propertyLocation: overrides?.pLoc ?? propertyLocation,
      unitCount: overrides?.units ?? (Number(unitCount) || 0),
      terms: termsFor(overrides?.plotId ?? selectedPlotId, overrides?.rate ?? commissionRate),
      customTerms: overrides?.terms ?? customTerms,
    });
    setLetterSubject(next.subject);
    setLetterBody(next.body);
  };

  const handleSelectPlotPreset = (nextPlotId: string) => {
    setSelectedPlotId(nextPlotId);
    setEditingLetterId(null);
    if (nextPlotId === "__custom__") {
      setLandlordName("");
      setLandlordPhone("");
      setLandlordEmail("");
      setPropertyName("");
      setPropertyLocation("Eldoret, Kenya");
      setUnitCount("10");
      setCommissionRate(rateText(agency.terms));
      setCustomTerms("");
      regenerateLetter({
        lName: "Prospective Landlord",
        lPhone: "",
        lEmail: "",
        pName: "Rental Property",
        pLoc: "Eldoret, Kenya",
        units: 10,
        rate: rateText(agency.terms),
        plotId: nextPlotId,
        terms: "",
      });
      return;
    }

    const plot = plots.find((p) => p.id === nextPlotId);
    if (plot) {
      setLandlordName(plot.landlordName);
      setLandlordPhone(plot.landlordPhone);
      setPropertyName(plot.name);
      setPropertyLocation(plot.location);
      setUnitCount(String(plot.totalUnits || plot.activeTenants || 10));
      setCommissionRate(rateText(plot.terms));
      regenerateLetter({
        lName: plot.landlordName,
        lPhone: plot.landlordPhone,
        pName: plot.name,
        pLoc: plot.location,
        units: plot.totalUnits || plot.activeTenants || 10,
        rate: rateText(plot.terms),
        plotId: nextPlotId,
      });
    }
  };

  const handleLoadSavedLetter = (letter: ManagementLetterItem) => {
    setEditingLetterId(letter.id);
    setSelectedPlotId(letter.plotId || "__custom__");
    setLandlordName(letter.landlordName);
    setLandlordPhone(letter.landlordPhone);
    setLandlordEmail(letter.landlordEmail);
    setPropertyName(letter.propertyName);
    setPropertyLocation(letter.propertyLocation);
    setUnitCount(String(letter.unitCount));
    setCommissionRate(String(letter.commissionRate));
    setCustomTerms(letter.customTerms);
    setLetterSubject(letter.letterSubject);
    setLetterBody(letter.letterBody);
    onToast("info", `Loaded saved letter for ${letter.landlordName}.`);
  };

  const handleSaveLetter = async (
    statusOverride?: "draft" | "sent" | "accepted",
    channelOverride?: string
  ) => {
    if (!landlordName.trim() || !propertyName.trim()) {
      onToast("error", "Landlord name and property/plot name are required.");
      return null;
    }
    setSaving(true);
    try {
      const payload = {
        agencyId: agency.id,
        plotId: selectedPlotId === "__custom__" ? "" : selectedPlotId,
        landlordName: landlordName.trim(),
        landlordPhone: landlordPhone.trim(),
        landlordEmail: landlordEmail.trim(),
        propertyName: propertyName.trim(),
        propertyLocation: propertyLocation.trim(),
        unitCount: Math.max(0, Math.round(Number(unitCount) || 0)),
        commissionRate: Number(commissionRate) || 0,
        customTerms: customTerms.trim(),
        letterSubject: letterSubject.trim(),
        letterBody: letterBody.trim(),
        status: statusOverride ?? "draft",
        sentChannel: channelOverride ?? "",
      };

      const res = await fetch(
        editingLetterId
          ? `/api/management-letters/${encodeURIComponent(editingLetterId)}`
          : "/api/management-letters",
        {
          method: editingLetterId ? "PATCH" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }
      );
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Could not save letter.");
      setEditingLetterId(json.letter?.id ?? editingLetterId);
      onToast(
        "success",
        statusOverride === "sent"
          ? `Management letter saved & logged as Sent via ${channelOverride}!`
          : "Property Management Request Letter saved."
      );
      await onRefresh();
      return json.letter as ManagementLetterItem;
    } catch (err) {
      onToast("error", err instanceof Error ? err.message : "Save failed.");
      return null;
    } finally {
      setSaving(false);
    }
  };

  const handleCopyLetter = async () => {
    try {
      await navigator.clipboard.writeText(letterBody);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
      onToast("info", "Management request letter copied to clipboard.");
    } catch {
      // ignore
    }
  };

  const handleShareWhatsApp = async () => {
    const url = buildWhatsAppLink(landlordPhone, letterBody);
    window.open(url, "_blank", "noopener,noreferrer");
    await handleSaveLetter("sent", "whatsapp");
  };

  const handleShareEmail = async () => {
    const mailto = `mailto:${encodeURIComponent(
      landlordEmail.trim()
    )}?subject=${encodeURIComponent(letterSubject)}&body=${encodeURIComponent(
      letterBody
    )}`;
    window.location.href = mailto;
    await handleSaveLetter("sent", "email");
  };

  const handleDeleteLetter = async (id: string) => {
    if (!window.confirm("Delete this saved management request letter?")) return;
    const res = await fetch(
      `/api/management-letters/${encodeURIComponent(id)}`,
      { method: "DELETE" }
    );
    if (res.ok) {
      if (editingLetterId === id) setEditingLetterId(null);
      onToast("success", "Saved letter deleted.");
      await onRefresh();
    }
  };

  const triggerPrintLetter = () => {
    setPrintPreviewOpen(true);
    setTimeout(() => {
      document.body.classList.add("printing-document");
      window.print();
      setTimeout(
        () => document.body.classList.remove("printing-document"),
        500
      );
    }, 120);
  };

  const logoSrc = agencyLogoSrc(agency.logoUrl);

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="no-print rounded-2xl border border-emerald-900/15 bg-gradient-to-r from-forest via-accent to-collected p-5 text-white shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1 text-[11px] font-bold uppercase">
              <FileEdit className="h-3.5 w-3.5 text-amber-300" />
              Formal Proposal & Mandate Generator
            </span>
            <h2 className="mt-2 text-xl font-extrabold tracking-tight">
              Property Management Request Letter
            </h2>
            <p className="mt-0.5 text-xs text-emerald-100/90">
              Auto-fill, customize, print/save as PDF with your Logo, Stamp &
              Agent Signature, or send directly to landlords via WhatsApp or
              Email.
            </p>
          </div>
          <button
            type="button"
            onClick={triggerPrintLetter}
            className="inline-flex items-center gap-2 rounded-xl bg-white px-4 py-2.5 text-xs font-extrabold text-emerald-950 shadow-xs transition hover:bg-emerald-50"
          >
            <Printer className="h-4 w-4" />
            Print / Save PDF Letter
          </button>
        </div>
      </div>

      {/* Editor + Branded Preview Grid */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        {/* Left: Structured Auto-Fill Form */}
        <div className="no-print space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs xl:col-span-6">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
            <h3 className="text-sm font-bold text-slate-900">
              1. Landlord, Property & Proposed Terms
            </h3>
            <button
              type="button"
              onClick={() => regenerateLetter()}
              className="inline-flex items-center gap-1 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-[11px] font-bold text-emerald-900 hover:bg-emerald-100"
            >
              <Sparkles className="h-3 w-3" />
              Refresh Auto-Fill Body
            </button>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Auto-Fill From Existing Plot or New Prospective Landlord
            </label>
            <select
              value={selectedPlotId}
              onChange={(e) => handleSelectPlotPreset(e.target.value)}
              className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-900"
            >
              <option value="__custom__">
                + New Prospective Landlord / Custom Property
              </option>
              {plots.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} — {p.landlordName} ({p.totalUnits} units ·{" "}
                  {commissionLabel(p.terms)})
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Landlord Full Name
              </label>
              <input
                type="text"
                value={landlordName}
                onChange={(e) => setLandlordName(e.target.value)}
                placeholder="e.g. Benedict Nyatangi"
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-semibold"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Landlord Phone (WhatsApp)
              </label>
              <input
                type="text"
                value={landlordPhone}
                onChange={(e) => setLandlordPhone(e.target.value)}
                placeholder="+254 7XX XXX XXX"
                className="font-numeric w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Property / Plot Name
              </label>
              <input
                type="text"
                value={propertyName}
                onChange={(e) => setPropertyName(e.target.value)}
                placeholder="e.g. BENOM CHINESE"
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-semibold"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Location / Estate
              </label>
              <input
                type="text"
                value={propertyLocation}
                onChange={(e) => setPropertyLocation(e.target.value)}
                placeholder="e.g. Langas, Eldoret"
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Number of Units
              </label>
              <input
                type="number"
                min="0"
                value={unitCount}
                onChange={(e) => setUnitCount(e.target.value)}
                className="font-numeric w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Landlord Email (Optional)
              </label>
              <input
                type="email"
                value={landlordEmail}
                onChange={(e) => setLandlordEmail(e.target.value)}
                placeholder="landlord@example.com"
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
              />
            </div>
          </div>

          {/* Commission: a percentage, or empty for the plot's own flat fee */}
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Proposed Management Commission (%)
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="number"
                step="0.1"
                min="0"
                max="100"
                value={commissionRate}
                onChange={(e) => setCommissionRate(e.target.value)}
                className="font-numeric w-24 rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold"
              />
              {[5, 5.5, 6, 7.5, 10].map((rate) => (
                <button
                  key={rate}
                  type="button"
                  onClick={() => {
                    setCommissionRate(String(rate));
                    regenerateLetter({ rate: String(rate) });
                  }}
                  className={`font-numeric rounded-lg px-2.5 py-1.5 text-xs font-bold transition ${
                    Number(commissionRate) === rate
                      ? "bg-forest text-white"
                      : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                  }`}
                >
                  {rate}%
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Custom Terms / Special Notes (Optional)
            </label>
            <input
              type="text"
              value={customTerms}
              onChange={(e) => setCustomTerms(e.target.value)}
              placeholder="e.g. Monthly payout by 12th via Equity Bank; caretaker supervision included"
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Letter Subject
            </label>
            <input
              type="text"
              value={letterSubject}
              onChange={(e) => setLetterSubject(e.target.value)}
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Editable Formal Letter Body
            </label>
            <textarea
              rows={12}
              value={letterBody}
              onChange={(e) => setLetterBody(e.target.value)}
              className="w-full rounded-xl border border-slate-300 bg-slate-50/50 p-3 text-xs leading-relaxed text-slate-800 focus:border-emerald-600 focus:bg-white focus:outline-none"
            />
          </div>

          {/* Action Buttons */}
          <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSaveLetter("draft")}
              className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-60"
            >
              <Save className="h-3.5 w-3.5" />
              {saving ? "Saving…" : editingLetterId ? "Update Draft" : "Save Draft"}
            </button>
            <button
              type="button"
              onClick={() => void handleCopyLetter()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"
            >
              {copied ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-600" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  Copy Text
                </>
              )}
            </button>
            <button
              type="button"
              onClick={() => void handleShareWhatsApp()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-emerald-700"
            >
              <Send className="h-3.5 w-3.5" />
              Send WhatsApp
            </button>
            <button
              type="button"
              onClick={() => void handleShareEmail()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-bold text-emerald-900 hover:bg-emerald-100"
            >
              <Mail className="h-3.5 w-3.5" />
              Email Landlord
            </button>
          </div>
        </div>

        {/* Right: Branded Letterhead Live Preview (also prints cleanly!) */}
        <div className="xl:col-span-6">
          <div
            className={`${
              printPreviewOpen ? "printable-sheet" : ""
            } relative overflow-hidden rounded-2xl border border-slate-200 bg-white p-6 shadow-xs sm:p-8`}
          >
            {/* Subtle centered logo watermark */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 z-0 flex items-center justify-center select-none"
            >
              {logoSrc ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={logoSrc}
                  alt=""
                  className="h-72 w-72 object-contain opacity-[0.06]"
                />
              ) : (
                <span className="font-numeric text-[190px] font-black leading-none text-forest opacity-[0.05]">
                  {brandInitials(agency.name)}
                </span>
              )}
            </div>

            <div className="relative z-10 space-y-5">
              {/* Official Agency Letterhead */}
              <div className="flex flex-col justify-between gap-3 border-b-2 border-forest pb-4 sm:flex-row sm:items-start">
                <div className="flex items-center gap-3">
                  <BrandLogo agency={agency} baseSizePx={50} />
                  <div>
                    <h3 className="text-lg font-extrabold text-forest">
                      {agency.name}
                    </h3>
                    {agency.displayName && (
                      <p className="text-xs font-bold text-amber-700">
                        {agency.displayName}
                      </p>
                    )}
                    <p className="text-[11px] text-slate-500">
                      {agency.address}
                    </p>
                    <p className="num text-[11px] text-slate-600">
                      {agency.phone}
                      {agency.secondaryPhone
                        ? ` · ${agency.secondaryPhone}`
                        : ""}
                    </p>
                    <p className="text-[11px] text-slate-500">
                      {agency.email}
                    </p>
                  </div>
                </div>
                <div className="text-left sm:text-right">
                  <span className="inline-block rounded-full bg-forest px-3 py-1 text-[10px] font-bold tracking-wider text-white uppercase">
                    MANAGEMENT PROPOSAL
                  </span>
                  <p className="mt-1.5 text-xs font-bold text-slate-800">
                    {propertyName || "Property Mandate"}
                  </p>
                  <p className="num text-[11px] text-emerald-800">
                    Proposed Fee: {commissionLabel(termsFor(selectedPlotId, commissionRate))} · {unitCount || 0} units
                  </p>
                  <p className="text-[11px] text-slate-500">
                    Date: {formatShortDate(getTodayISO())}
                  </p>
                  <p className="num text-[11px] text-slate-500">
                    Ref: MGT-
                    {(propertyName || "PROPERTY")
                      .toString()
                      .replace(/[^A-Za-z0-9]/g, "")
                      .slice(0, 8)
                      .toUpperCase()}
                    -{getTodayISO().replace(/-/g, "").slice(2)}
                  </p>
                </div>
              </div>

              {/* Letter Content */}
              <pre className="font-sans text-xs leading-relaxed whitespace-pre-wrap text-slate-800">
                {letterBody}
              </pre>

              {/* Signature & Official Stamp Footer */}
              <div className="flex flex-col justify-between gap-6 border-t border-slate-200 pt-5 sm:flex-row sm:items-end">
                <AgentSignature
                  agency={agency}
                  dateText={formatShortDate(getTodayISO())}
                />
                <OfficialStamp
                  config={agency}
                  overrideFooter="OFFICIAL MANDATE PROPOSAL"
                  dateText={formatShortDate(getTodayISO())}
                  compact
                />
              </div>

              <ComplianceFooter agency={agency} />
            </div>
          </div>
        </div>
      </div>

      {/* Saved Management Request Letters Archive */}
      <section className="no-print overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
        <div className="border-b border-slate-200 px-5 py-3.5">
          <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
            <Clock className="h-4 w-4 text-slate-400" />
            Saved Property Management Request Letters ({letters.length})
          </h3>
        </div>
        {letters.length === 0 ? (
          <p className="p-6 text-center text-xs text-slate-400">
            No saved management request letters yet. Click &ldquo;Save
            Draft&rdquo; or &ldquo;Send WhatsApp&rdquo; above to keep an audit
            record.
          </p>
        ) : (
          <div className="divide-y divide-slate-100">
            {letters.map((ltr) => (
              <div
                key={ltr.id}
                className="flex flex-col justify-between gap-3 p-4 text-xs sm:flex-row sm:items-center sm:px-5"
              >
                <div className="space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1 rounded bg-emerald-50 px-2 py-0.5 font-bold text-emerald-900">
                      <Building2 className="h-3 w-3" />
                      {ltr.propertyName}
                    </span>
                    <span className="font-bold text-slate-900">
                      {ltr.landlordName}
                    </span>
                    <span className="font-numeric text-slate-500">
                      · {ltr.unitCount} units · {ltr.commissionRate > 0 ? `${ltr.commissionRate}% fee` : "flat fee"}
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                        ltr.status === "sent" || ltr.status === "accepted"
                          ? "bg-emerald-100 text-emerald-900"
                          : "bg-slate-100 text-slate-600"
                      }`}
                    >
                      {ltr.status === "sent" && (
                        <CheckCircle2 className="h-3 w-3" />
                      )}
                      {ltr.status}
                      {ltr.sentChannel ? ` (${ltr.sentChannel})` : ""}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500">
                    Updated {formatShortDate(ltr.updatedAt)}
                    {ltr.landlordPhone ? ` · ${ltr.landlordPhone}` : ""}
                  </p>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleLoadSavedLetter(ltr)}
                    className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50"
                  >
                    Load in Editor
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDeleteLetter(ltr.id)}
                    className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
                    aria-label="Delete letter"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
