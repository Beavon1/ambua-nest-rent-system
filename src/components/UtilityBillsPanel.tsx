"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCopy,
  Loader2,
  RefreshCw,
  Send,
  Zap,
} from "lucide-react";

/**
 * Utilities / Billing editor — water & KPLC electricity, scoped by agency.
 *
 * Three views behind one panel (Settings → Payments & Rails):
 *
 *   Bills      — plot metering modes (shared master meter / individual
 *                submeter; prepaid token / postpaid individual / postpaid
 *                shared split), shared-bill capture with the exact
 *                `Total ÷ Units = Share` formula, per-unit bill amounts and
 *                M-Pesa payment-proof paste (water + postpaid power only).
 *   Readings   — the caretaker/office end-of-month reading sheet: saved KPLC
 *                account / meter numbers with one-tap copy for `*977#`
 *                self-service lookup, previous readings, and current-reading
 *                entry that calculates consumption and charges automatically.
 *   Dispatch   — the itemized tenant utility bill message per tenant with
 *                one-click WhatsApp send / copy and a batch
 *                "Send All Plot Utility Bills" launcher, tracking
 *                unsent → sent → resent per tenant per billing period.
 *
 * The panel never computes commission: rent is the only commissionable line,
 * water and power are pass-through, and that rule lives server-side.
 * Prepaid-token units are reference-only: no bill input, no proof, no power
 * line in the dispatch message.
 */

interface UnitBillRow {
  id: string;
  kind: string;
  billingPeriod: string;
  mode: string;
  meterNo: string;
  accountNo: string;
  prevReading: number | null;
  currReading: number | null;
  unitsConsumed: number;
  ratePerUnit: number;
  amount: number;
  splitFormula: string;
  dueDate: string;
  paidAmount: number;
  txCode: string;
  destinationAccount: string;
  payerName: string;
  paidAt: string;
  proofStatus: string;
}

interface UnitBill {
  tenantId: string;
  tenantName: string;
  unitNumber: string;
  phone: string;
  monthlyRent: number;
  rent: number;
  rentArrears: number;
  penalty: number;
  totalDue: number;
  waterMode: string;
  powerMode: string;
  water: {
    currentBill: number;
    arrears: number;
    totalDue: number;
    meterNo: string;
    responsibilityLabel: string;
    tenantPayable: boolean;
    mode: string;
    modeOverride: string;
    meterOverride: string;
    accountOverride: string;
    /** Water entry mode behind the open bill: direct | metered | shared. */
    entryMode?: string;
    entryModeOverride?: string;
    billingModeOverride?: string;
    currentMode?: string;
    unitBill: UnitBillRow | null;
  };
  power: {
    currentBill: number;
    arrears: number;
    totalDue: number;
    billingMonth: string;
    meterNo: string;
    token: string;
    responsibilityLabel: string;
    tenantPayable: boolean;
    mode: string;
    modeOverride: string;
    accountNo: string;
    referenceOnly: boolean;
    unitBill: UnitBillRow | null;
  };
  dispatch: { status: string; dispatchCount: number; dispatchedAt: string };
}

interface PeriodRow {
  id: string;
  kind: string;
  billingPeriod: string;
  mode: string;
  masterTotal: number;
  masterPrevReading: number | null;
  masterCurrReading: number | null;
  splitMethod: string;
  kplcAccountNo: string;
  kplcMeterNo: string;
  dueDate: string;
  source: string;
  rawSms: string;
  tokenRef: string;
  tokenUnits: number;
}

interface PlotInfo {
  id: string;
  name: string;
  waterResponsibility: string;
  powerResponsibility: string;
  waterMode: string;
  powerMode: string;
  /** Plot default water entry mode: direct | metered. */
  waterBillingMode?: string;
  waterPaybillBusinessNo: string;
  waterPaybillAccountNo: string;
}

interface PlotOption {
  id: string;
  name: string;
}

interface KplcParsed {
  accountNo: string;
  meterNo: string;
  prevReading: number | null;
  currReading: number | null;
  billTotal: number | null;
  dueDate: string | null;
  billingPeriod: string | null;
  found: Record<string, boolean>;
}

interface DispatchResult {
  tenantId: string;
  ok: boolean;
  delivery: string;
  error: string;
  message: string;
  waLinkTo: string;
  status: string;
  totalDue: number;
}

type Tab = "bills" | "readings" | "dispatch";

interface SharedEntry {
  masterTotal: string;
  prev: string;
  curr: string;
  splitMethod: "equal" | "custom";
  dueDate: string;
  accountNo: string;
  meterNo: string;
  rawSms: string;
  /** Shared prepaid token meter: token reference notes + kWh bought. */
  tokenRef: string;
  tokenUnits: string;
  weights: Record<string, string>;
}

interface TokenLogRow {
  id: string;
  tenantId: string;
  mode: string;
  meterNo: string;
  tokenNo: string;
  amount: number;
  unitsKwh: number;
  billingPeriod: string;
  purchasedAt: string;
  notes: string;
  createdBy: string;
}

interface ReadingEntry {
  prev: string;
  curr: string;
  rate: string;
  amount: string;
  accountNo: string;
  meterNo: string;
}

const cardClass =
  "rounded-xl border border-slate-200 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]";
const labelClass = "mb-1 block text-[10px] font-bold uppercase tracking-wide text-slate-500";
const inputClass =
  "w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[12px] text-slate-800 outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-200 disabled:bg-slate-100";

const WATER_MODE_OPTIONS = [
  { value: "individual_submeter", label: "Individual submeter" },
  { value: "shared_master_meter", label: "Shared master meter (split)" },
];
/** Water ENTRY mode (how the charge is typed in) — orthogonal to metering. */
const WATER_ENTRY_OPTIONS = [
  { value: "direct", label: "Direct Amount" },
  { value: "metered", label: "Meter Reading" },
];
const POWER_MODE_OPTIONS = [
  { value: "individual_token", label: "Prepaid token — own meter (reference)" },
  { value: "shared_token_split", label: "Prepaid token — shared meter (split)" },
  { value: "individual_postpaid", label: "Postpaid individual" },
  { value: "shared_postpaid_split", label: "Postpaid shared (split)" },
];

/**
 * The four canonical power modes are mirrored here (a client component must
 * never import the server billing lib). Legacy names map onto them so an old
 * saved override or an API response from before migration 0010 still compares
 * correctly.
 */
const LEGACY_POWER_MODE_MAP: Record<string, string> = {
  prepaid_token: "individual_token",
  postpaid_individual: "individual_postpaid",
  postpaid_shared_split: "shared_postpaid_split",
};

function normPowerMode(raw: string | null | undefined): string {
  const value = (raw ?? "").trim();
  if (!value) return "individual_postpaid";
  return LEGACY_POWER_MODE_MAP[value] ?? value;
}

/** Own prepaid token meter — reference only, never billed. */
function isIndividualTokenMode(raw: string | null | undefined): boolean {
  return normPowerMode(raw) === "individual_token";
}

/** The plot's shared prepaid token meter — the period spend is split. */
function isSharedTokenMode(raw: string | null | undefined): boolean {
  return normPowerMode(raw) === "shared_token_split";
}

/** Any shared master mode (postpaid bill or prepaid token spend). */
function isSharedPowerModeUi(raw: string | null | undefined): boolean {
  const mode = normPowerMode(raw);
  return mode === "shared_postpaid_split" || mode === "shared_token_split";
}

function money(value: number) {
  const n = Number(value) || 0;
  const decimals = Math.abs(n - Math.round(n)) > 0.005 ? 2 : 0;
  return `KES ${n.toLocaleString("en-KE", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: 2,
  })}`;
}

