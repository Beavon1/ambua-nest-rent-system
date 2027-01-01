/**
 * Multi-tenant branding for the assistant desk.
 *
 * The desk answers on the main public site, on tenant and landlord portals, in
 * the dashboard WhatsApp simulator, and on inbound WhatsApp. Every one of those
 * channels can belong to a DIFFERENT agency, so the desk's identity (name,
 * contacts, payment rails and rate card) is resolved per call — never assumed.
 *
 * THE RULE THIS FILE ENCODES
 *
 *   • Ambua Nest Realty (the platform owner's own workspace, or an unverified
 *     visitor on the main public site) gets Ambua Nest branding, including the
 *     official viewing/scouting rate card, Till 9597373, Send Money 0722712935
 *     and Paybill 247247 · 407352.
 *   • Any other agency gets ITS OWN name, ITS OWN contact numbers and ITS OWN
 *     payment instructions from its workspace settings. Ambua Nest's name,
 *     rates and rails are never substituted — and a blank setting stays blank
 *     (the desk asks the client to confirm with that agency's office) instead of
 *     borrowing the platform's.
 *
 * Pure and dependency-free (`platform-contact` is pure too) so the browser
 * widget, the API and `tsx --test` all share one implementation.
 */
import { brandInitials } from "@/lib/brand-mark";
import { agencyPublicPhone } from "@/lib/platform-contact";

/** The platform owner's trading name. */
export const PLATFORM_AGENCY_NAME = "Ambua Nest Realty";
/** Public house-hunting brand used alongside Ambua Nest Realty. */
export const PLATFORM_HOUSE_FINDER_NAME = "Eldoret House Finder";
/** TikTok handle the desk recognises inquiries from. */
export const PLATFORM_TIKTOK = "@ambuanestrealty";
/** Where clients log a house-hunting request. */
export const PLATFORM_PORTAL_HOST = "portal.ambuanestrealty.co.ke";

/** Ambua Nest's Buy Goods till (registered under Beavon Atambo). */
export const PLATFORM_TILL = "9597373";
/** Ambua Nest's Paybill and the account number clients quote. */
export const PLATFORM_PAYBILL = "247247";
export const PLATFORM_PAYBILL_ACCOUNT = "407352";
/** Direct Send Money / phone line. */
export const PLATFORM_SEND_MONEY_PHONE = "0722712935";
/** Name every Ambua Nest M-Pesa channel is registered under. */
export const PLATFORM_PAYMENT_ACCOUNT_NAME = "Beavon Atambo";
/** Desk lines (call / WhatsApp). */
export const PLATFORM_DESK_PHONES: readonly string[] = [
  "0722712935",
  "0718654762",
  "0719682059",
];
/** Fallback mailbox when the workspace row has none. */
export const PLATFORM_EMAIL = "management@ambuanestrealty.co.ke";

/** Welcome message for the main public Ambua Nest desk (English only). */
export const WELCOME_PUBLIC =
  "Hello! 👋 Welcome to our property & rent desk. Looking for a house, or need your rent invoice or property report? Let me know how I can help.";

/** House-hunter welcome for the public `/houses` listings feed (English only). */
export const WELCOME_PUBLIC_FEED =
  "Hello! 👋 Welcome to Ambua Nest Desk. Ask me about available Eldoret units, rent, deposits, viewing fees, or how to book a viewing.";

/** Welcome message for any other agency's workspace (English only). */
export function agencyWelcome(agencyName: string): string {
  const name = agencyName.trim() || "our desk";
  return `Hello! 👋 Welcome to ${name}. How can I help you today?`;
}

/**
 * Quick starter chips — English only, identical everywhere, shared by the
 * widget and the API so they can never drift apart.
 */
export const DEFAULT_QUICK_REPLIES: readonly string[] = [
  "Available bedsitters in Eldoret",
  "Send my rent invoice",
  "How are my plots doing this month?",
];

/** House-hunter starter chips for the `/houses` feed (public listing tools only). */
export const PUBLIC_FEED_QUICK_REPLIES: readonly string[] = [
  "Available bedsitters in Eldoret",
  "What viewing fee applies?",
  "How do I book a viewing?",
];

