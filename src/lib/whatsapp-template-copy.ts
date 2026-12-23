/**
 * Text of the WhatsApp templates this app sends, exactly as submitted to Meta.
 * Client-safe. The messages sent inside the 24-hour window are filled from the
 * same text, so both always read the same.
 *
 * To be approved as Utility, a template must describe one existing account or
 * transaction, contain no offers or pressure, number its variables in order and
 * neither start nor end with one.
 */
export interface TemplateCopy {
  /** Default name; the env variable can override it. */
  name: string;
  env: string;
  use: string;
  body: string;
  /** Meaning and review sample of {{1}}, {{2}}, … */
  variables: Array<{ label: string; sample: string }>;
}

export const PORTAL_WELCOME_COPY: TemplateCopy = {
  name: "tenant_portal_welcome",
  env: "WHATSAPP_TEMPLATE_TENANT_PORTAL",
  use: "Sent once when a tenancy is active, with the private portal link.",
  body: `Hello {{1}}, your tenant account at {{2}} is ready.

Unit: {{3}}
Monthly rent: {{4}}
Your account page: {{5}}

The page shows your balance, receipts and water readings. The link is personal to your tenancy, so please keep it private.`,
  variables: [
    { label: "Tenant name", sample: "Mary Wanjiku" },
    { label: "Plot", sample: "Langas Plot A" },
    { label: "Unit", sample: "A4" },
    { label: "Monthly rent", sample: "KES 6,500" },
    { label: "Portal link", sample: "https://rent.example.co.ke/portal/tenant/k3JxT9vQ2mLw8RzB5nYp" },
  ],
};

export const RENT_DUE_COPY: TemplateCopy = {
  name: "rent_due_reminder",
  env: "WHATSAPP_TEMPLATE_RENT_DUE",
  use: "Sent before the due date to tenants with a balance.",
  body: `Hello {{1}}, this is your rent reminder for {{2}}.

Plot: {{3}}
Unit: {{4}}
Amount due: {{5}}
Due date: {{6}}
Pay to: {{7}}
Unit code: {{8}}

Your receipt is sent here once the payment is confirmed.`,
  variables: [
    { label: "Tenant name", sample: "Mary Wanjiku" },
    { label: "Billing month", sample: "January 2027" },
    { label: "Plot", sample: "Langas Plot A" },
    { label: "Unit", sample: "A4" },
    { label: "Amount due", sample: "KES 6,940" },
    { label: "Due date", sample: "5 Jan 2027" },
    { label: "Till or Paybill", sample: "Till 9597373" },
    { label: "Unit code", sample: "A4" },
  ],
};

export const RENT_ARREARS_COPY: TemplateCopy = {
  name: "rent_arrears_notice",
  env: "WHATSAPP_TEMPLATE_RENT_ARREARS",
  use: "Sent after the due date to tenants who still have a balance.",
  body: `Hello {{1}}, here is the account summary for {{2}}, Unit {{3}}.

Billing month: {{4}}
Due date: {{5}}
Outstanding balance: {{6}}
Pay to: {{7}}
Unit code: {{8}}

If you have already paid, reply with the M-Pesa code so that we can update your account.`,
  variables: [
    { label: "Tenant name", sample: "Mary Wanjiku" },
    { label: "Plot", sample: "Langas Plot A" },
    { label: "Unit", sample: "A4" },
    { label: "Billing month", sample: "January 2027" },
    { label: "Due date", sample: "5 Jan 2027" },
    { label: "Outstanding balance", sample: "KES 3,440" },
    { label: "Till or Paybill", sample: "Till 9597373" },
    { label: "Unit code", sample: "A4" },
  ],
};

export const TEMPLATE_COPIES = [PORTAL_WELCOME_COPY, RENT_DUE_COPY, RENT_ARREARS_COPY];

/** Replaces {{1}}, {{2}}, … with the given values. */
export function fillTemplate(copy: TemplateCopy, values: string[]): string {
  return copy.body.replace(/\{\{(\d+)\}\}/g, (_, n: string) => values[Number(n) - 1] ?? "");
}
