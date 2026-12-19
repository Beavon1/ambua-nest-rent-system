/**
 * Modes of payment, modes of receiving, and the rails an agency receives on.
 *
 * Two different things share the word "mode" and they are deliberately kept
 * apart:
 *
 *   • `paymentMode`   — HOW the money arrived (`mpesa_send_money`,
 *                       `mpesa_paybill`, `mpesa_till`, `bank_transfer`, `cash`,
 *                       `mpesa_stk_push`). Recorded on every ledger row.
 *   • `receivingMode` — WHERE the agency (or landlord) received it
 *                       (`paybill`, `till`, `bank`, `cash`). Decides which
 *                       account details a prompt prints.
 *
 * Everything is `agency_id`-scoped: a rail read for agency A can never return
 * agency B's account numbers.
 */
import crypto from "crypto";
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { agencies, agencyReceivingAccounts, plots } from "@/db/schema";

export type PaymentMode =
  | "mpesa_send_money"
  | "mpesa_paybill"
  | "mpesa_till"
  | "bank_transfer"
  | "cash"
  | "mpesa_stk_push";

export type ReceivingMode = "paybill" | "till" | "bank" | "cash";

export type ChargeType = "rent" | "water" | "power" | "penalty" | "mixed" | "other";

export const PAYMENT_MODES: Array<{ id: PaymentMode; label: string; hint: string }> = [
  {
    id: "mpesa_send_money",
    label: "M-Pesa Send Money",
    hint: "Tenant sends to the agency or landlord number directly.",
  },
  {
    id: "mpesa_paybill",
    label: "M-Pesa Paybill",
    hint: "Business number + account reference (e.g. HFCB-04).",
  },
  { id: "mpesa_till", label: "M-Pesa Till (Buy Goods)", hint: "Till number, no account." },
  { id: "bank_transfer", label: "Bank transfer", hint: "Bank name, code and account number." },
  { id: "cash", label: "Cash", hint: "Cash at the office / caretaker desk." },
  {
    id: "mpesa_stk_push",
    label: "M-Pesa STK Push",
    hint: "Office prompts the tenant's phone; they enter their PIN.",
  },
];

export const RECEIVING_MODES: Array<{ id: ReceivingMode; label: string }> = [
  { id: "paybill", label: "M-Pesa Paybill" },
  { id: "till", label: "M-Pesa Till" },
  { id: "bank", label: "Bank account" },
  { id: "cash", label: "Cash desk" },
];

export const CHARGE_TYPES: Array<{ id: ChargeType; label: string }> = [
  { id: "rent", label: "Rent" },
  { id: "water", label: "Water" },
  { id: "power", label: "Power" },
  { id: "penalty", label: "Penalty" },
  { id: "mixed", label: "Mixed" },
  { id: "other", label: "Other" },
];

export function isPaymentMode(value: unknown): value is PaymentMode {
  return PAYMENT_MODES.some((mode) => mode.id === value);
}

export function isReceivingMode(value: unknown): value is ReceivingMode {
  return RECEIVING_MODES.some((mode) => mode.id === value);
}

export function isChargeType(value: unknown): value is ChargeType {
  return CHARGE_TYPES.some((charge) => charge.id === value);
}

export function paymentModeLabel(mode: string): string {
  return PAYMENT_MODES.find((m) => m.id === mode)?.label ?? "M-Pesa";
}

export function receivingModeLabel(mode: string): string {
  return RECEIVING_MODES.find((m) => m.id === mode)?.label ?? "—";
}

