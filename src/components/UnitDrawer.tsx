"use client";

/** Everything about one unit, over the ledger so its scroll position is kept. */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { formatKES, formatPeriodLabel, formatPhoneDisplay, formatShortDate, getCurrentPeriod } from "@/lib/format";
import { sendNow } from "@/lib/offline-queue";
import { chargeLabel, waterCredit } from "@/lib/payment-allocation";
import { waterEntryModeLabel } from "@/lib/water-billing";
import type { AgreementItem, HouseInspectionItem, PaymentItem, TenantLedgerItem } from "@/lib/types";
import type { MeterUnit } from "@/lib/water-readings";
import { PhotoForm, ReadingRow, type Save } from "./FieldWork";
import { PayableCard } from "./PayableCard";
import { SetWaterBillModal } from "./WaterLedgerTable";
import { PhotoCompare } from "./PhotoCompare";
import { TenantStatusPill } from "./TenantStatusPill";
import { Field, MoneyRow, Pill, api, card, errorText, field, primaryButton, quietButton } from "./ui-kit";

const TABS = [
  { id: "overview", label: "Overview" },
  { id: "payments", label: "Payments" },
  { id: "water", label: "Water" },
  { id: "documents", label: "Agreement & photos" },
] as const;
type Tab = (typeof TABS)[number]["id"];

const LINK_STATUS: Record<string, { tone: "good" | "warn" | "bad" | "neutral"; label: string }> = {
  sent: { tone: "good", label: "Sent on WhatsApp" },
  sending: { tone: "warn", label: "Sending" },
  failed: { tone: "bad", label: "Not delivered" },
  skipped_no_phone: { tone: "bad", label: "No valid phone number" },
  "": { tone: "neutral", label: "Not sent yet" },
};

export interface UnitDrawerProps {
  tenant: TenantLedgerItem;
  payments: PaymentItem[];
  voidedPayments: PaymentItem[];
  inspection: HouseInspectionItem | null;
  /** The unit's newest tenancy agreement. */
  agreement: AgreementItem | null;
  period: string;
  /** Owner and office manager: split, move, void, move-out, payment plans. */
  canManage: boolean;
  sendingLink: boolean;
  onClose: () => void;
  onChanged: () => Promise<void>;
  onRecordPayment: () => void;
  /** Opens the payment modal preset to the Water Bill charge type. */
  onRecordWaterPayment?: () => void;
  onEdit: () => void;
  onMessage: () => void;
  onMoveOut: () => void;
  onLockout: () => void;
  onReceipt: (payment: PaymentItem) => void;
  onSplit: (payment: PaymentItem) => void;
  onReassign: (payment: PaymentItem) => void;
  onVoid: (payment: PaymentItem) => void;
  onOpenAgreement: (agreementId: string) => void;
  onShowAgreements: () => void;
  onSendLink: () => void;
  onManageLinks: () => void;
}

export function thermalReceiptHref(paymentId: string): string {
  return `/print/thermal/${encodeURIComponent(paymentId)}`;
}

