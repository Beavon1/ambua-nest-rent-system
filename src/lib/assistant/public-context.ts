/**
 * Public house-hunter context for the Ambua Nest Desk widget on `/houses`.
 *
 * A visitor who opens the chat while looking at a listing card may want to ask
 * "is this still available?" or "what is the viewing fee?" without typing the
 * code. The feed stores a small, sanitized snapshot of the card currently in
 * view; the widget attaches it to the chat request, and the server re-sanitizes
 * it before it ever reaches the model.
 *
 * Only public listing fields may appear here — never an agent's private phone,
 * a tenant, a landlord, a payment rail or a ledger figure. Pure and
 * dependency-free so browser components, API routes and tests share one
 * implementation.
 */
import { isListingCode } from "@/lib/marketplace/constants";
import { sanitizePublicListingText } from "@/lib/marketplace/listing-copy";

export interface PublicListingContext {
  listingCode: string;
  title: string;
  area: string;
  rentKes: number | null;
  depositKes: number | null;
  viewingFeeKes: number | null;
  availabilityStatus: string;
}

/** "/houses" and any nested public listing route. */
export function isPublicFeedPath(pathname: string | null | undefined): boolean {
  const clean = (pathname ?? "").split("?")[0].split("#")[0].replace(/\/+$/, "");
  return clean === "/houses" || clean.startsWith("/houses/");
}

function cleanText(value: unknown, maxLength: number): string {
  if (typeof value !== "string") return "";
  return sanitizePublicListingText(value).slice(0, maxLength);
}

function cleanAmount(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  const rounded = Math.round(value);
  return rounded > 0 && rounded <= 100_000_000 ? rounded : null;
}

/**
 * Validates and strips an untrusted `listingContext` payload from the browser.
 * Returns null for anything that is not a real, public Ambua Nest listing code.
 */
export function sanitizePublicListingContext(raw: unknown): PublicListingContext | null {
  if (!raw || typeof raw !== "object") return null;
  const input = raw as Record<string, unknown>;
  const listingCode = cleanText(input.listingCode, 20).toUpperCase();
  if (!isListingCode(listingCode)) return null;

  const status = cleanText(input.availabilityStatus, 20).toLowerCase();
  return {
    listingCode,
    title: cleanText(input.title, 160),
    area: cleanText(input.area, 80),
    rentKes: cleanAmount(input.rentKes),
    depositKes: cleanAmount(input.depositKes),
    viewingFeeKes: cleanAmount(input.viewingFeeKes),
    availabilityStatus: ["available", "reserved", "taken"].includes(status) ? status : "",
  };
}

function kes(amount: number | null): string {
  return amount === null ? "not stated" : `KES ${amount.toLocaleString("en-KE")}`;
}

/** One-line, exact-facts block appended to the desk prompt for the active card. */
export function formatListingContextForPrompt(ctx: PublicListingContext): string {
  const parts = [
    `Listing code: ${ctx.listingCode}`,
    ctx.title ? `Title: ${ctx.title}` : "",
    ctx.area ? `Area: ${ctx.area}` : "",
    `Monthly rent: ${kes(ctx.rentKes)}`,
    `Deposit: ${kes(ctx.depositKes)}`,
    `Viewing fee: ${kes(ctx.viewingFeeKes)}`,
    ctx.availabilityStatus ? `Status: ${ctx.availabilityStatus}` : "",
    `Deep link: /houses?listing=${ctx.listingCode}`,
  ].filter(Boolean);
  return parts.join(" | ");
}

// ---- Browser-only store shared between the feed and the floating widget -----

const FEED_CONTEXT_EVENT = "anr:assistant-listing-context";
const ACTIONS_HEIGHT_VAR = "--anr-feed-actions-height";

const SERVER_SNAPSHOT: { context: PublicListingContext | null; actionsHeight: number } = {
  context: null,
  actionsHeight: 0,
};

let clientContext: PublicListingContext | null = null;
let clientActionsHeight = 0;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

/** Current card in view, sanitized again before use. */
export function getActiveListingContext(): PublicListingContext | null {
  if (typeof window === "undefined") return null;
  return clientContext;
}

/** Height in px of the listing card's bottom action bar (for launcher offset). */
export function getFeedActionsHeight(): number {
  if (typeof window === "undefined") return 0;
  return clientActionsHeight;
}

/** Called by HouseFeed when the visible card or its action-bar height changes. */
export function setFeedAssistantContext(input: {
  context?: PublicListingContext | null;
  actionsHeight?: number | null;
}): void {
  if (typeof window === "undefined") return;
  let changed = false;
  if ("context" in input) {
    const next = sanitizePublicListingContext(input.context);
    const prevKey = clientContext ? JSON.stringify(clientContext) : "";
    const nextKey = next ? JSON.stringify(next) : "";
    if (prevKey !== nextKey) {
      clientContext = next;
      changed = true;
    }
  }
  if ("actionsHeight" in input) {
    const raw = input.actionsHeight;
    const next =
      typeof raw === "number" && Number.isFinite(raw) && raw > 0
        ? Math.min(Math.ceil(raw), 600)
        : 0;
    if (next !== clientActionsHeight) {
      clientActionsHeight = next;
      if (next > 0) {
        document.documentElement.style.setProperty(ACTIONS_HEIGHT_VAR, `${next}px`);
      } else {
        document.documentElement.style.removeProperty(ACTIONS_HEIGHT_VAR);
      }
      changed = true;
    }
  }
  if (changed) {
    // Also broadcast for any non-React feed implementation on the same page.
    window.dispatchEvent(
      new CustomEvent(FEED_CONTEXT_EVENT, {
        detail: { context: clientContext, actionsHeight: clientActionsHeight },
      })
    );
    notify();
  }
}

export function subscribeFeedAssistantContext(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => {
    listeners.delete(onChange);
  };
}

export function getFeedAssistantServerSnapshot(): typeof SERVER_SNAPSHOT {
  return SERVER_SNAPSHOT;
}