function waLink(phone: string, text: string) {
  const digits = (phone ?? "").replace(/\D/g, "");
  const msisdn = digits.startsWith("254")
    ? digits
    : digits.startsWith("0")
      ? `254${digits.slice(1)}`
      : digits;
  return `https://wa.me/${msisdn}?text=${encodeURIComponent(text)}`;
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to the textarea path
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "absolute";
    area.style.left = "-9999px";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

function currentPeriod(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

/** POST helper — module-level because it reads no component state. */
async function post(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = await fetch("/api/utilities", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await res.json()) as Record<string, unknown> & { error?: string };
  if (!res.ok) {
    const message = typeof data.error === "string" ? data.error : "Request failed";
    const err = new Error(message) as Error & { status?: string; statusLabel?: string };
    err.status = typeof data.status === "string" ? data.status : "";
    err.statusLabel = typeof data.statusLabel === "string" ? data.statusLabel : "";
    throw err;
  }
  return data;
}

const PROOF_LABELS: Record<string, string> = {
  verified_full: "Verified — full payment",
  partial_payment: "Partial payment",
  overpaid: "Overpaid",
  duplicate: "Duplicate code",
  amount_mismatch: "Amount mismatch",
};

const DISPATCH_LABELS: Record<string, string> = {
  unsent: "Unsent",
  sent: "Sent",
  resent: "Resent",
};

function proofBadgeClass(status: string): string {
  switch (status) {
    case "verified_full":
      return "bg-emerald-50 text-emerald-700 border-emerald-200";
    case "partial_payment":
      return "bg-amber-50 text-amber-700 border-amber-200";
    case "overpaid":
      return "bg-sky-50 text-sky-700 border-sky-200";
    case "amount_mismatch":
    case "duplicate":
      return "bg-rose-50 text-rose-700 border-rose-200";
    default:
      return "bg-slate-50 text-slate-600 border-slate-200";
  }
}

function dispatchBadgeClass(status: string): string {
  if (status === "sent") return "bg-emerald-50 text-emerald-700 border-emerald-200";
  if (status === "resent") return "bg-sky-50 text-sky-700 border-sky-200";
  return "bg-slate-50 text-slate-500 border-slate-200";
}

export function UtilityBillsPanel() {
  const [plots, setPlots] = useState<PlotOption[]>([]);
  const [plotId, setPlotId] = useState("");
  const [billingPeriod, setBillingPeriod] = useState(currentPeriod());
  const [plot, setPlot] = useState<PlotInfo | null>(null);
  const [periods, setPeriods] = useState<{ water: PeriodRow | null; power: PeriodRow | null }>({
    water: null,
    power: null,
  });
  const [units, setUnits] = useState<UnitBill[]>([]);
  const [responsibility, setResponsibility] = useState({ water: "", power: "" });
  const [modes, setModes] = useState({
    water: "individual_submeter",
    power: "individual_postpaid",
  });
  /** Plot default water entry mode for new bills (Direct Amount by default). */
  const [waterEntryMode, setWaterEntryMode] = useState<"direct" | "metered">("direct");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [canSetResponsibility, setCanSetResponsibility] = useState(false);
  const [canSetModes, setCanSetModes] = useState(false);
  const [canSetBills, setCanSetBills] = useState(true);
  const [tab, setTab] = useState<Tab>("bills");

  const [draft, setDraft] = useState<
    Record<string, { amount: string; meterNo: string; token: string; prepaidMeter: string }>
  >({});

  // Shared-bill capture drafts, keyed by kind.
  const [shared, setShared] = useState<Record<string, SharedEntry>>({
    water: {
      masterTotal: "",
      prev: "",
      curr: "",
      splitMethod: "equal",
      dueDate: "",
      accountNo: "",
      meterNo: "",
      rawSms: "",
      tokenRef: "",
      tokenUnits: "",
      weights: {},
    },
    power: {
      masterTotal: "",
      prev: "",
      curr: "",
      splitMethod: "equal",
      dueDate: "",
      accountNo: "",
      meterNo: "",
      rawSms: "",
      tokenRef: "",
      tokenUnits: "",
      weights: {},
    },
  });

  // Reading-sheet drafts: key `${tenantId}:${kind}`.
  const [readings, setReadings] = useState<Record<string, ReadingEntry>>({});

  // Payment-proof paste: one open panel at a time.
  const [proof, setProof] = useState<{
    tenantId: string;
    kind: "water" | "power";
    text: string;
    expected: string;
    busy: boolean;
    result: string;
    status: string;
    /** Destination the money reached, read from the SMS (`KPLC Postpaid` …). */
    destination: string;
    /** Non-fatal advisory — e.g. paid to the wrong rail for this bill. */
    warning: string;
  } | null>(null);

  const [kplcPaste, setKplcPaste] = useState<{ text: string; busy: boolean }>({
    text: "",
    busy: false,
  });

  const [previews, setPreviews] = useState<Record<string, string>>({});
  const [dispatchBusy, setDispatchBusy] = useState("");

  /** KPLC prepaid token purchases logged for this plot + period. */
  const [tokenLogs, setTokenLogs] = useState<TokenLogRow[]>([]);
  const [tokenDraft, setTokenDraft] = useState({
    tenantId: "",
    meterNo: "",
    tokenNo: "",
    amount: "",
    unitsKwh: "",
    purchasedAt: "",
    notes: "",
  });

  const effectiveWaterMode = useCallback(
    (unit: UnitBill) =>
      ["shared_master_meter", "individual_submeter"].includes(unit.water.modeOverride)
        ? unit.water.modeOverride
        : unit.waterMode || "individual_submeter",
    []
  );
  const effectivePowerMode = useCallback(
    (unit: UnitBill) =>
      ["individual_token", "shared_token_split", "individual_postpaid", "shared_postpaid_split"].includes(
        normPowerMode(unit.power.modeOverride)
      ) && unit.power.modeOverride
        ? normPowerMode(unit.power.modeOverride)
        : normPowerMode(unit.powerMode),
    []
  );

  const loadPlots = useCallback(async () => {
    const res = await fetch("/api/plots", { cache: "no-store" });
    if (!res.ok) return;
    const data = (await res.json()) as { plots?: PlotOption[] } | PlotOption[];
    const list = Array.isArray(data) ? data : (data.plots ?? []);
    setPlots(list.map((item) => ({ id: item.id, name: item.name })));
    if (!plotId && list.length) setPlotId(list[0].id);
  }, [plotId]);

  const loadPlot = useCallback(async (id: string, period: string) => {
    if (!id) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/utilities?plotId=${encodeURIComponent(id)}&billingPeriod=${encodeURIComponent(period)}`,
        { cache: "no-store" }
      );
      if (!res.ok) throw new Error("Failed to load utility bills");
      const data = (await res.json()) as {
        units?: UnitBill[];
        plot?: PlotInfo;
        periods?: { water: PeriodRow | null; power: PeriodRow | null };
        canSetResponsibility?: boolean;
        canSetModes?: boolean;
        canSetBills?: boolean;
        tokenLogs?: TokenLogRow[];
      };
      setUnits(data.units ?? []);
      setPlot(data.plot ?? null);
      setPeriods(data.periods ?? { water: null, power: null });
      setResponsibility({
        water: data.plot?.waterResponsibility || "",
        power: data.plot?.powerResponsibility || "",
      });
      setModes({
        water: data.plot?.waterMode || "individual_submeter",
        power: normPowerMode(data.plot?.powerMode),
      });
      setWaterEntryMode(data.plot?.waterBillingMode === "metered" ? "metered" : "direct");
      setCanSetResponsibility(Boolean(data.canSetResponsibility));
      setCanSetModes(Boolean(data.canSetModes));
      setCanSetBills(data.canSetBills !== false);
      setTokenLogs(data.tokenLogs ?? []);
      setDraft({});
      setReadings({});
      setProof(null);
      setPreviews({});
      // Prefill shared drafts from any saved period capture.
      const fillShared = (kind: "water" | "power", period: PeriodRow | null) => {
        if (!period) return;
        setShared((prev) => ({
          ...prev,
          [kind]: {
            ...prev[kind],
            masterTotal: period.masterTotal ? String(period.masterTotal) : "",
            prev:
              period.masterPrevReading !== null && period.masterPrevReading !== undefined
                ? String(period.masterPrevReading)
                : "",
            curr:
              period.masterCurrReading !== null && period.masterCurrReading !== undefined
                ? String(period.masterCurrReading)
                : "",
            splitMethod: period.splitMethod === "custom" ? "custom" : "equal",
            dueDate: period.dueDate || "",
            accountNo: period.kplcAccountNo || "",
            meterNo: period.kplcMeterNo || "",
            rawSms: period.rawSms || "",
            tokenRef: period.tokenRef || "",
            tokenUnits: (period.tokenUnits ?? 0) > 0 ? String(period.tokenUnits) : "",
          },
        }));
      };
      fillShared("water", data.periods?.water ?? null);
      fillShared("power", data.periods?.power ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load utility bills");
    } finally {
      setLoading(false);
    }
  }, []);

  // Deferred so the first render is not blocked by three sequential setState
  // calls from inside the effect body (React Compiler lint rule).
  useEffect(() => {
    const timer = setTimeout(() => void loadPlots(), 0);
    return () => clearTimeout(timer);
  }, [loadPlots]);

  useEffect(() => {
    if (!plotId) return;
    const timer = setTimeout(() => void loadPlot(plotId, billingPeriod), 0);
    return () => clearTimeout(timer);
  }, [plotId, billingPeriod, loadPlot]);

  const reload = useCallback(() => {
    void loadPlot(plotId, billingPeriod);
  }, [loadPlot, plotId, billingPeriod]);

  const saveResponsibility = async (kind: "water" | "power") => {
    const value = responsibility[kind];
    if (!plotId || !value) return;
    setBusy(`resp-${kind}`);
    setError(null);
    setNotice(null);
    try {
      await post({ action: "set_responsibility", plotId, kind, responsibility: value });
      setNotice(`${kind === "water" ? "Water" : "Power"} billing responsibility updated.`);
      reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save responsibility");
    } finally {
      setBusy("");
    }
  };

  const saveModes = async () => {
    if (!plotId) return;
    setBusy("modes");
    setError(null);
    setNotice(null);
    try {
      await post({
        action: "set_modes",
        plotId,
        waterMode: modes.water,
        powerMode: modes.power,
        waterBillingMode: waterEntryMode,
      });
      setNotice("Metering modes and the default water entry mode updated for this plot.");
      reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save modes");
    } finally {
      setBusy("");
    }
  };

  const saveUnitMode = async (
    unit: UnitBill,
    kind: "water" | "power",
    value: string
  ) => {
    setBusy(`mode-${unit.tenantId}-${kind}`);
    setError(null);
    setNotice(null);
    try {
      await post({
        action: "set_unit_modes",
        tenantId: unit.tenantId,
        ...(kind === "water" ? { waterMode: value } : { powerMode: value }),
      });
      setNotice(
        `${unit.unitNumber}: ${value ? "mode override saved" : "back to plot default mode"}.`
      );
      reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save the unit mode");
    } finally {
      setBusy("");
    }
  };

  /** Per-unit water ENTRY override ("" = follow the plot default). */
  const saveUnitEntryMode = async (unit: UnitBill, value: string) => {
    setBusy(`entry-${unit.tenantId}`);
    setError(null);
    setNotice(null);
    try {
      await post({
        action: "set_unit_modes",
        tenantId: unit.tenantId,
        waterBillingModeOverride: value,
      });
      setNotice(
        `${unit.unitNumber}: water entry ${
          value === "metered"
            ? "pinned to Meter Reading"
            : value === "direct"
              ? "pinned to Direct Amount"
              : "back to the plot default entry mode"
        }.`
      );
      reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save the unit water entry mode");
    } finally {
      setBusy("");
    }
  };

  const savePower = async (unit: UnitBill) => {
    const entry = draft[unit.tenantId] ?? {
      amount: String(unit.power.currentBill || ""),
      meterNo: unit.power.meterNo,
      token: unit.power.token,
      prepaidMeter: unit.power.meterNo,
    };
    const powerMode = effectivePowerMode(unit);
    setBusy(unit.tenantId);
    setError(null);
    setNotice(null);
    try {
      if (isIndividualTokenMode(powerMode)) {
        await post({
          action: "set_prepaid_reference",
          tenantId: unit.tenantId,
          meterNo: entry.prepaidMeter ?? entry.meterNo ?? "",
        });
        setNotice(
          `Prepaid token meter saved as reference for unit ${unit.unitNumber} — no billing.`
        );
      } else {
        await post({
          action: "set_power",
          tenantId: unit.tenantId,
          amount: Number(entry.amount) || 0,
          meterNo: entry.meterNo,
          token: entry.token,
          billingMonth: billingPeriod,
        });
        setNotice(`Power bill saved for unit ${unit.unitNumber}.`);
      }
      reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save the power bill");
    } finally {
      setBusy("");
    }
  };

  const saveShared = async (kind: "water" | "power") => {
    if (!plotId) return;
    const entry = shared[kind];
    setBusy(`shared-${kind}`);
    setError(null);
    setNotice(null);
    try {
      const weights: Record<string, number> = {};
      if (entry.splitMethod === "custom") {
        // Only units on the shared meter take a share — weights for
        // overridden (individual / prepaid) units are ignored.
        for (const unit of units) {
          const onShared =
            kind === "water"
              ? effectiveWaterMode(unit) === "shared_master_meter"
              : isSharedPowerModeUi(effectivePowerMode(unit));
          if (!onShared) continue;
          const raw = entry.weights[unit.tenantId];
          const value = Number(raw ?? "1");
          weights[unit.tenantId] = Number.isFinite(value) && value > 0 ? value : 1;
        }
      }
      // A shared PREPAID token meter captures the period's token SPEND (that
      // is the master figure), so it goes through save_shared_token and keeps
      // the meter-reference notes + kWh.
      const tokenSplit =
        kind === "power" &&
        (sharedTokenPowerActive || isSharedTokenMode(plot?.powerMode || modes.power));
      const data = await post({
        action: tokenSplit ? "save_shared_token" : "save_shared_bill",
        plotId,
        kind,
        billingPeriod,
        masterTotal: Number(entry.masterTotal) || 0,
        masterPrevReading: entry.prev === "" ? undefined : Number(entry.prev),
        masterCurrReading: entry.curr === "" ? undefined : Number(entry.curr),
        splitMethod: entry.splitMethod,
        weightsJson: entry.splitMethod === "custom" ? JSON.stringify(weights) : undefined,
        accountNo: kind === "power" ? entry.accountNo : undefined,
        meterNo: kind === "power" ? entry.meterNo : undefined,
        tokenRef: tokenSplit ? entry.tokenRef || undefined : undefined,
        tokenUnits:
          tokenSplit && entry.tokenUnits !== "" ? Number(entry.tokenUnits) : undefined,
        powerSharedMode: tokenSplit ? "shared_token_split" : undefined,
        dueDate: entry.dueDate || undefined,
        rawSms: entry.rawSms || undefined,
      });
      const formula = typeof data.formula === "string" ? data.formula : "";
      const excluded = (Array.isArray(data.excluded) ? data.excluded : []) as Array<{
        unitNumber?: string;
      }>;
      const excludedNote = excluded.length
        ? ` Excluded (off the shared meter): ${excluded
            .map((row) => row.unitNumber || "—")
            .join(", ")}.`
        : "";
      const ready = Array.isArray(data.dispatches) ? data.dispatches.length : 0;
      setNotice(
        `${kind === "water" ? "Water" : tokenSplit ? "KPLC token" : "KPLC"} shared bill saved for ${billingPeriod}.${
          formula ? ` ${formula}.` : ""
        }${excludedNote}${
          ready > 0
            ? ` ${ready} itemized tenant bill message(s) are ready — open Dispatch to send them.`
            : ""
        }`
      );
      reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save the shared bill");
    } finally {
      setBusy("");
    }
  };

  const saveToken = async () => {
    if (!plotId) return;
    const tokenNo = tokenDraft.tokenNo.trim();
    if (!tokenNo) {
      setError("Enter the token number printed on the KPLC confirmation.");
      return;
    }
    setBusy("token-log");
    setError(null);
    setNotice(null);
    try {
      const data = await post({
        action: "log_token",
        plotId,
        tenantId: tokenDraft.tenantId || undefined,
        meterNo: tokenDraft.meterNo || undefined,
        tokenNo,
        amount: tokenDraft.amount !== "" ? Number(tokenDraft.amount) : 0,
        unitsKwh: tokenDraft.unitsKwh !== "" ? Number(tokenDraft.unitsKwh) : 0,
        purchasedAt: tokenDraft.purchasedAt || undefined,
        notes: tokenDraft.notes || undefined,
        billingPeriod,
      });
      const token = (data.token ?? {}) as { amount?: number; unitsKwh?: number };
      setNotice(
        `Token ${tokenNo} logged${tokenDraft.tenantId ? "" : " on the shared plot meter"} — ` +
          `${money(Number(token.amount) || 0)}${
            (Number(token.unitsKwh) || 0) > 0 ? `, ${token.unitsKwh} kWh` : ""
          }. Reference only: no charge was created.`
      );
      setTokenDraft({
        tenantId: tokenDraft.tenantId,
        meterNo: "",
        tokenNo: "",
        amount: "",
        unitsKwh: "",
        purchasedAt: "",
        notes: "",
      });
      reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to log the token");
    } finally {
      setBusy("");
    }
  };

  const parseKplc = async (target: "shared" | "reading") => {
    if (!kplcPaste.text.trim()) return;
    setKplcPaste((prev) => ({ ...prev, busy: true }));
    setError(null);
    setNotice(null);
    try {
      const data = await post({ action: "parse_kplc_sms", rawSms: kplcPaste.text });
      const parsed = data.parsed as KplcParsed | undefined;
      if (!parsed) throw new Error("Nothing was recognised in that message.");
      const found = Object.values(parsed.found || {}).some(Boolean);
      if (!found) {
        setError(
          data.warning
            ? String(data.warning)
            : "No KPLC fields were recognised — fill the form manually."
        );
        return;
      }

      if (target === "shared") {
        setShared((prev) => ({
          ...prev,
          power: {
            ...prev.power,
            accountNo: parsed.accountNo || prev.power.accountNo,
            meterNo: parsed.meterNo || prev.power.meterNo,
            prev:
              parsed.prevReading !== null && parsed.prevReading !== undefined
                ? String(parsed.prevReading)
                : prev.power.prev,
            curr:
              parsed.currReading !== null && parsed.currReading !== undefined
                ? String(parsed.currReading)
                : prev.power.curr,
            masterTotal:
              parsed.billTotal !== null && parsed.billTotal !== undefined
                ? String(parsed.billTotal)
                : prev.power.masterTotal,
            dueDate: parsed.dueDate || prev.power.dueDate,
            rawSms: kplcPaste.text,
          },
        }));
        if (parsed.billingPeriod) setBillingPeriod(parsed.billingPeriod);
        setNotice("KPLC bill parsed — check the highlighted fields and save.");
      } else {
        // Reading sheet: match a postpaid-INDIVIDUAL unit by account / meter
        // number — shared-split units are captured on the master bill card and
        // prepaid units take no readings at all.
        const match = units.find(
          (unit) =>
            normPowerMode(effectivePowerMode(unit)) === "individual_postpaid" &&
            ((parsed.accountNo &&
              (unit.power.accountNo === parsed.accountNo ||
                unit.power.unitBill?.accountNo === parsed.accountNo)) ||
              (parsed.meterNo &&
                (unit.power.meterNo === parsed.meterNo ||
                  unit.power.unitBill?.meterNo === parsed.meterNo)))
        );
        if (!match) {
          setError(
            `Parsed KPLC account ${parsed.accountNo || "—"} — no unit on this plot matches it yet.`
          );
          return;
        }
        const key = `${match.tenantId}:power`;
        setReadings((prev) => ({
          ...prev,
          [key]: {
            ...prev[key],
            prev:
              parsed.prevReading !== null && parsed.prevReading !== undefined
                ? String(parsed.prevReading)
                : prev[key]?.prev ?? "",
            curr:
              parsed.currReading !== null && parsed.currReading !== undefined
                ? String(parsed.currReading)
                : prev[key]?.curr ?? "",
            accountNo: parsed.accountNo || (prev[key]?.accountNo ?? ""),
            meterNo: parsed.meterNo || (prev[key]?.meterNo ?? ""),
            amount:
              parsed.billTotal !== null && parsed.billTotal !== undefined
                ? String(parsed.billTotal)
                : prev[key]?.amount ?? "",
            rate: "",
          },
        }));
        setNotice(`KPLC bill parsed into unit ${match.unitNumber}'s reading row.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to parse the KPLC message.");
    } finally {
      setKplcPaste((prev) => ({ ...prev, busy: false }));
    }
  };

  const saveReading = async (unit: UnitBill, kind: "water" | "power") => {
    const key = `${unit.tenantId}:${kind}`;
    const entry = readings[key] ?? {
      prev: "",
      curr: "",
      rate: "",
      amount: "",
      accountNo: "",
      meterNo: "",
    };
    setBusy(`read-${key}`);
    setError(null);
    setNotice(null);
    try {
      const hasReadings = entry.prev !== "" && entry.curr !== "";
      const saved = await post({
        action: "save_unit_reading",
        tenantId: unit.tenantId,
        kind,
        billingPeriod,
        prevReading: hasReadings ? Number(entry.prev) : undefined,
        currReading: hasReadings ? Number(entry.curr) : undefined,
        ratePerUnit: entry.rate !== "" ? Number(entry.rate) : undefined,
        amount: entry.amount !== "" ? Number(entry.amount) : undefined,
        accountNo: entry.accountNo || undefined,
        meterNo: entry.meterNo || undefined,
      });
      const ready = Array.isArray(saved.dispatches) ? saved.dispatches.length : 0;
      setNotice(
        `${kind === "water" ? "Water" : "Power"} reading saved for unit ${unit.unitNumber}.${
          ready > 0 ? " Its itemized bill message is ready in Dispatch." : ""
        }`
      );
      reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save the reading");
    } finally {
      setBusy("");
    }
  };

  const attachProof = async () => {
    if (!proof || !proof.text.trim()) return;
    setProof((prev) =>
      prev
        ? { ...prev, busy: true, result: "", status: "", destination: "", warning: "" }
        : prev
    );
    setError(null);
    setNotice(null);
    try {
      const data = await post({
        action: "attach_payment_proof",
        tenantId: proof.tenantId,
        kind: proof.kind,
        billingPeriod,
        rawSms: proof.text,
        expectedAmount: proof.expected !== "" ? Number(proof.expected) : undefined,
      });
      const label = typeof data.statusLabel === "string" ? data.statusLabel : "";
      const status = typeof data.status === "string" ? data.status : "";
      const destination =
        typeof data.destinationLabel === "string" ? data.destinationLabel : "";
      const warning = typeof data.warning === "string" ? data.warning : "";
      setProof((prev) =>
        prev
          ? {
              ...prev,
              busy: false,
              result: label,
              status,
              destination,
              warning,
              text: "",
              expected: "",
            }
          : prev
      );
      setNotice(
        `Payment proof recorded — ${label}${destination ? ` (paid to ${destination})` : ""}.`
      );
      reload();
    } catch (err) {
      const typed = err as Error & { status?: string; statusLabel?: string };
      const label = typed.statusLabel || typed.message;
      setProof((prev) =>
        prev
          ? {
              ...prev,
              busy: false,
              result: label,
              status: typed.status || "duplicate",
            }
          : prev
      );
      setError(typed.message);
    } finally {
      setProof((prev) => (prev ? { ...prev, busy: false } : prev));
    }
  };

  /** Builds (once) and returns the itemized bill message for one tenant. */
  const ensurePreview = useCallback(
    async (tenantId: string): Promise<string> => {
      const existing = previews[tenantId];
      if (existing) return existing;
      const data = await post({
        action: "dispatch_bill",
        tenantId,
        billingPeriod,
        send: false,
      });
      const results = (data.results as DispatchResult[]) ?? [];
      const row = results[0];
      if (!row || !row.ok) {
        throw new Error(row?.error || "Nothing to send for this tenant.");
      }
      setPreviews((prev) => ({ ...prev, [tenantId]: row.message }));
      return row.message;
    },
    [previews, billingPeriod]
  );

  const previewDispatch = useCallback(
    async (tenantId: string): Promise<string> => {
      if (previews[tenantId]) {
        setPreviews((prev) => {
          const next = { ...prev };
          delete next[tenantId];
          return next;
        });
        return "";
      }
      setBusy(`preview-${tenantId}`);
      setError(null);
      try {
        return await ensurePreview(tenantId);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to build the bill message.");
        return "";
      } finally {
        setBusy("");
      }
    },
    [ensurePreview, previews]
  );

  const dispatchOne = async (unit: UnitBill) => {
    setBusy(`send-${unit.tenantId}`);
    setError(null);
    setNotice(null);
    try {
      const data = await post({
        action: "dispatch_bill",
        tenantId: unit.tenantId,
        billingPeriod,
        send: true,
      });
      const results = (data.results as DispatchResult[]) ?? [];
      const row = results[0];
      if (!row) throw new Error("No dispatch result.");
      if (!row.ok && row.delivery === "failed") {
        setError(row.error || "WhatsApp delivery failed.");
        if (row.message) setPreviews((prev) => ({ ...prev, [unit.tenantId]: row.message }));
        return;
      }
      setNotice(
        row.delivery === "sent"
          ? `Utility bill sent to ${unit.tenantName} (Unit ${unit.unitNumber}).`
          : row.delivery === "queued"
            ? `Queued — tap the WhatsApp link to deliver to ${unit.tenantName}.`
            : `Prepared for ${unit.tenantName}.`
      );
      if (row.waLinkTo && row.delivery !== "sent") {
        window.open(row.waLinkTo, "_blank", "noopener,noreferrer");
      }
      if (row.message) setPreviews((prev) => ({ ...prev, [unit.tenantId]: row.message }));
      reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to send the utility bill.");
    } finally {
      setBusy("");
    }
  };

  const dispatchAll = async () => {
    if (!plotId) return;
    setDispatchBusy("all");
    setError(null);
    setNotice(null);
    try {
      const data = await post({
        action: "dispatch_all",
        plotId,
        billingPeriod,
        send: true,
      });
      const summary = (data.summary ?? {}) as {
        total?: number;
        sent?: number;
        queued?: number;
        copied?: number;
        failed?: number;
        skipped?: number;
      };
      setNotice(
        `Batch dispatch: ${summary.total ?? 0} tenant(s) — ${summary.sent ?? 0} sent, ${
          summary.queued ?? 0
        } queued, ${summary.failed ?? 0} failed, ${summary.skipped ?? 0} skipped.`
      );
      const results = (data.results as DispatchResult[]) ?? [];
      const next: Record<string, string> = { ...previews };
      for (const row of results) {
        if (row.message) next[row.tenantId] = row.message;
      }
      setPreviews(next);
      reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Batch dispatch failed.");
    } finally {
      setDispatchBusy("");
    }
  };

  const sharedWaterActive =
    (plot?.waterMode || modes.water) === "shared_master_meter" ||
    units.some((unit) => effectiveWaterMode(unit) === "shared_master_meter");
  const sharedPowerActive =
    isSharedPowerModeUi(plot?.powerMode || modes.power) ||
    units.some((unit) => isSharedPowerModeUi(effectivePowerMode(unit)));
  /** The plot's shared power meter is a prepaid TOKEN meter (spend is split). */
  const sharedTokenPowerActive =
    isSharedTokenMode(plot?.powerMode || modes.power) ||
    units.some((unit) => isSharedTokenMode(effectivePowerMode(unit)));
  const prepaidPowerActive = isIndividualTokenMode(plot?.powerMode || modes.power);
  /** Prepaid is in play at all — the token purchase log is relevant. */
  const tokenLogActive =
    prepaidPowerActive ||
    sharedTokenPowerActive ||
    units.some(
      (unit) =>
        isIndividualTokenMode(effectivePowerMode(unit)) ||
        isSharedTokenMode(effectivePowerMode(unit))
    );

  // Units on each shared meter, and the ones kept off it by a per-unit
  // override (own submeter / individual postpaid / prepaid reference-only).
  const sharedWaterUnits = units.filter(
    (unit) => effectiveWaterMode(unit) === "shared_master_meter"
  );
  const sharedPowerUnits = units.filter((unit) =>
    isSharedPowerModeUi(effectivePowerMode(unit))
  );
  const excludedWaterLabels = units
    .filter((unit) => effectiveWaterMode(unit) !== "shared_master_meter")
    .map((unit) => unit.unitNumber || unit.tenantName);
  const excludedPowerLabels = units
    .filter((unit) => !isSharedPowerModeUi(effectivePowerMode(unit)))
    .map((unit) => unit.unitNumber || unit.tenantName);

  const readingWaterUnits = useMemo(
    () => units.filter((unit) => effectiveWaterMode(unit) === "individual_submeter"),
    [units, effectiveWaterMode]
  );
  const readingPowerUnits = useMemo(
    () => units.filter((unit) => normPowerMode(effectivePowerMode(unit)) === "individual_postpaid"),
    [units, effectivePowerMode]
  );

  const tabClass = (active: boolean) =>
    `rounded-lg px-3 py-1.5 text-[11px] font-bold ${
      active
        ? "bg-emerald-600 text-white"
        : "border border-slate-300 bg-white text-slate-600 hover:bg-slate-50"
    }`;

  return (
    <section className={`${cardClass} mt-4`}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Zap className="h-4 w-4 text-amber-600" />
          <div>
            <h2 className="text-sm font-extrabold text-slate-900">Utilities &amp; billing</h2>
            <p className="text-[11px] text-slate-500">
              Water &amp; KPLC power, scoped to this workspace. Utilities are pass-through:
              they never touch the commission base.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={reload}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2 py-1 text-[11px] font-bold text-slate-700 hover:bg-slate-50"
        >
          <RefreshCw className="h-3 w-3" /> Refresh
        </button>
      </div>

      <div className="grid gap-2 sm:grid-cols-4">
        <div>
          <label className={labelClass}>Plot</label>
          <select
            className={inputClass}
            value={plotId}
            onChange={(event) => setPlotId(event.target.value)}
          >
            <option value="">Select a plot…</option>
            {plots.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className={labelClass}>Billing period</label>
          <input
            type="month"
            className={inputClass}
            value={billingPeriod}
            onChange={(event) => setBillingPeriod(event.target.value || currentPeriod())}
          />
        </div>
        <div>
          <label className={labelClass}>Water billed to</label>
          <div className="flex gap-1">
            <select
              className={inputClass}
              value={responsibility.water}
              disabled={!canSetResponsibility}
              onChange={(event) =>
                setResponsibility((prev) => ({ ...prev, water: event.target.value }))
              }
            >
              <option value="">Plot default</option>
              <option value="tenant">Tenant</option>
              <option value="landlord">Landlord</option>
              <option value="agency">Agency</option>
            </select>
            {canSetResponsibility && (
              <button
                type="button"
                onClick={() => void saveResponsibility("water")}
                disabled={busy === "resp-water"}
                className="rounded-lg border border-slate-300 px-2 text-[11px] font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                {busy === "resp-water" ? <Loader2 className="h-3 w-3 animate-spin" /> : "Save"}
              </button>
            )}
          </div>
        </div>
        <div>
          <label className={labelClass}>Power billed to</label>
          <div className="flex gap-1">
            <select
              className={inputClass}
              value={responsibility.power}
              disabled={!canSetResponsibility}
              onChange={(event) =>
                setResponsibility((prev) => ({ ...prev, power: event.target.value }))
              }
            >
              <option value="">Plot default</option>
              <option value="tenant">Tenant</option>
              <option value="landlord">Landlord</option>
              <option value="agency">Agency</option>
            </select>
            {canSetResponsibility && (
              <button
                type="button"
                onClick={() => void saveResponsibility("power")}
                disabled={busy === "resp-power"}
                className="rounded-lg border border-slate-300 px-2 text-[11px] font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                {busy === "resp-power" ? <Loader2 className="h-3 w-3 animate-spin" /> : "Save"}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Metering modes — office/owner decision, changes what tenants are billed. */}
      <div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <label className={labelClass}>Water metering mode</label>
          <div className="flex gap-1">
            <select
              className={inputClass}
              value={modes.water}
              disabled={!canSetModes}
              onChange={(event) => setModes((prev) => ({ ...prev, water: event.target.value }))}
            >
              {WATER_MODE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            {canSetModes && (
              <button
                type="button"
                onClick={() => void saveModes()}
                disabled={busy === "modes"}
                className="rounded-lg border border-slate-300 px-2 text-[11px] font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                {busy === "modes" ? <Loader2 className="h-3 w-3 animate-spin" /> : "Save"}
              </button>
            )}
          </div>
        </div>
        <div>
          <label className={labelClass}>Power metering mode</label>
          <div className="flex gap-1">
            <select
              className={inputClass}
              value={modes.power}
              disabled={!canSetModes}
              onChange={(event) => setModes((prev) => ({ ...prev, power: event.target.value }))}
            >
              {POWER_MODE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            {canSetModes && (
              <button
                type="button"
                onClick={() => void saveModes()}
                disabled={busy === "modes"}
                className="rounded-lg border border-slate-300 px-2 text-[11px] font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                {busy === "modes" ? <Loader2 className="h-3 w-3 animate-spin" /> : "Save"}
              </button>
            )}
          </div>
        </div>
        <div>
          <label className={labelClass}>Water entry mode (plot default)</label>
          <div className="flex gap-1">
            <select
              className={inputClass}
              value={waterEntryMode}
              disabled={!canSetModes}
              onChange={(event) =>
                setWaterEntryMode(event.target.value === "metered" ? "metered" : "direct")
              }
            >
              {WATER_ENTRY_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            {canSetModes && (
              <button
                type="button"
                onClick={() => void saveModes()}
                disabled={busy === "modes"}
                className="rounded-lg border border-slate-300 px-2 text-[11px] font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                {busy === "modes" ? <Loader2 className="h-3 w-3 animate-spin" /> : "Save"}
              </button>
            )}
          </div>
          <p className="mt-1 text-[10px] leading-snug text-slate-500">
            How new water bills are typed in. Direct Amount (default) needs no readings;
            Meter Reading calculates from previous/current readings.
          </p>
        </div>
        <div className="flex items-end">
          <p className="text-[10px] leading-snug text-slate-500">
            Per-unit overrides live in the <strong>Bills</strong> table (Mode column).
            Prepaid token units are reference-only — never billed, never in arrears.
          </p>
        </div>
      </div>

      {error && (
        <p className="mt-3 flex items-center gap-1.5 rounded-lg bg-rose-50 px-2.5 py-2 text-[11px] font-semibold text-rose-800">
          <AlertTriangle className="h-3.5 w-3.5" /> {error}
        </p>
      )}
      {notice && (
        <p className="mt-3 flex items-center gap-1.5 rounded-lg bg-emerald-50 px-2.5 py-2 text-[11px] font-semibold text-emerald-800">
          <CheckCircle2 className="h-3.5 w-3.5" /> {notice}
        </p>
      )}

      {/* Tabs */}
      <div className="mt-3 flex flex-wrap gap-1.5">
        <button type="button" className={tabClass(tab === "bills")} onClick={() => setTab("bills")}>
          Bills &amp; proofs
        </button>
        <button
          type="button"
          className={tabClass(tab === "readings")}
          onClick={() => setTab("readings")}
        >
          Reading sheet
        </button>
        <button
          type="button"
          className={tabClass(tab === "dispatch")}
          onClick={() => setTab("dispatch")}
        >
          Dispatch
        </button>
      </div>

      {loading ? (
        <p className="mt-4 flex items-center gap-2 text-[11px] text-slate-500">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading units…
        </p>
      ) : (
        <>
          {/* ---------------------------- BILLS TAB ---------------------------- */}
          {tab === "bills" && (
            <div className="mt-3 space-y-3">
              {/* Shared water capture */}
              {sharedWaterActive && (
                <SharedBillCard
                  kind="water"
                  title="Shared master water bill"
                  entry={shared.water}
                  onChange={(entry) => setShared((prev) => ({ ...prev, water: entry }))}
                  units={sharedWaterUnits}
                  excludedLabels={excludedWaterLabels}
                  busy={busy === "shared-water"}
                  onSave={() => void saveShared("water")}
                  savedFormula={
                    sharedWaterUnits.find(
                      (unit) =>
                        unit.water.unitBill?.mode === "shared_master_meter" &&
                        unit.water.unitBill?.splitFormula
                    )?.water.unitBill?.splitFormula
                  }
                  savedPeriod={periods.water}
                  canEdit={canSetBills}
                />
              )}

              {/* Shared KPLC capture */}
              {sharedPowerActive && (
                <SharedBillCard
                  kind="power"
                  title={
                    sharedTokenPowerActive
                      ? "Shared KPLC prepaid token meter (split period spend)"
                      : "Shared KPLC postpaid bill (end of month)"
                  }
                  tokenSplit={sharedTokenPowerActive || isSharedTokenMode(plot?.powerMode || modes.power)}
                  entry={shared.power}
                  onChange={(entry) => setShared((prev) => ({ ...prev, power: entry }))}
                  units={sharedPowerUnits}
                  excludedLabels={excludedPowerLabels}
                  busy={busy === "shared-power"}
                  onSave={() => void saveShared("power")}
                  savedFormula={
                    sharedPowerUnits.find(
                      (unit) =>
                        isSharedPowerModeUi(unit.power.unitBill?.mode) &&
                        unit.power.unitBill?.splitFormula
                    )?.power.unitBill?.splitFormula
                  }
                  savedPeriod={periods.power}
                  canEdit={canSetBills}
                  kplc={!sharedTokenPowerActive}
                  kplcPaste={sharedTokenPowerActive ? undefined : kplcPaste}
                  onKplcPasteChange={sharedTokenPowerActive ? undefined : setKplcPaste}
                  onKplcParse={sharedTokenPowerActive ? undefined : () => void parseKplc("shared")}
                />
              )}

              {prepaidPowerActive && (
                <p className="rounded-lg bg-sky-50 px-2.5 py-2 text-[11px] font-semibold text-sky-800">
                  This plot is on prepaid token: meter numbers are stored as references only —
                  these units are excluded from monthly electricity billing, utility arrears and
                  payment-proof collection. Log their tokens below.
                </p>
              )}

              {tokenLogActive && (
                <TokenLogCard
                  units={units}
                  draft={tokenDraft}
                  onChange={setTokenDraft}
                  logs={tokenLogs}
                  busy={busy === "token-log"}
                  canEdit={canSetBills}
                  onSave={() => void saveToken()}
                />
              )}

              <div className="overflow-x-auto">
                <table className="w-full min-w-[980px] text-left text-[11px]">
                  <thead>
                    <tr className="border-b border-slate-200 text-[10px] uppercase tracking-wide text-slate-500">
                      <th className="py-1.5 pr-2">Unit</th>
                      <th className="py-1.5 pr-2">Tenant</th>
                      <th className="py-1.5 pr-2">Mode (per unit)</th>
                      <th className="py-1.5 pr-2">Power (bill / arrears)</th>
                      <th className="py-1.5 pr-2">Meter / account</th>
                      <th className="py-1.5 pr-2">Token</th>
                      <th className="py-1.5 pr-2">Water</th>
                      <th className="py-1.5 pr-2">Total due</th>
                      <th className="py-1.5" />
                    </tr>
                  </thead>
                  <tbody>
                    {units.map((unit) => {
                      const powerMode = effectivePowerMode(unit);
                      const entry = draft[unit.tenantId] ?? {
                        amount: String(unit.power.currentBill || ""),
                        meterNo: unit.power.meterNo,
                        token: unit.power.token,
                        prepaidMeter: unit.power.meterNo,
                      };
                      const setEntry = (patch: Partial<typeof entry>) =>
                        setDraft((prev) => ({
                          ...prev,
                          [unit.tenantId]: { ...entry, ...patch },
                        }));
                      const powerProof = proof?.tenantId === unit.tenantId && proof.kind === "power";
                      const waterProof = proof?.tenantId === unit.tenantId && proof.kind === "water";
                      return (
                        <React.Fragment key={unit.tenantId}>
                          <tr className="border-b border-slate-100">
                            <td className="py-1.5 pr-2 font-bold text-slate-800">
                              {unit.unitNumber}
                            </td>
                            <td className="py-1.5 pr-2 text-slate-700">{unit.tenantName}</td>
                            <td className="py-1.5 pr-2">
                              <div className="space-y-1">
                                <select
                                  className={`${inputClass} w-36 py-1 text-[10px]`}
                                  value={unit.power.modeOverride}
                                  disabled={!canSetModes || busy === `mode-${unit.tenantId}-power`}
                                  onChange={(event) =>
                                    void saveUnitMode(unit, "power", event.target.value)
                                  }
                                >
                                  <option value="">Power: plot default</option>
                                  {POWER_MODE_OPTIONS.map((option) => (
                                    <option key={option.value} value={option.value}>
                                      {option.label}
                                    </option>
                                  ))}
                                </select>
                                <select
                                  className={`${inputClass} w-36 py-1 text-[10px]`}
                                  value={unit.water.modeOverride}
                                  disabled={!canSetModes || busy === `mode-${unit.tenantId}-water`}
                                  onChange={(event) =>
                                    void saveUnitMode(unit, "water", event.target.value)
                                  }
                                >
                                  <option value="">Water: plot default</option>
                                  {WATER_MODE_OPTIONS.map((option) => (
                                    <option key={option.value} value={option.value}>
                                      {option.label}
                                    </option>
                                  ))}
                                </select>
                                <select
                                  className={`${inputClass} w-36 py-1 text-[10px]`}
                                  value={
                                    unit.water.billingModeOverride ??
                                    unit.water.entryModeOverride ??
                                    ""
                                  }
                                  disabled={!canSetModes || busy === `entry-${unit.tenantId}`}
                                  aria-label={`Water entry override for unit ${unit.unitNumber}`}
                                  onChange={(event) =>
                                    void saveUnitEntryMode(unit, event.target.value)
                                  }
                                >
                                  <option value="">Entry: plot default</option>
                                  {WATER_ENTRY_OPTIONS.map((option) => (
                                    <option key={option.value} value={option.value}>
                                      {option.label}
                                    </option>
                                  ))}
                                </select>
                                <span className="block text-[9.5px] text-slate-400">
                                  Open bill:{" "}
                                  {unit.water.currentMode === "metered" ||
                                  unit.water.entryMode === "metered"
                                    ? "Metered"
                                    : unit.water.currentMode === "shared" ||
                                        unit.water.entryMode === "shared"
                                      ? "Shared Split"
                                      : "Direct Amount"}
                                </span>
                              </div>
                            </td>
                            <td className="py-1.5 pr-2">
                              {isIndividualTokenMode(powerMode) ? (
                                <span className="inline-block rounded border border-sky-200 bg-sky-50 px-1.5 py-0.5 text-[10px] font-bold text-sky-700">
                                  Prepaid — reference only
                                </span>
                              ) : isSharedPowerModeUi(powerMode) ? (
                                <div className="text-slate-600">
                                  <span className="font-bold text-slate-800">
                                    {money(unit.power.unitBill?.amount ?? unit.power.currentBill)}
                                  </span>
                                  <span className="ml-1 text-slate-500">
                                    {money(unit.power.arrears)} arr.
                                  </span>
                                  {unit.power.unitBill?.splitFormula && (
                                    <div className="text-[9.5px] text-slate-400">
                                      {unit.power.unitBill.splitFormula}
                                    </div>
                                  )}
                                </div>
                              ) : (
                                <div className="flex items-center gap-1">
                                  <input
                                    className={`${inputClass} w-24`}
                                    inputMode="decimal"
                                    value={entry.amount}
                                    disabled={!canSetBills}
                                    onChange={(event) => setEntry({ amount: event.target.value })}
                                  />
                                  <span className="text-slate-500">
                                    {money(unit.power.arrears)}
                                  </span>
                                </div>
                              )}
                            </td>
                            <td className="py-1.5 pr-2">
                              {isSharedPowerModeUi(powerMode) ? (
                                <span className="text-slate-600">
                                  {unit.power.accountNo ||
                                    unit.power.unitBill?.accountNo ||
                                    "—"}
                                </span>
                              ) : (
                                <input
                                  className={`${inputClass} w-28`}
                                  value={
                                    isIndividualTokenMode(powerMode)
                                      ? entry.prepaidMeter
                                      : entry.meterNo
                                  }
                                  disabled={!canSetBills}
                                  placeholder={
                                    isIndividualTokenMode(powerMode) ? "Token meter no" : "Meter no"
                                  }
                                  onChange={(event) =>
                                    isIndividualTokenMode(powerMode)
                                      ? setEntry({ prepaidMeter: event.target.value })
                                      : setEntry({ meterNo: event.target.value })
                                  }
                                />
                              )}
                            </td>
                            <td className="py-1.5 pr-2">
                              <input
                                className={`${inputClass} w-24`}
                                value={entry.token}
                                disabled={
                                  !canSetBills ||
                                  normPowerMode(powerMode) !== "individual_postpaid"
                                }
                                placeholder={isIndividualTokenMode(powerMode) ? "—" : "Token"}
                                onChange={(event) => setEntry({ token: event.target.value })}
                              />
                            </td>
                            <td className="py-1.5 pr-2 text-slate-600">
                              <div className="flex items-center gap-1">
                                <span>
                                  {money(unit.water.totalDue)}
                                  <span className="ml-1 text-[10px] text-slate-400">
                                    {unit.water.responsibilityLabel}
                                  </span>
                                </span>
                                <button
                                  type="button"
                                  title="Paste M-Pesa confirmation SMS"
                                  onClick={() =>
                                    setProof(
                                      waterProof
                                        ? null
                                        : {
                                            tenantId: unit.tenantId,
                                            kind: "water",
                                            text: "",
                                            expected: "",
                                            busy: false,
                                            result: "",
                                            status: "",
                                            destination: "",
                                            warning: "",
                                          }
                                    )
                                  }
                                  className="rounded border border-slate-300 p-0.5 text-slate-500 hover:bg-slate-50"
                                >
                                  <ClipboardCopy className="h-3 w-3" />
                                </button>
                              </div>
                              {unit.water.unitBill?.proofStatus && (
                                <span
                                  className={`mt-0.5 inline-block rounded border px-1 py-0 text-[9px] font-bold ${proofBadgeClass(
                                    unit.water.unitBill.proofStatus
                                  )}`}
                                >
                                  {PROOF_LABELS[unit.water.unitBill.proofStatus] ??
                                    unit.water.unitBill.proofStatus}
                                  {unit.water.unitBill.txCode
                                    ? ` · ${unit.water.unitBill.txCode}`
                                    : ""}
                                </span>
                              )}
                            </td>
                            <td className="py-1.5 pr-2 font-bold text-slate-800">
                              {money(unit.totalDue)}
                            </td>
                            <td className="py-1.5">
                              {canSetBills && !isSharedPowerModeUi(powerMode) && (
                                <button
                                  type="button"
                                  onClick={() => void savePower(unit)}
                                  disabled={busy === unit.tenantId}
                                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2 py-1 text-[11px] font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                                >
                                  {busy === unit.tenantId ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  ) : isIndividualTokenMode(powerMode) ? (
                                    "Save ref"
                                  ) : (
                                    "Save"
                                  )}
                                </button>
                              )}
                              <button
                                type="button"
                                title="Paste M-Pesa confirmation SMS for power"
                                onClick={() =>
                                  setProof(
                                    powerProof || isIndividualTokenMode(powerMode)
                                      ? null
                                      : {
                                          tenantId: unit.tenantId,
                                          kind: "power",
                                          text: "",
                                          expected: "",
                                          busy: false,
                                          result: "",
                                          status: "",
                                          destination: "",
                                          warning: "",
                                        }
                                  )
                                }
                                disabled={isIndividualTokenMode(powerMode)}
                                className="ml-1 rounded border border-slate-300 p-1 text-slate-500 hover:bg-slate-50 disabled:opacity-40"
                              >
                                <ClipboardCopy className="h-3 w-3" />
                              </button>
                            </td>
                          </tr>
                          {(powerProof || waterProof) && proof && (
                            <tr className="border-b border-slate-100 bg-slate-50/60">
                              <td colSpan={9} className="px-2 py-2">
                                <div className="flex flex-wrap items-end gap-2">
                                  <div className="min-w-[320px] flex-1">
                                    <label className={labelClass}>
                                      Paste M-Pesa confirmation SMS —{" "}
                                      {proof.kind === "water" ? "water" : "postpaid power"} bill
                                      ({billingPeriod})
                                    </label>
                                    <textarea
                                      className={`${inputClass} h-16 resize-none`}
                                      value={proof.text}
                                      placeholder="TD49K8M2PQ Confirmed. Ksh1,500.00 paid to 888888 for account 1234567890 on 20/12/2026 at 10:15 AM…"
                                      onChange={(event) =>
                                        setProof((prev) =>
                                          prev
                                            ? { ...prev, text: event.target.value }
                                            : prev
                                        )
                                      }
                                    />
                                  </div>
                                  <div className="w-28">
                                    <label className={labelClass}>Expected (opt.)</label>
                                    <input
                                      className={inputClass}
                                      inputMode="decimal"
                                      value={proof.expected}
                                      placeholder="Amount"
                                      onChange={(event) =>
                                        setProof((prev) =>
                                          prev
                                            ? { ...prev, expected: event.target.value }
                                            : prev
                                        )
                                      }
                                    />
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => void attachProof()}
                                    disabled={proof.busy || !proof.text.trim()}
                                    className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                                  >
                                    {proof.busy ? (
                                      <Loader2 className="h-3 w-3 animate-spin" />
                                    ) : (
                                      "Verify & attach"
                                    )}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setProof(null)}
                                    className="rounded-lg border border-slate-300 px-2 py-1.5 text-[11px] font-bold text-slate-600 hover:bg-white"
                                  >
                                    Close
                                  </button>
                                  {proof.result && (
                                    <span
                                      className={`rounded border px-1.5 py-0.5 text-[10px] font-bold ${proofBadgeClass(
                                        proof.status
                                      )}`}
                                    >
                                      {proof.result}
                                      {proof.destination ? ` · ${proof.destination}` : ""}
                                    </span>
                                  )}
                                </div>
                                {proof.warning && (
                                  <p className="mt-1 rounded border border-amber-200 bg-amber-50 px-2 py-1 text-[10px] font-semibold text-amber-800">
                                    {proof.warning}
                                  </p>
                                )}
                                <p className="mt-1 text-[10px] text-slate-500">
                                  The tx_code, amount, destination (KPLC 888880 prepaid /
                                  888888 postpaid, ELDOWAS, or the agency rail), payer and
                                  timestamp are saved on the bill as proof. A KPLC token in the
                                  message is filed in the token log; duplicate codes and
                                  duplicate tokens are rejected workspace-wide.
                                </p>
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                    {units.length === 0 && (
                      <tr>
                        <td colSpan={9} className="py-3 text-center text-[11px] text-slate-500">
                          No active units on this plot.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* -------------------------- READINGS TAB -------------------------- */}
          {tab === "readings" && (
            <div className="mt-3 space-y-4">
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                <div className="flex flex-wrap items-end gap-2">
                  <div className="min-w-[300px] flex-1">
                    <label className={labelClass}>
                      Paste KPLC monthly bill SMS / notice — auto-fills account, readings, bill
                      total &amp; due date (no portal scraping)
                    </label>
                    <textarea
                      className={`${inputClass} h-16 resize-none`}
                      value={kplcPaste.text}
                      placeholder="KPLC: Bill for acct 1234567890, meter 5432109876. Previous reading 45210, current reading 45890. Ksh 4,560.00 due 20/01/2027. Pay 888888…"
                      onChange={(event) =>
                        setKplcPaste((prev) => ({ ...prev, text: event.target.value }))
                      }
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => void parseKplc("reading")}
                    disabled={kplcPaste.busy || !kplcPaste.text.trim()}
                    className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-slate-700 disabled:opacity-50"
                  >
                    {kplcPaste.busy ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      "Parse & fill"
                    )}
                  </button>
                </div>
                <p className="mt-1 text-[10px] text-slate-500">
                  Matched by KPLC account / meter number against this plot&apos;s units. Dial{" "}
                  <strong>*977#</strong> or use KPLC self-service with the account number for the
                  official figure.
                </p>
              </div>

              {readingPowerUnits.length > 0 && (
                <ReadingSection
                  kind="power"
                  title={`End-of-month KPLC postpaid readings — ${billingPeriod}`}
                  units={readingPowerUnits}
                  readings={readings}
                  setReadings={setReadings}
                  busy={busy}
                  canEdit={canSetBills}
                  onSave={(unit) => void saveReading(unit, "power")}
                  notify={setNotice}
                />
              )}
              {readingWaterUnits.length > 0 && (
                <ReadingSection
                  kind="water"
                  title={`Individual water submeter readings — ${billingPeriod}`}
                  units={readingWaterUnits}
                  readings={readings}
                  setReadings={setReadings}
                  busy={busy}
                  canEdit={canSetBills}
                  onSave={(unit) => void saveReading(unit, "water")}
                  notify={setNotice}
                />
              )}
              {readingPowerUnits.length === 0 && readingWaterUnits.length === 0 && (
                <p className="text-[11px] text-slate-500">
                  No individually metered units on this plot — shared/prepaid modes are captured
                  on the <strong>Bills &amp; proofs</strong> tab.
                </p>
              )}
            </div>
          )}

          {/* -------------------------- DISPATCH TAB -------------------------- */}
          {tab === "dispatch" && (
            <div className="mt-3">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <p className="text-[11px] text-slate-500">
                  Itemized tenant utility bill for <strong>{billingPeriod}</strong> — shared
                  bills show the total plot bill, the split and the tenant&apos;s share;
                  individual bills show account/meter, readings and units. Status per tenant:
                  unsent → sent → resent.
                </p>
                <button
                  type="button"
                  onClick={() => void dispatchAll()}
                  disabled={dispatchBusy === "all" || units.length === 0}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  {dispatchBusy === "all" ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Send className="h-3.5 w-3.5" />
                  )}
                  Send All Plot Utility Bills
                </button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[820px] text-left text-[11px]">
                  <thead>
                    <tr className="border-b border-slate-200 text-[10px] uppercase tracking-wide text-slate-500">
                      <th className="py-1.5 pr-2">Unit</th>
                      <th className="py-1.5 pr-2">Tenant</th>
                      <th className="py-1.5 pr-2">Utilities due</th>
                      <th className="py-1.5 pr-2">Status</th>
                      <th className="py-1.5 pr-2">Last sent</th>
                      <th className="py-1.5" />
                    </tr>
                  </thead>
                  <tbody>
                    {units.map((unit) => {
                      const utilitiesDue =
                        (unit.water.tenantPayable ? unit.water.totalDue : 0) +
                        (unit.power.tenantPayable ? unit.power.totalDue : 0);
                      const preview = previews[unit.tenantId];
                      return (
                        <React.Fragment key={unit.tenantId}>
                          <tr className="border-b border-slate-100">
                            <td className="py-1.5 pr-2 font-bold text-slate-800">
                              {unit.unitNumber}
                            </td>
                            <td className="py-1.5 pr-2 text-slate-700">{unit.tenantName}</td>
                            <td className="py-1.5 pr-2">
                              {utilitiesDue > 0 ? (
                                <span className="font-bold text-slate-800">
                                  {money(utilitiesDue)}
                                </span>
                              ) : (
                                <span className="text-slate-400">Nothing due</span>
                              )}
                            </td>
                            <td className="py-1.5 pr-2">
                              <span
                                className={`inline-block rounded border px-1.5 py-0.5 text-[10px] font-bold ${dispatchBadgeClass(
                                  unit.dispatch.status
                                )}`}
                              >
                                {DISPATCH_LABELS[unit.dispatch.status] ?? unit.dispatch.status}
                              </span>
                            </td>
                            <td className="py-1.5 pr-2 text-slate-500">
                              {unit.dispatch.dispatchedAt
                                ? unit.dispatch.dispatchedAt.slice(0, 10)
                                : "—"}
                            </td>
                            <td className="py-1.5">
                              <div className="flex flex-wrap gap-1">
                                <button
                                  type="button"
                                  onClick={() => void previewDispatch(unit.tenantId)}
                                  disabled={busy === `preview-${unit.tenantId}`}
                                  className="rounded-lg border border-slate-300 px-2 py-1 text-[10px] font-bold text-slate-600 hover:bg-slate-50"
                                >
                                  {busy === `preview-${unit.tenantId}` ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  ) : preview ? (
                                    "Hide"
                                  ) : (
                                    "Preview"
                                  )}
                                </button>
                                <button
                                  type="button"
                                  disabled={utilitiesDue <= 0}
                                  onClick={async () => {
                                    setBusy(`copy-${unit.tenantId}`);
                                    setError(null);
                                    try {
                                      const text = await ensurePreview(unit.tenantId);
                                      const ok = await copyTextToClipboard(text);
                                      setNotice(
                                        ok
                                          ? `Bill message copied for ${unit.tenantName}.`
                                          : "Clipboard blocked — use Preview and copy manually."
                                      );
                                    } catch (err) {
                                      setError(
                                        err instanceof Error
                                          ? err.message
                                          : "Failed to build the bill message."
                                      );
                                    } finally {
                                      setBusy("");
                                    }
                                  }}
                                  className="rounded-lg border border-slate-300 px-2 py-1 text-[10px] font-bold text-slate-600 hover:bg-slate-50 disabled:opacity-40"
                                >
                                  {busy === `copy-${unit.tenantId}` ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  ) : (
                                    "Copy"
                                  )}
                                </button>
                                <button
                                  type="button"
                                  disabled={utilitiesDue <= 0}
                                  onClick={async () => {
                                    setBusy(`wa-${unit.tenantId}`);
                                    setError(null);
                                    try {
                                      const text = await ensurePreview(unit.tenantId);
                                      window.open(
                                        waLink(unit.phone, text),
                                        "_blank",
                                        "noopener,noreferrer"
                                      );
                                    } catch (err) {
                                      setError(
                                        err instanceof Error
                                          ? err.message
                                          : "Failed to build the bill message."
                                      );
                                    } finally {
                                      setBusy("");
                                    }
                                  }}
                                  className="rounded-lg border border-slate-300 px-2 py-1 text-[10px] font-bold text-emerald-700 hover:bg-emerald-50 disabled:opacity-40"
                                >
                                  {busy === `wa-${unit.tenantId}` ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  ) : (
                                    "WhatsApp"
                                  )}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void dispatchOne(unit)}
                                  disabled={busy === `send-${unit.tenantId}` || utilitiesDue <= 0}
                                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2 py-1 text-[10px] font-bold text-white hover:bg-emerald-700 disabled:opacity-40"
                                >
                                  {busy === `send-${unit.tenantId}` ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  ) : (
                                    <Send className="h-3 w-3" />
                                  )}
                                  Send
                                </button>
                              </div>
                            </td>
                          </tr>
                          {preview && (
                            <tr className="border-b border-slate-100 bg-slate-50/60">
                              <td colSpan={6} className="px-2 py-2">
                                <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-lg border border-slate-200 bg-white p-2.5 text-[11px] leading-relaxed text-slate-700">
                                  {preview}
                                </pre>
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                    {units.length === 0 && (
                      <tr>
                        <td colSpan={6} className="py-3 text-center text-[11px] text-slate-500">
                          No active units on this plot.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------------- */
/* Shared bill capture card                                                  */
/* ------------------------------------------------------------------------- */

function SharedBillCard(props: {
  kind: "water" | "power";
  title: string;
  entry: SharedEntry;
  onChange: (entry: SharedEntry) => void;
  /** Units ON the shared meter — these are the only ones that take a share. */
  units: UnitBill[];
  /** Unit labels kept off the shared meter by a per-unit mode override. */
  excludedLabels?: string[];
  busy: boolean;
  onSave: () => void;
  savedFormula?: string;
  savedPeriod: PeriodRow | null;
  canEdit: boolean;
  kplc?: boolean;
  /** Shared PREPAID token meter: master figure is the period's token spend. */
  tokenSplit?: boolean;
  kplcPaste?: { text: string; busy: boolean };
  onKplcPasteChange?: (value: { text: string; busy: boolean }) => void;
  onKplcParse?: () => void;
}) {
  const { entry, onChange } = props;
  return (
    <div className="rounded-lg border border-emerald-200 bg-emerald-50/40 p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[12px] font-extrabold text-slate-800">{props.title}</h3>
        {props.savedPeriod && (
          <span className="rounded border border-emerald-200 bg-white px-1.5 py-0.5 text-[10px] font-bold text-emerald-700">
            Saved: {money(props.savedPeriod.masterTotal)} · {props.savedPeriod.source === "sms" ? "from SMS" : "manual"} ·{" "}
            {props.savedPeriod.splitMethod === "custom" ? "custom weights" : "equal split"}
          </span>
        )}
      </div>
      {props.savedFormula && (
        <p className="mb-2 rounded border border-emerald-200 bg-white px-2 py-1 text-[11px] font-bold text-emerald-800">
          {props.savedFormula}
        </p>
      )}
      {(props.excludedLabels?.length ?? 0) > 0 && (
        <p className="mb-2 rounded border border-amber-200 bg-amber-50 px-2 py-1 text-[10px] font-semibold text-amber-800">
          Excluded from this split (off the shared meter):{" "}
          {props.excludedLabels!.join(", ")} — billed individually or kept as a
          prepaid reference only.
        </p>
      )}
      {props.tokenSplit && (
        <p className="mb-2 rounded border border-amber-200 bg-amber-50 px-2 py-1 text-[10px] font-semibold text-amber-800">
          Shared prepaid token meter — enter the TOTAL token spend for the period
          (every top-up bought on the plot meter). The split charges each unit its
          share of that spend; individual tokens are logged, never billed.
        </p>
      )}
      <div className="grid gap-2 sm:grid-cols-6">
        <div>
          <label className={labelClass}>
            {props.tokenSplit
              ? "Total token spend (period)"
              : props.kind === "power"
                ? "Master KPLC bill total"
                : "Master plot bill total"}
          </label>
          <input
            className={inputClass}
            inputMode="decimal"
            value={entry.masterTotal}
            disabled={!props.canEdit}
            placeholder="e.g. 12000"
            onChange={(event) => onChange({ ...entry, masterTotal: event.target.value })}
          />
        </div>
        {!props.tokenSplit && (
          <div>
            <label className={labelClass}>Master prev reading</label>
            <input
              className={inputClass}
              inputMode="decimal"
              value={entry.prev}
              disabled={!props.canEdit}
              placeholder="optional"
              onChange={(event) => onChange({ ...entry, prev: event.target.value })}
            />
          </div>
        )}
        {!props.tokenSplit && (
          <div>
            <label className={labelClass}>Master curr reading</label>
            <input
              className={inputClass}
              inputMode="decimal"
              value={entry.curr}
              disabled={!props.canEdit}
              placeholder="optional"
              onChange={(event) => onChange({ ...entry, curr: event.target.value })}
            />
          </div>
        )}
        <div>
          <label className={labelClass}>Split method</label>
          <select
            className={inputClass}
            value={entry.splitMethod}
            disabled={!props.canEdit}
            onChange={(event) =>
              onChange({
                ...entry,
                splitMethod: event.target.value === "custom" ? "custom" : "equal",
              })
            }
          >
            <option value="equal">Equal across occupied units</option>
            <option value="custom">Custom / occupant weights</option>
          </select>
        </div>
        <div>
          <label className={labelClass}>Due date</label>
          <input
            type="date"
            className={inputClass}
            value={entry.dueDate}
            disabled={!props.canEdit}
            onChange={(event) => onChange({ ...entry, dueDate: event.target.value })}
          />
        </div>
        {props.kplc && (
          <div>
            <label className={labelClass}>KPLC account no</label>
            <input
              className={inputClass}
              value={entry.accountNo}
              disabled={!props.canEdit}
              placeholder="Account number"
              onChange={(event) => onChange({ ...entry, accountNo: event.target.value })}
            />
          </div>
        )}
        {props.kplc && (
          <div>
            <label className={labelClass}>KPLC meter no</label>
            <input
              className={inputClass}
              value={entry.meterNo}
              disabled={!props.canEdit}
              placeholder="Meter number"
              onChange={(event) => onChange({ ...entry, meterNo: event.target.value })}
            />
          </div>
        )}
      </div>

      {props.tokenSplit && (
        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          <div>
            <label className={labelClass}>Token reference notes</label>
            <input
              className={inputClass}
              value={entry.tokenRef}
              disabled={!props.canEdit}
              placeholder="e.g. Token 1234 5678 9012 3456 7890 · 03/12 · 5.6kWh"
              onChange={(event) => onChange({ ...entry, tokenRef: event.target.value })}
            />
          </div>
          <div>
            <label className={labelClass}>Total kWh bought (optional)</label>
            <input
              className={inputClass}
              inputMode="decimal"
              value={entry.tokenUnits}
              disabled={!props.canEdit}
              placeholder="e.g. 42.5"
              onChange={(event) => onChange({ ...entry, tokenUnits: event.target.value })}
            />
          </div>
        </div>
      )}

      {props.kplc && props.kplcPaste && props.onKplcPasteChange && props.onKplcParse && (
        <div className="mt-2 flex flex-wrap items-end gap-2">
          <div className="min-w-[300px] flex-1">
            <label className={labelClass}>Paste KPLC monthly bill SMS / notice</label>
            <textarea
              className={`${inputClass} h-14 resize-none`}
              value={props.kplcPaste.text}
              placeholder="Paste KPLC's monthly bill message to auto-fill account, readings, total and due date…"
              onChange={(event) =>
                props.onKplcPasteChange!({ ...props.kplcPaste!, text: event.target.value })
              }
            />
          </div>
          <button
            type="button"
            onClick={props.onKplcParse}
            disabled={props.kplcPaste.busy || !props.kplcPaste.text.trim()}
            className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-slate-700 disabled:opacity-50"
          >
            {props.kplcPaste.busy ? <Loader2 className="h-3 w-3 animate-spin" /> : "Auto-fill"}
          </button>
        </div>
      )}

      {entry.splitMethod === "custom" && (
        <div className="mt-2">
          <label className={labelClass}>Occupant weights (default 1 per unit)</label>
          <div className="flex flex-wrap gap-2">
            {props.units.map((unit) => (
              <div key={unit.tenantId} className="w-24">
                <span className="block text-[10px] font-bold text-slate-500">
                  {unit.unitNumber}
                </span>
                <input
                  className={inputClass}
                  inputMode="decimal"
                  value={entry.weights[unit.tenantId] ?? "1"}
                  disabled={!props.canEdit}
                  onChange={(event) =>
                    onChange({
                      ...entry,
                      weights: { ...entry.weights, [unit.tenantId]: event.target.value },
                    })
                  }
                />
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="mt-2 flex items-center gap-2">
        <button
          type="button"
          onClick={props.onSave}
          disabled={props.busy || !props.canEdit}
          className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
        >
          {props.busy ? (
            <Loader2 className="h-3 w-3 animate-spin" />
          ) : props.tokenSplit ? (
            "Save token spend & split"
          ) : (
            "Save & split bill"
          )}
        </button>
        <span className="text-[10px] text-slate-500">
          Split runs across the units on this shared meter only — per-unit overrides
          (individual / prepaid) are excluded; rounding reconciles to the cent and the
          exact formula is stored on every unit bill.
        </span>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------------- */
/* Reading sheet section                                                     */
/* ------------------------------------------------------------------------- */

function ReadingSection(props: {
  kind: "water" | "power";
  title: string;
  units: UnitBill[];
  readings: Record<string, ReadingEntry>;
  setReadings: React.Dispatch<React.SetStateAction<Record<string, ReadingEntry>>>;
  busy: string;
  canEdit: boolean;
  onSave: (unit: UnitBill) => void;
  /** Surfaces copy confirmations in the panel's notice bar. */
  notify?: (message: string) => void;
}) {
  const { kind, units, readings, setReadings } = props;

  const entryFor = (unit: UnitBill) => {
    const key = `${unit.tenantId}:${kind}`;
    return (
      readings[key] ?? {
        prev:
          unit[kind].unitBill?.prevReading !== null &&
          unit[kind].unitBill?.prevReading !== undefined
            ? String(unit[kind].unitBill?.prevReading)
            : "",
        curr: "",
        rate:
          (unit[kind].unitBill?.ratePerUnit ?? 0) > 0
            ? String(unit[kind].unitBill?.ratePerUnit)
            : "",
        amount: "",
        accountNo:
          kind === "power"
            ? unit.power.accountNo || unit.power.unitBill?.accountNo || ""
            : unit.water.accountOverride || "",
        meterNo:
          kind === "power"
            ? unit.power.meterNo || unit.power.unitBill?.meterNo || ""
            : unit.water.meterOverride || unit.water.meterNo || "",
      }
    );
  };

  const setEntry = (unit: UnitBill, patch: Partial<ReturnType<typeof entryFor>>) => {
    const key = `${unit.tenantId}:${kind}`;
    setReadings((prev) => ({ ...prev, [key]: { ...entryFor(unit), ...patch } }));
  };

  const calc = (entry: ReturnType<typeof entryFor>) => {
    const prev = Number(entry.prev);
    const curr = Number(entry.curr);
    const hasReadings =
      entry.prev !== "" && entry.curr !== "" && Number.isFinite(prev) && Number.isFinite(curr);
    const unitsUsed = hasReadings ? Math.max(0, Math.round((curr - prev) * 1000) / 1000) : null;
    const rate = Number(entry.rate);
    const charge =
      unitsUsed !== null && entry.rate !== "" && Number.isFinite(rate) && rate > 0
        ? Math.round(unitsUsed * rate * 100) / 100
        : entry.amount !== "" && Number.isFinite(Number(entry.amount))
          ? Number(entry.amount)
          : null;
    return { unitsUsed, charge };
  };

  return (
    <div className="rounded-lg border border-slate-200 p-3">
      <h3 className="mb-2 text-[12px] font-extrabold text-slate-800">{props.title}</h3>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[900px] text-left text-[11px]">
          <thead>
            <tr className="border-b border-slate-200 text-[10px] uppercase tracking-wide text-slate-500">
              <th className="py-1.5 pr-2">Unit</th>
              <th className="py-1.5 pr-2">
                {kind === "power" ? "KPLC account" : "Water account"}
              </th>
              <th className="py-1.5 pr-2">Meter no</th>
              <th className="py-1.5 pr-2">Copy</th>
              <th className="py-1.5 pr-2">Previous reading</th>
              <th className="py-1.5 pr-2">Current reading</th>
              <th className="py-1.5 pr-2">Rate / unit</th>
              <th className="py-1.5 pr-2">Units → charge</th>
              <th className="py-1.5" />
            </tr>
          </thead>
          <tbody>
            {units.map((unit) => {
              const entry = entryFor(unit);
              const { unitsUsed, charge } = calc(entry);
              const key = `${unit.tenantId}:${kind}`;
              const saved = unit[kind].unitBill;
              return (
                <tr key={unit.tenantId} className="border-b border-slate-100 last:border-0">
                  <td className="py-1.5 pr-2 font-bold text-slate-800">{unit.unitNumber}</td>
                  <td className="py-1.5 pr-2">
                    <input
                      className={`${inputClass} w-32`}
                      value={entry.accountNo}
                      disabled={!props.canEdit}
                      placeholder={kind === "power" ? "KPLC account no" : "Account no"}
                      onChange={(event) => setEntry(unit, { accountNo: event.target.value })}
                    />
                  </td>
                  <td className="py-1.5 pr-2">
                    <input
                      className={`${inputClass} w-28`}
                      value={entry.meterNo}
                      disabled={!props.canEdit}
                      placeholder="Meter no"
                      onChange={(event) => setEntry(unit, { meterNo: event.target.value })}
                    />
                  </td>
                  <td className="py-1.5 pr-2">
                    <button
                      type="button"
                      title={
                        kind === "power"
                          ? "Copy account for *977# / KPLC self-service lookup"
                          : "Copy account number"
                      }
                      onClick={async () => {
                        const target = entry.accountNo || entry.meterNo;
                        const ok = await copyTextToClipboard(
                          kind === "power" && target
                            ? `*977# account ${target}`
                            : target
                        );
                        props.notify?.(
                          ok
                            ? kind === "power"
                              ? `Copied: *977# account ${target}`
                              : `Copied: ${target}`
                            : "Clipboard blocked."
                        );
                      }}
                      className="inline-flex items-center gap-1 rounded border border-slate-300 px-1.5 py-1 text-[10px] font-bold text-slate-600 hover:bg-slate-50"
                    >
                      <ClipboardCopy className="h-3 w-3" />
                      {kind === "power" ? "*977#" : "Copy"}
                    </button>
                  </td>
                  <td className="py-1.5 pr-2">
                    <input
                      className={`${inputClass} w-24`}
                      inputMode="decimal"
                      value={entry.prev}
                      disabled={!props.canEdit}
                      placeholder={
                        saved?.prevReading != null ? String(saved.prevReading) : "0"
                      }
                      onChange={(event) => setEntry(unit, { prev: event.target.value })}
                    />
                  </td>
                  <td className="py-1.5 pr-2">
                    <input
                      className={`${inputClass} w-24`}
                      inputMode="decimal"
                      value={entry.curr}
                      disabled={!props.canEdit}
                      placeholder="Enter reading"
                      onChange={(event) => setEntry(unit, { curr: event.target.value })}
                    />
                  </td>
                  <td className="py-1.5 pr-2">
                    <input
                      className={`${inputClass} w-20`}
                      inputMode="decimal"
                      value={entry.rate}
                      disabled={!props.canEdit}
                      placeholder="KES"
                      onChange={(event) => setEntry(unit, { rate: event.target.value })}
                    />
                  </td>
                  <td className="py-1.5 pr-2 font-bold text-slate-800">
                    {unitsUsed !== null ? `${unitsUsed} units` : "—"}
                    {charge !== null && <span className="ml-1">→ {money(charge)}</span>}
                    {saved && saved.unitsConsumed > 0 && !unitsUsed && (
                      <div className="text-[9.5px] font-normal text-slate-400">
                        last: {saved.unitsConsumed} units → {money(saved.amount)}
                      </div>
                    )}
                  </td>
                  <td className="py-1.5">
                    <button
                      type="button"
                      onClick={() => props.onSave(unit)}
                      disabled={!props.canEdit || props.busy === `read-${key}`}
                      className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2 py-1 text-[11px] font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                    >
                      {props.busy === `read-${key}` ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        "Save"
                      )}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="mt-1.5 text-[10px] text-slate-500">
        Enter <strong>Current Reading</strong> — consumption and charge calculate automatically
        from the rate (or paste a direct bill amount). Readings are saved against{" "}
        {props.title.includes("KPLC") ? "the KPLC postpaid" : "the water"} bill for this period
        and stay outside the commission base.
      </p>
    </div>
  );
}

/* ------------------------------------------------------------------------- */
/* KPLC prepaid token purchase log                                           */
/* ------------------------------------------------------------------------- */

/**
 * One card for the plot's prepaid token purchases: log a 20-digit token against
 * the shared plot meter or a unit's own meter, and read back what was bought.
 * A token is a REFERENCE — logging one never creates a charge; the shared
 * meter's period total is what gets split (see the shared token card above).
 */
function TokenLogCard(props: {
  units: UnitBill[];
  draft: {
    tenantId: string;
    meterNo: string;
    tokenNo: string;
    amount: string;
    unitsKwh: string;
    purchasedAt: string;
    notes: string;
  };
  onChange: (draft: {
    tenantId: string;
    meterNo: string;
    tokenNo: string;
    amount: string;
    unitsKwh: string;
    purchasedAt: string;
    notes: string;
  }) => void;
  logs: TokenLogRow[];
  busy: boolean;
  canEdit: boolean;
  onSave: () => void;
}) {
  const { draft, onChange } = props;
  const unitLabel = (tenantId: string) => {
    if (!tenantId) return "Shared plot meter";
    const unit = props.units.find((row) => row.tenantId === tenantId);
    return unit ? `Unit ${unit.unitNumber} — ${unit.tenantName}` : "Unit meter";
  };

  return (
    <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[12px] font-extrabold text-slate-800">
          KPLC prepaid token log
        </h3>
        <span className="rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] font-bold text-slate-600">
          {props.logs.length} token{props.logs.length === 1 ? "" : "s"} this period
        </span>
      </div>

      <div className="grid gap-2 sm:grid-cols-6">
        <div className="sm:col-span-2">
          <label className={labelClass}>Meter</label>
          <select
            className={inputClass}
            value={draft.tenantId}
            disabled={!props.canEdit}
            onChange={(event) => onChange({ ...draft, tenantId: event.target.value })}
          >
            <option value="">Shared plot meter</option>
            {props.units.map((unit) => (
              <option key={unit.tenantId} value={unit.tenantId}>
                Unit {unit.unitNumber} — {unit.tenantName}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className={labelClass}>20-digit token</label>
          <input
            className={inputClass}
            value={draft.tokenNo}
            disabled={!props.canEdit}
            placeholder="e.g. 1234 5678 9012 3456 7890"
            onChange={(event) => onChange({ ...draft, tokenNo: event.target.value })}
          />
        </div>
        <div>
          <label className={labelClass}>Amount (KES)</label>
          <input
            className={inputClass}
            inputMode="decimal"
            value={draft.amount}
            disabled={!props.canEdit}
            placeholder="e.g. 1000"
            onChange={(event) => onChange({ ...draft, amount: event.target.value })}
          />
        </div>
        <div>
          <label className={labelClass}>kWh bought</label>
          <input
            className={inputClass}
            inputMode="decimal"
            value={draft.unitsKwh}
            disabled={!props.canEdit}
            placeholder="e.g. 5.6"
            onChange={(event) => onChange({ ...draft, unitsKwh: event.target.value })}
          />
        </div>
        <div>
          <label className={labelClass}>Purchased on</label>
          <input
            type="date"
            className={inputClass}
            value={draft.purchasedAt}
            disabled={!props.canEdit}
            onChange={(event) => onChange({ ...draft, purchasedAt: event.target.value })}
          />
        </div>
      </div>

      <div className="mt-2 flex flex-wrap items-end gap-2">
        <div className="min-w-[240px] flex-1">
          <label className={labelClass}>Notes (optional)</label>
          <input
            className={inputClass}
            value={draft.notes}
            disabled={!props.canEdit}
            placeholder="e.g. KPLC confirmation QGH7…, bought by caretaker"
            onChange={(event) => onChange({ ...draft, notes: event.target.value })}
          />
        </div>
        <button
          type="button"
          onClick={props.onSave}
          disabled={props.busy || !props.canEdit || !draft.tokenNo.trim()}
          className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-slate-700 disabled:opacity-50"
        >
          {props.busy ? <Loader2 className="h-3 w-3 animate-spin" /> : "Log token"}
        </button>
        <span className="text-[10px] text-slate-500">
          Reference only — a token never creates a charge.
        </span>
      </div>

      {props.logs.length > 0 && (
        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[560px] text-left text-[11px]">
            <thead>
              <tr className="border-b border-slate-200 text-[10px] uppercase tracking-wide text-slate-500">
                <th className="py-1 pr-2">Meter</th>
                <th className="py-1 pr-2">Token</th>
                <th className="py-1 pr-2">Amount</th>
                <th className="py-1 pr-2">kWh</th>
                <th className="py-1 pr-2">Purchased</th>
                <th className="py-1">Logged by</th>
              </tr>
            </thead>
            <tbody>
              {props.logs.map((row) => (
                <tr key={row.id} className="border-b border-slate-100">
                  <td className="py-1 pr-2 text-slate-700">{unitLabel(row.tenantId)}</td>
                  <td className="py-1 pr-2 font-mono text-[10px] text-slate-700">
                    {row.tokenNo}
                  </td>
                  <td className="py-1 pr-2 font-semibold text-slate-800">{money(row.amount)}</td>
                  <td className="py-1 pr-2 text-slate-700">
                    {(Number(row.unitsKwh) || 0) > 0 ? `${row.unitsKwh} kWh` : "—"}
                  </td>
                  <td className="py-1 pr-2 text-slate-600">{row.purchasedAt || "—"}</td>
                  <td className="py-1 text-slate-500">{row.createdBy || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