export function UnitDrawer(props: UnitDrawerProps) {
  const { tenant, onClose } = props;
  const [tab, setTab] = useState<Tab>("overview");
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    panel.current?.focus({ preventScroll: true });
    return () => {
      document.body.style.overflow = overflow;
      opener?.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // A receipt or edit dialog on top handles its own Escape.
      if (event.key !== "Escape" || document.querySelectorAll("[role=dialog]").length > 1) return;
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const occupied = tenant.status === "active" || tenant.status === "notice";
  return (
    <div className="no-print fixed inset-0 z-40 flex justify-end bg-slate-950/40" onClick={onClose}>
      <div
        ref={panel}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={`Unit ${tenant.unitNumber}, ${tenant.fullName}`}
        onClick={(event) => event.stopPropagation()}
        style={{ outline: "none" }}
        className="flex h-full w-full max-w-xl flex-col bg-canvas shadow-2xl"
      >
        <header className="bg-forest px-4 pt-4 text-white sm:px-5">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-xl font-bold break-words">
                Unit {tenant.unitNumber}
                {occupied ? `, ${tenant.fullName}` : ""}
              </h2>
              <p className="mt-0.5 mb-1.5 text-sm text-emerald-100">{tenant.plotName}</p>
              <TenantStatusPill tenant={tenant} />
            </div>
            <button
              type="button"
              aria-label="Close"
              onClick={onClose}
              className="tap-target inline-flex shrink-0 items-center justify-center rounded-lg hover:bg-white/10"
            >
              <X className="h-5 w-5" aria-hidden />
            </button>
          </div>
          <div role="tablist" aria-label="Unit details" className="no-scrollbar mt-2 flex gap-1 overflow-x-auto">
            {TABS.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={tab === item.id}
                onClick={() => setTab(item.id)}
                className={`min-h-11 shrink-0 border-b-[3px] px-2.5 text-sm font-semibold ${
                  tab === item.id ? "border-white text-white" : "border-transparent text-emerald-100 hover:text-white"
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
        </header>
        <div role="tabpanel" className="flex-1 space-y-3 overflow-y-auto overscroll-contain p-4 sm:p-5">
          {tab === "overview" ? <Overview {...props} occupied={occupied} /> : null}
          {tab === "payments" ? <Payments {...props} occupied={occupied} /> : null}
          {tab === "water" ? <Water {...props} occupied={occupied} /> : null}
          {tab === "documents" ? (
            <>
              <Agreement {...props} occupied={occupied} />
              <Photos {...props} occupied={occupied} />
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}

type SectionProps = UnitDrawerProps & { occupied: boolean };

function Overview(props: SectionProps) {
  const {
    tenant,
    period,
    occupied,
    canManage,
    onRecordPayment,
    onEdit,
    onMessage,
    onMoveOut,
    onLockout,
    onChanged,
  } = props;
  if (!occupied) {
    return (
      <div className={card}>
        <p className="font-semibold text-slate-900">This unit is vacant.</p>
        <p className="mt-1 text-sm text-slate-600">
          Rent is set at {formatKES(tenant.monthlyRent)} a month. Edit the unit to add its next tenant.
        </p>
        <button type="button" className={`${primaryButton} mt-3`} onClick={onEdit}>
          Add tenant
        </button>
      </div>
    );
  }
  return (
    <>
      <PayableCard payable={tenant.payable} period={period} />
      <div className="grid grid-cols-2 gap-2">
        <button type="button" className={primaryButton} onClick={onRecordPayment}>
          Record payment
        </button>
        <button type="button" className={quietButton} onClick={onMessage}>
          Send message
        </button>
        <button type="button" className={quietButton} onClick={onEdit}>
          Edit tenant
        </button>
        {tenant.lockoutActive || tenant.balanceForPeriod > 0 ? (
          <button type="button" className={quietButton} onClick={onLockout}>
            {tenant.lockoutActive ? "Remove lockout" : "Lock out"}
          </button>
        ) : null}
      </div>
      <Portal {...props} />
      <div className={card}>
        <div className="divide-y divide-hairline">
          <MoneyRow
            label="Phone"
            value={tenant.phone ? formatPhoneDisplay(tenant.phone) : "Not on file"}
          />
          <MoneyRow label="ID number" value={tenant.idNumber || "Not on file"} />
          <MoneyRow label="Moved in" value={tenant.moveInDate ? formatShortDate(tenant.moveInDate) : "Not on file"} />
          <MoneyRow
            label={tenant.collectionMode === "direct_to_landlord" ? "Deposit, held by the landlord" : "Deposit held in trust"}
            value={formatKES(tenant.depositOnFile)} />
          {tenant.lockoutActive ? (
            <MoneyRow label="Lockout penalty" value={formatKES(tenant.lockoutPenaltyDue)} />
          ) : null}
          {tenant.createdByName ? <MoneyRow label="Added by" value={tenant.createdByName} /> : null}
        </div>
        {tenant.notes ? <p className="mt-2 text-sm whitespace-pre-line text-slate-600">{tenant.notes}</p> : null}
      </div>
      {canManage ? (
        <>
          <PaymentPlan tenant={tenant} onChanged={onChanged} />
          <div className={card}>
            <h3 className="font-semibold text-slate-900">Move-out</h3>
            <p className="mt-1 text-sm text-slate-600">
              Take the photos, settle the deposit, sign, and hand the unit back.
            </p>
            <button type="button" className={`${quietButton} mt-3`} onClick={onMoveOut}>
              Initiate Move-Out / Vacate
            </button>
          </div>
        </>
      ) : null}
    </>
  );
}

function PaymentPlan({ tenant, onChanged }: { tenant: TenantLedgerItem; onChanged: () => Promise<void> }) {
  const [active, setActive] = useState(tenant.paymentPlanActive);
  const [note, setNote] = useState(tenant.paymentPlanNote);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const changed = active !== tenant.paymentPlanActive || note.trim() !== tenant.paymentPlanNote;

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api(`/api/tenants/${encodeURIComponent(tenant.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ paymentPlanActive: active, paymentPlanNote: note.trim() }),
      });
      await onChanged();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={save} className={card}>
      <label className="flex min-h-11 items-center gap-3 font-semibold text-slate-900">
        <input
          type="checkbox"
          className="h-5 w-5 shrink-0 accent-emerald-800"
          checked={active}
          onChange={(event) => setActive(event.target.checked)}
        />
        Payment Plan / Pause Lockout Penalty
      </label>
      <p className="text-sm text-slate-600">
        While this is on, the automatic lockout penalty is never added to this tenant.
      </p>
      {active ? (
        <div className="mt-3">
          <Field label="What was agreed">
            <input
              className={field}
              maxLength={300}
              value={note}
              placeholder="For example, KES 2,000 every Friday"
              onChange={(event) => setNote(event.target.value)}
            />
          </Field>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="mt-2 text-sm font-medium text-rose-700">
          {error}
        </p>
      ) : null}
      {changed ? (
        <button className={`${primaryButton} mt-3`} disabled={busy}>
          {busy ? "Saving…" : "Save payment plan"}
        </button>
      ) : null}
    </form>
  );
}

function Payments({
  payments,
  voidedPayments,
  occupied,
  canManage,
  onRecordPayment,
  onReceipt,
  onSplit,
  onReassign,
  onVoid,
}: SectionProps) {
  const small = "inline-flex min-h-11 items-center px-1 text-sm font-semibold underline-offset-2 hover:underline";
  return (
    <>
      {occupied ? (
        <button type="button" className={`${primaryButton} w-full`} onClick={onRecordPayment}>
          Record payment
        </button>
      ) : null}
      {payments.length === 0 ? <p className={`${card} text-sm text-slate-600`}>No payments recorded yet.</p> : null}
      {payments.map((payment) => (
        <article key={payment.id} className={card}>
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="font-semibold text-slate-900">
                {chargeLabel(payment)}, {formatPeriodLabel(payment.billingPeriod)}
              </p>
              <p className="num text-sm break-words text-slate-600">
                {[formatShortDate(payment.paymentDate), payment.mpesaCode || payment.paymentMethod]
                  .filter(Boolean)
                  .join(", ")}
              </p>
              {payment.createdByName ? (
                <p className="text-sm text-slate-500">Recorded by {payment.createdByName}</p>
              ) : null}
            </div>
            <p className="num shrink-0 font-bold text-collected">{formatKES(payment.amount)}</p>
          </div>
          <div className="mt-1 flex flex-wrap gap-x-4 text-forest">
            <a className={small} href={thermalReceiptHref(payment.id)} target="_blank" rel="noopener">
              80mm receipt
            </a>
            <button type="button" className={small} onClick={() => onReceipt(payment)}>
              A4 receipt
            </button>
            {canManage ? (
              <>
                <button type="button" className={small} onClick={() => onSplit(payment)}>
                  Edit / split
                </button>
                <button type="button" className={small} onClick={() => onReassign(payment)}>
                  Reassign unit
                </button>
                <button type="button" className={`${small} text-rose-700`} onClick={() => onVoid(payment)}>
                  Void
                </button>
              </>
            ) : null}
          </div>
        </article>
      ))}
      {voidedPayments.length > 0 ? (
        <details className={card}>
          <summary className="cursor-pointer text-sm font-semibold text-slate-700">
            Voided payments ({voidedPayments.length})
          </summary>
          <div className="mt-2 divide-y divide-hairline">
            {voidedPayments.map((payment) => (
              <MoneyRow
                key={payment.id}
                label={payment.mpesaCode || payment.paymentMethod}
                note={[formatShortDate(payment.paymentDate), payment.voidReason].filter(Boolean).join(", ")}
                value={formatKES(payment.amount)}
              />
            ))}
          </div>
        </details>
      ) : null}
    </>
  );
}

/** Saves straight to the server; the Field work screen is the offline route. */
async function saveNow(entry: Parameters<Save>[0]): Promise<void> {
  const result = await sendNow("/api", entry.path, entry.body);
  if (result.state === "refused") throw new Error(result.error);
  if (result.state === "offline") {
    throw new Error("No connection. Use Field work under Water Bills to save this offline.");
  }
}

function Water({
  tenant,
  occupied,
  onChanged,
  payments,
  onRecordPayment,
  onRecordWaterPayment,
  onReceipt,
}: SectionProps) {
  const [period, setPeriod] = useState(getCurrentPeriod);
  const [unit, setUnit] = useState<MeterUnit | null | undefined>();
  const [message, setMessage] = useState("");
  const [setBillOpen, setSetBillOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      const data = await api<{ units: MeterUnit[] }>(`/api/water-readings?period=${period}`);
      setUnit(data.units.find((item) => item.tenantId === tenant.id) ?? null);
      setMessage("");
    } catch (error) {
      setUnit(null);
      setMessage(errorText(error));
    }
  }, [period, tenant.id]);
  useEffect(() => {
    queueMicrotask(() => void load());
  }, [load]);

  // Water ledger (gross billed figures; paid applied arrears-first).
  const arrearsBf = tenant.waterArrearsBf ?? tenant.waterArrears ?? 0;
  const currentGross = tenant.waterCurrentGross ?? tenant.currentWaterBill ?? 0;
  const waterPaid = tenant.waterPaid ?? 0;
  const waterBalance = tenant.waterBalance ?? tenant.waterTotalDue ?? 0;
  const modeMetric =
    tenant.waterCurrentMode === "metered"
      ? "Metered"
      : tenant.waterCurrentMode === "shared"
        ? "Shared Split"
        : tenant.waterCurrentMode === "direct"
          ? "Direct Amount"
          : waterEntryModeLabel(tenant.waterBillingMode || tenant.waterCurrentMode || "");
  const statusLabel =
    tenant.waterStatus === "credit"
      ? "Credit"
      : tenant.waterStatus === "arrears"
        ? "Arrears"
        : "Paid";
  const lastWaterPayment = [...payments]
    .filter((payment) => waterCredit(payment) > 0)
    .sort((a, b) => `${b.paymentDate} ${b.createdAt}`.localeCompare(`${a.paymentDate} ${a.createdAt}`))[0];

  if (!occupied) return <p className={`${card} text-sm text-slate-600`}>Readings start when a tenant moves in.</p>;
  return (
    <>
      <div className={card}>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-extrabold text-slate-900">Water ledger</h3>
          <span className="flex items-center gap-1.5">
            <span
              className={`inline-block rounded-full border px-2 py-0.5 text-[10px] font-extrabold ${
                modeMetric === "Metered"
                  ? "border-teal-200 bg-teal-50 text-teal-800"
                  : modeMetric === "Shared Split"
                    ? "border-violet-200 bg-violet-50 text-violet-800"
                    : "border-sky-200 bg-sky-50 text-sky-800"
              }`}
              title={
                tenant.waterBillingModeOverride
                  ? `Unit pinned to ${modeMetric} entry (plot default ${tenant.waterBillingMode === "metered" ? "Metered" : "Direct Amount"})`
                  : `Plot default entry mode: ${tenant.waterBillingMode === "metered" ? "Metered" : "Direct Amount"}`
              }
            >
              {modeMetric}
            </span>
            <span
              className={`inline-block rounded-full border px-2 py-0.5 text-[10px] font-extrabold uppercase ${
                statusLabel === "Credit"
                  ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                  : statusLabel === "Arrears"
                    ? "border-amber-200 bg-amber-50 text-amber-800"
                    : "border-slate-200 bg-slate-50 text-slate-600"
              }`}
            >
              {statusLabel}
            </span>
          </span>
        </div>
        <MoneyRow label="Water Arrears B/F" value={formatKES(arrearsBf)} />
        <MoneyRow
          label="Current month water bill"
          note={tenant.waterBillingMonth ? formatPeriodLabel(tenant.waterBillingMonth) : undefined}
          value={formatKES(currentGross)}
        />
        <MoneyRow label="Total water due" value={formatKES(arrearsBf + currentGross)} />
        <MoneyRow label="Water paid" value={formatKES(waterPaid)} />
        <MoneyRow
          label="Water balance"
          value={waterBalance < 0 ? `CR ${formatKES(-waterBalance)}` : formatKES(waterBalance)}
          strong
        />
        <p className="mt-2 text-[11px] text-slate-500">
          {tenant.lastWaterMpesaCode || tenant.lastWaterPaymentDate ? (
            <>
              Last water M-Pesa:{" "}
              <span className="font-mono font-bold text-slate-700">
                {tenant.lastWaterMpesaCode || "—"}
              </span>
              {tenant.lastWaterPaymentDate
                ? ` · ${formatShortDate(tenant.lastWaterPaymentDate)}`
                : ""}
            </>
          ) : (
            "No water payment yet."
          )}
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            className={primaryButton}
            onClick={() => (onRecordWaterPayment ?? onRecordPayment)()}
          >
            + Post Water Payment
          </button>
          <button type="button" className={quietButton} onClick={() => setSetBillOpen(true)}>
            Set Water Bill
          </button>
          {lastWaterPayment ? (
            <>
              <button
                type="button"
                className={quietButton}
                onClick={() => onReceipt(lastWaterPayment)}
              >
                Receipt (A4)
              </button>
              <a className={quietButton} href={thermalReceiptHref(lastWaterPayment.id)} target="_blank" rel="noopener noreferrer">
                Receipt (80mm)
              </a>
            </>
          ) : null}
        </div>
      </div>
      {setBillOpen && (
        <SetWaterBillModal
          tenant={tenant}
          onClose={() => setSetBillOpen(false)}
          onSaved={async () => {
            setSetBillOpen(false);
            await onChanged();
          }}
          onToast={(type, text) => setMessage(type === "error" ? text : "")}
        />
      )}
      <div className={card}>
        <Field label="Reading for">
          <input
            type="month"
            className={field}
            max={getCurrentPeriod()}
            value={period}
            onChange={(event) => event.target.value && setPeriod(event.target.value)}
          />
        </Field>
        {unit && !unit.shared ? (
          <div className="mt-2 divide-y divide-hairline">
            <MoneyRow label="Previous reading" value={unit.previousReading === null ? "Not taken" : String(unit.previousReading)} />
            <MoneyRow label="Current reading" value={unit.currentReading === null ? "Not taken" : String(unit.currentReading)} />
          </div>
        ) : null}
      </div>
      {unit === undefined ? <p className="text-sm text-slate-600">Loading…</p> : null}
      {unit?.shared ? (
        <p className={`${card} text-sm text-slate-600`}>
          This plot is billed from one shared meter, so units have no readings of their own.
        </p>
      ) : unit ? (
        <ReadingRow
          key={`${period}-${unit.currentReading}`}
          unit={unit}
          period={period}
          canCorrectPrevious
          onSave={async (entry) => {
            await saveNow(entry);
            await Promise.all([load(), onChanged()]);
          }}
        />
      ) : null}
      {unit === null ? (
        <p className={`${card} text-sm text-slate-600`}>{message || "This unit has no water meter reading to take."}</p>
      ) : null}
    </>
  );
}

