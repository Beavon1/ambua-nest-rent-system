import type {
  AmbuaBackupV3,
  AmbuaBackupV3Agreement,
  AmbuaBackupV3Message,
  AmbuaBackupV3Payment,
  AmbuaBackupV3Plot,
  AmbuaBackupV3Remittance,
  AmbuaBackupV3Tenant,
  StampBorderStyle,
  StampMode,
  StampPosition,
} from "./types";
import { z } from "zod";
import { agencyTermsShape, plotTermsShape } from "./plot-terms-input";
import { getCurrentPeriod, getTodayISO, normalizeMpesaCode } from "./format";

type AnyRecord = Record<string, unknown>;

function asRecord(val: unknown): AnyRecord | null {
  return val && typeof val === "object" && !Array.isArray(val)
    ? (val as AnyRecord)
    : null;
}

/** Terms from the file, or undefined when missing or invalid. */
function pickTerms(value: unknown, schema: z.ZodType<Record<string, string | number | null | undefined>>) {
  const parsed = value ? schema.safeParse(value) : null;
  return parsed?.success ? (parsed.data as Record<string, string | number | null>) : undefined;
}

function asArray(val: unknown): unknown[] {
  return Array.isArray(val) ? val : [];
}

function pickString(obj: AnyRecord, keys: string[], fallback = ""): string {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === "string" && val.trim() !== "") {
      return val.trim();
    }
    if (typeof val === "number" && Number.isFinite(val)) {
      return String(val);
    }
  }
  return fallback;
}

function pickOptionalString(obj: AnyRecord, keys: string[]): string | undefined {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === "string" && val.trim() !== "") {
      return val.trim();
    }
  }
  return undefined;
}

function pickNumber(obj: AnyRecord, keys: string[], fallback = 0): number {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === "number" && Number.isFinite(val)) {
      return val;
    }
    if (typeof val === "string" && val.trim() !== "") {
      const cleaned = val.replace(/[^0-9.-]/g, "");
      const parsed = Number(cleaned);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return fallback;
}

function pickOptionalNumber(obj: AnyRecord, keys: string[]): number | undefined {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === "number" && Number.isFinite(val)) {
      return val;
    }
    if (typeof val === "string" && val.trim() !== "") {
      const cleaned = val.replace(/[^0-9.-]/g, "");
      const parsed = Number(cleaned);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return undefined;
}

function normalizeCommissionRate(raw: number, fallback = 5): number {
  if (!Number.isFinite(raw) || raw < 0) return fallback;
  if (raw > 0 && raw < 1) {
    return Number((raw * 100).toFixed(2));
  }
  if (raw > 100) return fallback;
  return Number(raw.toFixed(2));
}

function normalizeBillingPeriod(rawPeriod: string, fallbackDate: string): string {
  const trimmed = rawPeriod.trim();
  if (/^\d{4}-\d{2}$/.test(trimmed)) return trimmed;
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return trimmed.slice(0, 7);
  const slashMatch = trimmed.match(/^(\d{4})\/(\d{1,2})$/);
  if (slashMatch) {
    return `${slashMatch[1]}-${slashMatch[2].padStart(2, "0")}`;
  }
  const monthYearMatch = trimmed.match(/^(\d{1,2})[-/](\d{4})$/);
  if (monthYearMatch) {
    return `${monthYearMatch[2]}-${monthYearMatch[1].padStart(2, "0")}`;
  }
  const parsed = new Date(trimmed);
  if (!Number.isNaN(parsed.getTime()) && /\d{4}/.test(trimmed)) {
    return `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, "0")}`;
  }
  if (/^\d{4}-\d{2}/.test(fallbackDate)) {
    return fallbackDate.slice(0, 7);
  }
  return getCurrentPeriod();
}