export function parseModeList(raw: string | null | undefined): PaymentMode[] {
  const list = (raw ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(isPaymentMode);
  return list.length ? Array.from(new Set(list)) : ["mpesa_send_money", "mpesa_paybill", "cash"];
}

/** Maps a receiving rail to the payment mode it implies. */
export function paymentModeForRail(rail: ReceivingMode): PaymentMode {
  switch (rail) {
    case "paybill":
      return "mpesa_paybill";
    case "till":
      return "mpesa_till";
    case "bank":
      return "bank_transfer";
    default:
      return "cash";
  }
}

/** Which receiving rails can be driven by an STK Push prompt. */
export function railSupportsStk(rail: ReceivingMode): boolean {
  return rail === "paybill" || rail === "till";
}

export interface ReceivingRail {
  /** `paybill` | `till` | `bank` | `cash` */
  rail: ReceivingMode;
  label: string;
  /** Paybill / Till business number. */
  businessNo: string;
  accountNo: string;
  accountRefRule: string;
  bankName: string;
  bankCode: string;
  bankAccountName: string;
  bankAccountNumber: string;
  /** TRUE when this rail is the default for prompts. */
  isDefault: boolean;
  /** TRUE when an STK Push can be sent for this rail. */
  stkCapable: boolean;
  /** Source of the rail: agency-configured or derived from legacy columns. */
  source: "table" | "legacy";
}

export interface AgencyRailSummary {
  agencyId: string;
  agencyName: string;
  paymentModes: PaymentMode[];
  receivingDefault: ReceivingMode;
  collectionModeDefault: "direct_to_landlord" | "agency_collected_remit";
  stkEnabled: boolean;
  stkShortcode: string;
  stkShortcodeType: string;
  rails: ReceivingRail[];
}

function legacyRails(agency: {
  paybillNumber: string;
  accountPrefix: string;
  defaultPaybillBusinessNo: string;
  tillNumber: string;
  bankName: string;
  bankCode: string;
  bankAccountNumber: string;
  bankAccountName: string;
  receivingModeDefault: string;
}): ReceivingRail[] {
  const rails: ReceivingRail[] = [];
  const paybill = (agency.defaultPaybillBusinessNo || agency.paybillNumber || "").trim();
  if (paybill) {
    rails.push({
      rail: "paybill",
      label: "M-Pesa Paybill",
      businessNo: paybill,
      accountNo: "",
      accountRefRule: agency.accountPrefix || "AMBUA",
      bankName: "",
      bankCode: "",
      bankAccountName: "",
      bankAccountNumber: "",
      isDefault: agency.receivingModeDefault === "paybill",
      stkCapable: true,
      source: "legacy",
    });
  }
  if ((agency.tillNumber ?? "").trim()) {
    rails.push({
      rail: "till",
      label: "M-Pesa Till",
      businessNo: agency.tillNumber.trim(),
      accountNo: "",
      accountRefRule: "",
      bankName: "",
      bankCode: "",
      bankAccountName: "",
      bankAccountNumber: "",
      isDefault: agency.receivingModeDefault === "till",
      stkCapable: true,
      source: "legacy",
    });
  }
  if ((agency.bankAccountNumber ?? "").trim()) {
    rails.push({
      rail: "bank",
      label: agency.bankName || "Bank account",
      businessNo: "",
      accountNo: agency.bankAccountNumber.trim(),
      accountRefRule: agency.accountPrefix || "",
      bankName: agency.bankName,
      bankCode: agency.bankCode,
      bankAccountName: agency.bankAccountName,
      bankAccountNumber: agency.bankAccountNumber,
      isDefault: agency.receivingModeDefault === "bank",
      stkCapable: false,
      source: "legacy",
    });
  }
  rails.push({
    rail: "cash",
    label: "Cash at the office",
    businessNo: "",
    accountNo: "",
    accountRefRule: "",
    bankName: "",
    bankCode: "",
    bankAccountName: "",
    bankAccountNumber: "",
    isDefault: agency.receivingModeDefault === "cash" || rails.length === 0,
    stkCapable: false,
    source: "legacy",
  });
  return rails;
}

/**
 * The rails an agency receives on, defaults first.
 *
 * Falls back to the legacy single-Paybill columns (`paybillNumber`,
 * `defaultPaybillBusinessNo`, `accountPrefix`) so every existing agency keeps
 * working without being reconfigured.
 */
export async function loadAgencyRails(agencyId: string): Promise<AgencyRailSummary> {
  const [agency] = await db
    .select()
    .from(agencies)
    .where(eq(agencies.id, agencyId))
    .limit(1);

  if (!agency) {
    return {
      agencyId,
      agencyName: "",
      paymentModes: parseModeList(""),
      receivingDefault: "paybill",
      collectionModeDefault: "agency_collected_remit",
      stkEnabled: false,
      stkShortcode: "",
      stkShortcodeType: "CustomerPayBillOnline",
      rails: [],
    };
  }

  const rows = await db
    .select()
    .from(agencyReceivingAccounts)
    .where(
      and(
        eq(agencyReceivingAccounts.agencyId, agencyId),
        eq(agencyReceivingAccounts.active, true)
      )
    )
    .orderBy(asc(agencyReceivingAccounts.rail));

  const rails: ReceivingRail[] = rows.length
    ? rows.map((row) => ({
        rail: isReceivingMode(row.rail) ? row.rail : "paybill",
        label: row.label || receivingModeLabel(row.rail),
        businessNo: row.businessNo,
        accountNo: row.accountNo,
        accountRefRule: row.accountRefRule,
        bankName: row.bankName,
        bankCode: row.bankCode,
        bankAccountName: row.bankAccountName,
        bankAccountNumber: row.bankAccountNumber,
        isDefault: Boolean(row.isDefault),
        stkCapable: Boolean(row.stkCapable),
        source: "table" as const,
      }))
    : legacyRails({
        paybillNumber: agency.paybillNumber,
        accountPrefix: agency.accountPrefix,
        defaultPaybillBusinessNo: agency.defaultPaybillBusinessNo,
        tillNumber: agency.tillNumber,
        bankName: agency.bankName,
        bankCode: agency.bankCode,
        bankAccountNumber: agency.bankAccountNumber,
        bankAccountName: agency.bankAccountName,
        receivingModeDefault: agency.receivingModeDefault,
      });

  const receivingDefault = isReceivingMode(agency.receivingModeDefault)
    ? agency.receivingModeDefault
    : "paybill";
  const ranked = [...rails].sort((a, b) => {
    if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
    if (a.rail === receivingDefault !== (b.rail === receivingDefault)) {
      return a.rail === receivingDefault ? -1 : 1;
    }
    return a.rail.localeCompare(b.rail);
  });

  return {
    agencyId,
    agencyName: agency.displayName || agency.name,
    paymentModes: parseModeList(agency.paymentModes),
    receivingDefault,
    collectionModeDefault:
      agency.collectionModeDefault === "direct_to_landlord"
        ? "direct_to_landlord"
        : "agency_collected_remit",
    stkEnabled: Boolean(agency.stkEnabled),
    stkShortcode: agency.stkShortcode || "",
    stkShortcodeType:
      agency.stkShortcodeType === "CustomerBuyGoodsOnline"
        ? "CustomerBuyGoodsOnline"
        : "CustomerPayBillOnline",
    rails: ranked,
  };
}

/** One line per rail, ready for a prompt, a receipt footer or a portal page. */
export function describeRails(rails: ReceivingRail[]): string[] {
  return rails.map((rail) => {
    switch (rail.rail) {
      case "paybill": {
        const ref = rail.accountRefRule ? ` · Account: ${rail.accountRefRule}-<unit>` : "";
        return `M-Pesa Paybill ${rail.businessNo}${ref}`;
      }
      case "till":
        return `M-Pesa Till ${rail.businessNo} (Buy Goods)`;
      case "bank": {
        const code = rail.bankCode ? ` (code ${rail.bankCode})` : "";
        const name = rail.bankAccountName ? ` · ${rail.bankAccountName}` : "";
        return `Bank: ${rail.bankName || "Bank"}${code} · A/C ${rail.bankAccountNumber}${name}`;
      }
      default:
        return "Cash at the office (receipt issued on the spot)";
    }
  });
}

/**
 * Effective receiving rail for one plot: the plot's own override wins, then the
 * agency default, then the first configured rail.
 */
export function resolvePlotRail(input: {
  rails: AgencyRailSummary;
  plot: {
    receivingMode?: string | null;
    receivingPaybill?: string | null;
    receivingTill?: string | null;
    receivingBankName?: string | null;
    receivingBankCode?: string | null;
    receivingBankAccount?: string | null;
    receivingAccountRef?: string | null;
  } | null;
}): ReceivingRail {
  const { rails, plot } = input;
  const mode = plot?.receivingMode && isReceivingMode(plot.receivingMode)
    ? plot.receivingMode
    : rails.receivingDefault;

  const fallback =
    rails.rails.find((rail) => rail.rail === mode) ??
    rails.rails[0] ?? {
      rail: "cash" as ReceivingMode,
      label: "Cash at the office",
      businessNo: "",
      accountNo: "",
      accountRefRule: "",
      bankName: "",
      bankCode: "",
      bankAccountName: "",
      bankAccountNumber: "",
      isDefault: true,
      stkCapable: false,
      source: "legacy" as const,
    };

  if (!plot) return fallback;

  // A plot can pin its own destination (e.g. the landlord's own Paybill).
  if (mode === "paybill" && (plot.receivingPaybill ?? "").trim()) {
    return {
      ...fallback,
      businessNo: plot.receivingPaybill!.trim(),
      accountRefRule: (plot.receivingAccountRef ?? "").trim() || fallback.accountRefRule,
      stkCapable: true,
    };
  }
  if (mode === "till" && (plot.receivingTill ?? "").trim()) {
    return { ...fallback, businessNo: plot.receivingTill!.trim(), stkCapable: true };
  }
  if (mode === "bank" && (plot.receivingBankAccount ?? "").trim()) {
    return {
      ...fallback,
      bankName: (plot.receivingBankName ?? "").trim() || fallback.bankName,
      bankCode: (plot.receivingBankCode ?? "").trim() || fallback.bankCode,
      bankAccountNumber: plot.receivingBankAccount!.trim(),
      stkCapable: false,
    };
  }
  return fallback;
}

/** Builds the account reference a tenant should type for a unit. */
export function buildAccountReference(input: {
  rule: string;
  unitNumber: string;
  fallbackPrefix?: string;
}): string {
  const rule = (input.rule || input.fallbackPrefix || "").trim();
  const unit = (input.unitNumber || "").trim().replace(/\s+/g, "");
  if (!rule) return unit;
  if (rule.includes("<unit>")) return rule.replace(/<unit>/gi, unit);
  return unit ? `${rule}-${unit}` : rule;
}

/** Loads the receiving rails for one plot in one call. */
export async function loadPlotRails(agencyId: string, plotId: string) {
  const [summary, plot] = await Promise.all([
    loadAgencyRails(agencyId),
    plotId
      ? db.select().from(plots).where(eq(plots.id, plotId)).limit(1).then((rows) => rows[0] ?? null)
      : Promise.resolve(null),
  ]);
  return { summary, plot, rail: resolvePlotRail({ rails: summary, plot }) };
}

export interface SaveReceivingAccountInput {
  agencyId: string;
  id?: string;
  rail: ReceivingMode;
  label?: string;
  businessNo?: string;
  accountNo?: string;
  accountRefRule?: string;
  bankName?: string;
  bankCode?: string;
  bankAccountName?: string;
  bankAccountNumber?: string;
  isDefault?: boolean;
  stkCapable?: boolean;
  active?: boolean;
  notes?: string;
  actorName: string;
}

/**
 * Creates or updates a receiving account. Setting `isDefault` clears the flag on
 * the agency's other rails in the same transaction so exactly one is default.
 */
export async function saveReceivingAccount(
  input: SaveReceivingAccountInput
): Promise<typeof agencyReceivingAccounts.$inferSelect> {
  const now = new Date();
  if (input.isDefault) {
    await db
      .update(agencyReceivingAccounts)
      .set({ isDefault: false, updatedAt: now })
      .where(eq(agencyReceivingAccounts.agencyId, input.agencyId));
  }

  if (input.id) {
    const [updated] = await db
      .update(agencyReceivingAccounts)
      .set({
        rail: input.rail,
        label: (input.label ?? "").slice(0, 120),
        businessNo: (input.businessNo ?? "").slice(0, 40),
        accountNo: (input.accountNo ?? "").slice(0, 60),
        accountRefRule: (input.accountRefRule ?? "").slice(0, 40),
        bankName: (input.bankName ?? "").slice(0, 120),
        bankCode: (input.bankCode ?? "").slice(0, 20),
        bankAccountName: (input.bankAccountName ?? "").slice(0, 120),
        bankAccountNumber: (input.bankAccountNumber ?? "").slice(0, 60),
        isDefault: Boolean(input.isDefault),
        stkCapable: Boolean(input.stkCapable) && railSupportsStk(input.rail),
        active: input.active !== false,
        notes: (input.notes ?? "").slice(0, 400),
        updatedByName: input.actorName,
        updatedAt: now,
      })
      .where(
        and(
          eq(agencyReceivingAccounts.id, input.id),
          eq(agencyReceivingAccounts.agencyId, input.agencyId)
        )
      )
      .returning();
    return updated;
  }

  const [created] = await db
    .insert(agencyReceivingAccounts)
    .values({
      id: `rra-${crypto.randomUUID().slice(0, 12)}`,
      agencyId: input.agencyId,
      rail: input.rail,
      label: (input.label ?? "").slice(0, 120),
      businessNo: (input.businessNo ?? "").slice(0, 40),
      accountNo: (input.accountNo ?? "").slice(0, 60),
      accountRefRule: (input.accountRefRule ?? "").slice(0, 40),
      bankName: (input.bankName ?? "").slice(0, 120),
      bankCode: (input.bankCode ?? "").slice(0, 20),
      bankAccountName: (input.bankAccountName ?? "").slice(0, 120),
      bankAccountNumber: (input.bankAccountNumber ?? "").slice(0, 60),
      isDefault: Boolean(input.isDefault),
      stkCapable: Boolean(input.stkCapable) && railSupportsStk(input.rail),
      active: input.active !== false,
      notes: (input.notes ?? "").slice(0, 400),
      createdByName: input.actorName,
      updatedByName: input.actorName,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  return created;
}
