"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  BadgeCheck,
  CheckCircle2,
  ClipboardCheck,
  FileSignature,
  HeartPulse,
  Loader2,
  MapPin,
  MessageCircle,
  Printer,
  ReceiptText,
  Plus,
  RefreshCw,
  Search,
  Stamp,
  Trash2,
} from "lucide-react";
import { formatKESDecimal } from "@/lib/format";
import { BlacklistBanner } from "@/components/marketplace/trust-ui";
import { parseMpesaSms } from "@/lib/mpesa-parse";

interface AlertRow {
  key: string;
  label: string;
  severity: "ok" | "warning" | "critical";
  detail: string;
  action: string;
}

interface LedgerRow {
  plotId: string;
  plotName: string;
  landlordName: string;
  billingPeriod: string;
  grossCollected: number;
  collectionMode: string;
  commissionLabel: string;
  commissionAmount: number;
  netRemitted: number;
  amountDueToAgency: number;
  dueDate: string;
  status: "PENDING" | "PAID" | "OVERDUE";
  daysToDue: number;
  proofCode: string;
  stampLabel: string;
  dueAmount?: number;
  receivedAmount?: number;
  outstandingAmount?: number;
  balanceStatus?: "OPEN" | "PARTIAL" | "SETTLED" | "OVERPAID" | "NOTHING_DUE" | "";
  needsReview?: boolean;
  reviewReasons?: string[];
}

interface AgreementRow {
  id: string;
  landlordName: string;
  plotNames: string[];
  fee: string;
  settlement: string;
  status: string;
  signedAtLabel: string;
  documentHash: string;
  signPath: string;
}

interface WhatsAppRow {
  id: string;
  status: string;
  error: string;
  recipientPhone: string;
  relatedType: string;
  bodyPreview: string;
  attempts: number;
  createdAtEAT: string;
  needsRetry: boolean;
}

interface ScoutingQuote {
  viewingFee: number;
  viewingFeeCount: number;
  commitmentFee: number;
  shopCommission: number;
  payableNow: number;
  notes?: string[];
}

interface ChecklistItemDraft {
  area: string;
  condition: "good" | "fair" | "damaged" | "missing";
  deduction: string;
}

const card = "rounded-2xl border border-slate-200 bg-white p-3.5 shadow-sm";
const label = "text-[10px] font-bold uppercase tracking-wide text-slate-500";
const field =
  "w-full rounded-xl border border-slate-300 bg-white px-2.5 py-2 text-[12px] text-slate-900 focus:border-emerald-600 focus:outline-none";
const primary =
  "inline-flex items-center justify-center gap-1.5 rounded-xl bg-forest px-3 py-2 text-[12px] font-bold text-white shadow-sm hover:bg-forest-deep disabled:opacity-60";

/** What the paste box will extract, shown live before anything is saved. */
function proofPreview(raw: string) {
  const parsed = parseMpesaSms(raw);
  return {
    code: parsed.mpesaCode,
    amount: parsed.amount,
    landlordHint: parsed.senderName || parsed.greetingName,
    propertyHint: parsed.accountReference,
  };
}

/**
 * Phase-2 operations console: health banner, commission ledger with proof
 * paste, landlord management agreements, receipt-stage tools and the A4 tick
 * sheet. Everything here is admin-only and every action writes an audit entry.
 */