function normalizePaymentDate(rawDate: string, billingPeriod: string): string {
  const trimmed = rawDate.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  if (/^\d{4}-\d{2}-\d{2}T/.test(trimmed)) return trimmed.slice(0, 10);
  const parsed = new Date(trimmed);
  if (!Number.isNaN(parsed.getTime()) && /\d{4}/.test(trimmed)) {
    return `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, "0")}-${String(
      parsed.getDate()
    ).padStart(2, "0")}`;
  }
  if (/^\d{4}-\d{2}$/.test(billingPeriod)) {
    return `${billingPeriod}-05`;
  }
  return getTodayISO();
}

export interface NormalizedBackupResult {
  detectedFormat: string;
  normalized: AmbuaBackupV3;
  warnings: string[];
}

const PAYMENT_TEXT_FIELDS = [
  "approvalStage",
  "voidedAt",
  "voidReason",
  "voidedByName",
  "chargeType",
  "splitGroupId",
  "splitParentId",
] as const;
const PAYMENT_AMOUNT_FIELDS = [
  "rentAmount",
  "waterAmount",
  "powerAmount",
  "penaltyAmount",
  "depositAmount",
] as const;

/** Void state and allocations, copied only when the backup actually has them. */
function paymentLedgerFields(rec: Record<string, unknown>): Partial<AmbuaBackupV3Payment> {
  const fields: Partial<AmbuaBackupV3Payment> = {};
  for (const key of PAYMENT_TEXT_FIELDS) {
    if (typeof rec[key] === "string") fields[key] = rec[key].slice(0, 400);
  }
  for (const key of PAYMENT_AMOUNT_FIELDS) {
    const amount = Number(rec[key]);
    if (rec[key] !== undefined && Number.isFinite(amount) && amount >= 0) fields[key] = amount;
  }
  return fields;
}

