/**
 * Zuri-style unified WhatsApp flow — pure logic + short per-phone state.
 *
 * One number (+254 722 712 935, Ambua Nest Realty) serves six kinds of
 * caller. This module is the deterministic brain the webhook handler uses
 * before anything reaches the model:
 *
 *   1. ROLE PRIORITY — Platform Owner → Partner Agency Owner → Landlord → Tenant → Verified Scout →
 *      Public House Hunter. A phone that matches several roles (or several
 *      tenancies) is flagged for an OTP / account-link prompt instead of
 *      silently picking an account to reveal.
 *   2. INTENT — greetings/menus, handoffs, retries, and each role's tools are
 *      classified from plain words (and from interactive button/list ids), so
 *      a direct free-text request ("what do I owe?") is handled immediately
 *      while a bare "hi" / "mambo" / "menu" gets the role's menu.
 *   3. CONVERSATIONAL STATE — a short, per-(agency, phone) memory of the last
 *      listing codes shown, a pending name/repair/link step, the active role
 *      and an in-flight human handoff. That is what lets "book the second
 *      one" and "retry" resolve without re-asking.
 *
 * Pure and dependency-free on purpose: no database, no tokens, no OTP codes
 * and no PII beyond the state key itself (never logged). The DB-backed role
 * matching lives in `whatsapp-webhook-handler.ts`; this file only decides
 * what a set of matches means.
 *
 * Branding: every string here speaks as the workspace the message arrived on
 * (Ambua Nest Realty on the platform number). The former public house-hunter
 * trading name is deliberately never used as the desk name.
 */
import { normalizeKenyanPhone } from "./phone";

/** The six Zuri roles, in auto-resolution priority order. */
export const ZURI_ROLES = [
  "platform_owner",
  "partner_agency_owner",
  "landlord",
  "tenant",
  "verified_scout",
  "house_hunter",
] as const;

export type ZuriRole = (typeof ZURI_ROLES)[number];

/** Alias emphasising the auto-resolution order above. */
export const ZURI_ROLE_PRIORITY = ZURI_ROLES;

/** Human label for a role (used in menus/logs, never a trading name). */
export const ZURI_ROLE_LABELS: Record<ZuriRole, string> = {
  platform_owner: "Platform Owner",
  partner_agency_owner: "Partner Agency Owner",
  landlord: "Landlord",
  tenant: "Tenant",
  verified_scout: "Verified Scout",
  house_hunter: "House Hunter",
};

/** Which account matches a normalized sender phone produced, per role. */
export interface ZuriRoleMatches {
  platformOwner: boolean;
  /** A partner (non-platform) agency owner or agency_owner staff member. */
  partnerAgencyOwner?: boolean;
  landlord: boolean;
  /** How many tenancies in this workspace share the number. */
  tenantCount: number;
  verifiedScout: boolean;
}

export interface ZuriRoleResolution {
  role: ZuriRole;
  /** Every role the number matches, in priority order. */
  matchedRoles: ZuriRole[];
  /**
   * TRUE when the number matches more than one role or more than one
   * tenancy: account data for the lower-priority persona must be confirmed
   * with an OTP / account link instead of assumed.
   */
  needsLinkPrompt: boolean;
}

/**
 * Applies the fixed priority: Platform Owner → Partner Agency Owner →
 * Landlord → Tenant → Verified Scout → Public House Hunter. Pure, so the
 * webhook, the tests and any future surface agree on who a number "is".
 */
export function resolveZuriRole(matches: ZuriRoleMatches): ZuriRoleResolution {
  const matchedRoles: ZuriRole[] = [];
  if (matches.platformOwner) matchedRoles.push("platform_owner");
  if (matches.partnerAgencyOwner) matchedRoles.push("partner_agency_owner");
  if (matches.landlord) matchedRoles.push("landlord");
  if (matches.tenantCount > 0) matchedRoles.push("tenant");
  if (matches.verifiedScout) matchedRoles.push("verified_scout");
  return {
    role: matchedRoles[0] ?? "house_hunter",
    matchedRoles,
    needsLinkPrompt: matchedRoles.length > 1 || matches.tenantCount > 1,
  };
}

