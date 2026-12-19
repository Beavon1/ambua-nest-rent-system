/**
 * Pure mode/rail vocabulary shared by server and client bundles.
 *
 * This module must never import `@/db` (or anything that does): it is imported
 * by client components such as the receipt modal and the payments panel, and a
 * single database import here would drag `pg` into the browser bundle.
 */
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

