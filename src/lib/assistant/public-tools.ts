import type { FunctionDeclaration } from "@google/genai";
import { formatKES } from "@/lib/format";
import { sanitizePublicListingText } from "@/lib/marketplace/listing-copy";
import {
  describeScoutingTier,
  quoteScoutingFee,
  quoteViewingFee,
  type RateCardUnitKind,
} from "./rate-card";
import { getPublicAssistantListings, type PublicAssistantUnit } from "./listings";
import { deskContactPhrase, PLATFORM_PORTAL_HOST, type AssistantBranding } from "./branding";
import type { PublicListingContext } from "./public-context";
import type { ToolExecution } from "./tools";

/**
 * House-hunter / public listing tools for the Ambua Nest Desk on `/houses`.
 *
 * These are the ONLY functions offered on the public feed. They read the live
 * public listings cache and the published rate card; they never touch
 * `getWorkspacePayload`, tenant/lordlord/agency records, payouts or ledgers.
 * Every executor re-checks the tool name so the declaration filter is backed by
 * a second gate (see `tools.ts`).
 */
export const PUBLIC_TOOL_NAMES = [
  "find_available_units",
  "get_listing_details",
  "quote_house_hunter_fee",
  "get_viewing_and_scouting_steps",
] as const;

export type PublicToolName = (typeof PUBLIC_TOOL_NAMES)[number];

const noArgs = {
  type: "object",
  properties: {},
  additionalProperties: false,
} as const;