export function normalizeAmbuaBackupInput(rawInput: unknown): NormalizedBackupResult {
  const root = asRecord(rawInput);
  if (!root) {
    throw new Error("Invalid JSON payload: root must be a JSON object.");
  }

  const container =
    asRecord(root.data) ?? asRecord(root.snapshot) ?? asRecord(root.payload) ?? root;

  const detectedFormat = pickString(
    root,
    ["format", "schema", "schemaVersion", "backupFormat", "appVersion", "version"],
    pickString(container, ["format", "version"], "ambua-nest-v3")
  );

  const warnings: string[] = [];

  const rawAgency = asRecord(container.agency) ?? asRecord(root.agency) ?? asRecord(root.settings);
  const defaultCommission = normalizeCommissionRate(
    rawAgency
      ? pickNumber(
          rawAgency,
          ["defaultCommissionRate", "commissionRate", "commission", "default_commission_rate"],
          5
        )
      : 5,
    5
  );

  const rawStampMode = rawAgency
    ? pickOptionalString(rawAgency, ["stampMode", "stamp_mode"])
    : undefined;
  const rawBorderStyle = rawAgency
    ? pickOptionalString(rawAgency, ["stampBorderStyle", "stamp_border_style"])
    : undefined;
  const rawStampPos = rawAgency
    ? pickOptionalString(rawAgency, ["stampPosition", "stamp_position"])
    : undefined;

  const agency: AmbuaBackupV3["agency"] = {
    id: rawAgency ? pickOptionalString(rawAgency, ["id"]) : undefined,
    name: rawAgency
      ? pickString(rawAgency, ["name", "agencyName", "companyName"], "Ambua Nest Realty")
      : "Ambua Nest Realty",
    displayName: rawAgency
      ? pickOptionalString(rawAgency, ["displayName", "display_name", "brandAlias"])
      : undefined,
    defaultCommissionRate: defaultCommission,
    terms: rawAgency ? pickTerms(rawAgency.terms, z.object(agencyTermsShape)) : undefined,
    currency: rawAgency ? pickString(rawAgency, ["currency"], "KES") : "KES",
    phone: rawAgency ? pickOptionalString(rawAgency, ["phone", "phoneNumber", "contact"]) : undefined,
    secondaryPhone: rawAgency
      ? pickOptionalString(rawAgency, ["secondaryPhone", "secondary_phone", "altPhone"])
      : undefined,
    email: rawAgency ? pickOptionalString(rawAgency, ["email"]) : undefined,
    address: rawAgency ? pickOptionalString(rawAgency, ["address", "location"]) : undefined,
    paybillNumber: rawAgency
      ? pickOptionalString(rawAgency, ["paybillNumber", "paybill", "paybill_number", "mpesaPaybill"])
      : undefined,
    accountPrefix: rawAgency
      ? pickOptionalString(rawAgency, ["accountPrefix", "account_prefix"])
      : undefined,
    paybillNotes: rawAgency
      ? pickOptionalString(rawAgency, ["paybillNotes", "paybill_notes", "payoutNotes"])
      : undefined,
    receiptThankYouNote: rawAgency
      ? pickOptionalString(rawAgency, ["receiptThankYouNote", "receipt_thank_you_note", "thankYouNote"])
      : undefined,
    logoUrl: rawAgency ? pickOptionalString(rawAgency, ["logoUrl", "logo_url", "logoDataUrl"]) : undefined,
    logoScale: rawAgency ? pickOptionalNumber(rawAgency, ["logoScale", "logo_scale"]) : undefined,
    stampMode:
      rawStampMode === "image" || rawStampMode === "generated"
        ? (rawStampMode as StampMode)
        : undefined,
    stampImageUrl: rawAgency
      ? pickOptionalString(rawAgency, ["stampImageUrl", "stamp_image_url"])
      : undefined,
    stampTitle: rawAgency
      ? pickOptionalString(rawAgency, ["stampTitle", "stamp_title"])
      : undefined,
    stampSubtitle: rawAgency
      ? pickOptionalString(rawAgency, ["stampSubtitle", "stamp_subtitle"])
      : undefined,
    stampFooter: rawAgency
      ? pickOptionalString(rawAgency, ["stampFooter", "stamp_footer"])
      : undefined,
    stampColor: rawAgency
      ? pickOptionalString(rawAgency, ["stampColor", "stamp_color"])
      : undefined,
    stampBorderStyle:
      rawBorderStyle === "double-circle" ||
      rawBorderStyle === "rectangle-double" ||
      rawBorderStyle === "badge-oval" ||
      rawBorderStyle === "dashed-rect"
        ? (rawBorderStyle as StampBorderStyle)
        : undefined,
    stampRotation: rawAgency
      ? pickOptionalNumber(rawAgency, ["stampRotation", "stamp_rotation"])
      : undefined,
    stampOpacity: rawAgency
      ? pickOptionalNumber(rawAgency, ["stampOpacity", "stamp_opacity"])
      : undefined,
    stampPosition:
      rawStampPos === "bottom-right" ||
      rawStampPos === "bottom-left" ||
      rawStampPos === "top-right" ||
      rawStampPos === "center-watermark"
        ? (rawStampPos as StampPosition)
        : undefined,
    stampScale: rawAgency
      ? pickOptionalNumber(rawAgency, ["stampScale", "stamp_scale"])
      : undefined,
  };

  const rawPlots = asArray(container.plots ?? container.properties ?? container.estates);
  const rawTenants = asArray(container.tenants ?? container.occupants ?? container.units);
  const rawPayments = asArray(container.payments ?? container.transactions ?? container.receipts);
  const rawAgreements = asArray(container.agreements ?? container.leases ?? container.contracts);
  const rawRemittances = asArray(container.remittances ?? container.payouts);
  const rawMessages = asArray(container.messages ?? container.tenantMessages ?? container.reminders);

  const plots: AmbuaBackupV3Plot[] = [];
  const tenants: AmbuaBackupV3Tenant[] = [];
  const payments: AmbuaBackupV3Payment[] = [];
  const agreements: AmbuaBackupV3Agreement[] = [];
  const remittances: AmbuaBackupV3Remittance[] = [];
  const messages: AmbuaBackupV3Message[] = [];

  for (const item of rawPlots) {
    const rec = asRecord(item);
    if (!rec) continue;
    const name = pickString(rec, ["name", "plotName", "plot_name", "title", "propertyName"]);
    if (!name) {
      warnings.push("Skipped a plot entry missing a name.");
      continue;
    }

    const plotId = pickString(rec, ["id", "plotId", "plot_id"]) || undefined;
    const rawCommission = pickNumber(
      rec,
      ["commissionRate", "commission_rate", "commission", "managementCommission", "managementFeePercent"],
      defaultCommission
    );

    const normalizedPlot: AmbuaBackupV3Plot = {
      id: plotId,
      name,
      code: pickString(rec, ["code", "plotCode", "shortCode"]),
      location: pickString(rec, ["location", "area", "address"]),
      landlordName: pickString(
        rec,
        ["landlordName", "landlord_name", "landlord", "owner", "ownerName"],
        "Benedict Nyatangi"
      ),
      landlordPhone: pickString(rec, ["landlordPhone", "landlord_phone", "ownerPhone"]),
      commissionRate: normalizeCommissionRate(rawCommission, defaultCommission),
      totalUnits: Math.max(
        0,
        Math.round(pickNumber(rec, ["totalUnits", "total_units", "unitsCount", "units"], 0))
      ),
      notes: pickString(rec, ["notes", "description"]),
      terms: pickTerms(rec.terms, z.object(plotTermsShape)),
    };
    plots.push(normalizedPlot);

    const nestedTenants = asArray(rec.tenants);
    for (const nt of nestedTenants) {
      const tRec = asRecord(nt);
      if (!tRec) continue;
      rawTenants.push({
        ...tRec,
        plotId: tRec.plotId ?? tRec.plot_id ?? plotId,
        plotName: tRec.plotName ?? tRec.plot_name ?? name,
      });
    }
  }

  for (const item of rawTenants) {
    const rec = asRecord(item);
    if (!rec) continue;
    const fullName = pickString(rec, ["fullName", "full_name", "name", "tenantName", "tenant_name"]);
    const unitNumber = pickString(
      rec,
      ["unitNumber", "unit_number", "unit", "houseNumber", "house_no", "room"],
      "Unit"
    );
    if (!fullName) {
      warnings.push(`Skipped tenant in unit "${unitNumber}" missing fullName.`);
      continue;
    }

    const rawStatus = pickString(rec, ["status", "tenantStatus"], "active").toLowerCase();
    const status =
      rawStatus === "vacated" || rawStatus === "inactive" || rawStatus === "former"
        ? "vacated"
        : rawStatus === "notice" || rawStatus === "vacant"
        ? rawStatus
        : "active";

    tenants.push({
      id: pickString(rec, ["id", "tenantId", "tenant_id"]) || undefined,
      plotId: pickString(rec, ["plotId", "plot_id", "propertyId"]) || undefined,
      plotName: pickString(rec, ["plotName", "plot_name", "plot", "propertyName"]) || undefined,
      unitNumber,
      fullName,
      phone: pickString(rec, ["phone", "phoneNumber", "phone_number", "mobile", "contact"]),
      idNumber: pickString(rec, ["idNumber", "id_number", "nationalId"]),
      monthlyRent: Math.max(0, pickNumber(rec, ["monthlyRent", "monthly_rent", "rent", "rentAmount", "amount"], 0)),
      depositAmount: Math.max(0, pickNumber(rec, ["depositAmount", "deposit_amount", "deposit"], 0)),
      arrearsBroughtForward: pickNumber(
        rec,
        ["arrearsBroughtForward", "arrears_brought_forward", "arrears", "openingBalance", "previousBalance"],
        0
      ),
      status,
      moveInDate: pickString(rec, ["moveInDate", "move_in_date", "startDate", "joinedAt"]),
      notes: pickString(rec, ["notes", "remarks"]),
    });

    const nestedPayments = asArray(rec.payments);
    for (const np of nestedPayments) {
      const pRec = asRecord(np);
      if (!pRec) continue;
      rawPayments.push({
        ...pRec,
        tenantId: pRec.tenantId ?? pRec.tenant_id ?? rec.id,
        tenantName: pRec.tenantName ?? fullName,
        unitNumber: pRec.unitNumber ?? unitNumber,
        plotId: pRec.plotId ?? pRec.plot_id ?? rec.plotId ?? rec.plot_id,
        plotName: pRec.plotName ?? pRec.plot_name ?? rec.plotName ?? rec.plot_name,
      });
    }
  }

  for (const item of rawPayments) {
    const rec = asRecord(item);
    if (!rec) continue;
    const amount = pickNumber(rec, ["amount", "amountPaid", "amount_paid", "paid", "value"], 0);
    if (amount <= 0) {
      warnings.push("Skipped a payment record with amount <= 0.");
      continue;
    }

    const rawDate = pickString(rec, ["paymentDate", "payment_date", "date", "paidAt", "paid_at", "createdAt"], "");
    const rawPeriod = pickString(
      rec,
      ["billingPeriod", "billing_period", "period", "month", "forMonth", "rentMonth"],
      ""
    );
    const billingPeriod = normalizeBillingPeriod(rawPeriod, rawDate);
    const paymentDate = normalizePaymentDate(rawDate, billingPeriod);

    payments.push({
      id: pickString(rec, ["id", "paymentId", "payment_id"]) || undefined,
      plotId: pickString(rec, ["plotId", "plot_id", "propertyId"]) || undefined,
      plotName: pickString(rec, ["plotName", "plot_name", "plot"]) || undefined,
      tenantId: pickString(rec, ["tenantId", "tenant_id"]) || undefined,
      tenantName: pickString(rec, ["tenantName", "tenant_name", "tenant"]) || undefined,
      unitNumber: pickString(rec, ["unitNumber", "unit_number", "unit"]) || undefined,
      amount,
      mpesaCode: normalizeMpesaCode(
        pickString(rec, [
          "mpesaCode",
          "mpesa_code",
          "mpesaRef",
          "mpesaReference",
          "transactionCode",
          "transaction_code",
          "reference",
          "receiptNumber",
          "code",
        ])
      ),
      paymentMethod: pickString(rec, ["paymentMethod", "payment_method", "method", "channel"], "M-Pesa"),
      paymentDate,
      billingPeriod,
      notes: pickString(rec, ["notes", "description", "remarks"]),
      ...paymentLedgerFields(rec),
    });
  }

  for (const item of rawAgreements) {
    const rec = asRecord(item);
    if (!rec) continue;
    const startDate = pickString(rec, ["startDate", "start_date", "signedAt"], getTodayISO());
    agreements.push({
      id: pickString(rec, ["id", "agreementId", "agreement_id"]) || undefined,
      plotId: pickString(rec, ["plotId", "plot_id"]) || undefined,
      plotName: pickString(rec, ["plotName", "plot_name", "plot"]) || undefined,
      tenantId: pickString(rec, ["tenantId", "tenant_id"]) || undefined,
      tenantName: pickString(rec, ["tenantName", "tenant_name"]) || undefined,
      unitNumber: pickString(rec, ["unitNumber", "unit_number", "unit"]) || undefined,
      startDate,
      endDate: pickString(rec, ["endDate", "end_date"]),
      monthlyRent: Math.max(0, pickNumber(rec, ["monthlyRent", "monthly_rent", "rent"], 0)),
      depositAmount: Math.max(0, pickNumber(rec, ["depositAmount", "deposit_amount", "deposit"], 0)),
      status: pickString(rec, ["status"], "active"),
      terms: pickString(rec, ["terms", "notes"]),
      signedAt: pickString(rec, ["signedAt", "signed_at"], startDate),
    });
  }

  for (const item of rawRemittances) {
    const rec = asRecord(item);
    if (!rec) continue;
    const rawDate = pickString(rec, ["remittanceDate", "remittance_date", "date"], getTodayISO());
    const billingPeriod = normalizeBillingPeriod(
      pickString(rec, ["billingPeriod", "billing_period", "period"], ""),
      rawDate
    );
    remittances.push({
      id: pickString(rec, ["id"]) || undefined,
      plotId: pickString(rec, ["plotId", "plot_id"]) || undefined,
      plotName: pickString(rec, ["plotName", "plot_name", "plot"]) || undefined,
      landlordName: pickString(rec, ["landlordName", "landlord_name", "landlord"], "Benedict Nyatangi"),
      billingPeriod,
      grossCollected: Math.max(0, pickNumber(rec, ["grossCollected", "gross_collected"], 0)),
      commissionRate: normalizeCommissionRate(
        pickNumber(rec, ["commissionRate", "commission_rate"], defaultCommission),
        defaultCommission
      ),
      commissionAmount: Math.max(0, pickNumber(rec, ["commissionAmount", "commission_amount"], 0)),
      netRemitted: Math.max(0, pickNumber(rec, ["netRemitted", "net_remitted"], 0)),
      remittanceDate: normalizePaymentDate(rawDate, billingPeriod),
      referenceCode: pickString(rec, ["referenceCode", "reference_code", "reference"]),
      paymentMethod: pickString(rec, ["paymentMethod", "payment_method"], "Bank Transfer"),
      status: pickString(rec, ["status"], "remitted"),
      stampLabel: pickString(
        rec,
        ["stampLabel", "stamp_label"],
        "COLLECTED & REMITTED TO LANDLORD"
      ),
      notes: pickString(rec, ["notes"]),
    });
  }

  for (const item of rawMessages) {
    const rec = asRecord(item);
    if (!rec) continue;
    const body = pickString(rec, ["body", "message", "text"]);
    if (!body) continue;
    messages.push({
      id: pickString(rec, ["id"]) || undefined,
      plotId: pickString(rec, ["plotId", "plot_id"]) || undefined,
      plotName: pickString(rec, ["plotName", "plot_name"]) || undefined,
      tenantId: pickString(rec, ["tenantId", "tenant_id"]) || undefined,
      tenantName: pickString(rec, ["tenantName", "tenant_name"]) || undefined,
      unitNumber: pickString(rec, ["unitNumber", "unit_number"]) || undefined,
      messageType: pickString(rec, ["messageType", "message_type"], "reminder"),
      channel: pickString(rec, ["channel"], "whatsapp"),
      billingPeriod: pickString(rec, ["billingPeriod", "billing_period"], ""),
      subject: pickString(rec, ["subject"], ""),
      body,
      recipientPhone: pickString(rec, ["recipientPhone", "recipient_phone", "phone"], ""),
    });
  }

  if (
    plots.length === 0 &&
    tenants.length === 0 &&
    payments.length === 0 &&
    agreements.length === 0 &&
    remittances.length === 0 &&
    messages.length === 0
  ) {
    throw new Error(
      "No valid Ambua Nest Realty records (plots, tenants, payments, or agreements) found in the JSON file."
    );
  }

  return {
    detectedFormat,
    warnings,
    normalized: {
      format: "ambua-nest-v3",
      version: 3,
      exportedAt: pickString(root, ["exportedAt", "exported_at", "timestamp"], new Date().toISOString()),
      agency,
      plots,
      tenants,
      payments,
      agreements,
      remittances,
      messages,
    },
  };
}

