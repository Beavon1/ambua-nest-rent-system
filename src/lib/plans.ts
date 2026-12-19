/**
 * Canonical plan + trial copy.
 *
 * One source for the marketing pricing table, the in-app upgrade modal and the
 * trial pill, so a price is never quoted differently on the landing page than
 * in the console. Amounts are KES per month, charged per agency workspace (not
 * per unit), and every workspace starts with the same 30-day free trial.
 */

export const TRIAL_DAYS = 30;

export const TRIAL_HEADLINE = "30-day free trial — no card required";

export interface PlanDefinition {
  tier: "starter" | "pro" | "unlimited";
  name: string;
  priceLabel: string;
  blurb: string;
  units: string;
  maxUnits: number | null;
  features: string[];
  highlighted?: boolean;
}

export const PLANS: readonly PlanDefinition[] = [
  {
    tier: "starter",
    name: "Starter",
    priceLabel: "KES 1,000",
    blurb: "For a single-plot agency moving off spreadsheets.",
    units: "Up to 100 units",
    maxUnits: 100,
    features: [
      "M-Pesa rent ledger & reconciliation",
      "A4 and 80mm stamped receipts",
      "5%–6% commission statements",
      "Tenant WhatsApp reminders",
      "CSV & JSON export, daily audit trail",
    ],
  },
  {
    tier: "pro",
    name: "Pro",
    priceLabel: "KES 2,500",
    blurb: "For multi-plot portfolios with staff in the field.",
    units: "Up to 500 units",
    maxUnits: 500,
    highlighted: true,
    features: [
      "Everything in Starter",
      "Caretaker, landlord and tenant portals",
      "3-stage approval stamps & verification codes",
      "Water billing kept separate from rent",
      "Digital landlord management agreements",
    ],
  },
  {
    tier: "unlimited",
    name: "Unlimited",
    priceLabel: "KES 5,000",
    blurb: "For agencies running many plots and owners.",
    units: "Unlimited units",
    maxUnits: null,
    features: [
      "Everything in Pro",
      "Unlimited plots and units",
      "Monthly export pack & backups",
      "Vacancy forecast and turnover metrics",
      "Priority support on WhatsApp",
    ],
  },
] as const;

/** Marketing bullet list reused by the landing page hero strip. */
export const CAPABILITY_STRIP = [
  "M-Pesa Paybill reconciliation",
  "5%–6% commission statements",
  "Caretaker, landlord & tenant portals",
  "A4 and 80mm stamped receipts",
  "Africa/Nairobi timestamps",
  "Read-only grace after the trial",
] as const;

export const PLATFORM_TRIAL_NOTE =
  "Every workspace starts with 30 days of full access. When the trial ends your data stays readable and exportable — only new writes pause until a plan is activated.";