export const PUBLIC_TOOL_DECLARATIONS: readonly FunctionDeclaration[] = [
  {
    name: "find_available_units",
    description:
      "Find live, verified Eldoret units currently available on the public Ambua Nest Realty feed. Use for questions about what houses are available, areas, rent, deposit or viewing fees. Optional filters narrow the results; never invent a unit that is not returned.",
    parametersJsonSchema: {
      type: "object",
      properties: {
        area: {
          type: "string",
          description: "Optional Eldoret area/neighbourhood, e.g. Pioneer or Kapsoya.",
        },
        max_rent_kes: {
          type: "number",
          description: "Optional maximum monthly rent in KES.",
        },
        unit_type: {
          type: "string",
          description: "Optional unit type keyword, e.g. bedsitter, 1br, 2br or shop.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_listing_details",
    description:
      "Read exact public details for one listing code (e.g. ANR-ELD-013): availability, title, Eldoret area, monthly rent, deposit, viewing fee and the shareable deep link. Use when a visitor asks about a specific unit or about the listing they are viewing. If they say 'this listing' or 'this house', omit listing_code to use the card currently on screen.",
    parametersJsonSchema: {
      type: "object",
      properties: {
        listing_code: {
          type: "string",
          description: "Optional public listing code such as ANR-ELD-013.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "quote_house_hunter_fee",
    description:
      "Quote the published viewing fee for a posted unit or the published custom house-hunting (scouting) fee for a monthly budget. Use when a visitor asks about viewing fees, deposits, scouting charges or commitment fees. For a posted unit's viewing fee, always prefer the exact figure on the listing when available.",
    parametersJsonSchema: {
      type: "object",
      properties: {
        service: {
          type: "string",
          enum: ["viewing", "scouting"],
          description: "Which published fee to quote: viewing for a posted unit, scouting for active house hunting.",
        },
        listing_code: {
          type: "string",
          description: "Optional listing code to quote that exact unit's published viewing fee.",
        },
        monthly_budget_kes: {
          type: "number",
          description: "Optional monthly rent budget in KES for a viewing or scouting tier.",
        },
        unit_kind: {
          type: "string",
          enum: ["bedsitter", "one_bedroom", "two_bedroom", "shop"],
          description: "Optional unit kind for a viewing fee tier.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_viewing_and_scouting_steps",
    description:
      "Explain how a house hunter books a viewing for a posted Eldoret unit or posts a custom scouting / House Request inquiry, including the exact viewing-fee rule and the desk contact. Use when a visitor asks how to book, arrange a viewing, or have an agent hunt for a house.",
    parametersJsonSchema: noArgs as unknown as Record<string, unknown>,
  },
];

export interface PublicToolContext {
  branding: AssistantBranding;
  listingContext: PublicListingContext | null;
}

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function num(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  return Math.round(value);
}

function publicUnit(u: PublicAssistantUnit): Record<string, unknown> {
  return {
    listingCode: u.listingCode,
    title: sanitizePublicListingText(u.title),
    eldoretArea: u.eldoretArea,
    unitType: u.unitType,
    monthlyRentKes: u.monthlyRentKes,
    depositKes: u.depositKes,
    viewingFeeKes: u.viewingFeeKes,
    availabilityStatus: u.availabilityStatus,
    deepLink: u.deepLink,
  };
}

function feeText(fee: number | null): string {
  return fee === null
    ? "Viewing fee charges apply (no fixed figure published)"
    : `Viewing fee charges apply: ${formatKES(fee)}`;
}

export async function executePublicTool(
  name: string,
  args: Record<string, unknown>,
  context: PublicToolContext
): Promise<ToolExecution> {
  if (!(PUBLIC_TOOL_NAMES as readonly string[]).includes(name)) {
    return {
      data: { error: "not_permitted", message: "That tool is not available on the public listings feed." },
      summary: `public tool blocked name=${name}`,
    };
  }

  const units = await getPublicAssistantListings();

  switch (name as PublicToolName) {
    case "find_available_units": {
      const area = str(args.area).toLowerCase();
      const type = str(args.unit_type).toLowerCase();
      const maxRent = num(args.max_rent_kes);
      const matches = units
        .filter((u) => !area || u.eldoretArea.toLowerCase().includes(area) || sanitizePublicListingText(u.title).toLowerCase().includes(area))
        .filter((u) => !type || `${u.unitType} ${sanitizePublicListingText(u.title)}`.toLowerCase().includes(type))
        .filter((u) => maxRent === null || u.monthlyRentKes <= maxRent)
        .slice(0, 10)
        .map(publicUnit);
      return {
        data: {
          ok: true,
          count: matches.length,
          units: matches,
          note: matches.length
            ? "Only verified, live units from the public Eldoret feed. Tap a deep link to view the walkthrough and Book Viewing."
            : "No live units match those filters right now. Try another area or budget, or post a House Request.",
        },
        summary: `public find_available_units count=${matches.length}`,
      };
    }

    case "get_listing_details": {
      const requested = str(args.listing_code).toUpperCase() || context.listingContext?.listingCode || "";
      const unit = units.find((u) => u.listingCode === requested);
      if (!unit && context.listingContext?.listingCode === requested) {
        // The card context can be a fresher snapshot than the 60s cache, and
        // it only contains public listing fields.
        const ctx = context.listingContext;
        return {
          data: {
            ok: true,
            foundOnFeed: false,
            listingCode: ctx.listingCode,
            title: ctx.title,
            eldoretArea: ctx.area,
            monthlyRentKes: ctx.rentKes,
            depositKes: ctx.depositKes,
            viewingFeeKes: ctx.viewingFeeKes,
            availabilityStatus: ctx.availabilityStatus,
            deepLink: `/houses?listing=${encodeURIComponent(ctx.listingCode)}`,
            viewingFeeNotice: feeText(ctx.viewingFeeKes),
          },
          summary: `public get_listing_details context=${ctx.listingCode}`,
        };
      }
      if (!unit) {
        return {
          data: {
            ok: false,
            listingCode: requested,
            message: "That listing code is not in the live available feed right now. Ask for current units or post a House Request.",
          },
          summary: "public get_listing_details not_found",
        };
      }
      return {
        data: {
          ok: true,
          foundOnFeed: true,
          ...publicUnit(unit),
          viewingFeeNotice: feeText(unit.viewingFeeKes),
        },
        summary: `public get_listing_details code=${unit.listingCode}`,
      };
    }

    case "quote_house_hunter_fee": {
      const service = str(args.service).toLowerCase() === "scouting" ? "scouting" : "viewing";
      const listingCode = str(args.listing_code).toUpperCase() || context.listingContext?.listingCode || "";
      const budget = num(args.monthly_budget_kes) ?? context.listingContext?.rentKes ?? null;
      const unit = listingCode ? units.find((u) => u.listingCode === listingCode) : null;

      if (service === "viewing") {
        // An exact fee published on the listing always wins over a generic tier.
        const exactFee = unit?.viewingFeeKes ?? (listingCode === context.listingContext?.listingCode ? context.listingContext.viewingFeeKes : null);
        if (exactFee != null) {
          return {
            data: {
              ok: true,
              service: "viewing",
              listingCode,
              exactListingFee: true,
              viewingFeeKes: exactFee,
              viewingFeeNotice: feeText(exactFee),
              depositKes: unit?.depositKes ?? context.listingContext?.depositKes ?? null,
            },
            summary: "public quote_house_hunter_fee listing_viewing_fee",
          };
        }
        const tier = quoteViewingFee(
          (str(args.unit_kind).toLowerCase() || "") as RateCardUnitKind,
          budget ?? 0
        );
        return {
          data: tier
            ? {
                ok: true,
                service: "viewing",
                tier: tier.tier,
                viewingFeeKes: tier.fee,
                viewingFeeNotice: feeText(tier.fee),
                note: "Confirm the exact figure shown on the listing card before the viewing.",
              }
            : {
                ok: false,
                message: "Viewing fee charges apply, but no fixed tier covers that budget. Confirm the exact fee on the listing card or with the desk.",
              },
          summary: "public quote_house_hunter_fee viewing_tier",
        };
      }

      const tier = budget === null ? null : quoteScoutingFee(budget);
      return {
        data: tier
          ? {
              ok: true,
              service: "scouting",
              monthlyBudgetKes: budget,
              tier: tier.label,
              discountedFeeKes: tier.discounted,
              commitmentFeeKes: tier.commitment,
              balanceKes: tier.balance,
              description: describeScoutingTier(tier),
              paymentChannel: "Official Ambua Nest Realty M-Pesa channels only; never pay an agent personally.",
            }
          : {
              ok: false,
              message: "Tell me your monthly budget in KES and I will quote the published custom house-hunting fee.",
            },
        summary: "public quote_house_hunter_fee scouting_tier",
      };
    }

    case "get_viewing_and_scouting_steps": {
      const code = context.listingContext?.listingCode || "";
      return {
        data: {
          ok: true,
          bookingSteps: [
            "Open the listing card on Ambua Nest Realty and tap 'Book Viewing' (or 'Join Backup Viewing' if already booked).",
            "Enter your name, Kenyan phone number and preferred day/time — no viewing fee is collected in the form; the scout calls to confirm the meeting point.",
            code
              ? `For ${code}, viewing fee charges apply${context.listingContext?.viewingFeeKes != null ? `: ${formatKES(context.listingContext.viewingFeeKes)}` : ""}.`
              : "Viewing fee charges apply; the exact amount is shown on each card.",
          ],
          scoutingSteps: [
            "Tap 'Post a House Request' in the feed to tell an Eldoret agent your unit type, areas and monthly budget.",
            "Choose how you want alerts (WhatsApp, SMS or Web Push) and an agent will hunt for matching units.",
            "The custom house-hunting charge is a Commitment Fee against the published tier for your budget.",
          ],
          deskContact: deskContactPhrase(context.branding),
          portal: PLATFORM_PORTAL_HOST,
        },
        summary: "public get_viewing_and_scouting_steps",
      };
    }
  }
}