// ---------------------------------------------------------------------------
// Intent classification
// ---------------------------------------------------------------------------

export type ZuriIntent =
  | "greeting"
  | "handoff"
  | "retry"
  | "executive_brief"
  | "occupancy_snapshot"
  | "collections_snapshot"
  | "scout_approvals"
  | "approve_scout"
  | "agency_switch"
  | "landlord_portfolio"
  | "payout_status"
  | "tenant_balance"
  | "payment_guidance"
  | "maintenance"
  | "open_client_requests"
  | "claim_request_slot"
  | "unit_matching"
  | "listing_search"
  | "listing_details"
  | "viewing_fee"
  | "viewing_booking"
  | "follow_up"
  | "link_account"
  | "free_text";

/**
 * Interactive button/list reply ids this desk sends → the intent they mean.
 * Ids are stable (`zuri_<intent>`) so a tap never depends on the display
 * title surviving translation or truncation.
 */
export const ZURI_INTERACTIVE_INTENTS: Readonly<Record<string, ZuriIntent>> = {
  zuri_executive_brief: "executive_brief",
  zuri_occupancy_snapshot: "occupancy_snapshot",
  zuri_collections_snapshot: "collections_snapshot",
  zuri_scout_approvals: "scout_approvals",
  zuri_agency_switch: "agency_switch",
  zuri_landlord_portfolio: "landlord_portfolio",
  zuri_landlord_occupancy: "occupancy_snapshot",
  zuri_landlord_collections: "collections_snapshot",
  zuri_payout_status: "payout_status",
  zuri_tenant_balance: "tenant_balance",
  zuri_payment_guidance: "payment_guidance",
  zuri_maintenance: "maintenance",
  zuri_scout_requests: "open_client_requests",
  zuri_scout_claim: "claim_request_slot",
  zuri_unit_matching: "unit_matching",
  zuri_listing_search: "listing_search",
  zuri_viewing_fee: "viewing_fee",
  zuri_viewing_booking: "viewing_booking",
};

const GREETING_WORDS =
  /^(hi+|hello|hey|mambo|jambo|habari(zo)?|sasa|niaje|salama|alisemaje|good (morning|afternoon|evening)|menu|start|options|help|show (me )?(the )?menu)(\s+(there|friend|all|team))?[!. \s]*$/i;

/** TRUE when the message is only a greeting / menu tap with no real ask. */
export function isGreetingOrMenu(text: string | null | undefined): boolean {
  const clean = (text ?? "").trim();
  if (!clean) return true;
  if (clean.split(/\s+/).length > 5) return false;
  return GREETING_WORDS.test(clean) || /^menu\b/i.test(clean);
}

/**
 * TRUE for a clean human handoff: "talk to Beavon", "agent", "human", …
 * Word-bounded so "agency" inside another sentence never triggers it, and a
 * bare "agent" (the way people actually ask) does.
 */
export function isHumanHandoffRequest(text: string | null | undefined): boolean {
  const q = (text ?? "").trim().toLowerCase();
  if (!q) return false;
  if (q === "agent" || q === "human") return true;
  return /\b(talk to|chat to|speak (to|with)|connect me|transfer me|pass me)\s+(beavon|a human|an? agent|someone|a person|the desk|real person)\b/.test(q)
    || /\b(beavon)\b/.test(q) && /\b(talk|chat|speak|see|call|reach|get)\b/.test(q)
    || /\b(live|real) (agent|human|person)\b/.test(q)
    || /\bagent please\b/.test(q)
    || /\bcall me please\b/.test(q);
}

export function isRetryRequest(text: string | null | undefined): boolean {
  const q = (text ?? "").trim().toLowerCase().replace(/[.!?]+$/, "");
  return q === "retry" || q === "try again" || q === "try again please" || q === "again please";
}

const ORDINAL_WORDS: Record<string, number> = {
  first: 1,
  second: 2,
  third: 3,
  fourth: 4,
  fifth: 5,
  sixth: 6,
  seventh: 7,
  eighth: 8,
  ninth: 9,
  tenth: 10,
};

/**
 * 1-based ordinal a follow-up points at: "the second one", "2nd", "#2",
 * "number 3". Null when the text carries no ordinal.
 */