const AGREEMENT_STAGE: Record<AgreementItem["workflowStage"], string> = {
  draft: "Draft",
  pending_caretaker: "Waiting for the caretaker",
  pending_agent: "Waiting for the agency",
  pending_landlord: "Waiting for the landlord",
  pending_tenant: "Waiting for the tenant",
  executed: "Signed",
};

function Agreement({ agreement, occupied, onOpenAgreement, onShowAgreements }: SectionProps) {
  if (!agreement) {
    return occupied ? (
      <div className={card}>
        <h3 className="font-semibold text-slate-900">Tenancy agreement</h3>
        <p className="mt-1 text-sm text-slate-600">This tenant has no agreement yet.</p>
        <button type="button" className={`${quietButton} mt-3`} onClick={onShowAgreements}>
          Go to Agreements
        </button>
      </div>
    ) : null;
  }
  const signed = agreement.workflowStage === "executed" || Boolean(agreement.signedFileUrl);
  const signedOn = agreement.tenantSignedAt || agreement.signedAt;
  return (
    <div className={card}>
      <div className="flex items-center justify-between gap-3">
        <h3 className="font-semibold text-slate-900">Tenancy agreement</h3>
        <Pill tone={signed ? "good" : "warn"}>{signed ? "Signed" : AGREEMENT_STAGE[agreement.workflowStage]}</Pill>
      </div>
      <div className="mt-1 divide-y divide-hairline">
        <MoneyRow
          label="Term"
          value={[agreement.startDate, agreement.endDate].filter(Boolean).map(formatShortDate).join(" to ") || "Not set"}
        />
        <MoneyRow label="Tenant signed" value={signedOn ? formatShortDate(signedOn) : "Not yet"} />
      </div>
      <button type="button" className={`${quietButton} mt-3`} onClick={() => onOpenAgreement(agreement.id)}>
        Open agreement
      </button>
    </div>
  );
}