export interface AssistantBrandingInput {
  /** Workspace id; "" is allowed for the platform fallback. */
  id: string;
  slug?: string | null;
  name?: string | null;
  displayName?: string | null;
  phone?: string | null;
  secondaryPhone?: string | null;
  email?: string | null;
  contactEmail?: string | null;
  address?: string | null;
  cityCounty?: string | null;
  tillNumber?: string | null;
  paybillNumber?: string | null;
  penaltyTill?: string | null;
  penaltyPaybill?: string | null;
  penaltyAccountName?: string | null;
  rentTill?: string | null;
  rentPaybill?: string | null;
  rentAccountName?: string | null;
  bankName?: string | null;
  bankAccountNumber?: string | null;
  bankAccountName?: string | null;
  isPlatformOwner?: boolean | null;
  isPrimary?: boolean | null;
}

export interface AssistantBranding {
  agencyId: string;
  /** e.g. "Ambua Nest Realty" / "Lakeview Property Management". */
  agencyName: string;
  /** TRUE only for Ambua Nest Realty (or the unverified public site). */
  isPlatform: boolean;
  /** Call/WhatsApp lines the desk may quote. May be empty. */
  deskPhones: string[];
  primaryPhone: string;
  email: string;
  address: string;
  /** Payment rails that belong to THIS workspace only ("" when unset). */
  till: string;
  paybill: string;
  paybillAccount: string;
  sendMoneyPhone: string;
  accountName: string;
  /** Ready-to-quote payment lines; empty when the agency publishes none. */
  paymentLines: string[];
  /** First message shown in the widget. */
  welcome: string;
  /** English starter chips. */
  quickReplies: string[];
  /** Widget header title, e.g. "Ambua Nest Desk". */
  headerTitle: string;
  /** Two-letter monogram for the widget avatar. */
  initials: string;
}

const NAME_ALIASES = [
  "ambuanest",
  "ambuanestrealty",
  "eldorethousefinder",
  "ambuanestltd",
];