export function parseOrdinalReference(text: string | null | undefined): number | null {
  const q = (text ?? "").toLowerCase();
  if (!q) return null;
  const word = q.match(/\b(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)(?:\s+one)?\b/);
  if (word) return ORDINAL_WORDS[word[1]];
  const numeric = q.match(/(?:^|\s)(?:#|no\.?|number)\s*(\d{1,2})\b|(\d{1,2})(?:st|nd|rd|th)\b/);
  if (numeric) {
    const n = Number(numeric[1] ?? numeric[2]);
    return Number.isInteger(n) && n >= 1 && n <= 10 ? n : null;
  }
  return null;
}

/** TRUE for "that one" / "this one" / "book it" style deictic follow-ups. */
export function isDeicticFollowUp(text: string | null | undefined): boolean {
  return /\b(that|this) one\b|\bbook it\b|\bview it\b|\bclaim it\b/.test(
    (text ?? "").toLowerCase()
  );
}

/** Public listing code, e.g. `ANR-ELD-013`. Null when none is quoted. */
export function extractListingCode(text: string | null | undefined): string | null {
  const match = (text ?? "").match(/\bANR-[A-Z]+-\d{2,6}\b/i);
  return match ? match[0].toUpperCase() : null;
}

/** Client-request code, e.g. `REQ-ELD-042`. Null when none is quoted. */
export function extractRequestCode(text: string | null | undefined): string | null {
  const match = (text ?? "").match(/\bREQ-[A-Z]+-\d{2,6}\b/i);
  return match ? match[0].toUpperCase() : null;
}

/**
 * Monthly budget in KES from free text: "under 15k", "KES 20,000", "15000",
 * "below 25k". Null when no plausible amount is present.
 */
export function parseBudgetKes(text: string | null | undefined): number | null {
  const q = (text ?? "").replace(/,/g, "");
  const match = q.match(
    /(?:kes\s*)?(\d{3,7})\s*(k\b|thousand)?|\b(\d{1,3})\s*(?:k\b|thousand)\b/i
  );
  if (!match) return null;
  const plain = match[1] ? Number(match[1]) : null;
  const suffixed = match[3] ? Number(match[3]) * 1000 : null;
  const value = plain !== null && (match[2] || plain >= 1000) ? (match[2] && plain < 1000 ? plain * 1000 : plain) : suffixed;
  if (value === null || !Number.isFinite(value) || value < 1000 || value > 10_000_000) return null;
  return Math.round(value);
}

/**
 * Classifies one inbound message. Interactive reply ids win over free text.
 * Ordering is deliberate: retry/handoff and explicit codes first, then the
 * money intents, then repairs, then role tools, then a bare greeting — so
 * "hi, what do I owe?" is a balance question, never a menu.
 */
export function classifyZuriIntent(
  text: string | null | undefined,
  options?: { interactiveId?: string }
): ZuriIntent {
  const fromId = ZURI_INTERACTIVE_INTENTS[(options?.interactiveId ?? "").trim()];
  if (fromId) return fromId;

  const raw = (text ?? "").trim();
  const q = raw.toLowerCase();
  if (!q) return "greeting";

  if (isRetryRequest(q)) return "retry";
  if (isHumanHandoffRequest(q)) return "handoff";
  if (/^\s*(link|link my account|verify my account|account link)\s*[.!?]*$/.test(q)) {
    return "link_account";
  }

  const listingCode = extractListingCode(q);
  if (listingCode) {
    if (/\b(fees?|charges?|cost)\b/.test(q)) return "viewing_fee";
    if (/\b(book|viewing|view|see|visit)\b/.test(q)) return "viewing_booking";
    return "listing_details";
  }

  if (/\bscout approvals?\b|\bpending scouts?\b/.test(q)) return "scout_approvals";
  if (/\bapprove\b[^.?!]*\b(scout|agent|first|second|third)\b/.test(q) && /\bscout|\bfirst\b|\bsecond\b|\bthird\b/.test(q)) {
    return "approve_scout";
  }

  const ordinal = parseOrdinalReference(q);
  const deictic = isDeicticFollowUp(q);
  if ((ordinal !== null || deictic) && /\b(book|view|see|details|claim|approve)\b/.test(q)) {
    return "follow_up";
  }

  if (
    /\b(executive brief|agency brief|business (overview|brief|summary)|brief me)\b/.test(q)
  ) {
    return "executive_brief";
  }
  if (/\bswitch( agency| workspace| back)?\b|\bagencies\b|\bmain agency\b/.test(q)) {
    return "agency_switch";
  }
  if (/\bpayout|remittance|net payable|pay (me|us) (my )?(rent|money)\b/.test(q)) {
    return "payout_status";
  }
  if (/\boccupancy|occupied|vacant|vacancy\b/.test(q)) return "occupancy_snapshot";
  if (/\bcollections?\b|rent collected|collected this month|collection rate\b/.test(q)) {
    return "collections_snapshot";
  }
  if (/\bportfolio|my plots|plots (are |)doing|plot (occupancy|report)\b/.test(q)) {
    return "landlord_portfolio";
  }

  if (
    /\b(leak(ing)?|broken|repair|maintenance|plumber|electrician|fault|not working|fix (the|my)|report (a )?(problem|repair|issue))\b/.test(q)
  ) {
    return "maintenance";
  }

  if (
    /\b(how (do|can|to) i pay|where do i pay|paybill|till number|payment channel|lipa|how to pay|account number)\b/.test(q)
  ) {
    return "payment_guidance";
  }
  if (
    /\b(my (rent )?(balance|arrears|invoice|receipt|statement)|what do i owe|amount (do )?i owe|balance|arrears|overdue|rent due|i owe)\b/.test(q) &&
    !/\b(house|bedsitter|bedroom|flat|apartment|listing|available)\b/.test(q)
  ) {
    return "tenant_balance";
  }

  if (/\b(viewing fees?|fees? for (a )?viewing|how much.*viewing|viewing charges?)\b/.test(q)) {
    return "viewing_fee";
  }
  if (/\b(book( a|ing)? viewing|book (the|a|this|that)|schedule (a )?viewing|arrange (a )?viewing|visit)\b/.test(q)) {
    return "viewing_booking";
  }
  if (/\bopen (client )?requests?\b|\bclient requests?\b|\bnew (house )?requests?\b/.test(q)) {
    return "open_client_requests";
  }
  if (extractRequestCode(q) || /\bclaim\b[^.?!]*\b(request|slot|lead|client)\b|\bclaim (a|the|this)\b/.test(q)) {
    return "claim_request_slot";
  }
  if (/\bunit matching\b|\bmatch( me|ing)? (a |the )?unit\b|\bmatching units?\b/.test(q)) {
    return "unit_matching";
  }

  if (
    /\b(bedsitter|bedroom|single room|house|flat|apartment|studio|shop|unit|listing|available|to let|for rent|in eldoret)\b/.test(q) ||
    /\bunder\s+\d|\bbelow\s+\d|\brent\b[^.?!]*\b(eldoret|langas|pioneer|kapsoya|annex|kimumu|racecourse|elgon|kahoya|action|west indies|kisumu road)\b/.test(q)
  ) {
    return "listing_search";
  }

  if (isGreetingOrMenu(q)) return "greeting";
  return "free_text";
}

// ---------------------------------------------------------------------------
// Role menus (interactive buttons / list rows + a text fallback)
// ---------------------------------------------------------------------------

export interface ZuriMenuOption {
  id: string;
  /** Meta caps button/row titles at 20 characters. */
  title: string;
  description: string;
  intent: ZuriIntent;
}

export interface ZuriMenu {
  role: ZuriRole;
  /** Short WhatsApp body shown above the buttons/list (also the fallback). */
  bodyText: string;
  options: ZuriMenuOption[];
  /** TRUE when more than 3 options → send a list, else reply buttons. */
  useList: boolean;
}

const ROLE_MENU_OPTIONS: Record<ZuriRole, ZuriMenuOption[]> = {
  platform_owner: [
    { id: "zuri_executive_brief", title: "Executive Brief", description: "Occupancy, collections & payouts", intent: "executive_brief" },
    { id: "zuri_scout_approvals", title: "Scout Approvals", description: "Pending scout verifications", intent: "scout_approvals" },
    { id: "zuri_occupancy_snapshot", title: "Occupancy", description: "Units occupied vs vacant", intent: "occupancy_snapshot" },
    { id: "zuri_agency_switch", title: "Agency Switch", description: "View another agency (owner only)", intent: "agency_switch" },
  ],
  // Partner Agency Owners see ONLY their own agency's three report options —
  // never Scout Approvals or Agency Switch (platform_owner only).
  partner_agency_owner: [
    { id: "zuri_executive_brief", title: "Executive Brief", description: "Your agency's occupancy & collections", intent: "executive_brief" },
    { id: "zuri_occupancy_snapshot", title: "Occupancy", description: "Units occupied vs vacant", intent: "occupancy_snapshot" },
    { id: "zuri_collections_snapshot", title: "Collections", description: "Rent collected vs billed", intent: "collections_snapshot" },
  ],
  landlord: [
    { id: "zuri_landlord_occupancy", title: "Occupancy", description: "Occupied vs vacant units", intent: "occupancy_snapshot" },
    { id: "zuri_landlord_collections", title: "Collections", description: "Rent collected vs billed", intent: "collections_snapshot" },
    { id: "zuri_payout_status", title: "Payout Status", description: "Net payout and commission", intent: "payout_status" },
  ],
  tenant: [
    { id: "zuri_tenant_balance", title: "My Balance", description: "Rent, arrears & water due", intent: "tenant_balance" },
    { id: "zuri_payment_guidance", title: "How to Pay", description: "Paybill, account & Till", intent: "payment_guidance" },
    { id: "zuri_maintenance", title: "Report Repair", description: "Log a maintenance ticket", intent: "maintenance" },
  ],
  verified_scout: [
    { id: "zuri_scout_requests", title: "Open Requests", description: "Open client requests near you", intent: "open_client_requests" },
    { id: "zuri_scout_claim", title: "Claim a Request", description: "Claim a 24h scouting slot", intent: "claim_request_slot" },
    { id: "zuri_unit_matching", title: "Unit Matching", description: "Match units to open requests", intent: "unit_matching" },
  ],
  house_hunter: [
    { id: "zuri_listing_search", title: "Find a House", description: "Available units in Eldoret", intent: "listing_search" },
    { id: "zuri_viewing_fee", title: "Viewing Fees", description: "What a viewing costs", intent: "viewing_fee" },
    { id: "zuri_viewing_booking", title: "Book Viewing", description: "Book a viewing slot", intent: "viewing_booking" },
  ],
};

const ROLE_EXAMPLES: Record<ZuriRole, string> = {
  platform_owner: 'Try: "executive brief", "scout approvals" or "switch agency".',
  partner_agency_owner: 'Try: "executive brief", "occupancy" or "collections".',
  landlord: 'Try: "occupancy", "collections" or "payout status".',
  tenant: 'Try: "my balance", "how do I pay?" or "report a leak".',
  verified_scout: 'Try: "open requests", "claim the first one" or "match units".',
  house_hunter: 'Try: "bedsitter in Langas under 15k" or "viewing fee?".',
};

/**
 * Builds the greeting menu for a role. `agencyName` is always the routed
 * workspace's own name (Ambua Nest Realty on the platform number) — never
 * another brand.
 */
export function buildZuriMenu(input: {
  role: ZuriRole;
  agencyName: string;
  actorName?: string;
}): ZuriMenu {
  const agency = (input.agencyName ?? "").trim() || "our desk";
  const firstName = (input.actorName ?? "").trim().split(/\s+/)[0] ?? "";
  const hello = firstName && input.role !== "house_hunter" ? `Hello ${firstName}. ` : "Hello. ";
  const roleLine: Record<ZuriRole, string> = {
    platform_owner: "Welcome to your owner desk.",
    partner_agency_owner: "Welcome to your partner agency desk.",
    landlord: "Here is your landlord desk.",
    tenant: "Here is your tenant desk.",
    verified_scout: "Here is your scout desk.",
    house_hunter: "Looking for a house in Eldoret? Here is our house-hunter desk.",
  };
  const options = ROLE_MENU_OPTIONS[input.role].map((option) => ({
    ...option,
    title: option.title.slice(0, 20),
  }));
  const numbered = options.map((option, index) => `${index + 1}. ${option.title}`).join("\n");
  return {
    role: input.role,
    bodyText: [
      `${hello}Welcome to *${agency}*. ${roleLine[input.role]}`,
      "",
      "Tap an option below:",
      numbered,
      "",
      ROLE_EXAMPLES[input.role],
      "Or just type your request.",
    ].join("\n"),
    options,
    useList: options.length > 3,
  };
}

// ---------------------------------------------------------------------------
// Short per-phone conversational state
// ---------------------------------------------------------------------------

export type ZuriPendingAction =
  | ""
  | "link_unit"
  | "maintenance_detail"
  | "viewing_name";

export interface WhatsAppConversationState {
  agencyId: string;
  /** Canonical Kenyan MSISDN (state key only — never logged). */
  phoneMsisdn: string;
  activeRole: ZuriRole;
  actorName: string;
  tenantId: string;
  /** Unit the sender linked after an OTP step-up (ambiguous shared phone). */
  linkedTenantId: string;
  otpVerifiedAt: number;
  /** Listing codes in the order last shown to this phone. */
  lastListingCodes: string[];
  lastListingCode: string;
  /** Client-request codes in the order last shown to a scout. */
  lastRequestCodes: string[];
  /** Pending scout ids in the order last shown to the platform owner. */
  pendingScoutIds: string[];
  /** Agency ids in the order last shown for an agency switch. */
  lastAgencyIds: string[];
  switchedAgencyId: string;
  /** Strictly the workspace whose data this chat may read (never widened). */
  dataAgencyId: string;
  /** Option ids of the last menu shown on this (agency, phone), in order. */
  lastMenuOptionIds: string[];
  /** Role that received the last menu — a role change invalidates old ids. */
  lastMenuRole: ZuriRole | "";
  /** Timestamp of the last menu; numeric replies expire with the 2h state. */
  lastMenuAt: number;
  pendingAction: ZuriPendingAction;
  pendingListingCode: string;
  pendingPreferredDayTime: string;
  pendingText: string;
  /** Last actionable command worth re-running on "retry". */
  lastRetryCommand: string;
  lastIntent: string;
  /** TRUE after a handoff until the sender re-engages with the menu. */
  handoffActive: boolean;
  messageCount: number;
  updatedAt: number;
}

export const ZURI_STATE_TTL_MS = 2 * 60 * 60 * 1000;
const ZURI_STATE_MAX_ENTRIES = 5000;

type StateStore = Map<string, WhatsAppConversationState>;

const globalForZuriState = globalThis as typeof globalThis & {
  __ambuaNestZuriState?: StateStore;
};

function stateStore(): StateStore {
  if (!globalForZuriState.__ambuaNestZuriState) {
    globalForZuriState.__ambuaNestZuriState = new Map();
  }
  return globalForZuriState.__ambuaNestZuriState;
}

function stateKey(agencyId: string, msisdn: string): string {
  return `${agencyId.trim()}|${msisdn.trim()}`;
}

function freshState(agencyId: string, msisdn: string, now: number): WhatsAppConversationState {
  return {
    agencyId: agencyId.trim(),
    phoneMsisdn: msisdn.trim(),
    activeRole: "house_hunter",
    actorName: "",
    tenantId: "",
    linkedTenantId: "",
    otpVerifiedAt: 0,
    lastListingCodes: [],
    lastListingCode: "",
    lastRequestCodes: [],
    pendingScoutIds: [],
    lastAgencyIds: [],
    switchedAgencyId: "",
    dataAgencyId: agencyId.trim(),
    lastMenuOptionIds: [],
    lastMenuRole: "",
    lastMenuAt: 0,
    pendingAction: "",
    pendingListingCode: "",
    pendingPreferredDayTime: "",
    pendingText: "",
    lastRetryCommand: "",
    lastIntent: "",
    handoffActive: false,
    messageCount: 0,
    updatedAt: now,
  };
}

/**
 * Reads the short-lived state for one (agency, phone), expiring stale
 * entries. In-process by design (single-instance deployment, 2h TTL): the
 * DB bootstrap is unchanged and no OTP/PII payload is ever stored here —
 * only listing/request codes, ids and the active role.
 */
export function getWhatsAppConversationState(
  agencyId: string,
  rawPhone: string,
  now: number = Date.now()
): WhatsAppConversationState | null {
  const msisdn = normalizeKenyanPhone(rawPhone ?? "");
  if (!agencyId.trim() || !msisdn) return null;
  const store = stateStore();
  const key = stateKey(agencyId, msisdn);
  const existing = store.get(key);
  if (!existing) return null;
  if (now - existing.updatedAt > ZURI_STATE_TTL_MS) {
    store.delete(key);
    return null;
  }
  return { ...existing };
}

/** Merges a patch into the phone's state and returns the new snapshot. */
export function updateWhatsAppConversationState(
  agencyId: string,
  rawPhone: string,
  patch: Partial<WhatsAppConversationState>,
  now: number = Date.now()
): WhatsAppConversationState | null {
  const msisdn = normalizeKenyanPhone(rawPhone ?? "");
  if (!agencyId.trim() || !msisdn) return null;
  const store = stateStore();
  const key = stateKey(agencyId, msisdn);
  const current = store.get(key);
  const base =
    current && now - current.updatedAt <= ZURI_STATE_TTL_MS
      ? current
      : freshState(agencyId, msisdn, now);
  const next: WhatsAppConversationState = {
    ...base,
    ...patch,
    agencyId: agencyId.trim(),
    phoneMsisdn: msisdn,
    updatedAt: now,
  };
  if (store.size >= ZURI_STATE_MAX_ENTRIES && !store.has(key)) {
    const oldest = store.keys().next().value;
    if (oldest) store.delete(oldest);
  }
  store.set(key, next);
  return { ...next };
}

export function clearWhatsAppConversationState(agencyId: string, rawPhone: string): void {
  const msisdn = normalizeKenyanPhone(rawPhone ?? "");
  if (!agencyId.trim() || !msisdn) return;
  stateStore().delete(stateKey(agencyId, msisdn));
}

/** Test hook: forget every phone's state. */
export function resetWhatsAppConversationStateForTests(): void {
  stateStore().clear();
}

/**
 * Resolves a follow-up ("book the second one", "that one", a quoted code)
 * to one of the listing codes last shown on this phone.
 */
export function resolveListingFromFollowUp(
  text: string | null | undefined,
  state: Pick<WhatsAppConversationState, "lastListingCodes" | "lastListingCode"> | null
): string | null {
  const quoted = extractListingCode(text);
  if (quoted) return quoted;
  if (!state) return null;
  const ordinal = parseOrdinalReference(text);
  if (ordinal !== null) {
    return state.lastListingCodes[ordinal - 1] ?? null;
  }
  if (isDeicticFollowUp(text)) {
    return state.lastListingCode || state.lastListingCodes[0] || null;
  }
  return null;
}

/**
 * Resolves a bare numeric "1"–"4" reply against the last menu shown on this
 * (agency, phone). Returns null unless ALL of these hold:
 *   • the message is exactly one digit 1–4 (no listing code, no ordinal text,
 *     no unit lookup can be hijacked);
 *   • a menu was shown within the 2-hour state TTL;
 *   • the menu belonged to the sender's CURRENT role;
 *   • no multi-turn pending step (unit link, repair detail, booking name) is
 *     waiting for a free-text answer.
 */
export function resolveNumericMenuIntent(
  text: string | null | undefined,
  state: Pick<
    WhatsAppConversationState,
    "lastMenuOptionIds" | "lastMenuRole" | "lastMenuAt" | "pendingAction"
  > | null,
  role: ZuriRole,
  now: number = Date.now()
): ZuriIntent | null {
  const clean = (text ?? "").trim();
  if (!/^[1-4]$/.test(clean)) return null;
  if (!state || state.lastMenuRole !== role) return null;
  if (state.pendingAction) return null;
  if (!state.lastMenuAt || now - state.lastMenuAt > ZURI_STATE_TTL_MS || state.lastMenuAt > now + 60_000) {
    return null;
  }
  const id = state.lastMenuOptionIds[Number(clean) - 1];
  if (!id) return null;
  return ZURI_INTERACTIVE_INTENTS[id] ?? null;
}