function Photos({ tenant, inspection, occupied, onChanged }: SectionProps) {
  return (
    <>
      <PhotoCompare photos={(inspection?.photos ?? []).map((photo) => ({ ...photo, url: photo.photoUrl }))} />
      {occupied ? (
        <PhotoForm
          units={[
            {
              tenantId: tenant.id,
              unitNumber: tenant.unitNumber,
              plotName: tenant.plotName,
              tenantName: tenant.fullName,
            },
          ]}
          onSave={async (entry) => {
            await saveNow(entry);
            await onChanged();
          }}
        />
      ) : null}
    </>
  );
}

function Portal({ tenant, occupied, canManage, sendingLink, onSendLink, onManageLinks }: SectionProps) {
  if (!occupied) return <p className={`${card} text-sm text-slate-600`}>Only current tenants have a portal link.</p>;
  const status = LINK_STATUS[tenant.portalLinkStatus] ?? LINK_STATUS[""];
  return (
    <div className={card}>
      <div className="flex items-center justify-between gap-3">
        <h3 className="font-semibold text-slate-900">Private portal link</h3>
        <Pill tone={status.tone}>{status.label}</Pill>
      </div>
      {tenant.portalLinkSentAt && tenant.portalLinkStatus === "sent" ? (
        <p className="mt-1 text-sm text-slate-600">Sent {formatShortDate(tenant.portalLinkSentAt)}</p>
      ) : null}
      {tenant.portalLinkError ? <p className="mt-1 text-sm text-rose-700">{tenant.portalLinkError}</p> : null}
      {canManage ? (
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className={primaryButton} disabled={sendingLink} onClick={onSendLink}>
            {sendingLink ? "Sending…" : tenant.portalLinkStatus === "sent" ? "Send it again" : "Send link on WhatsApp"}
          </button>
          <button type="button" className={quietButton} onClick={onManageLinks}>
            Manage links
          </button>
        </div>
      ) : null}
    </div>
  );
}