export function Phase2OpsSection({
  plots,
  tenants,
  onToast,
}: {
  plots: { id: string; name: string; code: string }[];
  tenants: { id: string; fullName: string; unitNumber: string; plotName: string }[];
  onToast: (type: "success" | "error" | "info", text: string) => void;
}) {
  const [alerts, setAlerts] = useState<AlertRow[]>([]);
  const [alertCounts, setAlertCounts] = useState({ critical: 0, warning: 0, ok: 0 });
  const [healthBusy, setHealthBusy] = useState(false);

  const [period, setPeriod] = useState(() => new Date().toISOString().slice(0, 7));
  const [ledger, setLedger] = useState<LedgerRow[]>([]);
  const [totals, setTotals] = useState({ commissionAmount: 0, netRemitted: 0, amountDueToAgency: 0, grossCollected: 0 });
  const [ledgerBusy, setLedgerBusy] = useState(false);

  const [proofPlotId, setProofPlotId] = useState(plots[0]?.id ?? "");
  const [proofText, setProofText] = useState("");
  const [proofBusy, setProofBusy] = useState(false);

  const [agreements, setAgreements] = useState<AgreementRow[]>([]);
  const [agreementName, setAgreementName] = useState("");
  const [agreementPhone, setAgreementPhone] = useState("");
  const [agreementIdRef, setAgreementIdRef] = useState("");
  const [agreementFee, setAgreementFee] = useState("");
  const [agreementDay, setAgreementDay] = useState("");
  const [agreementPlots, setAgreementPlots] = useState<string[]>([]);
  const [agreementBusy, setAgreementBusy] = useState(false);

  const [stagePaymentId, setStagePaymentId] = useState("");
  const [stageInfo, setStageInfo] = useState<{
    stageLabel: string;
    verificationCode: string;
    watermarks: string[];
  } | null>(null);
  const [stageBusy, setStageBusy] = useState(false);
  const [verifyUrl, setVerifyUrl] = useState("");

  // WhatsApp delivery monitor (failed / needs-retry filter)
  const [waFilter, setWaFilter] = useState<"all" | "failed" | "retry">("retry");
  const [waRows, setWaRows] = useState<WhatsAppRow[]>([]);
  const [waBusy, setWaBusy] = useState(false);

  // Scouting / viewing-fee quote
  const [scoutKind, setScoutKind] = useState("bedsitter");
  const [scoutRent, setScoutRent] = useState("4500");
  const [scoutSize, setScoutSize] = useState("");
  const [scoutViewings, setScoutViewings] = useState("1");
  const [scoutCommitment, setScoutCommitment] = useState(false);
  const [scoutZone, setScoutZone] = useState("");
  const [scoutName, setScoutName] = useState("");
  const [scoutProspect, setScoutProspect] = useState("");
  const [scoutClientPhone, setScoutClientPhone] = useState("");
  const [scoutClientCheck, setScoutClientCheck] = useState<{ level: string; message: string } | null>(null);
  const [scoutBusy, setScoutBusy] = useState(false);
  const [scoutQuote, setScoutQuote] = useState<ScoutingQuote | null>(null);

  // Move-out inspection checklist
  const [checkTenantId, setCheckTenantId] = useState(tenants[0]?.id ?? "");
  const [checkPhase, setCheckPhase] = useState<"move_in" | "move_out">("move_out");
  const [checkElectricity, setCheckElectricity] = useState("");
  const [checkWater, setCheckWater] = useState("");
  const [checkKeysReturned, setCheckKeysReturned] = useState(true);
  const [checkKeyCount, setCheckKeyCount] = useState("2");
  const [checkDeposit, setCheckDeposit] = useState("");
  const [checkArrears, setCheckArrears] = useState("");
  const [checkItems, setCheckItems] = useState<ChecklistItemDraft[]>([
    { area: "Sitting room", condition: "good", deduction: "0" },
  ]);
  const [checkNotes, setCheckNotes] = useState("");
  const [checkBusy, setCheckBusy] = useState(false);
  const [checkResult, setCheckResult] = useState<{
    refundable: number;
    shortfall: number;
    deductions: number;
    summary: string;
  } | null>(null);

  const loadHealth = useCallback(async () => {
    setHealthBusy(true);
    try {
      const response = await fetch("/api/system/health-alerts", { cache: "no-store" });
      const data = (await response.json().catch(() => null)) as
        | { alerts?: AlertRow[]; counts?: typeof alertCounts }
        | null;
      if (response.ok) {
        setAlerts(data?.alerts ?? []);
        if (data?.counts) setAlertCounts(data.counts);
      }
    } finally {
      setHealthBusy(false);
    }
  }, []);

  const loadLedger = useCallback(async () => {
    setLedgerBusy(true);
    try {
      const response = await fetch(`/api/commissions?period=${period}`, { cache: "no-store" });
      const data = (await response.json().catch(() => null)) as
        | { rows?: LedgerRow[]; totals?: typeof totals }
        | null;
      if (response.ok) {
        setLedger(data?.rows ?? []);
        if (data?.totals) setTotals(data.totals);
      }
    } finally {
      setLedgerBusy(false);
    }
  }, [period]);

  const loadAgreements = useCallback(async () => {
    const response = await fetch("/api/landlord-agreements", { cache: "no-store" });
    const data = (await response.json().catch(() => null)) as { agreements?: AgreementRow[] } | null;
    if (response.ok) setAgreements(data?.agreements ?? []);
  }, []);

  useEffect(() => {
    /* eslint-disable react-hooks/set-state-in-effect -- initial load of the phase-2 console */
    void loadHealth();
    void loadLedger();
    void loadAgreements();
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [loadHealth, loadLedger, loadAgreements]);

  const submitProof = async () => {
    if (!proofPlotId) return onToast("error", "Choose the property first.");
    setProofBusy(true);
    try {
      const response = await fetch("/api/commissions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          plotId: proofPlotId,
          billingPeriod: period,
          rawMessage: proofText,
        }),
      });
      const data = (await response.json().catch(() => null)) as
        | { message?: string; error?: string }
        | null;
      if (!response.ok) {
        onToast("error", data?.error || "Could not verify the proof.");
        return;
      }
      onToast("success", data?.message || "Proof recorded.");
      const recorded = data as { needsReview?: boolean; reviewReasons?: string[] } | null;
      if (recorded?.needsReview) {
        onToast("info", `Flagged for review: ${(recorded.reviewReasons ?? []).join(" ")}`);
      }
      setProofText("");
      await loadLedger();
    } finally {
      setProofBusy(false);
    }
  };

  const draftAgreement = async () => {
    if (agreementPlots.length === 0) return onToast("error", "Choose at least one property.");
    setAgreementBusy(true);
    try {
      const response = await fetch("/api/landlord-agreements", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          landlordName: agreementName,
          landlordPhone: agreementPhone,
          landlordIdRef: agreementIdRef,
          plotIds: agreementPlots,
          managementFeeRate: agreementFee.trim() ? Number(agreementFee) : undefined,
          payoutDay: agreementDay.trim() ? Number(agreementDay) : undefined,
        }),
      });
      const data = (await response.json().catch(() => null)) as
        | { message?: string; signUrl?: string; error?: string }
        | null;
      if (!response.ok) {
        onToast("error", data?.error || "Could not draft the agreement.");
        return;
      }
      onToast("success", `${data?.message ?? "Agreement drafted"} ${data?.signUrl ? `Sign link: ${data.signUrl}` : ""}`);
      setAgreementName("");
      setAgreementPhone("");
      setAgreementIdRef("");
      setAgreementPlots([]);
      await loadAgreements();
    } finally {
      setAgreementBusy(false);
    }
  };

  const loadStage = async () => {
    if (!stagePaymentId.trim()) return;
    setStageBusy(true);
    setVerifyUrl("");
    try {
      const response = await fetch(
        `/api/payments/${encodeURIComponent(stagePaymentId.trim())}/stage`,
        { cache: "no-store" }
      );
      const data = (await response.json().catch(() => null)) as
        | { stageLabel?: string; verificationCode?: string; watermarks?: string[]; error?: string }
        | null;
      if (!response.ok) {
        setStageInfo(null);
        onToast("error", data?.error || "Receipt not found.");
        return;
      }
      setStageInfo({
        stageLabel: data?.stageLabel ?? "",
        verificationCode: data?.verificationCode ?? "",
        watermarks: data?.watermarks ?? [],
      });
    } finally {
      setStageBusy(false);
    }
  };

  const mintVerifyLink = async () => {
    if (!stagePaymentId.trim()) return;
    const response = await fetch("/api/receipt-verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ paymentId: stagePaymentId.trim(), expiresInDays: 180 }),
    });
    const data = (await response.json().catch(() => null)) as
      | { verifyUrl?: string; error?: string }
      | null;
    if (!response.ok) {
      onToast("error", data?.error || "Could not mint the verification link.");
      return;
    }
    setVerifyUrl(data?.verifyUrl ?? "");
    onToast("success", "Read-only verification link created.");
  };

  const loadWhatsApp = useCallback(
    async (filter: "all" | "failed" | "retry") => {
      setWaBusy(true);
      try {
        const response = await fetch(`/api/whatsapp/webhook-status?filter=${filter}`, {
          cache: "no-store",
        });
        const data = (await response.json().catch(() => null)) as
          | { messages?: WhatsAppRow[] }
          | null;
        if (response.ok) setWaRows(data?.messages ?? []);
      } finally {
        setWaBusy(false);
      }
    },
    []
  );

  useEffect(() => {
    /* eslint-disable react-hooks/set-state-in-effect -- delivery log follows the filter */
    void loadWhatsApp(waFilter);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [loadWhatsApp, waFilter]);

  const quoteScouting = async () => {
    setScoutBusy(true);
    try {
      const response = await fetch("/api/scouting", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          propertyKind: scoutKind,
          monthlyRent: Number(scoutRent) || 0,
          sizeSqFt: Number(scoutSize) || 0,
          viewings: Number(scoutViewings) || 1,
          withCommitment: scoutCommitment,
          zone: scoutZone,
          scoutName,
          prospectName: scoutProspect,
          clientPhone: scoutClientPhone,
        }),
      });
      const data = (await response.json().catch(() => null)) as
        | { quote?: ScoutingQuote; error?: string; clientCheck?: { level: string; message: string } }
        | null;
      if (data?.clientCheck) setScoutClientCheck(data.clientCheck);
      if (!response.ok || !data?.quote) {
        onToast("error", data?.error || "Could not compute the viewing fee.");
        return;
      }
      setScoutQuote(data.quote);
      onToast("success", `Quote logged — payable now ${formatKESDecimal(data.quote.payableNow)}.`);
    } finally {
      setScoutBusy(false);
    }
  };

  const submitChecklist = async () => {
    if (!checkTenantId) return onToast("error", "Choose the unit first.");
    setCheckBusy(true);
    try {
      const response = await fetch("/api/inspections/checklist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId: checkTenantId,
          phase: checkPhase,
          meters: {
            electricity: Number(checkElectricity) || 0,
            water: Number(checkWater) || 0,
          },
          keys: {
            returned: checkKeysReturned,
            count: Number(checkKeyCount) || 0,
            notes: "",
          },
          items: checkItems
            .filter((item) => item.area.trim())
            .map((item) => ({
              area: item.area.trim(),
              condition: item.condition,
              deduction: Number(item.deduction) || 0,
            })),
          depositHeld: Number(checkDeposit) || 0,
          arrears: Number(checkArrears) || 0,
          notes: checkNotes,
        }),
      });
      const data = (await response.json().catch(() => null)) as
        | {
            refundable?: number;
            shortfall?: number;
            deductions?: number;
            summary?: string;
            error?: string;
          }
        | null;
      if (!response.ok) {
        onToast("error", data?.error || "Could not settle the checklist.");
        return;
      }
      setCheckResult({
        refundable: data?.refundable ?? 0,
        shortfall: data?.shortfall ?? 0,
        deductions: data?.deductions ?? 0,
        summary: data?.summary ?? "",
      });
      onToast("success", data?.summary || "Checklist recorded.");
    } finally {
      setCheckBusy(false);
    }
  };

  const severityStyles: Record<AlertRow["severity"], string> = {
    critical: "border-rose-200 bg-rose-50 text-rose-900",
    warning: "border-amber-200 bg-amber-50 text-amber-900",
    ok: "border-emerald-200 bg-emerald-50 text-emerald-900",
  };

  return (
    <div className="space-y-3">
      {/* Health banner */}
      <section className={card}>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-1.5 text-sm font-extrabold text-slate-900">
              <HeartPulse className="h-4 w-4 text-emerald-700" /> System health
            </h2>
            <p className="mt-0.5 text-[11px] text-slate-500">
              Env vars, WhatsApp token rotation, SSL CA, schema and backup export.
            </p>
          </div>
          <button type="button" onClick={() => void loadHealth()} className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-[11px] font-bold text-slate-600">
            <RefreshCw className={`h-3 w-3 ${healthBusy ? "animate-spin" : ""}`} /> Re-check
          </button>
        </div>
        <div className="mt-2 flex flex-wrap gap-1.5 text-[10px] font-bold">
          <span className="rounded-full bg-rose-50 px-2 py-0.5 text-rose-800 ring-1 ring-rose-200">
            {alertCounts.critical} critical
          </span>
          <span className="rounded-full bg-amber-50 px-2 py-0.5 text-amber-900 ring-1 ring-amber-200">
            {alertCounts.warning} warning
          </span>
          <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-emerald-800 ring-1 ring-emerald-200">
            {alertCounts.ok} ok
          </span>
        </div>
        <div className="mt-2 grid gap-1.5 sm:grid-cols-2">
          {alerts.map((alert) => (
            <div key={alert.key} className={`rounded-xl border px-2 py-1.5 text-[10.5px] ${severityStyles[alert.severity]}`}>
              <p className="flex items-center gap-1 font-bold">
                {alert.severity === "ok" ? <CheckCircle2 className="h-3 w-3" /> : <AlertTriangle className="h-3 w-3" />}
                {alert.label}
              </p>
              <p className="mt-0.5 leading-snug opacity-90">{alert.detail}</p>
              {alert.action && <p className="mt-0.5 font-semibold opacity-80">→ {alert.action}</p>}
            </div>
          ))}
        </div>
      </section>

      {/* Commission ledger + proof paste */}
      <section className={card}>
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-1.5 text-sm font-extrabold text-slate-900">
              <BadgeCheck className="h-4 w-4 text-emerald-700" /> Commission ledger &amp; proof paste
            </h2>
            <p className="mt-0.5 text-[11px] text-slate-500">
              Each plot uses its own commission and settlement days. Paste a proof only for plots whose landlord collects the rent.
            </p>
          </div>
          <div className="flex items-end gap-1.5">
            <div>
              <p className={label}>Period</p>
              <input type="month" className={`${field} mt-1 w-36`} value={period} onChange={(e) => setPeriod(e.target.value)} />
            </div>
            <button type="button" onClick={() => void loadLedger()} className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-2 text-[11px] font-bold text-slate-600">
              <RefreshCw className={`h-3 w-3 ${ledgerBusy ? "animate-spin" : ""}`} /> Load
            </button>
          </div>
        </div>

        <div className="mt-2 overflow-x-auto">
          <table className="w-full text-[11px]">
            <thead>
              <tr className="border-b border-slate-200 text-left text-[9.5px] uppercase tracking-wide text-slate-500">
                <th className="py-1">Property</th>
                <th className="py-1">Gross</th>
                <th className="py-1">Rate</th>
                <th className="py-1">Commission</th>
                <th className="py-1">To landlord</th>
                <th className="py-1">To agency</th>
                <th className="py-1">Due</th>
                <th className="py-1">Status</th>
              </tr>
            </thead>
            <tbody>
              {ledger.map((row) => (
                <tr key={row.plotId} className="border-b border-slate-100">
                  <td className="py-1 font-semibold">{row.plotName}</td>
                  <td className="py-1">{formatKESDecimal(row.grossCollected)}</td>
                  <td className="py-1">{row.commissionLabel}</td>
                  <td className="py-1 font-bold">{formatKESDecimal(row.commissionAmount)}</td>
                  <td className="py-1">{row.netRemitted ? formatKESDecimal(row.netRemitted) : "-"}</td>
                  <td className="py-1">{row.amountDueToAgency ? formatKESDecimal(row.amountDueToAgency) : "-"}</td>
                  <td className="py-1">{row.dueDate}</td>
                  <td className="py-1">
                    <span
                      className={`rounded-full px-1.5 py-0.5 text-[9px] font-black ${
                        row.status === "PAID"
                          ? "bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200"
                          : row.status === "OVERDUE"
                            ? "bg-rose-50 text-rose-800 ring-1 ring-rose-200"
                            : "bg-amber-50 text-amber-900 ring-1 ring-amber-200"
                      }`}
                    >
                      {row.status}
                    </span>
                    {row.balanceStatus === "PARTIAL" && (
                      <span className="ml-1 rounded-full bg-sky-50 px-1.5 py-0.5 text-[9px] font-black text-sky-800 ring-1 ring-sky-200">
                        PART-PAID
                      </span>
                    )}
                    {row.needsReview && (
                      <span
                        title={(row.reviewReasons ?? []).join(" ")}
                        className="ml-1 rounded-full bg-rose-50 px-1.5 py-0.5 text-[9px] font-black text-rose-800 ring-1 ring-rose-200"
                      >
                        REVIEW
                      </span>
                    )}
                    {!!row.outstandingAmount && row.outstandingAmount > 0 && (
                      <p className="mt-0.5 text-[10px] text-slate-500">
                        Balance {formatKESDecimal(row.outstandingAmount)}
                      </p>
                    )}
                  </td>
                </tr>
              ))}
              {ledger.length === 0 && (
                <tr>
                  <td colSpan={8} className="py-3 text-center text-slate-500">
                    No commission rows for this period.
                  </td>
                </tr>
              )}
            </tbody>
            <tfoot>
              <tr className="text-[10.5px] font-black">
                <td className="py-1">Totals</td>
                <td className="py-1">{formatKESDecimal(totals.grossCollected)}</td>
                <td />
                <td className="py-1">{formatKESDecimal(totals.commissionAmount)}</td>
                <td className="py-1">{formatKESDecimal(totals.netRemitted)}</td>
                <td className="py-1">{formatKESDecimal(totals.amountDueToAgency)}</td>
                <td colSpan={2} />
              </tr>
            </tfoot>
          </table>
        </div>

        <div className="mt-2 grid gap-2 sm:grid-cols-4">
          <div className="sm:col-span-1">
            <p className={label}>Property</p>
            <select className={`${field} mt-1`} value={proofPlotId} onChange={(e) => setProofPlotId(e.target.value)}>
              {plots.map((plot) => (
                <option key={plot.id} value={plot.id}>
                  {plot.name}
                </option>
              ))}
            </select>
          </div>
          <div className="sm:col-span-2">
            <p className={label}>Paste the commission proof message</p>
            <textarea
              className={`${field} mt-1 h-16`}
              value={proofText}
              onChange={(e) => setProofText(e.target.value)}
              placeholder="SJK29L1P0M Confirmed. Ksh 12,000.00 received from BENEDICT NYATANGI…"
            />
            {proofText.trim().length > 0 && (
              <p className="mt-0.5 text-[10.5px] text-slate-500">
                {(() => {
                  const preview = proofPreview(proofText);
                  return (
                    <>
                      Code <b>{preview.code || "—"}</b> · Amount <b>{preview.amount ? formatKESDecimal(preview.amount) : "—"}</b>
                      {preview.landlordHint && <> · Payer <b>{preview.landlordHint}</b></>}
                      {preview.propertyHint && <> · Account <b>{preview.propertyHint}</b></>}
                      {" "}· The full message is stored as pasted.
                    </>
                  );
                })()}
              </p>
            )}
          </div>
          <div className="flex items-end">
            <button type="button" className={primary} disabled={proofBusy || proofText.trim().length < 10} onClick={() => void submitProof()}>
              {proofBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Stamp className="h-3.5 w-3.5" />}
              Verify &amp; stamp
            </button>
          </div>
        </div>
      </section>

      {/* Management agreements */}
      <section className={card}>
        <h2 className="flex items-center gap-1.5 text-sm font-extrabold text-slate-900">
          <FileSignature className="h-4 w-4 text-emerald-700" /> Landlord management agreements
        </h2>
        <p className="mt-0.5 text-[11px] text-slate-500">
          The fee and settlement day come from the chosen plots. Fill them in only to use different ones.
        </p>
        <div className="mt-2 grid gap-2 sm:grid-cols-5">
          <div>
            <p className={label}>Landlord</p>
            <input className={`${field} mt-1`} value={agreementName} onChange={(e) => setAgreementName(e.target.value)} placeholder="Benedict Nyatangi" />
          </div>
          <div>
            <p className={label}>Phone</p>
            <input className={`${field} mt-1`} value={agreementPhone} onChange={(e) => setAgreementPhone(e.target.value)} placeholder="0722712935" />
          </div>
          <div>
            <p className={label}>ID / ref</p>
            <input className={`${field} mt-1`} value={agreementIdRef} onChange={(e) => setAgreementIdRef(e.target.value)} />
          </div>
          <div>
            <p className={label}>Fee % (optional)</p>
            <input className={`${field} mt-1`} value={agreementFee} onChange={(e) => setAgreementFee(e.target.value)} inputMode="decimal" />
          </div>
          <div>
            <p className={label}>Settlement day (optional)</p>
            <input className={`${field} mt-1`} value={agreementDay} onChange={(e) => setAgreementDay(e.target.value)} inputMode="numeric" />
          </div>
        </div>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {plots.map((plot) => {
            const selected = agreementPlots.includes(plot.id);
            return (
              <button
                key={plot.id}
                type="button"
                onClick={() =>
                  setAgreementPlots((prev) =>
                    prev.includes(plot.id) ? prev.filter((id) => id !== plot.id) : [...prev, plot.id]
                  )
                }
                className={`rounded-lg px-2 py-1 text-[10.5px] font-bold ring-1 ${
                  selected
                    ? "bg-emerald-50 text-emerald-900 ring-emerald-300"
                    : "bg-white text-slate-600 ring-slate-200"
                }`}
              >
                {plot.name}
              </button>
            );
          })}
        </div>
        <button type="button" className={`${primary} mt-2`} disabled={agreementBusy} onClick={() => void draftAgreement()}>
          {agreementBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileSignature className="h-3.5 w-3.5" />}
          Draft &amp; send sign link
        </button>

        <div className="mt-2 space-y-1.5">
          {agreements.slice(0, 8).map((agreement) => (
            <div key={agreement.id} className="rounded-xl border border-slate-200 px-2 py-1.5 text-[10.5px]">
              <div className="flex flex-wrap items-center justify-between gap-1">
                <p className="font-bold text-slate-900">
                  {agreement.landlordName} · {agreement.fee} · {agreement.settlement}
                </p>
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[9px] font-black ${
                    agreement.status === "signed"
                      ? "bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200"
                      : "bg-amber-50 text-amber-900 ring-1 ring-amber-200"
                  }`}
                >
                  {agreement.status === "signed" ? `signed ${agreement.signedAtLabel}` : "awaiting signature"}
                </span>
              </div>
              <p className="text-slate-500">{agreement.plotNames.join(", ")}</p>
              {agreement.documentHash && (
                <p className="mt-0.5 break-all font-mono text-[9px] text-slate-400">
                  hash {agreement.documentHash.slice(0, 32)}…
                </p>
              )}
              {agreement.signPath && (
                <p className="mt-0.5 truncate text-slate-500">
                  sign link: <span className="font-mono">{agreement.signPath}</span>
                </p>
              )}
            </div>
          ))}
          {agreements.length === 0 && (
            <p className="rounded-lg bg-slate-50 px-2 py-2 text-center text-[10.5px] text-slate-500">
              No agreements drafted yet.
            </p>
          )}
        </div>
      </section>

      {/* Receipt tools */}
      <section className={card}>
        <h2 className="flex items-center gap-1.5 text-sm font-extrabold text-slate-900">
          <ReceiptText className="h-4 w-4 text-emerald-700" /> A4 receipt &amp; verification tools
        </h2>
        <p className="mt-0.5 text-[11px] text-slate-500">
          Look up a receipt&apos;s stage and code, open the stamped A4 copy, or mint a scoped read-only
          verification link for the tenant.
        </p>
        <div className="mt-2 flex flex-wrap items-end gap-1.5">
          <div className="min-w-[220px] flex-1">
            <p className={label}>Payment id</p>
            <input className={`${field} mt-1`} value={stagePaymentId} onChange={(e) => setStagePaymentId(e.target.value)} placeholder="pay-…" />
          </div>
          <button type="button" onClick={() => void loadStage()} className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-2 text-[11px] font-bold text-slate-700">
            {stageBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />} Check stage
          </button>
          <a
            href={stagePaymentId ? `/print/receipt/${encodeURIComponent(stagePaymentId)}` : "#"}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-2 text-[11px] font-bold text-slate-700"
          >
            <Printer className="h-3.5 w-3.5" /> A4 receipt
          </a>
          <button type="button" onClick={() => void mintVerifyLink()} className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-2 text-[11px] font-bold text-slate-700">
            Mint verify link
          </button>
          {plots[0] && (
            <a
              href={`/print/tick-sheet?plotId=${encodeURIComponent(plots[0].id)}&period=${period}`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-2 text-[11px] font-bold text-slate-700"
            >
              <Printer className="h-3.5 w-3.5" /> A4 tick sheet
            </a>
          )}
        </div>
        {stageInfo && (
          <div className="mt-2 rounded-xl bg-slate-50 px-2 py-1.5 text-[10.5px]">
            <p className="font-bold text-slate-900">{stageInfo.stageLabel}</p>
            <p className="text-slate-600">Verification code: {stageInfo.verificationCode || "—"}</p>
            <p className="text-slate-500">Watermarks: {stageInfo.watermarks.join(", ")}</p>
          </div>
        )}
        {verifyUrl && (
          <p className="mt-1.5 break-all rounded-lg bg-emerald-50 px-2 py-1.5 text-[10px] text-emerald-900 ring-1 ring-emerald-200">
            {verifyUrl}
          </p>
        )}
      </section>

      {/* WhatsApp delivery monitor */}
      <section className={card}>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-1.5 text-sm font-extrabold text-slate-900">
              <MessageCircle className="h-4 w-4 text-emerald-700" /> WhatsApp delivery log
            </h2>
            <p className="mt-0.5 text-[11px] text-slate-500">
              Failed / needs-retry sends, with Meta error codes and the related event.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            {(["retry", "failed", "all"] as const).map((option) => (
              <button
                key={option}
                type="button"
                onClick={() => setWaFilter(option)}
                className={`rounded-lg px-2 py-1 text-[10.5px] font-bold ring-1 ${
                  waFilter === option
                    ? "bg-forest text-white ring-forest"
                    : "bg-white text-slate-600 ring-slate-200"
                }`}
              >
                {option === "retry" ? "Needs retry" : option === "failed" ? "Failed" : "All"}
              </button>
            ))}
            <button
              type="button"
              onClick={() => void loadWhatsApp(waFilter)}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-[10.5px] font-bold text-slate-600"
            >
              <RefreshCw className={`h-3 w-3 ${waBusy ? "animate-spin" : ""}`} /> Refresh
            </button>
          </div>
        </div>
        <div className="mt-2 space-y-1">
          {waRows.slice(0, 8).map((row) => (
            <div
              key={row.id}
              className="flex flex-wrap items-center justify-between gap-1 rounded-xl border border-slate-200 px-2 py-1.5 text-[10.5px]"
            >
              <div className="min-w-[180px] flex-1">
                <p className="font-bold text-slate-900">
                  {row.relatedType || "message"} · {row.recipientPhone || "no phone"}
                </p>
                <p className="truncate text-slate-500">{row.error || row.bodyPreview}</p>
              </div>
              <span
                className={`rounded-full px-1.5 py-0.5 text-[9px] font-black ${
                  row.status === "failed"
                    ? "bg-rose-50 text-rose-800 ring-1 ring-rose-200"
                    : row.needsRetry
                      ? "bg-amber-50 text-amber-900 ring-1 ring-amber-200"
                      : "bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200"
                }`}
              >
                {row.status} · {row.attempts} attempt{row.attempts === 1 ? "" : "s"}
              </span>
              <span className="text-[9.5px] text-slate-400">{row.createdAtEAT}</span>
            </div>
          ))}
          {waRows.length === 0 && (
            <p className="rounded-lg bg-slate-50 px-2 py-2 text-center text-[10.5px] text-slate-500">
              Nothing queued for retry — every send was delivered.
            </p>
          )}
        </div>
      </section>

      {/* Scouting quote */}
      <section className={card}>
        <h2 className="flex items-center gap-1.5 text-sm font-extrabold text-slate-900">
          <MapPin className="h-4 w-4 text-emerald-700" /> Scouting &amp; viewing-fee quote
        </h2>
        <p className="mt-0.5 text-[11px] text-slate-500">
          KSh 1,200 below KSh 5,000 rent, KSh 1,500 at or above, 50% shop commission under 3,000 sq ft.
        </p>
        <div className="mt-2 grid gap-1.5 sm:grid-cols-3">
          <div>
            <p className={label}>Property type</p>
            <select
              className={`${field} mt-1`}
              value={scoutKind}
              onChange={(event) => setScoutKind(event.target.value)}
            >
              {["bedsitter", "one_bedroom", "two_bedroom", "bungalow", "shop", "office"].map((kind) => (
                <option key={kind} value={kind}>
                  {kind.replace("_", " ")}
                </option>
              ))}
            </select>
          </div>
          <div>
            <p className={label}>Monthly rent (KES)</p>
            <input
              className={`${field} mt-1`}
              value={scoutRent}
              inputMode="numeric"
              onChange={(event) => setScoutRent(event.target.value)}
            />
          </div>
          <div>
            <p className={label}>Size (sq ft — shops/offices)</p>
            <input
              className={`${field} mt-1`}
              value={scoutSize}
              inputMode="numeric"
              placeholder="optional"
              onChange={(event) => setScoutSize(event.target.value)}
            />
          </div>
          <div>
            <p className={label}>Viewings</p>
            <input
              className={`${field} mt-1`}
              value={scoutViewings}
              inputMode="numeric"
              onChange={(event) => setScoutViewings(event.target.value)}
            />
          </div>
          <div>
            <p className={label}>Zone</p>
            <input
              className={`${field} mt-1`}
              value={scoutZone}
              placeholder="Langas, Langas B…"
              onChange={(event) => setScoutZone(event.target.value)}
            />
          </div>
          <div>
            <p className={label}>Scout</p>
            <input
              className={`${field} mt-1`}
              value={scoutName}
              placeholder="Who showed the house"
              onChange={(event) => setScoutName(event.target.value)}
            />
          </div>
          <div>
            <p className={label}>Prospect</p>
            <input
              className={`${field} mt-1`}
              value={scoutProspect}
              placeholder="Prospective tenant"
              onChange={(event) => setScoutProspect(event.target.value)}
            />
          </div>
          <div>
            <p className={label}>Client phone</p>
            <input
              className={`${field} mt-1`}
              value={scoutClientPhone}
              placeholder="07XX XXX XXX"
              inputMode="tel"
              onChange={(event) => {
                setScoutClientPhone(event.target.value);
                setScoutClientCheck(null);
              }}
            />
          </div>
          <label className="flex items-center gap-1.5 self-end text-[11px] font-semibold text-slate-600">
            <input
              type="checkbox"
              checked={scoutCommitment}
              onChange={(event) => setScoutCommitment(event.target.checked)}
            />
            Commitment fee applies
          </label>
          <button
            type="button"
            onClick={() => void quoteScouting()}
            disabled={scoutBusy}
            className={`${primary} self-end`}
          >
            {scoutBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null} Compute quote
          </button>
        </div>
        {scoutClientCheck ? (
          <div className="mt-2">
            <BlacklistBanner level={scoutClientCheck.level} message={scoutClientCheck.message} />
          </div>
        ) : null}
        {scoutQuote && (
          <div className="mt-2 grid gap-1.5 sm:grid-cols-4">
            {[
              ["Viewing fee", formatKESDecimal(scoutQuote.viewingFee * scoutQuote.viewingFeeCount)],
              ["Commitment", formatKESDecimal(scoutQuote.commitmentFee)],
              ["Shop commission", formatKESDecimal(scoutQuote.shopCommission)],
              ["Payable now", formatKESDecimal(scoutQuote.payableNow)],
            ].map(([key, value]) => (
              <div key={key} className="rounded-xl bg-slate-50 px-2 py-1.5">
                <p className="text-[9px] font-bold uppercase tracking-wide text-slate-500">{key}</p>
                <p className="font-numeric text-[12px] font-black text-slate-900">{value}</p>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Move-out checklist */}
      <section className={card}>
        <h2 className="flex items-center gap-1.5 text-sm font-extrabold text-slate-900">
          <ClipboardCheck className="h-4 w-4 text-emerald-700" /> Move-out inspection &amp; deposit
          settlement
        </h2>
        <p className="mt-0.5 text-[11px] text-slate-500">
          Meter readings, keys, itemised deductions, arrears — the refundable balance is settled
          separately from rent credit.
        </p>
        <div className="mt-2 grid gap-1.5 sm:grid-cols-3">
          <div className="sm:col-span-2">
            <p className={label}>Unit / tenant</p>
            <select
              className={`${field} mt-1`}
              value={checkTenantId}
              onChange={(event) => setCheckTenantId(event.target.value)}
            >
              {tenants.map((tenant) => (
                <option key={tenant.id} value={tenant.id}>
                  {tenant.plotName} · {tenant.unitNumber} · {tenant.fullName}
                </option>
              ))}
            </select>
          </div>
          <div>
            <p className={label}>Phase</p>
            <select
              className={`${field} mt-1`}
              value={checkPhase}
              onChange={(event) => setCheckPhase(event.target.value as "move_in" | "move_out")}
            >
              <option value="move_out">Move-out</option>
              <option value="move_in">Move-in</option>
            </select>
          </div>
          <div>
            <p className={label}>Electricity reading</p>
            <input
              className={`${field} mt-1`}
              value={checkElectricity}
              inputMode="decimal"
              onChange={(event) => setCheckElectricity(event.target.value)}
            />
          </div>
          <div>
            <p className={label}>Water reading</p>
            <input
              className={`${field} mt-1`}
              value={checkWater}
              inputMode="decimal"
              onChange={(event) => setCheckWater(event.target.value)}
            />
          </div>
          <div>
            <p className={label}>Keys returned / count</p>
            <div className="mt-1 flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={checkKeysReturned}
                onChange={(event) => setCheckKeysReturned(event.target.checked)}
              />
              <input
                className={field}
                value={checkKeyCount}
                inputMode="numeric"
                onChange={(event) => setCheckKeyCount(event.target.value)}
              />
            </div>
          </div>
          <div>
            <p className={label}>Deposit held (KES)</p>
            <input
              className={`${field} mt-1`}
              value={checkDeposit}
              inputMode="numeric"
              onChange={(event) => setCheckDeposit(event.target.value)}
            />
          </div>
          <div>
            <p className={label}>Arrears (KES)</p>
            <input
              className={`${field} mt-1`}
              value={checkArrears}
              inputMode="numeric"
              onChange={(event) => setCheckArrears(event.target.value)}
            />
          </div>
          <div>
            <p className={label}>Notes</p>
            <input
              className={`${field} mt-1`}
              value={checkNotes}
              placeholder="Walkthrough notes"
              onChange={(event) => setCheckNotes(event.target.value)}
            />
          </div>
        </div>

        <div className="mt-2 space-y-1">
          {checkItems.map((item, index) => (
            <div key={index} className="flex flex-wrap items-end gap-1.5">
              <div className="min-w-[140px] flex-1">
                <p className={label}>Area</p>
                <input
                  className={`${field} mt-1`}
                  value={item.area}
                  onChange={(event) =>
                    setCheckItems((rows) =>
                      rows.map((row, rowIndex) =>
                        rowIndex === index ? { ...row, area: event.target.value } : row
                      )
                    )
                  }
                />
              </div>
              <div>
                <p className={label}>Condition</p>
                <select
                  className={`${field} mt-1`}
                  value={item.condition}
                  onChange={(event) =>
                    setCheckItems((rows) =>
                      rows.map((row, rowIndex) =>
                        rowIndex === index
                          ? {
                              ...row,
                              condition: event.target.value as ChecklistItemDraft["condition"],
                            }
                          : row
                      )
                    )
                  }
                >
                  <option value="good">good</option>
                  <option value="fair">fair</option>
                  <option value="damaged">damaged</option>
                  <option value="missing">missing</option>
                </select>
              </div>
              <div className="w-24">
                <p className={label}>Deduction</p>
                <input
                  className={`${field} mt-1`}
                  value={item.deduction}
                  inputMode="numeric"
                  onChange={(event) =>
                    setCheckItems((rows) =>
                      rows.map((row, rowIndex) =>
                        rowIndex === index ? { ...row, deduction: event.target.value } : row
                      )
                    )
                  }
                />
              </div>
              <button
                type="button"
                onClick={() => setCheckItems((rows) => rows.filter((_, rowIndex) => rowIndex !== index))}
                className="rounded-lg border border-slate-200 p-1.5 text-slate-500"
                aria-label="Remove item"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>

        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() =>
              setCheckItems((rows) => [...rows, { area: "", condition: "good", deduction: "0" }])
            }
            className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-2 text-[11px] font-bold text-slate-700"
          >
            <Plus className="h-3.5 w-3.5" /> Add item
          </button>
          <button
            type="button"
            onClick={() => void submitChecklist()}
            disabled={checkBusy}
            className={primary}
          >
            {checkBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null} Record &amp; settle
            deposit
          </button>
        </div>

        {checkResult && (
          <div className="mt-2 rounded-xl bg-slate-50 px-2 py-1.5 text-[10.5px]">
            <p className="font-bold text-slate-900">{checkResult.summary}</p>
            <p className="text-slate-600">
              Refundable {formatKESDecimal(checkResult.refundable)} · shortfall{" "}
              {formatKESDecimal(checkResult.shortfall)} · deductions {formatKESDecimal(checkResult.deductions)}
            </p>
          </div>
        )}
      </section>
    </div>
  );
}