export function createSampleAmbuaBackupV3(): AmbuaBackupV3 {
  const period = getCurrentPeriod();
  return {
    format: "ambua-nest-v3",
    version: 3,
    exportedAt: new Date().toISOString(),
    agency: {
      id: "ambua-nest-agency",
      name: "Ambua Nest Realty",
      displayName: "Ambua Nest Realty",
      defaultCommissionRate: 5,
      currency: "KES",
      // Ambua Nest Realty's own demo record — the only place these values live
      // in code besides the database row and PLATFORM_COMPLIANCE.
      phone: "+254 718 442 910",
      email: "management@ambuanestrealty.co.ke",
      address: "Eldoret CBD, Uasin Gishu County, Kenya",
      paybillNumber: "522533",
      accountPrefix: "AMBUA",
    },
    plots: [
      {
        id: "plot-benom-chinese",
        name: "BENOM CHINESE",
        code: "BN-CHN",
        location: "Langas / Chinese Road, Eldoret",
        landlordName: "Benedict Nyatangi",
        landlordPhone: "+254 722 810 430",
        commissionRate: 5,
        totalUnits: 12,
      },
      {
        id: "plot-benom-kokwas",
        name: "Benom kokwas",
        code: "BN-KKW",
        location: "Kokwas Estate, Eldoret",
        landlordName: "Benedict Nyatangi",
        landlordPhone: "+254 722 810 430",
        commissionRate: 5,
        totalUnits: 10,
      },
      {
        id: "plot-benom-langas-kisumu-ndogo",
        name: "Benom langas kisumu ndogo",
        code: "BN-LKN",
        location: "Langas Kisumu Ndogo, Eldoret",
        landlordName: "Benedict Nyatangi",
        landlordPhone: "+254 722 810 430",
        commissionRate: 5,
        totalUnits: 14,
      },
    ],
    tenants: [
      {
        id: "ten-chn-a1",
        plotId: "plot-benom-chinese",
        plotName: "BENOM CHINESE",
        unitNumber: "A1",
        fullName: "Grace Wanjiku Kamau",
        phone: "0714 228 901",
        monthlyRent: 8500,
        status: "active",
      },
      {
        id: "ten-chn-a5",
        plotId: "plot-benom-chinese",
        plotName: "BENOM CHINESE",
        unitNumber: "A5",
        fullName: "Peter Mutua Musyoka",
        phone: "0725 883 201",
        monthlyRent: 8000,
        status: "active",
      },
      {
        id: "ten-kkw-b4",
        plotId: "plot-benom-kokwas",
        plotName: "Benom kokwas",
        unitNumber: "B4",
        fullName: "Lilian Chepkoech Koech",
        phone: "0716 490 772",
        monthlyRent: 6500,
        status: "active",
      },
      {
        id: "ten-lkn-c4",
        plotId: "plot-benom-langas-kisumu-ndogo",
        plotName: "Benom langas kisumu ndogo",
        unitNumber: "C4",
        fullName: "Josephat Simiyu Wafula",
        phone: "0704 339 185",
        monthlyRent: 6000,
        status: "active",
      },
    ],
    payments: [
      {
        id: "pay-sample-a5",
        plotId: "plot-benom-chinese",
        plotName: "BENOM CHINESE",
        tenantId: "ten-chn-a5",
        unitNumber: "A5",
        tenantName: "Peter Mutua Musyoka",
        amount: 8000,
        mpesaCode: "TD49X1K5PM",
        paymentMethod: "M-Pesa",
        paymentDate: `${period}-05`,
        billingPeriod: period,
        notes: "Restored from ambua-nest-v3 sample backup",
      },
      {
        id: "pay-sample-b4",
        plotId: "plot-benom-kokwas",
        plotName: "Benom kokwas",
        tenantId: "ten-kkw-b4",
        unitNumber: "B4",
        tenantName: "Lilian Chepkoech Koech",
        amount: 6500,
        mpesaCode: "TD49Z8L2QN",
        paymentMethod: "M-Pesa",
        paymentDate: `${period}-06`,
        billingPeriod: period,
        notes: "Restored from ambua-nest-v3 sample backup",
      },
    ],
    agreements: [],
    remittances: [],
    messages: [],
  };
}