function normalizeName(value: string | null | undefined): string {
  return (value ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * TRUE when this workspace is the platform owner's own Ambua Nest workspace.
 * Deliberately conservative: the agency flag wins, then a name/slug match.
 */
export function isPlatformAgency(input: AssistantBrandingInput): boolean {
  if (input.isPlatformOwner || input.isPrimary) return true;
  const candidates = [input.slug, input.name, input.displayName].map(normalizeName);
  return candidates.some((c) => Boolean(c) && NAME_ALIASES.includes(c));
}

/**
 * Canonical identity of a Kenyan phone number, so `0718654762`,
 * `+254718654762`, `254 718 654 762` and `718654762` all compare equal.
 * Non-Kenyan or malformed input falls back to its digits.
 */
export function phoneDedupeKey(value: string | null | undefined): string {
  const digits = (value ?? "").replace(/\D+/g, "").replace(/^00/, "");
  if (digits.startsWith("254") && digits.length === 12) return digits.slice(3);
  if (digits.startsWith("0") && digits.length === 10) return digits.slice(1);
  return digits;
}

function uniquePhones(values: Array<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const phones: string[] = [];
  for (const value of values) {
    const phone = (value ?? "").trim();
    if (!phone) continue;
    const key = phoneDedupeKey(phone) || normalizeName(phone);
    if (seen.has(key)) continue;
    seen.add(key);
    phones.push(phone);
  }
  return phones;
}

/** Builds the branding the desk is allowed to quote for one workspace. */
export function buildAssistantBranding(
  input: AssistantBrandingInput
): AssistantBranding {
  const isPlatform = isPlatformAgency(input);
  const name =
    (input.displayName ?? "").trim() ||
    (input.name ?? "").trim() ||
    PLATFORM_AGENCY_NAME;

  // The platform keeps its official lines; every other agency may only show a
  // number that is genuinely its own (never the seeded platform default).
  const ownPhones = isPlatform
    ? uniquePhones([
        ...PLATFORM_DESK_PHONES,
        agencyPublicPhone(input.phone, true),
        agencyPublicPhone(input.secondaryPhone, true),
      ])
    : uniquePhones([
        agencyPublicPhone(input.phone, false),
        agencyPublicPhone(input.secondaryPhone, false),
      ]);

  const email =
    (input.email ?? "").trim() ||
    (input.contactEmail ?? "").trim() ||
    (isPlatform ? PLATFORM_EMAIL : "");

  const address =
    (input.address ?? "").trim() || (input.cityCounty ?? "").trim();

  if (isPlatform) {
    return {
      agencyId: input.id,
      agencyName: PLATFORM_AGENCY_NAME,
      isPlatform: true,
      deskPhones: ownPhones,
      primaryPhone: ownPhones[0] ?? PLATFORM_SEND_MONEY_PHONE,
      email,
      address,
      till: PLATFORM_TILL,
      paybill: PLATFORM_PAYBILL,
      paybillAccount: PLATFORM_PAYBILL_ACCOUNT,
      sendMoneyPhone: PLATFORM_SEND_MONEY_PHONE,
      accountName: PLATFORM_PAYMENT_ACCOUNT_NAME,
      paymentLines: [
        `M-Pesa Till: ${PLATFORM_TILL} — Account name: ${PLATFORM_PAYMENT_ACCOUNT_NAME}`,
        `M-Pesa Send Money / Phone: ${PLATFORM_SEND_MONEY_PHONE} — Account name: ${PLATFORM_PAYMENT_ACCOUNT_NAME}`,
        `Paybill: ${PLATFORM_PAYBILL} · Account number: ${PLATFORM_PAYBILL_ACCOUNT} — Account name: ${PLATFORM_PAYMENT_ACCOUNT_NAME}`,
      ],
      welcome: WELCOME_PUBLIC,
      quickReplies: [...DEFAULT_QUICK_REPLIES],
      headerTitle: "Ambua Nest Desk",
      initials: "AN",
    };
  }

  // ---- Another agency: only its own settings, every field optional --------
  const till = (input.penaltyTill ?? input.tillNumber ?? "").trim();
  const paybill = (input.paybillNumber ?? input.penaltyPaybill ?? "").trim();
  const penaltyAccount = (input.penaltyAccountName ?? "").trim();
  const rentTill = (input.rentTill ?? "").trim();
  const rentPaybill = (input.rentPaybill ?? "").trim();
  const rentAccount = (input.rentAccountName ?? "").trim();
  const bankName = (input.bankName ?? "").trim();
  const bankAccount = (input.bankAccountNumber ?? "").trim();
  const sendMoneyPhone = uniquePhones([agencyPublicPhone(input.phone, false)])[0] ?? "";

  const paymentLines: string[] = [];
  if (till) paymentLines.push(`M-Pesa Till: ${till}`);
  if (paybill) {
    paymentLines.push(
      penaltyAccount ? `Paybill: ${paybill} · Account: ${penaltyAccount}` : `Paybill: ${paybill}`
    );
  }
  if (rentTill && rentTill !== till) paymentLines.push(`Rent M-Pesa Till: ${rentTill}`);
  if (rentPaybill && rentPaybill !== paybill) {
    paymentLines.push(
      rentAccount ? `Rent Paybill: ${rentPaybill} · Account: ${rentAccount}` : `Rent Paybill: ${rentPaybill}`
    );
  }
  if (sendMoneyPhone) paymentLines.push(`M-Pesa Send Money / Phone: ${sendMoneyPhone}`);
  if (bankName && bankAccount) {
    paymentLines.push(
      `Bank: ${bankName}${input.bankAccountName ? ` (${input.bankAccountName.trim()})` : ""} · A/C ${bankAccount}`
    );
  }

  return {
    agencyId: input.id,
    agencyName: name,
    isPlatform: false,
    deskPhones: ownPhones,
    primaryPhone: ownPhones[0] ?? "",
    email,
    address,
    till,
    paybill,
    paybillAccount: penaltyAccount,
    sendMoneyPhone,
    accountName: "",
    paymentLines,
    welcome: agencyWelcome(name),
    quickReplies: [...DEFAULT_QUICK_REPLIES],
    headerTitle: `${name} Desk`,
    initials: brandInitials(name),
  };
}

/** Platform branding when nothing (or an unknown workspace) is resolved. */
export function platformBranding(): AssistantBranding {
  return buildAssistantBranding({
    id: "",
    name: PLATFORM_AGENCY_NAME,
    displayName: PLATFORM_AGENCY_NAME,
    isPlatformOwner: true,
    isPrimary: true,
  });
}

/**
 * "call or WhatsApp the desk on X" for this workspace. Channel-neutral when the
 * workspace publishes no number — never a borrowed one.
 */
export function deskContactPhrase(branding: AssistantBranding): string {
  const phones = uniquePhones(branding.deskPhones);
  if (phones.length === 0) return "contact the desk on this chat";
  return `call or WhatsApp the desk on ${phones.join(" or ")}`;
}

/** `https://wa.me/2547XXXXXXXX` for a Kenyan number, or "" when unusable. */
export function whatsAppHref(phone: string | null | undefined): string {
  const digits = (phone ?? "").replace(/\D+/g, "");
  if (!digits) return "";
  const international = digits.startsWith("254")
    ? digits
    : digits.startsWith("0")
      ? `254${digits.slice(1)}`
      : digits.length === 9
        ? `254${digits}`
        : digits;
  return international.length >= 11 ? `https://wa.me/${international}` : "";
}
